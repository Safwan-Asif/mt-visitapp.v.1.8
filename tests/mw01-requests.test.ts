import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import http from 'node:http';
import crypto from 'node:crypto';

// Configure Sheets V2 env vars BEFORE importing serverApp
const TEST_GAS_URL = 'https://script.google.com/macros/s/mw01-test-harness/exec';
const TEST_GAS_API_KEY = 'mw01_test_sheets_v2_api_key_999';
const TEST_PJP_SHEET_ID = 'mw01-test-pjp-sheet-id';
process.env.USE_SHEETS_V2 = 'true';
process.env.SHEETS_V2_URL = TEST_GAS_URL;
process.env.SHEETS_V2_API_KEY = TEST_GAS_API_KEY;
process.env.PJP_MASTER_SHEET_ID = TEST_PJP_SHEET_ID;
process.env.PJP_GID_EXECUTIVES = '999888777';
process.env.SESSION_SECRET = 'mw01_test_session_secret_0123456789abcdef';

// Minimal valid 1x1 PNG binary (valid PNG magic bytes)
const VALID_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);
const VALID_PNG_DATA_URL = `data:image/png;base64,${VALID_PNG_BYTES.toString('base64')}`;

// Valid JPEG header bytes for testing second format
const VALID_JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
const VALID_JPEG_DATA_URL = `data:image/jpeg;base64,${VALID_JPEG_BYTES.toString('base64')}`;

// Fake image: claims image/png MIME but contains plain text (bad magic bytes)
const FAKE_MIME_DATA_URL = `data:image/png;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`;

interface InMemorySheet {
  name: string;
  rows: any[][];
}

