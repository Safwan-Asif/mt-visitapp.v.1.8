import {
  CategoryAuditRecord,
  CategoryType,
  Outlet,
  PlanogramComplianceResult,
  UserProfile,
  VisionJobStatus,
  VisionProcessingStage
} from '../types';
import { CATEGORIES, CATEGORY_BRANDS } from '../constants';
import { normalizeSapCode } from './planogramService';
import { normalizeBrandAlias, PLANOGRAM_OWN_BRANDS } from '../config/planogramConfig';
import { getDohaDateKey } from '../utils/dohaTime';
import {
  sanitizeExternalImageUrl,
  sanitizeExternalText
} from '../utils/authSession';
import type { OrchestratedAuditSyncParams } from './googleSheetsService';

export type PersistenceLifecycleStatus =
  | 'idle'
  | 'hydrating'
  | 'ready'
  | 'revalidating'
  | 'offline_stale'
  | 'error';

export interface SyncDigestInfo {
  version: string;
  latest_synced_at: string;
  visits_count: number;
  audits_count: number;
}

export interface BackendVisitRow {
  visit_id: string;
  date: string;
  start_time?: string;
  end_time?: string;
  rep?: string;
  rep_id?: string;
  outlet?: string;
  sap_code?: string;
  gps_lat?: number | null;
  gps_lng?: number | null;
  data_confidence?: string;
  categories_completed?: string;
  visit_status?: string;
  app_version?: string;
  synced_at?: string;
}

export interface BackendCategoryAuditRow {
  row_key?: string;
  audit_id?: string;
  visit_id?: string;
  date?: string;
  timestamp?: string;
  synced_at?: string;
  rep_id?: string;
  rep_name?: string;
  account_name?: string;
  outlet_code?: string;
  outlet_name?: string;
  category?: string;
  total_facings?: number | string;
  share_of_shelf?: number | string;
  brand_breakdown?: string;
  discrepancy_log?: string;
  latitude?: number | string | null;
  longitude?: number | string | null;
  location_source?: string;
  price_tag_ok?: string;
  posm_sticker?: string;
  posm_wobbler?: string;
  needs_review?: string;
  annotated_drive_photo_url?: string;
  annotated_drive_id?: string;
  original_photo_drive_url?: string;
  oos_sku_count?: number | string | null;
  overall_score?: number | string | null;
  compliance_status?: string;
  brand_wise_pct?: number | string | null;
  company_wise_pct?: number | string | null;
  sos_actual_pct?: number | string | null;
  sos_target_pct?: number | string | null;
  planogram_id?: string;
  planogram_version?: number | string | null;
  unmapped_brands?: string;
  edited_by_rep?: string;
}

export interface BackendActiveVisionJob {
  audit_id: string;
  visit_id?: string;
  outlet_id?: string;
  category?: string;
  bay_key?: string;
  rep_id?: string;
  rep_name?: string;
  status: VisionJobStatus | string;
  stage?: VisionProcessingStage | string;
  execution_id?: string;
  drive_id?: string;
  drive_url?: string;
  error_message?: string;
  recoverable_abandoned_claim?: boolean;
  stale_processing?: boolean;
  requires_execution_reconciliation?: boolean;
  updated_at?: string;
}

export interface HydratedVisitSummary {
  visitId: string;
  date: string;
  startTime: string;
  endTime: string;
  repName: string;
  repId: string;
  outletName: string;
  sapCode: string;
  gpsLat: number | null;
  gpsLng: number | null;
  dataConfidence: string;
  categoriesCompleted: CategoryType[];
  visitStatus: string;
  syncedAt: string;
}

export interface HydratedCategoryAudit extends CategoryAuditRecord {
  auditId: string;
  visitId: string;
  date: string; // Asia/Qatar YYYY-MM-DD
  sapCode: string;
  outletName: string;
  accountName: string;
  repId: string;
  repName: string;
  oosSkuCount: number | null;
  driveProxyUrl?: string;
  syncStatus: 'synced' | 'pending' | 'failed';
  source: 'sheets_v2' | 'local_draft';
  syncedAt: string;
  rowKey?: string;
}

export interface PerformanceSummaryData {
  period: { sinceDate: string; untilDate: string };
  scope: { role: string; repId: string; repName: string };
  syncDigest: SyncDigestInfo | null;
  kpis: {
    visitsCompleted: number;
    auditsCompleted: number;
    shareOfShelfPct: number | null;
    ownFacingsTotal: number | null;
    totalFacings: number | null;
    planogramCompliancePct: number | null;
    planogramScoredAuditsCount: number;
    oosEventsCount: number | null;
    oosEvaluatedAuditsCount: number;
    oosRatePct: number | null;
    pjpAdherencePct: number | null;
    pjpPlannedStops: number;
    pjpCompletedStops: number;
    salesMton: number | null;
    salesOrderCount: number | null;
  };
  categoryBreakdown: Array<{
    category: CategoryType | string;
    auditsCount: number;
    shareOfShelfPct: number | null;
    planogramCompliancePct: number | null;
    oosEventsCount: number | null;
  }>;
  focusSkuPerformance: Array<{
    category: CategoryType | string;
    brand: string;
    plannedFacings: number;
    actualFacings: number;
    matchedFacings: number;
    adherencePct: number | null;
  }>;
}

