import {
  CategoryAuditRecord,
  CategoryType,
  Outlet,
  PlanogramRecord,
  UserProfile
} from '../types';
import { CATEGORIES, MasterOutletOption } from '../constants';
import { PjpVisitRow } from '../data/pjpMasterData';
import { MapOutlet, OutletHealthStatus, VisitStatus } from '../data/data';
import { normalizeSapCode } from './planogramService';
import {
  HydratedCategoryAudit,
  HydratedVisitSummary,
  UnsyncedAuditDraft,
  isConfirmedCategoryAudit
} from './auditPersistenceService';
import {
  OLD_DOHA_PORT_FALLBACK,
  resolveDohaAreaCoords,
  isSyntheticOrOffshoreCoord
} from '../utils/dohaCoords';
import { getDohaDateKey, getDohaWeekday } from '../utils/dohaTime';
import { apiFetch } from '../utils/authSession';

export { OLD_DOHA_PORT_FALLBACK };

const PJP_LIVE_STORAGE_KEY = 'mta_live_pjp_cache_v2';

export type DataSyncState = 'live' | 'empty' | 'stale_cache' | 'unavailable' | 'loading';

export interface SyncedExecutiveProfile {
  repRoster?: string;
  repId: string;
  rawRepId: string;
  name: string;
  username: string;
  territory: string;
  role: string;
}

export interface SyncedCustomerMasterRecord {
  sapCode: string;
  custName: string;
  account: string;
  branch: string;
  area: string;
  channel: 'Hypermarket' | 'Supermarket' | 'Express';
  latitude: number | null;
  longitude: number | null;
  status: string;
}

export interface SyncedAssignmentRecord {
  month: string;
  repId: string;
  executive: string;
  sapCode: string;
  isActive: boolean;
}

export interface SyncedPjpScheduleRecord {
  date: string;
  day: string;
  repId: string;
  executive: string;
  sapCode: string;
  visitOrder: number;
  plannedCategories: string[];
}

export interface SyncedSheet2Visit {
  date: string;
  sapCode: string;
  repId: string;
  visitStatus: string;
}

export interface SyncedSheet2CategoryAudit {
  date: string;
  sapCode: string;
  category: string;
  shareOfShelfPct: number;
  planogramCompliancePct: number;
  oosSkuCount: number;
  needsReview: boolean;
  issuesSummary: string;
}

export interface LivePjpDataset {
  visits: PjpVisitRow[];
  masterOutlets: MasterOutletOption[];
  customerMaster?: SyncedCustomerMasterRecord[];
  assignments?: SyncedAssignmentRecord[];
  scheduleRows?: SyncedPjpScheduleRecord[];
  executives?: SyncedExecutiveProfile[];
  sheet2Visits?: SyncedSheet2Visit[];
  sheet2Audits?: SyncedSheet2CategoryAudit[];
  fetchedAt: number;
  source: string;
  status?: DataSyncState;
  ownerUsername?: string;
  error?: string;
}

let memoryPjpCache: LivePjpDataset | null = null;

function getScopedPjpStorageKey(username?: string): string {
  const clean = String(username || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '_');
  return clean ? `${PJP_LIVE_STORAGE_KEY}_${clean}` : PJP_LIVE_STORAGE_KEY;
}

function hydratePjpFromStorage(ownerUsername?: string): LivePjpDataset | null {
  try {
    if (!ownerUsername) {
      // Never hydrate unscoped shared cache when no authenticated user scope is provided
      return null;
    }
    const scopedKey = getScopedPjpStorageKey(ownerUsername);
    const raw = localStorage.getItem(scopedKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      String(parsed.ownerUsername || '').toLowerCase() === ownerUsername.trim().toLowerCase() &&
      (Array.isArray(parsed.visits) || Array.isArray(parsed.customerMaster))
    ) {
      memoryPjpCache = parsed as LivePjpDataset;
      return memoryPjpCache;
    }
  } catch {
    // Ignore invalid localStorage cache
  }
  return null;
}

export function getFallbackPjpDataset(): LivePjpDataset {
  return {
    visits: [],
    masterOutlets: [],
    customerMaster: [],
    assignments: [],
    scheduleRows: [],
    executives: [],
    sheet2Visits: [],
    sheet2Audits: [],
    fetchedAt: 0,
    source: 'empty',
    status: 'empty'
  };
}

export function normalizeRepIdToken(raw?: string): string {
  return String(raw || '')
    .trim()
    .replace(/^#/, '')
    .replace(/^0+/, '')
    .toLowerCase();
}

export function matchesExecutiveIdentity(
  rowExecutive: string | undefined,
  rowRepId: string | undefined,
  execName: string | undefined,
  execRepId?: string
): boolean {
  const targetName = String(execName || '').trim().toLowerCase();
  const rowName = String(rowExecutive || '').trim().toLowerCase();
  if (targetName && rowName && rowName === targetName) return true;

  const targetRep = normalizeRepIdToken(execRepId);
  const rowRep = normalizeRepIdToken(rowRepId);
  if (targetRep && rowRep && targetRep === rowRep) return true;

  return false;
}

let inFlightPjpPromise: Promise<LivePjpDataset> | null = null;

/**
 * Fetches live 4-tab MT PJP & GeoIntel Google Sheet dataset from backend proxy.
 * Valid empty sheets cleanly overwrite prior cached data; only genuine upstream failures return stale_cache/unavailable.
 */
export async function fetchLivePjpData(
  forceRefresh: boolean = false,
  ownerUsername?: string
): Promise<LivePjpDataset> {
  const normalizedOwner = ownerUsername ? ownerUsername.trim().toLowerCase() : undefined;

  if (
    !forceRefresh &&
    memoryPjpCache &&
    (!normalizedOwner || memoryPjpCache.ownerUsername === normalizedOwner) &&
    memoryPjpCache.status !== 'unavailable' &&
    memoryPjpCache.status !== 'stale_cache' &&
    Date.now() - memoryPjpCache.fetchedAt < 5 * 60 * 1000
  ) {
    return memoryPjpCache;
  }

  if (inFlightPjpPromise) {
    return inFlightPjpPromise;
  }

  const run = (async (): Promise<LivePjpDataset> => {
    let lastError = 'Unable to load PJP Google Sheet data.';
    try {
      const url = forceRefresh ? '/api/pjp/live?force=1' : '/api/pjp/live';
      const res = await apiFetch(url);
      const json = await res.json().catch(() => null);
      if (res.ok && json && json.ok !== false) {
        const customerMaster = Array.isArray(json.customerMaster) ? json.customerMaster : [];
        const assignments = Array.isArray(json.assignments) ? json.assignments : [];
        const scheduleRows = Array.isArray(json.scheduleRows) ? json.scheduleRows : [];
        const executives = Array.isArray(json.executives) ? json.executives : [];
        const visits = Array.isArray(json.visits) ? json.visits : [];
        const masterOutlets = Array.isArray(json.masterOutlets) ? json.masterOutlets : [];
        const sheet2Visits = Array.isArray(json.sheet2Visits) ? json.sheet2Visits : [];
        const sheet2Audits = Array.isArray(json.sheet2Audits) ? json.sheet2Audits : [];

        const isAllEmpty =
          customerMaster.length === 0 &&
          assignments.length === 0 &&
          scheduleRows.length === 0 &&
          executives.length === 0 &&
          visits.length === 0;
        const resolvedStatus: DataSyncState =
          json.status === 'stale_cache'
            ? 'stale_cache'
            : json.status === 'empty' || isAllEmpty
            ? 'empty'
            : 'live';

        const dataset: LivePjpDataset = {
          visits,
          masterOutlets,
          customerMaster,
          assignments,
          scheduleRows,
          executives,
          sheet2Visits,
          sheet2Audits,
          fetchedAt: Number(json.fetchedAt) || Date.now(),
          source: String(json.source || 'live_sheet'),
          status: resolvedStatus,
          ownerUsername: normalizedOwner,
          ...(typeof json.warning === 'string' ? { error: json.warning } : {})
        };

        memoryPjpCache = dataset;
        if (normalizedOwner && resolvedStatus !== 'stale_cache') {
          try {
            localStorage.setItem(getScopedPjpStorageKey(normalizedOwner), JSON.stringify(dataset));
          } catch {
            // Ignore storage quota warnings
          }
        }
        return dataset;
      }
      lastError =
        (json && typeof json.error === 'string' && json.error) ||
        `PJP sync failed (HTTP ${res.status}).`;
    } catch (err: any) {
      lastError = err?.message || lastError;
      console.warn('[PJPService] Live PJP fetch failed:', lastError);
    }

    const priorCached =
      (memoryPjpCache &&
      (!normalizedOwner || memoryPjpCache.ownerUsername === normalizedOwner)
        ? memoryPjpCache
        : null) || hydratePjpFromStorage(normalizedOwner);

    if (priorCached) {
      return {
        ...priorCached,
        status: 'stale_cache',
        source: 'stale_cache',
        error: lastError
      };
    }

    return {
      ...getFallbackPjpDataset(),
      status: 'unavailable',
      source: 'unavailable',
      error: lastError,
      ownerUsername: normalizedOwner
    };
  })();

  inFlightPjpPromise = run;
  try {
    return await run;
  } finally {
    if (inFlightPjpPromise === run) {
      inFlightPjpPromise = null;
    }
  }
}

export function getCachedLivePjpData(ownerUsername?: string): LivePjpDataset {
  const normalizedOwner = ownerUsername ? ownerUsername.trim().toLowerCase() : undefined;
  if (
    memoryPjpCache &&
    (!normalizedOwner || memoryPjpCache.ownerUsername === normalizedOwner)
  ) {
    return memoryPjpCache;
  }
  return hydratePjpFromStorage(normalizedOwner) || getFallbackPjpDataset();
}

export function clearLivePjpCache(ownerUsername?: string): void {
  memoryPjpCache = null;
  try {
    localStorage.removeItem(PJP_LIVE_STORAGE_KEY);
    if (ownerUsername) {
      localStorage.removeItem(getScopedPjpStorageKey(ownerUsername));
    }
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith(`${PJP_LIVE_STORAGE_KEY}_`)) {
        if (!ownerUsername || k === getScopedPjpStorageKey(ownerUsername)) {
          localStorage.removeItem(k);
        }
      }
    }
  } catch {
    // Ignore storage removal errors
  }
}