function createGasV2Sandbox() {
  const sheets = new Map<string, InMemorySheet>();
  const scriptProps = new Map<string, string>([['API_KEY', TEST_GAS_API_KEY]]);

  let driveSeq = 0;
  const driveFilesById = new Map<
    string,
    { id: string; name: string; mimeType: string; bytes: Buffer; url: string; folderId: string; trashed: boolean; lastUpdated: Date }
  >();
  const driveFoldersById = new Map<
    string,
    { id: string; name: string; parentId: string | null }
  >();

  function makeIterator<T>(items: T[]) {
    let idx = 0;
    return {
      hasNext: () => idx < items.length,
      next: () => items[idx++]
    };
  }

  function wrapDriveFile(rec: {
    id: string;
    name: string;
    mimeType: string;
    bytes: Buffer;
    url: string;
    folderId: string;
    trashed: boolean;
    lastUpdated: Date;
  }) {
    return {
      getId: () => rec.id,
      getName: () => rec.name,
      getUrl: () => rec.url,
      getLastUpdated: () => rec.lastUpdated,
      isTrashed: () => rec.trashed,
      setTrashed: (v: boolean) => {
        rec.trashed = Boolean(v);
      },
      setSharing: () => {},
      getParents: () => makeIterator([]),
      makeCopy: (copyName: string) => {
        driveSeq += 1;
        const copyId = `backup_ss_${driveSeq}`;
        const copyRec = {
          id: copyId,
          name: copyName,
          mimeType: rec.mimeType,
          bytes: Buffer.from(rec.bytes),
          url: `https://docs.google.com/spreadsheets/d/${copyId}/edit`,
          folderId: rec.folderId,
          trashed: false,
          lastUpdated: new Date()
        };
        driveFilesById.set(copyId, copyRec);
        return wrapDriveFile(copyRec);
      }
    };
  }

  function wrapDriveFolder(folder: { id: string; name: string; parentId: string | null }) {
    return {
      getId: () => folder.id,
      getName: () => folder.name,
      getFoldersByName: (name: string) => {
        const matches = Array.from(driveFoldersById.values())
          .filter((f) => f.parentId === folder.id && f.name === name)
          .map(wrapDriveFolder);
        return makeIterator(matches);
      },
      getFolders: () => {
        const matches = Array.from(driveFoldersById.values())
          .filter((f) => f.parentId === folder.id)
          .map(wrapDriveFolder);
        return makeIterator(matches);
      },
      createFolder: (name: string) => {
        driveSeq += 1;
        const created = { id: `folder_${driveSeq}`, name, parentId: folder.id };
        driveFoldersById.set(created.id, created);
        return wrapDriveFolder(created);
      },
      getFilesByName: (name: string) => {
        const matches = Array.from(driveFilesById.values())
          .filter((f) => f.folderId === folder.id && f.name === name && !f.trashed)
          .map(wrapDriveFile);
        return makeIterator(matches);
      },
      getFiles: () => {
        const matches = Array.from(driveFilesById.values())
          .filter((f) => f.folderId === folder.id && !f.trashed)
          .map(wrapDriveFile);
        return makeIterator(matches);
      },
      createFile: (blob: { bytes: Buffer; mimeType: string; name: string }) => {
        driveSeq += 1;
        const id = `drive_req_file_${String(driveSeq).padStart(4, '0')}`;
        const rec = {
          id,
          name: blob.name,
          mimeType: blob.mimeType,
          bytes: Buffer.from(blob.bytes),
          url: `https://drive.google.com/file/d/${id}/view`,
          folderId: folder.id,
          trashed: false,
          lastUpdated: new Date()
        };
        driveFilesById.set(id, rec);
        return wrapDriveFile(rec);
      }
    };
  }

  const rootFolder = { id: 'root', name: 'My Drive', parentId: null };
  driveFoldersById.set('root', rootFolder);
  // Seed the spreadsheet file itself in DriveApp so createPreMigrationBackup can copy it
  driveFilesById.set('mw01_test_audit_spreadsheet_id', {
    id: 'mw01_test_audit_spreadsheet_id',
    name: 'MARVIZ_AUDIT_V2_TEST',
    mimeType: 'application/vnd.google-apps.spreadsheet',
    bytes: Buffer.alloc(0),
    url: 'https://docs.google.com/spreadsheets/d/mw01_test_audit_spreadsheet_id/edit',
    folderId: 'root',
    trashed: false,
    lastUpdated: new Date()
  });

  function wrapSheet(sheetData: InMemorySheet) {
    const ensureCell = (rIdx: number, cIdx: number) => {
      while (sheetData.rows.length <= rIdx) sheetData.rows.push([]);
      while (sheetData.rows[rIdx].length <= cIdx) sheetData.rows[rIdx].push('');
    };

    const api: any = {
      getName: () => sheetData.name,
      setName: (newName: string) => {
        sheets.delete(sheetData.name);
        sheetData.name = newName;
        sheets.set(newName, sheetData);
      },
      getLastRow: () => sheetData.rows.length,
      getLastColumn: () =>
        sheetData.rows.reduce((max, row) => Math.max(max, row.length), 0),
      getMaxColumns: () => Math.max(26, sheetData.rows.reduce((max, row) => Math.max(max, row.length), 0)),
      getMaxRows: () => Math.max(1000, sheetData.rows.length),
      insertColumnsAfter: () => {},
      setTabColor: () => {},
      setColumnWidth: () => {},
      appendRow: (row: any[]) => {
        sheetData.rows.push([...row]);
      },
      deleteRows: (startRow: number, howMany: number) => {
        sheetData.rows.splice(startRow - 1, howMany);
      },
      setFrozenRows: () => {},
      autoResizeColumns: () => {},
      copyTo: () => {
        const copyName = `Copy of ${sheetData.name}`;
        const copy: InMemorySheet = {
          name: copyName,
          rows: sheetData.rows.map((r) => [...r])
        };
        sheets.set(copyName, copy);
        return wrapSheet(copy);
      },
      getRange: (row: number, col: number, numRows = 1, numCols = 1) => ({
        getValues: () => {
          const out: any[][] = [];
          for (let r = 0; r < numRows; r++) {
            const line: any[] = [];
            for (let c = 0; c < numCols; c++) {
              const rIdx = row - 1 + r;
              const cIdx = col - 1 + c;
              line.push(
                sheetData.rows[rIdx] && sheetData.rows[rIdx][cIdx] !== undefined
                  ? sheetData.rows[rIdx][cIdx]
                  : ''
              );
            }
            out.push(line);
          }
          return out;
        },
        getValue: () => {
          const rIdx = row - 1;
          const cIdx = col - 1;
          return sheetData.rows[rIdx] && sheetData.rows[rIdx][cIdx] !== undefined
            ? sheetData.rows[rIdx][cIdx]
            : '';
        },
        setValues: (vals: any[][]) => {
          for (let r = 0; r < vals.length; r++) {
            for (let c = 0; c < vals[r].length; c++) {
              ensureCell(row - 1 + r, col - 1 + c);
              sheetData.rows[row - 1 + r][col - 1 + c] = vals[r][c];
            }
          }
        },
        setValue: (val: any) => {
          ensureCell(row - 1, col - 1);
          sheetData.rows[row - 1][col - 1] = val;
        },
        setFontWeight: function () {
          return this;
        },
        setFontSize: function () {
          return this;
        },
        setBackground: function () {
          return this;
        },
        setFontColor: function () {
          return this;
        },
        setHorizontalAlignment: function () {
          return this;
        },
        setVerticalAlignment: function () {
          return this;
        },
        setWrap: function () {
          return this;
        },
        setBorder: function () {
          return this;
        },
        setNumberFormat: function () {
          return this;
        }
      })
    };
    return api;
  }

  const ssApi = {
    getId: () => 'mw01_test_audit_spreadsheet_id',
    getName: () => 'MARVIZ_AUDIT_V2_TEST',
    getSheetByName: (name: string) => {
      const s = sheets.get(name);
      return s ? wrapSheet(s) : null;
    },
    insertSheet: (name: string) => {
      const s: InMemorySheet = { name, rows: [] };
      sheets.set(name, s);
      return wrapSheet(s);
    },
    getSheets: () => Array.from(sheets.values()).map(wrapSheet)
  };

  let locked = false;

  const sandbox: Record<string, any> = {
    console,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    RegExp,
    Error,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    encodeURIComponent,
    decodeURIComponent,
    Logger: { log: () => {} },
    Session: { getScriptTimeZone: () => 'Asia/Qatar' },
    SpreadsheetApp: {
      openById: () => ssApi,
      getActiveSpreadsheet: () => ssApi,
      flush: () => {}
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k: string) => (scriptProps.has(k) ? scriptProps.get(k)! : null),
        setProperty: (k: string, v: string) => {
          scriptProps.set(k, String(v));
        },
        deleteProperty: (k: string) => {
          scriptProps.delete(k);
        }
      })
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => {
          if (locked) return false;
          locked = true;
          return true;
        },
        waitLock: () => {
          if (locked) throw new Error('Could not obtain lock');
          locked = true;
        },
        releaseLock: () => {
          locked = false;
        }
      })
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (txt: string) => ({
        _text: txt,
        setMimeType: function () {
          return this;
        },
        getContent: function () {
          return this._text;
        }
      })
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' },
      getUuid: () => crypto.randomUUID(),
      base64Decode: (b64: string) => Buffer.from(b64, 'base64'),
      newBlob: (bytes: Buffer, mimeType: string, name: string) => ({
        bytes: Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes),
        mimeType,
        name
      }),
      computeDigest: (_alg: string, bytes: Buffer) => {
        const digest = crypto.createHash('sha256').update(bytes).digest();
        return Array.from(digest);
      },
      formatDate: (d: Date, _tz: string, fmt: string) => {
        const y = d.getUTCFullYear();
        const m = String(d.getUTCMonth() + 1).padStart(2, '0');
        const day = String(d.getUTCDate()).padStart(2, '0');
        const h = String(d.getUTCHours()).padStart(2, '0');
        const min = String(d.getUTCMinutes()).padStart(2, '0');
        const s = String(d.getUTCSeconds()).padStart(2, '0');
        return fmt
          .replace('yyyy', String(y))
          .replace('MM', m)
          .replace('dd', day)
          .replace('HH', h)
          .replace('mm', min)
          .replace('ss', s);
      },
      sleep: () => {}
    },
    DriveApp: {
      Access: { ANYONE_WITH_LINK: 'ANYONE_WITH_LINK' },
      Permission: { VIEW: 'VIEW' },
      getRootFolder: () => wrapDriveFolder(rootFolder),
      getFoldersByName: (name: string) => wrapDriveFolder(rootFolder).getFoldersByName(name),
      createFolder: (name: string) => wrapDriveFolder(rootFolder).createFolder(name),
      getFolderById: (id: string) => {
        const f = driveFoldersById.get(id);
        if (!f) throw new Error('Folder not found');
        return wrapDriveFolder(f);
      },
      getFileById: (id: string) => {
        const f = driveFilesById.get(id);
        if (!f) throw new Error('File not found');
        return wrapDriveFile(f);
      }
    }
  };

  const gasCodePath = path.resolve(process.cwd(), 'google-sheets-v2/Code.gs');
  const gasSource = fs.readFileSync(gasCodePath, 'utf8');
  vm.createContext(sandbox);
  vm.runInContext(gasSource, sandbox, { filename: 'google-sheets-v2/Code.gs' });

  return {
    sandbox,
    sheets,
    driveFilesById,
    scriptProps,
    invokePost(bodyObj: Record<string, any>) {
      const out = sandbox.doPost({
        postData: { contents: JSON.stringify(bodyObj) }
      });
      return JSON.parse(out.getContent());
    }
  };
}