export interface IntelSummariesSnapshot {
  ourMarketIntel: any[];
  competitorIntel: any[];
  newProductIntel: any[];
  storeIntel: any[];
  salesIntel: any[];
  planogramScorecardAcks: any[];
}

export interface UnsyncedAuditDraft {
  auditId: string;
  visitId: string;
  outletId: string;
  sapCode?: string;
  outletName: string;
  category: CategoryType;
  auditKey: string;
  date: string;
  record: CategoryAuditRecord;
  syncParams?: OrchestratedAuditSyncParams;
  failedTargets: Array<'apps_script' | 'sheet_write'>;
  failedPhotoIds: string[];
  lastError?: string;
  createdAt: string;
  updatedAt: string;
  retryCount: number;
}

export interface ActiveWorkspaceSnapshot {
  username: string;
  savedAt: number;
  date: string;
  currentScreen: 'PJP' | 'OUTLET_OVERVIEW' | 'CAMERA_WORKFLOW' | 'DASHBOARD';
  activeTab: 'home' | 'map' | 'pjp' | 'today' | 'more';
  outletOriginTab: 'map' | 'pjp';
  outlet: Outlet | null;
  selectedCategory: CategoryType | null;
}

export interface BootstrapCachePayload {
  username: string;
  repId: string;
  savedAt: number;
  days: number;
  sinceDate: string;
  untilDate: string;
  syncDigest: SyncDigestInfo | null;
  visits: HydratedVisitSummary[];
  audits: HydratedCategoryAudit[];
  intelSummaries: IntelSummariesSnapshot;
  activeVisionJobs: BackendActiveVisionJob[];
  performanceSummary: PerformanceSummaryData | null;
  hasMoreHistory: boolean;
  nextCursor: string | null;
  totalMatched: number;
}

const BOOTSTRAP_CACHE_PREFIX = 'mta_bootstrap_cache_v2_';
const UNSYNCED_DRAFTS_PREFIX = 'mta_unsynced_drafts_v2_';
const ACTIVE_WORKSPACE_PREFIX = 'mta_active_workspace_v2_';

const LEGACY_SHARED_KEYS = [
  'mta_user',
  'mta_outlets',
  'mta_audits',
  'mta_selected_outlet_id',
  'mta_selected_category',
  'mta_live_pjp_cache_v2',
  'mta_field_requests_v1'
];

function safeUserToken(username?: string): string {
  return String(username || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '_');
}

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore SSR/restricted storage errors
  }
  return null;
}

export function normalizeCategoryFromBackend(raw?: string | null): CategoryType | null {
  const clean = String(raw || '').trim().toLowerCase().replace(/[\s_-]+/g, '_');
  if (!clean) return null;
  if (clean === 'flour') return 'Flour';
  if (clean === 'edible_oil' || clean === 'edibleoil' || clean === 'oil') return 'Edible Oil';
  if (clean === 'pasta') return 'Pasta';
  return null;
}

function parseBoolYesNo(val: unknown): boolean {
  if (typeof val === 'boolean') return val;
  const s = String(val ?? '').trim().toLowerCase();
  return s === 'yes' || s === 'true' || s === '1' || s === 'y';
}

function parseNullableNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

export function normalizeQatarDateString(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    return getDohaDateKey(parsed);
  }
  return '';
}

export function parseBrandBreakdownString(
  rawBreakdown: unknown,
  category: CategoryType
): Record<string, number> {
  const standard = CATEGORY_BRANDS[category] || [];
  const counts: Record<string, number> = {};
  standard.forEach((b) => {
    counts[b] = 0;
  });

  if (!rawBreakdown) return counts;

  if (typeof rawBreakdown === 'object' && !Array.isArray(rawBreakdown)) {
    for (const [k, v] of Object.entries(rawBreakdown as Record<string, unknown>)) {
      const n = Number(v);
      if (!Number.isFinite(n)) continue;
      const alias = normalizeBrandAlias(k, category);
      counts[alias.uiBrand] = (counts[alias.uiBrand] || 0) + n;
    }
    return counts;
  }

  const text = String(rawBreakdown).trim();
  if (!text) return counts;

  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') {
        return parseBrandBreakdownString(parsed, category);
      }
    } catch {
      // Fallback to delimited parser
    }
  }

  text.split(/[|;,]+/).forEach((part) => {
    const colonIdx = part.lastIndexOf(':');
    if (colonIdx === -1) return;
    const rawBrand = part.slice(0, colonIdx).trim();
    const rawCount = part.slice(colonIdx + 1).trim();
    const n = Number(rawCount);
    if (!rawBrand || !Number.isFinite(n)) return;
    const alias = normalizeBrandAlias(rawBrand, category);
    counts[alias.uiBrand] = (counts[alias.uiBrand] || 0) + n;
  });

  return counts;
}

