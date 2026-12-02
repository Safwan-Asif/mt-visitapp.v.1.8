import express from 'express';
import path from 'path';
import fs from 'fs';
import {
  AuthSessionProfile,
  checkLoginRateLimit,
  clearSessionCookie,
  createSignedSessionToken,
  extractTokenFromRequest,
  getClientIp,
  getEnvConfiguredPinHash,
  isDemoLoginEnabled,
  isServerSupervisorRole,
  matchesSessionIdentity,
  normalizeToScryptHash,
  recordLoginFailure,
  requireAuth,
  requireSupervisor,
  resetLoginFailures,
  revokeSessionToken,
  sanitizeExternalText,
  sanitizeExternalUrl,
  setSessionCookie,
  stripExecutiveCredentials,
  timingSafeStringEqual,
  verifyCredentialScrypt,
  verifySessionToken
} from './serverAuth.js';

// Target Google Spreadsheet & Drive Folder IDs
const TARGET_SPREADSHEET_ID = '1ZNy_T7Di2sIgtJ_v90ECtwM2c1qD-_poZFjOMQsmaQ8';
const TARGET_SPREADSHEET_URL =
  'https://docs.google.com/spreadsheets/d/1ZNy_T7Di2sIgtJ_v90ECtwM2c1qD-_poZFjOMQsmaQ8/edit';
const TARGET_DRIVE_FOLDER_ID = '19gOKo7bgAMoB4zu_DBSbodeEr_wMGJCL';
const TARGET_DRIVE_FOLDER_URL =
  'https://drive.google.com/drive/folders/19gOKo7bgAMoB4zu_DBSbodeEr_wMGJCL';

const PLANOGRAMS_WEB_APP_URL =
  process.env.PLANOGRAMS_WEB_APP_URL ||
  'https://script.google.com/macros/s/AKfycbxK37aAtr99B6ulD2FxRklFYfO587iHceiJtE00OcDhxdfbdJqx3-b0UifjRcMf8RHQAQ/exec';

const DEFAULT_N8N_WEBHOOK_URL =
  process.env.N8N_WEBHOOK_URL || 'https://qfirestaurantchannel.n8n-wsk.com/webhook/mt-visit-audit';

const SERVER_FALLBACK_EXECUTIVES = [
  { name: 'Safwan Asif', username: 'safwan_asif', repId: '#9', territory: 'Qatar Modern Trade', role: 'Senior Merchandiser Executive' },
  { name: 'SHYJU PUTHALATH KUNIYIL', username: 'shyju_puthalath', repId: '#101', territory: 'Al Meera & Safari Zone', role: 'Modern Trade Executive' },
  { name: 'NIZAMUDEEN ABDUL MAJEED ABDUL MAJEE', username: 'nizamudeen_abdul', repId: '#102', territory: 'FFC & Airport Modern Trade', role: 'Modern Trade Executive' },
  { name: 'JOSEPH MEHAL VINCILO', username: 'joseph_mehal', repId: '#103', territory: 'Wakra & Grand Mall Sector', role: 'Modern Trade Executive' },
  { name: 'SK IMRAN AHMED', username: 'sk_imran_ahmed', repId: '#104', territory: 'Carrefour & Monoprix Zone', role: 'Modern Trade Executive' },
  { name: 'MOHAMED CASIM NISHAD', username: 'mohamed_casim', repId: '#105', territory: 'North & West Modern Trade', role: 'Modern Trade Executive' },
  { name: 'JUNAID ABDUL KAREEM VADAKKAY AZHIKK', username: 'junaid_abdul_kareem', repId: '#106', territory: 'Rawabi & Budget Sector', role: 'Modern Trade Executive' },
  { name: 'SHAFEEQ PUNNILATH ABDUL RAHIMAN', username: 'shafeeq_punnilath', repId: '#107', territory: 'Saudia & Regency Zone', role: 'Modern Trade Executive' },
  { name: 'THAJUDEEN ABDUL MAJEED ALI AHMMED', username: 'thajudeen_abdul_majeed', repId: '#108', territory: 'Lulu Hypermarkets Sector', role: 'Modern Trade Executive' },
  { name: 'SIRAJ MOHAMMED ABDUL AZIZ', username: 'siraj_mohammed', repId: '#109', territory: 'Central Modern Trade', role: 'Modern Trade Executive' }
];

