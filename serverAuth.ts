import crypto from 'crypto';
import type express from 'express';

export interface AuthSessionProfile {
  name: string;
  username: string;
  role: string;
  territory: string;
  repId: string;
  isDemo?: boolean;
}

export interface VerifiedAuthSession extends AuthSessionProfile {
  sub: string;
  jti: string;
  iat: number;
  exp: number;
}

declare global {
  namespace Express {
    interface Request {
      authSession?: VerifiedAuthSession;
    }
  }
}

export const SESSION_COOKIE_NAME = 'marviz_session';
export const SESSION_TTL_SECONDS = 12 * 60 * 60; // 12 hours

// Ephemeral per-process fallback secret when SESSION_SECRET & deployment env are unset (never hardcoded)
const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');
const EPHEMERAL_SHEET_PIN_SALT = crypto.randomBytes(16).toString('hex');

const revokedTokenJtis = new Map<string, number>();
let cachedDeploymentSigningKey: string | null = null;

function getSessionSigningKey(): string {
  const configured = (process.env.SESSION_SECRET || '').trim();
  if (configured) return configured;
  if (cachedDeploymentSigningKey) return cachedDeploymentSigningKey;

  const isVercel = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
  if (isVercel) {
    // Derive a stable per-deployment key across concurrent Vercel serverless instances from runtime env
    const material = [
      process.env.VERCEL_DEPLOYMENT_ID,
      process.env.VERCEL_GIT_COMMIT_SHA,
      process.env.VERCEL_PROJECT_PRODUCTION_URL,
      process.env.VERCEL_URL,
      process.env.AWS_LAMBDA_FUNCTION_NAME,
      process.env.ADMIN_CONFIG_SECRET,
      process.env.SHEETS_V2_API_KEY,
      process.env.GOOGLE_MAPS_API_KEY,
      process.env.GEMINI_API_KEY,
      process.env.APP_URL
    ]
      .filter((v): v is string => Boolean(v && v.trim()))
      .join('|');

    if (material) {
      const runtimeSalt = `${process.env.VERCEL_ENV || 'vercel'}:${process.cwd()}`;
      cachedDeploymentSigningKey = crypto
        .createHmac('sha256', runtimeSalt)
        .update(material)
        .digest('hex');
      return cachedDeploymentSigningKey;
    }
  }

  return EPHEMERAL_SESSION_SECRET;
}