export function resolveCanonicalOutletId(
  outletCode?: string,
  outletName?: string,
  knownOutlets?: Outlet[]
): string {
  const cleanSap = normalizeSapCode(outletCode);
  const rawSap = String(outletCode || '').trim().replace(/\.0+$/, '');
  const cleanName = String(outletName || '').trim().toLowerCase();

  if (knownOutlets && knownOutlets.length > 0) {
    if (cleanSap) {
      const bySap = knownOutlets.find((o) => normalizeSapCode(o.code) === cleanSap);
      if (bySap) return bySap.id;
    }
    if (cleanName) {
      const byName = knownOutlets.find((o) => o.name.trim().toLowerCase() === cleanName);
      if (byName) return byName.id;
    }
  }

  if (rawSap && !rawSap.startsWith('out-')) {
    return `out-sap-${rawSap}`;
  }
  if (rawSap) {
    return rawSap;
  }
  if (cleanName) {
    return `out-name-${cleanName.replace(/[^a-z0-9]+/g, '-').slice(0, 40)}`;
  }
  return 'out-unknown';
}

export function extractDriveIdFromUrlClient(rawUrl?: string): string {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  const m1 = s.match(/\/file\/d\/([a-zA-Z0-9_-]{10,120})/);
  if (m1?.[1]) return m1[1];
  const m2 = s.match(/[?&]id=([a-zA-Z0-9_-]{10,120})/);
  if (m2?.[1]) return m2[1];
  return '';
}

export function mapBackendVisitRow(raw: BackendVisitRow): HydratedVisitSummary | null {
  if (!raw || !raw.visit_id) return null;
  const catsRaw = String(raw.categories_completed || '')
    .split(',')
    .map((c) => normalizeCategoryFromBackend(c))
    .filter((c): c is CategoryType => Boolean(c));

  return {
    visitId: sanitizeExternalText(raw.visit_id, 160),
    date: normalizeQatarDateString(raw.date),
    startTime: sanitizeExternalText(raw.start_time || '', 30),
    endTime: sanitizeExternalText(raw.end_time || '', 30),
    repName: sanitizeExternalText(raw.rep || '', 120),
    repId: sanitizeExternalText(raw.rep_id || '', 40),
    outletName: sanitizeExternalText(raw.outlet || '', 200),
    sapCode: sanitizeExternalText(String(raw.sap_code || '').replace(/\.0+$/, ''), 60),
    gpsLat: parseNullableNumber(raw.gps_lat),
    gpsLng: parseNullableNumber(raw.gps_lng),
    dataConfidence: sanitizeExternalText(raw.data_confidence || 'High', 40),
    categoriesCompleted: Array.from(new Set(catsRaw)),
    visitStatus: sanitizeExternalText(raw.visit_status || (catsRaw.length > 0 ? 'completed' : 'partial'), 40),
    syncedAt: sanitizeExternalText(raw.synced_at || raw.date || '', 60)
  };
}