function mergeExecutivesWithFallback(sheetExecs?: any[]): any[] {
  const byUsername = new Map<string, any>();

  if (Array.isArray(sheetExecs)) {
    for (const rawExec of sheetExecs) {
      if (!rawExec || typeof rawExec !== 'object') continue;
      const username = String(rawExec.username || '').trim().toLowerCase();
      const name = String(rawExec.name || '').trim();
      if (!username && !name) continue;
      const fallbackMatch = SERVER_FALLBACK_EXECUTIVES.find(
        (fb) => fb.username.toLowerCase() === username || fb.name.toLowerCase() === name.toLowerCase()
      );
      const { pin: legacyPin, role: rawRole, ...rest } = rawExec;
      const pinHash =
        rawExec.pinHash ||
        (legacyPin ? normalizeToScryptHash(String(legacyPin), username || fallbackMatch?.username || 'exec') : '');
      const resolvedUsername = fallbackMatch?.username || username;
      const resolvedRole =
        rawRole && rawRole !== 'Modern Trade Executive'
          ? String(rawRole)
          : fallbackMatch?.role || String(rawRole || 'Modern Trade Executive');

      byUsername.set(resolvedUsername, {
        ...fallbackMatch,
        ...rest,
        username: resolvedUsername,
        role: resolvedRole,
        ...(pinHash ? { pinHash } : {})
      });
    }
  }

  for (const fb of SERVER_FALLBACK_EXECUTIVES) {
    const key = fb.username.toLowerCase();
    if (!byUsername.has(key)) {
      byUsername.set(key, { ...fb, rawRepId: fb.repId.replace(/^#/, '') });
    }
  }

  return Array.from(byUsername.values());
}

function isPrivateOrLocalHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === '::1' ||
    lower === '[::1]'
  ) {
    return true;
  }
  const ipv4Match = lower.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [, a, b] = ipv4Match.map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

function isAllowedProxyTarget(candidateUrl: string, allowedHosts: string[]): boolean {
  if (!candidateUrl || typeof candidateUrl !== 'string') return false;
  try {
    const parsed = new URL(candidateUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    if (!host || isPrivateOrLocalHost(host)) return false;
    return allowedHosts.some((allowed) => {
      const clean = allowed.trim().toLowerCase();
      return Boolean(clean) && (host === clean || host.endsWith(`.${clean}`));
    });
  } catch {
    return false;
  }
}

function sanitizeHttpsDriveUrl(rawUrl: unknown): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('data:') || lower.startsWith('blob:') || lower.startsWith('javascript:')) {
    return '';
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return '';
    if (parsed.username || parsed.password) return '';
    if (!parsed.hostname || isPrivateOrLocalHost(parsed.hostname)) return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

function extractHostnameSafe(urlStr?: string): string {
  if (!urlStr) return '';
  try {
    return new URL(urlStr.trim()).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function getDohaIsoDisplay(date = new Date()): string {
  try {
    const dPart = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Qatar',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(date);
    const tPart = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Qatar',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    }).format(date);
    return `${dPart} ${tPart} AST`;
  } catch {
    return date.toISOString();
  }
}

const PJP_MASTER_SHEET_ID =
  process.env.PJP_MASTER_SHEET_ID || '1utP_XvGTmAmduJOujPZO31BWVnd9kRV1lez-8Wh5FTI';
const PJP_TAB_GIDS = {
  customerMaster: process.env.PJP_GID_CUSTOMER_MASTER || '0',
  executiveAssignments: process.env.PJP_GID_ASSIGNMENTS || '1612685523',
  pjpSchedule: process.env.PJP_GID_SCHEDULE || '1710652195',
  executives: process.env.PJP_GID_EXECUTIVES || '1561394590'
};
const AUDIT_RESULTS_SHEET_ID =
  process.env.AUDIT_RESULTS_SHEET_ID || '1gSM9eXFiPhikN65MnQqt9PbdojyLVw8Inp_IsKEacWo';

interface PjpRouteStopInput {
  id: string;
  lat: number;
  lng: number;
}

interface PjpOptimizedLegResponse {
  fromId: string;
  toId: string;
  distanceMeters: number;
  durationSeconds: number;
}

function parseCsvLineSafe(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function cleanSapString(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/\.0+$/, '');
}

function decodeGooglePolylinePairs(encoded: string): [number, number][] {
  if (!encoded || typeof encoded !== 'string') return [];
  const coords: [number, number][] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let byte: number;

    do {
      if (index >= encoded.length) return coords;
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);

    lat += result & 1 ? ~(result >> 1) : result >> 1;

    shift = 0;
    result = 0;

    do {
      if (index >= encoded.length) return coords;
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);

    lng += result & 1 ? ~(result >> 1) : result >> 1;
    coords.push([lat / 1e5, lng / 1e5]);
  }

  return coords;
}

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function parseGoogleDurationSeconds(durationStr: unknown): number {
  const str = String(durationStr || '0s');
  const num = parseFloat(str.replace(/[^0-9.]/g, ''));
  return Number.isFinite(num) ? Math.round(num) : 0;
}

export function createApiApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);

  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ extended: true, limit: '50mb' }));

  // Vercel Serverless Functions have a read-only filesystem outside /tmp
  const isVercel = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
  const DATA_DIR = isVercel
    ? path.join('/tmp', 'qfi-mta-data')
    : path.resolve(process.cwd(), 'data');

  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
  } catch {
    // Non-fatal on restricted filesystems
  }

  const AUDIT_LOGS_FILE = path.join(DATA_DIR, 'audit_logs.json');
  const VISION_JOBS_FILE = path.join(DATA_DIR, 'vision_jobs.json');
  const CONFIG_FILE = path.join(DATA_DIR, 'apps_script_config.json');
  const PLANOGRAMS_CACHE_FILE = path.join(DATA_DIR, 'planograms_cache.json');
  const PJP_CACHE_FILE = path.join(DATA_DIR, 'pjp_cache.json');
  const FIELD_REQUESTS_FILE = path.join(DATA_DIR, 'field_requests.json');

  // Load runtime configuration (V1 and V2) — never fall back to hardcoded secret literals
  let runtimeAppsScriptUrl = process.env.APPS_SCRIPT_URL || '';
  let useSheetsV2 = process.env.USE_SHEETS_V2 === 'true';
  let sheetsV2Url = process.env.SHEETS_V2_URL || '';
  let sheetsV2ApiKey = process.env.SHEETS_V2_API_KEY || '';

  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const savedConfig = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
      if (savedConfig.appsScriptUrl !== undefined) runtimeAppsScriptUrl = savedConfig.appsScriptUrl;
      if (savedConfig.useSheetsV2 !== undefined) useSheetsV2 = Boolean(savedConfig.useSheetsV2);
      if (savedConfig.sheetsV2Url !== undefined) sheetsV2Url = savedConfig.sheetsV2Url;
      if (!sheetsV2ApiKey && savedConfig.sheetsV2ApiKey) {
        sheetsV2ApiKey = String(savedConfig.sheetsV2ApiKey);
      }
    }
  } catch {
    // Ignore missing/invalid saved config
  }

  const recentAuditSyncIds = new Map<string, { timestamp: number; response: any }>();
  const AUDIT_SYNC_DEDUP_TTL_MS = 10 * 60 * 1000;

  // Per-audit_id mutex queue for atomic local fallback locking alongside Apps Script LockService
  const localJobMutexes = new Map<string, Promise<unknown>>();
  const withAuditLock = async <T>(auditId: string, task: () => Promise<T>): Promise<T> => {
    const prev = localJobMutexes.get(auditId) || Promise.resolve();
    const next = prev.catch(() => undefined).then(() => task());
    localJobMutexes.set(auditId, next);
    try {
      return await next;
    } finally {
      if (localJobMutexes.get(auditId) === next) {
        localJobMutexes.delete(auditId);
      }
    }
  };

  const readLocalVisionJobs = (): Record<string, any> => {
    try {
      if (fs.existsSync(VISION_JOBS_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(VISION_JOBS_FILE, 'utf-8'));
        return parsed && typeof parsed === 'object' ? parsed : {};
      }
    } catch {
      // Ignore corrupt cache
    }
    return {};
  };

  const writeLocalVisionJobs = (jobsMap: Record<string, any>): void => {
    try {
      const entries = Object.entries(jobsMap);
      const trimmed =
        entries.length > 500
          ? Object.fromEntries(
              entries
                .sort((a, b) => String(b[1]?.updated_at || '').localeCompare(String(a[1]?.updated_at || '')))
                .slice(0, 500)
            )
          : jobsMap;
      fs.writeFileSync(VISION_JOBS_FILE, JSON.stringify(trimmed, null, 2));
    } catch {
      // Non-fatal on ephemeral serverless runtime
    }
  };

  const normalizeAuditCategoryStrict = (
    rawCat: unknown
  ): 'edible_oil' | 'flour' | 'pasta' | '' | null => {
    if (rawCat === undefined || rawCat === null) return '';
    const cleaned = String(rawCat).trim().toLowerCase().replace(/[\s_-]+/g, '_');
    if (!cleaned) return '';
    if (cleaned === 'edible_oil' || cleaned === 'oil') return 'edible_oil';
    if (cleaned === 'flour') return 'flour';
    if (cleaned === 'pasta') return 'pasta';
    return null;
  };

  const isLargeBase64Blob = (val: unknown): boolean => {
    if (typeof val !== 'string') return false;
    const s = val.trim();
    if (!s) return false;
    if (/^data:image\//i.test(s)) return true;
    if (
      s.length > 500 &&
      !/^https?:\/\//i.test(s) &&
      !s.includes(' ') &&
      /^[A-Za-z0-9+/=_\r\n]+$/.test(s)
    ) {
      return true;
    }
    return false;
  };

  const IMAGE_BLOB_KEYS = new Set([
    'annotated_image',
    'annotatedImage',
    'image_base64',
    'imageBase64',
    'base64',
    'base64_image',
    'processed_image',
    'processedImage',
    'output_image',
    'outputImage',
    'result_image',
    'resultImage',
    'photo',
    'raw_image',
    'rawImage',
    'image_data'
  ]);

  const stripLargeBase64Recursive = (val: any, depth = 0): any => {
    if (val === null || val === undefined || depth > 8) return val;
    if (typeof val === 'string') {
      return isLargeBase64Blob(val) ? '' : val;
    }
    if (typeof val !== 'object') return val;
    if (Array.isArray(val)) {
      return val.map((item) => stripLargeBase64Recursive(item, depth + 1));
    }
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      if (k === 'rawResponse') continue;
      if (IMAGE_BLOB_KEYS.has(k) && typeof v === 'string' && !/^https:\/\//i.test(v.trim())) {
        out[k] = '';
        continue;
      }
      if (typeof v === 'string' && isLargeBase64Blob(v)) {
        out[k] = '';
        continue;
      }
      out[k] = stripLargeBase64Recursive(v, depth + 1);
    }
    return out;
  };

  const sanitizeVisionResultForPersistence = (rawResult: any): any => {
    if (!rawResult || typeof rawResult !== 'object') return null;
    const safeDriveUrl = sanitizeHttpsDriveUrl(
      rawResult.driveUrl || rawResult.drive_url || rawResult.annotatedImageUrl || rawResult.annotated_image
    );
    const stripped = stripLargeBase64Recursive(rawResult, 0);
    if (!stripped || typeof stripped !== 'object') return null;
    const sanitized = {
      ...stripped,
      ...(safeDriveUrl ? { annotatedImageUrl: safeDriveUrl, driveUrl: safeDriveUrl } : { annotatedImageUrl: '' })
    };
    // Enforce Google Sheets 50k cell safety margin cleanly without JSON truncation
    const serializedLen = JSON.stringify(sanitized).length;
    if (serializedLen > 46000) {
      delete sanitized.meta;
      delete sanitized.replyText;
      if (JSON.stringify(sanitized).length > 46000 && Array.isArray(sanitized.boxes)) {
        sanitized.boxes_omitted_for_cell_limit = true;
        sanitized.boxes_count = sanitized.boxes.length;
        delete sanitized.boxes;
      }
    }
    return sanitized;
  };

  const isProductionRuntime =
    process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
  const allowLocalVisionJobStore =
    !isProductionRuntime || process.env.ALLOW_LOCAL_VISION_JOB_STORE === 'true';

  const VISION_ABANDONED_PRE_UPLOAD_TTL_MS = 45 * 1000;
  const VISION_ABANDONED_UPLOADING_TTL_MS = 90 * 1000;
  const VISION_ACTIVE_PROCESSING_LEASE_MS = 300 * 1000;

  const computeLocalVisionJobLifecycle = (rec: any) => {
    const curStatus = String(rec?.status || '').trim().toLowerCase();
    const curStage = String(rec?.stage || '').trim().toLowerCase();
    const executionId = String(rec?.execution_id || '').trim();
    const updatedMs = rec?.updated_at ? new Date(rec.updated_at).getTime() : 0;
    const ageMs = updatedMs > 0 && Number.isFinite(updatedMs) ? Math.max(0, Date.now() - updatedMs) : 0;

    // Abandoned pre-upload ONLY when no execution_id has been assigned by n8n
    const recoverableAbandonedClaim =
      !executionId &&
      (curStatus === 'submitted' || curStatus === 'processing') &&
      (curStage === 'upload_interrupted' ||
        (curStatus === 'submitted' && curStage === 'preparing_image' && ageMs >= VISION_ABANDONED_PRE_UPLOAD_TTL_MS) ||
        (curStage === 'uploading_image' && ageMs >= VISION_ABANDONED_UPLOADING_TTL_MS));

    const staleProcessing =
      (curStatus === 'submitted' || curStatus === 'processing') &&
      !recoverableAbandonedClaim &&
      ageMs >= VISION_ACTIVE_PROCESSING_LEASE_MS;

    return { curStatus, curStage, executionId, ageMs, recoverableAbandonedClaim, staleProcessing };
  };

  const reconcileN8nExecutionStatus = async (
    executionId: string
  ): Promise<{
    outcome: 'still_running' | 'confirmed_failed' | 'confirmed_completed' | 'unavailable';
    executionStatus?: string;
    message?: string;
  }> => {
    const cleanExecId = sanitizeExternalText(executionId, 80);
    const rawApiBase = (process.env.N8N_API_URL || '').trim().replace(/\/+$/, '');
    const apiKey = (process.env.N8N_API_KEY || '').trim();
    if (!cleanExecId || !rawApiBase || !apiKey) {
      return {
        outcome: 'unavailable',
        message: 'N8N_API_URL / N8N_API_KEY not configured for automatic execution reconciliation.'
      };
    }
    const apiHost = extractHostnameSafe(rawApiBase);
    if (!apiHost || !isAllowedProxyTarget(rawApiBase, [apiHost])) {
      return {
        outcome: 'unavailable',
        message: 'Invalid N8N_API_URL host for reconciliation.'
      };
    }

    try {
      const targetUrl = `${rawApiBase}/api/v1/executions/${encodeURIComponent(cleanExecId)}`;
      const resp = await fetch(targetUrl, {
        method: 'GET',
        headers: { 'X-N8N-API-KEY': apiKey, Accept: 'application/json' },
        signal: AbortSignal.timeout(10000)
      });
      if (resp.status === 404) {
        return {
          outcome: 'confirmed_failed',
          executionStatus: 'not_found',
          message: `n8n execution ${cleanExecId} no longer exists.`
        };
      }
      if (!resp.ok) {
        return {
          outcome: 'unavailable',
          message: `n8n execution API returned HTTP ${resp.status}.`
        };
      }
      const data: any = await resp.json().catch(() => null);
      const rawExecStatus = String(data?.status || '').trim().toLowerCase();
      const finished = data?.finished;
      if (
        rawExecStatus === 'running' ||
        rawExecStatus === 'waiting' ||
        rawExecStatus === 'new' ||
        finished === false
      ) {
        return {
          outcome: 'still_running',
          executionStatus: rawExecStatus || 'running',
          message: `Existing n8n execution ${cleanExecId} is still ${rawExecStatus || 'running'}.`
        };
      }
      if (rawExecStatus === 'error' || rawExecStatus === 'crashed' || rawExecStatus === 'canceled') {
        return {
          outcome: 'confirmed_failed',
          executionStatus: rawExecStatus,
          message: `Existing n8n execution ${cleanExecId} terminated (${rawExecStatus}).`
        };
      }
      if (rawExecStatus === 'success' || finished === true) {
        return {
          outcome: 'confirmed_completed',
          executionStatus: rawExecStatus || 'success',
          message: `Existing n8n execution ${cleanExecId} already completed.`
        };
      }
      return { outcome: 'unavailable', message: 'Unrecognized n8n execution status.' };
    } catch (err: any) {
      return {
        outcome: 'unavailable',
        message: err?.message || 'Failed to query n8n execution status.'
      };
    }
  };

  const resolveAppsScriptLockTarget = (): { url: string; apiKey?: string } | null => {
    const allowedScriptHosts = [
      'script.google.com',
      'script.googleusercontent.com',
      extractHostnameSafe(runtimeAppsScriptUrl),
      extractHostnameSafe(sheetsV2Url),
      extractHostnameSafe(process.env.APPS_SCRIPT_URL)
    ].filter(Boolean);

    if (sheetsV2Url && sheetsV2ApiKey && isAllowedProxyTarget(sheetsV2Url, allowedScriptHosts)) {
      return { url: sheetsV2Url, apiKey: sheetsV2ApiKey };
    }
    const v1Url = runtimeAppsScriptUrl || process.env.APPS_SCRIPT_URL || '';
    if (v1Url && isAllowedProxyTarget(v1Url, allowedScriptHosts)) {
      return { url: v1Url };
    }
    return null;
  };

  type AppsScriptVisionCallResult =
    | { ok: true; data: any }
    | {
        ok: false;
        reason: 'not_configured' | 'unreachable' | 'http_error' | 'invalid_response';
        status?: number;
        message: string;
      };

  const callAppsScriptVisionAction = async (
    payload: Record<string, any>
  ): Promise<AppsScriptVisionCallResult> => {
    const target = resolveAppsScriptLockTarget();
    if (!target) {
      return {
        ok: false,
        reason: 'not_configured',
        message:
          'Persistent Vision job store (SHEETS_V2_URL + SHEETS_V2_API_KEY or APPS_SCRIPT_URL) is not configured.'
      };
    }
    try {
      const response = await fetch(target.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(target.apiKey ? { api_key: target.apiKey } : {}),
          ...payload
        }),
        signal: AbortSignal.timeout(15000)
      });
      if (!response.ok) {
        return {
          ok: false,
          reason: 'http_error',
          status: response.status,
          message: `Apps Script lock service returned HTTP ${response.status}`
        };
      }
      const data = await response.json().catch(() => null);
      if (!data || typeof data !== 'object') {
        return {
          ok: false,
          reason: 'invalid_response',
          message: 'Apps Script lock service returned non-JSON payload'
        };
      }
      if (data.ok === false) {
        return {
          ok: false,
          reason: 'http_error',
          status: 502,
          message: String(data.error || 'Apps Script lock action rejected request')
        };
      }
      return { ok: true, data };
    } catch (err: any) {
      const msg = err?.message || 'Apps Script lock endpoint unreachable';
      console.warn(`[vision-jobs] Apps Script ${payload.action} notice:`, msg);
      return {
        ok: false,
        reason: 'unreachable',
        message: msg
      };
    }
  };

  const isAuthorizedAdminConfigRequest = (req: express.Request): boolean => {
    const adminSecret = (process.env.ADMIN_CONFIG_SECRET || '').trim();
    if (!adminSecret) return false;
    const headerToken =
      String(req.headers['x-admin-token'] || '').trim() ||
      String(req.headers.authorization || '')
        .replace(/^Bearer\s+/i, '')
        .trim();
    if (!headerToken) return false;
    return timingSafeStringEqual(headerToken, adminSecret);
  };

  let cachedPlanogramsPayload: { planograms: any[]; fetchedAt: number } | null = null;
  try {
    if (fs.existsSync(PLANOGRAMS_CACHE_FILE)) {
      cachedPlanogramsPayload = JSON.parse(fs.readFileSync(PLANOGRAMS_CACHE_FILE, 'utf-8'));
    }
  } catch {
    cachedPlanogramsPayload = null;
  }

  let cachedPjpPayload: {
    visits: any[];
    masterOutlets: any[];
    customerMaster?: any[];
    assignments?: any[];
    scheduleRows?: any[];
    executives?: any[];
    sheet2Visits?: any[];
    sheet2Audits?: any[];
    fetchedAt: number;
  } | null = null;
  try {
    if (fs.existsSync(PJP_CACHE_FILE)) {
      cachedPjpPayload = JSON.parse(fs.readFileSync(PJP_CACHE_FILE, 'utf-8'));
      if (cachedPjpPayload) {
        cachedPjpPayload.executives = mergeExecutivesWithFallback(cachedPjpPayload.executives);
      }
    }
  } catch {
    cachedPjpPayload = null;
  }

  const osrmRouteCache = new Map<
    string,
    {
      coordinates: [number, number][];
      distanceMeters: number;
      durationSeconds: number;
      source: string;
      fetchedAt: number;
    }
  >();
  const OSRM_CACHE_TTL_MS = 60 * 60 * 1000;

  const pjpRoutesCache = new Map<
    string,
    {
      orderedIds: string[];
      legs: PjpOptimizedLegResponse[];
      totalDistanceMeters: number;
      totalDurationSeconds: number;
      encodedPolyline: string;
      fetchedAt: number;
    }
  >();
  const PJP_ROUTES_CACHE_TTL_MS = 10 * 60 * 1000;

  // Protected Config endpoints (requires ADMIN_CONFIG_SECRET)
  app.get('/api/sheets/config', (req, res) => {
    if (!isAuthorizedAdminConfigRequest(req)) {
      return res.status(403).json({
        success: false,
        error: 'Unauthorized: admin configuration access requires valid credentials'
      });
    }
    return res.json({
      success: true,
      hasAppsScriptUrl: Boolean(runtimeAppsScriptUrl),
      spreadsheetId: TARGET_SPREADSHEET_ID,
      useSheetsV2,
      hasSheetsV2Url: Boolean(sheetsV2Url),
      hasSheetsV2ApiKey: Boolean(sheetsV2ApiKey)
    });
  });

  app.post('/api/sheets/config', (req, res) => {
    if (!isAuthorizedAdminConfigRequest(req)) {
      return res.status(403).json({
        success: false,
        error: 'Unauthorized: admin configuration mutation requires valid credentials'
      });
    }
    try {
      const { appsScriptUrl, useSheetsV2: newUseV2, sheetsV2Url: newV2Url, sheetsV2ApiKey: newV2Key } =
        req.body || {};
      const allowedScriptHosts = ['script.google.com', 'script.googleusercontent.com'];
      if (appsScriptUrl !== undefined && String(appsScriptUrl).trim()) {
        if (!isAllowedProxyTarget(String(appsScriptUrl), allowedScriptHosts)) {
          return res.status(400).json({ success: false, error: 'Disallowed Apps Script URL host' });
        }
        runtimeAppsScriptUrl = String(appsScriptUrl).trim();
        process.env.APPS_SCRIPT_URL = runtimeAppsScriptUrl;
      }
      if (newUseV2 !== undefined) {
        useSheetsV2 = Boolean(newUseV2);
        process.env.USE_SHEETS_V2 = useSheetsV2 ? 'true' : 'false';
      }
      if (newV2Url !== undefined && String(newV2Url).trim()) {
        if (!isAllowedProxyTarget(String(newV2Url), allowedScriptHosts)) {
          return res.status(400).json({ success: false, error: 'Disallowed Sheets V2 URL host' });
        }
        sheetsV2Url = String(newV2Url).trim();
        process.env.SHEETS_V2_URL = sheetsV2Url;
      }
      if (newV2Key !== undefined) {
        sheetsV2ApiKey = String(newV2Key).trim();
        process.env.SHEETS_V2_API_KEY = sheetsV2ApiKey;
      }

      try {
        fs.writeFileSync(
          CONFIG_FILE,
          JSON.stringify(
            {
              appsScriptUrl: runtimeAppsScriptUrl,
              useSheetsV2,
              sheetsV2Url
            },
            null,
            2
          )
        );
      } catch {
        // Non-fatal on ephemeral serverless runtime
      }

      return res.json({
        success: true,
        message: '✓ Google Apps Script & Sheets V2 configuration updated successfully',
        hasAppsScriptUrl: Boolean(runtimeAppsScriptUrl),
        useSheetsV2,
        hasSheetsV2Url: Boolean(sheetsV2Url),
        hasSheetsV2ApiKey: Boolean(sheetsV2ApiKey)
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  // Seamless Background Google Sheets & Drive Logger Route (Authenticated)
  app.post('/api/sheets/log', requireAuth, async (req, res) => {
    try {
      const session = req.authSession!;
      const auditData = req.body || {};
      const canActOnBehalfOfOthers = isServerSupervisorRole(session.role);
      const safeOutletName = sanitizeExternalText(auditData.outletName, 200);
      const safeCategory = sanitizeExternalText(auditData.category, 80);

      console.log('[Server Proxy Log] Auto-saving audit log in background:', {
        outlet: safeOutletName,
        category: safeCategory,
        totalFacings: auditData.totalFacings,
        shareOfShelf: `${auditData.shareOfShelfPct}% (${auditData.shareOfShelfLabel})`
      });

      let existingLogs: any[] = [];
      try {
        if (fs.existsSync(AUDIT_LOGS_FILE)) {
          existingLogs = JSON.parse(fs.readFileSync(AUDIT_LOGS_FILE, 'utf-8'));
        }
      } catch {
        existingLogs = [];
      }

      const auditId = String(auditData.auditId || auditData.rowKey || '').trim();
      const logId = auditId || `audit-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;

      if (auditId && !auditData.forceRetry) {
        const existingMatch = existingLogs.find((item) => item && (item.auditId === auditId || item.id === auditId));
        if (existingMatch) {
          return res.json({
            success: true,
            deduplicated: true,
            message: '✓ Audit row already recorded for this audit identifier',
            appsScriptStatus: 'deduplicated',
            spreadsheetId: TARGET_SPREADSHEET_ID,
            spreadsheetUrl: TARGET_SPREADSHEET_URL,
            driveFolderId: TARGET_DRIVE_FOLDER_ID,
            driveFolderUrl: TARGET_DRIVE_FOLDER_URL,
            logId: existingMatch.id,
            record: existingMatch
          });
        }
      }

      const brandBreakdownStr = auditData.counts
        ? Object.entries(auditData.counts)
            .map(([brand, cnt]) => `${sanitizeExternalText(brand, 60)}: ${Number(cnt) || 0}`)
            .join(' | ')
        : '';

      // Strict HTTPS-only photoUrl enforcement for Google Sheets persistence (never persist Base64/blob)
      const driveUrl = sanitizeHttpsDriveUrl(
        auditData.driveUrl || auditData.drive_url || auditData.photoUrl || auditData.photoDataUrl || ''
      );
      const driveId = sanitizeExternalText(auditData.driveId || auditData.drive_id || '', 120);
      const photoUrl = driveUrl;
      const imageFormula = photoUrl ? `=IMAGE("${photoUrl}")` : 'No Photo';

      const discrepancyLog = sanitizeExternalText(
        auditData.discrepancyLog || 'No manual overrides (AI counts accepted)',
        500
      );
      const unmappedRemark = sanitizeExternalText(auditData.unmappedRemark || '', 500);
      const latitude =
        typeof auditData.latitude === 'number' ? auditData.latitude : Number(auditData.latitude) || 25.2854;
      const longitude =
        typeof auditData.longitude === 'number' ? auditData.longitude : Number(auditData.longitude) || 51.531;
      const locationSource = sanitizeExternalText(auditData.locationSource || 'device_gps', 40);
      const accountName = sanitizeExternalText(auditData.accountName || '', 120);
      const outletCode = sanitizeExternalText(auditData.outletCode || '', 60);

      const attributedRepId =
        canActOnBehalfOfOthers && auditData.repId ? sanitizeExternalText(auditData.repId, 40) : session.repId;
      const attributedRepName =
        canActOnBehalfOfOthers && auditData.repName ? sanitizeExternalText(auditData.repName, 120) : session.name;

      const logEntry = {
        id: logId,
        auditId: auditId || logId,
        timestamp: auditData.timestamp || getDohaIsoDisplay(),
        repId: attributedRepId,
        repName: attributedRepName,
        accountName,
        outletId: sanitizeExternalText(auditData.outletId, 80),
        outletCode,
        outletName: safeOutletName,
        category: safeCategory,
        totalFacings: auditData.totalFacings,
        shareOfShelfPct: auditData.shareOfShelfPct,
        shareOfShelfLabel: auditData.shareOfShelfLabel,
        brandBreakdown: brandBreakdownStr,
        counts: auditData.counts,
        originalAiCounts: auditData.originalAiCounts || auditData.counts,
        discrepancyLog,
        latitude,
        longitude,
        locationSource,
        unmappedRemark,
        priceTagOk: auditData.priceTagOk ? 'Yes' : 'No',
        posmShelfSticker: auditData.posmShelfSticker ? 'Yes' : 'No',
        posmWobblers: auditData.posmWobblers ? 'Yes' : 'No',
        needsReview: auditData.needsReview ? 'Yes' : 'No',
        imageFormula,
        driveId,
        driveUrl,
        photoUrl,
        photoDataUrl: photoUrl,
        driveFolderUrl: TARGET_DRIVE_FOLDER_URL,
        spreadsheetUrl: TARGET_SPREADSHEET_URL,
        replyText: auditData.replyText || 'QFI Visit Audit Record',
        created_at: new Date().toISOString()
      };

      const filteredLogs = auditId
        ? existingLogs.filter((item) => item && item.auditId !== auditId && item.id !== auditId)
        : existingLogs;
      filteredLogs.unshift(logEntry);
      try {
        fs.writeFileSync(AUDIT_LOGS_FILE, JSON.stringify(filteredLogs, null, 2));
      } catch {
        // Non-fatal on ephemeral serverless runtime
      }

      let appsScriptStatus = 'none';
      const targetAppsScriptUrl = runtimeAppsScriptUrl || process.env.APPS_SCRIPT_URL;
      if (targetAppsScriptUrl && !auditData.skipAppsScriptForward) {
        try {
          const scriptRes = await fetch(targetAppsScriptUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(logEntry)
          });
          appsScriptStatus = scriptRes.ok ? 'forwarded_successfully' : `http_${scriptRes.status}`;
        } catch (err: any) {
          console.warn('Apps Script forward warning:', err?.message);
          appsScriptStatus = 'forward_error';
        }
      }

      return res.json({
        success: true,
        message:
          appsScriptStatus === 'forwarded_successfully'
            ? '✓ Recorded directly to Google Sheet & uploaded to Google Drive Folder!'
            : '✓ Audit row saved locally and queued for Google Sheet & Drive',
        appsScriptStatus,
        spreadsheetId: TARGET_SPREADSHEET_ID,
        spreadsheetUrl: TARGET_SPREADSHEET_URL,
        driveFolderId: TARGET_DRIVE_FOLDER_ID,
        driveFolderUrl: TARGET_DRIVE_FOLDER_URL,
        logId,
        record: logEntry
      });
    } catch (error: any) {
      console.error('Server Sheets Auto-Log Error:', error);
      return res.status(500).json({
        success: false,
        error: error?.message || 'Failed to auto-save audit to Google Sheet'
      });
    }
  });

  // Dedicated Google Apps Script Proxy endpoint (Authenticated + SSRF-allowlisted + auditId deduplicated)
  app.post('/api/sheets/apps-script-proxy', requireAuth, async (req, res) => {
    try {
      const session = req.authSession!;
      const { payload, appsScriptUrl, targetUrl: legacyTargetUrl, forceRetry } = req.body || {};
      if (!payload || typeof payload !== 'object') {
        return res.status(400).json({ success: false, error: 'Missing required payload body' });
      }

      const allowedScriptHosts = [
        'script.google.com',
        'script.googleusercontent.com',
        extractHostnameSafe(runtimeAppsScriptUrl),
        extractHostnameSafe(sheetsV2Url),
        extractHostnameSafe(process.env.APPS_SCRIPT_URL)
      ].filter(Boolean);

      const candidateCustomUrl = appsScriptUrl || legacyTargetUrl;
      if (candidateCustomUrl && !isAllowedProxyTarget(String(candidateCustomUrl), allowedScriptHosts)) {
        return res.status(403).json({
          success: false,
          error: 'Disallowed Apps Script target URL'
        });
      }

      // Enforce session attribution for non-supervisors
      const safePayload = { ...payload };
      if (!isServerSupervisorRole(session.role) && safePayload.visit && typeof safePayload.visit === 'object') {
        safePayload.visit = {
          ...safePayload.visit,
          rep: session.name,
          rep_id: session.repId
        };
      }

      const dedupKey = safePayload.audit_id
        ? `${safePayload.action || 'sync_visit'}|${String(safePayload.audit_id)}`
        : '';
      if (dedupKey && !forceRetry) {
        const cached = recentAuditSyncIds.get(dedupKey);
        if (cached && Date.now() - cached.timestamp < AUDIT_SYNC_DEDUP_TTL_MS) {
          return res.json({ ...cached.response, deduplicated: true });
        }
      }

      if (useSheetsV2 && (sheetsV2Url || appsScriptUrl)) {
        const targetUrl = sheetsV2Url || String(appsScriptUrl);
        if (!isAllowedProxyTarget(targetUrl, allowedScriptHosts)) {
          return res.status(403).json({ success: false, error: 'Disallowed Sheets V2 URL' });
        }
        if (!sheetsV2ApiKey) {
          return res.status(503).json({
            success: false,
            backend: 'V2',
            error: 'Sheets V2 API key is not configured on the server'
          });
        }
        const v2Payload = {
          api_key: sheetsV2ApiKey,
          action: safePayload.action || 'sync_visit',
          audit_id: safePayload.audit_id || undefined,
          visit: safePayload.visit || null,
          tables: safePayload.tables || {}
        };

        console.log('[Server Proxy V2] Dispatching to Google Sheets V2 Backend');
        try {
          const response = await fetch(targetUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(v2Payload)
          });
          const v2Res = await response.json();
          const resultBody = {
            success: response.ok && v2Res.ok !== false,
            backend: 'V2',
            message: '✓ Synced to Google Sheets V2 Backend',
            data: v2Res
          };
          if (resultBody.success && dedupKey) {
            recentAuditSyncIds.set(dedupKey, { timestamp: Date.now(), response: resultBody });
          }
          return res.json(resultBody);
        } catch (err: any) {
          console.warn('[Server Proxy V2] Forward error:', err?.message);
          return res.status(502).json({
            success: false,
            backend: 'V2',
            error: 'V2 forward error: ' + err?.message
          });
        }
      }

      const targetUrl = String(appsScriptUrl || runtimeAppsScriptUrl || process.env.APPS_SCRIPT_URL || '');
      let forwardStatus = 'stored_locally';

      if (targetUrl) {
        if (!isAllowedProxyTarget(targetUrl, allowedScriptHosts)) {
          return res.status(403).json({ success: false, error: 'Disallowed Apps Script URL' });
        }
        try {
          const response = await fetch(targetUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(safePayload)
          });
          forwardStatus = response.ok ? 'forwarded_to_apps_script' : `apps_script_status_${response.status}`;
        } catch (err: any) {
          console.warn('Apps Script direct POST error:', err?.message);
          forwardStatus = 'forward_failed_queued';
        }
      }

      const v1Result = {
        success: true,
        backend: 'V1',
        message: '✓ Apps script proxy payload received & processed',
        status: forwardStatus,
        payload: safePayload
      };
      if (dedupKey) {
        recentAuditSyncIds.set(dedupKey, { timestamp: Date.now(), response: v1Result });
      }
      return res.json(v1Result);
    } catch (error: any) {
      console.error('Apps script proxy error:', error);
      return res.status(500).json({ success: false, error: error?.message || 'Proxy server error' });
    }
  });

  // Dedicated Google Drive Photo Upload Endpoint (Authenticated)
  app.post('/api/upload-drive-photo', requireAuth, async (req, res) => {
    try {
      const { photoId, visitId, photoLabel, image, outlet, category, field, filename, mime_type } =
        req.body || {};
      if (!image) {
        return res.status(400).json({ success: false, error: 'Missing image data' });
      }

      if (useSheetsV2 && sheetsV2Url && sheetsV2ApiKey) {
        try {
          const v2PhotoPayload = {
            api_key: sheetsV2ApiKey,
            action: 'upload_drive_photo',
            visit_id: visitId || 'visit_general',
            outlet: outlet || 'General Outlet',
            category: category || 'General',
            field: field || photoLabel || 'photo',
            filename: filename || `${visitId || 'visit'}_${category || 'cat'}_${photoLabel || 'photo'}.jpg`,
            mime_type: mime_type || 'image/jpeg',
            data_base64: image
          };

          const response = await fetch(sheetsV2Url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(v2PhotoPayload)
          });

          if (response.ok) {
            const v2Res = await response.json();
            const safeDriveUrl = sanitizeExternalUrl(v2Res?.url, false);
            if (safeDriveUrl) {
              return res.json({
                success: true,
                backend: 'V2',
                driveUrl: safeDriveUrl,
                fileId: sanitizeExternalText(v2Res.file_id, 120),
                folderPath: sanitizeExternalText(v2Res.folder_path, 200)
              });
            }
          }
        } catch (err: any) {
          console.warn('[upload-drive-photo V2] Forward error to V2 Apps Script:', err?.message);
        }
      }

      const targetUrl = runtimeAppsScriptUrl || process.env.APPS_SCRIPT_URL;
      let driveUrl = '';

      if (targetUrl) {
        try {
          const response = await fetch(targetUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'upload_drive_photo',
              photoId: photoId || `photo_${Date.now()}`,
              visitId: visitId || 'visit_general',
              photoLabel: photoLabel || 'questionnaire_photo',
              image
            })
          });
          if (response.ok) {
            const result = await response.json();
            const safeUrl = sanitizeExternalUrl(result?.driveUrl || result?.url, false);
            if (safeUrl) {
              driveUrl = safeUrl;
            }
          }
        } catch (err: any) {
          console.warn('[upload-drive-photo V1] Forward error to Apps Script:', err?.message);
        }
      }

      if (!driveUrl) {
        return res.status(502).json({
          success: false,
          retryable: true,
          error: 'Google Drive upload did not return a confirmed file URL'
        });
      }

      return res.json({
        success: true,
        backend: 'V1',
        driveUrl,
        folderId: TARGET_DRIVE_FOLDER_ID
      });
    } catch (error: any) {
      console.error('Error in /api/upload-drive-photo:', error);
      return res.status(500).json({ success: false, retryable: true, error: error?.message || 'Photo upload error' });
    }
  });

  // Server-side Google Drive Image Proxy (Authenticated + strictly locked to validated Google Drive File IDs)
  app.get('/api/drive/image', requireAuth, async (req, res) => {
    try {
      const rawId = typeof req.query.id === 'string' ? req.query.id.trim() : '';
      const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';

      let fileId = '';
      const DRIVE_ID_RE = /^[a-zA-Z0-9_-]{10,120}$/;

      if (rawId && DRIVE_ID_RE.test(rawId)) {
        fileId = rawId;
      } else if (rawUrl) {
        try {
          const parsed = new URL(rawUrl);
          const host = parsed.hostname.toLowerCase();
          const isAllowedDriveHost =
            host === 'drive.google.com' ||
            host.endsWith('.drive.google.com') ||
            host === 'drive.usercontent.google.com' ||
            host === 'docs.google.com' ||
            host.endsWith('.googleusercontent.com');
          if (isAllowedDriveHost) {
            const mFileD = parsed.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
            const mShortD = parsed.pathname.match(/\/d\/([a-zA-Z0-9_-]+)/);
            const qId = parsed.searchParams.get('id');
            const candidate = (mFileD?.[1] || mShortD?.[1]?.split('=')[0] || qId || '').trim();
            if (DRIVE_ID_RE.test(candidate)) {
              fileId = candidate;
            }
          }
        } catch {
          // Invalid URL
        }
      }

      if (!fileId) {
        return res.status(400).json({ ok: false, error: 'Valid Google Drive file ID is required' });
      }

      const candidateUrls = [
        `https://lh3.googleusercontent.com/d/${fileId}=w2000`,
        `https://drive.google.com/thumbnail?id=${fileId}&sz=w2000`,
        `https://drive.usercontent.google.com/download?id=${fileId}&export=view`,
        `https://drive.google.com/uc?export=download&id=${fileId}`
      ];

      let lastStatus = 404;
      for (const candidateUrl of candidateUrls) {
        try {
          const upstream = await fetch(candidateUrl, {
            method: 'GET',
            redirect: 'follow',
            headers: {
              'User-Agent': 'Mozilla/5.0 (compatible; MarvizAuditBot/1.0)',
              Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8'
            },
            signal: AbortSignal.timeout(12000)
          });

          lastStatus = upstream.status;
          const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
          if (upstream.ok && contentType.startsWith('image/') && !contentType.includes('svg')) {
            const arrBuf = await upstream.arrayBuffer();
            if (arrBuf.byteLength > 0 && arrBuf.byteLength <= 20 * 1024 * 1024) {
              res.setHeader('Content-Type', contentType.split(';')[0].trim());
              res.setHeader('Cache-Control', 'private, max-age=3600');
              res.setHeader('X-Content-Type-Options', 'nosniff');
              res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
              return res.status(200).send(Buffer.from(arrBuf));
            }
          }
        } catch {
          // Try next Google Drive mirror
        }
      }

      return res.status(lastStatus >= 400 ? lastStatus : 404).json({
        ok: false,
        error: 'Google Drive image unavailable or not shared with link access'
      });
    } catch (error: any) {
      return res.status(500).json({ ok: false, error: error?.message || 'Drive image proxy error' });
    }
  });

  // Fetch recorded audit logs (Authenticated & scoped by executive/supervisor role)
  app.get('/api/sheets/logs', requireAuth, (req, res) => {
    try {
      const session = req.authSession!;
      const canViewAll = isServerSupervisorRole(session.role);
      if (fs.existsSync(AUDIT_LOGS_FILE)) {
        const allLogs: any[] = JSON.parse(fs.readFileSync(AUDIT_LOGS_FILE, 'utf-8'));
        const scopedLogs = canViewAll
          ? allLogs
          : (Array.isArray(allLogs) ? allLogs : []).filter((entry) =>
              matchesSessionIdentity(session, entry?.repName, entry?.repId)
            );
        return res.json({ success: true, logs: scopedLogs });
      }
      return res.json({ success: true, logs: [] });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error?.message });
    }
  });

  // Persistent Vision AI Job Lock, State, Callback & Health Endpoints
  // Strictly fail-closed (HTTP 503) in production if Apps Script persistent lock store is unavailable.
  app.get('/api/audits/jobs/health', requireAuth, (_req, res) => {
    const lockTarget = resolveAppsScriptLockTarget();
    const callbackSecretConfigured = Boolean((process.env.N8N_CALLBACK_SECRET || sheetsV2ApiKey || '').trim());
    const n8nReconciliationConfigured = Boolean(
      (process.env.N8N_API_URL || '').trim() && (process.env.N8N_API_KEY || '').trim()
    );
    const persistentReady = Boolean(lockTarget);
    const ready = persistentReady || allowLocalVisionJobStore;
    return res.status(ready ? 200 : 503).json({
      ok: ready,
      mode: persistentReady
        ? 'apps_script_persistent'
        : allowLocalVisionJobStore
        ? 'local_dev_fallback'
        : 'unconfigured_fail_closed',
      isProductionRuntime,
      appsScriptConfigured: persistentReady,
      callbackSecretConfigured,
      n8nReconciliationConfigured
    });
  });

  app.post('/api/audits/jobs/claim', requireAuth, async (req, res) => {
    try {
      const session = req.authSession!;
      const body = req.body || {};
      const auditId = sanitizeExternalText(body.auditId || body.audit_id || '', 160);
      if (!auditId) {
        return res.status(400).json({ ok: false, error: 'audit_id is required' });
      }

      const rawCatInput = body.category;
      const normalizedCat = normalizeAuditCategoryStrict(rawCatInput);
      if (normalizedCat === null) {
        return res.status(400).json({
          ok: false,
          error: `Unsupported category '${sanitizeExternalText(rawCatInput, 60)}'. Expected edible_oil, flour, or pasta.`
        });
      }

      const allowFailedRetry = Boolean(body.allowFailedRetry ?? body.allow_failed_retry);
      const allowStaleClaimRecovery = body.allowStaleClaimRecovery ?? body.allow_stale_claim_recovery ?? true;
      const visitId = sanitizeExternalText(body.visitId || body.visit_id || '', 120);
      const outletId = sanitizeExternalText(body.outletId || body.outlet_id || '', 120);
      const bayKey = sanitizeExternalText(body.bayKey || body.bay_key || '', 40);

      const outcome = await withAuditLock(auditId, async () => {
        // 1. Authoritative persistent Google Apps Script LockService
        let remoteRes = await callAppsScriptVisionAction({
          action: 'claim_vision_job',
          audit_id: auditId,
          visit_id: visitId,
          outlet_id: outletId,
          category: normalizedCat,
          bay_key: bayKey,
          rep_id: session.repId,
          rep_name: session.name,
          allow_failed_retry: allowFailedRetry,
          allow_stale_claim_recovery: Boolean(allowStaleClaimRecovery)
        });

        const nowIso = new Date().toISOString();

        if (remoteRes.ok) {
          let remote = remoteRes.data;

          // Safe Reconciliation: if lease is stale/expired on a processing job, verify n8n execution before ever allowing retry
          if (remote && !remote.allowed && remote.stale_processing && remote.execution_id) {
            const recOutcome = await reconcileN8nExecutionStatus(String(remote.execution_id));
            if (recOutcome.outcome === 'still_running') {
              await callAppsScriptVisionAction({
                action: 'reconcile_vision_job',
                audit_id: auditId,
                execution_id: String(remote.execution_id),
                outcome: 'still_running'
              });
              remote = {
                ...remote,
                allowed: false,
                deduplicated: true,
                execution_still_running: true,
                requires_execution_reconciliation: false,
                status: 'processing',
                stage: 'ai_analysis_in_progress',
                error_message:
                  recOutcome.message ||
                  'Existing n8n execution is still running. Reconnect instead of starting duplicate inference.'
              };
            } else if (recOutcome.outcome === 'confirmed_failed') {
              await callAppsScriptVisionAction({
                action: 'reconcile_vision_job',
                audit_id: auditId,
                execution_id: String(remote.execution_id),
                outcome: 'confirmed_failed',
                error_message: recOutcome.message || 'Previous n8n execution terminated without result.'
              });
              if (allowFailedRetry) {
                const retryClaim = await callAppsScriptVisionAction({
                  action: 'claim_vision_job',
                  audit_id: auditId,
                  visit_id: visitId,
                  outlet_id: outletId,
                  category: normalizedCat,
                  bay_key: bayKey,
                  rep_id: session.repId,
                  rep_name: session.name,
                  allow_failed_retry: true,
                  allow_stale_claim_recovery: Boolean(allowStaleClaimRecovery)
                });
                if (retryClaim.ok) {
                  remote = retryClaim.data;
                }
              } else {
                remote = {
                  ...remote,
                  allowed: false,
                  deduplicated: true,
                  status: 'failed',
                  stage: 'failed',
                  stale_processing: false,
                  requires_execution_reconciliation: false,
                  error_message: recOutcome.message || 'Previous n8n execution failed. Tap Retry Vision AI.'
                };
              }
            } else {
              // Reconciliation unavailable -> fail safe, never trigger duplicate Vision inference
              remote = {
                ...remote,
                allowed: false,
                deduplicated: true,
                requires_execution_reconciliation: true,
                error_message:
                  'Cannot confirm previous n8n execution stopped. Reconnect or check n8n Executions tab before retrying.'
              };
            }
          }

          if (allowLocalVisionJobStore) {
            const jobsMap = readLocalVisionJobs();
            jobsMap[auditId] = {
              audit_id: auditId,
              visit_id: visitId,
              outlet_id: outletId,
              category: normalizedCat,
              bay_key: bayKey,
              rep_id: session.repId,
              rep_name: session.name,
              status: remote.status || 'submitted',
              stage: remote.stage || 'preparing_image',
              execution_id: sanitizeExternalText(remote.execution_id || jobsMap[auditId]?.execution_id || '', 80),
              claim_token: sanitizeExternalText(remote.claim_token || jobsMap[auditId]?.claim_token || '', 160),
              callback_id: sanitizeExternalText(remote.callback_id || '', 160),
              drive_id: sanitizeExternalText(remote.drive_id || '', 120),
              drive_url: sanitizeHttpsDriveUrl(remote.drive_url || ''),
              result: remote.result || jobsMap[auditId]?.result || null,
              error_message: sanitizeExternalText(remote.error_message || '', 500),
              attempt_count: Number(remote.attempt_count) || 1,
              created_at: jobsMap[auditId]?.created_at || remote.created_at || nowIso,
              updated_at: remote.updated_at || nowIso
            };
            writeLocalVisionJobs(jobsMap);
          }
          return { httpStatus: 200, body: remote };
        }

        // Strict fail-closed in production: never silently fall back to ephemeral /tmp storage
        if (!allowLocalVisionJobStore) {
          return {
            httpStatus: 503,
            body: {
              ok: false,
              persistent_store_unavailable: true,
              reason: remoteRes.reason,
              error: `Persistent audit lock store unavailable in production (${remoteRes.message}).`
            }
          };
        }

        // 2. Local dev-only atomic lock store
        const jobsMap = readLocalVisionJobs();
        const existing = jobsMap[auditId];
        if (existing) {
          const meta = computeLocalVisionJobLifecycle(existing);
          const curStatus = meta.curStatus;
          if (curStatus === 'completed') {
            return {
              httpStatus: 200,
              body: {
                ok: true,
                allowed: false,
                deduplicated: true,
                audit_id: auditId,
                status: 'completed',
                stage: existing.stage || 'analysis_complete',
                execution_id: existing.execution_id || '',
                claim_token: existing.claim_token || '',
                callback_id: existing.callback_id || '',
                drive_id: existing.drive_id || '',
                drive_url: sanitizeHttpsDriveUrl(existing.drive_url || ''),
                result: existing.result || null,
                updated_at: existing.updated_at
              }
            };
          }
          if (curStatus === 'submitted' || curStatus === 'processing') {
            // If stale processing with execution_id, run safe reconciliation first
            if (meta.staleProcessing && meta.executionId) {
              const recOutcome = await reconcileN8nExecutionStatus(meta.executionId);
              if (recOutcome.outcome === 'still_running') {
                jobsMap[auditId] = {
                  ...existing,
                  status: 'processing',
                  stage: 'ai_analysis_in_progress',
                  updated_at: nowIso
                };
                writeLocalVisionJobs(jobsMap);
                return {
                  httpStatus: 200,
                  body: {
                    ok: true,
                    allowed: false,
                    deduplicated: true,
                    execution_still_running: true,
                    audit_id: auditId,
                    status: 'processing',
                    stage: 'ai_analysis_in_progress',
                    execution_id: meta.executionId,
                    error_message: recOutcome.message || 'Existing n8n execution is still running.',
                    updated_at: nowIso
                  }
                };
              }
              if (recOutcome.outcome === 'confirmed_failed' && allowFailedRetry) {
                const retryAttempt = (Number(existing.attempt_count) || 1) + 1;
                const retryToken = `clm_${auditId.slice(-16)}_a${retryAttempt}_${Date.now().toString(36)}`;
                jobsMap[auditId] = {
                  ...existing,
                  status: 'submitted',
                  stage: 'preparing_image',
                  execution_id: '',
                  claim_token: retryToken,
                  callback_id: '',
                  error_message: '',
                  attempt_count: retryAttempt,
                  updated_at: nowIso
                };
                writeLocalVisionJobs(jobsMap);
                return {
                  httpStatus: 200,
                  body: {
                    ok: true,
                    allowed: true,
                    deduplicated: false,
                    audit_id: auditId,
                    status: 'submitted',
                    stage: 'preparing_image',
                    claim_token: retryToken,
                    attempt_count: retryAttempt,
                    updated_at: nowIso
                  }
                };
              }
              return {
                httpStatus: 200,
                body: {
                  ok: true,
                  allowed: false,
                  deduplicated: true,
                  audit_id: auditId,
                  status: curStatus,
                  stage: existing.stage || 'ai_analysis_in_progress',
                  execution_id: meta.executionId,
                  stale_processing: true,
                  requires_execution_reconciliation: true,
                  age_ms: meta.ageMs,
                  error_message:
                    'Cannot confirm whether existing n8n execution finished. Reconnect or check n8n Executions tab.',
                  updated_at: existing.updated_at
                }
              };
            }

            // Only pre-upload interruptions with NO execution_id can reclaim without reconciliation
            const canReclaimPreUpload = Boolean(allowStaleClaimRecovery) && meta.recoverableAbandonedClaim;

            if (!canReclaimPreUpload) {
              return {
                httpStatus: 200,
                body: {
                  ok: true,
                  allowed: false,
                  deduplicated: true,
                  audit_id: auditId,
                  status: curStatus,
                  stage: existing.stage || 'ai_analysis_in_progress',
                  execution_id: meta.executionId,
                  claim_token: existing.claim_token || '',
                  drive_id: existing.drive_id || '',
                  drive_url: sanitizeHttpsDriveUrl(existing.drive_url || ''),
                  recoverable_abandoned_claim: meta.recoverableAbandonedClaim,
                  stale_processing: meta.staleProcessing,
                  requires_execution_reconciliation: meta.staleProcessing,
                  age_ms: meta.ageMs,
                  updated_at: existing.updated_at
                }
              };
            }

            const reclaimedAttempt = (Number(existing.attempt_count) || 1) + 1;
            const reclaimedToken = `clm_${auditId.slice(-16)}_a${reclaimedAttempt}_${Date.now().toString(36)}`;
            jobsMap[auditId] = {
              ...existing,
              status: 'submitted',
              stage: 'preparing_image',
              execution_id: '',
              claim_token: reclaimedToken,
              callback_id: '',
              error_message: '',
              attempt_count: reclaimedAttempt,
              updated_at: nowIso
            };
            writeLocalVisionJobs(jobsMap);
            return {
              httpStatus: 200,
              body: {
                ok: true,
                allowed: true,
                deduplicated: false,
                recovered_abandoned_claim: true,
                audit_id: auditId,
                status: 'submitted',
                stage: 'preparing_image',
                claim_token: reclaimedToken,
                attempt_count: reclaimedAttempt,
                updated_at: nowIso
              }
            };
          }
          if (curStatus === 'failed' && !allowFailedRetry) {
            return {
              httpStatus: 200,
              body: {
                ok: true,
                allowed: false,
                deduplicated: true,
                audit_id: auditId,
                status: 'failed',
                stage: 'failed',
                execution_id: existing.execution_id || '',
                error_message: existing.error_message || 'Previous analysis attempt failed',
                updated_at: existing.updated_at
              }
            };
          }

          const nextAttempt = (Number(existing.attempt_count) || 1) + 1;
          const retryToken = `clm_${auditId.slice(-16)}_a${nextAttempt}_${Date.now().toString(36)}`;
          jobsMap[auditId] = {
            ...existing,
            status: 'submitted',
            stage: 'preparing_image',
            execution_id: '',
            claim_token: retryToken,
            callback_id: '',
            error_message: '',
            attempt_count: nextAttempt,
            updated_at: nowIso
          };
          writeLocalVisionJobs(jobsMap);
          return {
            httpStatus: 200,
            body: {
              ok: true,
              allowed: true,
              deduplicated: false,
              audit_id: auditId,
              status: 'submitted',
              stage: 'preparing_image',
              claim_token: retryToken,
              attempt_count: nextAttempt,
              updated_at: nowIso
            }
          };
        }

        const initialToken = `clm_${auditId.slice(-16)}_a1_${Date.now().toString(36)}`;
        const created = {
          audit_id: auditId,
          visit_id: visitId,
          outlet_id: outletId,
          category: normalizedCat,
          bay_key: bayKey,
          rep_id: session.repId,
          rep_name: session.name,
          status: 'submitted',
          stage: 'preparing_image',
          execution_id: '',
          claim_token: initialToken,
          callback_id: '',
          drive_id: '',
          drive_url: '',
          result: null,
          error_message: '',
          attempt_count: 1,
          created_at: nowIso,
          updated_at: nowIso
        };
        jobsMap[auditId] = created;
        writeLocalVisionJobs(jobsMap);
        return {
          httpStatus: 200,
          body: {
            ok: true,
            allowed: true,
            deduplicated: false,
            audit_id: auditId,
            status: 'submitted',
            stage: 'preparing_image',
            claim_token: initialToken,
            attempt_count: 1,
            created_at: nowIso,
            updated_at: nowIso
          }
        };
      });

      return res.status(outcome.httpStatus).json(outcome.body);
    } catch (error: any) {
      console.error('[audits/jobs/claim] Error:', error);
      return res.status(500).json({ ok: false, error: error?.message || 'Failed to claim audit job lock' });
    }
  });

  app.post('/api/audits/jobs/state', requireAuth, async (req, res) => {
    try {
      const session = req.authSession!;
      const body = req.body || {};
      const auditId = sanitizeExternalText(body.auditId || body.audit_id || '', 160);
      if (!auditId) {
        return res.status(400).json({ ok: false, error: 'audit_id is required' });
      }

      const normalizedCat = normalizeAuditCategoryStrict(body.category);
      if (normalizedCat === null) {
        return res.status(400).json({
          ok: false,
          error: `Unsupported category '${sanitizeExternalText(body.category, 60)}'. Expected edible_oil, flour, or pasta.`
        });
      }

      const rawStatus = String(body.status || 'processing').trim().toLowerCase();
      const status =
        rawStatus === 'submitted' ||
        rawStatus === 'processing' ||
        rawStatus === 'completed' ||
        rawStatus === 'failed'
          ? rawStatus
          : 'processing';
      const stage = sanitizeExternalText(body.stage || status, 60);
      const executionId = sanitizeExternalText(body.executionId || body.execution_id || '', 80);
      const claimToken = sanitizeExternalText(body.claimToken || body.claim_token || '', 160);
      const driveId = sanitizeExternalText(body.driveId || body.drive_id || '', 120);
      const driveUrl = sanitizeHttpsDriveUrl(body.driveUrl || body.drive_url || '');
      const errorMessage = sanitizeExternalText(body.errorMessage || body.error_message || '', 500);
      const safeResult = sanitizeVisionResultForPersistence(body.result);

      const outcome = await withAuditLock(auditId, async () => {
        const nowIso = new Date().toISOString();
        const remoteRes = await callAppsScriptVisionAction({
          action: 'update_vision_job',
          audit_id: auditId,
          visit_id: sanitizeExternalText(body.visitId || body.visit_id || '', 120),
          outlet_id: sanitizeExternalText(body.outletId || body.outlet_id || '', 120),
          category: normalizedCat,
          bay_key: sanitizeExternalText(body.bayKey || body.bay_key || '', 40),
          rep_id: session.repId,
          rep_name: session.name,
          status,
          stage,
          execution_id: executionId,
          claim_token: claimToken,
          drive_id: driveId,
          drive_url: driveUrl,
          result: safeResult,
          error_message: errorMessage
        });

        if (remoteRes.ok) {
          const remote = remoteRes.data;
          if (allowLocalVisionJobStore) {
            const jobsMap = readLocalVisionJobs();
            const existing = jobsMap[auditId];
            jobsMap[auditId] = {
              ...(existing || {
                audit_id: auditId,
                rep_id: session.repId,
                rep_name: session.name,
                attempt_count: 1,
                created_at: nowIso
              }),
              status: remote.status || status,
              stage: remote.stage || stage,
              execution_id: remote.execution_id || executionId || existing?.execution_id || '',
              claim_token: remote.claim_token || claimToken || existing?.claim_token || '',
              drive_id: remote.drive_id || driveId || existing?.drive_id || '',
              drive_url:
                sanitizeHttpsDriveUrl(remote.drive_url || '') ||
                driveUrl ||
                sanitizeHttpsDriveUrl(existing?.drive_url || ''),
              result: remote.result || safeResult || existing?.result || null,
              error_message: remote.error_message ?? errorMessage,
              updated_at: remote.updated_at || nowIso
            };
            writeLocalVisionJobs(jobsMap);
          }
          return { httpStatus: 200, body: remote };
        }

        if (!allowLocalVisionJobStore) {
          return {
            httpStatus: 503,
            body: {
              ok: false,
              persistent_store_unavailable: true,
              reason: remoteRes.reason,
              error: `Persistent audit job state store unavailable in production (${remoteRes.message}).`
            }
          };
        }

        const jobsMap = readLocalVisionJobs();
        const existing = jobsMap[auditId];

        // Never regress a completed job back to submitted/processing/failed
        if (existing?.status === 'completed' && status !== 'completed') {
          return {
            httpStatus: 200,
            body: {
              ok: true,
              deduplicated: true,
              audit_id: auditId,
              status: 'completed',
              stage: existing.stage || 'analysis_complete',
              execution_id: existing.execution_id || '',
              claim_token: existing.claim_token || '',
              drive_id: existing.drive_id || '',
              drive_url: sanitizeHttpsDriveUrl(existing.drive_url || ''),
              result: existing.result || null,
              updated_at: existing.updated_at
            }
          };
        }

        // Ownership guard in local store
        if (existing?.claim_token && claimToken && existing.claim_token !== claimToken) {
          return {
            httpStatus: 200,
            body: {
              ok: true,
              deduplicated: true,
              reason: 'stale_claim_owner',
              audit_id: auditId,
              status: existing.status,
              stage: existing.stage,
              execution_id: existing.execution_id || '',
              updated_at: existing.updated_at
            }
          };
        }

        const nextRecord = {
          ...(existing || {
            audit_id: auditId,
            rep_id: session.repId,
            rep_name: session.name,
            attempt_count: 1,
            created_at: nowIso
          }),
          status,
          stage,
          execution_id: executionId || existing?.execution_id || '',
          claim_token: existing?.claim_token || claimToken,
          drive_id: driveId || existing?.drive_id || '',
          drive_url: driveUrl || sanitizeHttpsDriveUrl(existing?.drive_url || ''),
          result: safeResult || existing?.result || null,
          error_message: errorMessage,
          updated_at: nowIso
        };
        jobsMap[auditId] = nextRecord;
        writeLocalVisionJobs(jobsMap);

        return {
          httpStatus: 200,
          body: {
            ok: true,
            audit_id: auditId,
            status: nextRecord.status,
            stage: nextRecord.stage,
            execution_id: nextRecord.execution_id,
            claim_token: nextRecord.claim_token,
            drive_id: nextRecord.drive_id,
            drive_url: nextRecord.drive_url,
            result: nextRecord.result,
            updated_at: nextRecord.updated_at
          }
        };
      });

      return res.status(outcome.httpStatus).json(outcome.body);
    } catch (error: any) {
      console.error('[audits/jobs/state] Error:', error);
      return res.status(500).json({ ok: false, error: error?.message || 'Failed to update job state' });
    }
  });

  app.get('/api/audits/jobs/:auditId', requireAuth, async (req, res) => {
    try {
      const auditId = sanitizeExternalText(req.params.auditId || '', 160);
      if (!auditId) {
        return res.status(400).json({ ok: false, error: 'audit_id is required' });
      }

      const remoteRes = await callAppsScriptVisionAction({
        action: 'get_vision_job',
        audit_id: auditId
      });

      if (remoteRes.ok) {
        const remote = remoteRes.data;
        if (!remote.found) {
          return res.json({ ok: true, found: false, audit_id: auditId });
        }
        if (allowLocalVisionJobStore) {
          const jobsMap = readLocalVisionJobs();
          jobsMap[auditId] = {
            ...remote,
            drive_url: sanitizeHttpsDriveUrl(remote.drive_url || ''),
            result: sanitizeVisionResultForPersistence(remote.result) || remote.result || null
          };
          writeLocalVisionJobs(jobsMap);
        }
        return res.json({
          ok: true,
          found: true,
          audit_id: auditId,
          status: remote.status,
          stage: remote.stage,
          execution_id: sanitizeExternalText(remote.execution_id || '', 80),
          callback_id: sanitizeExternalText(remote.callback_id || '', 160),
          drive_id: sanitizeExternalText(remote.drive_id || '', 120),
          drive_url: sanitizeHttpsDriveUrl(remote.drive_url || ''),
          result: remote.result || null,
          error_message: sanitizeExternalText(remote.error_message || '', 500),
          recoverable_abandoned_claim: Boolean(remote.recoverable_abandoned_claim),
          stale_processing: Boolean(remote.stale_processing),
          requires_execution_reconciliation: Boolean(remote.requires_execution_reconciliation ?? remote.stale_processing),
          age_ms: Number(remote.age_ms) || 0,
          updated_at: remote.updated_at || ''
        });
      }

      // Fail closed in production when persistent Apps Script store is unavailable
      if (!allowLocalVisionJobStore) {
        return res.status(503).json({
          ok: false,
          persistent_store_unavailable: true,
          reason: remoteRes.reason,
          error: `Persistent audit status store unavailable in production (${remoteRes.message}).`
        });
      }

      const local = readLocalVisionJobs()[auditId];
      if (!local) {
        return res.json({ ok: true, found: false, audit_id: auditId });
      }
      const meta = computeLocalVisionJobLifecycle(local);

      return res.json({
        ok: true,
        found: true,
        audit_id: auditId,
        status: local.status,
        stage: local.stage,
        execution_id: meta.executionId,
        callback_id: local.callback_id || '',
        drive_id: local.drive_id || '',
        drive_url: sanitizeHttpsDriveUrl(local.drive_url || ''),
        result: local.result || null,
        error_message: local.error_message || '',
        recoverable_abandoned_claim: meta.recoverableAbandonedClaim,
        stale_processing: meta.staleProcessing,
        requires_execution_reconciliation: meta.staleProcessing,
        age_ms: meta.ageMs,
        updated_at: local.updated_at || ''
      });
    } catch (error: any) {
      console.error('[audits/jobs/get] Error:', error);
      return res.status(500).json({ ok: false, error: error?.message || 'Failed to fetch audit job status' });
    }
  });

  // Authoritative Async n8n Callback Receiver (supports both completed & failed deliveries)
  app.post('/api/audits/jobs/callback', async (req, res) => {
    try {
      const configuredSecret = (process.env.N8N_CALLBACK_SECRET || sheetsV2ApiKey || '').trim();
      if (!configuredSecret) {
        return res.status(503).json({
          ok: false,
          error: 'Callback authentication secret is not configured on server (N8N_CALLBACK_SECRET).'
        });
      }

      const incomingSecret =
        String(req.headers['x-n8n-callback-secret'] || '').trim() ||
        String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
      if (!incomingSecret || !timingSafeStringEqual(incomingSecret, configuredSecret)) {
        return res.status(401).json({ ok: false, error: 'Unauthorized callback signature' });
      }

      const body = req.body || {};
      const auditId = sanitizeExternalText(body.audit_id || body.auditId || '', 160);
      if (!auditId) {
        return res.status(400).json({ ok: false, error: 'audit_id is required' });
      }

      const executionId = sanitizeExternalText(
        body.execution_id || body.executionId || req.headers['x-n8n-execution-id'] || '',
        80
      );
      const callbackId = sanitizeExternalText(
        body.callback_id || body.callbackId || req.headers['x-n8n-callback-id'] || '',
        160
      );
      const rawStatus = String(
        body.status || (body.success === false || body.error || body.error_message ? 'failed' : 'completed')
      ).toLowerCase();
      const status = rawStatus === 'failed' ? 'failed' : 'completed';
      const stage = status === 'completed' ? 'analysis_complete' : 'failed';
      const driveId = sanitizeExternalText(body.drive_id || body.driveFileId || body.file_id || '', 120);
      const driveUrl = sanitizeHttpsDriveUrl(
        body.drive_url || body.driveUrl || body.annotated_drive_url || body.annotated_image || ''
      );
      const errorMessage = sanitizeExternalText(
        body.error_message || body.errorMessage || (typeof body.error === 'string' ? body.error : body.error?.message) || '',
        500
      );
      const rawResultPayload = body.result && typeof body.result === 'object' ? body.result : body;
      const safeResult =
        status === 'completed'
          ? sanitizeVisionResultForPersistence({
              ...rawResultPayload,
              ...(driveId ? { drive_id: driveId } : {}),
              ...(driveUrl ? { drive_url: driveUrl } : {})
            })
          : null;

      const outcome = await withAuditLock(auditId, async () => {
        const nowIso = new Date().toISOString();

        const remoteRes = await callAppsScriptVisionAction({
          action: 'callback_vision_job',
          audit_id: auditId,
          execution_id: executionId,
          callback_id: callbackId,
          status,
          stage,
          drive_id: driveId,
          drive_url: driveUrl,
          result: safeResult,
          error_message: errorMessage
        });

        if (remoteRes.ok) {
          const remote = remoteRes.data;
          if (allowLocalVisionJobStore) {
            const jobsMap = readLocalVisionJobs();
            jobsMap[auditId] = {
              ...(jobsMap[auditId] || { audit_id: auditId, created_at: nowIso }),
              status: remote.status || status,
              stage: remote.stage || stage,
              execution_id: remote.execution_id || executionId || jobsMap[auditId]?.execution_id || '',
              callback_id: remote.callback_id || callbackId,
              drive_id: remote.drive_id || driveId,
              drive_url: sanitizeHttpsDriveUrl(remote.drive_url || '') || driveUrl,
              result: remote.result || safeResult,
              error_message: remote.error_message ?? errorMessage,
              updated_at: remote.updated_at || nowIso
            };
            writeLocalVisionJobs(jobsMap);
          }
          return {
            httpStatus: 200,
            body: {
              ok: true,
              deduplicated: Boolean(remote.deduplicated),
              reason: remote.reason || undefined,
              audit_id: auditId,
              status: remote.status || status,
              stage: remote.stage || stage,
              execution_id: remote.execution_id || executionId,
              callback_id: remote.callback_id || callbackId,
              drive_id: remote.drive_id || driveId,
              drive_url: sanitizeHttpsDriveUrl(remote.drive_url || '') || driveUrl
            }
          };
        }

        if (!allowLocalVisionJobStore) {
          return {
            httpStatus: 503,
            body: {
              ok: false,
              persistent_store_unavailable: true,
              reason: remoteRes.reason,
              error: `Persistent audit store unavailable in production (${remoteRes.message}).`
            }
          };
        }

        // Dev-only idempotent callback handler mirroring Code.gs handleCallbackVisionJob
        const jobsMap = readLocalVisionJobs();
        const existing = jobsMap[auditId];
        if (existing) {
          const curStatus = String(existing.status || '').toLowerCase();
          const existingCallbackId = String(existing.callback_id || '').trim();
          const existingExecId = String(existing.execution_id || '').trim();

          if (existingExecId && executionId && existingExecId !== executionId) {
            return {
              httpStatus: 200,
              body: {
                ok: true,
                deduplicated: true,
                reason: 'stale_execution_owner',
                audit_id: auditId,
                status: curStatus,
                stage: existing.stage || stage,
                execution_id: existingExecId,
                callback_id: existingCallbackId,
                drive_id: existing.drive_id || '',
                drive_url: sanitizeHttpsDriveUrl(existing.drive_url || '')
              }
            };
          }

          if (
            curStatus === 'completed' ||
            (callbackId && existingCallbackId && existingCallbackId === callbackId) ||
            (curStatus === 'failed' && status === 'failed')
          ) {
            return {
              httpStatus: 200,
              body: {
                ok: true,
                deduplicated: true,
                reason:
                  curStatus === 'completed'
                    ? 'already_completed'
                    : callbackId && existingCallbackId === callbackId
                    ? 'duplicate_callback_id'
                    : 'already_failed',
                audit_id: auditId,
                status: curStatus,
                stage: existing.stage || stage,
                execution_id: existingExecId || executionId,
                callback_id: existingCallbackId || callbackId,
                drive_id: existing.drive_id || '',
                drive_url: sanitizeHttpsDriveUrl(existing.drive_url || '')
              }
            };
          }
        }

        const savedRecord = {
          ...(existing || { audit_id: auditId, created_at: nowIso }),
          status,
          stage,
          execution_id: existing?.execution_id || executionId,
          callback_id: callbackId || existing?.callback_id || '',
          drive_id: driveId || existing?.drive_id || '',
          drive_url: driveUrl || sanitizeHttpsDriveUrl(existing?.drive_url || ''),
          result: status === 'completed' ? safeResult : existing?.result || null,
          error_message: status === 'failed' ? errorMessage || 'Vision AI processing failed' : '',
          updated_at: nowIso
        };
        jobsMap[auditId] = savedRecord;
        writeLocalVisionJobs(jobsMap);

        return {
          httpStatus: 200,
          body: {
            ok: true,
            deduplicated: false,
            audit_id: auditId,
            status: savedRecord.status,
            stage: savedRecord.stage,
            execution_id: savedRecord.execution_id,
            callback_id: savedRecord.callback_id,
            drive_id: savedRecord.drive_id,
            drive_url: savedRecord.drive_url
          }
        };
      });

      return res.status(outcome.httpStatus).json(outcome.body);
    } catch (error: any) {
      return res.status(500).json({ ok: false, error: error?.message || 'Callback processing failed' });
    }
  });

  // Deprecated n8n proxy route: disabled to guarantee zero duplicate proxy-to-direct or /webhook-test/ executions
  app.post('/api/n8n/proxy', requireAuth, (_req, res) => {
    return res.status(410).json({
      success: false,
      deprecated: true,
      error: 'Single-path direct upload pipeline active; /api/n8n/proxy duplicate fallback has been removed.'
    });
  });

  // Public Pre-Login Executive Selector Directory (strictly zero PINs, hashes, or commercial data)
  app.get('/api/auth/executives', (_req, res) => {
    const pool = mergeExecutivesWithFallback(cachedPjpPayload?.executives);
    return res.json({
      ok: true,
      demoEnabled: isDemoLoginEnabled(),
      executives: stripExecutiveCredentials(pool)
    });
  });

  // Current Verified Session Inspection Route
  app.get('/api/auth/session', (req, res) => {
    const { token } = extractTokenFromRequest(req);
    const session = verifySessionToken(token);
    if (!session) {
      return res.status(401).json({
        ok: false,
        authenticated: false,
        profile: null
      });
    }
    const profile: AuthSessionProfile = {
      name: session.name,
      username: session.username,
      role: session.role,
      territory: session.territory,
      repId: session.repId,
      isDemo: Boolean(session.isDemo)
    };
    return res.json({
      ok: true,
      authenticated: true,
      profile,
      token
    });
  });

  // Explicit Logout & Session Revocation
  app.post('/api/auth/logout', (req, res) => {
    const { token } = extractTokenFromRequest(req);
    if (token) {
      revokeSessionToken(token);
    }
    clearSessionCookie(res, req);
    return res.json({ ok: true, success: true });
  });

  // Server-side Executive PIN Verification + Signed Session Issuance + Rate Limiting
  const handleAuthenticateExecutive = async (req: express.Request, res: express.Response) => {
    const { username, pin, useDemo } = req.body || {};
    const cleanUser = String(username || '').trim().toLowerCase();
    const cleanPin = String(pin || '').trim();
    const clientIp = getClientIp(req);

    const rateCheck = checkLoginRateLimit(clientIp, cleanUser || 'unknown');
    if (!rateCheck.allowed) {
      res.setHeader('Retry-After', String(rateCheck.retryAfterSeconds));
      return res.status(429).json({
        ok: false,
        success: false,
        retryAfterSeconds: rateCheck.retryAfterSeconds,
        error: rateCheck.reason
      });
    }

    // Hydrate sheet executives once on cold start so sheet-defined executive PINs work before /api/pjp/live
    if (!cachedPjpPayload?.executives || cachedPjpPayload.executives.length === 0) {
      try {
        const execUrl = `https://docs.google.com/spreadsheets/d/${PJP_MASTER_SHEET_ID}/export?format=csv&gid=${PJP_TAB_GIDS.executives}`;
        const r = await fetch(execUrl, { redirect: 'follow', signal: AbortSignal.timeout(8000) });
        if (r.ok) {
          const text = await r.text();
          if (text && !text.trim().startsWith('<')) {
            const lines = text.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
            if (lines.length >= 2) {
              const headers = parseCsvLineSafe(lines[0]).map((h) => h.toLowerCase().trim());
              const colIdx = (cands: string[], fb: number) => {
                const exact = headers.findIndex((h) => cands.some((c) => h === c));
                if (exact >= 0) return exact;
                const partial = headers.findIndex((h) => cands.some((c) => h.includes(c)));
                return partial >= 0 ? partial : fb;
              };
              const exRosterIdx = colIdx(['rep_roster', 'roster'], 0);
              const exRepIdIdx = colIdx(['rep_id', 'repid'], 1);
              const exUserIdx = colIdx(['username', 'name', 'executive'], 2);
              const exPinIdx = colIdx(['pin'], 3);
              const exTerrIdx = colIdx(['territory', 'area', 'account'], 4);
              const exRoleIdx = headers.findIndex((h) => ['role', 'designation', 'title'].some((c) => h.includes(c)));
              const hydrated: any[] = [];
              for (let i = 1; i < lines.length; i++) {
                if (!lines[i]?.trim()) continue;
                const cols = parseCsvLineSafe(lines[i]);
                const displayName = sanitizeExternalText(cols[exUserIdx] || '', 120);
                const rawRepId = cleanSapString(cols[exRepIdIdx] || '');
                if (!displayName && !rawRepId) continue;
                const safeName = displayName || `Executive ${rawRepId}`;
                const slug = safeName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || `rep_${rawRepId}`;
                const rawSheetPin = String(cols[exPinIdx] || '').trim();
                const pinHash = rawSheetPin ? normalizeToScryptHash(rawSheetPin, slug) : '';
                const csvRole = exRoleIdx >= 0 ? sanitizeExternalText(cols[exRoleIdx] || '', 80) : '';
                hydrated.push({
                  repRoster: sanitizeExternalText(cols[exRosterIdx] || '', 40),
                  repId: rawRepId ? (rawRepId.startsWith('#') ? rawRepId : `#${rawRepId}`) : '#19',
                  rawRepId: rawRepId.replace(/^#/, ''),
                  name: safeName,
                  username: slug,
                  ...(pinHash ? { pinHash } : {}),
                  territory: sanitizeExternalText(cols[exTerrIdx] || 'Qatar Modern Trade', 120) || 'Qatar Modern Trade',
                  ...(csvRole ? { role: csvRole } : {})
                });
              }
              if (hydrated.length > 0) {
                cachedPjpPayload = {
                  ...(cachedPjpPayload || { visits: [], masterOutlets: [], fetchedAt: 0 }),
                  executives: mergeExecutivesWithFallback(hydrated)
                };
              }
            }
          }
        }
      } catch {
        // Non-fatal fallback to SERVER_FALLBACK_EXECUTIVES
      }
    }

    const pool = mergeExecutivesWithFallback(cachedPjpPayload?.executives);

    const matched =
      pool.find((e: any) => String(e?.username || '').trim().toLowerCase() === cleanUser) ||
      SERVER_FALLBACK_EXECUTIVES.find((e) => e.username.toLowerCase() === cleanUser);

    if (!matched) {
      recordLoginFailure(clientIp, cleanUser || 'unknown');
      return res.status(401).json({ ok: false, success: false, error: 'Executive profile not found' });
    }

    if (useDemo) {
      if (!isDemoLoginEnabled()) {
        return res.status(403).json({
          ok: false,
          success: false,
          error: 'Demo sign-in is disabled in production. Enter your 4-digit PIN.'
        });
      }
      resetLoginFailures(clientIp, cleanUser);
      const profile: AuthSessionProfile = {
        name: matched.name,
        username: matched.username,
        role: matched.role,
        territory: matched.territory,
        repId: matched.repId,
        isDemo: true
      };
      const token = createSignedSessionToken(profile);
      setSessionCookie(res, req, token);
      return res.json({
        ok: true,
        success: true,
        profile,
        token
      });
    }

    if (!/^\d{4}$/.test(cleanPin)) {
      recordLoginFailure(clientIp, cleanUser);
      return res.status(401).json({
        ok: false,
        success: false,
        error: 'PIN must be 4 digits'
      });
    }

    // Resolve salted scrypt credential hash:
    // 1) Explicit EXEC_PIN_HASHES_JSON env override
    // 2) Live Google Sheet executive scrypt hash (or normalized legacy pin)
    // 3) PJP_DEFAULT_SECURITY_PIN env var normalized to scrypt
    const envHash = getEnvConfiguredPinHash(matched.username);
    const sheetHash = matched.pinHash
      ? String(matched.pinHash)
      : (matched as any).pin
      ? normalizeToScryptHash(String((matched as any).pin), matched.username)
      : '';
    const envDefaultPin = (process.env.PJP_DEFAULT_SECURITY_PIN || '').trim();
    const defaultPinHash = envDefaultPin ? normalizeToScryptHash(envDefaultPin, matched.username) : '';

    const resolvedHash = envHash || sheetHash || defaultPinHash;
    if (!resolvedHash) {
      return res.status(401).json({
        ok: false,
        success: false,
        error: 'PIN credential is not configured on the server for this executive.'
      });
    }

    if (!verifyCredentialScrypt(cleanPin, resolvedHash)) {
      recordLoginFailure(clientIp, cleanUser);
      return res.status(401).json({
        ok: false,
        success: false,
        error: `Invalid PIN for ${matched.name || 'Executive'}`
      });
    }

    resetLoginFailures(clientIp, cleanUser);
    const profile: AuthSessionProfile = {
      name: matched.name,
      username: matched.username,
      role: matched.role,
      territory: matched.territory,
      repId: matched.repId
    };
    const token = createSignedSessionToken(profile);
    setSessionCookie(res, req, token);

    return res.json({
      ok: true,
      success: true,
      profile,
      token
    });
  };

  app.post('/api/auth/login', handleAuthenticateExecutive);
  app.post('/api/pjp/verify-pin', handleAuthenticateExecutive);

  // Live Planograms Proxy & Short-TTL Cache (Authenticated + Sanitized)
  app.get('/api/planograms', requireAuth, async (req, res) => {
    const forceRefresh = req.query.force === '1' || req.query.force === 'true';
    const cacheAgeMs = cachedPlanogramsPayload ? Date.now() - cachedPlanogramsPayload.fetchedAt : Infinity;

    const sanitizePlanogramList = (list: any[]) =>
      list.map((p) => {
        if (!p || typeof p !== 'object') return p;
        return {
          ...p,
          cust_name: sanitizeExternalText(p.cust_name ?? p.custName, 200),
          notes: p.notes ? sanitizeExternalText(p.notes, 1000) : undefined,
          created_by: p.created_by || p.createdBy ? sanitizeExternalText(p.created_by || p.createdBy, 120) : undefined,
          updated_by: p.updated_by || p.updatedBy ? sanitizeExternalText(p.updated_by || p.updatedBy, 120) : undefined,
          image_original_url: sanitizeExternalUrl(p.image_original_url || p.imageOriginalUrl, false) || undefined,
          image_annotated_url: sanitizeExternalUrl(p.image_annotated_url || p.imageAnnotatedUrl, false) || undefined
        };
      });

    if (!forceRefresh && cachedPlanogramsPayload && cacheAgeMs < 5 * 60 * 1000) {
      return res.json({
        ok: true,
        source: 'server_cache',
        fetchedAt: cachedPlanogramsPayload.fetchedAt,
        planograms: sanitizePlanogramList(cachedPlanogramsPayload.planograms)
      });
    }

    try {
      const gasRes = await fetch(PLANOGRAMS_WEB_APP_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'planograms' }),
        signal: AbortSignal.timeout(15000)
      });

      if (gasRes.ok) {
        const json = await gasRes.json();
        const rawList = Array.isArray(json?.planograms) ? json.planograms : Array.isArray(json) ? json : [];
        const sanitizedList = sanitizePlanogramList(rawList);
        cachedPlanogramsPayload = {
          planograms: sanitizedList,
          fetchedAt: Date.now()
        };
        try {
          fs.writeFileSync(PLANOGRAMS_CACHE_FILE, JSON.stringify(cachedPlanogramsPayload));
        } catch {
          // Non-fatal disk cache write failure
        }
        return res.json({
          ok: true,
          source: 'live_gas',
          fetchedAt: cachedPlanogramsPayload.fetchedAt,
          planograms: sanitizedList
        });
      }
    } catch (err: any) {
      console.warn('[Planograms Proxy] Live fetch warning:', err?.message);
    }

    return res.json({
      ok: Boolean(cachedPlanogramsPayload),
      source: cachedPlanogramsPayload ? 'stale_cache' : 'empty_fallback',
      fetchedAt: cachedPlanogramsPayload?.fetchedAt || Date.now(),
      planograms: sanitizePlanogramList(cachedPlanogramsPayload?.planograms || [])
    });
  });

  // Live 4-Tab MT PJP & GeoIntel Google Sheet Proxy + Optional Sheet 2 Sync
  // Protected by requireAuth + role-based executive/supervisor scoping (never returns PINs or hashes)
  app.get('/api/pjp/live', requireAuth, async (req, res) => {
    const session = req.authSession!;
    const canViewAllTeamData = isServerSupervisorRole(session.role);
    const forceRefresh = req.query.force === '1' || req.query.force === 'true';
    const cacheAgeMs = cachedPjpPayload ? Date.now() - cachedPjpPayload.fetchedAt : Infinity;

    const buildScopedPjpPayload = (payload: {
      customerMaster?: any[];
      assignments?: any[];
      scheduleRows?: any[];
      executives?: any[];
      visits?: any[];
      masterOutlets?: any[];
      sheet2Visits?: any[];
      sheet2Audits?: any[];
    }) => {
      const sanitizedExecs = stripExecutiveCredentials(payload.executives);
      if (canViewAllTeamData) {
        return {
          customerMaster: payload.customerMaster || [],
          assignments: payload.assignments || [],
          scheduleRows: payload.scheduleRows || [],
          executives: sanitizedExecs,
          visits: payload.visits || [],
          masterOutlets: payload.masterOutlets || [],
          sheet2Visits: payload.sheet2Visits || [],
          sheet2Audits: payload.sheet2Audits || []
        };
      }

      const ownAssignments = (payload.assignments || []).filter((a) =>
        matchesSessionIdentity(session, a?.executive, a?.repId)
      );
      const ownScheduleRows = (payload.scheduleRows || []).filter((s) =>
        matchesSessionIdentity(session, s?.executive, s?.repId)
      );
      const ownVisits = (payload.visits || []).filter((v) =>
        matchesSessionIdentity(session, v?.executive, v?.repId)
      );

      const allowedSapCodes = new Set<string>();
      for (const row of ownAssignments) {
        if (row?.sapCode) allowedSapCodes.add(String(row.sapCode).trim());
      }
      for (const row of ownVisits) {
        if (row?.sapCode) allowedSapCodes.add(String(row.sapCode).trim());
      }

      const ownSheet2Visits = (payload.sheet2Visits || []).filter(
        (sv) =>
          matchesSessionIdentity(session, undefined, sv?.repId) ||
          (sv?.sapCode && allowedSapCodes.has(String(sv.sapCode).trim()))
      );
      const ownSheet2Audits = (payload.sheet2Audits || []).filter(
        (sa) => sa?.sapCode && allowedSapCodes.has(String(sa.sapCode).trim())
      );

      return {
        customerMaster: payload.customerMaster || [],
        assignments: ownAssignments,
        scheduleRows: ownScheduleRows,
        executives: sanitizedExecs,
        visits: ownVisits,
        masterOutlets: payload.masterOutlets || [],
        sheet2Visits: ownSheet2Visits,
        sheet2Audits: ownSheet2Audits
      };
    };

    if (
      !forceRefresh &&
      cachedPjpPayload &&
      Array.isArray(cachedPjpPayload.customerMaster) &&
      cachedPjpPayload.customerMaster.length > 0 &&
      cacheAgeMs < 5 * 60 * 1000
    ) {
      return res.json({
        ok: true,
        source: 'server_cache',
        fetchedAt: cachedPjpPayload.fetchedAt,
        ...buildScopedPjpPayload(cachedPjpPayload)
      });
    }

    const fetchSheetCsv = async (url: string): Promise<string | null> => {
      try {
        const r = await fetch(url, {
          redirect: 'follow',
          signal: AbortSignal.timeout(12000)
        });
        if (!r.ok) return null;
        const text = await r.text();
        if (!text || text.trim().startsWith('<')) return null;
        return text;
      } catch {
        return null;
      }
    };

    const parseCsvTable = (csvText: string | null): { headers: string[]; rows: string[][] } => {
      if (!csvText) return { headers: [], rows: [] };
      const lines = csvText.trim().split(/\r?\n/);
      if (lines.length < 2) return { headers: [], rows: [] };
      const headers = parseCsvLineSafe(lines[0]).map((h) => h.toLowerCase().trim());
      const rows: string[][] = [];
      for (let i = 1; i < lines.length; i++) {
        if (!lines[i] || !lines[i].trim()) continue;
        rows.push(parseCsvLineSafe(lines[i]));
      }
      return { headers, rows };
    };

    const colFinder = (headers: string[]) => (candidates: string[], fallbackIdx: number) => {
      const exactIdx = headers.findIndex((h) => candidates.some((c) => h === c));
      if (exactIdx >= 0) return exactIdx;
      const idx = headers.findIndex((h) => candidates.some((c) => h.includes(c)));
      return idx >= 0 ? idx : fallbackIdx;
    };

    const normalizeChannel = (raw: string): 'Hypermarket' | 'Supermarket' | 'Express' => {
      const clean = raw.trim().toLowerCase();
      if (clean.includes('express') || clean.includes('mini') || clean.includes('conv')) return 'Express';
      if (clean.includes('super')) return 'Supermarket';
      return 'Hypermarket';
    };

    const normalizeRepDisplay = (raw: string): string => {
      const cleaned = String(raw || '').trim();
      if (!cleaned) return '';
      return cleaned.startsWith('#') ? cleaned : `#${cleaned}`;
    };

    try {
      const s1Base = `https://docs.google.com/spreadsheets/d/${PJP_MASTER_SHEET_ID}/export?format=csv&gid=`;
      const s2Base = `https://docs.google.com/spreadsheets/d/${AUDIT_RESULTS_SHEET_ID}/gviz/tq?tqx=out:csv&sheet=`;

      const [cmCsv, assignCsv, schedCsv, execCsv, s2VisitsCsv, s2AuditsCsv] = await Promise.all([
        fetchSheetCsv(`${s1Base}${PJP_TAB_GIDS.customerMaster}`),
        fetchSheetCsv(`${s1Base}${PJP_TAB_GIDS.executiveAssignments}`),
        fetchSheetCsv(`${s1Base}${PJP_TAB_GIDS.pjpSchedule}`),
        fetchSheetCsv(`${s1Base}${PJP_TAB_GIDS.executives}`),
        fetchSheetCsv(`${s2Base}visits`),
        fetchSheetCsv(`${s2Base}category_audits`)
      ]);

      // 1. Parse Customer_Master
      const cmTable = parseCsvTable(cmCsv);
      const findCmCol = colFinder(cmTable.headers);
      const cmSapIdx = findCmCol(['sap_code', 'sap code', 'sap'], 0);
      const cmNameIdx = findCmCol(['cust_name', 'customer name', 'outlet name', 'name'], 1);
      const cmAcctIdx = findCmCol(['account'], 2);
      const cmBranchIdx = findCmCol(['branch'], 3);
      const cmAreaIdx = findCmCol(['area', 'zone'], 4);
      const cmChanIdx = findCmCol(['channel'], 5);
      const cmLatIdx = findCmCol(['latitude', 'lat'], 6);
      const cmLngIdx = findCmCol(['longitude', 'lng', 'lon'], 7);
      const cmStatusIdx = findCmCol(['status'], 8);

      const customerMaster: any[] = [];
      const masterBySap = new Map<string, any>();

      for (const cols of cmTable.rows) {
        const sapCode = cleanSapString(cols[cmSapIdx] || '');
        const custName = (cols[cmNameIdx] || '').trim();
        if (!sapCode && !custName) continue;
        const status = (cols[cmStatusIdx] || 'Active').trim() || 'Active';
        if (status.toLowerCase() === 'inactive') continue;

        const lat = Number(cols[cmLatIdx]);
        const lng = Number(cols[cmLngIdx]);
        const record = {
          sapCode,
          custName: custName || `Outlet ${sapCode}`,
          account: (cols[cmAcctIdx] || '').trim() || 'QFI MT',
          branch: (cols[cmBranchIdx] || '').trim() || (cols[cmAreaIdx] || '').trim() || 'Doha',
          area: (cols[cmAreaIdx] || '').trim() || (cols[cmBranchIdx] || '').trim() || 'Doha',
          channel: normalizeChannel(cols[cmChanIdx] || 'Hypermarket'),
          latitude: Number.isFinite(lat) ? lat : null,
          longitude: Number.isFinite(lng) ? lng : null,
          status
        };
        customerMaster.push(record);
        if (sapCode) {
          masterBySap.set(sapCode, record);
        }
      }

      // 2. Parse Executives
      const execTable = parseCsvTable(execCsv);
      const findExCol = colFinder(execTable.headers);
      const exRosterIdx = findExCol(['rep_roster', 'roster'], 0);
      const exRepIdIdx = findExCol(['rep_id', 'repid'], 1);
      const exUserIdx = findExCol(['username', 'name', 'executive'], 2);
      const exPinIdx = findExCol(['pin'], 3);
      const exTerrIdx = findExCol(['territory', 'area', 'account'], 4);
      const exRoleIdx = execTable.headers.findIndex((h) =>
        ['role', 'designation', 'title'].some((c) => h.includes(c))
      );

      const rawSheetExecs: any[] = [];
      for (const cols of execTable.rows) {
        const displayName = sanitizeExternalText(cols[exUserIdx] || '', 120);
        const rawRepId = cleanSapString(cols[exRepIdIdx] || '');
        if (!displayName && !rawRepId) continue;
        const safeName = displayName || `Executive ${rawRepId}`;
        const slug = safeName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_')
          .replace(/^_+|_+$/g, '');
        const finalSlug = slug || `rep_${rawRepId}`;
        const rawSheetPin = String(cols[exPinIdx] || '').trim();
        const pinHash = rawSheetPin ? normalizeToScryptHash(rawSheetPin, finalSlug) : '';
        const csvRole = exRoleIdx >= 0 ? sanitizeExternalText(cols[exRoleIdx] || '', 80) : '';
        rawSheetExecs.push({
          repRoster: sanitizeExternalText(cols[exRosterIdx] || '', 40),
          repId: normalizeRepDisplay(rawRepId) || '#19',
          rawRepId: rawRepId.replace(/^#/, ''),
          name: safeName,
          username: finalSlug,
          ...(pinHash ? { pinHash } : {}),
          territory: sanitizeExternalText(cols[exTerrIdx] || 'Qatar Modern Trade', 120) || 'Qatar Modern Trade',
          ...(csvRole ? { role: csvRole } : {})
        });
      }
      const executives = mergeExecutivesWithFallback(rawSheetExecs);

      // 3. Parse Executive_Assignments
      const assignTable = parseCsvTable(assignCsv);
      const findAsCol = colFinder(assignTable.headers);
      const asMonthIdx = findAsCol(['month'], 0);
      const asRepIdIdx = findAsCol(['rep_id', 'repid'], 1);
      const asExecIdx = findAsCol(['executive', 'username'], 2);
      const asSapIdx = findAsCol(['sap_code', 'sap'], 3);
      const asActiveIdx = findAsCol(['is_active', 'active'], 4);

      const assignments: any[] = [];
      for (const cols of assignTable.rows) {
        const activeStr = String(cols[asActiveIdx] ?? 'TRUE').trim().toLowerCase();
        if (activeStr === 'false' || activeStr === '0' || activeStr === 'no') continue;
        const sapCode = cleanSapString(cols[asSapIdx] || '');
        const executive = (cols[asExecIdx] || '').trim();
        const rawRepId = cleanSapString(cols[asRepIdIdx] || '').replace(/^#/, '');
        if (!sapCode) continue;
        assignments.push({
          month: (cols[asMonthIdx] || '').trim(),
          repId: rawRepId,
          executive,
          sapCode,
          isActive: true
        });
      }

      // 4. Parse PJP_Schedule
      const schedTable = parseCsvTable(schedCsv);
      const findScCol = colFinder(schedTable.headers);
      const scDateIdx = findScCol(['date'], 0);
      const scDayIdx = findScCol(['day'], 1);
      const scRepIdIdx = findScCol(['rep_id', 'repid'], 2);
      const scExecIdx = findScCol(['executive'], 3);
      const scSapIdx = findScCol(['sap_code', 'sap'], 4);
      const scOrderIdx = findScCol(['visit_order', 'order'], 5);
      const scCatsIdx = findScCol(['planned_categories', 'categories'], 6);

      const scheduleRows: any[] = [];
      const visits: any[] = [];
      for (const cols of schedTable.rows) {
        const date = (cols[scDateIdx] || '').trim();
        const day = (cols[scDayIdx] || '').trim();
        const rawRepId = cleanSapString(cols[scRepIdIdx] || '').replace(/^#/, '');
        const executive = (cols[scExecIdx] || '').trim();
        const sapCode = cleanSapString(cols[scSapIdx] || '');
        const visitOrder = Number(cols[scOrderIdx]) || scheduleRows.length + 1;
        const rawCats = (cols[scCatsIdx] || '').trim();
        const plannedCategories = rawCats
          ? rawCats.split(',').map((c) => c.trim()).filter(Boolean)
          : ['Flour', 'Edible Oil', 'Pasta'];

        if (!sapCode && !executive) continue;

        const cm = masterBySap.get(sapCode);
        const outletLabel = cm?.custName || `Outlet ${sapCode}`;
        const accountLabel = cm?.account || '';
        const areaLabel = cm?.area || cm?.branch || 'Doha';

        scheduleRows.push({
          date,
          day,
          repId: rawRepId,
          executive,
          sapCode,
          visitOrder,
          plannedCategories
        });

        visits.push({
          date,
          day,
          repId: rawRepId,
          executive,
          account: accountLabel,
          outlet: outletLabel,
          code: sapCode,
          sapCode,
          area: areaLabel,
          visitOrder,
          plannedCategories,
          latitude: cm?.latitude ?? undefined,
          longitude: cm?.longitude ?? undefined
        });
      }

      // 5. Build masterOutlets (assigned tagged + full Customer_Master for AddOutletModal)
      const masterOutlets: any[] = [];
      const seenAssignKeys = new Set<string>();
      for (const a of assignments) {
        const cm = masterBySap.get(a.sapCode);
        if (!cm) continue;
        const key = `${a.executive.toLowerCase()}|${a.sapCode}`;
        if (seenAssignKeys.has(key)) continue;
        seenAssignKeys.add(key);
        masterOutlets.push({
          id: `sap-${a.sapCode}`,
          name: cm.custName,
          rawName: cm.custName,
          branch: cm.branch || cm.area,
          address: `${cm.area}, ${cm.account}, Qatar`,
          executive: a.executive,
          repId: a.repId,
          code: a.sapCode,
          account: cm.account,
          channel: cm.channel,
          latitude: cm.latitude ?? undefined,
          longitude: cm.longitude ?? undefined
        });
      }

      const assignedSaps = new Set(assignments.map((a) => a.sapCode));
      for (const cm of customerMaster) {
        if (!cm.sapCode || assignedSaps.has(cm.sapCode)) continue;
        masterOutlets.push({
          id: `sap-${cm.sapCode}`,
          name: cm.custName,
          rawName: cm.custName,
          branch: cm.branch || cm.area,
          address: `${cm.area}, ${cm.account}, Qatar`,
          executive: '',
          code: cm.sapCode,
          account: cm.account,
          channel: cm.channel,
          latitude: cm.latitude ?? undefined,
          longitude: cm.longitude ?? undefined
        });
      }

      // 6. Optional non-blocking parse of Sheet 2 if readable (CSV public or future V2 GET)
      const sheet2Visits: any[] = [];
      const s2vTable = parseCsvTable(s2VisitsCsv);
      if (s2vTable.rows.length > 0) {
        const f = colFinder(s2vTable.headers);
        const dIdx = f(['date'], 1);
        const sIdx = f(['sap_code', 'sap'], 6);
        const stIdx = f(['visit_status', 'status'], 8);
        const repIdx = f(['rep_id', 'rep'], 4);
        for (const cols of s2vTable.rows) {
          const sapCode = cleanSapString(cols[sIdx] || '');
          if (!sapCode) continue;
          sheet2Visits.push({
            date: (cols[dIdx] || '').trim(),
            sapCode,
            repId: cleanSapString(cols[repIdx] || '').replace(/^#/, ''),
            visitStatus: (cols[stIdx] || 'completed').trim().toLowerCase()
          });
        }
      }

      const sheet2Audits: any[] = [];
      const s2aTable = parseCsvTable(s2AuditsCsv);
      if (s2aTable.rows.length > 0) {
        const f = colFinder(s2aTable.headers);
        const dIdx = f(['date'], 2);
        const sIdx = f(['sap_code', 'sap'], 4);
        const catIdx = f(['category'], 5);
        const sosIdx = f(['share_of_shelf_pct', 'sos'], 8);
        const pgIdx = f(['planogram_compliance_pct', 'planogram'], 9);
        const oosIdx = f(['oos_sku_count', 'oos'], 10);
        const revIdx = f(['needs_review'], 14);
        const issIdx = f(['issues_summary', 'issues'], 15);
        for (const cols of s2aTable.rows) {
          const sapCode = cleanSapString(cols[sIdx] || '');
          if (!sapCode) continue;
          sheet2Audits.push({
            date: (cols[dIdx] || '').trim(),
            sapCode,
            category: (cols[catIdx] || '').trim(),
            shareOfShelfPct: Number(cols[sosIdx]) || 0,
            planogramCompliancePct: Number(cols[pgIdx]),
            oosSkuCount: Number(cols[oosIdx]) || 0,
            needsReview: String(cols[revIdx] || '').toLowerCase() === 'true',
            issuesSummary: (cols[issIdx] || '').trim()
          });
        }
      }

      if (customerMaster.length > 0 || scheduleRows.length > 0 || executives.length > 0) {
        cachedPjpPayload = {
          customerMaster,
          assignments,
          scheduleRows,
          executives,
          visits,
          masterOutlets,
          sheet2Visits,
          sheet2Audits,
          fetchedAt: Date.now()
        };
        try {
          fs.writeFileSync(PJP_CACHE_FILE, JSON.stringify(cachedPjpPayload));
        } catch {
          // Non-fatal disk cache write failure
        }

        return res.json({
          ok: true,
          source: 'live_sheet',
          fetchedAt: cachedPjpPayload.fetchedAt,
          ...buildScopedPjpPayload(cachedPjpPayload)
        });
      }
    } catch (err: any) {
      console.warn('[PJP Live Proxy] Live 4-tab CSV fetch warning:', err?.message);
    }

    return res.json({
      ok: Boolean(cachedPjpPayload),
      source: cachedPjpPayload ? 'stale_cache' : 'empty_fallback',
      fetchedAt: cachedPjpPayload?.fetchedAt || Date.now(),
      ...buildScopedPjpPayload(cachedPjpPayload || {})
    });
  });

  // Master PJP Info Schema Route (Authenticated)
  app.get('/api/pjp/info', requireAuth, (_req, res) => {
    return res.json({
      success: true,
      pjpSpreadsheetId: '19kxrCdBsXZ07-66o971p1dC5hAbXnucpHr-jQZZYC94',
      pjpSpreadsheetUrl:
        'https://docs.google.com/spreadsheets/d/19kxrCdBsXZ07-66o971p1dC5hAbXnucpHr-jQZZYC94/edit?usp=sharing',
      columns: [
        'Date',
        'Day',
        'Executive Name',
        'Account Name',
        'Outlet Name',
        'Outlet Code (Optional)',
        'Visit Order (Optional)',
        'Area / Zone (Optional)'
      ],
      executivesCount: 10
    });
  });

  // Cached Road Routing Proxy for Doha Field Sales Map (Authenticated)
  app.post('/api/map/route', requireAuth, async (req, res) => {
    try {
      const rawWaypoints = req.body?.waypoints;
      if (!Array.isArray(rawWaypoints) || rawWaypoints.length < 2 || rawWaypoints.length > 25) {
        return res.status(400).json({ ok: false, error: 'Invalid waypoints array' });
      }

      const waypoints: [number, number][] = [];
      for (const pt of rawWaypoints) {
        if (!Array.isArray(pt) || pt.length < 2) {
          return res.status(400).json({ ok: false, error: 'Invalid waypoint coordinate' });
        }
        const lat = Number(pt[0]);
        const lng = Number(pt[1]);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
          return res.status(400).json({ ok: false, error: 'Non-numeric waypoint coordinate' });
        }
        waypoints.push([lat, lng]);
      }

      const googleMapsKey = (
        process.env.GOOGLE_MAPS_SERVER_API_KEY ||
        process.env.GOOGLE_MAPS_API_KEY ||
        process.env.VITE_GOOGLE_MAPS_API_KEY ||
        process.env.MAPS_API_KEY ||
        ''
      ).trim();

      const coordStr = waypoints.map(([lat, lng]) => `${lng.toFixed(5)},${lat.toFixed(5)}`).join(';');
      const cacheKey = `${googleMapsKey ? 'gmap_hq' : 'osrm'}|${coordStr}`;
      const cached = osrmRouteCache.get(cacheKey);
      if (cached && Date.now() - cached.fetchedAt < OSRM_CACHE_TTL_MS) {
        return res.json({
          ok: true,
          source: cached.source,
          cached: true,
          coordinates: cached.coordinates,
          distanceMeters: cached.distanceMeters,
          durationSeconds: cached.durationSeconds
        });
      }

      let googleQuotaExceeded = false;
      if (googleMapsKey) {
        try {
          const originPt = waypoints[0];
          const destPt = waypoints[waypoints.length - 1];
          const intermediates = waypoints.slice(1, -1).map(([lat, lng]) => ({
            location: { latLng: { latitude: lat, longitude: lng } }
          }));

          const routesBody: Record<string, any> = {
            origin: { location: { latLng: { latitude: originPt[0], longitude: originPt[1] } } },
            destination: { location: { latLng: { latitude: destPt[0], longitude: destPt[1] } } },
            travelMode: 'DRIVE',
            routingPreference: 'TRAFFIC_AWARE',
            polylineQuality: 'HIGH_QUALITY'
          };
          if (intermediates.length > 0) {
            routesBody.intermediates = intermediates;
          }

          const gRes = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Goog-Api-Key': googleMapsKey,
              'X-Goog-Maps-Solution-ID': 'gmp_mcp_codeassist_v1_aistudio',
              'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline'
            },
            body: JSON.stringify(routesBody),
            signal: AbortSignal.timeout(9000)
          });

          const gJson: any = await gRes.json().catch(() => ({}));
          if (
            gRes.status === 429 ||
            gJson?.error?.status === 'RESOURCE_EXHAUSTED' ||
            gJson?.error?.status === 'OVER_QUERY_LIMIT'
          ) {
            googleQuotaExceeded = true;
          } else if (gRes.ok && Array.isArray(gJson?.routes) && gJson.routes.length > 0) {
            const primary = gJson.routes[0];
            const encoded = String(primary?.polyline?.encodedPolyline || '');
            const coordinates = decodeGooglePolylinePairs(encoded);
            if (coordinates.length >= 2) {
              const distanceMeters = Math.round(Number(primary.distanceMeters || 0));
              const durationSeconds = parseGoogleDurationSeconds(primary.duration);
              osrmRouteCache.set(cacheKey, {
                coordinates,
                distanceMeters,
                durationSeconds,
                source: 'google_routes',
                fetchedAt: Date.now()
              });
              return res.json({
                ok: true,
                source: 'google_routes',
                cached: false,
                coordinates,
                distanceMeters,
                durationSeconds
              });
            }
          }
        } catch {
          // Fall through to OSRM if Google Routes request fails
        }
      }

      const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=full&geometries=geojson`;
      const upstream = await fetch(osrmUrl, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(5500)
      });

      if (!upstream.ok) {
        return res.json({
          ok: false,
          source: 'fallback',
          quotaExceeded: googleQuotaExceeded || undefined,
          reason: `OSRM HTTP ${upstream.status}`
        });
      }

      const data: any = await upstream.json();
      const primaryRoute = data?.routes?.[0];
      const geoCoords: any[] = primaryRoute?.geometry?.coordinates || [];

      if (data?.code !== 'Ok' || geoCoords.length < 2) {
        return res.json({
          ok: false,
          source: 'fallback',
          quotaExceeded: googleQuotaExceeded || undefined,
          reason: 'No OSRM geometry returned'
        });
      }

      const coordinates: [number, number][] = geoCoords.map((pair) => [
        Number(pair[1]),
        Number(pair[0])
      ]);
      const distanceMeters = Math.round(Number(primaryRoute.distance || 0));
      const durationSeconds = Math.round(Number(primaryRoute.duration || 0));

      osrmRouteCache.set(cacheKey, {
        coordinates,
        distanceMeters,
        durationSeconds,
        source: 'osrm',
        fetchedAt: Date.now()
      });

      return res.json({
        ok: true,
        source: 'osrm',
        cached: false,
        coordinates,
        distanceMeters,
        durationSeconds
      });
    } catch (err: any) {
      return res.json({
        ok: false,
        source: 'fallback',
        reason: err?.message || 'Route request failed'
      });
    }
  });

  // Google Maps Platform Client Key & Map Style ID Config (Authenticated)
  app.get('/api/maps/config', requireAuth, (_req, res) => {
    const apiKey = (
      process.env.VITE_GOOGLE_MAPS_API_KEY ||
      process.env.GOOGLE_MAPS_API_KEY ||
      process.env.MAPS_API_KEY ||
      ''
    ).trim();
    const mapId = (
      process.env.VITE_GOOGLE_MAPS_MAP_ID ||
      process.env.GOOGLE_MAPS_MAP_ID ||
      'DEMO_MAP_ID'
    ).trim();
    return res.json({
      ok: Boolean(apiKey),
      apiKey,
      mapId
    });
  });

  // Google Maps Platform Routes API v2 Optimization Proxy (Authenticated)
  app.post('/api/pjp/optimize-route', requireAuth, async (req, res) => {
    try {
      const apiKey = (
        process.env.GOOGLE_MAPS_SERVER_API_KEY ||
        process.env.GOOGLE_MAPS_API_KEY ||
        process.env.VITE_GOOGLE_MAPS_API_KEY ||
        process.env.MAPS_API_KEY ||
        ''
      ).trim();

      if (!apiKey) {
        return res.status(503).json({
          ok: false,
          missingApiKey: true,
          error: 'Google Maps API key is not configured on the server'
        });
      }

      const origin = req.body?.origin;
      const rawStops: PjpRouteStopInput[] = req.body?.stops;
      const optimizeOrder = req.body?.optimizeOrder !== false;
      const originLat = Number(origin?.lat);
      const originLng = Number(origin?.lng);

      if (!Number.isFinite(originLat) || !Number.isFinite(originLng)) {
        return res.status(400).json({ ok: false, error: 'Invalid origin coordinates' });
      }

      if (!Array.isArray(rawStops) || rawStops.length === 0) {
        return res.json({
          ok: true,
          orderedIds: [],
          legs: [],
          totalDistanceMeters: 0,
          totalDurationSeconds: 0,
          encodedPolyline: ''
        });
      }

      const validStops = rawStops
        .slice(0, 25)
        .map((s) => ({
          id: String(s?.id || ''),
          lat: Number(s?.lat),
          lng: Number(s?.lng)
        }))
        .filter((s) => s.id && Number.isFinite(s.lat) && Number.isFinite(s.lng));

      if (validStops.length === 0) {
        return res.status(400).json({ ok: false, error: 'No valid stop coordinates provided' });
      }

      const stopSignatureParts = validStops.map(
        (s) => `${s.id}:${s.lat.toFixed(4)},${s.lng.toFixed(4)}`
      );
      const cacheKey = `${optimizeOrder ? 'opt2' : 'seq1'}|${originLat.toFixed(3)},${originLng.toFixed(3)}|${
        optimizeOrder ? [...stopSignatureParts].sort().join(';') : stopSignatureParts.join(';')
      }`;

      const cached = pjpRoutesCache.get(cacheKey);
      if (cached && Date.now() - cached.fetchedAt < PJP_ROUTES_CACHE_TTL_MS) {
        return res.json({
          ok: true,
          cached: true,
          orderedIds: cached.orderedIds,
          legs: cached.legs,
          totalDistanceMeters: cached.totalDistanceMeters,
          totalDurationSeconds: cached.totalDurationSeconds,
          encodedPolyline: cached.encodedPolyline
        });
      }

      const computeForDestination = async (
        destinationStop: PjpRouteStopInput,
        intermediateStops: PjpRouteStopInput[],
        enableWaypointOptimization: boolean
      ) => {
        const useOpt = enableWaypointOptimization && intermediateStops.length >= 1;
        const requestBody: Record<string, any> = {
          origin: {
            location: {
              latLng: { latitude: originLat, longitude: originLng }
            }
          },
          destination: {
            location: {
              latLng: { latitude: destinationStop.lat, longitude: destinationStop.lng }
            }
          },
          travelMode: 'DRIVE',
          routingPreference: 'TRAFFIC_AWARE',
          polylineQuality: 'HIGH_QUALITY'
        };

        if (intermediateStops.length >= 1) {
          requestBody.intermediates = intermediateStops.map((stop) => ({
            location: {
              latLng: { latitude: stop.lat, longitude: stop.lng }
            }
          }));
        }

        if (useOpt) {
          requestBody.optimizeWaypointOrder = true;
        }

        const fieldMask = useOpt
          ? 'routes.duration,routes.distanceMeters,routes.optimizedIntermediateWaypointIndex,routes.polyline.encodedPolyline,routes.legs.distanceMeters,routes.legs.duration'
          : 'routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline,routes.legs.distanceMeters,routes.legs.duration';

        const routesRes = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': apiKey,
            'X-Goog-Maps-Solution-ID': 'gmp_mcp_codeassist_v1_aistudio',
            'X-Goog-FieldMask': fieldMask
          },
          body: JSON.stringify(requestBody),
          signal: AbortSignal.timeout(12000)
        });

        const routesJson: any = await routesRes.json().catch(() => ({}));
        const isQuotaError =
          routesRes.status === 429 ||
          routesJson?.error?.status === 'RESOURCE_EXHAUSTED' ||
          routesJson?.error?.status === 'OVER_QUERY_LIMIT';

        if (isQuotaError) {
          return {
            ok: false as const,
            quotaExceeded: true as const,
            status: 429,
            error: String(routesJson?.error?.message || 'Google Maps Platform quota reached')
          };
        }

        if (!routesRes.ok || !Array.isArray(routesJson?.routes) || routesJson.routes.length === 0) {
          return {
            ok: false as const,
            quotaExceeded: false as const,
            status: routesRes.status >= 400 ? routesRes.status : 502,
            error: String(routesJson?.error?.message || `Routes API error (HTTP ${routesRes.status})`)
          };
        }

        const route = routesJson.routes[0];
        let orderedStops: PjpRouteStopInput[];

        if (useOpt && Array.isArray(route.optimizedIntermediateWaypointIndex)) {
          orderedStops = [
            ...route.optimizedIntermediateWaypointIndex
              .map((idx: number) => intermediateStops[idx])
              .filter(Boolean),
            destinationStop
          ];
        } else if (intermediateStops.length >= 1) {
          orderedStops = [...intermediateStops, destinationStop];
        } else {
          orderedStops = [destinationStop];
        }

        const orderedIds = orderedStops.map((s) => s.id);
        const rawLegs = Array.isArray(route.legs) ? route.legs : [];
        const legs: PjpOptimizedLegResponse[] = orderedIds.map((stopId, idx) => ({
          fromId: idx === 0 ? 'origin' : orderedIds[idx - 1],
          toId: stopId,
          distanceMeters: Number(rawLegs[idx]?.distanceMeters || 0),
          durationSeconds: parseGoogleDurationSeconds(rawLegs[idx]?.duration)
        }));

        return {
          ok: true as const,
          orderedIds,
          legs,
          totalDistanceMeters: Number(route.distanceMeters || 0),
          totalDurationSeconds: parseGoogleDurationSeconds(route.duration),
          encodedPolyline: String(route.polyline?.encodedPolyline || '')
        };
      };

      type SuccessRouteCandidate = {
        ok: true;
        orderedIds: string[];
        legs: PjpOptimizedLegResponse[];
        totalDistanceMeters: number;
        totalDurationSeconds: number;
        encodedPolyline: string;
      };

      let bestResult: SuccessRouteCandidate | undefined;

      if (!optimizeOrder || validStops.length <= 1) {
        const destinationStop = validStops[validStops.length - 1];
        const intermediateStops = validStops.slice(0, -1);
        const resCandidate = await computeForDestination(destinationStop, intermediateStops, false);
        if (!resCandidate.ok) {
          return res.status(resCandidate.status).json({
            ok: false,
            quotaExceeded: resCandidate.quotaExceeded || undefined,
            error: resCandidate.error
          });
        }
        bestResult = resCandidate;
      } else {
        // End-to-end optimization: evaluate candidate terminal stops instead of locking farthest only
        const candidateDestIndices = new Set<number>();

        // 1) Nearest-neighbor tour terminal stop (natural open-ended route end)
        const remaining = validStops.map((stop, idx) => ({ stop, idx }));
        let curLat = originLat;
        let curLng = originLng;
        let nnLastIdx = 0;
        while (remaining.length > 0) {
          let bestPick = 0;
          let minD = Infinity;
          for (let i = 0; i < remaining.length; i++) {
            const d = haversineMeters(curLat, curLng, remaining[i].stop.lat, remaining[i].stop.lng);
            if (d < minD) {
              minD = d;
              bestPick = i;
            }
          }
          const [picked] = remaining.splice(bestPick, 1);
          curLat = picked.stop.lat;
          curLng = picked.stop.lng;
          nnLastIdx = picked.idx;
        }
        candidateDestIndices.add(nnLastIdx);

        // 2) Farthest stop from origin (good when stops radiate outward along one corridor)
        let farthestIdx = 0;
        let maxOriginDist = -1;
        validStops.forEach((stop, idx) => {
          const d = haversineMeters(originLat, originLng, stop.lat, stop.lng);
          if (d > maxOriginDist) {
            maxOriginDist = d;
            farthestIdx = idx;
          }
        });
        candidateDestIndices.add(farthestIdx);

        // 3) Current schedule last stop (respects planned closing area if competitive)
        if (validStops.length === 2) {
          candidateDestIndices.add(0);
          candidateDestIndices.add(1);
        } else if (candidateDestIndices.size < 3) {
          candidateDestIndices.add(validStops.length - 1);
        }

        const candidateResults = await Promise.all(
          Array.from(candidateDestIndices)
            .slice(0, 3)
            .map((destIdx) =>
              computeForDestination(
                validStops[destIdx],
                validStops.filter((_, idx) => idx !== destIdx),
                true
              )
            )
        );

        const quotaErr = candidateResults.find(
          (r): r is Extract<typeof r, { ok: false }> => !r.ok && r.quotaExceeded
        );
        if (quotaErr) {
          return res.status(429).json({
            ok: false,
            quotaExceeded: true,
            error: quotaErr.error
          });
        }

        const validResults = candidateResults.filter(
          (r): r is SuccessRouteCandidate => r.ok
        );

        if (validResults.length === 0) {
          const firstErr = candidateResults.find(
            (r): r is Extract<typeof r, { ok: false }> => !r.ok
          );
          return res.status(firstErr ? firstErr.status : 502).json({
            ok: false,
            error: firstErr ? firstErr.error : 'Unable to optimize PJP driving route'
          });
        }

        bestResult = validResults.sort((a, b) => {
          if (a.totalDurationSeconds !== b.totalDurationSeconds) {
            return a.totalDurationSeconds - b.totalDurationSeconds;
          }
          return a.totalDistanceMeters - b.totalDistanceMeters;
        })[0];
      }

      if (!bestResult) {
        return res.status(502).json({
          ok: false,
          error: 'Unable to compute PJP driving route'
        });
      }

      const resultPayload = {
        orderedIds: bestResult.orderedIds,
        legs: bestResult.legs,
        totalDistanceMeters: bestResult.totalDistanceMeters,
        totalDurationSeconds: bestResult.totalDurationSeconds,
        encodedPolyline: bestResult.encodedPolyline
      };

      pjpRoutesCache.set(cacheKey, {
        ...resultPayload,
        fetchedAt: Date.now()
      });

      return res.json({
        ok: true,
        cached: false,
        ...resultPayload
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Failed to optimize PJP driving route'
      });
    }
  });

  // =========================================================================
  // FIELD REQUESTS API (Authenticated + Server-Derived Roles & Scoping)
  // =========================================================================

  const readPersistedRequests = (): any[] => {
    try {
      if (fs.existsSync(FIELD_REQUESTS_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(FIELD_REQUESTS_FILE, 'utf-8'));
        return Array.isArray(parsed) ? parsed : [];
      }
    } catch {
      // Ignore corrupt cache
    }
    return [];
  };

  const writePersistedRequests = (list: any[]): void => {
    try {
      fs.writeFileSync(FIELD_REQUESTS_FILE, JSON.stringify(list.slice(0, 500), null, 2));
    } catch {
      // Non-fatal on ephemeral serverless runtime
    }
  };

  const syncRequestToGoogleSheets = async (
    action: 'sync_request' | 'update_request_status',
    requestRecord: any
  ): Promise<boolean> => {
    const targetUrl =
      (useSheetsV2 && sheetsV2Url ? sheetsV2Url : '') ||
      runtimeAppsScriptUrl ||
      process.env.APPS_SCRIPT_URL ||
      '';

    if (!targetUrl) {
      return true; // Local server cache acts as authoritative store until Apps Script URL is set
    }

    const rowPayload = {
      id: requestRecord.id,
      reference_code: requestRecord.referenceCode,
      type: requestRecord.type,
      outlet_id: requestRecord.outletId || '',
      outlet_sap_code: requestRecord.outletSapCode || '',
      outlet_name: requestRecord.outletName,
      priority: requestRecord.priority,
      description: requestRecord.description,
      planogram_id: requestRecord.planogramRef?.planogramId || '',
      planogram_version: requestRecord.planogramRef?.version ?? '',
      planogram_category: requestRecord.planogramRef?.category || '',
      status: requestRecord.status,
      created_by_name: requestRecord.createdByName,
      created_by_rep_id: requestRecord.createdByRepId,
      created_by_role: requestRecord.createdByRole,
      created_at: requestRecord.createdAt,
      updated_at: requestRecord.updatedAt,
      manager_remarks: requestRecord.managerRemarks || '',
      reviewed_by: requestRecord.reviewedBy || '',
      reviewed_at: requestRecord.reviewedAt || ''
    };

    try {
      const payload = useSheetsV2
        ? {
            api_key: sheetsV2ApiKey,
            action,
            request: rowPayload,
            tables: {
              field_requests: [rowPayload]
            }
          }
        : {
            action,
            request: rowPayload,
            tables: {
              field_requests: [rowPayload]
            }
          };

      const res = await fetch(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000)
      });
      return res.ok;
    } catch (err: any) {
      console.warn(`[Requests Sheets Sync] ${action} warning:`, err?.message);
      return false;
    }
  };

  app.get('/api/requests', requireAuth, async (req, res) => {
    try {
      const session = req.authSession!;
      const canViewAll = isServerSupervisorRole(session.role);
      const localList = readPersistedRequests();
      const targetUrl =
        (useSheetsV2 && sheetsV2Url ? sheetsV2Url : '') ||
        runtimeAppsScriptUrl ||
        process.env.APPS_SCRIPT_URL ||
        '';

      let merged = localList;

      if (targetUrl) {
        try {
          const gasRes = await fetch(targetUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(
              useSheetsV2
                ? { api_key: sheetsV2ApiKey, action: 'get_requests' }
                : { action: 'get_requests' }
            ),
            signal: AbortSignal.timeout(8000)
          });

          if (gasRes.ok) {
            const json: any = await gasRes.json().catch(() => null);
            const remoteList: any[] = Array.isArray(json?.requests) ? json.requests : [];
            if (remoteList.length > 0) {
              const byId = new Map<string, any>();
              localList.forEach((item) => {
                if (item?.id) byId.set(item.id, item);
              });
              remoteList.forEach((r) => {
                const id = sanitizeExternalText(r.id || r.reference_code || '', 100);
                if (!id) return;
                const normalized = {
                  id,
                  referenceCode: sanitizeExternalText(r.referenceCode || r.reference_code || id, 60),
                  type: sanitizeExternalText(r.type || 'Other', 80),
                  outletId: r.outletId || r.outlet_id ? sanitizeExternalText(r.outletId || r.outlet_id, 80) : undefined,
                  outletSapCode: r.outletSapCode || r.outlet_sap_code ? sanitizeExternalText(r.outletSapCode || r.outlet_sap_code, 60) : undefined,
                  outletName: sanitizeExternalText(r.outletName || r.outlet_name || 'General', 200),
                  priority: sanitizeExternalText(r.priority || 'Normal', 30),
                  description: sanitizeExternalText(r.description || '', 2000),
                  status: sanitizeExternalText(r.status || 'Pending', 40),
                  createdByName: sanitizeExternalText(r.createdByName || r.created_by_name || '', 120),
                  createdByRepId: sanitizeExternalText(r.createdByRepId || r.created_by_rep_id || '', 40),
                  createdByRole: sanitizeExternalText(r.createdByRole || r.created_by_role || 'Modern Trade Executive', 100),
                  createdAt: String(r.createdAt || r.created_at || new Date().toISOString()),
                  updatedAt: String(r.updatedAt || r.updated_at || new Date().toISOString()),
                  managerRemarks: r.managerRemarks || r.manager_remarks ? sanitizeExternalText(r.managerRemarks || r.manager_remarks, 1000) : undefined,
                  reviewedBy: r.reviewedBy || r.reviewed_by ? sanitizeExternalText(r.reviewedBy || r.reviewed_by, 120) : undefined,
                  reviewedAt: r.reviewedAt || r.reviewed_at || undefined,
                  statusHistory: Array.isArray(r.statusHistory) ? r.statusHistory : []
                };
                const existing = byId.get(id);
                if (!existing || Date.parse(normalized.updatedAt) >= Date.parse(existing.updatedAt || '')) {
                  byId.set(id, normalized);
                }
              });
              merged = Array.from(byId.values());
              writePersistedRequests(merged);
            }
          }
        } catch {
          // Non-fatal fallback to local persisted store
        }
      }

      const visible = canViewAll
        ? merged
        : merged.filter((r) => matchesSessionIdentity(session, r?.createdByName, r?.createdByRepId));

      const sorted = [...visible].sort(
        (a, b) => (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0)
      );

      return res.json({
        success: true,
        requests: sorted
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Failed to load field requests'
      });
    }
  });

  app.post('/api/requests', requireAuth, async (req, res) => {
    try {
      const session = req.authSession!;
      const body = req.body || {};
      const type = sanitizeExternalText(body.type || '', 80);
      const outletName = sanitizeExternalText(body.outletName || '', 200);
      const priority = sanitizeExternalText(body.priority || 'Normal', 30) || 'Normal';
      const description = sanitizeExternalText(body.description || '', 2000);
      // Identity always derived from verified server session (never trust client-supplied createdBy*)
      const createdByName = session.name;
      const createdByRepId = session.repId;
      const createdByRole = session.role;

      if (!type || !outletName || !description) {
        return res.status(400).json({
          success: false,
          error: 'Missing required fields: type, outletName, or description'
        });
      }

      const existing = readPersistedRequests();
      const nowIso = new Date().toISOString();
      const seqNum = String(existing.length + 1).padStart(4, '0');
      const id = sanitizeExternalText(
        body.clientRequestId || `req-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        100
      );
      const referenceCode = `REQ-${nowIso.slice(0, 4)}-${seqNum}`;
      const safeAttachment = sanitizeExternalUrl(body.attachmentDataUrl, true);

      const record = {
        id,
        referenceCode,
        type,
        outletId: body.outletId ? sanitizeExternalText(body.outletId, 80) : undefined,
        outletSapCode: body.outletSapCode ? sanitizeExternalText(body.outletSapCode, 60) : undefined,
        outletName,
        priority,
        description,
        attachmentDataUrl: safeAttachment ? safeAttachment.slice(0, 2_500_000) : undefined,
        planogramRef: body.planogramRef && typeof body.planogramRef === 'object' ? body.planogramRef : undefined,
        status: 'Pending',
        createdByName,
        createdByRepId,
        createdByRole,
        createdAt: nowIso,
        updatedAt: nowIso,
        statusHistory: [
          {
            status: 'Pending',
            actor: createdByName,
            actorRole: createdByRole,
            timestamp: nowIso,
            note: 'Submitted by field executive'
          }
        ]
      };

      const nextList = [record, ...existing.filter((r) => r.id !== id)];
      writePersistedRequests(nextList);

      const sheetsSynced = await syncRequestToGoogleSheets('sync_request', record);

      return res.json({
        success: true,
        sheetsSynced,
        request: record
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Failed to create field request'
      });
    }
  });

  app.patch('/api/requests/:id', requireAuth, requireSupervisor, async (req, res) => {
    try {
      const session = req.authSession!;
      const id = String(req.params.id || '').trim();
      const { status, managerRemarks } = req.body || {};

      const validStatuses = ['Approved', 'Rejected', 'Completed'];
      if (!validStatuses.includes(String(status))) {
        return res.status(400).json({
          success: false,
          error: 'Invalid target status'
        });
      }

      const existing = readPersistedRequests();
      const idx = existing.findIndex((r) => r.id === id);
      if (idx < 0) {
        return res.status(404).json({
          success: false,
          error: 'Request not found'
        });
      }

      const nowIso = new Date().toISOString();
      const current = existing[idx];
      const cleanRemarks = sanitizeExternalText(managerRemarks || '', 1000);
      const updated = {
        ...current,
        status: String(status),
        managerRemarks: cleanRemarks || current.managerRemarks,
        reviewedBy: session.name,
        reviewedAt: nowIso,
        updatedAt: nowIso,
        statusHistory: [
          ...(Array.isArray(current.statusHistory) ? current.statusHistory : []),
          {
            status: String(status),
            actor: session.name,
            actorRole: session.role,
            timestamp: nowIso,
            note: cleanRemarks || `Marked as ${status}`
          }
        ]
      };

      existing[idx] = updated;
      writePersistedRequests(existing);

      const sheetsSynced = await syncRequestToGoogleSheets('update_request_status', updated);

      return res.json({
        success: true,
        sheetsSynced,
        request: updated
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Failed to update field request'
      });
    }
  });

  return app;
}