export function getCachedExecutives(dataset?: LivePjpDataset): SyncedExecutiveProfile[] {
  const ds = dataset || memoryPjpCache || getFallbackPjpDataset();
  return Array.isArray(ds.executives) ? ds.executives : [];
}

export function resolveOutletCoordinates(
  outlet: Pick<Outlet, 'name' | 'branch' | 'address' | 'latitude' | 'longitude'>,
  fallbackIndex: number = 0
): { lat: number; lng: number } {
  if (!isSyntheticOrOffshoreCoord(outlet.latitude, outlet.longitude)) {
    return { lat: outlet.latitude as number, lng: outlet.longitude as number };
  }
  const searchText = `${outlet.name || ''} ${outlet.branch || ''} ${outlet.address || ''}`;
  return resolveDohaAreaCoords(searchText, fallbackIndex);
}

export interface OptimizedRouteLeg {
  fromId: string;
  toId: string;
  distanceMeters: number;
  durationSeconds: number;
}

export interface OptimizedPjpRouteResult {
  orderedIds: string[];
  legs: OptimizedRouteLeg[];
  totalDistanceMeters: number;
  totalDurationSeconds: number;
  encodedPolyline: string;
  origin: { lat: number; lng: number; source: 'gps' | 'old_doha_port' };
  isOptimized?: boolean;
}

export async function optimizePjpRouteWithGoogleMaps(
  origin: { lat: number; lng: number; source: 'gps' | 'old_doha_port' },
  stops: Array<{ id: string; lat: number; lng: number }>,
  options?: { optimizeOrder?: boolean }
): Promise<OptimizedPjpRouteResult> {
  const optimizeOrder = options?.optimizeOrder !== false;
  const response = await apiFetch('/api/pjp/optimize-route', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      origin: { lat: origin.lat, lng: origin.lng },
      stops,
      optimizeOrder
    })
  });

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    throw new Error(
      'Route optimization backend (/api/pjp/optimize-route) is unavailable in static-only hosting; deploy with the Node server.'
    );
  }

  const data = await response.json().catch(() => ({}));

  if (response.status === 429 || data?.quotaExceeded) {
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
    throw new Error(data?.error || 'Google Maps Platform quota reached');
  }

  if (!response.ok || !data?.ok) {
    throw new Error(data?.error || 'Unable to compute optimized driving route');
  }

  return {
    orderedIds: Array.isArray(data.orderedIds) ? data.orderedIds : stops.map((s) => s.id),
    legs: Array.isArray(data.legs) ? data.legs : [],
    totalDistanceMeters: Number(data.totalDistanceMeters || 0),
    totalDurationSeconds: Number(data.totalDurationSeconds || 0),
    encodedPolyline: String(data.encodedPolyline || ''),
    origin
  };
}

function pickScheduleDateForExecutive<T extends { date?: string; day?: string }>(rows: T[]): string {
  if (rows.length === 0) return '';
  const now = new Date();
  const dohaToday = getDohaDateKey(now);

  if (rows.some((r) => r.date === dohaToday)) return dohaToday;

  const todayWeekday = getDohaWeekday(now).toLowerCase();
  const weekdayMatch = rows.find((r) => String(r.day || '').trim().toLowerCase() === todayWeekday);
  if (weekdayMatch?.date) return weekdayMatch.date;

  // Prefer closest future/current date, otherwise most recent past date
  const uniqueDates = Array.from(new Set(rows.map((r) => String(r.date || '')).filter(Boolean))).sort();
  if (uniqueDates.length === 0) return '';
  const nextOrToday = uniqueDates.find((d) => d >= dohaToday);
  return nextOrToday || uniqueDates[uniqueDates.length - 1];
}

/**
 * Builds today's (or active schedule date's) Outlet[] from live 4-tab PJP Google Sheet,
 * using real Customer_Master GPS coordinates & SAP codes for ALL executives.
 */
export function buildExecutiveOutletsFromLivePjp(
  execName: string,
  dataset: LivePjpDataset,
  execRepId?: string,
  audits: Record<string, CategoryAuditRecord> = {}
): Outlet[] {
  const cmBySap = new Map<string, SyncedCustomerMasterRecord>();
  (dataset.customerMaster || []).forEach((cm) => {
    const sap = normalizeSapCode(cm.sapCode);
    if (sap) cmBySap.set(sap, cm);
  });

  // Prefer structured scheduleRows from PJP_Schedule tab
  const schedSource: PjpVisitRow[] =
    Array.isArray(dataset.scheduleRows) && dataset.scheduleRows.length > 0
      ? dataset.scheduleRows.map((sr) => {
          const sap = normalizeSapCode(sr.sapCode);
          const cm = cmBySap.get(sap);
          return {
            date: sr.date,
            day: sr.day,
            repId: sr.repId,
            executive: sr.executive,
            account: cm?.account || '',
            outlet: cm?.custName || `Outlet ${sr.sapCode}`,
            code: sr.sapCode,
            sapCode: sr.sapCode,
            area: cm?.area || cm?.branch || 'Doha',
            visitOrder: sr.visitOrder,
            plannedCategories: sr.plannedCategories,
            latitude: cm?.latitude ?? undefined,
            longitude: cm?.longitude ?? undefined
          };
        })
      : dataset.visits || [];

  const execVisits = schedSource.filter((v) =>
    matchesExecutiveIdentity(v.executive, v.repId, execName, execRepId)
  );

  if (execVisits.length === 0) {
    return [];
  }

  const targetDate = pickScheduleDateForExecutive(execVisits);
  const selectedVisits = targetDate
    ? execVisits.filter((v) => v.date === targetDate)
    : execVisits;

  const sortedVisits = [...selectedVisits].sort(
    (a, b) => (a.visitOrder ?? 999) - (b.visitOrder ?? 999)
  );

  // Deduplicate by SAP Code / outlet name within the selected day
  const seen = new Set<string>();
  const uniqueVisits: PjpVisitRow[] = [];
  sortedVisits.forEach((v) => {
    const sap = normalizeSapCode((v as any).sapCode || v.code);
    const dedupKey = sap || (v.outlet || '').trim().toLowerCase();
    if (!seen.has(dedupKey)) {
      seen.add(dedupKey);
      uniqueVisits.push(v);
    }
  });

  const total = uniqueVisits.length;
  return uniqueVisits.map((v, idx) => {
    const sap = String((v as any).sapCode || v.code || '').trim();
    const cm = cmBySap.get(normalizeSapCode(sap));
    const rawOutletName = cm?.custName || v.outlet;
    const outletName =
      v.account && !rawOutletName.toLowerCase().startsWith(v.account.toLowerCase())
        ? `${v.account} - ${rawOutletName}`
        : rawOutletName;

    const rawLat = cm?.latitude ?? v.latitude;
    const rawLng = cm?.longitude ?? v.longitude;
    const coords =
      !isSyntheticOrOffshoreCoord(rawLat, rawLng)
        ? { lat: Number(rawLat), lng: Number(rawLng) }
        : resolveDohaAreaCoords(`${outletName} ${v.area || ''} ${v.account || ''}`, idx);

    const id = sap
      ? `out-sap-${sap}`
      : `out-pjp-${idx + 1}-${Math.abs(
          (v.executive + rawOutletName)
            .split('')
            .reduce((a, b) => (a << 5) - a + b.charCodeAt(0), 0)
        )}`;

    const progress: Record<CategoryType, 'Not Started' | 'In Progress' | 'Completed'> = {
      'Edible Oil': 'Not Started',
      Flour: 'Not Started',
      Pasta: 'Not Started'
    };

    CATEGORIES.forEach((cat) => {
      const hasAudit =
        Boolean(audits[`${id}_${cat}`]) ||
        Boolean(sap && audits[`out-sap-${sap}_${cat}`]) ||
        Boolean(sap && audits[`${sap}_${cat}`]);
      if (hasAudit) progress[cat] = 'Completed';
    });

    const statuses = Object.values(progress);
    const status: Outlet['status'] = statuses.every((s) => s === 'Completed')
      ? 'Completed'
      : statuses.some((s) => s === 'Completed')
      ? 'In Progress'
      : 'Not Started';

    return {
      id,
      name: outletName,
      code: sap || undefined,
      account: cm?.account || v.account || undefined,
      branch: cm?.branch || v.area || v.account || 'Doha',
      sequence: `${idx + 1} of ${total}`,
      address: `${cm?.area || v.area ? `${cm?.area || v.area}, ` : ''}${
        cm?.account || v.account ? `${cm?.account || v.account}, ` : ''
      }Qatar`,
      status,
      progress,
      latitude: coords.lat,
      longitude: coords.lng
    };
  });
}