export function mapBackendCategoryAuditRow(
  raw: BackendCategoryAuditRow,
  knownOutlets?: Outlet[],
  scorecardAcks?: any[]
): HydratedCategoryAudit | null {
  if (!raw) return null;
  const category = normalizeCategoryFromBackend(raw.category);
  if (!category) return null;

  const visitId =
    sanitizeExternalText(raw.visit_id || '', 160) ||
    (raw.row_key && String(raw.row_key).includes('|') ? String(raw.row_key).split('|')[0] : '');

  const auditId =
    sanitizeExternalText(raw.audit_id || '', 160) ||
    sanitizeExternalText(raw.row_key || '', 160) ||
    (visitId ? `${visitId}|${category}` : '');

  if (!auditId) return null;

  const sapCode = sanitizeExternalText(String(raw.outlet_code || '').replace(/\.0+$/, ''), 60);
  const outletName = sanitizeExternalText(raw.outlet_name || '', 200);
  const outletId = resolveCanonicalOutletId(sapCode, outletName, knownOutlets);
  const date = normalizeQatarDateString(raw.date || raw.timestamp || raw.synced_at);

  const counts = parseBrandBreakdownString(raw.brand_breakdown, category);
  const rawTotalFacings = parseNullableNumber(raw.total_facings);
  const sumCounts = Object.values(counts).reduce((acc, n) => acc + (n || 0), 0);
  const totalFacings = rawTotalFacings !== null ? rawTotalFacings : sumCounts;

  const sosVal = parseNullableNumber(raw.sos_actual_pct) ?? parseNullableNumber(raw.share_of_shelf) ?? 0;

  const rawDriveUrl = sanitizeExternalImageUrl(
    raw.annotated_drive_photo_url || raw.original_photo_drive_url || '',
    false
  );
  const driveId =
    sanitizeExternalText(raw.annotated_drive_id || '', 120) ||
    extractDriveIdFromUrlClient(rawDriveUrl);
  const driveProxyUrl = driveId ? `/api/drive/image?id=${encodeURIComponent(driveId)}` : undefined;
  const resolvedPhotoUrl = rawDriveUrl || driveProxyUrl || '';

  const ownBrands = PLANOGRAM_OWN_BRANDS[category] || [];
  const primaryBrandLabel = ownBrands[0] ? `${ownBrands.join(' + ')} Share` : `${category} Share`;

  const unmappedBrands = String(raw.unmapped_brands || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const overallScoreNum = parseNullableNumber(raw.overall_score);
  const complianceStatusRaw = String(raw.compliance_status || '').trim().toUpperCase();
  const hasPlanogram =
    Boolean(String(raw.planogram_id || '').trim()) &&
    complianceStatusRaw !== 'NO_PLANOGRAM' &&
    overallScoreNum !== null;

  const matchingAck = Array.isArray(scorecardAcks)
    ? scorecardAcks.find(
        (ack) =>
          String(ack?.visit_id || '').trim() === visitId &&
          normalizeCategoryFromBackend(ack?.category) === category
      )
    : undefined;

  let planogramCompliance: PlanogramComplianceResult | undefined;
  if (hasPlanogram || matchingAck) {
    const score = overallScoreNum ?? parseNullableNumber(matchingAck?.overall_score) ?? 0;
    const status =
      complianceStatusRaw === 'COMPLIANT' ||
      complianceStatusRaw === 'PARTIAL' ||
      complianceStatusRaw === 'NON-COMPLIANT'
        ? (complianceStatusRaw as 'COMPLIANT' | 'PARTIAL' | 'NON-COMPLIANT')
        : score >= 85
        ? 'COMPLIANT'
        : score >= 70
        ? 'PARTIAL'
        : 'NON-COMPLIANT';

    const brandPct = parseNullableNumber(raw.brand_wise_pct) ?? score;
    const companyPct = parseNullableNumber(raw.company_wise_pct) ?? score;
    const sosTarget = parseNullableNumber(raw.sos_target_pct);
    const actualQfiFaces = ownBrands.reduce((s, b) => s + (counts[b] || 0), 0);

    planogramCompliance = {
      hasPlanogram: Boolean(hasPlanogram || matchingAck?.planogram_id),
      planogramId: sanitizeExternalText(raw.planogram_id || matchingAck?.planogram_id || '', 100) || undefined,
      planogramVersion: parseNullableNumber(raw.planogram_version ?? matchingAck?.planogram_version) ?? undefined,
      custName: outletName || undefined,
      sapCode: sapCode || undefined,
      overallScore: score,
      rawOverallScore: score,
      overallStatus: status,
      brandWisePct: brandPct,
      brandStatus: brandPct >= 85 ? 'COMPLIANT' : brandPct >= 70 ? 'PARTIAL' : 'NON-COMPLIANT',
      companyWisePct: companyPct,
      companyStatus: companyPct >= 85 ? 'COMPLIANT' : companyPct >= 70 ? 'PARTIAL' : 'NON-COMPLIANT',
      sosActualPct: sosVal,
      sosTargetPct: sosTarget,
      sosAchievementPct:
        sosTarget && sosTarget > 0
          ? Math.round(Math.min(100, (sosVal / sosTarget) * 100))
          : null,
      weightsUsed:
        sosTarget && sosTarget > 0
          ? { brand: 0.4, company: 0.4, sos: 0.2 }
          : { brand: 0.5, company: 0.5, sos: 0 },
      missingBrandCapApplied: false,
      missingOwnBrands: ownBrands.filter((b) => (counts[b] || 0) === 0 && Object.values(counts).some((v) => v > 0)),
      editedByRep: parseBoolYesNo(raw.edited_by_rep),
      unmappedBrands,
      plannedQfiFaces: 0,
      actualQfiFaces,
      plannedTotalFaces: 0,
      actualTotalFaces: totalFacings,
      plannedBaysCount: 0,
      actualBaysCount: 1,
      brandSplits: ownBrands.map((brand) => ({
        brand,
        planned: 0,
        actual: counts[brand] || 0,
        gap: counts[brand] || 0,
        matched: 0
      })),
      bayDiagnostics: [],
      scorecardAcknowledgedAt: matchingAck?.acknowledged_at ? String(matchingAck.acknowledged_at) : undefined,
      executiveNote: matchingAck?.executive_note ? sanitizeExternalText(matchingAck.executive_note, 500) : undefined
    };
  }

  return {
    auditId,
    visitId,
    date,
    outletId,
    sapCode,
    outletName,
    accountName: sanitizeExternalText(raw.account_name || '', 120),
    repId: sanitizeExternalText(raw.rep_id || '', 40),
    repName: sanitizeExternalText(raw.rep_name || '', 120),
    category,
    priceTagOk: parseBoolYesNo(raw.price_tag_ok),
    posmShelfSticker: parseBoolYesNo(raw.posm_sticker),
    posmWobblers: parseBoolYesNo(raw.posm_wobbler),
    aiCounts: counts,
    counts,
    originalAiCounts: counts,
    discrepancyLog: sanitizeExternalText(raw.discrepancy_log || '', 1000),
    totalFacings,
    primarySharePct: sosVal,
    shareOfShelfPct: sosVal,
    shareOfShelfLabel: primaryBrandLabel,
    photoUrl: resolvedPhotoUrl,
    annotatedPhotoUrl: rawDriveUrl || driveProxyUrl || undefined,
    annotatedImage: rawDriveUrl || driveProxyUrl || undefined,
    driveId: driveId || undefined,
    driveUrl: rawDriveUrl || undefined,
    driveProxyUrl,
    timestamp: sanitizeExternalText(raw.timestamp || raw.synced_at || date, 60),
    auditDurationSeconds: 0,
    needsReview: parseBoolYesNo(raw.needs_review),
    latitude: parseNullableNumber(raw.latitude) ?? undefined,
    longitude: parseNullableNumber(raw.longitude) ?? undefined,
    locationSource:
      String(raw.location_source || '').toLowerCase() === 'outlet_fallback'
        ? 'outlet_fallback'
        : 'device_gps',
    planogramCompliance,
    editedByRep: parseBoolYesNo(raw.edited_by_rep),
    unmappedBrands,
    oosSkuCount: parseNullableNumber(raw.oos_sku_count),
    syncStatus: 'synced',
    source: 'sheets_v2',
    syncedAt: sanitizeExternalText(raw.synced_at || raw.timestamp || date, 60),
    rowKey: raw.row_key ? sanitizeExternalText(raw.row_key, 200) : undefined
  };
}

export function dedupeHydratedAudits(records: HydratedCategoryAudit[]): HydratedCategoryAudit[] {
  const byCanonicalId = new Map<string, HydratedCategoryAudit>();

  for (const rec of records) {
    if (!rec || !rec.category) continue;
    const canonicalKey =
      rec.auditId ||
      rec.rowKey ||
      `${rec.visitId || rec.date}|${normalizeSapCode(rec.sapCode) || rec.outletId}|${rec.category}`;
    const existing = byCanonicalId.get(canonicalKey);
    if (!existing) {
      byCanonicalId.set(canonicalKey, rec);
      continue;
    }

    const existingTs = Date.parse(existing.syncedAt || existing.timestamp || existing.date) || 0;
    const incomingTs = Date.parse(rec.syncedAt || rec.timestamp || rec.date) || 0;
    // Sheets V2 synced records always beat local snapshots; otherwise keep latest timestamp
    if (rec.source === 'sheets_v2' && existing.source !== 'sheets_v2') {
      byCanonicalId.set(canonicalKey, rec);
    } else if (incomingTs >= existingTs) {
      byCanonicalId.set(canonicalKey, rec);
    }
  }

  return Array.from(byCanonicalId.values()).sort((a, b) => {
    const ka = `${a.date || ''}|${a.syncedAt || a.timestamp || ''}`;
    const kb = `${b.date || ''}|${b.syncedAt || b.timestamp || ''}`;
    return kb.localeCompare(ka);
  });
}

export function dedupeHydratedVisits(visits: HydratedVisitSummary[]): HydratedVisitSummary[] {
  const byVisitId = new Map<string, HydratedVisitSummary>();
  for (const v of visits) {
    if (!v || !v.visitId) continue;
    const prev = byVisitId.get(v.visitId);
    if (!prev) {
      byVisitId.set(v.visitId, v);
      continue;
    }
    const mergedCats = Array.from(new Set([...prev.categoriesCompleted, ...v.categoriesCompleted]));
    const prevTs = Date.parse(prev.syncedAt || prev.date) || 0;
    const nextTs = Date.parse(v.syncedAt || v.date) || 0;
    const winner = nextTs >= prevTs ? v : prev;
    byVisitId.set(v.visitId, {
      ...winner,
      categoriesCompleted: mergedCats
    });
  }

  return Array.from(byVisitId.values()).sort((a, b) => {
    const ka = `${a.date || ''}|${a.syncedAt || a.endTime || ''}`;
    const kb = `${b.date || ''}|${b.syncedAt || b.endTime || ''}`;
    return kb.localeCompare(ka);
  });
}

export function formatKpiNumber(
  value: number | null | undefined,
  suffix: string = '',
  decimals: number = 0
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'N/A';
  }
  const formatted =
    decimals > 0
      ? Number(value.toFixed(decimals)).toString()
      : String(Math.round(value));
  return `${formatted}${suffix}`;
}

