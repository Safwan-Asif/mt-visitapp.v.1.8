import { CategoryType, Outlet } from '../types';
import { AppTab } from '../components/NavigationShell';

export const ROUTES = {
  ROOT: '/',
  LOGIN: '/login',
  GEOINTEL: '/geointel',
  OVERVIEW: '/overview',
  TODAY: '/today',
  PJP: '/pjp',
  PJP_ROUTE: '/pjp/route/:routeId',
  OUTLETS: '/outlets',
  OUTLET_DETAIL: '/outlets/:outletId',
  OUTLET_AUDIT: '/outlets/:outletId/audit',
  VISITS: '/visits',
  VISIT_DETAIL: '/visits/:visitId',
  GALLERY: '/gallery',
  PLANOGRAMS: '/planograms',
  CATALOGUE: '/catalogue',
  MORE: '/more',
  REQUESTS: '/requests',
  PERFORMANCE: '/performance',
  SETTINGS: '/settings',
  SUPPORT: '/support'
} as const;

export const ALLOWED_PJP_ROUTE_SLUGS = new Set(['today', 'scheduled', 'custom']);

const SENSITIVE_QUERY_KEYS = new Set([
  'pin',
  'token',
  'secret',
  'password',
  'passwd',
  'session',
  'auth',
  'authorization',
  'key',
  'apikey',
  'api_key',
  'cookie',
  'jwt'
]);

