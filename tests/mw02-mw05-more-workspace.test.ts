import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import http from 'node:http';
import { registerHooks } from 'node:module';

// Stub Vite static image asset imports (.jpg/.png/.svg) when importing frontend services in Node tests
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

const TEST_SHEETS_V2_URL = 'https://script.google.com/macros/s/mw-all-sheets-v2/exec';
const TEST_SHEETS_V2_KEY = 'mw_all_v2_key_001';
const TEST_PLANOGRAM_URL = 'https://script.google.com/macros/s/mw04-planogram-gas/exec';
const TEST_PLANOGRAM_KEY = 'mw04_planogram_secret_key_777';
const TEST_PJP_SHEET_ID = 'mw-test-pjp-sheet-id';

process.env.USE_SHEETS_V2 = 'true';
process.env.SHEETS_V2_URL = TEST_SHEETS_V2_URL;
process.env.SHEETS_V2_API_KEY = TEST_SHEETS_V2_KEY;
process.env.PLANOGRAMS_WEB_APP_URL = TEST_PLANOGRAM_URL;
process.env.PLANOGRAM_API_KEY = TEST_PLANOGRAM_KEY;
process.env.PJP_MASTER_SHEET_ID = TEST_PJP_SHEET_ID;
process.env.PJP_GID_EXECUTIVES = '111222333';
process.env.SESSION_SECRET = 'mw_all_test_session_secret_0123456789abcdef';

import { QFI_PRODUCT_CATALOGUE } from '../src/data/productCatalogue';
import type { LivePjpDataset } from '../src/services/pjpService';
import type { Outlet, PlanogramRecord, ProductMasterRecord, OutletAssortmentRecord } from '../src/types';

const VALID_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

/**
 * In-memory sandbox for executing /google-sheets-planogram/Code.gs directly
 */
function createPlanogramGasSandbox() {
  const rows: any[][] = [];
  const props = new Map<string, string>([['PLANOGRAM_API_KEY', TEST_PLANOGRAM_KEY]]);
  let uuidSeq = 1;

  const sheetMock = {
    getName: () => 'Planograms',
    getLastRow: () => rows.length,
    getLastColumn: () => (rows.length > 0 ? Math.max(...rows.map((r) => r.length)) : 0),
    setFrozenRows: () => {},
    appendRow: (r: any[]) => {
      rows.push([...r]);
    },
    getRange: (startRow: number, startCol: number, numRows: number, numCols: number) => ({
      getValues: () => {
        const out: any[][] = [];
        for (let r = 0; r < numRows; r++) {
          const rowArr = rows[startRow - 1 + r] || [];
          const slice: any[] = [];
          for (let c = 0; c < numCols; c++) {
            const v = rowArr[startCol - 1 + c];
            slice.push(v === undefined ? '' : v);
          }
          out.push(slice);
        }
        return out;
      },
      setValues: (vals: any[][]) => {
        for (let r = 0; r < vals.length; r++) {
          const rowIdx = startRow - 1 + r;
          while (rows.length <= rowIdx) rows.push([]);
          for (let c = 0; c < vals[r].length; c++) {
            rows[rowIdx][startCol - 1 + c] = vals[r][c];
          }
        }
      }
    })
  };

  const sandbox: Record<string, any> = {
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k: string) => props.get(k) ?? null
      })
    },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({
        getSheetByName: (name: string) => (name === 'Planograms' ? sheetMock : null),
        getSheets: () => [sheetMock],
        insertSheet: () => sheetMock
      })
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => true,
        releaseLock: () => {}
      })
    },
    Utilities: {
      getUuid: () => `AA${String(uuidSeq++).padStart(4, '0')}BBCCDD`
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (txt: string) => ({
        _text: txt,
        setMimeType: () => ({ getContent: () => txt })
      })
    }
  };

  const code = fs.readFileSync(path.resolve('google-sheets-planogram/Code.gs'), 'utf-8');
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);

  return {
    rows,
    callPost: (payload: Record<string, any>) => {
      const res = sandbox.doPost({ postData: { contents: JSON.stringify(payload) } });
      return JSON.parse(res.getContent());
    }
  };
}