/**
 * Returns true only when a category audit record is confirmed persisted (not a pending/failed local draft).
 */
export function isConfirmedCategoryAudit(
  record: CategoryAuditRecord | HydratedCategoryAudit | null | undefined,
  unsyncedDrafts?: Record<string, UnsyncedAuditDraft>
): boolean {
  if (!record) return false;
  const anyRec = record as Partial<HydratedCategoryAudit>;
  if (anyRec.syncStatus === 'pending' || anyRec.syncStatus === 'failed') {
    return false;
  }
  if (anyRec.source === 'local_draft') {
    return false;
  }
  if (anyRec.source === 'sheets_v2' && anyRec.syncStatus === 'synced') {
    return true;
  }

  if (unsyncedDrafts) {
    for (const draft of Object.values(unsyncedDrafts)) {
      if (!draft) continue;
      if (draft.auditId && record.auditId && draft.auditId === record.auditId) {
        return false;
      }
      const sameOutlet =
        draft.outletId === record.outletId ||
        (draft.sapCode &&
          normalizeSapCode(draft.sapCode) &&
          record.outletId === `out-sap-${normalizeSapCode(draft.sapCode)}`);
      if (
        sameOutlet &&
        draft.category === record.category &&
        (!draft.visitId || !record.visitId || draft.visitId === record.visitId)
      ) {
        return false;
      }
    }
  }

  return true;
}

