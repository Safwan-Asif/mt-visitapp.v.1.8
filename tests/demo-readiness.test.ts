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

const TEST_SHEETS_V2_URL = 'https://script.google.com/macros/s/demo-readiness-v2/exec';
const TEST_SHEETS_V2_KEY = 'demo_readiness_secret_v2_key_001';
const TEST_PLANOGRAM_URL = 'https://script.google.com/macros/s/demo-readiness-planograms/exec';
const TEST_PLANOGRAM_KEY = 'demo_readiness_planogram_secret_002';

process.env.USE_SHEETS_V2 = 'true';
process.env.SHEETS_V2_URL = TEST_SHEETS_V2_URL;
process.env.SHEETS_V2_API_KEY = TEST_SHEETS_V2_KEY;
process.env.PLANOGRAMS_WEB_APP_URL = TEST_PLANOGRAM_URL;
process.env.PLANOGRAM_API_KEY = TEST_PLANOGRAM_KEY;
process.env.PJP_MASTER_SHEET_ID = 'demo-readiness-pjp-sheet-id';
process.env.PJP_GID_EXECUTIVES = '123456';
process.env.PJP_GID_CUSTOMER_MASTER = '111111';
process.env.PJP_GID_ASSIGNMENTS = '222222';
process.env.PJP_GID_SCHEDULE = '333333';
process.env.SESSION_SECRET = 'demo_readiness_test_session_secret_0123456789abcdef';
process.env.ALLOW_DEMO_LOGIN = 'false';

test('Demo Readiness: Supervisor RBAC relies exclusively on role rather than user name', async () => {
  const { isSupervisorRole } = await import('../src/types');
  const { isServerSupervisorRole } = await import('../serverAuth');

  assert.equal(isSupervisorRole('Senior Merchandiser Executive'), true);
  assert.equal(isSupervisorRole('Field Supervisor'), true);
  assert.equal(isSupervisorRole('Regional Manager'), true);
  assert.equal(isSupervisorRole('Modern Trade Executive'), false);
  assert.equal(isSupervisorRole(''), false);

  assert.equal(isServerSupervisorRole('Senior Merchandiser Executive'), true);
  assert.equal(isServerSupervisorRole('Modern Trade Executive'), false);

  const addOutletModalSrc = fs.readFileSync(path.resolve('src/components/AddOutletModal.tsx'), 'utf-8');
  assert.match(addOutletModalSrc, /isSupervisorRole/);
  assert.doesNotMatch(addOutletModalSrc, /safwan/i);

  const loginScreenSrc = fs.readFileSync(path.resolve('src/components/LoginScreen.tsx'), 'utf-8');
  assert.doesNotMatch(loginScreenSrc, /Quick Demo/i);
  assert.doesNotMatch(loginScreenSrc, /handleQuickDemo/);
});