const KNOWN_PROTECTED_PATTERNS: RegExp[] = [
  /^\/geointel$/,
  /^\/overview$/,
  /^\/today$/,
  /^\/pjp$/,
  /^\/pjp\/route\/[^/?#]+$/,
  /^\/outlets$/,
  /^\/outlets\/[^/?#]+$/,
  /^\/outlets\/[^/?#]+\/audit$/,
  /^\/visits$/,
  /^\/visits\/[^/?#]+$/,
  /^\/gallery$/,
  /^\/planograms$/,
  /^\/catalogue$/,
  /^\/more$/,
  /^\/requests$/,
  /^\/performance$/,
  /^\/settings$/,
  /^\/support$/
];

export function isValidPjpRouteId(routeId?: string | null): boolean {
  if (!routeId) return false;
  const trimmed = routeId.trim().toLowerCase();
  if (ALLOWED_PJP_ROUTE_SLUGS.has(trimmed)) return true;
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed);
}

export function buildPjpRoutePath(routeId: string = 'today'): string {
  const safeId = isValidPjpRouteId(routeId) ? routeId.trim() : 'today';
  return `/pjp/route/${encodeURIComponent(safeId)}`;
}

export function buildOutletPath(outletId: string): string {
  return `/outlets/${encodeURIComponent(String(outletId || '').trim())}`;
}

export function categoryToQuerySlug(category: CategoryType): string {
  switch (category) {
    case 'Flour':
      return 'flour';
    case 'Edible Oil':
      return 'edible_oil';
    case 'Pasta':
      return 'pasta';
  }
}

export function parseCategoryFromQuerySlug(raw?: string | null): CategoryType | null {
  if (!raw) return null;
  const clean = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (clean === 'flour') return 'Flour';
  if (clean === 'edible_oil' || clean === 'oil') return 'Edible Oil';
  if (clean === 'pasta') return 'Pasta';
  return null;
}

export function buildOutletAuditPath(outletId: string, category?: CategoryType): string {
  const base = `/outlets/${encodeURIComponent(String(outletId || '').trim())}/audit`;
  if (!category) return base;
  return `${base}?category=${encodeURIComponent(categoryToQuerySlug(category))}`;
}

export function buildVisitDetailPath(visitId: string): string {
  return `/visits/${encodeURIComponent(String(visitId || '').trim())}`;
}

export function getOutletRouteParam(outlet: Pick<Outlet, 'id' | 'code'>): string {
  return String(outlet.id || outlet.code || '').trim();
}

export function sanitizeUrlQueryValue(raw?: string | null, maxLen = 120): string {
  if (!raw) return '';
  const cleaned = String(raw)
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim();
  if (!cleaned) return '';
  const lower = cleaned.toLowerCase();
  if (lower.startsWith('data:') || lower.startsWith('blob:') || lower.startsWith('javascript:')) {
    return '';
  }
  if (cleaned.length > maxLen) return cleaned.slice(0, maxLen);
  return cleaned;
}

export function filterSafeSearchParams(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams();
  params.forEach((value, key) => {
    const cleanKey = key.trim();
    if (!cleanKey || SENSITIVE_QUERY_KEYS.has(cleanKey.toLowerCase())) return;
    const safeVal = sanitizeUrlQueryValue(value, 240);
    if (safeVal) next.set(cleanKey, safeVal);
  });
  return next;
}

/**
 * Strictly validates an internal post-login redirect destination.
 * Blocks protocol-relative URLs (//), backslashes, external origins, script URLs,
 * /login redirect loops, and strips sensitive/oversized query params.
 */
export function validateInternalRedirect(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return ROUTES.GEOINTEL;

  let candidate = raw.trim();
  if (!candidate || candidate.length > 1024) return ROUTES.GEOINTEL;

  // Reject raw backslashes or control characters
  if (/[\u0000-\u001F\u007F\\]/.test(candidate)) return ROUTES.GEOINTEL;

  // Must start with single slash and never //
  if (!candidate.startsWith('/') || candidate.startsWith('//')) {
    return ROUTES.GEOINTEL;
  }

  // Decode path segment check (still reject encoded // or backslashes)
  try {
    const parsed = new URL(candidate, 'https://marviz.local');
    if (parsed.origin !== 'https://marviz.local') {
      return ROUTES.GEOINTEL;
    }

    let pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    // Reject decoded backslashes or double slashes
    if (pathname.includes('//') || pathname.includes('\\')) {
      return ROUTES.GEOINTEL;
    }

    if (
      pathname === '/' ||
      pathname === ROUTES.LOGIN ||
      pathname.startsWith(`${ROUTES.LOGIN}/`) ||
      pathname.startsWith('/api/') ||
      pathname.startsWith('/assets/')
    ) {
      return ROUTES.GEOINTEL;
    }

    const isKnown = KNOWN_PROTECTED_PATTERNS.some((re) => re.test(pathname));
    if (!isKnown) {
      return ROUTES.GEOINTEL;
    }

    // Extra validation for /pjp/route/:routeId
    if (pathname.startsWith('/pjp/route/')) {
      const routeId = decodeURIComponent(pathname.slice('/pjp/route/'.length));
      if (!isValidPjpRouteId(routeId)) {
        return ROUTES.PJP;
      }
    }

    const safeParams = filterSafeSearchParams(parsed.searchParams);
    const qs = safeParams.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  } catch {
    return ROUTES.GEOINTEL;
  }
}

export function getActiveTabFromPathname(pathname: string): AppTab {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === ROUTES.GEOINTEL) return 'map';
  if (clean === ROUTES.OVERVIEW) return 'home';
  if (clean === ROUTES.TODAY) return 'today';
  if (clean === ROUTES.PJP || clean.startsWith('/pjp/')) return 'pjp';
  return 'more';
}

export function getRouteForAppTab(tab: AppTab): string {
  switch (tab) {
    case 'map':
      return ROUTES.GEOINTEL;
    case 'home':
      return ROUTES.OVERVIEW;
    case 'today':
      return ROUTES.TODAY;
    case 'pjp':
      return ROUTES.PJP;
    case 'more':
    default:
      return ROUTES.MORE;
  }
}

export function matchOutletByRouteParam(
  outletPool: Outlet[],
  rawParam?: string | null
): Outlet | undefined {
  if (!rawParam) return undefined;
  let decoded = rawParam.trim();
  try {
    decoded = decodeURIComponent(decoded).trim();
  } catch {
    // use raw trimmed
  }
  if (!decoded) return undefined;
  const lower = decoded.toLowerCase();
  const sapStripped = lower.startsWith('out-sap-')
    ? lower.slice('out-sap-'.length)
    : lower.startsWith('sap-')
    ? lower.slice('sap-'.length)
    : lower;

  return (
    outletPool.find((o) => o.id.toLowerCase() === lower) ||
    outletPool.find((o) => String(o.code || '').trim().toLowerCase() === lower) ||
    outletPool.find((o) => String(o.code || '').trim().toLowerCase() === sapStripped) ||
    outletPool.find((o) => o.id.toLowerCase() === `out-sap-${sapStripped}`)
  );
}