/**
 * Builds today's lookup map strictly from backend-confirmed Sheets V2 audits (excludes unsynced local drafts).
 */
export function reconcileConfirmedTodayAudits(params: {
  backendAudits: HydratedCategoryAudit[];
  knownOutlets?: Outlet[];
  todayDate?: string;
}): Record<string, CategoryAuditRecord> {
  const todayDate = params.todayDate || getDohaDateKey();
  const knownOutlets = params.knownOutlets || [];
  const confirmedByKey: Record<string, CategoryAuditRecord> = {};

  for (const rec of params.backendAudits || []) {
    if (!rec || rec.date !== todayDate) continue;
    if (rec.source !== 'sheets_v2' || rec.syncStatus !== 'synced') continue;

    const resolvedOutletId = resolveCanonicalOutletId(rec.sapCode, rec.outletName, knownOutlets);
    const key = `${resolvedOutletId}_${rec.category}`;
    const existing = confirmedByKey[key];
    const existingTs = existing
      ? Date.parse((existing as any).syncedAt || existing.timestamp || '') || 0
      : -1;
    const incomingTs = Date.parse(rec.syncedAt || rec.timestamp || '') || 0;

    if (!existing || incomingTs >= existingTs) {
      confirmedByKey[key] = {
        ...rec,
        outletId: resolvedOutletId
      };
    }

    if (rec.sapCode) {
      const sapKey = `out-sap-${rec.sapCode}_${rec.category}`;
      if (sapKey !== key && !confirmedByKey[sapKey]) {
        confirmedByKey[sapKey] = confirmedByKey[key];
      }
      const rawSapKey = `${rec.sapCode}_${rec.category}`;
      if (rawSapKey !== key && !confirmedByKey[rawSapKey]) {
        confirmedByKey[rawSapKey] = confirmedByKey[key];
      }
    }
  }

  return confirmedByKey;
}

/**
 * Authoritative conflict resolver:
 * 1. Backend-confirmed Sheets V2 audits for `todayDate` establish ground truth and override any stale local synced cache.
 * 2. Local unsynced drafts (`pending`/`failed`) are preserved locally UNTIL their `auditId` is confirmed in `backendAudits`,
 *    at which point the draft is marked resolved so backend truth wins cleanly with zero duplicates.
 */