// In-memory localStorage shim for testing src/services/requestsService.ts
function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    key: (idx: number) => Array.from(map.keys())[idx] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    }
  };
}

test('MW-01 Field Requests End-to-End Acceptance Suite (12 Criteria)', async (t) => {
  const gas = createGasV2Sandbox();
  let gasFault: null | ((action: string, payload: any) => Response | null) = null;
  let gasCallLog: Array<{ action: string; payload: any }> = [];

  // Pre-run setup_field_requests to verify non-destructive schema initialization
  const setupRes = gas.invokePost({
    api_key: TEST_GAS_API_KEY,
    action: 'setup_field_requests'
  });
  assert.equal(setupRes.ok, true, `setup_field_requests should succeed: ${JSON.stringify(setupRes)}`);
  assert.equal(gas.sheets.has('field_requests'), true);
  assert.equal(gas.sheets.has('field_request_history'), true);
  assert.equal(gas.sheets.get('field_requests')!.rows[0].length, 27);
  assert.equal(gas.sheets.get('field_request_history')!.rows[0].length, 12);

  // Import serverApp & serverAuth dynamically AFTER env vars are set
  const { createApiApp } = await import('../serverApp.ts');
  const { createSignedSessionToken } = await import('../serverAuth.ts');

  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${address.port}`;

  // Intercept globalThis.fetch for script.google.com, drive.google.com, and relative /api/* paths (for client service tests)
  const originalFetch = globalThis.fetch;
  let forceClientOffline = false;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    // Relative /api/* calls from client requestsService.ts -> route to our local Express server
    if (urlStr.startsWith('/api/')) {
      if (forceClientOffline) {
        throw new TypeError('Failed to fetch (simulated offline)');
      }
      return originalFetch(`${baseUrl}${urlStr}`, init);
    }

    // Intercept Google Apps Script V2 endpoint -> run REAL google-sheets-v2/Code.gs
    if (urlStr === TEST_GAS_URL) {
      const bodyStr = typeof init?.body === 'string' ? init.body : '';
      const payload = bodyStr ? JSON.parse(bodyStr) : {};
      gasCallLog.push({ action: payload.action, payload });

      if (gasFault) {
        const custom = gasFault(payload.action, payload);
        if (custom) return custom;
      }

      const resultObj = gas.invokePost(payload);
      return new Response(JSON.stringify(resultObj), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // Intercept authoritative Executives CSV for session verification
    if (urlStr.includes(TEST_PJP_SHEET_ID) && urlStr.includes('gid=999888777')) {
      return new Response(
        [
          'rep_id,executive,username,role,territory,pin',
          'REP-ALBIN,Albin,albin,Modern Trade Executive,North Doha,2026',
          'REP-IRFAN,Irfan,irfan,Modern Trade Executive,West Doha,2026',
          'REP-SUP1,Suhail Manager,suhail,Senior Modern Trade Supervisor,All Qatar,2026',
          'REP-SUP2,Nadia Lead,nadia,Modern Trade Manager,All Qatar,2026'
        ].join('\n'),
        {
          status: 200,
          headers: { 'Content-Type': 'text/csv' }
        }
      );
    }

    // Intercept Google Drive image proxy download -> serve real uploaded bytes from DriveApp sandbox
    if (urlStr.includes('drive.google.com') || urlStr.includes('googleusercontent.com')) {
      const idMatch = urlStr.match(/[?&]id=([a-zA-Z0-9_-]+)/);
      const fileId = idMatch ? idMatch[1] : '';
      const fileRec = gas.driveFilesById.get(fileId);
      if (fileRec && !fileRec.trashed) {
        return new Response(new Uint8Array(fileRec.bytes), {
          status: 200,
          headers: { 'Content-Type': fileRec.mimeType }
        });
      }
      return new Response('Not found', { status: 404 });
    }

    return originalFetch(input, init);
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = originalFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  // Real signed sessions
  const execAProfile = {
    name: 'Albin',
    username: 'albin',
    role: 'Modern Trade Executive',
    territory: 'North Doha',
    repId: 'REP-ALBIN'
  };
  const execBProfile = {
    name: 'Irfan',
    username: 'irfan',
    role: 'Modern Trade Executive',
    territory: 'West Doha',
    repId: 'REP-IRFAN'
  };
  const sup1Profile = {
    name: 'Suhail Manager',
    username: 'suhail',
    role: 'Senior Modern Trade Supervisor',
    territory: 'All Qatar',
    repId: 'REP-SUP1'
  };
  const sup2Profile = {
    name: 'Nadia Lead',
    username: 'nadia',
    role: 'Modern Trade Manager',
    territory: 'All Qatar',
    repId: 'REP-SUP2'
  };

  const tokenExecA = createSignedSessionToken(execAProfile);
  const tokenExecB = createSignedSessionToken(execBProfile);
  const tokenSup1 = createSignedSessionToken(sup1Profile);
  const tokenSup2 = createSignedSessionToken(sup2Profile);

  async function apiJson(method: string, route: string, token: string | null, body?: any) {
    const headers: Record<string, string> = {
      'X-Requested-With': 'MARVIZ-AI'
    };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await originalFetch(`${baseUrl}${route}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const json = await res.json().catch(() => null);
    return { status: res.status, json, res };
  }

  let createdReqId = '';
  let createdAttachmentDriveId = '';

  await t.test('1. Executive creates request with attachment -> permanently persisted in field_requests & field_request_history', async () => {
    const res = await apiJson('POST', '/api/requests', tokenExecA, {
      clientRequestId: 'cid_albin_test_001',
      type: 'Manager Visit',
      priority: 'High',
      outletId: 'out-101',
      outletSapCode: 'SAP-10045',
      outletName: 'Carrefour Villaggio',
      description: 'Need manager visit to negotiate additional chilled end-cap space.',
      attachmentDataUrl: VALID_PNG_DATA_URL,
      // Attempt identity spoofing — server MUST ignore and use session identity
      createdByName: 'Spoofed Admin',
      createdByRepId: 'REP-FAKE',
      createdByRole: 'Super Admin'
    });

    assert.equal(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.json)}`);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.sheetsSynced, true);
    assert.equal(res.json.deduplicated, false);
    assert.match(res.json.request.id, /^req_[a-f0-9]+$/);
    assert.match(res.json.request.referenceCode, /^REQ-\d{4}-0001$/);
    assert.equal(res.json.request.status, 'Pending');
    assert.equal(res.json.request.createdByName, 'Albin');
    assert.equal(res.json.request.createdByRepId.replace(/^#/, ''), 'REP-ALBIN');
    assert.equal(res.json.request.outletSapCode, 'SAP-10045');
    assert.ok(res.json.request.attachmentDriveId, 'Attachment Drive ID must be stored');
    assert.equal(
      res.json.request.attachmentProxyUrl,
      `/api/drive/image?id=${encodeURIComponent(res.json.request.attachmentDriveId)}`
    );
    assert.equal(res.json.request.statusHistory.length, 1);
    assert.equal(res.json.request.statusHistory[0].status, 'Pending');

    // Verify raw Sheets rows directly (no base64 stored in Sheets!)
    const reqRows = gas.sheets.get('field_requests')!.rows;
    const histRows = gas.sheets.get('field_request_history')!.rows;
    assert.equal(reqRows.length, 2, 'Header + 1 request row');
    assert.equal(histRows.length, 2, 'Header + 1 history row');
    assert.equal(
      reqRows[1].some((cell) => String(cell).includes('data:image/')),
      false,
      'Base64 image data must NEVER be written to Google Sheets'
    );

    createdReqId = res.json.request.id;
    createdAttachmentDriveId = res.json.request.attachmentDriveId;
  });

  await t.test('2. Supervisor on separate device/session views Executive A request', async () => {
    const listRes = await apiJson('GET', '/api/requests?force=1', tokenSup1);
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.source, 'sheets_v2');
    assert.equal(listRes.json.requests.length, 1);
    assert.equal(listRes.json.requests[0].id, createdReqId);
    assert.equal(listRes.json.requests[0].createdByRepId.replace(/^#/, ''), 'REP-ALBIN');

    const detailRes = await apiJson('GET', `/api/requests/${createdReqId}`, tokenSup1);
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.json.request.id, createdReqId);
  });

  await t.test('3 & 4. Supervisor approves then completes request; chronological status history preserved and Executive A sees updates on refresh', async () => {
    const before = await apiJson('GET', `/api/requests/${createdReqId}`, tokenSup1);
    const approveRes = await apiJson('PATCH', `/api/requests/${createdReqId}`, tokenSup1, {
      status: 'Approved',
      managerRemarks: 'Scheduled joint store visit for Thursday 10:00 AM.',
      expectedStatus: before.json.request.status,
      expectedUpdatedAt: before.json.request.updatedAt,
      transitionId: 'trn_approve_001'
    });

    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.json.sheetsSynced, true);
    assert.equal(approveRes.json.request.status, 'Approved');
    assert.equal(approveRes.json.request.reviewedBy, 'Suhail Manager');
    assert.equal(approveRes.json.request.statusHistory.length, 2);
    assert.equal(approveRes.json.request.statusHistory[1].fromStatus, 'Pending');
    assert.equal(approveRes.json.request.statusHistory[1].status, 'Approved');

    // Duplicate retry of the SAME transitionId must be idempotent (no duplicate history row!)
    const dupTransition = await apiJson('PATCH', `/api/requests/${createdReqId}`, tokenSup1, {
      status: 'Approved',
      managerRemarks: 'Scheduled joint store visit for Thursday 10:00 AM.',
      transitionId: 'trn_approve_001'
    });
    assert.equal(dupTransition.status, 200);
    assert.equal(dupTransition.json.deduplicated, true);
    assert.equal(dupTransition.json.request.statusHistory.length, 2);

    // Executive A refreshes and sees Approved status + remarks
    const execARefresh = await apiJson('GET', '/api/requests?force=1', tokenExecA);
    assert.equal(execARefresh.status, 200);
    assert.equal(execARefresh.json.requests[0].status, 'Approved');
    assert.equal(
      execARefresh.json.requests[0].managerRemarks,
      'Scheduled joint store visit for Thursday 10:00 AM.'
    );

    // Supervisor completes request (Approved -> Completed)
    const completeRes = await apiJson('PATCH', `/api/requests/${createdReqId}`, tokenSup1, {
      status: 'Completed',
      managerRemarks: 'Visit completed; end-cap secured.',
      expectedStatus: 'Approved',
      expectedUpdatedAt: approveRes.json.request.updatedAt,
      transitionId: 'trn_complete_001'
    });
    assert.equal(completeRes.status, 200);
    assert.equal(completeRes.json.request.status, 'Completed');
    assert.ok(completeRes.json.request.resolvedAt, 'resolvedAt must be set on Completed');
    assert.equal(completeRes.json.request.statusHistory.length, 3);
    assert.deepEqual(
      completeRes.json.request.statusHistory.map((h: any) => h.status),
      ['Pending', 'Approved', 'Completed']
    );

    // Terminal state must reject further transitions
    const postTerminal = await apiJson('PATCH', `/api/requests/${createdReqId}`, tokenSup1, {
      status: 'Rejected',
      managerRemarks: 'Too late'
    });
    assert.equal(postTerminal.status, 409);
    assert.equal(postTerminal.json.sheetsSynced, false);
  });

  await t.test('5. Duplicate submission (sequential + concurrent + partial failure recovery) produces 1 request, 1 history row, 1 Drive file', async () => {
    const driveCountBefore = gas.driveFilesById.size;
    const reqRowsBefore = gas.sheets.get('field_requests')!.rows.length;
    const histRowsBefore = gas.sheets.get('field_request_history')!.rows.length;

    const cid = 'cid_albin_idempotent_002';
    const payload = {
      clientRequestId: cid,
      type: 'POSM Requirement',
      priority: 'Normal',
      outletId: 'out-102',
      outletSapCode: 'SAP-20099',
      outletName: 'Lulu Al Gharrafa',
      description: 'Need 4 chilled shelf wobblers and header strip.',
      attachmentDataUrl: VALID_JPEG_DATA_URL
    };

    // Fire 3 concurrent duplicate submissions simultaneously
    const [r1, r2, r3] = await Promise.all([
      apiJson('POST', '/api/requests', tokenExecA, payload),
      apiJson('POST', '/api/requests', tokenExecA, payload),
      apiJson('POST', '/api/requests', tokenExecA, payload)
    ]);

    assert.equal(r1.json.ok, true);
    assert.equal(r2.json.ok, true);
    assert.equal(r3.json.ok, true);
    assert.equal(r1.json.request.id, r2.json.request.id);
    assert.equal(r2.json.request.id, r3.json.request.id);
    assert.equal(gas.sheets.get('field_requests')!.rows.length, reqRowsBefore + 1);
    assert.equal(gas.sheets.get('field_request_history')!.rows.length, histRowsBefore + 1);
    assert.equal(gas.driveFilesById.size, driveCountBefore + 1, 'Only 1 Drive file should be created');

    // Simulate partial failure recovery: delete the initial history row for this request, then retry POST with same clientRequestId
    const histSheet = gas.sheets.get('field_request_history')!;
    const reqId = r1.json.request.id;
    histSheet.rows = histSheet.rows.filter((row, idx) => idx === 0 || row[1] !== reqId);
    assert.equal(histSheet.rows.length, histRowsBefore);

    const recovered = await apiJson('POST', '/api/requests', tokenExecA, payload);
    assert.equal(recovered.status, 200);
    assert.equal(recovered.json.deduplicated, true);
    assert.equal(recovered.json.request.statusHistory.length, 1, 'Missing initial history row must be safely recovered');
    assert.equal(gas.driveFilesById.size, driveCountBefore + 1, 'No duplicate Drive file created on recovery');
  });

  await t.test('6. Failed sync NEVER returns false success; returns uploadedAttachment on partial sheet failure', async () => {
    const driveCountBefore = gas.driveFilesById.size;

    // Fault inject: allow upload_request_attachment, fail create_request with ok: false
    gasFault = (action) => {
      if (action === 'create_request') {
        return new Response(
          JSON.stringify({ ok: false, error: 'Simulated Google Sheets quota error' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return null;
    };

    const failRes = await apiJson('POST', '/api/requests', tokenExecA, {
      clientRequestId: 'cid_albin_partial_003',
      type: 'PJP Modification',
      priority: 'Normal',
      outletSapCode: 'SAP-30001',
      outletName: 'Monoprix Doha Festival City',
      description: 'Move Wednesday visit to Thursday morning.',
      attachmentDataUrl: VALID_PNG_DATA_URL
    });

    gasFault = null;

    assert.equal(failRes.status, 502);
    assert.equal(failRes.json.ok, false);
    assert.equal(failRes.json.sheetsSynced, false);
    assert.equal(failRes.json.stage, 'sheet_write');
    assert.ok(
      failRes.json.uploadedAttachment?.driveId,
      'Partial failure should return uploadedAttachment so retry avoids duplicate Drive upload'
    );
    assert.equal(gas.driveFilesById.size, driveCountBefore + 1);

    // Retry passing the returned attachmentDriveId & attachmentDriveUrl -> zero extra Drive upload!
    const retryRes = await apiJson('POST', '/api/requests', tokenExecA, {
      clientRequestId: 'cid_albin_partial_003',
      type: 'PJP Modification',
      priority: 'Normal',
      outletSapCode: 'SAP-30001',
      outletName: 'Monoprix Doha Festival City',
      description: 'Move Wednesday visit to Thursday morning.',
      attachmentDriveId: failRes.json.uploadedAttachment.driveId,
      attachmentDriveUrl: failRes.json.uploadedAttachment.driveUrl
    });

    assert.equal(retryRes.status, 201);
    assert.equal(retryRes.json.sheetsSynced, true);
    assert.equal(retryRes.json.attachmentReused, true);
    assert.equal(gas.driveFilesById.size, driveCountBefore + 1, 'Drive upload was reused without duplication');
  });

  await t.test('7 & 8. Offline client queue recovers on reconnect without duplicates & enforces strict account-switching isolation', async () => {
    // Attach in-memory localStorage for requestsService.ts
    const memStorage = createMemoryStorage();
    (globalThis as any).localStorage = memStorage;

    const { setAuthSessionToken, clearAuthSessionToken } = await import('../src/utils/authSession.ts');
    const reqSvc = await import('../src/services/requestsService.ts');

    // Legacy unscoped key should be purged automatically
    memStorage.setItem('mta_field_requests_v1', JSON.stringify([{ id: 'LEGACY-LEAK' }]));

    // Sign in as Executive A and go offline
    setAuthSessionToken(tokenExecA);
    forceClientOffline = true;

    const offlineResult = await reqSvc.createFieldRequest(execAProfile, {
      type: 'Manager Visit',
      outletSapCode: 'SAP-99001',
      outletName: 'Al Meera Legtaifiya',
      priority: 'Urgent',
      description: 'Created while offline inside store basement.'
    });

    assert.equal(offlineResult.synced, false);
    assert.equal(offlineResult.queued, true);
    assert.ok(offlineResult.request);
    assert.equal(offlineResult.request!.syncState === 'pending_sync' || offlineResult.request!.syncState === 'sync_failed', true);
    assert.equal(memStorage.getItem('mta_field_requests_v1'), null, 'Legacy unscoped key must be purged');
    assert.equal(reqSvc.getPendingOutboxCount(execAProfile), 1);

    // Executive A logs out -> clear read cache (preserves Executive A outbox safely)
    reqSvc.clearFieldRequestsReadCache(execAProfile.username);
    clearAuthSessionToken();

    // Executive B signs in on the SAME device while network is back online
    forceClientOffline = false;
    setAuthSessionToken(tokenExecB);

    const execBCached = reqSvc.getCachedFieldRequests(execBProfile);
    assert.equal(
      execBCached.some((r) => r.description.includes('store basement')),
      false,
      'Executive B MUST NEVER see Executive A offline draft'
    );
    assert.equal(reqSvc.getPendingOutboxCount(execBProfile), 0);

    // Flushing under Executive B MUST NOT submit Executive A's draft!
    const execBFlush = await reqSvc.flushPendingFieldRequests(execBProfile);
    assert.equal(execBFlush.syncedRequests.length, 0);
    assert.equal(reqSvc.getPendingOutboxCount(execAProfile), 1, 'Executive A draft must remain untouched in Executive A outbox');

    // Executive B logs out; Executive A logs back in and reconnects -> outbox flushes cleanly ONCE!
    reqSvc.clearFieldRequestsReadCache(execBProfile.username);
    setAuthSessionToken(tokenExecA);

    const [flush1, flush2] = await Promise.all([
      reqSvc.flushPendingFieldRequests(execAProfile),
      reqSvc.flushPendingFieldRequests(execAProfile)
    ]);
    assert.equal(flush1.syncedRequests.length, 1);
    assert.equal(flush2.syncedRequests.length, 1, 'Single-flight flush returns same promise without duplicate submission');
    assert.equal(flush1.syncedRequests[0].id, flush2.syncedRequests[0].id);
    assert.equal(flush1.syncedRequests[0].createdByRepId.replace(/^#/, ''), 'REP-ALBIN');
    assert.equal(reqSvc.getPendingOutboxCount(execAProfile), 0);
  });

  await t.test('9. Unauthorized cross-executive access, role enforcement, executive self-cancel, and attachment validation/RBAC', async () => {
    // Unauthenticated access blocked
    const unauth = await apiJson('GET', '/api/requests', null);
    assert.equal(unauth.status, 401);

    // Executive B creates nothing; tries to read Executive A's list -> gets 0 of Executive A's records
    const execBList = await apiJson('GET', '/api/requests?force=1', tokenExecB);
    assert.equal(execBList.status, 200);
    assert.equal(execBList.json.requests.length, 0);

    // Executive B tries to read Executive A's request by ID -> 403 Forbidden
    const execBDetail = await apiJson('GET', `/api/requests/${createdReqId}`, tokenExecB);
    assert.equal(execBDetail.status, 403);

    // Executive B tries to view Executive A's Drive attachment -> 403 Forbidden
    const execBImg = await originalFetch(
      `${baseUrl}/api/drive/image?id=${encodeURIComponent(createdAttachmentDriveId)}`,
      { headers: { Authorization: `Bearer ${tokenExecB}`, 'X-Requested-With': 'MARVIZ-AI' } }
    );
    assert.equal(execBImg.status, 403, 'Executive B must NOT be allowed to fetch Executive A attachment');

    // Executive A & Supervisor CAN fetch Executive A's Drive attachment -> 200 OK with real PNG bytes
    const execAImg = await originalFetch(
      `${baseUrl}/api/drive/image?id=${encodeURIComponent(createdAttachmentDriveId)}`,
      { headers: { Authorization: `Bearer ${tokenExecA}`, 'X-Requested-With': 'MARVIZ-AI' } }
    );
    assert.equal(execAImg.status, 200);
    const execABuf = Buffer.from(await execAImg.arrayBuffer());
    assert.deepEqual(execABuf, VALID_PNG_BYTES);

    const supImg = await originalFetch(
      `${baseUrl}/api/drive/image?id=${encodeURIComponent(createdAttachmentDriveId)}`,
      { headers: { Authorization: `Bearer ${tokenSup1}`, 'X-Requested-With': 'MARVIZ-AI' } }
    );
    assert.equal(supImg.status, 200);

    // Executive A creates a Pending request, tries to Approve it (403), Executive B tries to Cancel it (403), Executive A cancels it (200)
    const pendingCreate = await apiJson('POST', '/api/requests', tokenExecA, {
      clientRequestId: 'cid_albin_cancel_004',
      type: 'Other',
      priority: 'Normal',
      outletName: 'Spinneys The Pearl',
      description: 'Temporary escalation to be cancelled.'
    });
    assert.equal(pendingCreate.status, 201);
    const pendingId = pendingCreate.json.request.id;

    const selfApprove = await apiJson('PATCH', `/api/requests/${pendingId}`, tokenExecA, {
      status: 'Approved'
    });
    assert.equal(selfApprove.status, 403);

    const otherCancel = await apiJson('PATCH', `/api/requests/${pendingId}`, tokenExecB, {
      status: 'Cancelled'
    });
    assert.equal(otherCancel.status, 403);

    const ownCancel = await apiJson('PATCH', `/api/requests/${pendingId}`, tokenExecA, {
      status: 'Cancelled',
      managerRemarks: 'Resolved directly with store manager.'
    });
    assert.equal(ownCancel.status, 200);
    assert.equal(ownCancel.json.request.status, 'Cancelled');

    // Malicious / spoofed attachment magic bytes rejected with 400
    const badMime = await apiJson('POST', '/api/requests', tokenExecA, {
      clientRequestId: 'cid_albin_bad_mime_005',
      type: 'Other',
      priority: 'Normal',
      outletName: 'Spinneys The Pearl',
      description: 'Testing forged MIME upload.',
      attachmentDataUrl: FAKE_MIME_DATA_URL
    });
    assert.equal(badMime.status, 400);
    assert.equal(badMime.json.sheetsSynced, false);

    // Oversized >5MB attachment rejected with 413
    const hugeBuf = Buffer.concat([VALID_PNG_BYTES, Buffer.alloc(5 * 1024 * 1024 + 1024, 0x41)]);
    const hugeRes = await apiJson('POST', '/api/requests', tokenExecA, {
      clientRequestId: 'cid_albin_huge_006',
      type: 'Other',
      priority: 'Normal',
      outletName: 'Spinneys The Pearl',
      description: 'Testing >5MB upload.',
      attachmentDataUrl: `data:image/png;base64,${hugeBuf.toString('base64')}`
    });
    assert.equal(hugeRes.status, 413);
    assert.equal(hugeRes.json.sheetsSynced, false);
  });

  await t.test('10. Type-specific rules: Technical Support (no outlet), Outlet Info Correction (requires SAP), Planogram Change (planogram_id/version)', async () => {
    // Technical Support without outlet succeeds + stores diagnostics
    const techRes = await apiJson('POST', '/api/requests', tokenExecA, {
      clientRequestId: 'cid_albin_tech_007',
      type: 'Technical Support',
      priority: 'High',
      description: 'Camera screen froze after stitching bay 3.',
      diagnostics: { appVersion: 'MARVIZ-MW01', route: '/more/requests', online: true }
    });
    assert.equal(techRes.status, 201, `Expected 201, got ${techRes.status}: ${JSON.stringify(techRes.json)}`);
    assert.equal(techRes.json.request.type, 'Technical Support');
    assert.equal(techRes.json.request.outletName, 'Application / General');
    assert.equal(techRes.json.request.diagnostics.appVersion, 'MARVIZ-MW01');

    // Outlet Information Correction without SAP code fails with 400
    const badCorrection = await apiJson('POST', '/api/requests', tokenExecA, {
      clientRequestId: 'cid_albin_corr_bad_008',
      type: 'Outlet Information Correction',
      priority: 'Normal',
      outletName: 'Carrefour Landmark',
      description: 'Phone number changed.'
    });
    assert.equal(badCorrection.status, 400);

    // Outlet Information Correction with SAP code succeeds
    const okCorrection = await apiJson('POST', '/api/requests', tokenExecA, {
      clientRequestId: 'cid_albin_corr_ok_009',
      type: 'Outlet Information Correction',
      priority: 'Normal',
      outletSapCode: 'SAP-55410',
      outletName: 'Carrefour Landmark',
      description: 'Store manager contact updated.'
    });
    assert.equal(okCorrection.status, 201);
    assert.equal(okCorrection.json.request.outletSapCode, 'SAP-55410');

    // Planogram Change stores planogram_id & planogram_version
    const pogRes = await apiJson('POST', '/api/requests', tokenExecA, {
      clientRequestId: 'cid_albin_pog_010',
      type: 'Planogram Change',
      priority: 'High',
      outletSapCode: 'SAP-55410',
      outletName: 'Carrefour Landmark',
      description: 'Requesting 1 extra facing for Almarai Laban 1L.',
      planogramRef: {
        planogramId: 'POG-CHILL-04',
        version: 3,
        category: 'Chillers'
      }
    });
    assert.equal(pogRes.status, 201);
    assert.equal(pogRes.json.request.planogramRef.planogramId, 'POG-CHILL-04');
    assert.equal(pogRes.json.request.planogramRef.version, 3);
    assert.equal(pogRes.json.request.category, 'Chillers');
  });

  await t.test('11. Regression sanity check: existing GAS schemas & core server routes intact', async () => {
    // Verify all 16 SCHEMAS tabs exist in Code.gs (14 legacy + 2 new MW-01)
    const schemaNames = Object.keys(gas.sandbox.SCHEMAS);
    assert.equal(schemaNames.includes('visits'), true);
    assert.equal(schemaNames.includes('category_audits'), true);
    assert.equal(schemaNames.includes('vision_jobs'), true);
    assert.equal(schemaNames.includes('field_requests'), true);
    assert.equal(schemaNames.includes('field_request_history'), true);
    assert.equal(schemaNames.length, 16);

    // Verify existing /api/auth/session route works normally
    const sessionCheck = await apiJson('GET', '/api/auth/session', tokenExecA);
    assert.equal(sessionCheck.status, 200);
    assert.equal(sessionCheck.json.authenticated, true);
    assert.equal(sessionCheck.json.profile.username, 'albin');
  });

  await t.test('12. Concurrent supervisor updates allow only 1 winner and return 409 Conflict to stale supervisor', async () => {
    const createRes = await apiJson('POST', '/api/requests', tokenExecA, {
      clientRequestId: 'cid_albin_concurrency_011',
      type: 'Manager Visit',
      priority: 'Urgent',
      outletSapCode: 'SAP-77889',
      outletName: 'Mega Mart The Centre',
      description: 'Urgent competitor promotion disruption.'
    });
    assert.equal(createRes.status, 201);
    const reqId = createRes.json.request.id;
    const initialUpdatedAt = createRes.json.request.updatedAt;

    // Two supervisors simultaneously act on the exact same snapshot (expectedStatus='Pending', expectedUpdatedAt=initialUpdatedAt)
    const [sup1Res, sup2Res] = await Promise.all([
      apiJson('PATCH', `/api/requests/${reqId}`, tokenSup1, {
        status: 'Approved',
        managerRemarks: 'Suhail approved',
        expectedStatus: 'Pending',
        expectedUpdatedAt: initialUpdatedAt,
        transitionId: 'trn_race_sup1'
      }),
      apiJson('PATCH', `/api/requests/${reqId}`, tokenSup2, {
        status: 'Rejected',
        managerRemarks: 'Nadia rejected',
        expectedStatus: 'Pending',
        expectedUpdatedAt: initialUpdatedAt,
        transitionId: 'trn_race_sup2'
      })
    ]);

    const statuses = [sup1Res.status, sup2Res.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409], 'Exactly one supervisor must succeed (200) and the second must receive 409 Conflict');

    const loser = sup1Res.status === 409 ? sup1Res : sup2Res;
    const winner = sup1Res.status === 200 ? sup1Res : sup2Res;
    assert.equal(loser.json.conflict, true);
    assert.equal(loser.json.sheetsSynced, false);
    assert.equal(
      loser.json.request.status,
      winner.json.request.status,
      '409 Conflict payload must include the latest authoritative request record'
    );
  });
});