// Minimal localStorage polyfill for Node unit tests
function installMockLocalStorage() {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear()
  };
  return store;
}

test('MW-01/MW-02/MW-03/MW-04/MW-05 Comprehensive Integration & Regression Suite', async (t) => {
  const { createSignedSessionToken } = await import('../serverAuth');
  const { createApiApp } = await import('../serverApp');
  const { evaluatePlanogramCompliance } = await import('../src/services/planogramService');
  const { evaluateFocusSkuCompliance, resolveOutletSkuRequirements } = await import('../src/services/productMasterService');
  const { buildSafePerformancePortalUrl } = await import('../src/components/PerformancePortalScreen');
  const { readStoredUserPrefs, writeStoredUserPrefs } = await import('../src/ThemeContext');

  const execToken = createSignedSessionToken({
    name: 'Safwan Asif',
    username: 'safwan',
    role: 'Sales Executive',
    territory: 'Doha North',
    repId: '#101'
  });

  const supToken = createSignedSessionToken({
    name: 'Tariq Al-Mansoor',
    username: 'tariq.sup',
    role: 'Modern Trade Supervisor',
    territory: 'All Qatar',
    repId: '#901'
  });

  const planogramGas = createPlanogramGasSandbox();

  // Seed one active legacy v1 planogram into the Planogram GAS sandbox
  const setupRes = planogramGas.callPost({
    action: 'setup_schema',
    api_key: TEST_PLANOGRAM_KEY
  });
  assert.equal(setupRes.ok, true);

  let mockProductCsv = [
    'sku_code,sap_item_code,barcode,sku_name,brand,brand_color,category,sub_category,pack_size,packaging_config,unit_weight_g,focus_sku,oos_tracking_enabled,detection_granularity,status,packshot_url,description,effective_from,updated_at',
    'QFI-FLR-001,1000451,6291000123456,QFM Patent Flour 5kg,QFM,#0066FF,Flour,Patent Flour,5 kg,4 x 5 kg,5000,TRUE,TRUE,brand_level,Active,https://example.com/qfm5kg.jpg,Core hypermarket patent flour,2026-01-01,2026-05-01'
  ].join('\n');

  let mockAssortmentCsv = [
    'assortment_id,sap_code,sku_code,mandatory_flag,focus_sku,target_facings,planogram_row,listing_status,effective_from,effective_to,notes,updated_at',
    'ASRT-001,200001,QFI-FLR-001,TRUE,TRUE,6,2,Listed,2026-01-01,,Core SKU,2026-05-01'
  ].join('\n');

  let sheetsV2VerifyCalled = false;
  let sheetsV2FetchContentCalled = false;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : String(input?.url || '');

    // Intercept MW-04 Planogram Apps Script
    if (url.startsWith(TEST_PLANOGRAM_URL)) {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const out = planogramGas.callPost(body);
      return new Response(JSON.stringify(out), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // Intercept MW-01 Sheets V2 verify_drive_file_owner & fetch_drive_file_content (GET query params or POST body)
    if (url.startsWith(TEST_SHEETS_V2_URL)) {
      const parsedUrl = new URL(url);
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const action = String(body.action || parsedUrl.searchParams.get('action') || '');
      const fileIdParam = String(body.file_id || parsedUrl.searchParams.get('file_id') || '');
      const repIdParam = String(body.rep_id || parsedUrl.searchParams.get('rep_id') || '');
      if (action === 'verify_drive_file_owner') {
        sheetsV2VerifyCalled = true;
        const authorized =
          fileIdParam === '12345678901234567890123456789012' && repIdParam.includes('101');
        return new Response(JSON.stringify({ ok: true, authorized, source: 'field_requests' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (action === 'fetch_drive_file_content') {
        sheetsV2FetchContentCalled = true;
        return new Response(
          JSON.stringify({
            ok: true,
            file_id: fileIdParam,
            mime_type: 'image/png',
            file_name: 'evidence_private.png',
            data_base64: VALID_PNG_BYTES.toString('base64')
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true, version: 'v1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // Simulate private Drive direct URL returning 403/HTML so server falls back to GAS streaming
    if (
      url.includes('drive.google.com/uc') ||
      url.includes('drive.google.com/thumbnail') ||
      url.includes('drive.usercontent.google.com') ||
      url.includes('lh3.googleusercontent.com')
    ) {
      return new Response('<html>Sign in to Google</html>', {
        status: 403,
        headers: { 'Content-Type': 'text/html' }
      });
    }

    // Intercept Executives CSV for authoritative session verification
    if (url.includes(TEST_PJP_SHEET_ID) && url.includes('gid=111222333')) {
      return new Response(
        [
          'rep_id,executive,username,role,territory,pin',
          '101,Safwan Asif,safwan,Sales Executive,Doha North,2026',
          '901,Tariq Al-Mansoor,tariq.sup,Modern Trade Supervisor,All Qatar,2026'
        ].join('\n'),
        {
          status: 200,
          headers: { 'Content-Type': 'text/csv' }
        }
      );
    }

    // Intercept MW-03 PJP Master Data Google Sheet CSV exports
    if (url.includes(TEST_PJP_SHEET_ID) && url.includes('Product_Master')) {
      return new Response(mockProductCsv, {
        status: 200,
        headers: { 'Content-Type': 'text/csv' }
      });
    }
    if (url.includes(TEST_PJP_SHEET_ID) && url.includes('Outlet_Assortment')) {
      return new Response(mockAssortmentCsv, {
        status: 200,
        headers: { 'Content-Type': 'text/csv' }
      });
    }

    return originalFetch(input, init);
  }) as typeof fetch;

  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  t.after(async () => {
    globalThis.fetch = originalFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  // ── MW-01 & MW-02: Private Drive Streaming + Scalable Owner Check (>250 photos) ──
  await t.test('MW-01/MW-02: Private Drive image streams via GAS + supports authenticated download', async () => {
    const fileId = '12345678901234567890123456789012';
    const res = await originalFetch(
      `${baseUrl}/api/drive/image?id=${fileId}&download=1&filename=shelf_evidence.png`,
      { headers: { Authorization: `Bearer ${execToken}` } }
    );
    assert.equal(res.status, 200);
    assert.equal(sheetsV2VerifyCalled, true);
    assert.equal(sheetsV2FetchContentCalled, true);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.match(String(res.headers.get('content-disposition') || ''), /attachment; filename="shelf_evidence\.png"/);
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.deepEqual(bytes, VALID_PNG_BYTES);

    // Unauthorized file ID must return 403 for executive
    const forbidden = await originalFetch(`${baseUrl}/api/drive/image?id=99999999999999999999999999999999`, {
      headers: { Authorization: `Bearer ${execToken}` }
    });
    assert.equal(forbidden.status, 403);
  });

  // ── MW-02: Outlet Directory Complete Master & Supervisor Scoping ──
  await t.test('MW-02: Outlet Directory returns full assigned master for exec and complete team directory for supervisor', async () => {
    const { buildAssignedOutletPoolForExecutive } = await import('../src/services/pjpService');
    const dataset: LivePjpDataset = {
      source: 'live',
      fetchedAt: Date.now(),
      executives: [
        { repId: '#101', rawRepId: '101', name: 'Safwan Asif', username: 'safwan', role: 'Sales Executive', territory: 'North' },
        { repId: '#102', rawRepId: '102', name: 'Bilal Khan', username: 'bilal', role: 'Sales Executive', territory: 'South' }
      ],
      customerMaster: [
        { sapCode: '200001', custName: 'Lulu Al Khor', account: 'Lulu', branch: 'Al Khor', area: 'North', channel: 'Hypermarket', latitude: 25.68, longitude: 51.5, status: 'Active' },
        { sapCode: '200002', custName: 'Carrefour Landmark', account: 'Carrefour', branch: 'Landmark', area: 'North', channel: 'Hypermarket', latitude: 25.33, longitude: 51.46, status: 'Active' },
        { sapCode: '200003', custName: 'Monoprix Pearl', account: 'Monoprix', branch: 'Pearl', area: 'South', channel: 'Supermarket', latitude: 25.37, longitude: 51.55, status: 'Active' }
      ],
      assignments: [
        { month: '2026-05', sapCode: '200001', repId: '#101', executive: 'Safwan Asif', isActive: true },
        { month: '2026-05', sapCode: '200002', repId: '#101', executive: 'Safwan Asif', isActive: true },
        { month: '2026-05', sapCode: '200003', repId: '#102', executive: 'Bilal Khan', isActive: true }
      ],
      scheduleRows: [
        { date: '2026-05-04', day: 'Monday', sapCode: '200001', repId: '#101', executive: 'Safwan Asif', visitOrder: 1, plannedCategories: ['Flour', 'Edible Oil', 'Pasta'] }
      ],
      visits: [],
      masterOutlets: []
    };

    const execPool = buildAssignedOutletPoolForExecutive({
      executive: { name: 'Safwan Asif', username: 'safwan', role: 'Sales Executive', territory: 'North', repId: '#101' },
      dataset,
      appOutlets: []
    });
    assert.equal(execPool.length, 2, 'Executive must see ALL assigned outlets (200001 & 200002), not just today PJP stop');
    assert.deepEqual(execPool.map((o) => o.code).sort(), ['200001', '200002']);

    const supPool = buildAssignedOutletPoolForExecutive({
      executive: { name: 'Tariq Al-Mansoor', username: 'tariq.sup', role: 'Modern Trade Supervisor', territory: 'All', repId: '#901' },
      dataset,
      appOutlets: []
    });
    assert.equal(supPool.length, 3, 'Supervisor must see complete authorized team directory');
  });

  // ── MW-02: Visit History Source Verification (Zero Planogram -> Focus SKU substitution) ──
  await t.test('MW-02: VisitLogsModule never substitutes Planogram Compliance for Focus SKU Compliance', () => {
    const visitLogsSrc = fs.readFileSync(path.resolve('src/components/more/VisitLogsModule.tsx'), 'utf-8');
    assert.equal(
      /focusSkuCompliancePct:\s*planogramPct/.test(visitLogsSrc),
      false,
      'VisitLogsModule must never assign planogramPct to focusSkuCompliancePct'
    );
    assert.match(visitLogsSrc, /Our Market Intel/);
    assert.match(visitLogsSrc, /Competitor Intel/);
    assert.match(visitLogsSrc, /New Product Intel/);
    assert.match(visitLogsSrc, /Store \/ Backroom Intel/);
    assert.match(visitLogsSrc, /Sales \/ Order Intel/);
  });

  // ── MW-03: Zero Synthetic Products + Live Authenticated Product Master API + Brand vs SKU helper ──
  await t.test('MW-03: Zero synthetic SKUs, authenticated /api/products & /api/products/assortment, and brand vs SKU granularity', async () => {
    assert.equal(QFI_PRODUCT_CATALOGUE.length, 0, 'All synthetic hardcoded SKUs must be removed');

    const unauth = await originalFetch(`${baseUrl}/api/products`);
    assert.equal(unauth.status, 401);

    const prodRes = await originalFetch(`${baseUrl}/api/products?force=1`, {
      headers: { Authorization: `Bearer ${execToken}` }
    });
    assert.equal(prodRes.status, 200);
    const prodJson = await prodRes.json();
    assert.equal(prodJson.ok, true);
    assert.equal(prodJson.configured, true);
    assert.equal(prodJson.products.length, 1);
    assert.equal(prodJson.products[0].skuCode, 'QFI-FLR-001');
    assert.equal(prodJson.products[0].detectionGranularity, 'brand_level');

    const asrtRes = await originalFetch(`${baseUrl}/api/products/assortment?sapCode=200001&force=1`, {
      headers: { Authorization: `Bearer ${execToken}` }
    });
    assert.equal(asrtRes.status, 200);
    const asrtJson = await asrtRes.json();
    assert.equal(asrtJson.ok, true);
    assert.equal(asrtJson.assortment.length, 1);
    assert.equal(asrtJson.assortment[0].mandatoryFlag, true);

    // Verify brand-level vs SKU-level Focus SKU compliance distinction
    const products: ProductMasterRecord[] = prodJson.products;
    const assortment: OutletAssortmentRecord[] = asrtJson.assortment;
    const reqSummary = resolveOutletSkuRequirements({
      sapCode: '200001',
      category: 'Flour',
      products,
      assortment
    });
    assert.equal(reqSummary.detectionCapability, 'brand_level');
    assert.equal(reqSummary.focusSkus.length, 1);

    const evalNoSku = evaluateFocusSkuCompliance({
      sapCode: '200001',
      category: 'Flour',
      products,
      assortment
    });
    assert.equal(
      evalNoSku.focusSkuCompliancePct,
      null,
      'Must return null (N/A) when only brand-level Vision AI exists and no SKU-level check was recorded'
    );

    const evalWithSku = evaluateFocusSkuCompliance({
      sapCode: '200001',
      category: 'Flour',
      products,
      assortment,
      confirmedPresentSkuCodes: ['QFI-FLR-001']
    });
    assert.equal(evalWithSku.focusSkuCompliancePct, 100);
  });

  // ── MW-04: Governed Planogram RBAC, 5-State Lifecycle, Atomic Superseding & KPI Regression ──
  await t.test('MW-04: Supervisor RBAC, 5-state lifecycle (Draft->Approved->Active->Superseded), and atomic superseding', async () => {
    // 1. Unauthenticated blocked
    const unauth = await originalFetch(`${baseUrl}/api/planograms`);
    assert.equal(unauth.status, 401);

    // 2. Executive cannot create planogram (403)
    const execCreate = await originalFetch(`${baseUrl}/api/planograms`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sap_code: '200001', cust_name: 'Lulu Al Khor', category: 'Flour', brand_totals_json: { QFM: 10 }, total_faces: 10 })
    });
    assert.equal(execCreate.status, 403);

    // 3. Supervisor creates v1 Draft
    const createV1 = await originalFetch(`${baseUrl}/api/planograms`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${supToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sap_code: '200001',
        cust_name: 'Lulu Al Khor',
        category: 'Flour',
        target_sos: 45,
        bays_json: [{ bayIndex: 1, label: 'Bay 1', rows: [{ row: 1, faces: { QFM: 6, OTHER: 4 } }] }],
        brand_totals_json: { QFM: 6, OTHER: 4 },
        total_faces: 10,
        rows_found: 1,
        change_request_id: 'REQ-0001'
      })
    });
    assert.equal(createV1.status, 201);
    const v1Json = await createV1.json();
    assert.equal(v1Json.ok, true);
    assert.equal(v1Json.planogram.status, 'Draft');
    assert.equal(v1Json.planogram.version, 1);
    const v1Id = v1Json.planogram.planogram_id;

    // 4. Executive cannot see Draft planogram even with includeHistory=1
    const execList = await originalFetch(`${baseUrl}/api/planograms?includeHistory=1&force=1`, {
      headers: { Authorization: `Bearer ${execToken}` }
    });
    const execListJson = await execList.json();
    assert.equal(execListJson.planograms.length, 0);

    // 5. Invalid jump Draft -> Active rejected (400)
    const badJump = await originalFetch(`${baseUrl}/api/planograms/${encodeURIComponent(v1Id)}/status`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${supToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentStatus: 'Draft', nextStatus: 'Active' })
    });
    assert.equal(badJump.status, 400);

    // 6. Draft -> Approved -> Active succeeds
    const approveV1 = await originalFetch(`${baseUrl}/api/planograms/${encodeURIComponent(v1Id)}/status`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${supToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentStatus: 'Draft', nextStatus: 'Approved' })
    });
    assert.equal(approveV1.status, 200);
    const approveV1Json = await approveV1.json();
    assert.equal(approveV1Json.planogram.status, 'Approved');
    assert.ok(approveV1Json.planogram.approved_by);

    const activateV1 = await originalFetch(`${baseUrl}/api/planograms/${encodeURIComponent(v1Id)}/status`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${supToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentStatus: 'Approved', nextStatus: 'Active' })
    });
    assert.equal(activateV1.status, 200);

    // 7. Create v2 Draft -> Approve -> Activate atomically supersedes v1!
    const createV2 = await originalFetch(`${baseUrl}/api/planograms`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${supToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sap_code: '200001',
        cust_name: 'Lulu Al Khor',
        category: 'Flour',
        bays_json: [{ bayIndex: 1, label: 'Bay 1', rows: [{ row: 1, faces: { QFM: 8, OTHER: 2 } }] }],
        brand_totals_json: { QFM: 8, OTHER: 2 },
        total_faces: 10,
        rows_found: 1
      })
    });
    assert.equal(createV2.status, 201);
    const v2Id = (await createV2.json()).planogram.planogram_id;

    await originalFetch(`${baseUrl}/api/planograms/${encodeURIComponent(v2Id)}/status`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${supToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentStatus: 'Draft', nextStatus: 'Approved' })
    });
    const activateV2 = await originalFetch(`${baseUrl}/api/planograms/${encodeURIComponent(v2Id)}/status`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${supToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentStatus: 'Approved', nextStatus: 'Active' })
    });
    assert.equal(activateV2.status, 200);
    const activateV2Json = await activateV2.json();
    assert.deepEqual(activateV2Json.supersededIds, [v1Id], 'Activating v2 must atomically supersede v1');
  });

  await t.test('MW-04 Regression: evaluatePlanogramCompliance math preserved identically', () => {
    const outlet: Outlet = {
      id: 'out-sap-200001',
      code: '200001',
      name: 'Lulu Al Khor',
      branch: 'Al Khor',
      sequence: '1 of 1',
      address: 'Al Khor, Qatar',
      status: 'In Progress',
      progress: { Flour: 'Not Started', 'Edible Oil': 'Not Started', Pasta: 'Not Started' }
    };
    const planogram: PlanogramRecord = {
      planogram_id: 'PLG-TEST-1',
      sap_code: '200001',
      cust_name: 'Lulu Al Khor',
      category: 'Flour',
      version: 2,
      status: 'active',
      bays_json: [{ bayIndex: 1, label: 'Bay 1', rows: [{ row: 1, faces: { F1: 6, F2: 4, OTHER: 10 } }] }],
      brand_totals_json: { F1: 6, F2: 4, OTHER: 10 },
      total_faces: 20,
      rows_found: 1,
      target_sos: 50
    };
    const res = evaluatePlanogramCompliance({
      outlet,
      category: 'Flour',
      planogram,
      confirmedCounts: { F1: 6, F2: 4, OTHER: 10 },
      initialAiCounts: { F1: 6, F2: 4, OTHER: 10 },
      actualTotalFacings: 20,
      actualPrimarySharePct: 50,
      baySessions: [{ key: 'bay1', label: 'Bay 1', planRows: [{ row: 1, faces: { F1: 6, F2: 4, OTHER: 10 } }] }]
    });
    assert.equal(res.hasPlanogram, true);
    assert.equal(res.brandWisePct, 100);
    assert.equal(res.companyWisePct, 100);
    assert.equal(res.overallScore, 100);
    assert.equal(res.overallStatus, 'COMPLIANT');

    // Also verify 70% missing-brand cap remains intact when a planned QFI own-brand has 0 actual faces
    const missingRes = evaluatePlanogramCompliance({
      outlet,
      category: 'Flour',
      planogram,
      confirmedCounts: { F1: 10, F2: 0, OTHER: 10 },
      initialAiCounts: { F1: 10, F2: 0, OTHER: 10 },
      actualTotalFacings: 20,
      actualPrimarySharePct: 50,
      baySessions: [{ key: 'bay1', label: 'Bay 1', planRows: [{ row: 1, faces: { F1: 10, OTHER: 10 } }] }]
    });
    assert.equal(missingRes.missingBrandCapApplied, true);
    assert.equal(missingRes.overallScore, 70);
  });

  // ── MW-05: Per-User Settings, No Double-Scaling, Hardened Performance URL, Zero Fake Support Contacts ──
  await t.test('MW-05: Per-user preferences isolation, Live Preview fix, hardened portal URL, no fabricated contacts', () => {
    installMockLocalStorage();
    writeStoredUserPrefs('safwan', { theme: 'light', textScale: 1.2 });
    writeStoredUserPrefs('bilal', { theme: 'dark', textScale: 0.9 });

    assert.deepEqual(readStoredUserPrefs('safwan'), { theme: 'light', textScale: 1.2 });
    assert.deepEqual(readStoredUserPrefs('bilal'), { theme: 'dark', textScale: 0.9 });
    assert.deepEqual(readStoredUserPrefs('newuser'), { theme: 'dark', textScale: 1.0 });

    const safeUnconfigured = buildSafePerformancePortalUrl(undefined, { repId: '#101', name: 'Safwan Asif' });
    assert.equal(safeUnconfigured.configured, false);
    assert.equal(safeUnconfigured.rejected, false);
    assert.equal(safeUnconfigured.url, '');

    const blockedHttp = buildSafePerformancePortalUrl('http://evil.example.com/?token=secret123', { repId: '#101', name: 'Safwan' });
    assert.equal(blockedHttp.configured, true);
    assert.equal(blockedHttp.rejected, true);
    assert.equal(blockedHttp.url, '');
    assert.equal(blockedHttp.url.includes('secret123'), false);

    const strippedToken = buildSafePerformancePortalUrl('https://portal.example.com/?token=leak&api_key=bad', { repId: '#101', name: 'Safwan' });
    assert.equal(strippedToken.configured, true);
    assert.equal(strippedToken.rejected, false);
    assert.match(strippedToken.url, /^https:\/\/portal\.example\.com\//);
    assert.match(strippedToken.url, /repId=%23101/);
    assert.equal(strippedToken.url.includes('leak'), false);
    assert.equal(strippedToken.url.includes('api_key'), false);

    const helpSrc = fs.readFileSync(path.resolve('src/components/more/HelpSupportModule.tsx'), 'utf-8');
    assert.equal(helpSrc.includes('+974 4400 2026'), false, 'Fabricated phone number must be removed');
    assert.equal(helpSrc.includes('mt.supervisor@qfi.qa'), false, 'Fabricated email must be removed');

    const settingsSrc = fs.readFileSync(path.resolve('src/components/more/SettingsModule.tsx'), 'utf-8');
    assert.equal(settingsSrc.includes('1.05 * textScale'), false, 'Live Preview double-scaling must be removed');
    assert.equal(settingsSrc.includes('0.82 * textScale'), false, 'Live Preview double-scaling must be removed');
  });
});