export function reconcileTodayAuditsWithBackend(params: {
  backendAudits: HydratedCategoryAudit[];
  unsyncedDrafts: Record<string, UnsyncedAuditDraft>;
  knownOutlets?: Outlet[];
  todayDate?: string;
}): {
  todayAuditsByKey: Record<string, CategoryAuditRecord>;
  confirmedDraftIds: string[];
} {
  const todayDate = params.todayDate || getDohaDateKey();
  const knownOutlets = params.knownOutlets || [];
  const todayAuditsByKey: Record<string, CategoryAuditRecord> = {};
  const backendAuditIds = new Set<string>();
  const backendVisitCatKeys = new Set<string>();

  for (const rec of params.backendAudits) {
    if (rec.auditId) backendAuditIds.add(rec.auditId);
    if (rec.visitId && rec.category) {
      backendVisitCatKeys.add(`${rec.visitId}|${rec.category}`);
    }
    if (rec.date !== todayDate) continue;

    const resolvedOutletId = resolveCanonicalOutletId(rec.sapCode, rec.outletName, knownOutlets);
    const key = `${resolvedOutletId}_${rec.category}`;
    const existing = todayAuditsByKey[key];
    const existingTs = existing ? Date.parse((existing as any).syncedAt || existing.timestamp || '') || 0 : -1;
    const incomingTs = Date.parse(rec.syncedAt || rec.timestamp || '') || 0;

    if (!existing || incomingTs >= existingTs) {
      todayAuditsByKey[key] = {
        ...rec,
        outletId: resolvedOutletId
      };
    }

    if (rec.sapCode) {
      const sapKey = `out-sap-${rec.sapCode}_${rec.category}`;
      if (sapKey !== key && !todayAuditsByKey[sapKey]) {
        todayAuditsByKey[sapKey] = todayAuditsByKey[key];
      }
    }
  }

  const confirmedDraftIds: string[] = [];
  for (const draft of Object.values(params.unsyncedDrafts || {})) {
    if (!draft) continue;
    const isConfirmed =
      Boolean(draft.auditId && backendAuditIds.has(draft.auditId)) ||
      Boolean(draft.visitId && draft.category && backendVisitCatKeys.has(`${draft.visitId}|${draft.category}`));

    if (isConfirmed) {
      confirmedDraftIds.push(draft.auditId);
      continue;
    }

    if (draft.date === todayDate || !draft.date) {
      const key = draft.auditKey || `${draft.outletId}_${draft.category}`;
      todayAuditsByKey[key] = {
        ...draft.record,
        outletId: draft.outletId,
        auditId: draft.auditId,
        visitId: draft.visitId,
        syncStatus: 'pending',
        source: 'local_draft'
      } as CategoryAuditRecord;
    }
  }

  return { todayAuditsByKey, confirmedDraftIds };
}

export function applyTodayAuditsToOutlets(
  outlets: Outlet[],
  todayAuditsByKey: Record<string, CategoryAuditRecord>
): Outlet[] {
  let anyChanged = false;
  const nextOutlets = outlets.map((o) => {
    const sap = normalizeSapCode(o.code);
    const nextProgress = { ...o.progress };
    let changed = false;

    CATEGORIES.forEach((cat) => {
      const hasAudit =
        Boolean(todayAuditsByKey[`${o.id}_${cat}`]) ||
        Boolean(sap && todayAuditsByKey[`out-sap-${sap}_${cat}`]) ||
        Boolean(sap && todayAuditsByKey[`${sap}_${cat}`]);
      if (hasAudit && nextProgress[cat] !== 'Completed') {
        nextProgress[cat] = 'Completed';
        changed = true;
      }
    });

    const statuses = Object.values(nextProgress);
    const nextStatus: Outlet['status'] = statuses.every((s) => s === 'Completed')
      ? 'Completed'
      : statuses.some((s) => s === 'Completed' || s === 'In Progress')
      ? 'In Progress'
      : 'Not Started';

    if (!changed && nextStatus === o.status) return o;
    anyChanged = true;
    return {
      ...o,
      progress: nextProgress,
      status: nextStatus
    };
  });

  return anyChanged ? nextOutlets : outlets;
}

function sanitizeAuditForCache(audit: HydratedCategoryAudit): HydratedCategoryAudit {
  return {
    ...audit,
    photoDataUrl:
      audit.photoDataUrl && audit.photoDataUrl.startsWith('data:') && audit.photoDataUrl.length > 500
        ? ''
        : audit.photoDataUrl,
    photoUrl:
      audit.photoUrl && audit.photoUrl.startsWith('data:') && audit.photoUrl.length > 500
        ? audit.driveUrl || audit.driveProxyUrl || ''
        : audit.photoUrl,
    annotatedPhotoUrl:
      audit.annotatedPhotoUrl &&
      audit.annotatedPhotoUrl.startsWith('data:') &&
      audit.annotatedPhotoUrl.length > 500
        ? audit.driveUrl || audit.driveProxyUrl || ''
        : audit.annotatedPhotoUrl,
    annotatedImage:
      audit.annotatedImage && audit.annotatedImage.startsWith('data:') && audit.annotatedImage.length > 500
        ? audit.driveUrl || audit.driveProxyUrl || ''
        : audit.annotatedImage,
    aisles: undefined
  };
}

