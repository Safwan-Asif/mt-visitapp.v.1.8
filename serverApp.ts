import express from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import {
  AuthSessionProfile,
  checkLoginRateLimit,
  clearSessionCookie,
  createSignedSessionToken,
  extractTokenFromRequest,
  getClientIp,
  getEnvConfiguredPinHash,
  hasValidProductionSessionSecret,
  isDemoLoginEnabled,
  isServerSupervisorRole,
  matchesSessionIdentity,
  normalizeRepIdToken,
  normalizeToScryptHash,
  recordLoginFailure,
  requireAuth as requireAuthBase,
  requireSupervisor,
  resetLoginFailures,
  revokeSessionToken,
  sanitizeExternalText,
  sanitizeExternalUrl,
  setSessionCookie,
  stripExecutiveCredentials,
  timingSafeStringEqual,
  verifyCredentialScrypt,
  verifySessionToken,
  VerifiedAuthSession
} from './serverAuth.js';
import {
  getEnvValidationReport,
  getServerConfig,
  isExecutivesSheetConfigured,
  isPjpCoreConfigured,
  isProductionRuntime as isProdEnvRuntime
} from './serverConfig.js';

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

  // Baseline security headers (preserve iframe embedding, camera, and geolocation permissions)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=()');
    next();
  });

  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ extended: true, limit: '50mb' }));

  const REDACTED_LOG_KEYS = new Set([
    'api_key',
    'apikey',
    'secret',
    'token',
    'claim_token',
    'authorization',
    'cookie',
    'set-cookie',
    'pin',
    'pinhash',
    'password',
    'session_secret',
    'signingsecret'
  ]);

  const redactDiagnosticValue = (val: unknown, depth = 0): unknown => {
    if (val === null || val === undefined || depth > 4) return val;
    if (typeof val === 'string') {
      if (/^data:image\//i.test(val) || /^Bearer\s+/i.test(val)) return '[REDACTED]';
      if (val.length > 180 && /^[A-Za-z0-9+/=_\r\n-]+$/.test(val)) return `[REDACTED_BLOB:${val.length}]`;
      return val.slice(0, 300);
    }
    if (typeof val !== 'object') return val;
    if (Array.isArray(val)) return val.slice(0, 10).map((item) => redactDiagnosticValue(item, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (REDACTED_LOG_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactDiagnosticValue(v, depth + 1);
      }
    }
    return out;
  };

  const logDiag = (
    level: 'info' | 'warn' | 'error',
    event: string,
    meta: Record<string, unknown> = {}
  ): void => {
    const entry = {
      ts: new Date().toISOString(),
      level,
      event,
      ...(redactDiagnosticValue(meta) as Record<string, unknown>)
    };
    const serialized = JSON.stringify(entry);
    if (level === 'error') console.error(serialized);
    else if (level === 'warn') console.warn(serialized);
    else console.info(serialized);
  };

  const escapeSheetFormulaCell = (val: unknown): string => {
    if (val === undefined || val === null) return '';
    const s = String(val);
    if (!s) return '';
    return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  };

  const escapeObjectSheetStrings = (
    obj: Record<string, any>,
    skipKeys: Set<string> = new Set(['result_json', 'annotated_drive_photo_url', 'original_photo_drive_url', 'drive_url', 'photo_url', 'price_tag_photo', 'damaged_photo', 'gondola_photo', 'our_pallet_photo', 'backroom_photo'])
  ): Record<string, any> => {
    if (!obj || typeof obj !== 'object') return obj;
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === 'string' && !skipKeys.has(k)) {
        out[k] = escapeSheetFormulaCell(v);
      } else {
        out[k] = v;
      }
    }
    return out;
  };

  const createRouteRateLimiter = (opts: {
    name: string;
    windowMs: number;
    maxRequests: number;
    keyMode?: 'user_or_ip' | 'ip_only';
  }): express.RequestHandler => {
    const buckets = new Map<string, { count: number; resetAt: number }>();
    return (req, res, next) => {
      const now = Date.now();
      if (buckets.size > 1000) {
        for (const [k, b] of buckets.entries()) {
          if (now >= b.resetAt) buckets.delete(k);
        }
      }
      const sessionProfile =
        opts.keyMode !== 'ip_only' ? verifySessionToken(extractTokenFromRequest(req).token) : null;
      const key = sessionProfile
        ? `${opts.name}:user:${sessionProfile.username}`
        : `${opts.name}:ip:${getClientIp(req)}`;
      const existing = buckets.get(key);
      if (!existing || now >= existing.resetAt) {
        buckets.set(key, { count: 1, resetAt: now + opts.windowMs });
        return next();
      }
      existing.count += 1;
      if (existing.count > opts.maxRequests) {
        const retryAfter = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
        res.setHeader('Retry-After', String(retryAfter));
        logDiag('warn', 'rate_limit_exceeded', {
          limiter: opts.name,
          retry_after_s: retryAfter,
          path: req.path
        });
        return res.status(429).json({
          ok: false,
          success: false,
          retryable: true,
          retryAfterSeconds: retryAfter,
          error: `Too many requests on ${opts.name}. Please retry in ${retryAfter}s.`
        });
      }
      return next();
    };
  };

  const parseCsvTableStrict = (
    csvText: string | null,
    schema: 'customer_master' | 'assignments' | 'schedule' | 'executives'
  ): { ok: true; headers: string[]; rows: string[][] } | { ok: false; error: string } => {
    if (!csvText || typeof csvText !== 'string') {
      return { ok: false, error: `Empty or missing upstream response for ${schema} tab.` };
    }
    const clean = csvText.replace(/^\uFEFF/, '').trim();
    if (!clean) {
      return { ok: false, error: `Blank CSV response for ${schema} tab.` };
    }
    const lowerStart = clean.slice(0, 64).toLowerCase();
    if (lowerStart.startsWith('<!doctype') || lowerStart.startsWith('<html') || lowerStart.startsWith('<')) {
      return { ok: false, error: `Google Sheet returned HTML/redirect instead of CSV for ${schema} tab.` };
    }
    const lines = clean.split(/\r?\n/);
    if (lines.length < 1 || !lines[0]?.trim()) {
      return { ok: false, error: `Missing CSV header row for ${schema} tab.` };
    }
    const headers = parseCsvLineSafe(lines[0]).map((h) => h.replace(/^"|"$/g, '').toLowerCase().trim());
    const hasCol = (candidates: string[]) =>
      headers.some((h) => candidates.some((c) => h === c || h.includes(c)));

    if (schema === 'executives') {
      if (!hasCol(['username', 'name', 'executive']) || !hasCol(['rep_id', 'repid'])) {
        return {
          ok: false,
          error: `Invalid Executives CSV schema: expected username/name and rep_id headers, got [${headers.join(', ')}].`
        };
      }
    } else if (schema === 'customer_master') {
      if (!hasCol(['sap_code', 'sap code', 'sap']) && !hasCol(['cust_name', 'customer name', 'outlet name'])) {
        return {
          ok: false,
          error: `Invalid Customer_Master CSV schema: expected sap_code/cust_name headers, got [${headers.join(', ')}].`
        };
      }
    } else if (schema === 'assignments') {
      if (!hasCol(['sap_code', 'sap']) || !hasCol(['executive', 'username', 'rep_id', 'repid'])) {
        return {
          ok: false,
          error: `Invalid Executive_Assignments CSV schema: got [${headers.join(', ')}].`
        };
      }
    } else if (schema === 'schedule') {
      if (!hasCol(['sap_code', 'sap']) || !hasCol(['date', 'executive', 'rep_id', 'repid'])) {
        return {
          ok: false,
          error: `Invalid PJP_Schedule CSV schema: got [${headers.join(', ')}].`
        };
      }
    }

    const rows: string[][] = [];
    for (let i = 1; i < lines.length; i++) {
      if (!lines[i] || !lines[i].trim()) continue;
      rows.push(parseCsvLineSafe(lines[i]));
    }
    return { ok: true, headers, rows };
  };

  const normalizeRepDisplay = (raw: string): string => {
    const cleaned = String(raw || '').trim();
    if (!cleaned) return '';
    return cleaned.startsWith('#') ? cleaned : `#${cleaned}`;
  };

  const parseExecutivesCsvStrict = (
    csvText: string | null
  ): { ok: true; executives: any[] } | { ok: false; error: string } => {
    const table = parseCsvTableStrict(csvText, 'executives');
    if (!table.ok) return table;
    const findExCol = (candidates: string[], fallbackIdx: number) => {
      const exact = table.headers.findIndex((h) => candidates.some((c) => h === c));
      if (exact >= 0) return exact;
      const partial = table.headers.findIndex((h) => candidates.some((c) => h.includes(c)));
      return partial >= 0 ? partial : fallbackIdx;
    };
    const exRosterIdx = findExCol(['rep_roster', 'roster'], 0);
    const exRepIdIdx = findExCol(['rep_id', 'repid'], 1);
    const exDisplayIdx = findExCol(['executive', 'name', 'full_name', 'employee_name', 'username'], 2);
    const exUsernameColIdx = table.headers.findIndex((h) =>
      ['username', 'user_name', 'login'].includes(h)
    );
    const exPinIdx = findExCol(['pin'], 3);
    const exTerrIdx = findExCol(['territory', 'area', 'account'], 4);
    const exRoleIdx = table.headers.findIndex((h) =>
      ['role', 'designation', 'title'].some((c) => h.includes(c))
    );

    const executives: any[] = [];
    for (const cols of table.rows) {
      const displayName = sanitizeExternalText(cols[exDisplayIdx] || '', 120);
      const rawRepId = cleanSapString(cols[exRepIdIdx] || '');
      if (!displayName && !rawRepId) continue;
      const safeName = displayName || `Executive ${rawRepId}`;
      const explicitUsernameRaw =
        exUsernameColIdx >= 0 ? sanitizeExternalText(cols[exUsernameColIdx] || '', 80) : '';
      const explicitUsername = explicitUsernameRaw
        ? explicitUsernameRaw
            .toLowerCase()
            .replace(/[^a-z0-9._-]+/g, '_')
            .replace(/^_+|_+$/g, '')
        : '';
      const slug =
        explicitUsername ||
        safeName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_')
          .replace(/^_+|_+$/g, '') ||
        `rep_${rawRepId}`;
      const rawSheetPin = String(cols[exPinIdx] || '').trim();
      const pinHash = rawSheetPin ? normalizeToScryptHash(rawSheetPin, slug) : '';
      const csvRole = exRoleIdx >= 0 ? sanitizeExternalText(cols[exRoleIdx] || '', 80) : '';
      executives.push({
        repRoster: sanitizeExternalText(cols[exRosterIdx] || '', 40),
        repId: normalizeRepDisplay(rawRepId),
        rawRepId: rawRepId.replace(/^#/, ''),
        name: safeName,
        username: slug,
        ...(pinHash ? { pinHash } : {}),
        territory:
          sanitizeExternalText(cols[exTerrIdx] || 'Qatar Modern Trade', 120) ||
          'Qatar Modern Trade',
        role: csvRole || 'Modern Trade Executive'
      });
    }
    return { ok: true, executives };
  };

  interface AuthoritativeExecFetchResult {
    ok: boolean;
    status: 'live' | 'empty' | 'unavailable';
    configured: boolean;
    source: string;
    fetchedAt: number;
    executives: any[];
    error?: string;
  }

  let cachedExecutivesDirectory: {
    executives: any[];
    fetchedAt: number;
    sheetKey: string;
  } | null = null;
  let inFlightExecutivesFetch: Promise<AuthoritativeExecFetchResult> | null = null;

  const fetchAuthoritativeExecutives = async (
    opts: { force?: boolean } = {}
  ): Promise<AuthoritativeExecFetchResult> => {
    const cfg = getServerConfig();
    if (!isExecutivesSheetConfigured(cfg)) {
      cachedExecutivesDirectory = null;
      return {
        ok: false,
        status: 'unavailable',
        configured: false,
        source: 'unconfigured',
        fetchedAt: Date.now(),
        executives: [],
        error:
          'Executives Google Sheet is not configured (set PJP_MASTER_SHEET_ID and PJP_GID_EXECUTIVES).'
      };
    }

    const sheetKey = `${cfg.pjpMasterSheetId}:${cfg.pjpTabGids.executives}`;
    if (!opts.force && inFlightExecutivesFetch) {
      return inFlightExecutivesFetch;
    }

    const run = (async (): Promise<AuthoritativeExecFetchResult> => {
      try {
        const execUrl = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(
          cfg.pjpMasterSheetId
        )}/export?format=csv&gid=${encodeURIComponent(cfg.pjpTabGids.executives)}`;
        const r = await fetch(execUrl, { redirect: 'follow', signal: AbortSignal.timeout(8000) });
        if (!r.ok) {
          return {
            ok: false,
            status: 'unavailable',
            configured: true,
            source: 'upstream_http_error',
            fetchedAt: Date.now(),
            executives: [],
            error: `Executives sheet returned HTTP ${r.status}.`
          };
        }
        const text = await r.text();
        const parsed = parseExecutivesCsvStrict(text);
        if (!parsed.ok) {
          return {
            ok: false,
            status: 'unavailable',
            configured: true,
            source: 'invalid_csv_schema',
            fetchedAt: Date.now(),
            executives: [],
            error: parsed.error
          };
        }
        const now = Date.now();
        cachedExecutivesDirectory = {
          executives: parsed.executives,
          fetchedAt: now,
          sheetKey
        };
        if (cachedPjpPayload) {
          cachedPjpPayload.executives = parsed.executives;
        }
        return {
          ok: true,
          status: parsed.executives.length === 0 ? 'empty' : 'live',
          configured: true,
          source: 'live_sheet',
          fetchedAt: now,
          executives: parsed.executives
        };
      } catch (err: any) {
        return {
          ok: false,
          status: 'unavailable',
          configured: true,
          source: 'network_error',
          fetchedAt: Date.now(),
          executives: [],
          error: err?.message || 'Unable to reach Executives Google Sheet.'
        };
      }
    })();

    if (!opts.force) {
      inFlightExecutivesFetch = run;
    }
    try {
      return await run;
    } finally {
      if (inFlightExecutivesFetch === run) {
        inFlightExecutivesFetch = null;
      }
    }
  };

  // Authoritative fail-closed authentication middleware (validates token + live Executives sheet roster)
  const requireAuth: express.RequestHandler = (req, res, next) => {
    requireAuthBase(req, res, () => {
      const cfg = getServerConfig();
      if (cfg.isProductionRuntime && !hasValidProductionSessionSecret()) {
        return res.status(503).json({
          ok: false,
          success: false,
          error: 'SESSION_SECRET is not configured for production authentication.'
        });
      }
      if (!isExecutivesSheetConfigured(cfg)) {
        if (cfg.isProductionRuntime) {
          return res.status(503).json({
            ok: false,
            success: false,
            error: 'Executives Google Sheet is not configured.'
          });
        }
        return next();
      }
      const session = req.authSession!;
      void fetchAuthoritativeExecutives({ force: false })
        .then((execRes) => {
          if (!execRes.ok) {
            return res.status(503).json({
              ok: false,
              success: false,
              error: execRes.error || 'Authoritative executive roster verification unavailable.'
            });
          }
          const matched = execRes.executives.find(
            (e: any) =>
              String(e?.username || '').trim().toLowerCase() === session.username.toLowerCase()
          );
          if (!matched) {
            clearSessionCookie(res, req);
            return res.status(401).json({
              ok: false,
              success: false,
              error: 'Executive account is no longer active in the Executives sheet.'
            });
          }
          const liveRole = String(matched.role || '').trim().toLowerCase();
          const sessionRole = String(session.role || '').trim().toLowerCase();
          const liveRepNorm = normalizeRepIdToken(matched.repId);
          const sessionRepNorm = normalizeRepIdToken(session.repId);
          if (
            liveRole !== sessionRole ||
            isServerSupervisorRole(matched.role) !== isServerSupervisorRole(session.role) ||
            liveRepNorm !== sessionRepNorm
          ) {
            clearSessionCookie(res, req);
            return res.status(401).json({
              ok: false,
              success: false,
              error: 'Executive role or Rep ID changed. Please sign in again.'
            });
          }
          return next();
        })
        .catch(() =>
          res.status(503).json({
            ok: false,
            success: false,
            error: 'Authoritative executive roster verification unavailable.'
          })
        );
    });
  };

  app.use(
    '/api/upload-drive-photo',
    createRouteRateLimiter({ name: 'upload_photo', windowMs: 60_000, maxRequests: 40 })
  );
  app.use(
    '/api/audits/jobs/callback',
    createRouteRateLimiter({ name: 'vision_callback', windowMs: 60_000, maxRequests: 120, keyMode: 'ip_only' })
  );
  app.use(
    '/api/audits/jobs',
    createRouteRateLimiter({ name: 'vision_jobs', windowMs: 60_000, maxRequests: 90 })
  );
  app.use(
    '/api/sheets/log',
    createRouteRateLimiter({ name: 'sheets_log', windowMs: 60_000, maxRequests: 60 })
  );
  app.use(
    '/api/sheets/apps-script-proxy',
    createRouteRateLimiter({ name: 'sheets_proxy', windowMs: 60_000, maxRequests: 60 })
  );
  app.use(
    '/api/drive/image',
    createRouteRateLimiter({ name: 'drive_image', windowMs: 60_000, maxRequests: 180 })
  );
  app.use(
    '/api/map/route',
    createRouteRateLimiter({ name: 'map_route', windowMs: 60_000, maxRequests: 45 })
  );
  app.use(
    '/api/pjp/optimize-route',
    createRouteRateLimiter({ name: 'pjp_optimize', windowMs: 60_000, maxRequests: 45 })
  );
  app.use(
    '/api/requests',
    createRouteRateLimiter({ name: 'field_requests', windowMs: 60_000, maxRequests: 45 })
  );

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

  const initialCfg = getServerConfig();
  const isProductionRuntime = initialCfg.isProductionRuntime || isProdEnvRuntime();
  const allowLocalVisionJobStore = initialCfg.allowLocalVisionJobStore;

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

  // Non-authoritative in-memory warm cache only; Vercel /tmp is never used as durable persistence
  let cachedPlanogramsPayload: { planograms: any[]; fetchedAt: number; status?: 'live' | 'empty' } | null = null;
  if (!isVercel) {
    try {
      if (fs.existsSync(PLANOGRAMS_CACHE_FILE)) {
        cachedPlanogramsPayload = JSON.parse(fs.readFileSync(PLANOGRAMS_CACHE_FILE, 'utf-8'));
      }
    } catch {
      cachedPlanogramsPayload = null;
    }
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
    sheet2DigestVersion?: string;
    sheetKey?: string;
    status?: 'live' | 'empty';
    fetchedAt: number;
  } | null = null;
  if (!isVercel) {
    try {
      if (fs.existsSync(PJP_CACHE_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(PJP_CACHE_FILE, 'utf-8'));
        if (parsed && typeof parsed === 'object') {
          cachedPjpPayload = parsed;
        }
      }
    } catch {
      cachedPjpPayload = null;
    }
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
    const cfg = getServerConfig();
    return res.json({
      success: true,
      hasAppsScriptUrl: Boolean(runtimeAppsScriptUrl),
      spreadsheetId: cfg.auditSpreadsheetId || null,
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

      const serverCfg = getServerConfig();

      if (auditId && !auditData.forceRetry) {
        const existingMatch = existingLogs.find((item) => item && (item.auditId === auditId || item.id === auditId));
        if (existingMatch) {
          return res.json({
            success: true,
            deduplicated: true,
            message: '✓ Audit row already recorded for this audit identifier',
            appsScriptStatus: 'deduplicated',
            spreadsheetId: serverCfg.auditSpreadsheetId || null,
            spreadsheetUrl: serverCfg.auditSpreadsheetUrl || null,
            driveFolderId: serverCfg.auditDriveFolderId || null,
            driveFolderUrl: serverCfg.auditDriveFolderUrl || null,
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
      const rawLat = auditData.latitude;
      const rawLng = auditData.longitude;
      const latitude =
        rawLat !== undefined && rawLat !== null && String(rawLat).trim() !== '' && Number.isFinite(Number(rawLat))
          ? Number(rawLat)
          : null;
      const longitude =
        rawLng !== undefined && rawLng !== null && String(rawLng).trim() !== '' && Number.isFinite(Number(rawLng))
          ? Number(rawLng)
          : null;
      const locationSource = sanitizeExternalText(
        auditData.locationSource || (latitude !== null && longitude !== null ? 'device_gps' : 'unavailable'),
        40
      );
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
        repId: escapeSheetFormulaCell(attributedRepId),
        repName: escapeSheetFormulaCell(attributedRepName),
        accountName: escapeSheetFormulaCell(accountName),
        outletId: escapeSheetFormulaCell(sanitizeExternalText(auditData.outletId, 80)),
        outletCode: escapeSheetFormulaCell(outletCode),
        outletName: escapeSheetFormulaCell(safeOutletName),
        category: escapeSheetFormulaCell(safeCategory),
        totalFacings: auditData.totalFacings,
        shareOfShelfPct: auditData.shareOfShelfPct,
        shareOfShelfLabel: escapeSheetFormulaCell(auditData.shareOfShelfLabel),
        brandBreakdown: escapeSheetFormulaCell(brandBreakdownStr),
        counts: auditData.counts,
        originalAiCounts: auditData.originalAiCounts || auditData.counts,
        discrepancyLog: escapeSheetFormulaCell(discrepancyLog),
        latitude,
        longitude,
        locationSource: escapeSheetFormulaCell(locationSource),
        unmappedRemark: escapeSheetFormulaCell(unmappedRemark),
        priceTagOk: auditData.priceTagOk ? 'Yes' : 'No',
        posmShelfSticker: auditData.posmShelfSticker ? 'Yes' : 'No',
        posmWobblers: auditData.posmWobblers ? 'Yes' : 'No',
        needsReview: auditData.needsReview ? 'Yes' : 'No',
        imageFormula,
        driveId,
        driveUrl,
        photoUrl,
        photoDataUrl: photoUrl,
        driveFolderUrl: serverCfg.auditDriveFolderUrl || '',
        spreadsheetUrl: serverCfg.auditSpreadsheetUrl || '',
        replyText: escapeSheetFormulaCell(auditData.replyText || 'QFI Visit Audit Record'),
        created_at: new Date().toISOString()
      };
      logDiag('info', 'sheets_log_recorded', {
        audit_id: logEntry.auditId,
        outlet_id: logEntry.outletId,
        category: safeCategory,
        rep_id: attributedRepId
      });

      const filteredLogs = auditId
        ? existingLogs.filter((item) => item && item.auditId !== auditId && item.id !== auditId)
        : existingLogs;
      filteredLogs.unshift(logEntry);
      try {
        fs.writeFileSync(AUDIT_LOGS_FILE, JSON.stringify(filteredLogs, null, 2));
      } catch {
        // Non-fatal on ephemeral serverless runtime
      }

      let appsScriptStatus = useSheetsV2 && sheetsV2Url && sheetsV2ApiKey ? 'sheets_v2_primary' : 'none';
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
      } else if (serverCfg.n8nSheetWriteWebhookUrl && serverCfg.n8nSheetWriteWebhookUrl.startsWith('https://')) {
        try {
          const n8nRes = await fetch(serverCfg.n8nSheetWriteWebhookUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              audit_id: logEntry.auditId,
              timestamp: logEntry.timestamp,
              rep_id: attributedRepId,
              rep_name: attributedRepName,
              account_name: accountName,
              outlet_id: sanitizeExternalText(auditData.outletId, 80),
              outlet_code: outletCode,
              outlet_name: safeOutletName,
              category: safeCategory,
              total_facings: auditData.totalFacings ?? 0,
              share_of_shelf_pct: auditData.shareOfShelfPct ?? 0,
              share_of_shelf_label: auditData.shareOfShelfLabel || 'QFI SOS',
              counts: auditData.counts || {},
              original_ai_counts: auditData.originalAiCounts || auditData.counts || {},
              discrepancy_log: discrepancyLog,
              unmapped_remark: unmappedRemark,
              latitude,
              longitude,
              location_source: locationSource,
              price_tag_ok: Boolean(auditData.priceTagOk),
              posm_shelf_sticker: Boolean(auditData.posmShelfSticker),
              posm_wobblers: Boolean(auditData.posmWobblers),
              needs_review: Boolean(auditData.needsReview),
              drive_id: driveId,
              drive_url: driveUrl,
              photo_url: photoUrl,
              reply_text: auditData.replyText || 'QFI Visit Audit Record'
            })
          });
          appsScriptStatus = n8nRes.ok ? 'n8n_sheet_write_forwarded' : `n8n_http_${n8nRes.status}`;
        } catch (err: any) {
          console.warn('n8n sheet-write forward warning:', err?.message);
          appsScriptStatus = 'n8n_forward_error';
        }
      }

      invalidateServerAuditCaches();

      return res.json({
        success: true,
        message:
          appsScriptStatus === 'forwarded_successfully' || appsScriptStatus === 'n8n_sheet_write_forwarded'
            ? '✓ Recorded directly to Google Sheet & uploaded to Google Drive Folder!'
            : appsScriptStatus === 'sheets_v2_primary'
            ? '✓ Audit recorded via Sheets V2 backend'
            : '✓ Audit row saved to authenticated backend log',
        appsScriptStatus,
        spreadsheetId: serverCfg.auditSpreadsheetId || null,
        spreadsheetUrl: serverCfg.auditSpreadsheetUrl || null,
        driveFolderId: serverCfg.auditDriveFolderId || null,
        driveFolderUrl: serverCfg.auditDriveFolderUrl || null,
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

      // Enforce session attribution for non-supervisors across visit and all multi-table rows
      const safePayload = { ...payload };
      if (!isServerSupervisorRole(session.role)) {
        if (safePayload.visit && typeof safePayload.visit === 'object') {
          safePayload.visit = {
            ...safePayload.visit,
            rep: session.name,
            rep_id: session.repId
          };
        }
        if (safePayload.tables && typeof safePayload.tables === 'object') {
          const t = { ...safePayload.tables };
          if (Array.isArray(t.category_audits)) {
            t.category_audits = t.category_audits.map((row: any) =>
              row && typeof row === 'object' ? { ...row, rep_id: session.repId, rep_name: session.name } : row
            );
          }
          if (Array.isArray(t.planogram_compliance)) {
            t.planogram_compliance = t.planogram_compliance.map((row: any) =>
              row && typeof row === 'object' ? { ...row, rep: session.name } : row
            );
          }
          if (Array.isArray(t.planogram_scorecard_acks)) {
            t.planogram_scorecard_acks = t.planogram_scorecard_acks.map((row: any) =>
              row && typeof row === 'object' ? { ...row, rep: session.name } : row
            );
          }
          for (const intelKey of [
            'our_market_intel',
            'competitor_intel',
            'new_product_intel',
            'store_intel',
            'sales_intel'
          ]) {
            if (Array.isArray(t[intelKey])) {
              t[intelKey] = t[intelKey].map((row: any) =>
                row && typeof row === 'object' ? { ...row, rep: session.name, rep_id: session.repId } : row
              );
            }
          }
          safePayload.tables = t;
        }
      }

      if (safePayload.visit && typeof safePayload.visit === 'object') {
        safePayload.visit = escapeObjectSheetStrings(safePayload.visit);
      }
      if (safePayload.tables && typeof safePayload.tables === 'object') {
        const escapedTables: Record<string, any> = {};
        for (const [tableName, rows] of Object.entries(safePayload.tables)) {
          escapedTables[tableName] = Array.isArray(rows)
            ? rows.map((r: any) => (r && typeof r === 'object' ? escapeObjectSheetStrings(r) : r))
            : rows;
        }
        safePayload.tables = escapedTables;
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

        logDiag('info', 'sheets_v2_dispatch', {
          action: v2Payload.action,
          audit_id: v2Payload.audit_id || '',
          visit_id: v2Payload.visit?.visit_id || ''
        });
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
          if (resultBody.success) {
            invalidateServerAuditCaches(v2Res?.sync_digest?.version);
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

  // Dedicated Google Drive Photo Upload Endpoint (Authenticated + MIME/Size/Path Validated)
  app.post('/api/upload-drive-photo', requireAuth, async (req, res) => {
    try {
      const { photoId, visitId, photoLabel, image, outlet, category, field, filename, mime_type } =
        req.body || {};
      if (!image || typeof image !== 'string') {
        return res.status(400).json({ success: false, error: 'Missing image data' });
      }

      const ALLOWED_UPLOAD_MIMES = new Set([
        'image/jpeg',
        'image/jpg',
        'image/png',
        'image/webp',
        'image/gif'
      ]);
      const dataUrlMatch = image.match(/^data:([^;]+);base64,/i);
      const declaredMime = String(dataUrlMatch?.[1] || mime_type || 'image/jpeg')
        .trim()
        .toLowerCase();
      if (!ALLOWED_UPLOAD_MIMES.has(declaredMime)) {
        return res.status(400).json({
          success: false,
          error: 'Unsupported image MIME type. Allowed: JPEG, PNG, WebP, GIF.'
        });
      }

      const base64Body = image.includes(',') ? image.split(',')[1] || '' : image;
      const cleanedBase64 = base64Body.replace(/\s+/g, '');
      if (!cleanedBase64 || cleanedBase64.length > 8_500_000) {
        return res.status(413).json({
          success: false,
          error: 'Image payload exceeds 6 MB maximum upload size.'
        });
      }
      const estimatedBytes = Math.floor((cleanedBase64.length * 3) / 4);
      if (estimatedBytes > 6 * 1024 * 1024) {
        return res.status(413).json({
          success: false,
          error: 'Decoded image exceeds 6 MB maximum upload size.'
        });
      }

      const sanitizeFolderToken = (raw: unknown, fallback: string, maxLen = 80) => {
        const cleaned = sanitizeExternalText(raw || '', maxLen)
          .replace(/[\\/\0\r\n]/g, ' ')
          .replace(/\.\./g, '_')
          .replace(/[^a-zA-Z0-9 _()-]/g, '_')
          .trim();
        return (cleaned || fallback).slice(0, maxLen);
      };

      const safeVisitId = sanitizeFolderToken(visitId, 'visit_general', 80).replace(/\s+/g, '_');
      const safeOutlet = sanitizeFolderToken(outlet, 'General Outlet', 80);
      const safeCategory = sanitizeFolderToken(category, 'General', 40).replace(/\s+/g, '_');
      const safeField = sanitizeFolderToken(field || photoLabel, 'photo', 40).replace(/\s+/g, '_');
      const safeFilename = sanitizeFolderToken(
        filename || `${safeVisitId}_${safeCategory}_${safeField}.jpg`,
        'photo.jpg',
        120
      ).replace(/\s+/g, '_');

      if (useSheetsV2 && sheetsV2Url && sheetsV2ApiKey) {
        try {
          const v2PhotoPayload = {
            api_key: sheetsV2ApiKey,
            action: 'upload_drive_photo',
            visit_id: safeVisitId,
            outlet: safeOutlet,
            category: safeCategory,
            field: safeField,
            filename: safeFilename,
            mime_type: declaredMime,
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
              logDiag('info', 'drive_photo_uploaded', {
                backend: 'V2',
                visit_id: safeVisitId,
                category: safeCategory,
                file_id: sanitizeExternalText(v2Res.file_id, 120)
              });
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
        ...(getServerConfig().auditDriveFolderId ? { folderId: getServerConfig().auditDriveFolderId } : {})
      });
    } catch (error: any) {
      console.error('Error in /api/upload-drive-photo:', error);
      return res.status(500).json({ success: false, retryable: true, error: error?.message || 'Photo upload error' });
    }
  });

  // =========================================================================
  // SHEETS V2 READ CLIENT, DIGEST-VALIDATED CACHE & RECORD-LEVEL AUTH HELPERS
  // =========================================================================
  const DEFAULT_AUDIT_HISTORY_DAYS = Math.min(
    90,
    Math.max(1, Number(process.env.AUDIT_HISTORY_DEFAULT_DAYS) || 30)
  );
  const DRIVE_ID_RE = /^[a-zA-Z0-9_-]{10,120}$/;

  const getQatarTodayIso = (): string => {
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Qatar',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).format(new Date());
    } catch {
      return new Date().toISOString().slice(0, 10);
    }
  };

  const getQatarDateDaysAgoIso = (days: number): string => {
    const todayIso = getQatarTodayIso();
    const baseMs = Date.parse(`${todayIso}T00:00:00Z`);
    const offsetDays = Math.max(0, days - 1);
    return new Date(baseMs - offsetDays * 86400_000).toISOString().slice(0, 10);
  };

  const parseIsoDateQuery = (raw: unknown): { ok: true; value: string } | { ok: false; error: string } => {
    if (raw === undefined || raw === null || String(raw).trim() === '') {
      return { ok: true, value: '' };
    }
    const val = String(raw).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(val)) {
      return { ok: false, error: `Invalid date format '${sanitizeExternalText(val, 40)}'. Expected YYYY-MM-DD.` };
    }
    const ts = Date.parse(`${val}T00:00:00Z`);
    if (!Number.isFinite(ts) || new Date(ts).toISOString().slice(0, 10) !== val) {
      return { ok: false, error: `Calendar date '${val}' is invalid.` };
    }
    return { ok: true, value: val };
  };

  const extractDriveFileIdFromCandidate = (rawId: string, rawUrl: string): string => {
    if (rawId && DRIVE_ID_RE.test(rawId)) return rawId;
    if (!rawUrl) return '';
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
        if (DRIVE_ID_RE.test(candidate)) return candidate;
      }
    } catch {
      // Invalid URL
    }
    return '';
  };

  const callSheetsV2ReadAction = async (
    action: string,
    payload: Record<string, any> = {},
    timeoutMs = 25000
  ): Promise<{ ok: true; data: any } | { ok: false; status: number; reason: string; message: string }> => {
    const allowedScriptHosts = [
      'script.google.com',
      'script.googleusercontent.com',
      extractHostnameSafe(sheetsV2Url),
      extractHostnameSafe(runtimeAppsScriptUrl)
    ].filter(Boolean);

    if (!useSheetsV2 || !sheetsV2Url || !sheetsV2ApiKey) {
      return {
        ok: false,
        status: 503,
        reason: 'not_configured',
        message: 'Google Sheets V2 backend (USE_SHEETS_V2, SHEETS_V2_URL, SHEETS_V2_API_KEY) is not configured.'
      };
    }
    if (!isAllowedProxyTarget(sheetsV2Url, allowedScriptHosts)) {
      return {
        ok: false,
        status: 403,
        reason: 'disallowed_host',
        message: 'Disallowed Sheets V2 host URL.'
      };
    }

    try {
      const response = await fetch(sheetsV2Url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: sheetsV2ApiKey,
          action,
          ...payload
        }),
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!response.ok) {
        return {
          ok: false,
          status: response.status >= 500 ? 502 : response.status,
          reason: 'http_error',
          message: `Google Sheets V2 returned HTTP ${response.status}`
        };
      }
      const json: any = await response.json().catch(() => null);
      if (!json || typeof json !== 'object') {
        return {
          ok: false,
          status: 502,
          reason: 'invalid_response',
          message: 'Google Sheets V2 returned non-JSON payload'
        };
      }
      if (json.ok === false) {
        return {
          ok: false,
          status: 502,
          reason: 'upstream_rejected',
          message: String(json.error || 'Google Sheets V2 rejected query')
        };
      }
      return { ok: true, data: json };
    } catch (err: any) {
      return {
        ok: false,
        status: 504,
        reason: 'unreachable',
        message: err?.message || 'Google Sheets V2 endpoint unreachable'
      };
    }
  };

  interface DigestState {
    version: string;
    latest_synced_at: string;
    visits_count: number;
    audits_count: number;
    fetchedAt: number;
  }
  let latestDigestCache: DigestState | null = null;
  let inFlightDigestFetch: Promise<DigestState | null> | null = null;
  const v2ReadCache = new Map<string, { digestVersion: string; fetchedAt: number; data: any }>();
  const authorizedDriveIdsByUserCache = new Map<
    string,
    { digestVersion: string; fetchedAt: number; ids: Set<string> }
  >();

  const invalidateServerAuditCaches = (newDigestVersion?: string) => {
    v2ReadCache.clear();
    authorizedDriveIdsByUserCache.clear();
    if (cachedPjpPayload) {
      cachedPjpPayload = {
        ...cachedPjpPayload,
        sheet2Visits: [],
        sheet2Audits: [],
        sheet2DigestVersion: newDigestVersion || ''
      };
    }
    if (newDigestVersion) {
      latestDigestCache = {
        version: newDigestVersion,
        latest_synced_at: new Date().toISOString(),
        visits_count: latestDigestCache?.visits_count ?? 0,
        audits_count: latestDigestCache?.audits_count ?? 0,
        fetchedAt: Date.now()
      };
    } else {
      latestDigestCache = null;
    }
  };

  const fetchLatestSyncDigest = async (forceRefresh = false): Promise<DigestState | null> => {
    if (!useSheetsV2 || !sheetsV2Url || !sheetsV2ApiKey) return null;
    if (!forceRefresh && latestDigestCache && Date.now() - latestDigestCache.fetchedAt < 3000) {
      return latestDigestCache;
    }
    if (inFlightDigestFetch) return inFlightDigestFetch;
    inFlightDigestFetch = (async () => {
      const res = await callSheetsV2ReadAction('query_sync_digest', {}, 10000);
      if (res.ok && res.data?.version) {
        latestDigestCache = {
          version: String(res.data.version),
          latest_synced_at: String(res.data.latest_synced_at || ''),
          visits_count: Number(res.data.visits_count) || 0,
          audits_count: Number(res.data.audits_count) || 0,
          fetchedAt: Date.now()
        };
        return latestDigestCache;
      }
      return latestDigestCache;
    })().finally(() => {
      inFlightDigestFetch = null;
    });
    return inFlightDigestFetch;
  };

  const querySheetsV2WithDigestCache = async (
    cacheKey: string,
    action: string,
    payload: Record<string, any>,
    forceRefresh = false
  ) => {
    const cached = !forceRefresh ? v2ReadCache.get(cacheKey) : undefined;
    if (cached && Date.now() - cached.fetchedAt < 60_000) {
      const digest = await fetchLatestSyncDigest(false);
      if (digest && digest.version === cached.digestVersion) {
        return { ok: true as const, data: cached.data, fromCache: true };
      }
    }
    const live = await callSheetsV2ReadAction(action, payload);
    if (!live.ok) return live;
    const version = String(live.data?.sync_digest?.version || latestDigestCache?.version || Date.now());
    if (live.data?.sync_digest?.version) {
      latestDigestCache = {
        version: String(live.data.sync_digest.version),
        latest_synced_at: String(live.data.sync_digest.latest_synced_at || ''),
        visits_count: Number(live.data.sync_digest.visits_count) || 0,
        audits_count: Number(live.data.sync_digest.audits_count) || 0,
        fetchedAt: Date.now()
      };
    }
    v2ReadCache.set(cacheKey, { digestVersion: version, fetchedAt: Date.now(), data: live.data });
    if (v2ReadCache.size > 120) {
      const oldestKey = v2ReadCache.keys().next().value;
      if (oldestKey) v2ReadCache.delete(oldestKey);
    }
    return { ok: true as const, data: live.data, fromCache: false };
  };

  const resolveScopedExecutiveFilter = (
    session: AuthSessionProfile,
    requestedRepIdRaw?: unknown
  ): { rep_id?: string; rep_name?: string; scopeRole: 'executive' | 'supervisor' } => {
    if (!isServerSupervisorRole(session.role)) {
      return {
        rep_id: session.repId,
        rep_name: session.name,
        scopeRole: 'executive'
      };
    }
    const reqRep = sanitizeExternalText(requestedRepIdRaw || '', 80);
    if (!reqRep || reqRep.toLowerCase() === 'all') {
      return { scopeRole: 'supervisor' };
    }
    const pool = cachedPjpPayload?.executives || cachedExecutivesDirectory?.executives || [];
    const reqNorm = reqRep.replace(/^#/, '').replace(/^0+/, '').toLowerCase();
    const matched = pool.find(
      (e: any) =>
        String(e?.repId || '').replace(/^#/, '').replace(/^0+/, '').toLowerCase() === reqNorm ||
        String(e?.username || '').toLowerCase() === reqRep.toLowerCase() ||
        String(e?.name || '').toLowerCase() === reqRep.toLowerCase()
    );
    return {
      rep_id: matched?.repId || (reqRep.startsWith('#') ? reqRep : `#${reqRep}`),
      ...(matched?.name ? { rep_name: matched.name } : {}),
      scopeRole: 'supervisor'
    };
  };

  const isDriveFileAuthorizedForExecutive = async (
    session: AuthSessionProfile,
    fileId: string
  ): Promise<boolean> => {
    if (isServerSupervisorRole(session.role)) return true;

    // 1. Planogram reference photos (shared merchandising reference library)
    if (Array.isArray(cachedPlanogramsPayload?.planograms)) {
      for (const pg of cachedPlanogramsPayload!.planograms) {
        const origId = extractDriveFileIdFromCandidate('', String(pg?.image_original_url || ''));
        const annId = extractDriveFileIdFromCandidate('', String(pg?.image_annotated_url || ''));
        if (origId === fileId || annId === fileId) return true;
      }
    }

    // 2. Local active/completed Vision job + audit log store (strictly scoped by executive ownership)
    if (allowLocalVisionJobStore) {
      const localJobs = readLocalVisionJobs();
      for (const job of Object.values(localJobs)) {
        if (!job) continue;
        if (!matchesSessionIdentity(session, job.rep_name, job.rep_id)) continue;
        const jobDriveId =
          sanitizeExternalText(job.drive_id || '', 120) ||
          extractDriveFileIdFromCandidate('', String(job.drive_url || ''));
        if (jobDriveId === fileId) return true;
      }
      try {
        if (fs.existsSync(AUDIT_LOGS_FILE)) {
          const localLogs: any[] = JSON.parse(fs.readFileSync(AUDIT_LOGS_FILE, 'utf-8'));
          if (Array.isArray(localLogs)) {
            for (const entry of localLogs) {
              if (!entry || !matchesSessionIdentity(session, entry.repName, entry.repId)) continue;
              const entryDriveId =
                sanitizeExternalText(entry.driveId || '', 120) ||
                extractDriveFileIdFromCandidate('', String(entry.driveUrl || entry.photoUrl || ''));
              if (entryDriveId === fileId) return true;
            }
          }
        }
      } catch {
        // Ignore corrupt local log cache
      }
      if (!useSheetsV2 || !sheetsV2Url || !sheetsV2ApiKey) {
        return false;
      }
    }

    // 3. Authoritative Google Sheets V2 scalable record-level ownership verification (no 250-photo cap)
    const userKey = `${session.username}|${session.repId}`;
    const digest = await fetchLatestSyncDigest(false);
    const cachedSet = authorizedDriveIdsByUserCache.get(userKey);
    if (
      cachedSet &&
      digest &&
      cachedSet.digestVersion === digest.version &&
      Date.now() - cachedSet.fetchedAt < 60_000 &&
      cachedSet.ids.has(fileId)
    ) {
      return true;
    }

    const ensureUserCacheSet = (): Set<string> => {
      const current = authorizedDriveIdsByUserCache.get(userKey);
      const version = String(digest?.version || Date.now());
      if (current && current.digestVersion === version && Date.now() - current.fetchedAt < 60_000) {
        return current.ids;
      }
      const fresh = new Set<string>();
      authorizedDriveIdsByUserCache.set(userKey, {
        digestVersion: version,
        fetchedAt: Date.now(),
        ids: fresh
      });
      return fresh;
    };

    // Primary scalable check across ALL historical category_audits, vision_jobs, intel tables, and field_requests
    const recordVerifyRes = await callSheetsV2ReadAction(
      'verify_drive_file_owner',
      {
        file_id: fileId,
        rep_id: session.repId,
        rep_name: session.name
      },
      12000
    );
    if (recordVerifyRes.ok && typeof recordVerifyRes.data?.authorized === 'boolean') {
      if (recordVerifyRes.data.authorized) {
        ensureUserCacheSet().add(fileId);
        return true;
      }
      return false;
    }

    // Backwards-compatible fallback if Apps Script has not yet been redeployed with verify_drive_file_owner
    const [galRes, activeJobsRes, reqAttRes] = await Promise.all([
      callSheetsV2ReadAction('query_gallery', {
        rep_id: session.repId,
        rep_name: session.name,
        limit: 250,
        cursor: 0
      }),
      callSheetsV2ReadAction('get_active_vision_jobs', {
        rep_id: session.repId,
        rep_name: session.name
      }),
      callSheetsV2ReadAction(
        'verify_request_attachment_owner',
        {
          file_id: fileId,
          rep_id: session.repId,
          rep_name: session.name
        },
        12000
      )
    ]);

    const ids = ensureUserCacheSet();
    if (galRes.ok && Array.isArray(galRes.data?.items)) {
      for (const item of galRes.data.items) {
        const dId =
          sanitizeExternalText(item?.drive_id || '', 120) ||
          extractDriveFileIdFromCandidate('', String(item?.drive_url || ''));
        if (dId) ids.add(dId);
      }
    }
    if (activeJobsRes.ok && Array.isArray(activeJobsRes.data?.jobs)) {
      for (const job of activeJobsRes.data.jobs) {
        const dId =
          sanitizeExternalText(job?.drive_id || '', 120) ||
          extractDriveFileIdFromCandidate('', String(job?.drive_url || ''));
        if (dId) ids.add(dId);
      }
    }
    if (reqAttRes.ok && reqAttRes.data?.authorized === true) {
      ids.add(fileId);
    }

    return ids.has(fileId);
  };

  // Server-side Google Drive Image Proxy (Authenticated + Scalable Record-Level Ownership Verified)
  app.get('/api/drive/image', requireAuth, async (req, res) => {
    try {
      const session = req.authSession!;
      const rawId = typeof req.query.id === 'string' ? req.query.id.trim() : '';
      const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
      const wantDownload = req.query.download === '1' || req.query.download === 'true';
      const rawFilename =
        typeof req.query.filename === 'string'
          ? req.query.filename.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120)
          : '';

      const fileId = extractDriveFileIdFromCandidate(rawId, rawUrl);

      if (!fileId) {
        return res.status(400).json({ ok: false, error: 'Valid Google Drive file ID is required' });
      }

      const authorized = await isDriveFileAuthorizedForExecutive(session, fileId);
      if (!authorized) {
        return res.status(403).json({
          ok: false,
          error: 'Forbidden: requested Drive image is outside your executive scope'
        });
      }

      const sendImageBuffer = (buf: Buffer, mimeType: string) => {
        const cleanMime = mimeType.split(';')[0].trim().toLowerCase();
        const ext =
          cleanMime === 'image/png'
            ? '.png'
            : cleanMime === 'image/webp'
            ? '.webp'
            : cleanMime === 'image/gif'
            ? '.gif'
            : '.jpg';
        res.setHeader('Content-Type', cleanMime);
        res.setHeader('Cache-Control', 'private, max-age=3600');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
        if (wantDownload) {
          const safeName = rawFilename
            ? rawFilename.endsWith(ext)
              ? rawFilename
              : `${rawFilename}${ext}`
            : `marviz_photo_${fileId.slice(0, 12)}${ext}`;
          res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
        }
        return res.status(200).send(buf);
      };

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
              return sendImageBuffer(Buffer.from(arrBuf), contentType);
            }
          }
        } catch {
          // Try next Google Drive mirror
        }
      }

      // MW-01 Private Drive Fallback: securely stream restricted Drive files via API_KEY-authenticated Apps Script
      if (useSheetsV2 && sheetsV2Url && sheetsV2ApiKey) {
        const gasFileRes = await callSheetsV2ReadAction(
          'fetch_drive_file_content',
          { file_id: fileId },
          15000
        );
        if (
          gasFileRes.ok &&
          gasFileRes.data?.ok === true &&
          typeof gasFileRes.data?.data_base64 === 'string' &&
          gasFileRes.data.data_base64.length > 0
        ) {
          const mimeType = String(gasFileRes.data.mime_type || 'image/jpeg').toLowerCase();
          if (mimeType.startsWith('image/') && !mimeType.includes('svg')) {
            const buf = Buffer.from(gasFileRes.data.data_base64, 'base64');
            if (buf.byteLength > 0 && buf.byteLength <= 10 * 1024 * 1024) {
              return sendImageBuffer(buf, mimeType);
            }
          }
        }
      }

      return res.status(lastStatus >= 400 ? lastStatus : 404).json({
        ok: false,
        error: 'Google Drive image unavailable or access denied'
      });
    } catch (error: any) {
      return res.status(500).json({ ok: false, error: error?.message || 'Drive image proxy error' });
    }
  });

  // Fetch recorded audit logs from authoritative Google Sheets V2 (Authenticated & role-scoped)
  app.get('/api/sheets/logs', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const session = req.authSession!;
      const scope = resolveScopedExecutiveFilter(session, req.query.repId);
      const sinceDate = getQatarDateDaysAgoIso(DEFAULT_AUDIT_HISTORY_DAYS);
      const untilDate = getQatarTodayIso();
      const cacheKey = `logs|${scope.scopeRole}|${scope.rep_id || 'all'}|${sinceDate}|${untilDate}`;

      const v2Res = await querySheetsV2WithDigestCache(
        cacheKey,
        'query_audit_history',
        {
          since_date: sinceDate,
          until_date: untilDate,
          rep_id: scope.rep_id || '',
          rep_name: scope.rep_name || '',
          limit: 100,
          cursor: 0,
          include_intel: false
        },
        req.query.force === '1'
      );

      if (!v2Res.ok) {
        if (allowLocalVisionJobStore && fs.existsSync(AUDIT_LOGS_FILE)) {
          const allLogs: any[] = JSON.parse(fs.readFileSync(AUDIT_LOGS_FILE, 'utf-8'));
          const scopedLogs = isServerSupervisorRole(session.role)
            ? allLogs
            : (Array.isArray(allLogs) ? allLogs : []).filter((entry) =>
                matchesSessionIdentity(session, entry?.repName, entry?.repId)
              );
          return res.json({ success: true, source: 'local_dev_fallback', logs: scopedLogs });
        }
        return res.status(v2Res.status).json({
          success: false,
          error: v2Res.message
        });
      }

      const rawAudits: any[] = Array.isArray(v2Res.data?.category_audits) ? v2Res.data.category_audits : [];
      const logs = rawAudits.map((r) => {
        const driveUrl = sanitizeHttpsDriveUrl(r.annotated_drive_photo_url || '');
        const driveId =
          sanitizeExternalText(r.annotated_drive_id || '', 120) ||
          extractDriveFileIdFromCandidate('', driveUrl);
        return {
          id: sanitizeExternalText(r.row_key || r.audit_id || '', 160),
          auditId: sanitizeExternalText(r.audit_id || r.row_key || '', 160),
          visitId: sanitizeExternalText(r.visit_id || '', 120),
          date: sanitizeExternalText(r.date || '', 20),
          timestamp: sanitizeExternalText(r.timestamp || r.synced_at || r.date || '', 60),
          repId: sanitizeExternalText(r.rep_id || '', 40),
          repName: sanitizeExternalText(r.rep_name || '', 120),
          accountName: sanitizeExternalText(r.account_name || '', 120),
          outletCode: sanitizeExternalText(r.outlet_code || '', 60),
          outletName: sanitizeExternalText(r.outlet_name || '', 200),
          category: sanitizeExternalText(r.category || '', 80),
          totalFacings: Number(r.total_facings) || 0,
          shareOfShelfPct: Number(r.sos_actual_pct ?? r.share_of_shelf) || 0,
          brandBreakdown: sanitizeExternalText(r.brand_breakdown || '', 500),
          discrepancyLog: sanitizeExternalText(r.discrepancy_log || '', 500),
          latitude: r.latitude !== '' && r.latitude !== null ? Number(r.latitude) : null,
          longitude: r.longitude !== '' && r.longitude !== null ? Number(r.longitude) : null,
          locationSource: sanitizeExternalText(r.location_source || 'device_gps', 40),
          priceTagOk: String(r.price_tag_ok || 'No'),
          posmShelfSticker: String(r.posm_sticker || 'No'),
          posmWobblers: String(r.posm_wobbler || 'No'),
          needsReview: String(r.needs_review || 'No'),
          driveId,
          driveUrl,
          photoUrl: driveUrl,
          overallScore:
            r.overall_score !== '' && r.overall_score !== null && Number.isFinite(Number(r.overall_score))
              ? Number(r.overall_score)
              : null,
          complianceStatus: sanitizeExternalText(r.compliance_status || '', 40),
          oosSkuCount:
            r.oos_sku_count !== '' && r.oos_sku_count !== null && Number.isFinite(Number(r.oos_sku_count))
              ? Number(r.oos_sku_count)
              : null
        };
      });

      return res.json({
        success: true,
        source: 'sheets_v2',
        syncDigest: v2Res.data?.sync_digest || null,
        logs
      });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error?.message });
    }
  });

  // =========================================================================
  // PHASE 1 AUTHORITATIVE READ & KPI ENDPOINTS (Google Sheets V2)
  // =========================================================================

  const OWN_BRANDS_MAP: Record<'Edible Oil' | 'Flour' | 'Pasta', string[]> = {
    'Edible Oil': ['YARA', 'ZAIN', 'AL RAI', 'ADEERA', 'DAWI'],
    Flour: ['F1', 'F2', 'F3', 'SR', 'PREMIUM'],
    Pasta: ['QFM', 'QFM PREM', 'ZAIN']
  };

  const normalizeKpiCategory = (raw: unknown): 'Edible Oil' | 'Flour' | 'Pasta' | null => {
    const clean = String(raw || '').trim().toLowerCase().replace(/[_-]+/g, ' ');
    if (clean.includes('flour')) return 'Flour';
    if (clean.includes('pasta')) return 'Pasta';
    if (clean.includes('oil')) return 'Edible Oil';
    return null;
  };

  const normalizeKpiBrandKey = (rawBrand: string, cat: 'Edible Oil' | 'Flour' | 'Pasta'): string => {
    const clean = String(rawBrand || '').trim().toUpperCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
    if (cat === 'Flour') {
      if (clean === 'PREM' || clean === 'QFM PREM' || clean === 'QFM PREMIUM' || clean.includes('PREMIUM')) {
        return 'PREMIUM';
      }
      if (clean === 'S R' || clean.includes('SELF RAISING') || clean.includes('SELF RISING')) return 'SR';
      return clean;
    }
    if (cat === 'Pasta') {
      if (clean === 'PREM' || clean === 'PREMIUM' || clean === 'QFM PREMIUM') return 'QFM PREM';
      return clean;
    }
    if (clean === 'ALRAI' || clean === 'RAI' || clean === 'AL RAI') return 'AL RAI';
    return clean;
  };

  const parseBrandBreakdownCounts = (
    breakdownStr: unknown,
    cat: 'Edible Oil' | 'Flour' | 'Pasta'
  ): Record<string, number> => {
    const counts: Record<string, number> = {};
    const str = String(breakdownStr || '').trim();
    if (!str) return counts;
    for (const part of str.split(/[|,]/)) {
      const idx = part.indexOf(':');
      if (idx <= 0) continue;
      const bName = normalizeKpiBrandKey(part.slice(0, idx), cat);
      const val = Number(part.slice(idx + 1).trim());
      if (bName && Number.isFinite(val) && val >= 0) {
        counts[bName] = (counts[bName] || 0) + val;
      }
    }
    return counts;
  };

  const isVisionJobOwnedBySession = (
    session: VerifiedAuthSession,
    job: Record<string, any> | null | undefined
  ): boolean => {
    if (isServerSupervisorRole(session.role)) return true;
    if (!job || typeof job !== 'object') return false;
    const jobRepName = sanitizeExternalText(job.rep_name || job.rep || '', 120);
    const jobRepId = sanitizeExternalText(job.rep_id || job.repId || '', 60);
    if (!jobRepName && !jobRepId) {
      // Legacy record without owner metadata: fail closed
      return false;
    }
    return matchesSessionIdentity(session, jobRepName, jobRepId);
  };

  // 1. Bootstrap Hydration Route (Last 30 days default + active Vision AI jobs + digest)
  app.get('/api/data/bootstrap', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const session = req.authSession!;
      const rawDays = req.query.days !== undefined ? Number(req.query.days) : DEFAULT_AUDIT_HISTORY_DAYS;
      if (!Number.isFinite(rawDays) || rawDays < 1 || rawDays > 90) {
        return res.status(400).json({ ok: false, error: 'days parameter must be between 1 and 90' });
      }
      const days = Math.round(rawDays);
      const sinceDate = getQatarDateDaysAgoIso(days);
      const untilDate = getQatarTodayIso();
      const scope = resolveScopedExecutiveFilter(session, req.query.repId);
      const forceRefresh = req.query.force === '1' || req.query.force === 'true';

      const cacheKey = `bootstrap|${scope.scopeRole}|${scope.rep_id || 'all'}|${sinceDate}|${untilDate}`;
      const [historyRes, activeJobsRes] = await Promise.all([
        querySheetsV2WithDigestCache(
          cacheKey,
          'query_audit_history',
          {
            since_date: sinceDate,
            until_date: untilDate,
            rep_id: scope.rep_id || '',
            rep_name: scope.rep_name || '',
            limit: 100,
            cursor: 0,
            include_intel: true
          },
          forceRefresh
        ),
        callSheetsV2ReadAction('get_active_vision_jobs', {
          rep_id: scope.rep_id || '',
          rep_name: scope.rep_name || ''
        })
      ]);

      if (!historyRes.ok) {
        return res.status(historyRes.status).json({
          ok: false,
          error: historyRes.message
        });
      }

      const d = historyRes.data || {};
      return res.json({
        ok: true,
        source: historyRes.fromCache ? 'digest_cache' : 'sheets_v2',
        days,
        sinceDate,
        untilDate,
        syncDigest: d.sync_digest || null,
        visits: Array.isArray(d.visits) ? d.visits : [],
        categoryAudits: Array.isArray(d.category_audits) ? d.category_audits : [],
        intelSummaries: {
          ourMarketIntel: Array.isArray(d.our_market_intel) ? d.our_market_intel : [],
          competitorIntel: Array.isArray(d.competitor_intel) ? d.competitor_intel : [],
          newProductIntel: Array.isArray(d.new_product_intel) ? d.new_product_intel : [],
          storeIntel: Array.isArray(d.store_intel) ? d.store_intel : [],
          salesIntel: Array.isArray(d.sales_intel) ? d.sales_intel : [],
          planogramScorecardAcks: Array.isArray(d.planogram_scorecard_acks)
            ? d.planogram_scorecard_acks
            : []
        },
        activeVisionJobs:
          activeJobsRes.ok && Array.isArray(activeJobsRes.data?.jobs)
            ? activeJobsRes.data.jobs.filter((j: any) => isVisionJobOwnedBySession(session, j))
            : [],
        hasMoreHistory: Boolean(d.has_more),
        nextCursor: d.next_cursor || null,
        totalMatched: Number(d.total_matched) || 0
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || 'Bootstrap hydration failed' });
    }
  });

  // 2. Paginated Audit History Route (supports Load More beyond 30 days)
  app.get('/api/audits/history', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const session = req.authSession!;
      const fromCheck = parseIsoDateQuery(req.query.from);
      if (!fromCheck.ok) return res.status(400).json({ ok: false, error: fromCheck.error });
      const toCheck = parseIsoDateQuery(req.query.to);
      if (!toCheck.ok) return res.status(400).json({ ok: false, error: toCheck.error });

      const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : 100;
      if (!Number.isFinite(rawLimit) || rawLimit < 1 || rawLimit > 250) {
        return res.status(400).json({ ok: false, error: 'limit must be between 1 and 250' });
      }
      const rawCursor = req.query.cursor !== undefined && req.query.cursor !== '' ? Number(req.query.cursor) : 0;
      if (!Number.isFinite(rawCursor) || rawCursor < 0) {
        return res.status(400).json({ ok: false, error: 'cursor must be a non-negative integer' });
      }

      const days =
        req.query.days !== undefined && req.query.days !== ''
          ? Math.min(365, Math.max(1, Number(req.query.days) || DEFAULT_AUDIT_HISTORY_DAYS))
          : 0;
      const sinceDate = fromCheck.value || (days > 0 ? getQatarDateDaysAgoIso(days) : '');
      const untilDate = toCheck.value || '';
      const sapCode = cleanSapString(String(req.query.sapCode || ''));
      const category = sanitizeExternalText(req.query.category || '', 60);
      const scope = resolveScopedExecutiveFilter(session, req.query.repId);
      const includeIntel = req.query.includeIntel !== 'false';
      const forceRefresh = req.query.force === '1' || req.query.force === 'true';

      const cacheKey = `history|${scope.scopeRole}|${scope.rep_id || 'all'}|${sinceDate}|${untilDate}|${sapCode}|${category}|${rawCursor}|${rawLimit}|${includeIntel}`;
      const historyRes = await querySheetsV2WithDigestCache(
        cacheKey,
        'query_audit_history',
        {
          since_date: sinceDate,
          until_date: untilDate,
          rep_id: scope.rep_id || '',
          rep_name: scope.rep_name || '',
          sap_code: sapCode,
          category,
          cursor: Math.round(rawCursor),
          limit: Math.round(rawLimit),
          include_intel: includeIntel
        },
        forceRefresh
      );

      if (!historyRes.ok) {
        return res.status(historyRes.status).json({ ok: false, error: historyRes.message });
      }
      const d = historyRes.data || {};
      return res.json({
        ok: true,
        source: historyRes.fromCache ? 'digest_cache' : 'sheets_v2',
        syncDigest: d.sync_digest || null,
        totalMatched: Number(d.total_matched) || 0,
        cursor: String(Math.round(rawCursor)),
        nextCursor: d.next_cursor || null,
        hasMore: Boolean(d.has_more),
        visits: Array.isArray(d.visits) ? d.visits : [],
        categoryAudits: Array.isArray(d.category_audits) ? d.category_audits : [],
        ...(includeIntel
          ? {
              intelSummaries: {
                ourMarketIntel: Array.isArray(d.our_market_intel) ? d.our_market_intel : [],
                competitorIntel: Array.isArray(d.competitor_intel) ? d.competitor_intel : [],
                newProductIntel: Array.isArray(d.new_product_intel) ? d.new_product_intel : [],
                storeIntel: Array.isArray(d.store_intel) ? d.store_intel : [],
                salesIntel: Array.isArray(d.sales_intel) ? d.sales_intel : [],
                planogramScorecardAcks: Array.isArray(d.planogram_scorecard_acks)
                  ? d.planogram_scorecard_acks
                  : []
              }
            }
          : {})
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || 'Failed to load audit history' });
    }
  });

  // 3. Full Visit Detail Route (with strict record-level ownership verification)
  app.get('/api/visits/:visitId', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const session = req.authSession!;
      const visitId = sanitizeExternalText(req.params.visitId || '', 160);
      if (!visitId) {
        return res.status(400).json({ ok: false, error: 'visitId is required' });
      }

      const forceRefresh = req.query.force === '1' || req.query.force === 'true';
      const detailRes = await querySheetsV2WithDigestCache(
        `visit_detail|${visitId}`,
        'query_visit_detail',
        { visit_id: visitId },
        forceRefresh
      );

      if (!detailRes.ok) {
        return res.status(detailRes.status).json({ ok: false, error: detailRes.message });
      }
      const d = detailRes.data || {};
      if (!d.found) {
        return res.status(404).json({ ok: false, error: 'Visit record not found' });
      }

      // Record-level ownership check for non-supervisor executives
      if (!isServerSupervisorRole(session.role)) {
        const visitOwnerMatch =
          d.visit && matchesSessionIdentity(session, d.visit.rep || d.visit.rep_name, d.visit.rep_id);
        const auditsOwnerMatch =
          Array.isArray(d.category_audits) &&
          d.category_audits.some((a: any) => matchesSessionIdentity(session, a?.rep_name, a?.rep_id));
        if (!visitOwnerMatch && !auditsOwnerMatch) {
          return res.status(403).json({
            ok: false,
            error: 'Forbidden: visit belongs to another executive'
          });
        }
      }

      return res.json({
        ok: true,
        visitId: d.visit_id || visitId,
        visit: d.visit || null,
        categoryAudits: Array.isArray(d.category_audits) ? d.category_audits : [],
        planogramCompliance: Array.isArray(d.planogram_compliance) ? d.planogram_compliance : [],
        planogramScorecardAcks: Array.isArray(d.planogram_scorecard_acks) ? d.planogram_scorecard_acks : [],
        ourMarketIntel: Array.isArray(d.our_market_intel) ? d.our_market_intel : [],
        competitorIntel: Array.isArray(d.competitor_intel) ? d.competitor_intel : [],
        newProductIntel: Array.isArray(d.new_product_intel) ? d.new_product_intel : [],
        storeIntel: Array.isArray(d.store_intel) ? d.store_intel : [],
        salesIntel: Array.isArray(d.sales_intel) ? d.sales_intel : [],
        visionJobs: Array.isArray(d.vision_jobs)
          ? d.vision_jobs.filter((j: any) => isVisionJobOwnedBySession(session, j))
          : [],
        syncDigest: d.sync_digest || null
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || 'Failed to load visit detail' });
    }
  });

  // 4. Paginated Photo Gallery Route (HTTPS Drive links + authenticated proxy path)
  app.get('/api/gallery', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const session = req.authSession!;
      const fromCheck = parseIsoDateQuery(req.query.from);
      if (!fromCheck.ok) return res.status(400).json({ ok: false, error: fromCheck.error });
      const toCheck = parseIsoDateQuery(req.query.to);
      if (!toCheck.ok) return res.status(400).json({ ok: false, error: toCheck.error });

      const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : 60;
      if (!Number.isFinite(rawLimit) || rawLimit < 1 || rawLimit > 120) {
        return res.status(400).json({ ok: false, error: 'limit must be between 1 and 120' });
      }
      const rawCursor = req.query.cursor !== undefined && req.query.cursor !== '' ? Number(req.query.cursor) : 0;
      if (!Number.isFinite(rawCursor) || rawCursor < 0) {
        return res.status(400).json({ ok: false, error: 'cursor must be a non-negative integer' });
      }

      const sinceDate = fromCheck.value || getQatarDateDaysAgoIso(DEFAULT_AUDIT_HISTORY_DAYS);
      const untilDate = toCheck.value || '';
      const sapCode = cleanSapString(String(req.query.sapCode || ''));
      const category = sanitizeExternalText(req.query.category || '', 60);
      const scope = resolveScopedExecutiveFilter(session, req.query.repId);
      const forceRefresh = req.query.force === '1' || req.query.force === 'true';

      const cacheKey = `gallery|${scope.scopeRole}|${scope.rep_id || 'all'}|${sinceDate}|${untilDate}|${sapCode}|${category}|${rawCursor}|${rawLimit}`;
      const galRes = await querySheetsV2WithDigestCache(
        cacheKey,
        'query_gallery',
        {
          since_date: sinceDate,
          until_date: untilDate,
          rep_id: scope.rep_id || '',
          rep_name: scope.rep_name || '',
          sap_code: sapCode,
          category,
          cursor: Math.round(rawCursor),
          limit: Math.round(rawLimit)
        },
        forceRefresh
      );

      if (!galRes.ok) {
        return res.status(galRes.status).json({ ok: false, error: galRes.message });
      }

      const items = (Array.isArray(galRes.data?.items) ? galRes.data.items : []).map((it: any) => {
        const safeUrl = sanitizeHttpsDriveUrl(it?.drive_url || '');
        const driveId = sanitizeExternalText(it?.drive_id || '', 120) || extractDriveFileIdFromCandidate('', safeUrl);
        return {
          ...it,
          drive_id: driveId,
          drive_url: safeUrl,
          proxy_url: driveId ? `/api/drive/image?id=${encodeURIComponent(driveId)}` : ''
        };
      });

      return res.json({
        ok: true,
        source: galRes.fromCache ? 'digest_cache' : 'sheets_v2',
        total: Number(galRes.data?.total) || 0,
        cursor: String(Math.round(rawCursor)),
        nextCursor: galRes.data?.next_cursor || null,
        hasMore: Boolean(galRes.data?.has_more),
        syncDigest: galRes.data?.sync_digest || null,
        items
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || 'Failed to fetch gallery' });
    }
  });

  // 5. Documented KPI Performance Summary Route (Zero fabricated values; strict N/A vs 0)
  app.get('/api/performance/summary', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const session = req.authSession!;
      const fromCheck = parseIsoDateQuery(req.query.from);
      if (!fromCheck.ok) return res.status(400).json({ ok: false, error: fromCheck.error });
      const toCheck = parseIsoDateQuery(req.query.to);
      if (!toCheck.ok) return res.status(400).json({ ok: false, error: toCheck.error });

      const todayIso = getQatarTodayIso();
      const sinceDate = fromCheck.value || getQatarDateDaysAgoIso(DEFAULT_AUDIT_HISTORY_DAYS);
      const untilDate = toCheck.value || todayIso;
      const category = sanitizeExternalText(req.query.category || '', 60);
      const scope = resolveScopedExecutiveFilter(session, req.query.repId);
      const forceRefresh = req.query.force === '1' || req.query.force === 'true';

      const cacheKey = `perf|${scope.scopeRole}|${scope.rep_id || 'all'}|${sinceDate}|${untilDate}|${category}`;
      const perfRes = await querySheetsV2WithDigestCache(
        cacheKey,
        'query_performance_summary',
        {
          since_date: sinceDate,
          until_date: untilDate,
          rep_id: scope.rep_id || '',
          rep_name: scope.rep_name || '',
          category
        },
        forceRefresh
      );

      if (!perfRes.ok) {
        return res.status(perfRes.status).json({ ok: false, error: perfRes.message });
      }

      const d = perfRes.data || {};
      const visits: any[] = Array.isArray(d.visits) ? d.visits : [];
      const audits: any[] = Array.isArray(d.category_audits) ? d.category_audits : [];
      const pgRows: any[] = Array.isArray(d.planogram_compliance) ? d.planogram_compliance : [];
      const storeRows: any[] = Array.isArray(d.store_intel) ? d.store_intel : [];
      const marketRows: any[] = Array.isArray(d.our_market_intel) ? d.our_market_intel : [];
      const salesRows: any[] = Array.isArray(d.sales_intel) ? d.sales_intel : [];

      // Share of Shelf (face-weighted) + Category Breakdown
      let sumOwnFacings = 0;
      let sumTotalFacings = 0;
      const catStats: Record<
        string,
        {
          category: string;
          auditsCount: number;
          sumOwnFacings: number;
          sumTotalFacings: number;
          pgScores: number[];
          oosEvaluatedCount: number;
          oosCount: number;
        }
      > = {};

      for (const cat of ['Flour', 'Edible Oil', 'Pasta'] as const) {
        catStats[cat] = {
          category: cat,
          auditsCount: 0,
          sumOwnFacings: 0,
          sumTotalFacings: 0,
          pgScores: [],
          oosEvaluatedCount: 0,
          oosCount: 0
        };
      }

      const scoredPlanogramValues: number[] = [];
      const storeByVisitCat = new Map<string, any>();
      for (const st of storeRows) {
        const key = `${String(st.visit_id || '').trim()}|${String(st.category || '').trim().toLowerCase()}`;
        if (st.visit_id) storeByVisitCat.set(key, st);
      }
      const marketByVisitCat = new Map<string, any>();
      for (const mk of marketRows) {
        const key = `${String(mk.visit_id || '').trim()}|${String(mk.category || '').trim().toLowerCase()}`;
        if (mk.visit_id) marketByVisitCat.set(key, mk);
      }

      let oosEvaluatedAudits = 0;
      let oosEventsTotal = 0;

      for (const r of audits) {
        const cat = normalizeKpiCategory(r.category);
        if (!cat) continue;
        const bucket = catStats[cat];
        bucket.auditsCount += 1;

        const totalF = Number(r.total_facings);
        if (Number.isFinite(totalF) && totalF > 0) {
          const parsedCounts = parseBrandBreakdownCounts(r.brand_breakdown, cat);
          const ownSet = new Set(OWN_BRANDS_MAP[cat]);
          const hasBrandCounts = Object.keys(parsedCounts).length > 0;
          const ownF = hasBrandCounts
            ? Object.entries(parsedCounts).reduce((s, [b, cnt]) => s + (ownSet.has(b) ? cnt : 0), 0)
            : Math.round(((Number(r.sos_actual_pct ?? r.share_of_shelf ?? 0) || 0) / 100) * totalF);
          sumOwnFacings += ownF;
          sumTotalFacings += totalF;
          bucket.sumOwnFacings += ownF;
          bucket.sumTotalFacings += totalF;
        }

        const hasPg =
          Boolean(String(r.planogram_id || '').trim()) &&
          String(r.compliance_status || '').toUpperCase() !== 'NO_PLANOGRAM' &&
          r.overall_score !== '' &&
          r.overall_score !== null &&
          Number.isFinite(Number(r.overall_score));
        if (hasPg) {
          const score = Number(r.overall_score);
          scoredPlanogramValues.push(score);
          bucket.pgScores.push(score);
        }

        const key = `${String(r.visit_id || '').trim()}|${cat.toLowerCase()}`;
        const stMatch = storeByVisitCat.get(key);
        const mkMatch = marketByVisitCat.get(key);
        const hasExplicitOosCol =
          r.oos_sku_count !== '' && r.oos_sku_count !== null && Number.isFinite(Number(r.oos_sku_count));
        if (hasExplicitOosCol || stMatch || mkMatch) {
          oosEvaluatedAudits += 1;
          bucket.oosEvaluatedCount += 1;
          const rowOos = hasExplicitOosCol
            ? Number(r.oos_sku_count)
            : String(stMatch?.oos_found || '').toLowerCase() === 'yes' ||
              (mkMatch?.oos_skus && String(mkMatch.oos_skus).trim().toLowerCase() !== 'none')
            ? 1
            : 0;
          oosEventsTotal += rowOos;
          bucket.oosCount += rowOos;
        }
      }

      // Focus SKU adherence (per canonical own brand from planogram_compliance)
      const focusSkuAgg = new Map<
        string,
        { category: string; brand: string; planned: number; actual: number; matched: number; rows: number }
      >();
      for (const row of pgRows) {
        const cat = normalizeKpiCategory(row.category);
        if (!cat) continue;
        const brand = normalizeKpiBrandKey(String(row.brand || ''), cat);
        if (!OWN_BRANDS_MAP[cat].includes(brand)) continue;
        const planned = Math.max(0, Number(row.planned_faces) || 0);
        const actual = Math.max(0, Number(row.actual_faces) || 0);
        const key = `${cat}|${brand}`;
        const cur = focusSkuAgg.get(key) || { category: cat, brand, planned: 0, actual: 0, matched: 0, rows: 0 };
        cur.planned += planned;
        cur.actual += actual;
        cur.matched += Math.min(actual, planned);
        cur.rows += 1;
        focusSkuAgg.set(key, cur);
      }

      const focusSkuPerformance = Array.from(focusSkuAgg.values()).map((item) => ({
        category: item.category,
        brand: item.brand,
        plannedFacings: item.planned,
        actualFacings: item.actual,
        matchedFacings: item.matched,
        adherencePct: item.planned > 0 ? Number(((item.matched / item.planned) * 100).toFixed(1)) : null
      }));

      // PJP Adherence % against live PJP_Schedule (only up to today/untilDate)
      let pjpAdherencePct: number | null = null;
      let pjpPlannedStops = 0;
      let pjpCompletedStops = 0;
      if (Array.isArray(cachedPjpPayload?.scheduleRows) && cachedPjpPayload.scheduleRows.length > 0) {
        const effectiveEnd = untilDate <= todayIso ? untilDate : todayIso;
        const scheduledRows = cachedPjpPayload.scheduleRows.filter((sr: any) => {
          const rawD = String(sr?.date || '').trim();
          if (!/^\d{4}-\d{2}-\d{2}$/.test(rawD)) return false;
          if (rawD < sinceDate || rawD > effectiveEnd) return false;
          if (scope.rep_id || scope.rep_name) {
            return matchesSessionIdentity(
              { ...session, repId: scope.rep_id || session.repId, name: scope.rep_name || session.name },
              sr?.executive,
              sr?.repId
            );
          }
          return true;
        });
        pjpPlannedStops = scheduledRows.length;
        if (pjpPlannedStops > 0) {
          const completedKeys = new Set<string>();
          for (const v of visits) {
            const st = String(v.visit_status || (v.categories_completed ? 'completed' : '')).toLowerCase();
            if (st === 'completed' || st === 'partial') {
              const sap = cleanSapString(v.sap_code || '');
              const dStr = String(v.date || '').trim();
              if (sap && dStr) completedKeys.add(`${sap}|${dStr}`);
            }
          }
          for (const a of audits) {
            const sap = cleanSapString(a.outlet_code || '');
            const dStr = String(a.date || '').trim();
            if (sap && dStr) completedKeys.add(`${sap}|${dStr}`);
          }
          pjpCompletedStops = scheduledRows.filter((sr: any) =>
            completedKeys.has(`${cleanSapString(sr.sapCode || '')}|${String(sr.date || '').trim()}`)
          ).length;
          pjpAdherencePct = Number(((pjpCompletedStops / pjpPlannedStops) * 100).toFixed(1));
        }
      }

      // Commercial Sales (strictly from real sales_intel rows; never fabricated)
      let salesMton: number | null = null;
      let salesOrderCount: number | null = null;
      if (salesRows.length > 0) {
        salesMton = Number(
          salesRows
            .reduce(
              (s, row) =>
                s +
                (String(row.order_received || '').toLowerCase() === 'yes' && Number.isFinite(Number(row.order_mton))
                  ? Number(row.order_mton)
                  : 0),
              0
            )
            .toFixed(2)
        );
        salesOrderCount = salesRows.filter((r) => String(r.order_received || '').toLowerCase() === 'yes').length;
      }

      return res.json({
        ok: true,
        source: perfRes.fromCache ? 'digest_cache' : 'sheets_v2',
        period: { sinceDate, untilDate },
        scope: { role: scope.scopeRole, repId: scope.rep_id || 'all', repName: scope.rep_name || 'All Executives' },
        syncDigest: d.sync_digest || null,
        kpis: {
          visitsCompleted: visits.length,
          auditsCompleted: audits.length,
          shareOfShelfPct:
            sumTotalFacings > 0 ? Number(((sumOwnFacings / sumTotalFacings) * 100).toFixed(1)) : null,
          ownFacingsTotal: sumTotalFacings > 0 ? sumOwnFacings : null,
          totalFacings: sumTotalFacings > 0 ? sumTotalFacings : null,
          planogramCompliancePct:
            scoredPlanogramValues.length > 0
              ? Number(
                  (scoredPlanogramValues.reduce((a, b) => a + b, 0) / scoredPlanogramValues.length).toFixed(1)
                )
              : null,
          planogramScoredAuditsCount: scoredPlanogramValues.length,
          oosEventsCount: oosEvaluatedAudits > 0 ? oosEventsTotal : null,
          oosEvaluatedAuditsCount: oosEvaluatedAudits,
          oosRatePct:
            oosEvaluatedAudits > 0
              ? Number(
                  ((audits.filter((a) => Number(a.oos_sku_count) > 0).length / oosEvaluatedAudits) * 100).toFixed(1)
                )
              : null,
          pjpAdherencePct,
          pjpPlannedStops,
          pjpCompletedStops,
          salesMton,
          salesOrderCount
        },
        categoryBreakdown: Object.values(catStats).map((c) => ({
          category: c.category,
          auditsCount: c.auditsCount,
          shareOfShelfPct:
            c.sumTotalFacings > 0
              ? Number(((c.sumOwnFacings / c.sumTotalFacings) * 100).toFixed(1))
              : null,
          planogramCompliancePct:
            c.pgScores.length > 0
              ? Number((c.pgScores.reduce((a, b) => a + b, 0) / c.pgScores.length).toFixed(1))
              : null,
          oosEventsCount: c.oosEvaluatedCount > 0 ? c.oosCount : null
        })),
        focusSkuPerformance
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || 'Failed to compute performance summary' });
    }
  });

  // 6. Protected Migration & Historical Backfill Runner (Supervisor or ADMIN_CONFIG_SECRET)
  app.post('/api/migration/backfill', async (req, res) => {
    const isAdminHeader = isAuthorizedAdminConfigRequest(req);
    if (!isAdminHeader) {
      const { token } = extractTokenFromRequest(req);
      const session = verifySessionToken(token);
      if (!session || !isServerSupervisorRole(session.role)) {
        return res.status(403).json({
          ok: false,
          error: 'Forbidden: supervisor session or admin config token required to run backfill'
        });
      }
    }

    try {
      const repMap: Record<string, string> = {};
      const outletMap: Record<string, string> = {};
      const pool = cachedPjpPayload?.executives || cachedExecutivesDirectory?.executives || [];
      for (const e of pool) {
        if (e?.name && e?.repId) repMap[String(e.name).toLowerCase()] = String(e.repId);
      }
      if (Array.isArray(cachedPjpPayload?.customerMaster)) {
        for (const cm of cachedPjpPayload.customerMaster) {
          if (cm?.custName && cm?.sapCode) outletMap[String(cm.custName).toLowerCase()] = String(cm.sapCode);
        }
      }

      const resMig = await callSheetsV2ReadAction(
        'run_migration_backfill',
        {
          dry_run: Boolean(req.body?.dryRun ?? req.body?.dry_run),
          create_backup: req.body?.createBackup !== false && req.body?.create_backup !== false,
          rep_map: repMap,
          outlet_map: outletMap
        },
        60000
      );

      if (!resMig.ok) {
        return res.status(resMig.status).json({ ok: false, error: resMig.message });
      }
      invalidateServerAuditCaches();
      return res.json(resMig.data);
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || 'Migration backfill failed' });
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
          if (
            remote &&
            (remote.rep_id || remote.rep_name || remote.rep) &&
            !isVisionJobOwnedBySession(session, remote)
          ) {
            return {
              httpStatus: 403,
              body: {
                ok: false,
                error: 'Forbidden: audit job belongs to another executive'
              }
            };
          }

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
          if (!isVisionJobOwnedBySession(session, existing)) {
            return {
              httpStatus: 403,
              body: {
                ok: false,
                error: 'Forbidden: audit job belongs to another executive'
              }
            };
          }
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
        if (allowLocalVisionJobStore) {
          const existingLocal = readLocalVisionJobs()[auditId];
          if (existingLocal && !isVisionJobOwnedBySession(session, existingLocal)) {
            return {
              httpStatus: 403,
              body: { ok: false, error: 'Forbidden: audit job belongs to another executive' }
            };
          }
        }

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
          if (
            remote &&
            (remote.rep_id || remote.rep_name || remote.rep) &&
            !isVisionJobOwnedBySession(session, remote)
          ) {
            return {
              httpStatus: 403,
              body: { ok: false, error: 'Forbidden: audit job belongs to another executive' }
            };
          }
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
        if (existing && !isVisionJobOwnedBySession(session, existing)) {
          return {
            httpStatus: 403,
            body: { ok: false, error: 'Forbidden: audit job belongs to another executive' }
          };
        }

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
      const session = req.authSession!;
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
        if (!isVisionJobOwnedBySession(session, remote)) {
          return res.status(403).json({
            ok: false,
            error: 'Forbidden: audit job belongs to another executive'
          });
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
      if (!isVisionJobOwnedBySession(session, local)) {
        return res.status(403).json({
          ok: false,
          error: 'Forbidden: audit job belongs to another executive'
        });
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
      const errorMessage = escapeSheetFormulaCell(
        sanitizeExternalText(
          body.error_message || body.errorMessage || (typeof body.error === 'string' ? body.error : body.error?.message) || '',
          500
        )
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

      logDiag('info', 'vision_job_callback_received', {
        audit_id: auditId,
        execution_id: executionId,
        callback_id: callbackId,
        status
      });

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
          invalidateServerAuditCaches();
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

  // Public Pre-Login Executive Selector Directory (strictly from authoritative Executives sheet; zero PINs/hashes)
  app.get('/api/auth/executives', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const result = await fetchAuthoritativeExecutives({ force: true });
    if (!result.ok) {
      return res.status(503).json({
        ok: false,
        status: 'unavailable',
        configured: result.configured,
        source: result.source,
        fetchedAt: result.fetchedAt,
        demoEnabled: isDemoLoginEnabled(),
        executives: [],
        error: result.error || 'Executives directory is currently unavailable.'
      });
    }
    return res.json({
      ok: true,
      status: result.status,
      configured: true,
      source: result.source,
      fetchedAt: result.fetchedAt,
      demoEnabled: isDemoLoginEnabled(),
      executives: stripExecutiveCredentials(result.executives)
    });
  });

  // Current Verified Session Inspection Route (validates HMAC token + authoritative Executives roster)
  app.get('/api/auth/session', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const cfg = getServerConfig();
    if (cfg.isProductionRuntime && !hasValidProductionSessionSecret()) {
      return res.status(503).json({
        ok: false,
        authenticated: false,
        profile: null,
        error: 'SESSION_SECRET is not configured for production authentication.'
      });
    }

    const { token } = extractTokenFromRequest(req);
    const session = verifySessionToken(token);
    if (!session) {
      return res.status(401).json({
        ok: false,
        authenticated: false,
        profile: null
      });
    }

    if (isExecutivesSheetConfigured(cfg) || cfg.isProductionRuntime) {
      const execRes = await fetchAuthoritativeExecutives({ force: true });
      if (!execRes.ok) {
        return res.status(503).json({
          ok: false,
          authenticated: false,
          profile: null,
          error: execRes.error || 'Authoritative executive roster verification unavailable.'
        });
      }
      const matched = execRes.executives.find(
        (e: any) => String(e?.username || '').trim().toLowerCase() === session.username.toLowerCase()
      );
      if (!matched) {
        clearSessionCookie(res, req);
        return res.status(401).json({
          ok: false,
          authenticated: false,
          profile: null,
          error: 'Executive account is no longer active in the Executives sheet.'
        });
      }
      const liveRole = String(matched.role || '').trim().toLowerCase();
      const sessionRole = String(session.role || '').trim().toLowerCase();
      const liveRepNorm = normalizeRepIdToken(matched.repId);
      const sessionRepNorm = normalizeRepIdToken(session.repId);
      if (
        liveRole !== sessionRole ||
        isServerSupervisorRole(matched.role) !== isServerSupervisorRole(session.role) ||
        liveRepNorm !== sessionRepNorm
      ) {
        clearSessionCookie(res, req);
        return res.status(401).json({
          ok: false,
          authenticated: false,
          profile: null,
          error: 'Executive role or Rep ID changed. Please sign in again.'
        });
      }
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
    const cfg = getServerConfig();
    if (cfg.isProductionRuntime && !hasValidProductionSessionSecret()) {
      return res.status(503).json({
        ok: false,
        success: false,
        error: 'SESSION_SECRET must be configured (>= 32 chars) in production.'
      });
    }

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

    if (useDemo && !isDemoLoginEnabled()) {
      return res.status(403).json({
        ok: false,
        success: false,
        error: 'Demo sign-in is disabled in production. Enter your 4-digit PIN.'
      });
    }

    if (!isExecutivesSheetConfigured(cfg)) {
      return res.status(503).json({
        ok: false,
        success: false,
        error: 'Executives Google Sheet is not configured on the server.'
      });
    }

    const execRes = await fetchAuthoritativeExecutives({ force: true });
    if (!execRes.ok) {
      return res.status(503).json({
        ok: false,
        success: false,
        error: execRes.error || 'Authoritative Executives sheet is unavailable. Please retry.'
      });
    }

    const matched = execRes.executives.find(
      (e: any) => String(e?.username || '').trim().toLowerCase() === cleanUser
    );

    if (!matched) {
      recordLoginFailure(clientIp, cleanUser || 'unknown');
      return res.status(401).json({ ok: false, success: false, error: 'Executive profile not found in Executives sheet' });
    }

    if (useDemo) {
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
    // 2) Live Executives Google Sheet PIN / scrypt hash
    // 3) PJP_DEFAULT_SECURITY_PIN strictly in local non-production dev when configured
    const envHash = getEnvConfiguredPinHash(matched.username);
    const sheetHash = matched.pinHash
      ? String(matched.pinHash)
      : (matched as any).pin
      ? normalizeToScryptHash(String((matched as any).pin), matched.username)
      : '';
    const envDefaultPin = !cfg.isProductionRuntime ? cfg.pjpDefaultSecurityPin : '';
    const defaultPinHash = envDefaultPin ? normalizeToScryptHash(envDefaultPin, matched.username) : '';

    const resolvedHash = envHash || sheetHash || defaultPinHash;
    if (!resolvedHash) {
      return res.status(401).json({
        ok: false,
        success: false,
        error: 'PIN credential is not configured for this executive.'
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

  // ───────────────────────────────────────────────────────────────────────────
  // MW-03: Live Product Master & Outlet Assortment Proxy (PJP Master Data Sheet)
  // ───────────────────────────────────────────────────────────────────────────
  let cachedProductMasterPayload: {
    products: any[];
    configured: boolean;
    status: 'live' | 'empty';
    source: string;
    sheetKey: string;
    fetchedAt: number;
  } | null = null;
  let cachedOutletAssortmentPayload: {
    assortment: any[];
    configured: boolean;
    status: 'live' | 'empty';
    source: string;
    sheetKey: string;
    fetchedAt: number;
  } | null = null;

  const parseCsvTableObjects = (csvText: string): Array<Record<string, string>> => {
    const cleanText = String(csvText || '').replace(/^\uFEFF/, '').trim();
    if (!cleanText || cleanText.startsWith('<!DOCTYPE') || cleanText.startsWith('<html') || cleanText.startsWith('<')) {
      return [];
    }
    const rawLines = cleanText.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (rawLines.length < 1) return [];
    const headers = parseCsvLineSafe(rawLines[0]).map((h) =>
      h.replace(/^"|"$/g, '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_')
    );
    if (headers.filter(Boolean).length === 0) return [];
    const rows: Array<Record<string, string>> = [];
    for (let i = 1; i < rawLines.length; i++) {
      const cols = parseCsvLineSafe(rawLines[i]);
      const obj: Record<string, string> = {};
      let hasAny = false;
      for (let c = 0; c < headers.length; c++) {
        const key = headers[c];
        if (!key) continue;
        const val = (cols[c] ?? '').replace(/^"|"$/g, '').trim();
        if (val) hasAny = true;
        obj[key] = val;
      }
      if (hasAny) rows.push(obj);
    }
    return rows;
  };

  const fetchPjpNamedSheetCsv = async (
    sheetName: string,
    explicitGid?: string
  ): Promise<{
    ok: boolean;
    configured: boolean;
    unconfiguredEnv?: boolean;
    text: string;
    headerLine: string;
    error?: string;
  }> => {
    const cfg = getServerConfig();
    const sheetId = cfg.pjpMasterSheetId;
    if (!sheetId) {
      return {
        ok: false,
        configured: false,
        unconfiguredEnv: true,
        text: '',
        headerLine: '',
        error: 'PJP_MASTER_SHEET_ID is not configured.'
      };
    }
    const gidStr = explicitGid !== undefined && explicitGid !== null ? String(explicitGid).trim() : '';
    const hasExplicitGid = gidStr !== '' && /^\d+$/.test(gidStr);
    const url = hasExplicitGid
      ? `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/export?format=csv&gid=${encodeURIComponent(
          gidStr
        )}`
      : `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(
          sheetName
        )}`;
    try {
      const resp = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(12000) });
      if (!resp.ok) {
        return {
          ok: false,
          configured: false,
          text: '',
          headerLine: '',
          error: `${sheetName} returned HTTP ${resp.status}.`
        };
      }
      const text = await resp.text();
      const trimmed = String(text || '').replace(/^\uFEFF/, '').trim();
      if (!trimmed || trimmed.startsWith('<')) {
        return {
          ok: false,
          configured: false,
          text: '',
          headerLine: '',
          error: `${sheetName} returned HTML/redirect instead of CSV.`
        };
      }
      const firstLine = trimmed.split(/\r?\n/)[0] || '';
      const lowerHeader = firstLine.toLowerCase();
      // GViz falls back to Sheet1 (Customer_Master) if the requested sheet name does not exist yet
      const isExpectedProductTab =
        sheetName === 'Product_Master'
          ? lowerHeader.includes('sku_code') && lowerHeader.includes('sap_item_code')
          : lowerHeader.includes('sku_code') && lowerHeader.includes('sap_code');
      if (!isExpectedProductTab) {
        return { ok: true, configured: false, text: '', headerLine: firstLine };
      }
      return { ok: true, configured: true, text, headerLine: firstLine };
    } catch (err: any) {
      return {
        ok: false,
        configured: false,
        text: '',
        headerLine: '',
        error: err?.message || `Unable to reach ${sheetName} Google Sheet.`
      };
    }
  };

  const parseBoolFlag = (raw: string | undefined, defaultVal = false): boolean => {
    const s = String(raw || '').trim().toLowerCase();
    if (!s) return defaultVal;
    return s === 'true' || s === 'yes' || s === '1' || s === 'y';
  };

  const normalizeProductCategory = (raw: string | undefined): 'Flour' | 'Edible Oil' | 'Pasta' => {
    const s = String(raw || '').trim().toLowerCase();
    if (s.includes('oil')) return 'Edible Oil';
    if (s.includes('pasta')) return 'Pasta';
    return 'Flour';
  };

  app.get('/api/products', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const cfg = getServerConfig();
    if (!cfg.pjpMasterSheetId) {
      cachedProductMasterPayload = null;
      return res.status(503).json({
        ok: false,
        status: 'unavailable',
        configured: false,
        source: 'unconfigured',
        products: [],
        error: 'PJP_MASTER_SHEET_ID is not configured.'
      });
    }

    const sheetKey = `${cfg.pjpMasterSheetId}:${cfg.pjpTabGids.productMaster}`;
    const forceRefresh = req.query.force === '1' || req.query.force === 'true';
    const categoryFilter = String(req.query.category || '').trim().toLowerCase();
    const cacheAgeMs =
      cachedProductMasterPayload && cachedProductMasterPayload.sheetKey === sheetKey
        ? Date.now() - cachedProductMasterPayload.fetchedAt
        : Infinity;

    const filterByCat = (list: any[]) =>
      categoryFilter && categoryFilter !== 'all'
        ? list.filter((p) => String(p.category || '').toLowerCase() === categoryFilter)
        : list;

    if (
      !forceRefresh &&
      cachedProductMasterPayload &&
      cachedProductMasterPayload.sheetKey === sheetKey &&
      cacheAgeMs < 5 * 60 * 1000
    ) {
      return res.json({
        ok: true,
        status: cachedProductMasterPayload.status,
        configured: cachedProductMasterPayload.configured,
        source: 'server_cache',
        fetchedAt: cachedProductMasterPayload.fetchedAt,
        products: filterByCat(cachedProductMasterPayload.products)
      });
    }

    const csvRes = await fetchPjpNamedSheetCsv(
      'Product_Master',
      cfg.pjpTabGids.productMaster || undefined
    );

    if (!csvRes.ok) {
      if (cachedProductMasterPayload && cachedProductMasterPayload.sheetKey === sheetKey) {
        return res.json({
          ok: true,
          status: 'stale_cache',
          configured: cachedProductMasterPayload.configured,
          source: 'stale_cache',
          warning: csvRes.error,
          fetchedAt: cachedProductMasterPayload.fetchedAt,
          products: filterByCat(cachedProductMasterPayload.products)
        });
      }
      return res.status(502).json({
        ok: false,
        status: 'unavailable',
        configured: false,
        source: 'unavailable',
        products: [],
        error: csvRes.error || 'Unable to reach PJP Master Data Google Sheet for Product_Master.'
      });
    }

    if (!csvRes.configured) {
      cachedProductMasterPayload = {
        products: [],
        configured: false,
        status: 'empty',
        source: 'pjp_master_unconfigured',
        sheetKey,
        fetchedAt: Date.now()
      };
      return res.json({
        ok: true,
        status: 'empty',
        configured: false,
        source: 'pjp_master_unconfigured',
        fetchedAt: cachedProductMasterPayload.fetchedAt,
        products: []
      });
    }

    const rawRows = parseCsvTableObjects(csvRes.text);
    const products = rawRows
      .filter((r) => Boolean(r.sku_code && r.sku_name))
      .map((r) => {
        const rawStatus = String(r.status || 'Active').trim().toLowerCase();
        const status =
          rawStatus === 'inactive'
            ? 'Inactive'
            : rawStatus === 'delisted'
            ? 'Delisted'
            : rawStatus === 'seasonal'
            ? 'Seasonal'
            : 'Active';
        const rawGranularity = String(r.detection_granularity || 'brand_level').trim().toLowerCase();
        const unitWeight = r.unit_weight_g && Number.isFinite(Number(r.unit_weight_g))
          ? Number(r.unit_weight_g)
          : null;
        return {
          skuCode: sanitizeExternalText(r.sku_code, 64),
          sapItemCode: sanitizeExternalText(r.sap_item_code, 64),
          barcode: sanitizeExternalText(r.barcode, 64),
          name: sanitizeExternalText(r.sku_name, 160),
          brand: sanitizeExternalText(r.brand, 80),
          brandColor: /^#[0-9a-fA-F]{3,8}$/.test(String(r.brand_color || '').trim())
            ? String(r.brand_color).trim()
            : '#0066FF',
          category: normalizeProductCategory(r.category),
          subCategory: r.sub_category ? sanitizeExternalText(r.sub_category, 80) : undefined,
          packSize: sanitizeExternalText(r.pack_size, 64),
          packagingConfig: sanitizeExternalText(r.packaging_config, 80),
          unitWeightG: unitWeight,
          focusSku: parseBoolFlag(r.focus_sku, false),
          oosTrackingEnabled: parseBoolFlag(r.oos_tracking_enabled, true),
          detectionGranularity: rawGranularity === 'sku_level' ? 'sku_level' : 'brand_level',
          status,
          packshotUrl: sanitizeExternalUrl(r.packshot_url, false) || undefined,
          description: sanitizeExternalText(r.description, 400),
          effectiveFrom: r.effective_from ? sanitizeExternalText(r.effective_from, 40) : undefined,
          updatedAt: r.updated_at ? sanitizeExternalText(r.updated_at, 40) : undefined
        };
      });

    const prodStatus: 'live' | 'empty' = products.length === 0 ? 'empty' : 'live';
    cachedProductMasterPayload = {
      products,
      configured: true,
      status: prodStatus,
      source: 'pjp_master_sheet',
      sheetKey,
      fetchedAt: Date.now()
    };

    return res.json({
      ok: true,
      status: prodStatus,
      configured: true,
      source: 'pjp_master_sheet',
      fetchedAt: cachedProductMasterPayload.fetchedAt,
      products: filterByCat(products)
    });
  });

  app.get('/api/products/assortment', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const cfg = getServerConfig();
    if (!cfg.pjpMasterSheetId) {
      cachedOutletAssortmentPayload = null;
      return res.status(503).json({
        ok: false,
        status: 'unavailable',
        configured: false,
        source: 'unconfigured',
        assortment: [],
        error: 'PJP_MASTER_SHEET_ID is not configured.'
      });
    }

    const sheetKey = `${cfg.pjpMasterSheetId}:${cfg.pjpTabGids.outletAssortment}`;
    const session = req.authSession!;
    const isSup = isServerSupervisorRole(session.role);
    const forceRefresh = req.query.force === '1' || req.query.force === 'true';
    const sapCodeParam = cleanSapString(String(req.query.sapCode || '')).toLowerCase();
    const cacheAgeMs =
      cachedOutletAssortmentPayload && cachedOutletAssortmentPayload.sheetKey === sheetKey
        ? Date.now() - cachedOutletAssortmentPayload.fetchedAt
        : Infinity;

    const scopeAssortment = (rows: any[]) => {
      let filtered = rows;
      if (sapCodeParam) {
        filtered = filtered.filter((r) => cleanSapString(r.sapCode).toLowerCase() === sapCodeParam);
      }
      if (!isSup && cachedPjpPayload && cachedPjpPayload.sheetKey?.startsWith(`${cfg.pjpMasterSheetId}:`)) {
        const myRep = String(session.repId || '').replace(/^#/, '').trim().toLowerCase();
        const myName = String(session.name || '').trim().toLowerCase();
        const allowedSaps = new Set<string>();
        for (const a of cachedPjpPayload.assignments || []) {
          const aRep = String(a?.repId || '').replace(/^#/, '').trim().toLowerCase();
          const aName = String(a?.executive || a?.repName || '').trim().toLowerCase();
          if ((myRep && aRep === myRep) || (myName && aName === myName)) {
            const s = cleanSapString(a?.sapCode || '').toLowerCase();
            if (s) allowedSaps.add(s);
          }
        }
        for (const sRow of cachedPjpPayload.scheduleRows || []) {
          const sRep = String(sRow?.repId || '').replace(/^#/, '').trim().toLowerCase();
          const sName = String(sRow?.executive || sRow?.repName || '').trim().toLowerCase();
          if ((myRep && sRep === myRep) || (myName && sName === myName)) {
            const s = cleanSapString(sRow?.sapCode || '').toLowerCase();
            if (s) allowedSaps.add(s);
          }
        }
        filtered = filtered.filter((r) => allowedSaps.has(cleanSapString(r.sapCode).toLowerCase()));
      }
      return filtered;
    };

    if (
      !forceRefresh &&
      cachedOutletAssortmentPayload &&
      cachedOutletAssortmentPayload.sheetKey === sheetKey &&
      cacheAgeMs < 5 * 60 * 1000
    ) {
      return res.json({
        ok: true,
        status: cachedOutletAssortmentPayload.status,
        configured: cachedOutletAssortmentPayload.configured,
        source: 'server_cache',
        fetchedAt: cachedOutletAssortmentPayload.fetchedAt,
        assortment: scopeAssortment(cachedOutletAssortmentPayload.assortment)
      });
    }

    const csvRes = await fetchPjpNamedSheetCsv(
      'Outlet_Assortment',
      cfg.pjpTabGids.outletAssortment || undefined
    );

    if (!csvRes.ok) {
      if (cachedOutletAssortmentPayload && cachedOutletAssortmentPayload.sheetKey === sheetKey) {
        return res.json({
          ok: true,
          status: 'stale_cache',
          configured: cachedOutletAssortmentPayload.configured,
          source: 'stale_cache',
          warning: csvRes.error,
          fetchedAt: cachedOutletAssortmentPayload.fetchedAt,
          assortment: scopeAssortment(cachedOutletAssortmentPayload.assortment)
        });
      }
      return res.status(502).json({
        ok: false,
        status: 'unavailable',
        configured: false,
        source: 'unavailable',
        assortment: [],
        error: csvRes.error || 'Unable to reach PJP Master Data Google Sheet for Outlet_Assortment.'
      });
    }

    if (!csvRes.configured) {
      cachedOutletAssortmentPayload = {
        assortment: [],
        configured: false,
        status: 'empty',
        source: 'pjp_master_unconfigured',
        sheetKey,
        fetchedAt: Date.now()
      };
      return res.json({
        ok: true,
        status: 'empty',
        configured: false,
        source: 'pjp_master_unconfigured',
        fetchedAt: cachedOutletAssortmentPayload.fetchedAt,
        assortment: []
      });
    }

    const rawRows = parseCsvTableObjects(csvRes.text);
    const assortment = rawRows
      .filter((r) => Boolean(r.sap_code && r.sku_code))
      .map((r, idx) => {
        const rawListing = String(r.listing_status || 'Listed').trim().toLowerCase();
        const listingStatus =
          rawListing === 'delisted'
            ? 'Delisted'
            : rawListing === 'seasonal'
            ? 'Seasonal'
            : rawListing === 'pending'
            ? 'Pending'
            : 'Listed';
        const targetFacings =
          r.target_facings && Number.isFinite(Number(r.target_facings))
            ? Number(r.target_facings)
            : null;
        const planogramRow =
          r.planogram_row && Number.isFinite(Number(r.planogram_row))
            ? Number(r.planogram_row)
            : null;
        return {
          assortmentId: sanitizeExternalText(
            r.assortment_id || `ASRT-${cleanSapString(r.sap_code)}-${r.sku_code}-${idx + 1}`,
            80
          ),
          sapCode: cleanSapString(r.sap_code),
          skuCode: sanitizeExternalText(r.sku_code, 64),
          mandatoryFlag: parseBoolFlag(r.mandatory_flag, false),
          focusSku: parseBoolFlag(r.focus_sku, false),
          targetFacings,
          planogramRow,
          listingStatus,
          effectiveFrom: r.effective_from ? sanitizeExternalText(r.effective_from, 40) : undefined,
          effectiveTo: r.effective_to ? sanitizeExternalText(r.effective_to, 40) : undefined,
          notes: r.notes ? sanitizeExternalText(r.notes, 300) : undefined,
          updatedAt: r.updated_at ? sanitizeExternalText(r.updated_at, 40) : undefined
        };
      });

    const assortStatus: 'live' | 'empty' = assortment.length === 0 ? 'empty' : 'live';
    cachedOutletAssortmentPayload = {
      assortment,
      configured: true,
      status: assortStatus,
      source: 'pjp_master_sheet',
      sheetKey,
      fetchedAt: Date.now()
    };

    return res.json({
      ok: true,
      status: assortStatus,
      configured: true,
      source: 'pjp_master_sheet',
      fetchedAt: cachedOutletAssortmentPayload.fetchedAt,
      assortment: scopeAssortment(assortment)
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // MW-04: Governed Planograms Proxy, Lifecycle Management & Short-TTL Cache
  // ───────────────────────────────────────────────────────────────────────────
  const PLANOGRAM_ALLOWED_TRANSITIONS: Record<string, string[]> = {
    draft: ['Approved'],
    approved: ['Scheduled', 'Active'],
    scheduled: ['Active'],
    active: ['Superseded'],
    superseded: []
  };

  const normalizePlanogramLifecycleStatus = (raw: unknown): string => {
    const s = String(raw || '').trim().toLowerCase();
    if (s === 'draft') return 'Draft';
    if (s === 'approved') return 'Approved';
    if (s === 'scheduled') return 'Scheduled';
    if (s === 'active') return 'Active';
    if (s === 'superseded' || s === 'archived' || s === 'inactive') return 'Superseded';
    return 'Active';
  };

  const sanitizePlanogramList = (list: any[]) =>
    list.map((p) => {
      if (!p || typeof p !== 'object') return p;
      return {
        ...p,
        planogram_id: sanitizeExternalText(p.planogram_id ?? p.id, 100),
        sap_code: cleanSapString(String(p.sap_code ?? p.sap ?? p.outlet_id ?? '')),
        cust_name: sanitizeExternalText(p.cust_name ?? p.custName ?? p.outlet_name, 200),
        category: sanitizeExternalText(p.category, 60),
        status: normalizePlanogramLifecycleStatus(p.status || 'Active'),
        notes: p.notes ? sanitizeExternalText(p.notes, 1000) : undefined,
        created_by: p.created_by || p.createdBy ? sanitizeExternalText(p.created_by || p.createdBy, 120) : undefined,
        updated_by: p.updated_by || p.updatedBy ? sanitizeExternalText(p.updated_by || p.updatedBy, 120) : undefined,
        approved_by: p.approved_by || p.approvedBy ? sanitizeExternalText(p.approved_by || p.approvedBy, 120) : undefined,
        approved_at: p.approved_at || p.approvedAt ? sanitizeExternalText(p.approved_at || p.approvedAt, 60) : undefined,
        effective_from: p.effective_from || p.effectiveFrom ? sanitizeExternalText(p.effective_from || p.effectiveFrom, 60) : undefined,
        effective_to: p.effective_to || p.effectiveTo ? sanitizeExternalText(p.effective_to || p.effectiveTo, 60) : undefined,
        superseded_at: p.superseded_at || p.supersededAt ? sanitizeExternalText(p.superseded_at || p.supersededAt, 60) : undefined,
        change_request_id: p.change_request_id || p.changeRequestId ? sanitizeExternalText(p.change_request_id || p.changeRequestId, 80) : undefined,
        image_original_url: sanitizeExternalUrl(p.image_original_url || p.imageOriginalUrl, false) || undefined,
        image_annotated_url: sanitizeExternalUrl(p.image_annotated_url || p.imageAnnotatedUrl, false) || undefined
      };
    });

  const getPlanogramGasEndpoint = () => getServerConfig().planogramsWebAppUrl;
  const getPlanogramApiKey = () => getServerConfig().planogramApiKey;

  const invalidatePlanogramCache = () => {
    cachedPlanogramsPayload = null;
    if (!isVercel) {
      try {
        if (fs.existsSync(PLANOGRAMS_CACHE_FILE)) fs.unlinkSync(PLANOGRAMS_CACHE_FILE);
      } catch {
        // non-fatal
      }
    }
  };

  app.get('/api/planograms', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const endpoint = getPlanogramGasEndpoint();
    if (!endpoint) {
      return res.status(503).json({
        ok: false,
        status: 'unavailable',
        configured: false,
        source: 'unconfigured',
        error: 'PLANOGRAMS_WEB_APP_URL is not configured on the server.',
        planograms: []
      });
    }

    const session = req.authSession!;
    const isSup = isServerSupervisorRole(session.role);
    const forceRefresh = req.query.force === '1' || req.query.force === 'true';
    const includeHistory =
      req.query.includeHistory === '1' ||
      req.query.includeHistory === 'true' ||
      req.query.include_history === '1';
    const sapFilter = cleanSapString(String(req.query.sapCode || '')).toLowerCase();
    const categoryFilter = String(req.query.category || '').trim().toLowerCase();
    const statusFilter = String(req.query.status || '').trim().toLowerCase();

    const filterPlanogramsForCaller = (list: any[]) => {
      const sanitized = sanitizePlanogramList(list);
      return sanitized.filter((p) => {
        const st = String(p.status || 'Active').toLowerCase();
        // Executives can read Active planograms and Superseded version history when explicitly requested; Draft/Approved/Scheduled are supervisor-only
        if (!isSup) {
          if (includeHistory) {
            if (st !== 'active' && st !== 'superseded') return false;
          } else if (st !== 'active') {
            return false;
          }
        } else {
          if (!includeHistory && !statusFilter && st !== 'active') return false;
        }
        if (statusFilter && st !== statusFilter) return false;
        if (sapFilter && cleanSapString(p.sap_code).toLowerCase() !== sapFilter) return false;
        if (categoryFilter && String(p.category || '').trim().toLowerCase() !== categoryFilter) {
          return false;
        }
        return true;
      });
    };

    const cacheAgeMs = cachedPlanogramsPayload ? Date.now() - cachedPlanogramsPayload.fetchedAt : Infinity;
    if (!forceRefresh && cachedPlanogramsPayload && cacheAgeMs < 5 * 60 * 1000) {
      const cachedStatus =
        cachedPlanogramsPayload.status ||
        (cachedPlanogramsPayload.planograms.length === 0 ? 'empty' : 'live');
      return res.json({
        ok: true,
        status: cachedStatus,
        source: 'server_cache',
        fetchedAt: cachedPlanogramsPayload.fetchedAt,
        planograms: filterPlanogramsForCaller(cachedPlanogramsPayload.planograms)
      });
    }

    let upstreamError = 'Unable to reach Planograms Apps Script endpoint.';
    try {
      const gasRes = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'planograms',
          api_key: getPlanogramApiKey(),
          include_history: true
        }),
        signal: AbortSignal.timeout(15000)
      });

      const rawText = await gasRes.text();
      if (!gasRes.ok) {
        upstreamError = `Planograms Apps Script returned HTTP ${gasRes.status}.`;
      } else if (!rawText || rawText.trim().startsWith('<')) {
        upstreamError = 'Planograms Apps Script returned HTML instead of JSON.';
      } else {
        let json: any = null;
        try {
          json = JSON.parse(rawText);
        } catch {
          json = null;
        }
        if (!json || typeof json !== 'object') {
          upstreamError = 'Planograms Apps Script returned malformed JSON.';
        } else if (json.ok === false) {
          upstreamError =
            typeof json.error === 'string' && json.error
              ? json.error
              : 'Upstream Planogram Apps Script rejected request.';
        } else if (!Array.isArray(json.planograms) && !Array.isArray(json)) {
          upstreamError = 'Planograms Apps Script response missing planograms array.';
        } else {
          const rawList = Array.isArray(json.planograms) ? json.planograms : json;
          const sanitizedList = sanitizePlanogramList(rawList);
          const nextStatus: 'live' | 'empty' = sanitizedList.length === 0 ? 'empty' : 'live';
          cachedPlanogramsPayload = {
            planograms: sanitizedList,
            fetchedAt: Date.now(),
            status: nextStatus
          };
          if (!isVercel) {
            try {
              fs.writeFileSync(PLANOGRAMS_CACHE_FILE, JSON.stringify(cachedPlanogramsPayload));
            } catch {
              // Non-fatal disk cache write failure
            }
          }
          return res.json({
            ok: true,
            status: nextStatus,
            source: 'live_gas',
            fetchedAt: cachedPlanogramsPayload.fetchedAt,
            planograms: filterPlanogramsForCaller(sanitizedList)
          });
        }
      }
    } catch (err: any) {
      upstreamError = err?.message || upstreamError;
      console.warn('[Planograms Proxy] Live fetch warning:', upstreamError);
    }

    if (cachedPlanogramsPayload) {
      return res.json({
        ok: true,
        status: 'stale_cache',
        source: 'stale_cache',
        warning: upstreamError,
        fetchedAt: cachedPlanogramsPayload.fetchedAt,
        planograms: filterPlanogramsForCaller(cachedPlanogramsPayload.planograms)
      });
    }

    return res.status(502).json({
      ok: false,
      status: 'unavailable',
      source: 'unavailable',
      error: upstreamError,
      fetchedAt: Date.now(),
      planograms: []
    });
  });

  app.post('/api/planograms', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = req.authSession!;
    if (!isServerSupervisorRole(session.role)) {
      return res.status(403).json({
        ok: false,
        error: 'Supervisor role is required to create or version planograms.'
      });
    }

    const endpoint = getPlanogramGasEndpoint();
    if (!endpoint) {
      return res.status(503).json({
        ok: false,
        error: 'PLANOGRAMS_WEB_APP_URL is not configured on the server.'
      });
    }

    const apiKey = getPlanogramApiKey();
    if (!apiKey) {
      return res.status(503).json({
        ok: false,
        error: 'PLANOGRAM_API_KEY is not configured on the server. Set PLANOGRAM_API_KEY before writing planograms.'
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const sapCode = cleanSapString(String(body.sap_code || body.sapCode || ''));
    const custName = sanitizeExternalText(body.cust_name || body.custName, 200);
    const category = sanitizeExternalText(body.category, 60);

    if (!sapCode || !custName || !category) {
      return res.status(400).json({
        ok: false,
        error: 'sap_code, cust_name, and category are required.'
      });
    }

    const bays = Array.isArray(body.bays_json) ? body.bays_json : Array.isArray(body.bays) ? body.bays : [];
    const brandTotals =
      body.brand_totals_json && typeof body.brand_totals_json === 'object' && !Array.isArray(body.brand_totals_json)
        ? body.brand_totals_json
        : {};
    const skuRequirements = Array.isArray(body.sku_requirements_json)
      ? body.sku_requirements_json
      : Array.isArray(body.skuRequirements)
      ? body.skuRequirements
      : [];

    const computedFaces = Object.values(brandTotals).reduce(
      (sum: number, val: any) => sum + (Number(val) || 0),
      0
    );
    const totalFaces = Number(body.total_faces ?? body.totalFaces) || computedFaces;
    const rowsFound =
      Number(body.rows_found ?? body.rowsFound) ||
      bays.reduce((max: number, b: any) => Math.max(max, Array.isArray(b?.rows) ? b.rows.length : 0), 0);

    const payload = {
      action: 'create_planogram',
      api_key: apiKey,
      actor: `${session.name} (${session.repId || session.username})`,
      planogram: {
        sap_code: sapCode,
        cust_name: custName,
        category,
        status: 'Draft',
        target_sos:
          body.target_sos !== undefined && body.target_sos !== null && String(body.target_sos).trim() !== ''
            ? Number(body.target_sos)
            : null,
        bays_json: bays,
        brand_totals_json: brandTotals,
        sku_requirements_json: skuRequirements,
        total_faces: totalFaces,
        rows_found: rowsFound,
        effective_from: sanitizeExternalText(body.effective_from || body.effectiveFrom, 40),
        effective_to: sanitizeExternalText(body.effective_to || body.effectiveTo, 40),
        change_request_id: sanitizeExternalText(body.change_request_id || body.changeRequestId, 80),
        notes: sanitizeExternalText(body.notes, 1000),
        image_annotated_url: sanitizeExternalUrl(body.image_annotated_url, false) || '',
        image_original_url: sanitizeExternalUrl(body.image_original_url, false) || '',
        created_by: `${session.name} (${session.repId || session.username})`
      }
    };

    try {
      const gasRes = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000)
      });
      const json = await gasRes.json().catch(() => null);
      if (!gasRes.ok || !json || json.ok !== true || !json.planogram) {
        return res.status(502).json({
          ok: false,
          error:
            (json && typeof json.error === 'string' && json.error) ||
            `Planogram Apps Script failed (HTTP ${gasRes.status}). Ensure MW-04 Code.gs is deployed with PLANOGRAM_API_KEY.`
        });
      }

      invalidatePlanogramCache();
      return res.status(201).json({
        ok: true,
        planogram: sanitizePlanogramList([json.planogram])[0]
      });
    } catch (err: any) {
      return res.status(502).json({
        ok: false,
        error: err?.message || 'Unable to reach Planogram Apps Script.'
      });
    }
  });

  app.patch('/api/planograms/:id/status', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = req.authSession!;
    if (!isServerSupervisorRole(session.role)) {
      return res.status(403).json({
        ok: false,
        error: 'Supervisor role is required to transition planogram lifecycle status.'
      });
    }

    const endpoint = getPlanogramGasEndpoint();
    if (!endpoint) {
      return res.status(503).json({
        ok: false,
        error: 'PLANOGRAMS_WEB_APP_URL is not configured on the server.'
      });
    }

    const apiKey = getPlanogramApiKey();
    if (!apiKey) {
      return res.status(503).json({
        ok: false,
        error: 'PLANOGRAM_API_KEY is not configured on the server.'
      });
    }

    const planogramId = sanitizeExternalText(req.params.id, 100);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const nextStatus = normalizePlanogramLifecycleStatus(body.nextStatus || body.next_status || body.status);
    const currentStatusRaw = String(body.currentStatus || body.current_status || '').trim().toLowerCase();
    const effectiveFrom = sanitizeExternalText(body.effectiveFrom || body.effective_from, 40);
    const effectiveTo = sanitizeExternalText(body.effectiveTo || body.effective_to, 40);
    const notes = body.notes !== undefined ? sanitizeExternalText(body.notes, 1000) : undefined;

    if (!planogramId) {
      return res.status(400).json({ ok: false, error: 'planogramId is required.' });
    }

    if (currentStatusRaw) {
      const allowed = PLANOGRAM_ALLOWED_TRANSITIONS[currentStatusRaw] || [];
      if (!allowed.includes(nextStatus)) {
        return res.status(400).json({
          ok: false,
          error: `Invalid lifecycle transition from ${currentStatusRaw} to ${nextStatus}.`
        });
      }
    }

    if (nextStatus === 'Scheduled' && !effectiveFrom) {
      return res.status(400).json({
        ok: false,
        error: 'effectiveFrom date is required when scheduling a planogram.'
      });
    }

    try {
      const gasRes = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'transition_status',
          api_key: apiKey,
          planogram_id: planogramId,
          next_status: nextStatus,
          actor: `${session.name} (${session.repId || session.username})`,
          effective_from: effectiveFrom || undefined,
          effective_to: effectiveTo || undefined,
          notes
        }),
        signal: AbortSignal.timeout(15000)
      });

      const json = await gasRes.json().catch(() => null);
      if (!gasRes.ok || !json || json.ok !== true || !json.planogram) {
        return res.status(502).json({
          ok: false,
          error:
            (json && typeof json.error === 'string' && json.error) ||
            `Planogram status transition failed (HTTP ${gasRes.status}).`
        });
      }

      invalidatePlanogramCache();
      return res.json({
        ok: true,
        planogram: sanitizePlanogramList([json.planogram])[0],
        supersededIds: Array.isArray(json.supersededIds) ? json.supersededIds : []
      });
    } catch (err: any) {
      return res.status(502).json({
        ok: false,
        error: err?.message || 'Unable to reach Planogram Apps Script.'
      });
    }
  });

  // Live 4-Tab MT PJP & GeoIntel Google Sheet Proxy + Optional Sheet 2 Sync
  // Protected by requireAuth + role-based executive/supervisor scoping (never returns PINs or hashes)
  app.get('/api/pjp/live', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const cfg = getServerConfig();
    const sheetKey = [
      cfg.pjpMasterSheetId,
      cfg.pjpTabGids.customerMaster,
      cfg.pjpTabGids.executiveAssignments,
      cfg.pjpTabGids.pjpSchedule,
      cfg.pjpTabGids.executives
    ].join(':');

    if (!isPjpCoreConfigured(cfg)) {
      cachedPjpPayload = null;
      return res.status(503).json({
        ok: false,
        status: 'unavailable',
        configured: false,
        source: 'unconfigured',
        error:
          'PJP Master Google Sheet environment variables (PJP_MASTER_SHEET_ID and PJP_GID_CUSTOMER_MASTER, PJP_GID_ASSIGNMENTS, PJP_GID_SCHEDULE, PJP_GID_EXECUTIVES) are not configured.',
        customerMaster: [],
        assignments: [],
        scheduleRows: [],
        executives: [],
        visits: [],
        masterOutlets: [],
        sheet2Visits: [],
        sheet2Audits: []
      });
    }

    const session = req.authSession!;
    const canViewAllTeamData = isServerSupervisorRole(session.role);
    const forceRefresh = req.query.force === '1' || req.query.force === 'true';
    const cacheAgeMs =
      cachedPjpPayload && cachedPjpPayload.sheetKey === sheetKey
        ? Date.now() - cachedPjpPayload.fetchedAt
        : Infinity;

    const mapV2ToSheet2Reconciliation = (
      rawVisits: any[],
      rawAudits: any[],
      customerMaster: any[],
      executives: any[]
    ): { sheet2Visits: any[]; sheet2Audits: any[] } => {
      const sheet2Visits: any[] = [];
      const sheet2Audits: any[] = [];

      const outletNameToSap = new Map<string, string>();
      for (const cm of customerMaster) {
        if (cm?.custName && cm?.sapCode) {
          outletNameToSap.set(String(cm.custName).trim().toLowerCase(), String(cm.sapCode));
        }
      }
      const repNameToId = new Map<string, string>();
      for (const ex of executives) {
        if (ex?.name && ex?.repId) {
          repNameToId.set(String(ex.name).trim().toLowerCase(), String(ex.repId).replace(/^#/, ''));
        }
      }

      for (const v of rawVisits) {
        const sapCode =
          cleanSapString(v.sap_code || '') ||
          outletNameToSap.get(String(v.outlet || '').trim().toLowerCase()) ||
          '';
        if (!sapCode) continue;
        const resolvedRepId =
          cleanSapString(v.rep_id || '').replace(/^#/, '') ||
          repNameToId.get(String(v.rep || '').trim().toLowerCase()) ||
          '';
        sheet2Visits.push({
          visitId: sanitizeExternalText(v.visit_id || '', 120),
          date: sanitizeExternalText(v.date || '', 20),
          sapCode,
          repId: resolvedRepId,
          rep: sanitizeExternalText(v.rep || '', 120),
          visitStatus:
            sanitizeExternalText(v.visit_status || '', 30).toLowerCase() ||
            (String(v.categories_completed || '').trim() ? 'completed' : 'partial')
        });
      }

      for (const a of rawAudits) {
        const sapCode =
          cleanSapString(a.outlet_code || a.sap_code || '') ||
          outletNameToSap.get(String(a.outlet_name || '').trim().toLowerCase()) ||
          '';
        if (!sapCode) continue;
        sheet2Audits.push({
          auditId: sanitizeExternalText(a.audit_id || a.row_key || '', 160),
          visitId: sanitizeExternalText(a.visit_id || '', 120),
          date: sanitizeExternalText(a.date || '', 20),
          sapCode,
          repId: cleanSapString(a.rep_id || '').replace(/^#/, ''),
          category: sanitizeExternalText(a.category || '', 60),
          shareOfShelfPct: Number(a.sos_actual_pct ?? a.share_of_shelf) || 0,
          planogramCompliancePct:
            a.overall_score !== '' && a.overall_score !== null && Number.isFinite(Number(a.overall_score))
              ? Number(a.overall_score)
              : null,
          oosSkuCount:
            a.oos_sku_count !== '' && a.oos_sku_count !== null && Number.isFinite(Number(a.oos_sku_count))
              ? Number(a.oos_sku_count)
              : 0,
          needsReview: String(a.needs_review || '').toLowerCase() === 'yes',
          issuesSummary: sanitizeExternalText(a.discrepancy_log || '', 300)
        });
      }
      return { sheet2Visits, sheet2Audits };
    };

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
      cachedPjpPayload.sheetKey === sheetKey &&
      cacheAgeMs < 5 * 60 * 1000
    ) {
      if (useSheetsV2 && sheetsV2Url && sheetsV2ApiKey) {
        const latestDigest = await fetchLatestSyncDigest(false);
        const needsS2Refresh =
          !cachedPjpPayload.sheet2DigestVersion ||
          (latestDigest?.version && latestDigest.version !== cachedPjpPayload.sheet2DigestVersion);
        if (needsS2Refresh) {
          const v2Refreshed = await querySheetsV2WithDigestCache(
            `pjp_s2|${getQatarDateDaysAgoIso(DEFAULT_AUDIT_HISTORY_DAYS)}|${getQatarTodayIso()}`,
            'query_audit_history',
            {
              since_date: getQatarDateDaysAgoIso(DEFAULT_AUDIT_HISTORY_DAYS),
              until_date: getQatarTodayIso(),
              limit: 250,
              cursor: 0,
              include_intel: false
            },
            false
          );
          if (v2Refreshed.ok) {
            const mapped = mapV2ToSheet2Reconciliation(
              Array.isArray(v2Refreshed.data?.visits) ? v2Refreshed.data.visits : [],
              Array.isArray(v2Refreshed.data?.category_audits) ? v2Refreshed.data.category_audits : [],
              cachedPjpPayload.customerMaster || [],
              cachedPjpPayload.executives || []
            );
            cachedPjpPayload = {
              ...cachedPjpPayload,
              sheet2Visits: mapped.sheet2Visits,
              sheet2Audits: mapped.sheet2Audits,
              sheet2DigestVersion: String(
                v2Refreshed.data?.sync_digest?.version || latestDigest?.version || Date.now()
              )
            };
          }
        }
      }
      const cachedStatus =
        cachedPjpPayload.status ||
        ((cachedPjpPayload.customerMaster?.length || 0) === 0 &&
        (cachedPjpPayload.scheduleRows?.length || 0) === 0 &&
        (cachedPjpPayload.assignments?.length || 0) === 0
          ? 'empty'
          : 'live');
      return res.json({
        ok: true,
        status: cachedStatus,
        source: 'server_cache',
        fetchedAt: cachedPjpPayload.fetchedAt,
        ...buildScopedPjpPayload(cachedPjpPayload)
      });
    }

    const fetchSheetCsvResult = async (
      url: string,
      label: string
    ): Promise<{ ok: true; text: string } | { ok: false; error: string }> => {
      try {
        const r = await fetch(url, {
          redirect: 'follow',
          signal: AbortSignal.timeout(12000)
        });
        if (!r.ok) {
          return { ok: false, error: `${label} returned HTTP ${r.status}.` };
        }
        const text = await r.text();
        if (!text || !text.trim()) {
          return { ok: false, error: `${label} returned an empty response.` };
        }
        if (text.trim().startsWith('<')) {
          return { ok: false, error: `${label} returned HTML/redirect instead of CSV.` };
        }
        return { ok: true, text };
      } catch (err: any) {
        return { ok: false, error: err?.message || `Failed to fetch ${label} tab.` };
      }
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

    let failureReason = '';
    try {
      const s1Base = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(
        cfg.pjpMasterSheetId
      )}/export?format=csv&gid=`;

      const [cmRes, assignRes, schedRes, execRes, v2HistoryRes] = await Promise.all([
        fetchSheetCsvResult(`${s1Base}${encodeURIComponent(cfg.pjpTabGids.customerMaster)}`, 'Customer_Master'),
        fetchSheetCsvResult(`${s1Base}${encodeURIComponent(cfg.pjpTabGids.executiveAssignments)}`, 'Executive_Assignments'),
        fetchSheetCsvResult(`${s1Base}${encodeURIComponent(cfg.pjpTabGids.pjpSchedule)}`, 'PJP_Schedule'),
        fetchSheetCsvResult(`${s1Base}${encodeURIComponent(cfg.pjpTabGids.executives)}`, 'Executives'),
        querySheetsV2WithDigestCache(
          `pjp_s2|${getQatarDateDaysAgoIso(DEFAULT_AUDIT_HISTORY_DAYS)}|${getQatarTodayIso()}`,
          'query_audit_history',
          {
            since_date: getQatarDateDaysAgoIso(DEFAULT_AUDIT_HISTORY_DAYS),
            until_date: getQatarTodayIso(),
            limit: 250,
            cursor: 0,
            include_intel: false
          },
          forceRefresh
        )
      ]);

      const cmTable = cmRes.ok
        ? parseCsvTableStrict(cmRes.text, 'customer_master')
        : { ok: false as const, error: cmRes.error };
      const assignTable = assignRes.ok
        ? parseCsvTableStrict(assignRes.text, 'assignments')
        : { ok: false as const, error: assignRes.error };
      const schedTable = schedRes.ok
        ? parseCsvTableStrict(schedRes.text, 'schedule')
        : { ok: false as const, error: schedRes.error };
      const exParsed = execRes.ok
        ? parseExecutivesCsvStrict(execRes.text)
        : { ok: false as const, error: execRes.error };

      if (!cmTable.ok || !assignTable.ok || !schedTable.ok || !exParsed.ok) {
        failureReason =
          (!cmTable.ok && cmTable.error) ||
          (!exParsed.ok && exParsed.error) ||
          (!assignTable.ok && assignTable.error) ||
          (!schedTable.ok && schedTable.error) ||
          'Upstream PJP Google Sheet validation failed.';
      } else {
        // 1. Parse Customer_Master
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
            account: (cols[cmAcctIdx] || '').trim(),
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

        // 2. Authoritative Executives
        const executives = exParsed.executives;
        cachedExecutivesDirectory = {
          executives,
          fetchedAt: Date.now(),
          sheetKey: `${cfg.pjpMasterSheetId}:${cfg.pjpTabGids.executives}`
        };

        // 3. Parse Executive_Assignments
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

        // 6. Populate Sheet 2 reconciliation arrays strictly from authoritative Google Sheets V2
        let sheet2Visits: any[] = [];
        let sheet2Audits: any[] = [];
        let sheet2DigestVersion = '';
        if (v2HistoryRes && v2HistoryRes.ok) {
          const mapped = mapV2ToSheet2Reconciliation(
            Array.isArray(v2HistoryRes.data?.visits) ? v2HistoryRes.data.visits : [],
            Array.isArray(v2HistoryRes.data?.category_audits) ? v2HistoryRes.data.category_audits : [],
            customerMaster,
            executives
          );
          sheet2Visits = mapped.sheet2Visits;
          sheet2Audits = mapped.sheet2Audits;
          sheet2DigestVersion = String(v2HistoryRes.data?.sync_digest?.version || latestDigestCache?.version || '');
        }

        const isEmptyDataset =
          customerMaster.length === 0 &&
          assignments.length === 0 &&
          scheduleRows.length === 0;
        const pjpStatus: 'live' | 'empty' = isEmptyDataset ? 'empty' : 'live';

        // Always overwrite cache cleanly — a valid empty sheet clears stale cached rows
        cachedPjpPayload = {
          customerMaster,
          assignments,
          scheduleRows,
          executives,
          visits,
          masterOutlets,
          sheet2Visits,
          sheet2Audits,
          sheet2DigestVersion,
          sheetKey,
          status: pjpStatus,
          fetchedAt: Date.now()
        };
        if (!isVercel) {
          try {
            fs.writeFileSync(PJP_CACHE_FILE, JSON.stringify(cachedPjpPayload));
          } catch {
            // Non-fatal disk cache write failure
          }
        }

        return res.json({
          ok: true,
          status: pjpStatus,
          source: 'live_sheet',
          fetchedAt: cachedPjpPayload.fetchedAt,
          ...buildScopedPjpPayload(cachedPjpPayload)
        });
      }
    } catch (err: any) {
      failureReason = err?.message || 'Live 4-tab CSV fetch failed.';
      console.warn('[PJP Live Proxy] Live 4-tab CSV fetch warning:', failureReason);
    }

    if (cachedPjpPayload && cachedPjpPayload.sheetKey === sheetKey) {
      return res.json({
        ok: true,
        status: 'stale_cache',
        source: 'stale_cache',
        warning: failureReason,
        fetchedAt: cachedPjpPayload.fetchedAt,
        ...buildScopedPjpPayload(cachedPjpPayload)
      });
    }

    return res.status(503).json({
      ok: false,
      status: 'unavailable',
      source: 'unavailable',
      error: failureReason || 'Unable to reach PJP Master Data Google Sheet.',
      fetchedAt: Date.now(),
      customerMaster: [],
      assignments: [],
      scheduleRows: [],
      executives: [],
      visits: [],
      masterOutlets: [],
      sheet2Visits: [],
      sheet2Audits: []
    });
  });

  // Master PJP Info Schema Route (Authenticated)
  app.get('/api/pjp/info', requireAuth, (_req, res) => {
    const cfg = getServerConfig();
    if (!cfg.pjpMasterSheetId) {
      return res.status(503).json({
        success: false,
        error: 'PJP_MASTER_SHEET_ID is not configured.'
      });
    }
    const execCount =
      cachedPjpPayload?.executives?.length ?? cachedExecutivesDirectory?.executives?.length ?? 0;
    return res.json({
      success: true,
      pjpSpreadsheetId: cfg.pjpMasterSheetId,
      pjpSpreadsheetUrl: cfg.pjpMasterSheetUrl,
      auditSpreadsheetUrl: cfg.auditSpreadsheetUrl || '',
      driveFolderUrl: cfg.auditDriveFolderUrl || '',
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
      executivesCount: execCount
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
  // MW-01: FIELD REQUESTS MANAGEMENT (Authoritative Google Sheets V2 + Drive)
  // =========================================================================

  const APPROVED_REQUEST_TYPES = new Set([
    'Manager Visit',
    'Planogram Change',
    'PJP Modification',
    'POSM Requirement',
    'Outlet Information Correction',
    'Technical Support',
    'Other'
  ]);

  const APPROVED_REQUEST_PRIORITIES = new Set(['Normal', 'High', 'Urgent']);

  const APPROVED_REQUEST_TARGET_STATUSES = new Set([
    'Approved',
    'Rejected',
    'Completed',
    'Cancelled'
  ]);

  const REQUEST_ATTACHMENT_ALLOWED_MIMES = new Set([
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp',
    'image/gif'
  ]);

  const MAX_REQUEST_ATTACHMENT_BYTES = 5 * 1024 * 1024; // 5 MB decoded

  const validateRequestAttachmentImage = (
    rawDataUrl: unknown
  ):
    | { ok: true; mimeType: string; base64Data: string; byteLength: number }
    | { ok: false; status: number; error: string } => {
    if (typeof rawDataUrl !== 'string' || !rawDataUrl.trim()) {
      return { ok: false, status: 400, error: 'Invalid attachment payload' };
    }
    const trimmed = rawDataUrl.trim();
    const match = trimmed.match(/^data:([^;]+);base64,([A-Za-z0-9+/=\s]+)$/i);
    if (!match) {
      return {
        ok: false,
        status: 400,
        error: 'Attachment must be a valid base64-encoded image data URL (JPEG, PNG, WebP, or GIF).'
      };
    }

    const declaredMime = match[1].trim().toLowerCase();
    if (!REQUEST_ATTACHMENT_ALLOWED_MIMES.has(declaredMime)) {
      return {
        ok: false,
        status: 400,
        error: 'Unsupported attachment image type. Allowed formats: JPEG, PNG, WebP, GIF.'
      };
    }

    const cleanedBase64 = match[2].replace(/\s+/g, '');
    if (!cleanedBase64 || cleanedBase64.length > 7_000_000) {
      return {
        ok: false,
        status: 413,
        error: 'Attachment exceeds the 5 MB maximum file size limit.'
      };
    }

    const buf = Buffer.from(cleanedBase64, 'base64');
    if (buf.length === 0) {
      return { ok: false, status: 400, error: 'Attachment image data is empty.' };
    }
    if (buf.length > MAX_REQUEST_ATTACHMENT_BYTES) {
      return {
        ok: false,
        status: 413,
        error: 'Decoded attachment exceeds the 5 MB maximum file size limit.'
      };
    }

    // Verify binary magic bytes match an allowed image format
    const isJpeg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isPng =
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a;
    const isGif =
      buf.length >= 6 &&
      buf[0] === 0x47 &&
      buf[1] === 0x49 &&
      buf[2] === 0x46 &&
      buf[3] === 0x38 &&
      (buf[4] === 0x37 || buf[4] === 0x39) &&
      buf[5] === 0x61;
    const isWebp =
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP';

    if (!isJpeg && !isPng && !isGif && !isWebp) {
      return {
        ok: false,
        status: 400,
        error: 'Attachment file signature does not match a valid JPEG, PNG, WebP, or GIF image.'
      };
    }

    const canonicalMime = isPng
      ? 'image/png'
      : isWebp
      ? 'image/webp'
      : isGif
      ? 'image/gif'
      : 'image/jpeg';

    return {
      ok: true,
      mimeType: canonicalMime,
      base64Data: cleanedBase64,
      byteLength: buf.length
    };
  };

  const callSheetsV2RequestsAction = async (
    action: string,
    payload: Record<string, any> = {},
    timeoutMs = 25000
  ): Promise<
    | { ok: true; data: any }
    | {
        ok: false;
        status: number;
        retryable: boolean;
        conflict?: boolean;
        data?: any;
        error: string;
      }
  > => {
    const allowedScriptHosts = [
      'script.google.com',
      'script.googleusercontent.com',
      extractHostnameSafe(sheetsV2Url),
      extractHostnameSafe(runtimeAppsScriptUrl)
    ].filter(Boolean);

    if (!useSheetsV2 || !sheetsV2Url || !sheetsV2ApiKey) {
      return {
        ok: false,
        status: 503,
        retryable: true,
        error:
          'Google Sheets V2 backend (USE_SHEETS_V2, SHEETS_V2_URL, SHEETS_V2_API_KEY) is not configured.'
      };
    }

    if (!isAllowedProxyTarget(sheetsV2Url, allowedScriptHosts)) {
      return {
        ok: false,
        status: 403,
        retryable: false,
        error: 'Disallowed Google Sheets V2 target host.'
      };
    }

    try {
      const response = await fetch(sheetsV2Url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: sheetsV2ApiKey,
          action,
          ...payload
        }),
        signal: AbortSignal.timeout(timeoutMs)
      });

      if (!response.ok) {
        return {
          ok: false,
          status: response.status >= 500 ? 502 : response.status,
          retryable: response.status >= 500 || response.status === 429,
          error: `Google Sheets V2 returned HTTP ${response.status}`
        };
      }

      const json: any = await response.json().catch(() => null);
      if (!json || typeof json !== 'object') {
        return {
          ok: false,
          status: 502,
          retryable: true,
          error: 'Google Sheets V2 returned an invalid non-JSON response.'
        };
      }

      // Strictly require json.ok === true (Apps Script returns HTTP 200 even on errors)
      if (json.ok !== true) {
        const rawCode = Number(json.status_code);
        const mappedStatus = [400, 401, 403, 404, 409, 413, 422, 503].includes(rawCode)
          ? rawCode
          : 502;
        return {
          ok: false,
          status: mappedStatus,
          retryable: mappedStatus >= 500,
          conflict: Boolean(json.conflict || mappedStatus === 409),
          data: json,
          error: String(json.error || `Google Sheets V2 rejected action '${action}'.`)
        };
      }

      return { ok: true, data: json };
    } catch (err: any) {
      return {
        ok: false,
        status: 504,
        retryable: true,
        error: err?.message || 'Google Sheets V2 endpoint unreachable'
      };
    }
  };

  const normalizeSheetRequestRecord = (r: any) => {
    const id = sanitizeExternalText(r?.request_id || r?.id || '', 100);
    const driveId =
      sanitizeExternalText(r?.attachment_drive_id || '', 120) ||
      extractDriveFileIdFromCandidate('', String(r?.attachment_drive_url || ''));

    const planogramId = sanitizeExternalText(r?.planogram_id || '', 100);
    const planogramCategory = sanitizeExternalText(r?.category || '', 60);
    const rawVer = r?.planogram_version;
    const planogramVersion =
      rawVer !== '' && rawVer !== null && rawVer !== undefined && Number.isFinite(Number(rawVer))
        ? Number(rawVer)
        : undefined;

    let diagnostics: Record<string, any> | undefined;
    if (typeof r?.diagnostics_json === 'string' && r.diagnostics_json.trim()) {
      try {
        const parsed = JSON.parse(r.diagnostics_json);
        if (parsed && typeof parsed === 'object') diagnostics = parsed;
      } catch {
        // Ignore malformed diagnostics JSON
      }
    }

    const rawHistory = Array.isArray(r?.status_history) ? r.status_history : [];
    const statusHistory = rawHistory.map((h: any) => ({
      historyId: sanitizeExternalText(h?.history_id || '', 120) || undefined,
      transitionId: sanitizeExternalText(h?.transition_id || '', 120) || undefined,
      fromStatus: sanitizeExternalText(h?.from_status || '', 40) || undefined,
      status: sanitizeExternalText(h?.to_status || h?.status || 'Pending', 40),
      actor: sanitizeExternalText(h?.actor_name || h?.actor || '', 120),
      actorRepId: sanitizeExternalText(h?.actor_rep_id || '', 40) || undefined,
      actorRole: sanitizeExternalText(h?.actor_role || '', 100),
      timestamp: String(h?.timestamp || ''),
      note: sanitizeExternalText(h?.note || '', 1000) || undefined
    }));

    return {
      id,
      clientRequestId: sanitizeExternalText(r?.client_request_id || '', 120) || undefined,
      referenceCode: sanitizeExternalText(r?.reference_code || id, 60),
      type: sanitizeExternalText(r?.type || 'Other', 80),
      outletId: sanitizeExternalText(r?.outlet_id || '', 80) || undefined,
      outletSapCode: sanitizeExternalText(r?.outlet_sap_code || '', 60) || undefined,
      outletName: sanitizeExternalText(r?.outlet_name || 'Application / General', 200),
      category: planogramCategory || undefined,
      priority: sanitizeExternalText(r?.priority || 'Normal', 30),
      description: sanitizeExternalText(r?.description || '', 4000),
      attachmentDriveId: driveId || undefined,
      attachmentProxyUrl: driveId ? `/api/drive/image?id=${encodeURIComponent(driveId)}` : undefined,
      planogramRef:
        planogramId || planogramVersion !== undefined
          ? {
              ...(planogramId ? { planogramId } : {}),
              ...(planogramVersion !== undefined ? { version: planogramVersion } : {}),
              ...(planogramCategory ? { category: planogramCategory } : {})
            }
          : undefined,
      diagnostics,
      status: sanitizeExternalText(r?.status || 'Pending', 40),
      createdByName: sanitizeExternalText(r?.created_by_name || '', 120),
      createdByRepId: sanitizeExternalText(r?.created_by_rep_id || '', 40),
      createdByRole: sanitizeExternalText(r?.created_by_role || 'Modern Trade Executive', 100),
      createdAt: String(r?.created_at || ''),
      updatedAt: String(r?.updated_at || r?.created_at || ''),
      managerRemarks: sanitizeExternalText(r?.manager_remarks || '', 1000) || undefined,
      reviewedBy: sanitizeExternalText(r?.reviewed_by_name || '', 120) || undefined,
      reviewedByRepId: sanitizeExternalText(r?.reviewed_by_rep_id || '', 40) || undefined,
      reviewedAt: String(r?.reviewed_at || '') || undefined,
      resolvedAt: String(r?.resolved_at || '') || undefined,
      statusHistory,
      syncState: 'synced' as const
    };
  };

  app.get('/api/requests', requireAuth, async (req, res) => {
    try {
      const session = req.authSession!;
      const scope = resolveScopedExecutiveFilter(session, req.query.repId);
      const statusFilter = sanitizeExternalText(req.query.status || '', 40);
      const typeFilter = sanitizeExternalText(req.query.type || '', 80);
      const sapFilter = sanitizeExternalText(req.query.sapCode || '', 60);
      const forceRefresh = req.query.force === '1' || req.query.force === 'true';

      const payload: Record<string, any> = {
        ...(scope.rep_id ? { rep_id: scope.rep_id } : {}),
        ...(scope.rep_name ? { rep_name: scope.rep_name } : {}),
        ...(statusFilter && statusFilter !== 'All' ? { status: statusFilter } : {}),
        ...(typeFilter && typeFilter !== 'All' ? { type: typeFilter } : {}),
        ...(sapFilter ? { sap_code: sapFilter } : {})
      };

      const cacheKey = `requests:${scope.scopeRole}:${scope.rep_id || 'all'}:${statusFilter}:${typeFilter}:${sapFilter}`;
      let gasData: any;
      let fromCache = false;

      if (!forceRefresh) {
        const cached = v2ReadCache.get(cacheKey);
        if (cached && Date.now() - cached.fetchedAt < 30_000) {
          const digest = await fetchLatestSyncDigest(false);
          if (digest && digest.version === cached.digestVersion) {
            gasData = cached.data;
            fromCache = true;
          }
        }
      }

      if (!gasData) {
        const liveRes = await callSheetsV2RequestsAction('get_requests', payload, 20000);
        if (!liveRes.ok) {
          return res.status(liveRes.status).json({
            ok: false,
            success: false,
            sheetsSynced: false,
            retryable: liveRes.retryable,
            error: liveRes.error
          });
        }
        gasData = liveRes.data;
        const version = String(gasData?.sync_digest?.version || latestDigestCache?.version || Date.now());
        if (gasData?.sync_digest?.version) {
          latestDigestCache = {
            version: String(gasData.sync_digest.version),
            latest_synced_at: String(gasData.sync_digest.latest_synced_at || ''),
            visits_count: Number(gasData.sync_digest.visits_count) || 0,
            audits_count: Number(gasData.sync_digest.audits_count) || 0,
            fetchedAt: Date.now()
          };
        }
        v2ReadCache.set(cacheKey, { digestVersion: version, fetchedAt: Date.now(), data: gasData });
      }

      const rawList = Array.isArray(gasData?.requests) ? gasData.requests : [];
      const normalized = rawList
        .map(normalizeSheetRequestRecord)
        .filter((r: any) => Boolean(r.id))
        .filter((r: any) =>
          scope.scopeRole === 'supervisor'
            ? true
            : matchesSessionIdentity(session, r.createdByName, r.createdByRepId)
        );

      return res.json({
        ok: true,
        success: true,
        source: 'sheets_v2',
        fromCache,
        total: normalized.length,
        requests: normalized,
        syncDigest: gasData?.sync_digest || null
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        success: false,
        sheetsSynced: false,
        error: err?.message || 'Failed to load field requests'
      });
    }
  });

  app.get('/api/requests/:id', requireAuth, async (req, res) => {
    try {
      const session = req.authSession!;
      const id = sanitizeExternalText(req.params.id || '', 100);
      if (!id) {
        return res.status(400).json({ ok: false, success: false, error: 'Request ID is required' });
      }

      const isSup = isServerSupervisorRole(session.role);
      const liveRes = await callSheetsV2RequestsAction(
        'get_request_by_id',
        {
          request_id: id,
          ...(!isSup ? { rep_id: session.repId, rep_name: session.name } : {})
        },
        15000
      );

      if (!liveRes.ok) {
        return res.status(liveRes.status).json({
          ok: false,
          success: false,
          retryable: liveRes.retryable,
          error: liveRes.error
        });
      }

      if (!liveRes.data?.found || !liveRes.data?.request) {
        return res.status(404).json({ ok: false, success: false, error: 'Request not found' });
      }

      const normalized = normalizeSheetRequestRecord(liveRes.data.request);
      if (!isSup && !matchesSessionIdentity(session, normalized.createdByName, normalized.createdByRepId)) {
        return res.status(403).json({
          ok: false,
          success: false,
          error: 'Forbidden: request is outside your executive scope'
        });
      }

      return res.json({
        ok: true,
        success: true,
        source: 'sheets_v2',
        request: normalized,
        syncDigest: liveRes.data?.sync_digest || null
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        success: false,
        error: err?.message || 'Failed to fetch field request'
      });
    }
  });

  app.post('/api/requests', requireAuth, async (req, res) => {
    try {
      const session = req.authSession!;
      const body = req.body || {};

      const type = sanitizeExternalText(body.type || '', 80);
      const priority = sanitizeExternalText(body.priority || 'Normal', 30) || 'Normal';
      const description = sanitizeExternalText(body.description || '', 4000);
      const outletId = sanitizeExternalText(body.outletId || '', 80);
      const outletSapCode = sanitizeExternalText(body.outletSapCode || '', 60);
      const rawOutletName = sanitizeExternalText(body.outletName || '', 200);
      const category = sanitizeExternalText(
        body.category || body.planogramRef?.category || '',
        60
      );
      const planogramId = sanitizeExternalText(
        body.planogramId || body.planogramRef?.planogramId || '',
        100
      );
      const rawPlanogramVersion =
        body.planogramVersion !== undefined
          ? body.planogramVersion
          : body.planogramRef?.version;
      const planogramVersion =
        rawPlanogramVersion !== undefined &&
        rawPlanogramVersion !== null &&
        rawPlanogramVersion !== '' &&
        Number.isFinite(Number(rawPlanogramVersion)) &&
        Number(rawPlanogramVersion) > 0
          ? Number(rawPlanogramVersion)
          : '';

      if (!APPROVED_REQUEST_TYPES.has(type)) {
        return res.status(400).json({
          ok: false,
          success: false,
          sheetsSynced: false,
          error: `Unsupported request type '${type}'.`
        });
      }

      if (!APPROVED_REQUEST_PRIORITIES.has(priority)) {
        return res.status(400).json({
          ok: false,
          success: false,
          sheetsSynced: false,
          error: `Unsupported priority '${priority}'.`
        });
      }

      if (!description) {
        return res.status(400).json({
          ok: false,
          success: false,
          sheetsSynced: false,
          error: 'Description is required.'
        });
      }

      if (type === 'Outlet Information Correction' && !outletSapCode) {
        return res.status(400).json({
          ok: false,
          success: false,
          sheetsSynced: false,
          error: 'An existing SAP outlet code is required for Outlet Information Correction requests.'
        });
      }

      if (type !== 'Technical Support' && !rawOutletName) {
        return res.status(400).json({
          ok: false,
          success: false,
          sheetsSynced: false,
          error: 'Target outlet is required for this request type.'
        });
      }

      const outletName = rawOutletName || 'Application / General';

      const clientRequestId = sanitizeExternalText(
        body.clientRequestId || `cid_${session.username}_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`,
        120
      );

      // Validate optional diagnostics payload (lightweight non-sensitive metadata only)
      let diagnosticsJson = '';
      if (body.diagnostics && typeof body.diagnostics === 'object') {
        const cleanDiag = {
          appVersion: sanitizeExternalText(body.diagnostics.appVersion || '', 40) || undefined,
          route: sanitizeExternalText(body.diagnostics.route || '', 120) || undefined,
          online: typeof body.diagnostics.online === 'boolean' ? body.diagnostics.online : undefined,
          userAgent: sanitizeExternalText(body.diagnostics.userAgent || '', 240) || undefined,
          capturedAt: sanitizeExternalText(body.diagnostics.capturedAt || '', 60) || undefined
        };
        diagnosticsJson = JSON.stringify(cleanDiag);
      }

      // Validate attachment BEFORE touching Google Drive or Sheets
      let existingDriveId = sanitizeExternalText(body.attachmentDriveId || '', 120);
      let existingDriveUrl = sanitizeExternalUrl(body.attachmentDriveUrl, false);
      if (existingDriveUrl && !/^https:\/\//i.test(existingDriveUrl)) {
        existingDriveUrl = '';
      }
      if (existingDriveUrl && !existingDriveId) {
        existingDriveId = extractDriveFileIdFromCandidate('', existingDriveUrl);
      }

      let validatedImage:
        | { ok: true; mimeType: string; base64Data: string; byteLength: number }
        | null = null;
      if (!existingDriveId && body.attachmentDataUrl) {
        const imgCheck = validateRequestAttachmentImage(body.attachmentDataUrl);
        if (!imgCheck.ok) {
          return res.status(imgCheck.status).json({
            ok: false,
            success: false,
            sheetsSynced: false,
            error: imgCheck.error
          });
        }
        validatedImage = imgCheck;
      }

      // Serialize concurrent retries for the same clientRequestId inside this Node instance
      const result = await withAuditLock(`req_create:${clientRequestId}`, async () => {
        let driveId = existingDriveId;
        let driveUrl = existingDriveUrl;
        let attachmentReused = Boolean(existingDriveId);

        if (!driveId && validatedImage) {
          const uploadRes = await callSheetsV2RequestsAction(
            'upload_request_attachment',
            {
              client_request_id: clientRequestId,
              mime_type: validatedImage.mimeType,
              data_base64: validatedImage.base64Data
            },
            30000
          );
          if (!uploadRes.ok) {
            return {
              status: uploadRes.status,
              payload: {
                ok: false,
                success: false,
                sheetsSynced: false,
                retryable: uploadRes.retryable,
                stage: 'attachment_upload',
                error: uploadRes.error
              }
            };
          }
          driveId = sanitizeExternalText(uploadRes.data?.file_id || '', 120);
          driveUrl = sanitizeExternalUrl(uploadRes.data?.url || '', false);
          attachmentReused = Boolean(uploadRes.data?.reused);
          if (!driveId || !driveUrl || !/^https:\/\//i.test(driveUrl)) {
            return {
              status: 502,
              payload: {
                ok: false,
                success: false,
                sheetsSynced: false,
                retryable: true,
                stage: 'attachment_upload',
                error: 'Google Drive upload did not return a confirmed file reference.'
              }
            };
          }
        }

        // Identity ALWAYS derived from verified server session (never trust client-provided identity/role)
        const createRes = await callSheetsV2RequestsAction(
          'create_request',
          {
            client_request_id: clientRequestId,
            type,
            priority,
            outlet_id: outletId,
            outlet_sap_code: outletSapCode,
            outlet_name: outletName,
            category,
            planogram_id: planogramId,
            planogram_version: planogramVersion,
            description,
            attachment_drive_id: driveId,
            attachment_drive_url: driveUrl,
            diagnostics_json: diagnosticsJson,
            created_by_rep_id: session.repId,
            created_by_name: session.name,
            created_by_role: session.role
          },
          25000
        );

        if (!createRes.ok) {
          return {
            status: createRes.status,
            payload: {
              ok: false,
              success: false,
              sheetsSynced: false,
              retryable: createRes.retryable,
              stage: 'sheet_write',
              ...(driveId && driveUrl
                ? { uploadedAttachment: { driveId, driveUrl } }
                : {}),
              error: createRes.error
            }
          };
        }

        const normalized = normalizeSheetRequestRecord(createRes.data?.request);
        const newDigestVersion = createRes.data?.sync_digest?.version
          ? String(createRes.data.sync_digest.version)
          : undefined;
        invalidateServerAuditCaches(newDigestVersion);

        const deduplicated = Boolean(createRes.data?.deduplicated);
        return {
          status: deduplicated ? 200 : 201,
          payload: {
            ok: true,
            success: true,
            sheetsSynced: true,
            deduplicated,
            attachmentReused,
            request: normalized,
            syncDigest: createRes.data?.sync_digest || null
          }
        };
      });

      return res.status(result.status).json(result.payload);
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        success: false,
        sheetsSynced: false,
        retryable: true,
        error: err?.message || 'Failed to create field request'
      });
    }
  });

  app.patch('/api/requests/:id', requireAuth, async (req, res) => {
    try {
      const session = req.authSession!;
      const isSup = isServerSupervisorRole(session.role);
      const id = sanitizeExternalText(req.params.id || '', 100);
      const body = req.body || {};
      const status = sanitizeExternalText(body.status || '', 40);
      const managerRemarks = sanitizeExternalText(body.managerRemarks || '', 1000);
      const expectedStatus = sanitizeExternalText(body.expectedStatus || '', 40);
      const expectedUpdatedAt = sanitizeExternalText(body.expectedUpdatedAt || '', 60);
      const transitionId = sanitizeExternalText(body.transitionId || '', 120);

      if (!id) {
        return res.status(400).json({
          ok: false,
          success: false,
          sheetsSynced: false,
          error: 'Request ID is required'
        });
      }

      if (!APPROVED_REQUEST_TARGET_STATUSES.has(status)) {
        return res.status(400).json({
          ok: false,
          success: false,
          sheetsSynced: false,
          error: `Invalid target status '${status}'. Allowed: Approved, Rejected, Completed, Cancelled.`
        });
      }

      // Role guard: non-supervisors may ONLY cancel their own Pending request
      if (!isSup && status !== 'Cancelled') {
        return res.status(403).json({
          ok: false,
          success: false,
          sheetsSynced: false,
          error: 'Forbidden: only supervisors can approve, reject, or complete requests.'
        });
      }

      const result = await withAuditLock(`req_update:${id}`, async () => {
        const updateRes = await callSheetsV2RequestsAction(
          'update_request_status',
          {
            request_id: id,
            status,
            manager_remarks: managerRemarks,
            ...(expectedStatus ? { expected_status: expectedStatus } : {}),
            ...(expectedUpdatedAt ? { expected_updated_at: expectedUpdatedAt } : {}),
            ...(transitionId ? { transition_id: transitionId } : {}),
            // Actor identity & role strictly derived from verified server session
            actor_rep_id: session.repId,
            actor_name: session.name,
            actor_role: session.role,
            actor_is_supervisor: isSup
          },
          25000
        );

        if (!updateRes.ok) {
          const latestReq = updateRes.data?.request
            ? normalizeSheetRequestRecord(updateRes.data.request)
            : undefined;
          return {
            status: updateRes.status,
            payload: {
              ok: false,
              success: false,
              sheetsSynced: false,
              retryable: updateRes.retryable,
              conflict: Boolean(updateRes.conflict),
              ...(updateRes.data?.current_status
                ? { currentStatus: String(updateRes.data.current_status) }
                : {}),
              ...(latestReq ? { request: latestReq } : {}),
              error: updateRes.error
            }
          };
        }

        const normalized = normalizeSheetRequestRecord(updateRes.data?.request);
        const newDigestVersion = updateRes.data?.sync_digest?.version
          ? String(updateRes.data.sync_digest.version)
          : undefined;
        invalidateServerAuditCaches(newDigestVersion);

        return {
          status: 200,
          payload: {
            ok: true,
            success: true,
            sheetsSynced: true,
            deduplicated: Boolean(updateRes.data?.deduplicated),
            request: normalized,
            syncDigest: updateRes.data?.sync_digest || null
          }
        };
      });

      return res.status(result.status).json(result.payload);
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        success: false,
        sheetsSynced: false,
        retryable: true,
        error: err?.message || 'Failed to update field request'
      });
    }
  });

  // =========================================================================
  // HEALTH & READ-ONLY INTEGRATION DIAGNOSTICS
  // =========================================================================
  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({
      ok: true,
      status: 'healthy',
      service: 'marviz-api',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime())
    });
  });

  app.get('/api/diagnostics/integrations', requireAuth, requireSupervisor, async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const cfg = getServerConfig();
    const envValidation = getEnvValidationReport(cfg);

    const withDeadline = <T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> =>
      Promise.race([
        promise,
        new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))
      ]);

    const sheetsConfigured = Boolean(useSheetsV2 && sheetsV2Url && sheetsV2ApiKey);
    const planogramsEndpoint = getPlanogramGasEndpoint();
    const planogramsConfigured = Boolean(planogramsEndpoint);
    const planogramsWriteKeyConfigured = Boolean(getPlanogramApiKey());

    const mapsClientKeyConfigured = Boolean(
      (process.env.VITE_GOOGLE_MAPS_API_KEY || process.env.GOOGLE_MAPS_API_KEY || '').trim()
    );
    const mapsServerKeyConfigured = Boolean(
      (
        process.env.GOOGLE_MAPS_SERVER_API_KEY ||
        process.env.GOOGLE_MAPS_API_KEY ||
        process.env.VITE_GOOGLE_MAPS_API_KEY ||
        process.env.MAPS_API_KEY ||
        ''
      ).trim()
    );

    const n8nWebhookConfigured = Boolean(cfg.n8nWebhookUrl);
    const n8nCallbackSecretConfigured = Boolean(cfg.n8nCallbackSecret);
    const n8nApiReconciliationConfigured = Boolean(cfg.n8nApiUrl && cfg.n8nApiKey);

    const checkSheetsV2 = async () => {
      if (!sheetsConfigured) {
        return { configured: false, reachable: false, status: 'not_configured' };
      }
      const healthRes = await callSheetsV2ReadAction('query_sync_digest', {}, 4500);
      if (healthRes.ok) {
        return {
          configured: true,
          reachable: true,
          status: sanitizeExternalText(healthRes.data?.status || 'ok', 40) || 'ok'
        };
      }
      return {
        configured: true,
        reachable: false,
        status: sanitizeExternalText(healthRes.reason || 'unreachable', 40) || 'unreachable'
      };
    };

    const checkPlanograms = async () => {
      if (!planogramsConfigured) {
        return {
          configured: false,
          writeKeyConfigured: planogramsWriteKeyConfigured,
          reachable: false,
          activeCount: 0
        };
      }
      try {
        const gasRes = await fetch(planogramsEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'planograms',
            api_key: getPlanogramApiKey(),
            include_history: false
          }),
          signal: AbortSignal.timeout(4500)
        });
        if (!gasRes.ok) {
          return {
            configured: true,
            writeKeyConfigured: planogramsWriteKeyConfigured,
            reachable: false,
            activeCount: Array.isArray(cachedPlanogramsPayload?.planograms)
              ? cachedPlanogramsPayload!.planograms.filter(
                  (p: any) => String(p?.status || 'active').toLowerCase() === 'active'
                ).length
              : 0
          };
        }
        const json: any = await gasRes.json().catch(() => null);
        if (!json || json.ok === false) {
          return {
            configured: true,
            writeKeyConfigured: planogramsWriteKeyConfigured,
            reachable: false,
            activeCount: 0
          };
        }
        const rawList = Array.isArray(json?.planograms)
          ? json.planograms
          : Array.isArray(json)
            ? json
            : [];
        const activeCount = rawList.filter(
          (p: any) => String(p?.status || 'active').toLowerCase() === 'active'
        ).length;
        return {
          configured: true,
          writeKeyConfigured: planogramsWriteKeyConfigured,
          reachable: true,
          activeCount
        };
      } catch {
        return {
          configured: true,
          writeKeyConfigured: planogramsWriteKeyConfigured,
          reachable: false,
          activeCount: Array.isArray(cachedPlanogramsPayload?.planograms)
            ? cachedPlanogramsPayload!.planograms.filter(
                (p: any) => String(p?.status || 'active').toLowerCase() === 'active'
              ).length
            : 0
        };
      }
    };

    const checkPjpMaster = async () => {
      const sheetConfigured = isPjpCoreConfigured(cfg);
      if (!isExecutivesSheetConfigured(cfg)) {
        return {
          sheetConfigured,
          reachable: false,
          executivesCount: 0,
          scheduleCount: 0,
          assignmentsCount: 0,
          customerMasterCount: 0
        };
      }
      try {
        const execCsvUrl = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(
          cfg.pjpMasterSheetId
        )}/export?format=csv&gid=${encodeURIComponent(cfg.pjpTabGids.executives)}`;
        const csvResp = await fetch(execCsvUrl, { redirect: 'follow', signal: AbortSignal.timeout(4500) });
        const text = csvResp.ok ? await csvResp.text().catch(() => '') : '';
        const parsedExecs = csvResp.ok ? parseExecutivesCsvStrict(text) : { ok: false as const, error: 'HTTP error' };
        const reachable = Boolean(csvResp.ok && parsedExecs.ok);
        const executivesCount = parsedExecs.ok
          ? parsedExecs.executives.length
          : Array.isArray(cachedPjpPayload?.executives)
          ? cachedPjpPayload!.executives.length
          : 0;
        return {
          sheetConfigured,
          reachable,
          executivesCount,
          scheduleCount: Array.isArray(cachedPjpPayload?.scheduleRows)
            ? cachedPjpPayload!.scheduleRows.length
            : 0,
          assignmentsCount: Array.isArray(cachedPjpPayload?.assignments)
            ? cachedPjpPayload!.assignments.length
            : 0,
          customerMasterCount: Array.isArray(cachedPjpPayload?.customerMaster)
            ? cachedPjpPayload!.customerMaster.length
            : 0
        };
      } catch {
        return {
          sheetConfigured,
          reachable: false,
          executivesCount: Array.isArray(cachedPjpPayload?.executives)
            ? cachedPjpPayload!.executives.length
            : 0,
          scheduleCount: Array.isArray(cachedPjpPayload?.scheduleRows)
            ? cachedPjpPayload!.scheduleRows.length
            : 0,
          assignmentsCount: Array.isArray(cachedPjpPayload?.assignments)
            ? cachedPjpPayload!.assignments.length
            : 0,
          customerMasterCount: Array.isArray(cachedPjpPayload?.customerMaster)
            ? cachedPjpPayload!.customerMaster.length
            : 0
        };
      }
    };

    const checkProductMaster = async () => {
      if (!cfg.pjpMasterSheetId) {
        return {
          productMasterConfigured: false,
          outletAssortmentConfigured: false,
          productsCount: 0
        };
      }
      const prodCacheFresh =
        cachedProductMasterPayload && Date.now() - cachedProductMasterPayload.fetchedAt < 5 * 60 * 1000;
      const assortCacheFresh =
        cachedOutletAssortmentPayload &&
        Date.now() - cachedOutletAssortmentPayload.fetchedAt < 5 * 60 * 1000;

      const prodRes = prodCacheFresh
        ? {
            ok: true,
            configured: cachedProductMasterPayload!.configured,
            productsCount: cachedProductMasterPayload!.products.length
          }
        : await withDeadline(
            fetchPjpNamedSheetCsv(
              'Product_Master',
              cfg.pjpTabGids.productMaster || undefined
            ).then((r) => ({
              ok: r.ok,
              configured: r.configured,
              productsCount: r.configured ? parseCsvTableObjects(r.text).length : 0
            })),
            4500,
            {
              ok: false,
              configured: Boolean(cachedProductMasterPayload?.configured),
              productsCount: cachedProductMasterPayload?.products?.length ?? 0
            }
          );

      const assortRes = assortCacheFresh
        ? { ok: true, configured: cachedOutletAssortmentPayload!.configured }
        : await withDeadline(
            fetchPjpNamedSheetCsv(
              'Outlet_Assortment',
              cfg.pjpTabGids.outletAssortment || undefined
            ).then((r) => ({ ok: r.ok, configured: r.configured })),
            4500,
            {
              ok: false,
              configured: Boolean(cachedOutletAssortmentPayload?.configured)
            }
          );

      return {
        productMasterConfigured: Boolean(prodRes.configured),
        outletAssortmentConfigured: Boolean(assortRes.configured),
        productsCount: prodRes.productsCount
      };
    };

    const [sheetsSettled, planogramsSettled, pjpSettled, productSettled] = await Promise.allSettled([
      checkSheetsV2(),
      checkPlanograms(),
      checkPjpMaster(),
      checkProductMaster()
    ]);

    return res.status(200).json({
      ok: true,
      checkedAt: new Date().toISOString(),
      envValidation,
      integrations: {
        sheetsV2:
          sheetsSettled.status === 'fulfilled'
            ? sheetsSettled.value
            : { configured: sheetsConfigured, reachable: false, status: 'check_failed' },
        planograms:
          planogramsSettled.status === 'fulfilled'
            ? planogramsSettled.value
            : {
                configured: planogramsConfigured,
                writeKeyConfigured: planogramsWriteKeyConfigured,
                reachable: false,
                activeCount: 0
              },
        pjpMaster:
          pjpSettled.status === 'fulfilled'
            ? pjpSettled.value
            : {
                sheetConfigured: isPjpCoreConfigured(cfg),
                reachable: false,
                executivesCount: 0,
                scheduleCount: 0,
                assignmentsCount: 0,
                customerMasterCount: 0
              },
        productMaster:
          productSettled.status === 'fulfilled'
            ? productSettled.value
            : {
                productMasterConfigured: false,
                outletAssortmentConfigured: false,
                productsCount: 0
              },
        googleMaps: {
          clientKeyConfigured: mapsClientKeyConfigured,
          serverKeyConfigured: mapsServerKeyConfigured
        },
        n8n: {
          webhookConfigured: n8nWebhookConfigured,
          callbackSecretConfigured: n8nCallbackSecretConfigured,
          apiReconciliationConfigured: n8nApiReconciliationConfigured
        }
      }
    });
  });

  return app;
}