/**
 * Reconciles the rep's active PJP Route list cleanly against live PJP_Schedule (#gid=1710652195),
 * preserving category audit progress (from existing outlets + local audits) and manually added
 * unmapped stores while dropping stale fallback INITIAL_OUTLETS.
 */
export function reconcileOutletsWithLivePjp(
  existingOutlets: Outlet[],
  execName: string,
  dataset: LivePjpDataset,
  execRepId?: string,
  audits: Record<string, CategoryAuditRecord> = {}
): Outlet[] {
  const hasLiveSchedule = (dataset.scheduleRows || []).some((s) =>
    matchesExecutiveIdentity(s.executive, s.repId, execName, execRepId)
  ) || (dataset.visits || []).some((v) =>
    matchesExecutiveIdentity(v.executive, v.repId, execName, execRepId)
  );

  if (!hasLiveSchedule) {
    // If live Google Sheet responded cleanly (empty or zero stops for this executive), clear stale scheduled outlets
    // while keeping only manually added unmapped ad-hoc stores unless the dataset is completely empty.
    if (dataset.status === 'live' || dataset.status === 'empty') {
      const manualOnly =
        dataset.status === 'empty' ? [] : existingOutlets.filter((o) => Boolean(o.isUnmapped));
      return manualOnly.length > 0
        ? enrichOutletsWithLivePjpSapCodes(manualOnly, dataset)
        : [];
    }
    const legacyFallbackIds = new Set(['out-1', 'out-2', 'out-3', 'out-4', 'out-5', 'out-6']);
    const cleanedExisting = existingOutlets.filter((o) => !legacyFallbackIds.has(o.id));
    return cleanedExisting.length > 0
      ? enrichOutletsWithLivePjpSapCodes(cleanedExisting, dataset)
      : [];
  }

  const liveScheduledOutlets = buildExecutiveOutletsFromLivePjp(execName, dataset, execRepId);
  const existingBySap = new Map<string, Outlet>();
  const existingById = new Map<string, Outlet>();

  existingOutlets.forEach((o) => {
    existingById.set(o.id, o);
    const sap = normalizeSapCode(o.code || (o.id.startsWith('out-sap-') ? o.id.replace('out-sap-', '') : ''));
    if (sap && !existingBySap.has(sap)) {
      existingBySap.set(sap, o);
    }
  });

  const mergedScheduled = liveScheduledOutlets.map((liveOutlet) => {
    const sap = normalizeSapCode(liveOutlet.code);
    const match =
      existingById.get(liveOutlet.id) ||
      (sap ? existingBySap.get(sap) : undefined);

    const progress: Record<CategoryType, 'Not Started' | 'In Progress' | 'Completed'> = {
      'Edible Oil': match?.progress?.['Edible Oil'] || 'Not Started',
      Flour: match?.progress?.['Flour'] || 'Not Started',
      Pasta: match?.progress?.['Pasta'] || 'Not Started'
    };

    CATEGORIES.forEach((cat) => {
      const hasAudit =
        Boolean(audits[`${liveOutlet.id}_${cat}`]) ||
        Boolean(match && audits[`${match.id}_${cat}`]) ||
        Boolean(sap && audits[`out-sap-${sap}_${cat}`]) ||
        Boolean(sap && audits[`${sap}_${cat}`]);
      if (hasAudit) {
        progress[cat] = 'Completed';
      }
    });

    const statuses = Object.values(progress);
    const status: Outlet['status'] = statuses.every((s) => s === 'Completed')
      ? 'Completed'
      : statuses.some((s) => s === 'Completed' || s === 'In Progress')
      ? 'In Progress'
      : 'Not Started';

    return {
      ...liveOutlet,
      status,
      progress,
      dataConfidence: match?.dataConfidence,
      visitId: match?.visitId
    };
  });

  const scheduledSaps = new Set(
    mergedScheduled.map((o) => normalizeSapCode(o.code)).filter(Boolean)
  );
  const manualUnmapped = existingOutlets.filter((o) => {
    if (!o.isUnmapped) return false;
    const sap = normalizeSapCode(o.code);
    return !sap || !scheduledSaps.has(sap);
  });

  return [...mergedScheduled, ...manualUnmapped];
}

function estimateOosCountFromAudit(audit: CategoryAuditRecord | undefined): number {
  if (!audit) return 0;
  let oosCount = 0;
  if (audit.planogramCompliance?.missingOwnBrands?.length) {
    oosCount += audit.planogramCompliance.missingOwnBrands.length;
  }
  const qa = audit.questionnaireAnswers;
  if (qa && typeof qa === 'object') {
    if (Array.isArray(qa.oosSkus)) oosCount = Math.max(oosCount, qa.oosSkus.length);
    else if (typeof qa.oosCount === 'number') oosCount = Math.max(oosCount, qa.oosCount);
  }
  return oosCount;
}