function getSheetPinSalt(): string {
  const isVercel = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
  if (isVercel || (process.env.SESSION_SECRET || '').trim()) {
    return crypto
      .createHmac('sha256', getSessionSigningKey())
      .update('qfi-sheet-pin-salt-v1')
      .digest('hex')
      .slice(0, 32);
  }
  return EPHEMERAL_SHEET_PIN_SALT;
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(String(a ?? ''), 'utf8');
  const bufB = Buffer.from(String(b ?? ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Hash a user PIN or password with per-credential random salt via scrypt.
 * Format: scrypt$<saltHex>$<derivedKeyHex>
 */
export function hashCredentialScrypt(plain: string, fixedSaltHex?: string): string {
  const salt = fixedSaltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(plain), salt, 32).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

/**
 * Deterministic in-memory scrypt normalization for CSV sheet PINs so plaintext PINs
 * are immediately converted to salted scrypt hashes on load and never cached in clear text.
 */
export function normalizeToScryptHash(rawCredential: string, usernameSlug: string): string {
  const trimmed = String(rawCredential || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('scrypt$')) {
    return trimmed;
  }
  const perUserSalt = crypto
    .createHmac('sha256', getSheetPinSalt())
    .update(usernameSlug.toLowerCase())
    .digest('hex')
    .slice(0, 32);
  return hashCredentialScrypt(trimmed, perUserSalt);
}

/**
 * Verifies a candidate PIN against a stored scrypt$<salt>$<hash> string in constant time.
 */
export function verifyCredentialScrypt(candidate: string, storedScryptHash: string): boolean {
  if (!candidate || !storedScryptHash || !storedScryptHash.startsWith('scrypt$')) {
    return false;
  }
  const parts = storedScryptHash.split('$');
  if (parts.length !== 3) return false;
  const [, saltHex, expectedHex] = parts;
  if (!saltHex || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(String(candidate), saltHex, 32);
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(derived, expectedBuf);
  } catch {
    return false;
  }
}

/**
 * Optional JSON map from env: EXEC_PIN_HASHES_JSON='{"safwan_asif":"scrypt$..."}'
 */
export function getEnvConfiguredPinHash(username: string): string {
  const raw = (process.env.EXEC_PIN_HASHES_JSON || '').trim();
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return '';
    const key = Object.keys(parsed).find((k) => k.toLowerCase() === username.toLowerCase());
    if (!key) return '';
    const val = String((parsed as Record<string, unknown>)[key] || '').trim();
    if (!val) return '';
    return val.startsWith('scrypt$') ? val : normalizeToScryptHash(val, username);
  } catch {
    return '';
  }
}

export function isDemoLoginEnabled(): boolean {
  const explicit = (process.env.ALLOW_DEMO_LOGIN || '').trim().toLowerCase();
  if (explicit === 'true') return true;
  if (explicit === 'false') return false;
  // Default: allowed only in local development environments (never production or Vercel preview)
  const isProdOrPreview =
    process.env.VERCEL_ENV === 'production' ||
    process.env.VERCEL_ENV === 'preview' ||
    process.env.NODE_ENV === 'production';
  return !isProdOrPreview;
}

// ============================================================================
// Rate Limiting & Brute-Force Lockout for Login / PIN Verification
// ============================================================================
interface FailureBucket {
  count: number;
  firstAttemptAt: number;
  lockedUntil: number;
}

const RATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES_PER_USER_IP = 5;
const LOCKOUT_MS_USER_IP = 15 * 60 * 1000;
const MAX_FAILURES_PER_IP = 20;
const LOCKOUT_MS_IP = 15 * 60 * 1000;

const userIpFailures = new Map<string, FailureBucket>();
const ipFailures = new Map<string, FailureBucket>();

export function getClientIp(req: express.Request): string {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function sweepExpiredRateBuckets(now: number) {
  if (userIpFailures.size > 500) {
    for (const [k, v] of userIpFailures.entries()) {
      if (now - v.firstAttemptAt > RATE_WINDOW_MS && now > v.lockedUntil) {
        userIpFailures.delete(k);
      }
    }
  }
  if (ipFailures.size > 500) {
    for (const [k, v] of ipFailures.entries()) {
      if (now - v.firstAttemptAt > RATE_WINDOW_MS && now > v.lockedUntil) {
        ipFailures.delete(k);
      }
    }
  }
}

export function checkLoginRateLimit(
  ip: string,
  username: string
): { allowed: true } | { allowed: false; retryAfterSeconds: number; reason: string } {
  const now = Date.now();
  sweepExpiredRateBuckets(now);

  const ipBucket = ipFailures.get(ip);
  if (ipBucket && ipBucket.lockedUntil > now) {
    const retryAfterSeconds = Math.max(1, Math.ceil((ipBucket.lockedUntil - now) / 1000));
    return {
      allowed: false,
      retryAfterSeconds,
      reason: `Too many failed login attempts from this device. Try again in ${Math.ceil(retryAfterSeconds / 60)} minute(s).`
    };
  }

  const key = `${ip}|${username.toLowerCase()}`;
  const bucket = userIpFailures.get(key);
  if (bucket && bucket.lockedUntil > now) {
    const retryAfterSeconds = Math.max(1, Math.ceil((bucket.lockedUntil - now) / 1000));
    return {
      allowed: false,
      retryAfterSeconds,
      reason: `Too many failed PIN attempts for this executive. Try again in ${Math.ceil(retryAfterSeconds / 60)} minute(s).`
    };
  }

  return { allowed: true };
}

export function recordLoginFailure(ip: string, username: string): void {
  const now = Date.now();

  const key = `${ip}|${username.toLowerCase()}`;
  const prevUser = userIpFailures.get(key);
  if (!prevUser || now - prevUser.firstAttemptAt > RATE_WINDOW_MS) {
    userIpFailures.set(key, { count: 1, firstAttemptAt: now, lockedUntil: 0 });
  } else {
    prevUser.count += 1;
    if (prevUser.count >= MAX_FAILURES_PER_USER_IP) {
      prevUser.lockedUntil = now + LOCKOUT_MS_USER_IP;
    }
  }

  const prevIp = ipFailures.get(ip);
  if (!prevIp || now - prevIp.firstAttemptAt > RATE_WINDOW_MS) {
    ipFailures.set(ip, { count: 1, firstAttemptAt: now, lockedUntil: 0 });
  } else {
    prevIp.count += 1;
    if (prevIp.count >= MAX_FAILURES_PER_IP) {
      prevIp.lockedUntil = now + LOCKOUT_MS_IP;
    }
  }
}

export function resetLoginFailures(ip: string, username: string): void {
  userIpFailures.delete(`${ip}|${username.toLowerCase()}`);
}

export function clearRateLimitBucketsForTest(): void {
  userIpFailures.clear();
  ipFailures.clear();
}

// ============================================================================
// Signed Session Tokens & Cookie Management
// ============================================================================
function base64UrlEncode(buf: Buffer | string): string {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlDecode(str: string): string {
  const padLen = (4 - (str.length % 4)) % 4;
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
  return Buffer.from(padded, 'base64').toString('utf8');
}

function signTokenSegment(payloadB64: string): string {
  const sig = crypto
    .createHmac('sha256', getSessionSigningKey())
    .update(`v1.${payloadB64}`)
    .digest();
  return base64UrlEncode(sig);
}

export function createSignedSessionToken(profile: AuthSessionProfile): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const session: VerifiedAuthSession = {
    sub: profile.username,
    name: profile.name,
    username: profile.username,
    role: profile.role,
    territory: profile.territory,
    repId: profile.repId,
    isDemo: Boolean(profile.isDemo),
    jti: crypto.randomUUID(),
    iat: nowSec,
    exp: nowSec + SESSION_TTL_SECONDS
  };
  const payloadB64 = base64UrlEncode(JSON.stringify(session));
  const sigB64 = signTokenSegment(payloadB64);
  return `v1.${payloadB64}.${sigB64}`;
}

export function verifySessionToken(token: string | undefined | null): VerifiedAuthSession | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  const [, payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  const expectedSig = signTokenSegment(payloadB64);
  if (!timingSafeStringEqual(sigB64, expectedSig)) return null;

  try {
    const parsed = JSON.parse(base64UrlDecode(payloadB64)) as VerifiedAuthSession;
    if (!parsed || !parsed.username || !parsed.role || !parsed.jti) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof parsed.exp !== 'number' || parsed.exp <= nowSec) return null;

    const revokedExp = revokedTokenJtis.get(parsed.jti);
    if (revokedExp && revokedExp >= nowSec) return null;

    return parsed;
  } catch {
    return null;
  }
}

export function revokeSessionToken(token: string | undefined | null): void {
  const session = verifySessionToken(token);
  if (!session) return;
  const nowSec = Math.floor(Date.now() / 1000);
  for (const [k, exp] of revokedTokenJtis.entries()) {
    if (exp < nowSec) revokedTokenJtis.delete(k);
  }
  revokedTokenJtis.set(session.jti, session.exp);
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function isHttpsRequest(req: express.Request): boolean {
  const xfProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return Boolean(req.secure || xfProto.includes('https'));
}

function isIframePreviewRequest(req: express.Request): boolean {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  const origin = String(req.headers.origin || '').toLowerCase();
  const referer = String(req.headers.referer || '').toLowerCase();
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  const secFetchDest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
  return (
    host.includes('run.app') ||
    secFetchSite === 'cross-site' ||
    secFetchDest === 'iframe' ||
    origin.includes('aistudio.google.com') ||
    referer.includes('aistudio.google.com')
  );
}

export function setSessionCookie(res: express.Response, req: express.Request, token: string): void {
  const isHttps = isHttpsRequest(req);
  const needsPartitionedIframe = isIframePreviewRequest(req);
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${SESSION_TTL_SECONDS}`
  ];
  if (isHttps) {
    if (needsPartitionedIframe) {
      attrs.push('Secure', 'SameSite=None', 'Partitioned');
    } else {
      attrs.push('Secure', 'SameSite=Lax');
    }
  } else {
    attrs.push('SameSite=Lax');
  }
  res.append('Set-Cookie', attrs.join('; '));
}

export function clearSessionCookie(res: express.Response, req: express.Request): void {
  const isHttps = isHttpsRequest(req);
  const needsPartitionedIframe = isIframePreviewRequest(req);
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0'
  ];
  if (isHttps) {
    if (needsPartitionedIframe) {
      attrs.push('Secure', 'SameSite=None', 'Partitioned');
    } else {
      attrs.push('Secure', 'SameSite=Lax');
    }
  } else {
    attrs.push('SameSite=Lax');
  }
  res.append('Set-Cookie', attrs.join('; '));
}

function getTrustedProductionHosts(expectedHost: string): Set<string> {
  const hosts = new Set<string>();
  if (expectedHost) hosts.add(expectedHost.toLowerCase());
  const candidates = [
    'https://mt-visitapp-v-1-8.vercel.app',
    process.env.APP_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : '',
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : ''
  ];
  for (const raw of candidates) {
    if (!raw || !raw.trim()) continue;
    try {
      const h = new URL(raw.trim()).host.toLowerCase();
      if (h) hosts.add(h);
    } catch {
      // Ignore malformed env URL
    }
  }
  return hosts;
}

function passesCsrfOriginCheck(req: express.Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }
  // Custom header cannot be attached by cross-site simple form/HTML requests
  const requestedWith = String(req.headers['x-requested-with'] || '').trim();
  if (requestedWith) return true;

  const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const trustedHosts = getTrustedProductionHosts(expectedHost);

  const origin = String(req.headers.origin || '').trim();
  if (origin) {
    try {
      const parsedOrigin = new URL(origin);
      const originHost = parsedOrigin.host.toLowerCase();
      if (originHost === expectedHost) return true;
      if (
        parsedOrigin.protocol === 'https:' &&
        expectedHost.endsWith('.vercel.app') &&
        trustedHosts.has(originHost)
      ) {
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  const referer = String(req.headers.referer || '').trim();
  if (referer && expectedHost) {
    try {
      const refHost = new URL(referer).host.toLowerCase();
      if (refHost === expectedHost) return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function extractTokenFromRequest(req: express.Request): {
  token: string | null;
  source: 'bearer' | 'cookie' | null;
} {
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return { token, source: 'bearer' };
  }
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (cookieToken) return { token: cookieToken, source: 'cookie' };
  return { token: null, source: null };
}

export function isServerSupervisorRole(role: unknown): boolean {
  const clean = String(role || '').trim().toLowerCase();
  return (
    clean.includes('senior') ||
    clean.includes('supervisor') ||
    clean.includes('manager') ||
    clean.includes('admin') ||
    clean.includes('lead') ||
    clean.includes('head')
  );
}

export function requireAuth(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  const { token, source } = extractTokenFromRequest(req);
  if (!token) {
    return res.status(401).json({
      ok: false,
      success: false,
      error: 'Authentication required. Please sign in.'
    });
  }
  if (source === 'cookie' && !passesCsrfOriginCheck(req)) {
    return res.status(403).json({
      ok: false,
      success: false,
      error: 'Cross-site state change blocked (CSRF protection).'
    });
  }
  const session = verifySessionToken(token);
  if (!session) {
    return res.status(401).json({
      ok: false,
      success: false,
      error: 'Session expired or invalid. Please sign in again.'
    });
  }
  req.authSession = session;
  return next();
}

export function requireSupervisor(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  if (!req.authSession) {
    return res.status(401).json({
      ok: false,
      success: false,
      error: 'Authentication required'
    });
  }
  if (!isServerSupervisorRole(req.authSession.role)) {
    return res.status(403).json({
      ok: false,
      success: false,
      error: 'Forbidden: supervisor or senior executive role required'
    });
  }
  return next();
}

export function stripExecutiveCredentials(execs: any[] | undefined): any[] {
  if (!Array.isArray(execs)) return [];
  return execs.map((e) => {
    if (!e || typeof e !== 'object') return e;
    const { pin: _pin, pinHash: _pinHash, ...rest } = e;
    return rest;
  });
}

// ============================================================================
// External Content & URL Sanitization
// ============================================================================
export function sanitizeExternalText(value: unknown, maxLength = 2000): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  // Remove dangerous block tags and their inner payload
  text = text.replace(/<\s*(script|iframe|object|embed|style|svg|math)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
  // Strip any remaining HTML tags
  text = text.replace(/<[^>]*>/g, '');
  // Strip javascript: / vbscript: / data:text/html pseudo-schemes
  text = text.replace(/(javascript|vbscript)\s*:/gi, '');
  text = text.replace(/data\s*:\s*text\/html/gi, '');
  return text.trim().slice(0, maxLength);
}

export function sanitizeExternalUrl(value: unknown, allowImageDataUrl = false): string {
  if (!value || typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (allowImageDataUrl && /^data:image\/(jpeg|jpg|png|webp|gif);base64,[a-z0-9+/=]+$/i.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // Invalid URL
  }
  return '';
}

export function normalizeRepIdToken(raw: unknown): string {
  return String(raw || '')
    .trim()
    .replace(/^#/, '')
    .replace(/^0+/, '')
    .toLowerCase();
}

export function matchesSessionIdentity(
  session: AuthSessionProfile,
  candidateName?: string,
  candidateRepId?: string
): boolean {
  const sName = String(session.name || '').trim().toLowerCase();
  const cName = String(candidateName || '').trim().toLowerCase();
  if (sName && cName && sName === cName) return true;

  const sRep = normalizeRepIdToken(session.repId);
  const cRep = normalizeRepIdToken(candidateRepId);
  if (sRep && cRep && sRep === cRep) return true;

  return false;
}
