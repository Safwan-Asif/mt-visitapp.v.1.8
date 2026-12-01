import { UserProfile } from '../types';

let inMemorySessionToken: string | null = null;
let onUnauthorizedCallback: (() => void) | null = null;

export function setAuthSessionToken(token: string | null | undefined): void {
  inMemorySessionToken = token && typeof token === 'string' && token.trim() ? token.trim() : null;
}

export function getAuthSessionToken(): string | null {
  return inMemorySessionToken;
}

export function clearAuthSessionToken(): void {
  inMemorySessionToken = null;
}

export function setOnUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorizedCallback = handler;
}

export function notifyUnauthorizedSession(): void {
  clearAuthSessionToken();
  try {
    localStorage.removeItem('mta_user');
  } catch {
    // Ignore storage access errors
  }
  onUnauthorizedCallback?.();
}

/**
 * Authenticated fetch wrapper:
 * - Sends HttpOnly cookie credentials automatically (`credentials: 'include'`)
 * - Attaches in-memory Bearer token + `X-Requested-With: MARVIZ-AI` CSRF header
 * - Automatically handles HTTP 401 session expiration
 */
let sessionCheckInFlight: Promise<boolean> | null = null;

async function confirmSessionInvalidBeforeLogout(): Promise<void> {
  if (!sessionCheckInFlight) {
    sessionCheckInFlight = (async () => {
      try {
        const headers = new Headers({ 'X-Requested-With': 'MARVIZ-AI' });
        if (inMemorySessionToken) {
          headers.set('Authorization', `Bearer ${inMemorySessionToken}`);
        }
        const checkRes = await fetch('/api/auth/session', {
          method: 'GET',
          headers,
          credentials: 'include'
        });
        return !checkRes.ok;
      } catch {
        // Network error — do not violently log user out offline
        return false;
      } finally {
        sessionCheckInFlight = null;
      }
    })();
  }
  const confirmedInvalid = await sessionCheckInFlight;
  if (confirmedInvalid) {
    notifyUnauthorizedSession();
  }
}

export async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers || {});
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'MARVIZ-AI');
  }
  if (inMemorySessionToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${inMemorySessionToken}`);
  }

  const response = await fetch(input, {
    ...init,
    headers,
    credentials: 'include'
  });

  if (response.status === 401) {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const isAuthProbe =
      urlStr.includes('/api/pjp/verify-pin') ||
      urlStr.includes('/api/auth/login') ||
      urlStr.includes('/api/auth/session');
    if (!isAuthProbe) {
      void confirmSessionInvalidBeforeLogout();
    }
  }

  return response;
}

export async function verifyServerSession(): Promise<{
  authenticated: boolean;
  profile: UserProfile | null;
}> {
  try {
    const res = await apiFetch('/api/auth/session', { method: 'GET' });
    if (!res.ok) {
      clearAuthSessionToken();
      return { authenticated: false, profile: null };
    }
    const data = await res.json().catch(() => null);
    if (!data?.authenticated || !data?.profile?.username) {
      clearAuthSessionToken();
      return { authenticated: false, profile: null };
    }
    if (data.token) {
      setAuthSessionToken(data.token);
    }
    return {
      authenticated: true,
      profile: {
        name: String(data.profile.name),
        username: String(data.profile.username),
        role: String(data.profile.role),
        territory: String(data.profile.territory || ''),
        repId: String(data.profile.repId || '')
      }
    };
  } catch {
    return { authenticated: false, profile: null };
  }
}

export async function logoutServerSession(): Promise<void> {
  try {
    await apiFetch('/api/auth/logout', { method: 'POST' });
  } catch {
    // Non-fatal offline logout cleanup
  } finally {
    clearAuthSessionToken();
    try {
      localStorage.removeItem('mta_user');
    } catch {}
  }
}

/**
 * Strips script/iframe/HTML markup and dangerous URI schemes from externally sourced sheet or webhook strings.
 */
export function sanitizeExternalText(value: unknown, maxLength = 2000): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  text = text.replace(/<\s*(script|iframe|object|embed|style|svg|math)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
  text = text.replace(/<[^>]*>/g, '');
  text = text.replace(/(javascript|vbscript)\s*:/gi, '');
  text = text.replace(/data\s*:\s*text\/html/gi, '');
  return text.trim().slice(0, maxLength);
}

/**
 * Validates external URLs (Drive photos, planogram images, etc.), rejecting javascript:/data:text/html schemes.
 */
export function sanitizeExternalImageUrl(value: unknown, allowImageDataUrl = false): string {
  if (!value || typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (allowImageDataUrl && /^data:image\/(jpeg|jpg|png|webp|gif)(?:;[a-z0-9=_-]+)*;base64,/i.test(trimmed)) {
    const commaIdx = trimmed.indexOf(',');
    const header = trimmed.slice(0, commaIdx + 1);
    const body = trimmed.slice(commaIdx + 1).replace(/\s+/g, '');
    if (body && /^[a-z0-9+/=]+$/i.test(body)) {
      return `${header}${body}`;
    }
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