export function buildAssignedOutletPoolForExecutive(params: {
  executive: UserProfile | null;
  dataset: LivePjpDataset;
  appOutlets: Outlet[];
  audits?: Record<string, CategoryAuditRecord>;
}): Outlet[] {
  const { executive, dataset, appOutlets, audits = {} } = params;
  const execName = executive?.name || '';
  const execRepId = executive?.repId;
  const roleLower = String(executive?.role || '').trim().toLowerCase();
  const isSupervisor =
    roleLower.includes('senior') ||
    roleLower.includes('supervisor') ||
    roleLower.includes('manager') ||
    roleLower.includes('admin') ||
    roleLower.includes('lead') ||
    roleLower.includes('head');

  const cmBySap = new Map<string, SyncedCustomerMasterRecord>();
  (dataset.customerMaster || []).forEach((cm) => {
    const sap = normalizeSapCode(cm.sapCode);
    if (sap) cmBySap.set(sap, cm);
  });

  const existingBySap = new Map<string, Outlet>();
  appOutlets.forEach((o) => {
    const sap = normalizeSapCode(
      o.code || (o.id.startsWith('out-sap-') ? o.id.replace('out-sap-', '') : '')
    );
    if (sap && !existingBySap.has(sap)) {
      existingBySap.set(sap, o);
    }
  });

  const allActiveAssigns = (dataset.assignments || []).filter((a) => a.isActive);
  const scopedRawAssigns = isSupervisor
    ? allActiveAssigns
    : allActiveAssigns.filter((a) =>
        matchesExecutiveIdentity(a.executive, a.repId, execName, execRepId)
      );
  const months = Array.from(new Set(scopedRawAssigns.map((a) => a.month).filter(Boolean))).sort();
  const activeMonth = months.length > 0 ? months[months.length - 1] : '';
  const execAssigns = activeMonth
    ? scopedRawAssigns.filter((a) => a.month === activeMonth)
    : scopedRawAssigns;

  const pool: Outlet[] = [...appOutlets];
  const seenKeys = new Set<string>();
  appOutlets.forEach((o) => {
    const sap = normalizeSapCode(
      o.code || (o.id.startsWith('out-sap-') ? o.id.replace('out-sap-', '') : '')
    );
    seenKeys.add(sap ? `sap:${sap}` : `id:${o.id}`);
  });

  const pushCandidate = (
    candidate: {
      sapCode?: string;
      name: string;
      account?: string;
      branch: string;
      address: string;
      latitude?: number | null;
      longitude?: number | null;
      sequenceLabel?: string;
    },
    idx: number
  ) => {
    const sap = normalizeSapCode(candidate.sapCode);
    const key = sap ? `sap:${sap}` : `name:${candidate.name.trim().toLowerCase()}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);

    const match = sap ? existingBySap.get(sap) : undefined;
    if (match) {
      pool.push(match);
      return;
    }

    const id = sap ? `out-sap-${sap}` : `out-pool-${idx + 1}`;
    const progress: Record<CategoryType, 'Not Started' | 'In Progress' | 'Completed'> = {
      'Edible Oil': 'Not Started',
      Flour: 'Not Started',
      Pasta: 'Not Started'
    };

    CATEGORIES.forEach((cat) => {
      const hasAudit =
        Boolean(audits[`${id}_${cat}`]) ||
        Boolean(sap && audits[`out-sap-${sap}_${cat}`]) ||
        Boolean(sap && audits[`${sap}_${cat}`]);
      if (hasAudit) progress[cat] = 'Completed';
    });

    const statuses = Object.values(progress);
    const status: Outlet['status'] = statuses.every((s) => s === 'Completed')
      ? 'Completed'
      : statuses.some((s) => s === 'Completed')
      ? 'In Progress'
      : 'Not Started';

    const coords = !isSyntheticOrOffshoreCoord(
      candidate.latitude ?? undefined,
      candidate.longitude ?? undefined
    )
      ? { lat: Number(candidate.latitude), lng: Number(candidate.longitude) }
      : resolveDohaAreaCoords(`${candidate.name} ${candidate.branch} ${candidate.address}`, idx);

    pool.push({
      id,
      name: candidate.name,
      code: candidate.sapCode || undefined,
      account: candidate.account || undefined,
      branch: candidate.branch || 'Doha',
      sequence: candidate.sequenceLabel || (isSupervisor ? 'Team Master' : 'Assigned'),
      address: candidate.address || `${candidate.branch || 'Doha'}, Qatar`,
      status,
      progress,
      latitude: coords.lat,
      longitude: coords.lng
    });
  };

  // 1. All active assignments (full authorized team for supervisors; full assigned master for executives)
  execAssigns.forEach((a, idx) => {
    const sap = normalizeSapCode(a.sapCode);
    const cm = cmBySap.get(sap);
    pushCandidate(
      {
        sapCode: cm?.sapCode || a.sapCode,
        name: cm?.custName || `Outlet ${a.sapCode}`,
        account: cm?.account,
        branch: cm?.branch || cm?.area || 'Doha',
        address: cm?.area ? `${cm.area}, Qatar` : 'Doha, Qatar',
        latitude: cm?.latitude,
        longitude: cm?.longitude
      },
      idx
    );
  });

  // 2. All outlets appearing anywhere in the executive's (or team's) full PJP_Schedule cycle (not just today)
  const scopedSchedule = isSupervisor
    ? dataset.scheduleRows || []
    : (dataset.scheduleRows || []).filter((sr) =>
        matchesExecutiveIdentity(sr.executive, sr.repId, execName, execRepId)
      );
  scopedSchedule.forEach((sr, idx) => {
    const sap = normalizeSapCode(sr.sapCode);
    if (!sap) return;
    const cm = cmBySap.get(sap);
    pushCandidate(
      {
        sapCode: cm?.sapCode || sr.sapCode,
        name: cm?.custName || `Outlet ${sr.sapCode}`,
        account: cm?.account,
        branch: cm?.branch || cm?.area || 'Doha',
        address: cm?.area ? `${cm.area}, Qatar` : 'Doha, Qatar',
        latitude: cm?.latitude,
        longitude: cm?.longitude
      },
      idx + 1000
    );
  });

  // 3. Supervisor complete Customer_Master coverage + executive fallback masterOutlets
  if (isSupervisor) {
    (dataset.customerMaster || []).forEach((cm, idx) => {
      if (!cm?.sapCode) return;
      if (cm.status && String(cm.status).trim().toLowerCase() === 'inactive') return;
      pushCandidate(
        {
          sapCode: cm.sapCode,
          name: cm.custName || `Outlet ${cm.sapCode}`,
          account: cm.account,
          branch: cm.branch || cm.area || 'Doha',
          address: cm.area ? `${cm.area}, Qatar` : 'Doha, Qatar',
          latitude: cm.latitude,
          longitude: cm.longitude,
          sequenceLabel: 'Master'
        },
        idx + 5000
      );
    });
  }

  const scopedMasterOutlets = isSupervisor
    ? dataset.masterOutlets || []
    : (dataset.masterOutlets || []).filter((m) =>
        matchesExecutiveIdentity(m.executive, m.repId, execName, execRepId)
      );
  scopedMasterOutlets.forEach((m, idx) => {
    pushCandidate(
      {
        sapCode: m.code,
        name: m.rawName || m.name,
        account: m.account,
        branch: m.branch || 'Doha',
        address: m.address || `${m.branch || 'Doha'}, Qatar`,
        latitude: m.latitude,
        longitude: m.longitude
      },
      idx + 8000
    );
  });

  return pool;
}

export type PjpStopLifecycleStatus =
  | 'Planned'
  | 'In Progress'
  | 'Completed'
  | 'Delayed'
  | 'Missed'
  | 'Non-Planned';

export interface PjpStopLifecycleInfo {
  outletId: string;
  sapCode: string;
  status: PjpStopLifecycleStatus;
  confirmedCategoriesCount: number;
  hasPendingDraft: boolean;
  scheduledDate: string | null;
  completedDate: string | null;
}

export interface PjpScheduleOverdueStop {
  sapCode: string;
  outletName: string;
  scheduledDate: string;
  status: 'Delayed' | 'Missed';
  completedDate: string | null;
}

export interface PjpScheduleLifecycleResult {
  byOutletId: Record<string, PjpStopLifecycleInfo>;
  counts: Record<PjpStopLifecycleStatus, number>;
  overdueStops: PjpScheduleOverdueStop[];
}

function getConfirmedAuditPlanogramScore(
  rec: CategoryAuditRecord | HydratedCategoryAudit | undefined
): number | null {
  if (!rec?.planogramCompliance) return null;
  if (
    !rec.planogramCompliance.hasPlanogram ||
    String(rec.planogramCompliance.overallStatus || '').toUpperCase() === 'NO_PLANOGRAM'
  ) {
    return null;
  }
  return Number.isFinite(rec.planogramCompliance.overallScore)
    ? Math.round(rec.planogramCompliance.overallScore)
    : null;
}

function getConfirmedAuditOosCount(
  rec: CategoryAuditRecord | HydratedCategoryAudit | undefined
): number | null {
  if (!rec) return null;
  const hydrated = rec as Partial<HydratedCategoryAudit>;
  if (
    hydrated.oosSkuCount !== undefined &&
    hydrated.oosSkuCount !== null &&
    Number.isFinite(hydrated.oosSkuCount)
  ) {
    return hydrated.oosSkuCount;
  }
  if (
    rec.planogramCompliance?.hasPlanogram &&
    String(rec.planogramCompliance.overallStatus || '').toUpperCase() !== 'NO_PLANOGRAM'
  ) {
    return Array.isArray(rec.planogramCompliance.missingOwnBrands)
      ? rec.planogramCompliance.missingOwnBrands.length
      : 0;
  }
  return null;
}

/**
 * Derives 6-state PJP lifecycle (`Planned`, `In Progress`, `Completed`, `Delayed`, `Missed`, `Non-Planned`)
 * strictly from live PJP_Schedule + backend-confirmed Sheets V2 visits & category audits.
 * - Unsynced local drafts never mark a stop `Completed` (only `In Progress`).
 * - Partial category audits (<3 confirmed categories today) are `In Progress`, never `Completed`.
 * - Prior-cycle scheduled dates are classified `Delayed` if completed on a later date, else `Missed`.
 */
export function derivePjpScheduleLifecycle(params: {
  executive: UserProfile | null;
  dataset: LivePjpDataset;
  outlets: Outlet[];
  persistedVisits?: HydratedVisitSummary[];
  persistedAudits?: HydratedCategoryAudit[];
  confirmedTodayAudits?: Record<string, CategoryAuditRecord>;
  unsyncedDrafts?: Record<string, UnsyncedAuditDraft>;
  todayDate?: string;
}): PjpScheduleLifecycleResult {
  const {
    executive,
    dataset,
    outlets,
    persistedVisits = [],
    persistedAudits = [],
    confirmedTodayAudits = {},
    unsyncedDrafts = {},
    todayDate = getDohaDateKey()
  } = params;

  const execName = executive?.name || '';
  const execRepId = executive?.repId;

  const cmBySap = new Map<string, SyncedCustomerMasterRecord>();
  (dataset.customerMaster || []).forEach((cm) => {
    const sap = normalizeSapCode(cm.sapCode);
    if (sap) cmBySap.set(sap, cm);
  });

  // Collect executive's schedule rows
  const execScheduleAll = (dataset.scheduleRows || []).filter((s) =>
    matchesExecutiveIdentity(s.executive, s.repId, execName, execRepId)
  );
  const targetTodaySchedDate = pickScheduleDateForExecutive(execScheduleAll) || todayDate;
  const scheduledTodaySaps = new Set<string>(
    execScheduleAll
      .filter((s) => s.date === targetTodaySchedDate)
      .map((s) => normalizeSapCode(s.sapCode))
      .filter(Boolean)
  );

  // Index confirmed completed visit dates by SAP across Sheets V2 visits + confirmed audits (3+ categories)
  const confirmedCatsBySapDate = new Map<string, Set<string>>();
  for (const a of persistedAudits) {
    if (!isConfirmedCategoryAudit(a, unsyncedDrafts)) continue;
    const sap = normalizeSapCode(a.sapCode);
    if (!sap || !a.date) continue;
    const key = `${sap}|${a.date}`;
    const set = confirmedCatsBySapDate.get(key) || new Set<string>();
    set.add(a.category);
    confirmedCatsBySapDate.set(key, set);
  }

  const completedDatesBySap = new Map<string, Set<string>>();
  const markCompletedDate = (sap: string, date: string) => {
    if (!sap || !date) return;
    const set = completedDatesBySap.get(sap) || new Set<string>();
    set.add(date);
    completedDatesBySap.set(sap, set);
  };

  for (const v of persistedVisits) {
    const sap = normalizeSapCode(v.sapCode);
    if (!sap || !v.date) continue;
    const explicitDone = String(v.visitStatus || '').trim().toLowerCase() === 'completed';
    const catCount = Math.max(
      v.categoriesCompleted?.length || 0,
      confirmedCatsBySapDate.get(`${sap}|${v.date}`)?.size || 0
    );
    if (explicitDone || catCount >= 3) {
      markCompletedDate(sap, v.date);
    }
  }
  for (const [key, catSet] of confirmedCatsBySapDate.entries()) {
    if (catSet.size >= 3) {
      const [sap, date] = key.split('|');
      markCompletedDate(sap, date);
    }
  }
  // Fallback Sheet 2 completed visits
  for (const v of dataset.sheet2Visits || []) {
    const sap = normalizeSapCode(v.sapCode);
    if (sap && v.date && String(v.visitStatus || '').trim().toLowerCase() === 'completed') {
      markCompletedDate(sap, v.date);
    }
  }

  const counts: Record<PjpStopLifecycleStatus, number> = {
    Planned: 0,
    'In Progress': 0,
    Completed: 0,
    Delayed: 0,
    Missed: 0,
    'Non-Planned': 0
  };

  const byOutletId: Record<string, PjpStopLifecycleInfo> = {};

  for (const outlet of outlets) {
    const sap = normalizeSapCode(
      outlet.code || (outlet.id.startsWith('out-sap-') ? outlet.id.replace('out-sap-', '') : '')
    );

    const confirmedCatsToday = new Set<string>();
    CATEGORIES.forEach((cat) => {
      const confirmed =
        confirmedTodayAudits[`${outlet.id}_${cat}`] ||
        (sap ? confirmedTodayAudits[`out-sap-${sap}_${cat}`] : undefined) ||
        (sap ? confirmedTodayAudits[`${sap}_${cat}`] : undefined);
      if (confirmed && isConfirmedCategoryAudit(confirmed, unsyncedDrafts)) {
        confirmedCatsToday.add(cat);
      }
    });
    if (sap) {
      const fromHist = confirmedCatsBySapDate.get(`${sap}|${todayDate}`);
      if (fromHist) fromHist.forEach((c) => confirmedCatsToday.add(c));
    }

    const hasPendingDraft = Object.values(unsyncedDrafts).some((d) => {
      if (!d) return false;
      if (d.date && d.date !== todayDate) return false;
      const dSap = normalizeSapCode(d.sapCode);
      return d.outletId === outlet.id || Boolean(sap && dSap && dSap === sap);
    });

    const isScheduledToday =
      !outlet.isUnmapped &&
      outlet.sequence !== 'Ad-Hoc' &&
      (scheduledTodaySaps.size === 0 || (Boolean(sap) && scheduledTodaySaps.has(sap)));

    const visitExplicitCompletedToday =
      Boolean(sap) && (completedDatesBySap.get(sap)?.has(todayDate) || false);

    const confirmedCount = confirmedCatsToday.size;
    let status: PjpStopLifecycleStatus;
    let completedDate: string | null = null;

    if (!isScheduledToday) {
      status = 'Non-Planned';
      if (confirmedCount >= 3 || visitExplicitCompletedToday) {
        completedDate = todayDate;
      }
    } else if (confirmedCount >= 3 || visitExplicitCompletedToday) {
      status = 'Completed';
      completedDate = todayDate;
    } else if (confirmedCount > 0 || hasPendingDraft) {
      status = 'In Progress';
    } else {
      status = 'Planned';
    }

    counts[status] += 1;
    byOutletId[outlet.id] = {
      outletId: outlet.id,
      sapCode: sap,
      status,
      confirmedCategoriesCount: confirmedCount,
      hasPendingDraft,
      scheduledDate: isScheduledToday ? targetTodaySchedDate : null,
      completedDate
    };
  }

  // Evaluate prior days in the current reporting month/cycle for Delayed vs Missed
  const currentMonthPrefix = todayDate.slice(0, 7);
  const overdueStops: PjpScheduleOverdueStop[] = [];
  const seenOverdueKeys = new Set<string>();

  for (const row of execScheduleAll) {
    if (!row.date || row.date >= todayDate) continue;
    if (!row.date.startsWith(currentMonthPrefix)) continue;
    const sap = normalizeSapCode(row.sapCode);
    if (!sap) continue;
    const dedupeKey = `${sap}|${row.date}`;
    if (seenOverdueKeys.has(dedupeKey)) continue;
    seenOverdueKeys.add(dedupeKey);

    const doneDates = completedDatesBySap.get(sap);
    if (doneDates?.has(row.date)) {
      continue; // Completed on time
    }

    const laterDoneDate = doneDates
      ? Array.from(doneDates)
          .filter((d) => d > row.date)
          .sort()[0] || null
      : null;

    const overdueStatus: 'Delayed' | 'Missed' = laterDoneDate ? 'Delayed' : 'Missed';
    counts[overdueStatus] += 1;

    const cm = cmBySap.get(sap);
    overdueStops.push({
      sapCode: sap,
      outletName: cm?.custName || `Outlet ${sap}`,
      scheduledDate: row.date,
      status: overdueStatus,
      completedDate: laterDoneDate
    });
  }

  overdueStops.sort((a, b) => b.scheduledDate.localeCompare(a.scheduledDate));

  return {
    byOutletId,
    counts,
    overdueStops
  };
}

/**
 * Builds live GeoIntel MapOutlet[] from:
 *  - Sheet 1: Executive_Assignments + Customer_Master (exact GPS coords) + PJP_Schedule (today's stops)
 *  - Verified Sheets V2 Persistence: persistedVisits, persistedAudits, confirmedTodayAudits
 *  - Optional Sheet 2 fallback: visits & category_audits (only when Sheets V2 has no record for that outlet)
 * Never fabricates missing KPIs (returns null so UI displays 'N/A'); excludes unsynced drafts from confirmed status/KPIs.
 */
export function buildGeoIntelMapOutlets(params: {
  executive: UserProfile | null;
  dataset: LivePjpDataset;
  appOutlets: Outlet[];
  audits: Record<string, CategoryAuditRecord>;
  persistedVisits?: HydratedVisitSummary[];
  persistedAudits?: HydratedCategoryAudit[];
  confirmedTodayAudits?: Record<string, CategoryAuditRecord>;
  unsyncedDrafts?: Record<string, UnsyncedAuditDraft>;
  useCustomAppRoute?: boolean;
  todayDate?: string;
}): MapOutlet[] {
  const {
    executive,
    dataset,
    appOutlets,
    audits,
    persistedVisits = [],
    persistedAudits = [],
    confirmedTodayAudits = {},
    unsyncedDrafts = {},
    useCustomAppRoute = false,
    todayDate = getDohaDateKey()
  } = params;
  const execName = executive?.name || '';
  const execRepId = executive?.repId;

  const cmBySap = new Map<string, SyncedCustomerMasterRecord>();
  (dataset.customerMaster || []).forEach((cm) => {
    const sap = normalizeSapCode(cm.sapCode);
    if (sap) cmBySap.set(sap, cm);
  });

  // Scope assignments to active executive (and latest month in Executive_Assignments if multiple)
  const rawAssigns = (dataset.assignments || []).filter(
    (a) =>
      a.isActive &&
      matchesExecutiveIdentity(a.executive, a.repId, execName, execRepId)
  );
  const months = Array.from(new Set(rawAssigns.map((a) => a.month).filter(Boolean))).sort();
  const activeMonth = months.length > 0 ? months[months.length - 1] : '';
  const execAssigns = activeMonth
    ? rawAssigns.filter((a) => a.month === activeMonth)
    : rawAssigns;

  // Determine active schedule day & stop order (either user's saved PJP custom route or live sheet PJP_Schedule)
  const execScheduleAll = (dataset.scheduleRows || []).filter((s) =>
    matchesExecutiveIdentity(s.executive, s.repId, execName, execRepId)
  );
  const targetSchedDate = pickScheduleDateForExecutive(execScheduleAll);
  const todaySched = targetSchedDate
    ? execScheduleAll.filter((s) => s.date === targetSchedDate)
    : execScheduleAll;

  const schedOrderBySap = new Map<string, number>();
  if (useCustomAppRoute) {
    appOutlets.forEach((o, idx) => {
      const sap = normalizeSapCode(
        o.code || (o.id.startsWith('out-sap-') ? o.id.replace('out-sap-', '') : '')
      );
      if (sap && !schedOrderBySap.has(sap)) {
        schedOrderBySap.set(sap, idx + 1);
      }
    });
  } else {
    [...todaySched]
      .sort((a, b) => (a.visitOrder ?? 999) - (b.visitOrder ?? 999))
      .forEach((s, idx) => {
        const sap = normalizeSapCode(s.sapCode);
        if (sap && !schedOrderBySap.has(sap)) {
          schedOrderBySap.set(sap, Number(s.visitOrder) || idx + 1);
        }
      });
  }

  // Map local appOutlets by SAP code
  const appBySap = new Map<string, Outlet>();
  appOutlets.forEach((o) => {
    const sap = normalizeSapCode(o.code);
    if (sap) appBySap.set(sap, o);
    if (!sap && o.id.startsWith('out-sap-')) {
      appBySap.set(normalizeSapCode(o.id.replace('out-sap-', '')), o);
    }
  });

  // Index verified Sheets V2 visits & confirmed category audits by SAP
  const v2VisitsBySap = new Map<string, HydratedVisitSummary[]>();
  persistedVisits.forEach((v) => {
    const sap = normalizeSapCode(v.sapCode);
    if (!sap) return;
    const list = v2VisitsBySap.get(sap) || [];
    list.push(v);
    v2VisitsBySap.set(sap, list);
  });

  const v2AuditsBySap = new Map<string, HydratedCategoryAudit[]>();
  persistedAudits.forEach((a) => {
    if (!isConfirmedCategoryAudit(a, unsyncedDrafts)) return;
    const sap = normalizeSapCode(a.sapCode);
    if (!sap) return;
    const list = v2AuditsBySap.get(sap) || [];
    list.push(a);
    v2AuditsBySap.set(sap, list);
  });

  // Map optional Sheet 2 fallback records by SAP code
  const s2VisitBySap = new Map<string, SyncedSheet2Visit>();
  (dataset.sheet2Visits || []).forEach((v) => {
    const sap = normalizeSapCode(v.sapCode);
    if (!sap) return;
    const prev = s2VisitBySap.get(sap);
    if (!prev || v.date >= prev.date) {
      s2VisitBySap.set(sap, v);
    }
  });

  const s2AuditsBySap = new Map<string, Record<string, SyncedSheet2CategoryAudit>>();
  (dataset.sheet2Audits || []).forEach((a) => {
    const sap = normalizeSapCode(a.sapCode);
    if (!sap) return;
    const catKey = a.category.toLowerCase();
    const existingMap = s2AuditsBySap.get(sap) || {};
    const prev = existingMap[catKey];
    if (!prev || a.date >= prev.date) {
      existingMap[catKey] = a;
      s2AuditsBySap.set(sap, existingMap);
    }
  });

  // Assemble union of SAPs assigned + scheduled today + appOutlets with SAP
  const orderedSaps: string[] = [];
  const seenSaps = new Set<string>();
  const pushSap = (raw: string | undefined) => {
    const sap = normalizeSapCode(raw);
    if (sap && !seenSaps.has(sap)) {
      seenSaps.add(sap);
      orderedSaps.push(sap);
    }
  };

  Array.from(schedOrderBySap.entries())
    .sort((a, b) => a[1] - b[1])
    .forEach(([sap]) => pushSap(sap));
  execAssigns.forEach((a) => pushSap(a.sapCode));
  appOutlets.forEach((o) => pushSap(o.code));

  const mapOutlets: MapOutlet[] = [];

  orderedSaps.forEach((sap, idx) => {
    const cm = cmBySap.get(sap);
    const appOutlet = appBySap.get(sap);
    if (!cm && !appOutlet) return;

    const visitOrder = schedOrderBySap.get(sap) ?? null;
    const scheduledForToday =
      visitOrder !== null ||
      (appOutlet !== undefined && appOutlet.sequence !== 'Ad-Hoc' && !appOutlet.isUnmapped);

    const localAuditOutletId = appOutlet?.id || `out-sap-${sap}`;

    // Gather today's CONFIRMED category audits (excluding unsynced local drafts)
    const confirmedTodayCats: Partial<Record<CategoryType, CategoryAuditRecord>> = {};
    CATEGORIES.forEach((cat) => {
      const fromConfirmedMap =
        confirmedTodayAudits[`${localAuditOutletId}_${cat}`] ||
        confirmedTodayAudits[`out-sap-${sap}_${cat}`] ||
        confirmedTodayAudits[`${sap}_${cat}`];
      const fromAuditsProp =
        audits[`${localAuditOutletId}_${cat}`] ||
        audits[`out-sap-${sap}_${cat}`] ||
        (cm?.sapCode ? audits[`${cm.sapCode}_${cat}`] : undefined);

      const chosen = fromConfirmedMap || (fromAuditsProp && isConfirmedCategoryAudit(fromAuditsProp, unsyncedDrafts) ? fromAuditsProp : undefined);
      if (chosen) {
        confirmedTodayCats[cat] = chosen;
      }
    });

    // Confirmed historical Sheets V2 audits for this outlet
    const v2List = v2AuditsBySap.get(sap) || [];
    const v2Visits = v2VisitsBySap.get(sap) || [];
    const v2ByCatLatest: Partial<Record<CategoryType, HydratedCategoryAudit>> = {};
    const v2DatesSet = new Set<string>();

    for (const rec of v2List) {
      if (rec.date) v2DatesSet.add(rec.date);
      if (rec.date === todayDate && !confirmedTodayCats[rec.category]) {
        confirmedTodayCats[rec.category] = rec;
      }
      const prev = v2ByCatLatest[rec.category];
      const prevKey = prev ? `${prev.date}|${prev.syncedAt || prev.timestamp || ''}` : '';
      const nextKey = `${rec.date}|${rec.syncedAt || rec.timestamp || ''}`;
      if (!prev || nextKey >= prevKey) {
        v2ByCatLatest[rec.category] = rec;
      }
    }

    const s2AuditMap = s2AuditsBySap.get(sap) || {};
    const s2Visit = s2VisitBySap.get(sap);

    const flourRec = confirmedTodayCats['Flour'] || v2ByCatLatest['Flour'];
    const oilRec = confirmedTodayCats['Edible Oil'] || v2ByCatLatest['Edible Oil'];
    const pastaRec = confirmedTodayCats['Pasta'] || v2ByCatLatest['Pasta'];

    const s2Flour = !flourRec ? s2AuditMap['flour'] : undefined;
    const s2Oil = !oilRec ? s2AuditMap['edible oil'] || s2AuditMap['oil'] : undefined;
    const s2Pasta = !pastaRec ? s2AuditMap['pasta'] : undefined;

    const resolveCatSos = (
      rec?: CategoryAuditRecord,
      s2?: SyncedSheet2CategoryAudit
    ): number | null => {
      if (rec) {
        const val = rec.shareOfShelfPct ?? rec.primarySharePct;
        return val !== undefined && val !== null && Number.isFinite(val) ? Math.round(val) : null;
      }
      if (s2 && Number.isFinite(s2.shareOfShelfPct)) {
        return Math.round(s2.shareOfShelfPct);
      }
      return null;
    };

    const flourSosPct = resolveCatSos(flourRec, s2Flour);
    const edibleOilSosPct = resolveCatSos(oilRec, s2Oil);
    const pastaSosPct = resolveCatSos(pastaRec, s2Pasta);

    const sosValues = [flourSosPct, edibleOilSosPct, pastaSosPct].filter(
      (v): v is number => v !== null
    );
    const hasAuditHistory =
      sosValues.length > 0 ||
      v2List.length > 0 ||
      Object.keys(confirmedTodayCats).length > 0 ||
      Object.keys(s2AuditMap).length > 0;

    const avgSos =
      sosValues.length > 0 ? sosValues.reduce((a, b) => a + b, 0) / sosValues.length : null;
    const sosScore =
      avgSos !== null ? Number(Math.min(5, Math.max(0, (avgSos / 100) * 6.5)).toFixed(1)) : null;

    const pgValues: number[] = [];
    [flourRec, oilRec, pastaRec].forEach((r) => {
      const score = getConfirmedAuditPlanogramScore(r);
      if (score !== null) pgValues.push(score);
    });
    [s2Flour, s2Oil, s2Pasta].forEach((r) => {
      if (r && Number.isFinite(r.planogramCompliancePct) && r.planogramCompliancePct > 0) {
        pgValues.push(Math.round(r.planogramCompliancePct));
      }
    });
    const planogramPercentage =
      pgValues.length > 0
        ? Math.round(pgValues.reduce((a, b) => a + b, 0) / pgValues.length)
        : null;

    const oosValues: number[] = [];
    [flourRec, oilRec, pastaRec].forEach((r) => {
      const oos = getConfirmedAuditOosCount(r);
      if (oos !== null) oosValues.push(oos);
    });
    [s2Flour, s2Oil, s2Pasta].forEach((r) => {
      if (r && Number.isFinite(r.oosSkuCount)) {
        oosValues.push(r.oosSkuCount);
      }
    });
    const oosSkuCount =
      oosValues.length > 0 ? oosValues.reduce((a, b) => a + b, 0) : null;

    // Prior-date baseline for trend comparison (strictly null when no prior audited date exists)
    const sortedAuditDates = Array.from(v2DatesSet).sort();
    const priorDate = sortedAuditDates.length >= 2 ? sortedAuditDates[sortedAuditDates.length - 2] : '';
    let previousSosScore: number | null = null;
    let previousPlanogramPercentage: number | null = null;
    if (priorDate) {
      const priorAudits = v2List.filter((a) => a.date === priorDate);
      const priorSosVals = priorAudits
        .map((a) => a.shareOfShelfPct ?? a.primarySharePct)
        .filter((v): v is number => v !== undefined && v !== null && Number.isFinite(v));
      if (priorSosVals.length > 0) {
        const priorAvg = priorSosVals.reduce((a, b) => a + b, 0) / priorSosVals.length;
        previousSosScore = Number(Math.min(5, Math.max(0, (priorAvg / 100) * 6.5)).toFixed(1));
      }
      const priorPgVals = priorAudits
        .map((a) => getConfirmedAuditPlanogramScore(a))
        .filter((v): v is number => v !== null);
      if (priorPgVals.length > 0) {
        previousPlanogramPercentage = Math.round(
          priorPgVals.reduce((a, b) => a + b, 0) / priorPgVals.length
        );
      }
    }

    let healthStatus: OutletHealthStatus = 'healthy';
    if (hasAuditHistory) {
      if (
        (oosSkuCount !== null && oosSkuCount >= 4) ||
        (planogramPercentage !== null && planogramPercentage < 70) ||
        sosValues.some((v) => v < 40)
      ) {
        healthStatus = 'critical';
      } else if (
        (oosSkuCount !== null && oosSkuCount >= 1) ||
        (planogramPercentage !== null && planogramPercentage < 82) ||
        sosValues.some((v) => v <= 50)
      ) {
        healthStatus = 'attention';
      }
    }

    // Today's visit completion strictly requires TODAY's confirmed completion (never historical dates!)
    const confirmedTodayCatCount = Object.keys(confirmedTodayCats).length;
    const confirmedV2VisitTodayCompleted = v2Visits.some(
      (v) =>
        v.date === todayDate &&
        (String(v.visitStatus || '').trim().toLowerCase() === 'completed' ||
          (v.categoriesCompleted?.length || 0) >= 3)
    );
    const completedToday = confirmedTodayCatCount >= 3 || confirmedV2VisitTodayCompleted;

    const visitStatus: VisitStatus = completedToday
      ? 'completed'
      : scheduledForToday
      ? 'planned'
      : 'unscheduled';

    const candidateDates = [
      confirmedTodayCatCount > 0 ? todayDate : '',
      ...v2List.map((a) => a.date),
      ...v2Visits.map((v) => v.date),
      s2Visit?.date || '',
      s2Flour?.date || '',
      s2Oil?.date || '',
      s2Pasta?.date || ''
    ]
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
      .sort();
    const latestDate = candidateDates[candidateDates.length - 1] || '';

    const rawLat = cm?.latitude ?? appOutlet?.latitude;
    const rawLng = cm?.longitude ?? appOutlet?.longitude;
    const coords = !isSyntheticOrOffshoreCoord(rawLat, rawLng)
      ? { lat: Number(rawLat), lng: Number(rawLng) }
      : resolveDohaAreaCoords(
          `${cm?.custName || appOutlet?.name || ''} ${cm?.area || appOutlet?.branch || ''}`,
          idx
        );

    const issues: string[] = [];
    if (hasAuditHistory) {
      if (oosSkuCount !== null && oosSkuCount > 0) {
        issues.push(`${oosSkuCount} SKU${oosSkuCount > 1 ? 's' : ''} out of stock`);
      }
      if (flourSosPct !== null && flourSosPct <= 50) {
        issues.push(`Flour SOS at ${flourSosPct}% (target >50%)`);
      }
      if (edibleOilSosPct !== null && edibleOilSosPct <= 50) {
        issues.push(`Edible Oil SOS at ${edibleOilSosPct}% (target >50%)`);
      }
      if (pastaSosPct !== null && pastaSosPct <= 50) {
        issues.push(`Pasta SOS at ${pastaSosPct}% (target >50%)`);
      }
    }

    mapOutlets.push({
      id: appOutlet?.id || `out-sap-${sap}`,
      sapCode: cm?.sapCode || appOutlet?.code || sap,
      hasAuditHistory,
      name: cm?.custName || appOutlet?.name || `Outlet ${sap}`,
      area: cm?.area || appOutlet?.branch || 'Doha',
      channel: cm?.channel || 'Hypermarket',
      latitude: coords.lat,
      longitude: coords.lng,
      visitStatus,
      healthStatus,
      scheduledForToday,
      visitOrder,
      sosScore,
      previousSosScore,
      flourSosPct,
      edibleOilSosPct,
      pastaSosPct,
      planogramPercentage,
      previousPlanogramPercentage,
      oosSkuCount,
      lastVisitDate: latestDate,
      issues
    });
  });

  // Include any unmapped / ad-hoc appOutlets that don't have a SAP code yet
  appOutlets.forEach((o, idx) => {
    const sap = normalizeSapCode(o.code);
    if (sap && seenSaps.has(sap)) return;
    if (mapOutlets.some((m) => m.id === o.id)) return;
    const coords = resolveOutletCoordinates(o, idx + mapOutlets.length);

    const confirmedCatAudits = CATEGORIES.map(
      (cat) =>
        confirmedTodayAudits[`${o.id}_${cat}`] ||
        (audits[`${o.id}_${cat}`] && isConfirmedCategoryAudit(audits[`${o.id}_${cat}`], unsyncedDrafts)
          ? audits[`${o.id}_${cat}`]
          : undefined)
    ).filter((r): r is CategoryAuditRecord => Boolean(r));

    const allCompleted = confirmedCatAudits.length >= 3;
    const hasAuditHistory = confirmedCatAudits.length > 0;

    mapOutlets.push({
      id: o.id,
      sapCode: o.code,
      hasAuditHistory,
      name: o.name,
      area: o.branch || o.address || 'Doha',
      channel: 'Supermarket',
      latitude: coords.lat,
      longitude: coords.lng,
      visitStatus: allCompleted ? 'completed' : o.isUnmapped || o.sequence === 'Ad-Hoc' ? 'unscheduled' : 'planned',
      healthStatus: 'healthy',
      scheduledForToday: !o.isUnmapped && o.sequence !== 'Ad-Hoc',
      visitOrder: useCustomAppRoute ? idx + 1 : null,
      sosScore: null,
      previousSosScore: null,
      flourSosPct: null,
      edibleOilSosPct: null,
      pastaSosPct: null,
      planogramPercentage: null,
      previousPlanogramPercentage: null,
      oosSkuCount: null,
      lastVisitDate: hasAuditHistory ? todayDate : '',
      issues: []
    });
  });

  return mapOutlets;
}

/**
 * Attaches/updates SAP Code on existing Outlet objects by matching against live PJP MT master records,
 * preserving visit progress & audit status intact.
 */
export function enrichOutletsWithLivePjpSapCodes(
  outlets: Outlet[],
  dataset: LivePjpDataset
): Outlet[] {
  const master = dataset.masterOutlets || [];

  return outlets.map((o, idx) => {
    const needsCoordRepair = isSyntheticOrOffshoreCoord(o.latitude, o.longitude);
    const repairedCoords = needsCoordRepair ? resolveOutletCoordinates(o, idx) : null;

    if (o.code && normalizeSapCode(o.code)) {
      const matchedCm = (dataset.customerMaster || []).find(
        (cm) => normalizeSapCode(cm.sapCode) === normalizeSapCode(o.code)
      );
      if (
        matchedCm &&
        !isSyntheticOrOffshoreCoord(
          matchedCm.latitude ?? undefined,
          matchedCm.longitude ?? undefined
        )
      ) {
        return {
          ...o,
          latitude: Number(matchedCm.latitude),
          longitude: Number(matchedCm.longitude)
        };
      }
      return repairedCoords
        ? { ...o, latitude: repairedCoords.lat, longitude: repairedCoords.lng }
        : o;
    }

    const nameNorm = o.name.trim().toLowerCase();
    const branchNorm = (o.branch || '').trim().toLowerCase();

    const matched = master.find((m) => {
      if (!m.code) return false;
      const mRaw = (m.rawName || m.name || '').trim().toLowerCase();
      const mName = (m.name || '').trim().toLowerCase();
      if (mRaw === nameNorm || mName === nameNorm) return true;
      if (
        branchNorm &&
        mRaw.includes(branchNorm) &&
        (!o.account || (m.account || '').toLowerCase() === o.account.toLowerCase())
      ) {
        return true;
      }
      return false;
    });

    if (!matched?.code) {
      return repairedCoords
        ? { ...o, latitude: repairedCoords.lat, longitude: repairedCoords.lng }
        : o;
    }

    const lat = !isSyntheticOrOffshoreCoord(matched.latitude, matched.longitude)
      ? Number(matched.latitude)
      : repairedCoords?.lat ?? o.latitude;
    const lng = !isSyntheticOrOffshoreCoord(matched.latitude, matched.longitude)
      ? Number(matched.longitude)
      : repairedCoords?.lng ?? o.longitude;

    return {
      ...o,
      code: matched.code,
      account: o.account || matched.account,
      latitude: lat,
      longitude: lng
    };
  });
}

/**
 * Summarizes SAP Code match status across a PJP outlet list and the active Planograms list.
 */
export function summarizeSapPlanogramMatches(
  outlets: Outlet[],
  planograms: PlanogramRecord[]
): {
  matchedOutletsCount: number;
  totalOutletsCount: number;
  matchedSapCodes: Set<string>;
} {
  const activePlanSaps = new Set(
    planograms
      .filter((p) => p.status === 'active')
      .map((p) => normalizeSapCode(p.sap_code))
      .filter(Boolean)
  );

  const matchedSapCodes = new Set<string>();
  let matchedOutletsCount = 0;

  outlets.forEach((o) => {
    const sap = normalizeSapCode(o.code);
    if (sap && activePlanSaps.has(sap)) {
      matchedSapCodes.add(sap);
      matchedOutletsCount++;
    }
  });

  return {
    matchedOutletsCount,
    totalOutletsCount: outlets.length,
    matchedSapCodes
  };
}

export interface SavedCustomPjpRoute {
  date: string; // YYYY-MM-DD in Asia/Qatar
  orderedIds: string[];
  notice?: string;
  totalDistanceMeters?: number;
  totalDurationSeconds?: number;
  legs?: OptimizedRouteLeg[];
  encodedPolyline?: string;
  origin?: { lat: number; lng: number; source: 'gps' | 'old_doha_port' };
  isOptimized?: boolean;
}

export function getTodayDohaDateKey(): string {
  return getDohaDateKey();
}

export function loadTodayCustomPjpRoute(username?: string): SavedCustomPjpRoute | null {
  if (!username) return null;
  const key = `mta_custom_pjp_${username}`;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const todayKey = getTodayDohaDateKey();

    // Legacy boolean flag ('1') has no date stamp — expire it cleanly so schedule resets properly
    if (raw === '1') {
      localStorage.removeItem(key);
      return null;
    }

    const parsed = JSON.parse(raw) as Partial<SavedCustomPjpRoute>;
    if (
      parsed &&
      parsed.date === todayKey &&
      Array.isArray(parsed.orderedIds) &&
      parsed.orderedIds.length > 0
    ) {
      const validOrigin =
        parsed.origin &&
        Number.isFinite(parsed.origin.lat) &&
        Number.isFinite(parsed.origin.lng)
          ? {
              lat: Number(parsed.origin.lat),
              lng: Number(parsed.origin.lng),
              source:
                parsed.origin.source === 'gps' ? ('gps' as const) : ('old_doha_port' as const)
            }
          : undefined;
      return {
        date: parsed.date,
        orderedIds: parsed.orderedIds.map((id) => String(id)),
        notice: typeof parsed.notice === 'string' ? parsed.notice : undefined,
        totalDistanceMeters:
          typeof parsed.totalDistanceMeters === 'number' ? parsed.totalDistanceMeters : undefined,
        totalDurationSeconds:
          typeof parsed.totalDurationSeconds === 'number' ? parsed.totalDurationSeconds : undefined,
        legs: Array.isArray(parsed.legs) ? parsed.legs : undefined,
        encodedPolyline:
          typeof parsed.encodedPolyline === 'string' ? parsed.encodedPolyline : undefined,
        origin: validOrigin,
        isOptimized: typeof parsed.isOptimized === 'boolean' ? parsed.isOptimized : undefined
      };
    }

    // Expired from a previous Doha calendar date -> auto-reset
    localStorage.removeItem(key);
    return null;
  } catch {
    try {
      localStorage.removeItem(key);
    } catch {}
    return null;
  }
}

export function saveTodayCustomPjpRoute(
  username: string | undefined,
  payload: Omit<SavedCustomPjpRoute, 'date'> & { date?: string }
): void {
  if (!username) return;
  try {
    const record: SavedCustomPjpRoute = {
      ...payload,
      date: payload.date || getTodayDohaDateKey()
    };
    localStorage.setItem(`mta_custom_pjp_${username}`, JSON.stringify(record));
  } catch {
    // Ignore storage quota warnings
  }
}

export function clearTodayCustomPjpRoute(username?: string): void {
  if (!username) return;
  try {
    localStorage.removeItem(`mta_custom_pjp_${username}`);
  } catch {
    // Ignore storage errors
  }
}

export function loadTodayBaselinePjpRoute(
  username: string | undefined,
  orderedSignature: string
): OptimizedPjpRouteResult | null {
  const key = `mta_baseline_pjp_${username || 'anon'}`;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const todayKey = getTodayDohaDateKey();
    if (
      parsed &&
      parsed.date === todayKey &&
      parsed.signature === orderedSignature &&
      Array.isArray(parsed.orderedIds) &&
      parsed.origin &&
      Number.isFinite(parsed.origin.lat) &&
      Number.isFinite(parsed.origin.lng)
    ) {
      return {
        orderedIds: parsed.orderedIds.map((id: unknown) => String(id)),
        legs: Array.isArray(parsed.legs) ? parsed.legs : [],
        totalDistanceMeters: Number(parsed.totalDistanceMeters || 0),
        totalDurationSeconds: Number(parsed.totalDurationSeconds || 0),
        encodedPolyline: String(parsed.encodedPolyline || ''),
        origin: {
          lat: Number(parsed.origin.lat),
          lng: Number(parsed.origin.lng),
          source: parsed.origin.source === 'gps' ? 'gps' : 'old_doha_port'
        },
        isOptimized: false
      };
    }
    if (parsed?.date && parsed.date !== todayKey) {
      localStorage.removeItem(key);
    }
    return null;
  } catch {
    return null;
  }
}

export function saveTodayBaselinePjpRoute(
  username: string | undefined,
  orderedSignature: string,
  route: OptimizedPjpRouteResult
): void {
  const key = `mta_baseline_pjp_${username || 'anon'}`;
  try {
    localStorage.setItem(
      key,
      JSON.stringify({
        date: getTodayDohaDateKey(),
        signature: orderedSignature,
        orderedIds: route.orderedIds,
        legs: route.legs,
        totalDistanceMeters: route.totalDistanceMeters,
        totalDurationSeconds: route.totalDurationSeconds,
        encodedPolyline: route.encodedPolyline,
        origin: route.origin
      })
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function applySavedRouteOrder(scheduledOutlets: Outlet[], orderedIds: string[]): Outlet[] {
  if (!orderedIds || orderedIds.length === 0 || scheduledOutlets.length === 0) {
    return scheduledOutlets;
  }

  const byId = new Map<string, Outlet>();
  scheduledOutlets.forEach((o) => byId.set(o.id, o));

  const seen = new Set<string>();
  const ordered: Outlet[] = [];

  orderedIds.forEach((id) => {
    const match = byId.get(id);
    if (match && !seen.has(match.id)) {
      seen.add(match.id);
      ordered.push(match);
    }
  });

  // Append any newly added scheduled stops not yet in orderedIds
  scheduledOutlets.forEach((o) => {
    if (!seen.has(o.id)) {
      seen.add(o.id);
      ordered.push(o);
    }
  });

  const total = ordered.length;
  return ordered.map((o, idx) => ({
    ...o,
    sequence: `${idx + 1} of ${total}`
  }));
}