test('Demo Readiness: Hardcoded executive profiles, static #9 fallbacks, and synthetic outlets are completely removed', async () => {
  const constantsMod = (await import('../src/constants')) as Record<string, unknown>;
  const masterDataMod = (await import('../src/data/pjpMasterData')) as Record<string, unknown>;

  assert.equal('ALL_EXECUTIVE_PROFILES' in masterDataMod, false);
  assert.equal('ALL_EXECUTIVE_PROFILES' in constantsMod, false);
  assert.equal('getInitialOutletsForExecutive' in constantsMod, false);
  assert.equal('DEFAULT_AI_COUNTS' in constantsMod, false);
  assert.equal('SAMPLE_BOUNDING_BOXES' in constantsMod, false);
  assert.equal('CATEGORY_IMAGES' in constantsMod, false);
  assert.deepEqual(constantsMod.INITIAL_OUTLETS, []);

  const checkedFiles = [
    'serverApp.ts',
    'src/constants.ts',
    'src/data/pjpMasterData.ts',
    'src/services/pjpService.ts',
    'src/services/googleSheetsService.ts',
    'src/App.tsx',
    'src/components/HomeAnalyticsScreen.tsx'
  ];

  for (const rel of checkedFiles) {
    const src = fs.readFileSync(path.resolve(rel), 'utf-8');
    assert.doesNotMatch(src, /repId\s*:\s*['"]#9['"]/, `${rel} must not contain #9 repId fallback`);
    assert.doesNotMatch(src, /\|\|\s*['"]#9['"]/, `${rel} must not default repId to #9`);
    assert.doesNotMatch(src, /SERVER_FALLBACK_EXECUTIVES/, `${rel} must not contain SERVER_FALLBACK_EXECUTIVES`);
    assert.doesNotMatch(src, /mergeExecutivesWithFallback/, `${rel} must not contain mergeExecutivesWithFallback`);
  }

  const dataSrc = fs.readFileSync(path.resolve('src/data/data.ts'), 'utf-8');
  assert.doesNotMatch(dataSrc, /MOCK_DOHA_OUTLETS/);
});

test('Demo Readiness: BRAND_MASTERS aligns Flour own brand aliases SR and PREM', async () => {
  const { BRAND_MASTERS } = await import('../src/config/masters');

  assert.ok(BRAND_MASTERS.Flour.own.includes('F1'));
  assert.ok(BRAND_MASTERS.Flour.own.includes('F2'));
  assert.ok(BRAND_MASTERS.Flour.own.includes('F3'));
  assert.ok(BRAND_MASTERS.Flour.own.includes('SR'));
  assert.ok(BRAND_MASTERS.Flour.own.includes('PREM'));
});

test('Demo Readiness: Home analytics omits simulated calendar completions, synthetic sales KPIs, and demo promos', async () => {
  const { buildExecutivePjpAnalytics, buildExecutivePjpScheduleMeta } = await import(
    '../src/utils/homeAnalyticsData'
  );

  const emptyScheduleMeta = buildExecutivePjpScheduleMeta('Unscheduled Test Rep', [], [], '#999');
  assert.deepEqual(emptyScheduleMeta.scheduleByDay, {});
  assert.equal(emptyScheduleMeta.hasVerifiedSheet2Visits, false);

  const analytics = buildExecutivePjpAnalytics(
    'Unscheduled Test Rep',
    [
      {
        id: 'out-sap-10310001',
        name: 'Test Outlet',
        code: '10310001',
        account: 'Carrefour',
        branch: 'Doha',
        sequence: '1 of 1',
        address: 'Doha, Qatar',
        status: 'Not Started',
        progress: { 'Edible Oil': 'Not Started', Flour: 'Not Started', Pasta: 'Not Started' },
        latitude: 25.28,
        longitude: 51.53
      }
    ],
    [],
    {},
    1,
    '#999'
  );

  assert.equal(analytics.competitorPromos.length, 0);
  assert.ok(analytics.allOutlets.length > 0);
  for (const outlet of analytics.allOutlets) {
    assert.equal(outlet.mtonByCategory.Flour, 0);
    assert.equal(outlet.mtonByCategory['Edible Oil'], 0);
    assert.equal(outlet.mtonByCategory.Pasta, 0);
    assert.equal(outlet.sosProvenanceByCategory.Flour, 'unavailable');
    assert.equal(outlet.sosProvenanceByCategory['Edible Oil'], 'unavailable');
    assert.equal(outlet.sosProvenanceByCategory.Pasta, 'unavailable');
    assert.equal(outlet.posmProvenance, 'unavailable');
    assert.equal(outlet.posmStates.shelfStrips, 'Not Evaluated');
    assert.equal(outlet.flyerStatus.activePct, 0);
    assert.equal(outlet.flyerStatus.missingPct, 0);
    assert.equal(outlet.lastVisitProvenance, 'unavailable');
  }
});

test('Demo Readiness: /api/health and /api/diagnostics/integrations enforce auth, RBAC, and secret redaction', async () => {
  const { createSignedSessionToken } = await import('../serverAuth');
  const { createApiApp } = await import('../serverApp');

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith(TEST_SHEETS_V2_URL)) {
      return new Response(JSON.stringify({ ok: true, status: 'healthy' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    if (url.startsWith(TEST_PLANOGRAM_URL)) {
      return new Response(
        JSON.stringify({
          ok: true,
          planograms: [{ planogram_id: 'PG-1', status: 'Active' }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('export?format=csv') || (url.includes('gviz/tq?tqx=out:csv') && url.includes('gid=123456'))) {
      return new Response(
        [
          'rep_roster,rep_id,executive,username,pin,territory,role',
          '1,19,Safwan Asif,safwan_asif,2026,Qatar Modern Trade,Senior Merchandiser Executive',
          '2,101,SHYJU PUTHALATH KUNIYIL,shyju_puthalath,2026,Al Meera & Safari Zone,Modern Trade Executive'
        ].join('\n'),
        {
          status: 200,
          headers: { 'Content-Type': 'text/csv' }
        }
      );
    }
    if (url.includes('gviz/tq?tqx=out:csv')) {
      return new Response('cust_code,cust_name\n10310001,Sample Store\n', {
        status: 200,
        headers: { 'Content-Type': 'text/csv' }
      });
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Failed to bind test server');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. /api/health
    const healthRes = await originalFetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson: any = await healthRes.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.status, 'healthy');
    assert.equal(healthJson.service, 'marviz-api');

    // 2. Unauthenticated diagnostics -> 401
    const unauthRes = await originalFetch(`${baseUrl}/api/diagnostics/integrations`);
    assert.equal(unauthRes.status, 401);

    // 3. Field executive (non-supervisor) diagnostics -> 403
    const execToken = createSignedSessionToken({
      name: 'SHYJU PUTHALATH KUNIYIL',
      username: 'shyju_puthalath',
      repId: '#101',
      territory: 'Al Meera & Safari Zone',
      role: 'Modern Trade Executive'
    });
    const execRes = await originalFetch(`${baseUrl}/api/diagnostics/integrations`, {
      headers: { Authorization: `Bearer ${execToken}` }
    });
    assert.equal(execRes.status, 403);

    // 4. Supervisor diagnostics -> 200, booleans accurate, zero leaked URLs or secrets
    const supToken = createSignedSessionToken({
      name: 'Safwan Asif',
      username: 'safwan_asif',
      repId: '#19',
      territory: 'Qatar Modern Trade',
      role: 'Senior Merchandiser Executive'
    });
    const supRes = await originalFetch(`${baseUrl}/api/diagnostics/integrations`, {
      headers: { Authorization: `Bearer ${supToken}` }
    });
    assert.equal(supRes.status, 200);
    const rawBody = await supRes.text();
    const supJson: any = JSON.parse(rawBody);

    assert.equal(supJson.ok, true);
    assert.equal(supJson.integrations.sheetsV2.configured, true);
    assert.equal(supJson.integrations.sheetsV2.reachable, true);
    assert.equal(supJson.integrations.planograms.configured, true);
    assert.equal(supJson.integrations.planograms.writeKeyConfigured, true);
    assert.equal(supJson.integrations.planograms.reachable, true);
    assert.equal(supJson.integrations.planograms.activeCount, 1);
    assert.equal(supJson.integrations.pjpMaster.sheetConfigured, true);
    assert.equal(supJson.integrations.pjpMaster.reachable, true);
    assert.equal(supJson.integrations.productMaster.productMasterConfigured, false);
    assert.equal(supJson.integrations.productMaster.outletAssortmentConfigured, false);

    assert.doesNotMatch(rawBody, /script\.google\.com/i);
    assert.doesNotMatch(rawBody, new RegExp(TEST_SHEETS_V2_KEY));
    assert.doesNotMatch(rawBody, new RegExp(TEST_PLANOGRAM_KEY));
    assert.doesNotMatch(rawBody, /n8n-wsk\.com/i);
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
