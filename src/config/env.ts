/**
 * Centralized Browser-Safe Public Environment Configuration
 * Only explicitly public VITE_* variables needed by the browser are read here.
 * Privileged endpoints, secrets, and Sheet/Drive IDs stay server-only.
 */

function readPublicViteEnv(key: string): string {
  try {
    const metaEnv = (import.meta as unknown as { env?: Record<string, unknown> })?.env;
    if (metaEnv && typeof metaEnv[key] === 'string') {
      return (metaEnv[key] as string).trim();
    }
  } catch {
    // Non-Vite runtime fallback
  }

  // Node test runner fallback for public VITE_* env vars only
  try {
    if (typeof process !== 'undefined' && process.env && typeof process.env[key] === 'string') {
      return String(process.env[key]).trim();
    }
  } catch {
    // Browser without process polyfill
  }

  return '';
}

export function getPublicAppUrl(): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin.replace(/\/+$/, '');
  }
  return '';
}

export function getN8nAuditWebhookUrl(): string {
  return readPublicViteEnv('VITE_N8N_WEBHOOK_URL');
}

export function getPerformancePortalConfiguredUrl(): string {
  return readPublicViteEnv('VITE_PERFORMANCE_APP_URL');
}

export function getSupportContactEmail(): string {
  return readPublicViteEnv('VITE_SUPPORT_CONTACT_EMAIL');
}

export function getSupportContactPhone(): string {
  return readPublicViteEnv('VITE_SUPPORT_CONTACT_PHONE');
}

export function getLegacyAppsScriptUrl(): string {
  return readPublicViteEnv('VITE_APPS_SCRIPT_URL');
}
