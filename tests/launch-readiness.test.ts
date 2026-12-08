import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { registerHooks } from 'node:module';

registerHooks({
  load(url, context, nextLoad) {
    if (/\.(jpg|jpeg|png|webp|svg)(\?.*)?$/i.test(url)) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export default ${JSON.stringify(url)};`
      };
    }
    return nextLoad(url, context);
  }
});

const TEST_SESSION_SECRET = 'launch_readiness_test_secret_0123456789abcdef_xyz';
const TEST_PJP_SHEET_ID = 'launch-readiness-pjp-sheet';
const TEST_EXEC_GID = '40404040';
const TEST_CUST_GID = '10101010';
const TEST_ASSIGN_GID = '20202020';
const TEST_SCHED_GID = '30303030';
const TEST_PROD_GID = '50505050';
const TEST_PLANOGRAM_URL = 'https://script.google.com/macros/s/launch-readiness-planograms/exec';
const TEST_SHEETS_V2_URL = 'https://script.google.com/macros/s/launch-readiness-v2/exec';

function withEnv(overrides: Record<string, string | undefined>, fn: () => Promise<void> | void) {
  const previous = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(overrides)) {
    previous.set(k, process.env[k]);
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
  }
  const restore = () => {
    for (const [k, v] of previous.entries()) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  try {
    const res = fn();
    if (res && typeof (res as Promise<void>).then === 'function') {
      return (res as Promise<void>).finally(restore);
    }
    restore();
    return res;
  } catch (err) {
    restore();
    throw err;
  }
}

async function withServer(
  handler: (baseUrl: string) => Promise<void>
): Promise<void> {
  const { createApiApp } = await import('../serverApp');
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind ephemeral server');
    await handler(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('Launch Readiness 1: Cold-start /api/auth/executives enforces live sheet, empty state, and upstream unavailability', async () => {
  await withEnv(
    {
      SESSION_SECRET: TEST_SESSION_SECRET,
      PJP_MASTER_SHEET_ID: TEST_PJP_SHEET_ID,
      PJP_GID_EXECUTIVES: TEST_EXEC_GID,
      PJP_GID_CUSTOMER_MASTER: TEST_CUST_GID,
      PJP_GID_ASSIGNMENTS: TEST_ASSIGN_GID,
      PJP_GID_SCHEDULE: TEST_SCHED_GID,
      USE_SHEETS_V2: 'true',
      SHEETS_V2_URL: TEST_SHEETS_V2_URL,
      SHEETS_V2_API_KEY: 'launch_v2_key',
      NODE_ENV: 'test',
      VERCEL_ENV: undefined,
      ALLOW_DEMO_LOGIN: 'false'
    },
    async () => {
      let execCsvMode: 'live' | 'empty' | 'error' | 'html' | 'bad_headers' = 'live';
      const originalFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : String((input as Request).url || input);
        if (url.includes(TEST_PJP_SHEET_ID) && url.includes(`gid=${TEST_EXEC_GID}`)) {
          if (execCsvMode === 'error') {
            return new Response('Upstream error', { status: 500 });
          }
          if (execCsvMode === 'html') {
            return new Response('<html><body>Google Sign In</body></html>', {
              status: 200,
              headers: { 'Content-Type': 'text/html' }
            });
          }
          if (execCsvMode === 'bad_headers') {
            return new Response('foo,bar,baz\n1,2,3\n', {
              status: 200,
              headers: { 'Content-Type': 'text/csv' }
            });
          }
          if (execCsvMode === 'empty') {
            return new Response('rep_id,executive,username,role,territory,pin\n', {
              status: 200,
              headers: { 'Content-Type': 'text/csv' }
            });
          }
          return new Response(
            [
              'rep_id,executive,username,role,territory,pin',
              '101,Executive One,exec_one,Modern Trade Executive,Doha North,1234',
              '102,Supervisor Two,sup_two,Senior Modern Trade Supervisor,All Qatar,5678'
            ].join('\n'),
            { status: 200, headers: { 'Content-Type': 'text/csv' } }
          );
        }
        return originalFetch(input, init);
      }) as typeof fetch;

      try {
        await withServer(async (baseUrl) => {
          // 1a. Live sheet cold-start load (never leaks pin/pinHash)
          execCsvMode = 'live';
          const liveRes = await originalFetch(`${baseUrl}/api/auth/executives?force=1`);
          assert.equal(liveRes.status, 200);
          const liveBody: any = await liveRes.json();
          assert.equal(liveBody.ok, true);
          assert.equal(liveBody.status, 'live');
          assert.equal(liveBody.executives.length, 2);
          assert.equal(liveBody.executives[0].username, 'exec_one');
          assert.equal('pin' in liveBody.executives[0], false);
          assert.equal('pinHash' in liveBody.executives[0], false);

          // 1b. Empty Executives sheet -> empty roster (NOT hardcoded fallback)
          execCsvMode = 'empty';
          const emptyRes = await originalFetch(`${baseUrl}/api/auth/executives?force=1`);
          assert.equal(emptyRes.status, 200);
          const emptyBody: any = await emptyRes.json();
          assert.equal(emptyBody.ok, true);
          assert.equal(emptyBody.status, 'empty');
          assert.deepEqual(emptyBody.executives, []);

          // 1c. Upstream HTTP 500 -> explicit 503 unavailable state
          execCsvMode = 'error';
          const errRes = await originalFetch(`${baseUrl}/api/auth/executives?force=1`);
          assert.equal(errRes.status, 503);
          const errBody: any = await errRes.json();
          assert.equal(errBody.ok, false);
          assert.equal(errBody.status, 'unavailable');
          assert.deepEqual(errBody.executives, []);

          // 1d. HTML login redirect -> explicit 503 unavailable state
          execCsvMode = 'html';
          const htmlRes = await originalFetch(`${baseUrl}/api/auth/executives?force=1`);
          assert.equal(htmlRes.status, 503);
          assert.equal((await htmlRes.json()).status, 'unavailable');

          // 1e. Malformed CSV headers -> explicit 503 unavailable state
          execCsvMode = 'bad_headers';
          const badHeaderRes = await originalFetch(`${baseUrl}/api/auth/executives?force=1`);
          assert.equal(badHeaderRes.status, 503);
          assert.equal((await badHeaderRes.json()).status, 'unavailable');
        });
      } finally {
        globalThis.fetch = originalFetch;
      }
    }
  );
});

test('Launch Readiness 2: Session revocation, role/repId change fail-closed, prod SESSION_SECRET, demo & default PIN disabled', async () => {
  await withEnv(
    {
      SESSION_SECRET: TEST_SESSION_SECRET,
      PJP_MASTER_SHEET_ID: TEST_PJP_SHEET_ID,
      PJP_GID_EXECUTIVES: TEST_EXEC_GID,
      PJP_DEFAULT_SECURITY_PIN: '2026',
      NODE_ENV: 'production',
      VERCEL_ENV: 'production',
      ALLOW_DEMO_LOGIN: 'true'
    },
    async () => {
      const { isDemoLoginEnabled } = await import('../serverAuth');
      assert.equal(isDemoLoginEnabled(), false, 'ALLOW_DEMO_LOGIN=true must be ignored in production');

      let execCsv = [
        'rep_id,executive,username,role,territory,pin',
        '101,Executive One,exec_one,Modern Trade Executive,Doha North,4321',
        '103,No Pin Exec,no_pin_exec,Modern Trade Executive,Doha South,'
      ].join('\n');

      const originalFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : String((input as Request).url || input);
        if (url.includes(TEST_PJP_SHEET_ID) && url.includes(`gid=${TEST_EXEC_GID}`)) {
          return new Response(execCsv, { status: 200, headers: { 'Content-Type': 'text/csv' } });
        }
        return originalFetch(input, init);
      }) as typeof fetch;

      try {
        await withServer(async (baseUrl) => {
          // 2a. Demo login rejected in production even when ALLOW_DEMO_LOGIN=true
          const demoRes = await originalFetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'exec_one', useDemo: true })
          });
          assert.equal(demoRes.status, 403);

          // 2b. PJP_DEFAULT_SECURITY_PIN ignored in production when user has no sheet PIN
          const defaultPinAttempt = await originalFetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'no_pin_exec', pin: '2026' })
          });
          assert.equal(defaultPinAttempt.status, 401);

          // 2c. Valid login succeeds
          const loginRes = await originalFetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'exec_one', pin: '4321' })
          });
          assert.equal(loginRes.status, 200);
          const loginJson: any = await loginRes.json();
          const token = loginJson.token;
          assert.ok(token);

          // 2d. Session valid while sheet matches
          const okSession = await originalFetch(`${baseUrl}/api/auth/session`, {
            headers: { Authorization: `Bearer ${token}` }
          });
          assert.equal(okSession.status, 200);

          // 2e. Role changed in authoritative sheet -> existing token revoked (401)
          execCsv = [
            'rep_id,executive,username,role,territory,pin',
            '101,Executive One,exec_one,Senior Modern Trade Supervisor,Doha North,4321'
          ].join('\n');
          const changedRoleSession = await originalFetch(`${baseUrl}/api/auth/session`, {
            headers: { Authorization: `Bearer ${token}` }
          });
          assert.equal(changedRoleSession.status, 401);

          // 2f. Deleted user in authoritative sheet -> token rejected (401)
          execCsv = 'rep_id,executive,username,role,territory,pin\n';
          const deletedSession = await originalFetch(`${baseUrl}/api/auth/session`, {
            headers: { Authorization: `Bearer ${token}` }
          });
          assert.equal(deletedSession.status, 401);

          // 2g. Short SESSION_SECRET in production -> fails closed (503)
          await withEnv({ SESSION_SECRET: 'too_short' }, async () => {
            const badSecretRes = await originalFetch(`${baseUrl}/api/auth/session`, {
              headers: { Authorization: `Bearer ${token}` }
            });
            assert.equal(badSecretRes.status, 503);
          });
        });
      } finally {
        globalThis.fetch = originalFetch;
      }
    }
  );
});

test('Launch Readiness 3: Empty Google Sheet overwrites stale cache cleanly; genuine failures enter stale_cache vs unavailable', async () => {
  await withEnv(
    {
      SESSION_SECRET: TEST_SESSION_SECRET,
      PJP_MASTER_SHEET_ID: TEST_PJP_SHEET_ID,
      PJP_GID_EXECUTIVES: TEST_EXEC_GID,
      PJP_GID_CUSTOMER_MASTER: TEST_CUST_GID,
      PJP_GID_ASSIGNMENTS: TEST_ASSIGN_GID,
      PJP_GID_SCHEDULE: TEST_SCHED_GID,
      PJP_GID_PRODUCT_MASTER: TEST_PROD_GID,
      PLANOGRAMS_WEB_APP_URL: TEST_PLANOGRAM_URL,
      PLANOGRAM_API_KEY: 'pg_key',
      USE_SHEETS_V2: 'true',
      SHEETS_V2_URL: TEST_SHEETS_V2_URL,
      SHEETS_V2_API_KEY: 'v2_key',
      NODE_ENV: 'test',
      VERCEL_ENV: undefined
    },
    async () => {
      const { createSignedSessionToken } = await import('../serverAuth');
      const token = createSignedSessionToken({
        name: 'Supervisor Two',
        username: 'sup_two',
        role: 'Senior Modern Trade Supervisor',
        territory: 'All Qatar',
        repId: '#102'
      });

      let pjpMode: 'live' | 'empty' | 'fail' = 'live';
      let planogramMode: 'live' | 'empty' | 'fail' = 'live';
      let productMode: 'live' | 'empty' | 'fail' = 'live';

      const originalFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : String((input as Request).url || input);
        if (url.includes(TEST_PJP_SHEET_ID) && url.includes(`gid=${TEST_EXEC_GID}`)) {
          return new Response(
            'rep_id,executive,username,role,territory,pin\n102,Supervisor Two,sup_two,Senior Modern Trade Supervisor,All Qatar,5678\n',
            { status: 200, headers: { 'Content-Type': 'text/csv' } }
          );
        }
        if (url.includes(TEST_PJP_SHEET_ID) && url.includes(`gid=${TEST_CUST_GID}`)) {
          if (pjpMode === 'fail') return new Response('Error', { status: 500 });
          if (pjpMode === 'empty') {
            return new Response('cust_code,cust_name,account,branch,area,latitude,longitude,status\n', {
              status: 200,
              headers: { 'Content-Type': 'text/csv' }
            });
          }
          return new Response(
            'cust_code,cust_name,account,branch,area,latitude,longitude,status\n200001,Carrefour Villaggio,Carrefour,Villaggio,Doha,25.26,51.44,Active\n',
            { status: 200, headers: { 'Content-Type': 'text/csv' } }
          );
        }
        if (url.includes(TEST_PJP_SHEET_ID) && url.includes(`gid=${TEST_ASSIGN_GID}`)) {
          if (pjpMode === 'fail') return new Response('Error', { status: 500 });
          if (pjpMode === 'empty') {
            return new Response('month,sap_code,rep_id,executive,is_active\n', {
              status: 200,
              headers: { 'Content-Type': 'text/csv' }
            });
          }
          return new Response(
            'month,sap_code,rep_id,executive,is_active\n2026-12,200001,102,Supervisor Two,TRUE\n',
            { status: 200, headers: { 'Content-Type': 'text/csv' } }
          );
        }
        if (url.includes(TEST_PJP_SHEET_ID) && url.includes(`gid=${TEST_SCHED_GID}`)) {
          if (pjpMode === 'fail') return new Response('Error', { status: 500 });
          if (pjpMode === 'empty') {
            return new Response('date,day,sap_code,rep_id,executive,visit_order,planned_categories\n', {
              status: 200,
              headers: { 'Content-Type': 'text/csv' }
            });
          }
          return new Response(
            'date,day,sap_code,rep_id,executive,visit_order,planned_categories\n2026-12-07,Monday,200001,102,Supervisor Two,1,Flour\n',
            { status: 200, headers: { 'Content-Type': 'text/csv' } }
          );
        }
        if (url.includes(TEST_PJP_SHEET_ID) && url.includes(`gid=${TEST_PROD_GID}`)) {
          if (productMode === 'fail') return new Response('Error', { status: 500 });
          if (productMode === 'empty') {
            return new Response('sku_code,sap_item_code,barcode,sku_name,brand,category,status\n', {
              status: 200,
              headers: { 'Content-Type': 'text/csv' }
            });
          }
          return new Response(
            'sku_code,sap_item_code,barcode,sku_name,brand,category,status\nSKU-1,1001,6291,QFM Flour 5kg,QFM,Flour,Active\n',
            { status: 200, headers: { 'Content-Type': 'text/csv' } }
          );
        }
        if (url.startsWith(TEST_PLANOGRAM_URL)) {
          if (planogramMode === 'fail') return new Response('Error', { status: 500 });
          return new Response(
            JSON.stringify({
              ok: true,
              planograms:
                planogramMode === 'empty'
                  ? []
                  : [{ planogram_id: 'PG-10', sap_code: '200001', cust_name: 'Carrefour Villaggio', category: 'Flour', status: 'Active', total_faces: 12, rows_found: 2, bays_json: [], brand_totals_json: { QFM: 12 } }]
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.startsWith(TEST_SHEETS_V2_URL)) {
          return new Response(JSON.stringify({ ok: true, visits: [], audits: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return originalFetch(input, init);
      }) as typeof fetch;

      try {
        await withServer(async (baseUrl) => {
          const authHdr = { Authorization: `Bearer ${token}` };

          // Warm caches with live rows
          const pjpLive: any = await (await originalFetch(`${baseUrl}/api/pjp/live?force=1`, { headers: authHdr })).json();
          assert.equal(pjpLive.status, 'live');
          assert.equal(pjpLive.customerMaster.length, 1);

          const pgLive: any = await (await originalFetch(`${baseUrl}/api/planograms?force=1`, { headers: authHdr })).json();
          assert.equal(pgLive.status, 'live');
          assert.equal(pgLive.planograms.length, 1);

          const prodLive: any = await (await originalFetch(`${baseUrl}/api/products?force=1`, { headers: authHdr })).json();
          assert.equal(prodLive.status, 'live');
          assert.equal(prodLive.products.length, 1);

          // Valid empty sheet MUST overwrite previous warm cache (not resurrect stale rows!)
          pjpMode = 'empty';
          const pjpEmpty: any = await (await originalFetch(`${baseUrl}/api/pjp/live?force=1`, { headers: authHdr })).json();
          assert.equal(pjpEmpty.ok, true);
          assert.equal(pjpEmpty.status, 'empty');
          assert.deepEqual(pjpEmpty.customerMaster, []);
          assert.deepEqual(pjpEmpty.scheduleRows, []);

          // Cached hit after empty fetch STILL serves empty!
          pjpMode = 'live';
          const pjpCachedEmpty: any = await (await originalFetch(`${baseUrl}/api/pjp/live`, { headers: authHdr })).json();
          assert.equal(pjpCachedEmpty.status, 'empty');
          assert.deepEqual(pjpCachedEmpty.customerMaster, []);

          // Planogram empty overwrite
          planogramMode = 'empty';
          const pgEmpty: any = await (await originalFetch(`${baseUrl}/api/planograms?force=1`, { headers: authHdr })).json();
          assert.equal(pgEmpty.status, 'empty');
          assert.deepEqual(pgEmpty.planograms, []);

          // Products empty overwrite
          productMode = 'empty';
          const prodEmpty: any = await (await originalFetch(`${baseUrl}/api/products?force=1`, { headers: authHdr })).json();
          assert.equal(prodEmpty.status, 'empty');
          assert.deepEqual(prodEmpty.products, []);

          // Subsequent upstream failure transitions to stale_cache cleanly
          pjpMode = 'fail';
          const pjpStale: any = await (await originalFetch(`${baseUrl}/api/pjp/live?force=1`, { headers: authHdr })).json();
          assert.equal(pjpStale.ok, true);
          assert.equal(pjpStale.status, 'stale_cache');

          planogramMode = 'fail';
          const pgStale: any = await (await originalFetch(`${baseUrl}/api/planograms?force=1`, { headers: authHdr })).json();
          assert.equal(pgStale.ok, true);
          assert.equal(pgStale.status, 'stale_cache');
        });

        // Verify client reconcileOutletsWithLivePjp clears outlets when sheet returns empty
        const { reconcileOutletsWithLivePjp } = await import('../src/services/pjpService');
        const cleared = reconcileOutletsWithLivePjp(
          [
            {
              id: 'out-old',
              code: '9999',
              name: 'Old Cached Store',
              branch: 'Old',
              sequence: '1 of 1',
              status: 'Not Started',
              progress: { 'Edible Oil': 'Not Started', Flour: 'Not Started', Pasta: 'Not Started' }
            }
          ],
          'Exec One',
          {
            status: 'empty',
            source: 'google_sheet_live',
            fetchedAt: Date.now(),
            customerMaster: [],
            assignments: [],
            scheduleRows: [],
            executives: [],
            visits: [],
            masterOutlets: []
          },
          '#101'
        );
        assert.deepEqual(cleared, []);
      } finally {
        globalThis.fetch = originalFetch;
      }
    }
  );
});

test('Launch Readiness 4: Unconfigured integrations fail explicitly & envValidation checklist contains zero secrets', async () => {
  await withEnv(
    {
      SESSION_SECRET: TEST_SESSION_SECRET,
      PJP_MASTER_SHEET_ID: undefined,
      PJP_GID_EXECUTIVES: undefined,
      PJP_GID_CUSTOMER_MASTER: undefined,
      PJP_GID_ASSIGNMENTS: undefined,
      PJP_GID_SCHEDULE: undefined,
      PLANOGRAMS_WEB_APP_URL: undefined,
      NODE_ENV: 'test',
      VERCEL_ENV: undefined
    },
    async () => {
      const { getEnvValidationReport } = await import('../serverConfig');
      const report = getEnvValidationReport();
      assert.equal(report.okForProduction, false);
      assert.ok(report.missingMandatory.includes('PJP_MASTER_SHEET_ID'));
      assert.ok(report.missingMandatory.includes('PJP_GID_EXECUTIVES'));

      const reportStr = JSON.stringify(report);
      assert.equal(reportStr.includes(TEST_SESSION_SECRET), false);

      // Unconfigured Executives & PJP endpoints return clear 503 configured:false
      await withServer(async (baseUrl) => {
        const execRes = await fetch(`${baseUrl}/api/auth/executives?force=1`);
        assert.equal(execRes.status, 503);
        const execJson: any = await execRes.json();
        assert.equal(execJson.configured, false);
        assert.equal(execJson.status, 'unavailable');

        const { createSignedSessionToken } = await import('../serverAuth');
        const devToken = createSignedSessionToken({
          name: 'Dev Test Sup',
          username: 'dev_sup',
          role: 'Senior Modern Trade Supervisor',
          territory: 'QA',
          repId: '#999'
        });

        const pjpRes = await fetch(`${baseUrl}/api/pjp/live?force=1`, {
          headers: { Authorization: `Bearer ${devToken}` }
        });
        assert.equal(pjpRes.status, 503);
        assert.equal((await pjpRes.json()).configured, false);

        const pgRes = await fetch(`${baseUrl}/api/planograms?force=1`, {
          headers: { Authorization: `Bearer ${devToken}` }
        });
        assert.equal(pgRes.status, 503);
        assert.equal((await pgRes.json()).configured, false);
      });
    }
  );
});

test('Launch Readiness 5: Zero hardcoded fallback IDs/URLs, sample assets, simulated blobs, or fake GPS coordinates', async () => {
  const loginSrc = fs.readFileSync(path.resolve('src/components/LoginScreen.tsx'), 'utf-8');
  assert.doesNotMatch(loginSrc, /safwan_asif/i);
  assert.doesNotMatch(loginSrc, /Quick Demo/i);

  const serverAppSrc = fs.readFileSync(path.resolve('serverApp.ts'), 'utf-8');
  const disallowedStrings = [
    '1ZNy_T7Di2sIgtJ_v90ECtwM2c1qD-_poZFjOMQsmaQ8',
    '1utP_XvGTmAmduJOujPZO31BWVnd9kRV1lez-8Wh5FTI',
    '19gOKo7bgAMoB4zu_DBSbodeEr_wMGJCL',
    'AKfycbxK37aAtr',
    'qfirestaurantchannel.n8n-wsk.com',
    'mt-visitapp-v-1-8.vercel.app',
    'mt-performance-app.vercel.app',
    'SERVER_FALLBACK_EXECUTIVES',
    'mergeExecutivesWithFallback'
  ];
  for (const s of disallowedStrings) {
    assert.equal(serverAppSrc.includes(s), false, `serverApp.ts must not contain ${s}`);
  }

  // Image payload must reject corrupted input rather than emitting simulated-binary-jpeg-data
  const { prepareN8nImagePayload, sendAuditToN8n } = await import('../src/services/n8nService');
  await assert.rejects(
    () => prepareN8nImagePayload('not-a-valid-image-url'),
    /Unable to read captured shelf photo/i
  );

  // Unconfigured VITE_N8N_WEBHOOK_URL returns explicit error (never simulated_fallback)
  await withEnv({ VITE_N8N_WEBHOOK_URL: undefined }, async () => {
    const res = await sendAuditToN8n('data:image/jpeg;base64,/9j/4AAQ', {
      outletId: 'out-1',
      outletName: 'Test Store',
      category: 'Flour',
      repName: 'Rep One',
      repId: '#101',
      priceTagOk: true,
      posmShelfSticker: false,
      posmWobblers: false,
      timestamp: new Date().toISOString()
    });
    assert.equal(res.success, false);
    assert.equal(res.source, 'error');
    assert.match(res.message, /VITE_N8N_WEBHOOK_URL/i);
  });

  // Geolocation returns null + 'unavailable' when GPS & outlet coordinates are absent (no 25.2854/51.5310 stamp)
  const { getAuditCoordinates } = await import('../src/services/geolocationService');
  const coords = await getAuditCoordinates(undefined);
  assert.equal(coords.latitude, null);
  assert.equal(coords.longitude, null);
  assert.equal(coords.source, 'unavailable');

  // GID "0" is accepted as valid across all Google Sheet tabs & GOOGLE_MAPS_SERVER_API_KEY alias works
  await withEnv(
    {
      SESSION_SECRET: TEST_SESSION_SECRET,
      ALLOW_DEMO_LOGIN: 'false',
      ALLOW_LOCAL_VISION_JOB_STORE: 'false',
      PJP_MASTER_SHEET_ID: TEST_PJP_SHEET_ID,
      PJP_GID_EXECUTIVES: '0',
      PJP_GID_CUSTOMER_MASTER: '0',
      PJP_GID_ASSIGNMENTS: '222',
      PJP_GID_SCHEDULE: '333',
      USE_SHEETS_V2: 'true',
      SHEETS_V2_URL: TEST_SHEETS_V2_URL,
      SHEETS_V2_API_KEY: 'v2_key',
      GOOGLE_MAPS_API_KEY: undefined,
      GOOGLE_MAPS_SERVER_API_KEY: 'legacy_server_maps_key'
    },
    async () => {
      const { getServerConfig, isExecutivesSheetConfigured, isPjpCoreConfigured, getEnvValidationReport } =
        await import('../serverConfig');
      const cfg = getServerConfig();
      assert.equal(isExecutivesSheetConfigured(cfg), true);
      assert.equal(isPjpCoreConfigured(cfg), true);
      assert.equal(cfg.googleMapsServerKey, 'legacy_server_maps_key');
      const report = getEnvValidationReport(cfg);
      assert.equal(report.okForProduction, true);
      assert.equal(report.missingMandatory.length, 0);
    }
  );
});