export function loadBootstrapCache(username?: string): BootstrapCachePayload | null {
  const token = safeUserToken(username);
  const storage = getStorage();
  if (!token || !storage) return null;
  try {
    const raw = storage.getItem(`${BOOTSTRAP_CACHE_PREFIX}${token}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BootstrapCachePayload;
    if (!parsed || parsed.username.toLowerCase() !== String(username).trim().toLowerCase()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveBootstrapCache(payload: BootstrapCachePayload): void {
  const token = safeUserToken(payload.username);
  const storage = getStorage();
  if (!token || !storage) return;
  try {
    const slim: BootstrapCachePayload = {
      ...payload,
      audits: payload.audits.slice(0, 250).map(sanitizeAuditForCache)
    };
    storage.setItem(`${BOOTSTRAP_CACHE_PREFIX}${token}`, JSON.stringify(slim));
  } catch {
    // Ignore storage quota warnings
  }
}

export function loadUnsyncedDrafts(username?: string): Record<string, UnsyncedAuditDraft> {
  const token = safeUserToken(username);
  const storage = getStorage();
  if (!token || !storage) return {};
  try {
    const raw = storage.getItem(`${UNSYNCED_DRAFTS_PREFIX}${token}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveUnsyncedDrafts(
  username: string | undefined,
  drafts: Record<string, UnsyncedAuditDraft>
): void {
  const token = safeUserToken(username);
  const storage = getStorage();
  if (!token || !storage) return;
  try {
    const slimDrafts: Record<string, UnsyncedAuditDraft> = {};
    for (const [k, d] of Object.entries(drafts)) {
      if (!d) continue;
      slimDrafts[k] = {
        ...d,
        record: {
          ...d.record,
          photoDataUrl:
            d.record.photoDataUrl && d.record.photoDataUrl.startsWith('data:') && d.record.photoDataUrl.length > 500
              ? ''
              : d.record.photoDataUrl,
          annotatedPhotoUrl:
            d.record.annotatedPhotoUrl &&
            d.record.annotatedPhotoUrl.startsWith('data:') &&
            d.record.annotatedPhotoUrl.length > 500
              ? d.record.driveUrl || ''
              : d.record.annotatedPhotoUrl
        },
        syncParams: d.syncParams
          ? {
              ...d.syncParams,
              sheetRowPayload: {
                ...d.syncParams.sheetRowPayload,
                photoDataUrl:
                  d.syncParams.sheetRowPayload.photoDataUrl &&
                  d.syncParams.sheetRowPayload.photoDataUrl.startsWith('data:') &&
                  d.syncParams.sheetRowPayload.photoDataUrl.length > 500
                    ? d.syncParams.sheetRowPayload.photoUrl || ''
                    : d.syncParams.sheetRowPayload.photoDataUrl
              }
            }
          : undefined
      };
    }
    storage.setItem(`${UNSYNCED_DRAFTS_PREFIX}${token}`, JSON.stringify(slimDrafts));
  } catch {
    // Ignore storage quota warnings
  }
}

export function loadActiveWorkspaceSnapshot(username?: string): ActiveWorkspaceSnapshot | null {
  const token = safeUserToken(username);
  const storage = getStorage();
  if (!token || !storage) return null;
  try {
    const raw = storage.getItem(`${ACTIVE_WORKSPACE_PREFIX}${token}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ActiveWorkspaceSnapshot;
    if (!parsed || safeUserToken(parsed.username) !== token) return null;
    const ageMs = Date.now() - (Number(parsed.savedAt) || 0);
    // Expire workspace restoration after 18 hours
    if (ageMs > 18 * 60 * 60 * 1000) {
      storage.removeItem(`${ACTIVE_WORKSPACE_PREFIX}${token}`);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveActiveWorkspaceSnapshot(snapshot: ActiveWorkspaceSnapshot): void {
  const token = safeUserToken(snapshot.username);
  const storage = getStorage();
  if (!token || !storage) return;
  try {
    storage.setItem(`${ACTIVE_WORKSPACE_PREFIX}${token}`, JSON.stringify(snapshot));
  } catch {
    // Ignore storage quota warnings
  }
}

export function clearActiveWorkspaceSnapshot(username?: string): void {
  const token = safeUserToken(username);
  const storage = getStorage();
  if (!token || !storage) return;
  try {
    storage.removeItem(`${ACTIVE_WORKSPACE_PREFIX}${token}`);
  } catch {
    // Ignore
  }
}

/**
 * Clears shared legacy caches and any non-matching executive's volatile workspace caches
 * on logout, 401 unauthorized, or executive account switching.
 * Preserves user-scoped unsynced offline drafts keyed under a specific username.
 */
export function clearExecutiveClientCaches(options?: {
  previousUsername?: string;
  clearPreviousWorkspace?: boolean;
  clearPreviousBootstrapCache?: boolean;
}): void {
  const storage = getStorage();
  if (!storage) return;

  for (const sharedKey of LEGACY_SHARED_KEYS) {
    try {
      storage.removeItem(sharedKey);
    } catch {
      // Ignore
    }
  }

  const prevToken = safeUserToken(options?.previousUsername);
  if (prevToken) {
    if (options?.clearPreviousWorkspace !== false) {
      try {
        storage.removeItem(`${ACTIVE_WORKSPACE_PREFIX}${prevToken}`);
      } catch {}
    }
    if (options?.clearPreviousBootstrapCache) {
      try {
        storage.removeItem(`${BOOTSTRAP_CACHE_PREFIX}${prevToken}`);
      } catch {}
    }
  }
}

export function matchesUserIdentityForCache(a: UserProfile | null, b: UserProfile | null): boolean {
  if (!a || !b) return false;
  return (
    safeUserToken(a.username) === safeUserToken(b.username) &&
    String(a.repId || '').trim().toLowerCase() === String(b.repId || '').trim().toLowerCase()
  );
}
