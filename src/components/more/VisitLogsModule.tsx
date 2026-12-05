import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Calendar,
  ChevronRight,
  ClipboardCheck,
  Clock,
  CloudOff,
  Images,
  Loader2,
  Search
} from 'lucide-react';
import { CategoryAuditRecord, Outlet, UserProfile } from '../../types';
import { getDohaDateKey, getDohaClockShort } from '../../utils/dohaTime';
import { LivePjpDataset, matchesExecutiveIdentity } from '../../services/pjpService';
import { normalizeSapCode } from '../../services/planogramService';
import {
  HydratedCategoryAudit,
  formatKpiNumber,
  isConfirmedCategoryAudit
} from '../../services/auditPersistenceService';
import {
  VisitDetailHydrationResult,
  useAuditPersistence
} from '../../context/AuditPersistenceContext';
import { sanitizeUrlQueryValue } from '../../routing/routeConfig';
import { AccessDeniedScreen, RouteNotFoundScreen } from '../RouteStatusScreens';
import { MoreSubViewHeader, ResilientDriveImage, formatDateOnly } from './MoreSharedUI';

export interface VisitLogRecord {
  visitId: string;
  date: string;
  outletId: string;
  sapCode: string;
  outletName: string;
  checkInTime: string;
  checkOutTime: string;
  durationLabel: string;
  completionStatus: 'Completed' | 'In Progress';
  isPendingSync: boolean;
  source: 'sheets_v2' | 'sheet2' | 'local_draft';
  auditTypes: string[];
  sosPct: number | null;
  planogramPct: number | null;
  oosCount: number | null;
  focusSkuCompliancePct: number | null;
  notes: string[];
  photos: string[];
}

interface VisitLogsModuleProps {
  executive: UserProfile;
  assignedOutlets: Outlet[];
  audits: Record<string, CategoryAuditRecord>;
  livePjpDataset: LivePjpDataset;
  initialOutletFilter?: string;
  routeVisitId?: string;
  onSelectVisit?: (visitId: string) => void;
  onBackToList?: () => void;
  onOpenGalleryForOutlet: (outletName: string) => void;
  onBack: () => void;
}

function normalizeDateKey(raw?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) return getDohaDateKey(new Date(parsed));
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
  return '';
}

function formatClockOrNA(raw?: string): string {
  if (!raw) return 'N/A';
  const trimmed = raw.trim();
  if (/^\d{1,2}:\d{2}(\s?[AP]M)?$/i.test(trimmed)) return trimmed;
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return 'N/A';
  return getDohaClockShort(new Date(parsed));
}

function computeDurationLabel(startRaw?: string, endRaw?: string, totalDurSec?: number): string {
  if (totalDurSec && totalDurSec > 0) {
    return `${Math.max(1, Math.round(totalDurSec / 60))} min`;
  }
  const s = startRaw ? Date.parse(startRaw) : NaN;
  const e = endRaw ? Date.parse(endRaw) : NaN;
  if (!Number.isNaN(s) && !Number.isNaN(e) && e > s) {
    const mins = Math.max(1, Math.round((e - s) / 60000));
    return `${mins} min`;
  }
  return 'N/A';
}

function getAuditPlanogramScore(rec: CategoryAuditRecord | HydratedCategoryAudit): number | null {
  const pc = rec.planogramCompliance;
  if (!pc || !pc.hasPlanogram || String(pc.overallStatus || '').toUpperCase() === 'NO_PLANOGRAM') return null;
  return Number.isFinite(pc.overallScore) ? pc.overallScore : null;
}

function getAuditOosCount(rec: CategoryAuditRecord | HydratedCategoryAudit): number | null {
  const hydrated = rec as Partial<HydratedCategoryAudit>;
  if (hydrated.oosSkuCount !== undefined && hydrated.oosSkuCount !== null && Number.isFinite(hydrated.oosSkuCount)) {
    return hydrated.oosSkuCount;
  }
  const pc = rec.planogramCompliance;
  if (pc && pc.hasPlanogram && String(pc.overallStatus || '').toUpperCase() !== 'NO_PLANOGRAM') {
    return Array.isArray(pc.missingOwnBrands) ? pc.missingOwnBrands.length : 0;
  }
  return null;
}

export const VisitLogsModule: React.FC<VisitLogsModuleProps> = ({
  executive,
  assignedOutlets,
  audits,
  livePjpDataset,
  initialOutletFilter = '',
  routeVisitId,
  onSelectVisit,
  onBackToList,
  onOpenGalleryForOutlet,
  onBack
}) => {
  const persistence = useAuditPersistence();
  const [searchParams, setSearchParams] = useSearchParams();

  const initialQ = useMemo(
    () =>
      sanitizeUrlQueryValue(searchParams.get('q') || searchParams.get('outlet') || initialOutletFilter),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  const initialStatus = useMemo(() => {
    const raw = searchParams.get('status');
    return raw === 'Completed' || raw === 'In Progress' ? raw : 'All';
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
  const initialFrom = useMemo(() => {
    const raw = searchParams.get('from') || '';
    return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : '';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const initialTo = useMemo(() => {
    const raw = searchParams.get('to') || '';
    return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : '';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [searchQuery, setSearchQuery] = useState(initialQ);
  const [statusFilter, setStatusFilter] = useState<'All' | 'Completed' | 'In Progress'>(initialStatus);
  const [dateFrom, setDateFrom] = useState(initialFrom);
  const [dateTo, setDateTo] = useState(initialTo);
  const [internalSelectedVisitId, setInternalSelectedVisitId] = useState<string | null>(
    routeVisitId || null
  );
  const [visitDetail, setVisitDetail] = useState<VisitDetailHydrationResult | null>(null);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailErrorCode, setDetailErrorCode] = useState<'forbidden' | 'not_found' | null>(null);

  const selectedVisitId = routeVisitId !== undefined ? routeVisitId : internalSelectedVisitId;

  useEffect(() => {
    if (initialOutletFilter) setSearchQuery(initialOutletFilter);
  }, [initialOutletFilter]);

  useEffect(() => {
    if (routeVisitId !== undefined) return; // Don't overwrite detail URL params when on /visits/:visitId
    const safeQ = sanitizeUrlQueryValue(searchQuery);
    const desired = new URLSearchParams();
    if (safeQ) desired.set('q', safeQ);
    if (statusFilter !== 'All') desired.set('status', statusFilter);
    if (dateFrom) desired.set('from', dateFrom);
    if (dateTo) desired.set('to', dateTo);
    const nextStr = desired.toString();
    const curStr = searchParams.toString();
    if (nextStr !== curStr) {
      setSearchParams(desired, { replace: true });
    }
  }, [routeVisitId, searchQuery, statusFilter, dateFrom, dateTo, searchParams, setSearchParams]);

  const handleOpenVisit = useCallback(
    (vid: string) => {
      if (onSelectVisit) {
        onSelectVisit(vid);
      } else {
        setInternalSelectedVisitId(vid);
      }
    },
    [onSelectVisit]
  );

  const handleCloseVisit = useCallback(() => {
    if (onBackToList) {
      onBackToList();
    } else {
      setInternalSelectedVisitId(null);
    }
  }, [onBackToList]);

  const visitLogs = useMemo<VisitLogRecord[]>(() => {
    const outletById = new Map<string, Outlet>();
    const outletBySap = new Map<string, Outlet>();
    assignedOutlets.forEach((o) => {
      outletById.set(o.id, o);
      const sap = normalizeSapCode(o.code);
      if (sap) outletBySap.set(sap, o);
    });

    const groupedByVisitId = new Map<string, VisitLogRecord>();
    const seenSapDateKeys = new Set<string>();

    // Index confirmed Sheets V2 category audits by visitId and by sap|date
    const auditsByVisitId = new Map<string, HydratedCategoryAudit[]>();
    const orphanAuditsBySapDate = new Map<string, HydratedCategoryAudit[]>();

    for (const a of persistence.historicalAudits) {
      if (!isConfirmedCategoryAudit(a, persistence.unsyncedDrafts)) continue;
      if (a.visitId) {
        const list = auditsByVisitId.get(a.visitId) || [];
        list.push(a);
        auditsByVisitId.set(a.visitId, list);
      } else {
        const sap = normalizeSapCode(a.sapCode);
        const key = `${sap || a.outletId}|${a.date}`;
        const list = orphanAuditsBySapDate.get(key) || [];
        list.push(a);
        orphanAuditsBySapDate.set(key, list);
      }
    }

    const buildFromConfirmedAudits = (params: {
      visitId: string;
      date: string;
      sapCode: string;
      outletName: string;
      startTime?: string;
      endTime?: string;
      visitStatus?: string;
      visitCategories?: string[];
      catAudits: HydratedCategoryAudit[];
    }): VisitLogRecord => {
      const sap = normalizeSapCode(params.sapCode);
      const outlet =
        (sap ? outletBySap.get(sap) : undefined) ||
        params.catAudits.map((a) => outletById.get(a.outletId)).find(Boolean);

      // Deduplicate category audits per category (keep latest synced)
      const latestByCat = new Map<string, HydratedCategoryAudit>();
      for (const rec of params.catAudits) {
        const prev = latestByCat.get(rec.category);
        const prevTs = prev ? Date.parse(prev.syncedAt || prev.timestamp || prev.date) || 0 : -1;
        const nextTs = Date.parse(rec.syncedAt || rec.timestamp || rec.date) || 0;
        if (!prev || nextTs >= prevTs) {
          latestByCat.set(rec.category, rec);
        }
      }
      const uniqueAudits = Array.from(latestByCat.values());

      const catSet = new Set<string>([
        ...(params.visitCategories || []),
        ...uniqueAudits.map((a) => a.category)
      ]);
      const confirmedCatCount = catSet.size;
      const explicitCompleted =
        String(params.visitStatus || '').trim().toLowerCase() === 'completed';
      const isCompleted = explicitCompleted || confirmedCatCount >= 3;

      const sosVals = uniqueAudits
        .map((r) => r.shareOfShelfPct ?? r.primarySharePct)
        .filter((v): v is number => v !== undefined && v !== null && Number.isFinite(v));
      const pgVals = uniqueAudits
        .map((r) => getAuditPlanogramScore(r))
        .filter((v): v is number => v !== null);
      const oosVals = uniqueAudits
        .map((r) => getAuditOosCount(r))
        .filter((v): v is number => v !== null);

      const timestamps = uniqueAudits
        .map((r) => Date.parse(r.timestamp || r.syncedAt || ''))
        .filter((t) => !Number.isNaN(t))
        .sort((a, b) => a - b);

      const checkInRaw =
        params.startTime || (timestamps.length > 0 ? new Date(timestamps[0]).toISOString() : '');
      const checkOutRaw =
        params.endTime ||
        (timestamps.length > 1 ? new Date(timestamps[timestamps.length - 1]).toISOString() : '');
      const totalDurSec = uniqueAudits.reduce((s, r) => s + (Number(r.auditDurationSeconds) || 0), 0);

      const photos = Array.from(
        new Set(
          uniqueAudits
            .flatMap((r) => [r.driveProxyUrl, r.annotatedPhotoUrl, r.annotatedImage, r.photoUrl])
            .filter((u): u is string => Boolean(u && !u.startsWith('data:')))
        )
      );
      const notes = Array.from(
        new Set(
          uniqueAudits
            .map((r) => (r.discrepancyLog || '').trim())
            .filter((n) => Boolean(n && n !== 'Visit Audit Record'))
        )
      );

      if (sap && params.date) {
        seenSapDateKeys.add(`${sap}|${params.date}`);
      }

      const focusSkuVals = uniqueAudits
        .map((a) => {
          const explicit = (a as any)?.focusSkuCompliancePct ?? a.questionnaireAnswers?.focusSkuCompliancePct;
          return explicit !== undefined && explicit !== null && Number.isFinite(Number(explicit))
            ? Number(explicit)
            : null;
        })
        .filter((v): v is number => v !== null);

      return {
        visitId: params.visitId,
        date: params.date,
        outletId: outlet?.id || uniqueAudits[0]?.outletId || (sap ? `out-sap-${sap}` : params.visitId),
        sapCode: params.sapCode || outlet?.code || '',
        outletName: outlet?.name || params.outletName || uniqueAudits[0]?.outletName || 'Recorded Outlet',
        checkInTime: formatClockOrNA(checkInRaw),
        checkOutTime: formatClockOrNA(checkOutRaw),
        durationLabel: computeDurationLabel(checkInRaw, checkOutRaw, totalDurSec),
        completionStatus: isCompleted ? 'Completed' : 'In Progress',
        isPendingSync: false,
        source: 'sheets_v2',
        auditTypes: catSet.size > 0 ? Array.from(catSet) : ['PJP Visit'],
        sosPct:
          sosVals.length > 0
            ? Math.round(sosVals.reduce((a, b) => a + b, 0) / sosVals.length)
            : null,
        planogramPct:
          pgVals.length > 0
            ? Math.round(pgVals.reduce((a, b) => a + b, 0) / pgVals.length)
            : null,
        oosCount: oosVals.length > 0 ? oosVals.reduce((a, b) => a + b, 0) : null,
        // MW-02: Never substitute Planogram Compliance for Focus SKU Compliance
        focusSkuCompliancePct:
          focusSkuVals.length > 0
            ? Math.round(focusSkuVals.reduce((a, b) => a + b, 0) / focusSkuVals.length)
            : null,
        notes,
        photos
      };
    };

    // 1. Authoritative Sheets V2 visits
    for (const v of persistence.visits) {
      const date = normalizeDateKey(v.date);
      if (!date) continue;
      const matchingAudits = auditsByVisitId.get(v.visitId) || [];
      auditsByVisitId.delete(v.visitId);

      const rec = buildFromConfirmedAudits({
        visitId: v.visitId,
        date,
        sapCode: v.sapCode,
        outletName: v.outletName,
        startTime: v.startTime,
        endTime: v.endTime,
        visitStatus: v.visitStatus,
        visitCategories: v.categoriesCompleted,
        catAudits: matchingAudits
      });
      groupedByVisitId.set(rec.visitId, rec);
    }

    // 2. Any confirmed Sheets V2 category audits whose visitId wasn't in visits[]
    for (const [visitId, list] of auditsByVisitId.entries()) {
      const first = list[0];
      const date = normalizeDateKey(first.date || first.timestamp);
      if (!date) continue;
      const rec = buildFromConfirmedAudits({
        visitId,
        date,
        sapCode: first.sapCode,
        outletName: first.outletName,
        catAudits: list
      });
      groupedByVisitId.set(rec.visitId, rec);
    }

    for (const [key, list] of orphanAuditsBySapDate.entries()) {
      const first = list[0];
      const date = normalizeDateKey(first.date || first.timestamp);
      if (!date) continue;
      const sap = normalizeSapCode(first.sapCode);
      if (sap && seenSapDateKeys.has(`${sap}|${date}`)) continue;
      const visitId = first.visitId || `v2_${key}`;
      const rec = buildFromConfirmedAudits({
        visitId,
        date,
        sapCode: first.sapCode,
        outletName: first.outletName,
        catAudits: list
      });
      groupedByVisitId.set(rec.visitId, rec);
    }

    // 3. Unsynced local drafts (never marked Completed — clearly flagged as Pending Sync / In Progress)
    const draftsByVisit = new Map<string, typeof persistence.unsyncedDrafts[string][]>();
    Object.values(persistence.unsyncedDrafts).forEach((draft) => {
      if (!draft) return;
      const key = draft.visitId || `draft_${draft.outletId}_${draft.date || getDohaDateKey()}`;
      const list = draftsByVisit.get(key) || [];
      list.push(draft);
      draftsByVisit.set(key, list);
    });

    draftsByVisit.forEach((drafts, draftVisitKey) => {
      const first = drafts[0];
      const date = normalizeDateKey(first.date || first.createdAt) || getDohaDateKey();
      const sap = normalizeSapCode(first.sapCode);
      const outlet =
        outletById.get(first.outletId) || (sap ? outletBySap.get(sap) : undefined);

      // If visit already exists in Sheets V2, mark it as having pending categories without inflating status
      const existing = groupedByVisitId.get(draftVisitKey);
      if (existing) {
        groupedByVisitId.set(draftVisitKey, {
          ...existing,
          isPendingSync: true
        });
        return;
      }

      const draftCats = Array.from(new Set(drafts.map((d) => d.category)));
      const sosVals = drafts
        .map((d) => d.record.shareOfShelfPct ?? d.record.primarySharePct)
        .filter((v): v is number => v !== undefined && Number.isFinite(v));
      const pgVals = drafts
        .map((d) => getAuditPlanogramScore(d.record))
        .filter((v): v is number => v !== null);
      const oosVals = drafts
        .map((d) => getAuditOosCount(d.record))
        .filter((v): v is number => v !== null);
      const photos = drafts
        .map((d) => d.record.annotatedPhotoUrl || d.record.photoUrl || d.record.photoDataUrl)
        .filter((u): u is string => Boolean(u));

      groupedByVisitId.set(draftVisitKey, {
        visitId: draftVisitKey,
        date,
        outletId: outlet?.id || first.outletId,
        sapCode: first.sapCode || outlet?.code || '',
        outletName: outlet?.name || first.outletName || first.outletId,
        checkInTime: formatClockOrNA(first.createdAt),
        checkOutTime: 'N/A',
        durationLabel: 'N/A',
        completionStatus: 'In Progress',
        isPendingSync: true,
        source: 'local_draft',
        auditTypes: draftCats,
        sosPct:
          sosVals.length > 0
            ? Math.round(sosVals.reduce((a, b) => a + b, 0) / sosVals.length)
            : null,
        planogramPct:
          pgVals.length > 0
            ? Math.round(pgVals.reduce((a, b) => a + b, 0) / pgVals.length)
            : null,
        oosCount: oosVals.length > 0 ? oosVals.reduce((a, b) => a + b, 0) : null,
        focusSkuCompliancePct: null,
        notes: drafts.map((d) => d.lastError || 'Pending backend sync').filter(Boolean),
        photos
      });
    });

    // 4. Non-overlapping Sheet 2 historical visits fallback (preserves legacy history without duplicating Sheets V2)
    const s2AuditsByDateSap = new Map<string, typeof livePjpDataset.sheet2Audits>();
    (livePjpDataset.sheet2Audits || []).forEach((a) => {
      const key = `${normalizeSapCode(a.sapCode)}|${a.date}`;
      const list = s2AuditsByDateSap.get(key) || [];
      list.push(a);
      s2AuditsByDateSap.set(key, list);
    });

    (livePjpDataset.sheet2Visits || [])
      .filter((v) => {
        const sap = normalizeSapCode(v.sapCode);
        const matchesRep =
          !v.repId ||
          matchesExecutiveIdentity(undefined, v.repId, executive.name, executive.repId);
        return matchesRep || Boolean(sap && outletBySap.has(sap));
      })
      .forEach((v, idx) => {
        const sap = normalizeSapCode(v.sapCode);
        if (!v.date) return;
        if (sap && seenSapDateKeys.has(`${sap}|${v.date}`)) return;

        const outlet = sap ? outletBySap.get(sap) : undefined;
        const matchingAudits = s2AuditsByDateSap.get(`${sap}|${v.date}`) || [];
        const sosVals = matchingAudits
          .map((a) => a.shareOfShelfPct)
          .filter((n): n is number => n !== null && Number.isFinite(n));
        const pgVals = matchingAudits
          .map((a) => a.planogramCompliancePct)
          .filter((n): n is number => n !== null && Number.isFinite(n));
        const oosVals = matchingAudits
          .map((a) => a.oosSkuCount)
          .filter((n): n is number => n !== null && Number.isFinite(n));
        const notes = matchingAudits
          .map((a) => a.issuesSummary)
          .filter((txt) => Boolean(txt && txt.trim()));

        const uniqueCats = Array.from(new Set(matchingAudits.map((a) => a.category)));
        const isCompleted =
          String(v.visitStatus || '').trim().toLowerCase() === 'completed' ||
          uniqueCats.length >= 3;

        const visitId = `s2_${v.sapCode}_${v.date}_${idx}`;
        if (sap) seenSapDateKeys.add(`${sap}|${v.date}`);

        groupedByVisitId.set(visitId, {
          visitId,
          date: v.date,
          outletId: outlet?.id || `out-sap-${sap}`,
          sapCode: v.sapCode,
          outletName: outlet?.name || `Outlet ${v.sapCode}`,
          checkInTime: 'N/A',
          checkOutTime: 'N/A',
          durationLabel: 'N/A',
          completionStatus: isCompleted ? 'Completed' : 'In Progress',
          isPendingSync: false,
          source: 'sheet2',
          auditTypes: uniqueCats.length > 0 ? uniqueCats : ['PJP Visit'],
          sosPct:
            sosVals.length > 0
              ? Math.round(sosVals.reduce((a, b) => a + b, 0) / sosVals.length)
              : null,
          planogramPct:
            pgVals.length > 0
              ? Math.round(pgVals.reduce((a, b) => a + b, 0) / pgVals.length)
              : null,
          oosCount: oosVals.length > 0 ? oosVals.reduce((a, b) => a + b, 0) : null,
          focusSkuCompliancePct: null,
          notes,
          photos: []
        });
      });

    // Ensure today's confirmed session audits not yet in visits[] appear accurately
    const todayKey = getDohaDateKey();
    Object.values(audits).forEach((rec) => {
      if (!isConfirmedCategoryAudit(rec, persistence.unsyncedDrafts)) return;
      const d = normalizeDateKey(rec.timestamp) || todayKey;
      const outlet = outletById.get(rec.outletId);
      const sap = normalizeSapCode(outlet?.code);
      if (rec.visitId && groupedByVisitId.has(rec.visitId)) return;
      if (sap && seenSapDateKeys.has(`${sap}|${d}`)) return;
      const vid = rec.visitId || `${rec.outletId}_${d}`;
      if (groupedByVisitId.has(vid)) return;

      const pg = getAuditPlanogramScore(rec);
      const oos = getAuditOosCount(rec);
      const sos = rec.shareOfShelfPct ?? rec.primarySharePct ?? null;
      const explicitFocus =
        rec.questionnaireAnswers?.focusSkuCompliancePct !== undefined &&
        Number.isFinite(Number(rec.questionnaireAnswers.focusSkuCompliancePct))
          ? Math.round(Number(rec.questionnaireAnswers.focusSkuCompliancePct))
          : null;
      const photos = [rec.annotatedPhotoUrl, rec.annotatedImage, rec.photoUrl, rec.photoDataUrl].filter(
        (u): u is string => Boolean(u)
      );

      groupedByVisitId.set(vid, {
        visitId: vid,
        date: d,
        outletId: rec.outletId,
        sapCode: outlet?.code || '',
        outletName: outlet?.name || rec.outletId,
        checkInTime: formatClockOrNA(rec.timestamp),
        checkOutTime: 'N/A',
        durationLabel:
          rec.auditDurationSeconds && rec.auditDurationSeconds > 0
            ? `${Math.max(1, Math.round(rec.auditDurationSeconds / 60))} min`
            : 'N/A',
        completionStatus: 'In Progress',
        isPendingSync: false,
        source: 'sheets_v2',
        auditTypes: [rec.category],
        sosPct: sos !== null && Number.isFinite(sos) ? Math.round(sos) : null,
        planogramPct: pg !== null ? Math.round(pg) : null,
        oosCount: oos,
        focusSkuCompliancePct: explicitFocus,
        notes: rec.discrepancyLog ? [rec.discrepancyLog] : [],
        photos
      });
    });

    return Array.from(groupedByVisitId.values()).sort((a, b) => b.date.localeCompare(a.date));
  }, [
    persistence.visits,
    persistence.historicalAudits,
    persistence.unsyncedDrafts,
    livePjpDataset,
    assignedOutlets,
    executive.name,
    executive.repId,
    audits
  ]);

  const selectedVisitBase = useMemo(
    () => (selectedVisitId ? visitLogs.find((v) => v.visitId === selectedVisitId) || null : null),
    [selectedVisitId, visitLogs]
  );

  // Hydrate full backend visit detail on drill-down OR direct /visits/:visitId deep-link
  useEffect(() => {
    const targetVisitId = selectedVisitBase?.visitId || (routeVisitId ? routeVisitId.trim() : '');
    if (!targetVisitId) {
      setVisitDetail(null);
      setDetailError(null);
      setDetailErrorCode(null);
      setIsLoadingDetail(false);
      return;
    }

    if (selectedVisitBase && selectedVisitBase.source !== 'sheets_v2') {
      setVisitDetail(null);
      setDetailError(null);
      setDetailErrorCode(null);
      setIsLoadingDetail(false);
      return;
    }

    let active = true;
    setIsLoadingDetail(true);
    setDetailError(null);
    setDetailErrorCode(null);
    persistence
      .fetchVisitDetail(targetVisitId)
      .then((res) => {
        if (!active) return;
        setVisitDetail(res);
      })
      .catch((err: any) => {
        if (!active) return;
        const msg = String(err?.message || 'Unable to load full visit detail');
        const lower = msg.toLowerCase();
        if (lower.includes('forbidden') || lower.includes('403') || lower.includes('another executive')) {
          setDetailErrorCode('forbidden');
        } else if (lower.includes('not found') || lower.includes('404')) {
          setDetailErrorCode('not_found');
        }
        setDetailError(msg);
      })
      .finally(() => {
        if (active) setIsLoadingDetail(false);
      });

    return () => {
      active = false;
    };
  }, [selectedVisitBase?.visitId, selectedVisitBase?.source, routeVisitId, persistence.fetchVisitDetail]);

  const selectedVisit = useMemo<VisitLogRecord | null>(() => {
    const base: VisitLogRecord | null =
      selectedVisitBase ||
      (visitDetail && visitDetail.visit
        ? {
            visitId: visitDetail.visitId || visitDetail.visit.visitId,
            date: visitDetail.visit.date || getDohaDateKey(),
            outletId: visitDetail.visit.sapCode
              ? `out-sap-${visitDetail.visit.sapCode}`
              : visitDetail.visit.visitId,
            sapCode: visitDetail.visit.sapCode || '',
            outletName:
              visitDetail.visit.outletName || visitDetail.visit.sapCode || 'Verified Store Visit',
            checkInTime: formatClockOrNA(visitDetail.visit.startTime),
            checkOutTime: formatClockOrNA(visitDetail.visit.endTime),
            durationLabel: computeDurationLabel(
              visitDetail.visit.startTime,
              visitDetail.visit.endTime,
              visitDetail.categoryAudits?.reduce(
                (sum, a) => sum + (a.auditDurationSeconds || 0),
                0
              ) || undefined
            ),
            completionStatus:
              visitDetail.visit.visitStatus === 'completed' ? 'Completed' : 'In Progress',
            isPendingSync: false,
            source: 'sheets_v2',
            auditTypes: (visitDetail.visit.categoriesCompleted || []).filter(Boolean),
            sosPct: null,
            planogramPct: null,
            oosCount: null,
            focusSkuCompliancePct: null,
            notes: [],
            photos: []
          }
        : null);

    if (!base) return null;
    if (!visitDetail || visitDetail.visitId !== base.visitId) {
      return base;
    }

    const detailAudits = visitDetail.categoryAudits || [];
    if (detailAudits.length === 0) return base;

    const photos = Array.from(
      new Set([
        ...base.photos,
        ...detailAudits
          .flatMap((a) => [a.driveProxyUrl, a.annotatedPhotoUrl, a.photoUrl])
          .filter((u): u is string => Boolean(u && !u.startsWith('data:')))
      ])
    );

    const sosVals = detailAudits
      .map((a) => a.shareOfShelfPct ?? a.primarySharePct)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const pgVals = detailAudits
      .map((a) => getAuditPlanogramScore(a))
      .filter((v): v is number => v !== null);
    const oosVals = detailAudits
      .map((a) => getAuditOosCount(a))
      .filter((v): v is number => v !== null);

    const intelNotes = [
      ...(visitDetail.storeIntel || []).map((r: any) => r?.notes || r?.summary || ''),
      ...(visitDetail.competitorIntel || []).map((r: any) =>
        r?.brand ? `Competitor (${r.brand}): ${r.activity || r.notes || ''}` : ''
      ),
      ...(visitDetail.ourMarketIntel || []).map((r: any) =>
        r?.activity ? `Market Intel: ${r.activity}` : ''
      ),
      ...(visitDetail.salesIntel || []).map((r: any) =>
        r?.notes || r?.order_mton ? `Sales Intel: ${r.order_mton ? `${r.order_mton} MT` : ''} ${r.notes || ''}` : ''
      )
    ]
      .map((s) => String(s || '').trim())
      .filter(Boolean);

    const notes = Array.from(
      new Set([
        ...base.notes,
        ...detailAudits.map((a) => (a.discrepancyLog || '').trim()).filter(Boolean),
        ...intelNotes
      ])
    );

    const detailFocusVals = detailAudits
      .map((a) => {
        const explicit = (a as any)?.focusSkuCompliancePct ?? a.questionnaireAnswers?.focusSkuCompliancePct;
        return explicit !== undefined && explicit !== null && Number.isFinite(Number(explicit))
          ? Number(explicit)
          : null;
      })
      .filter((v): v is number => v !== null);

    return {
      ...base,
      photos,
      notes,
      sosPct:
        base.sosPct !== null
          ? base.sosPct
          : sosVals.length > 0
          ? Math.round(sosVals.reduce((s, v) => s + v, 0) / sosVals.length)
          : null,
      planogramPct:
        base.planogramPct !== null
          ? base.planogramPct
          : pgVals.length > 0
          ? Math.round(pgVals.reduce((s, v) => s + v, 0) / pgVals.length)
          : null,
      oosCount:
        base.oosCount !== null
          ? base.oosCount
          : oosVals.length > 0
          ? oosVals.reduce((s, v) => s + v, 0)
          : null,
      focusSkuCompliancePct:
        base.focusSkuCompliancePct !== null
          ? base.focusSkuCompliancePct
          : detailFocusVals.length > 0
          ? Math.round(detailFocusVals.reduce((s, v) => s + v, 0) / detailFocusVals.length)
          : null,
      auditTypes: Array.from(
        new Set([...base.auditTypes, ...detailAudits.map((a) => a.category)])
      )
    };
  }, [selectedVisitBase, visitDetail]);

  const filteredVisits = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return visitLogs.filter((v) => {
      if (statusFilter !== 'All' && v.completionStatus !== statusFilter) return false;
      if (dateFrom && v.date < dateFrom) return false;
      if (dateTo && v.date > dateTo) return false;
      if (!q) return true;
      return (
        v.outletName.toLowerCase().includes(q) ||
        v.sapCode.toLowerCase().includes(q) ||
        v.visitId.toLowerCase().includes(q) ||
        v.auditTypes.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [visitLogs, statusFilter, dateFrom, dateTo, searchQuery]);

  const handleLoadMoreHistory = async () => {
    await persistence.loadMoreHistory({
      from: dateFrom || undefined,
      to: dateTo || undefined,
      knownOutlets: assignedOutlets
    });
  };

  if (routeVisitId && !selectedVisit && isLoadingDetail) {
    return (
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
        <MoreSubViewHeader
          eyebrow="FIELD OPERATIONS / HISTORY"
          title="VISIT DETAIL"
          subtitle={`Loading visit ${routeVisitId}…`}
          onBack={handleCloseVisit}
        />
        <div className="flex-1 flex items-center justify-center p-6 gap-2 text-xs text-[var(--text-secondary)]">
          <Loader2 size={16} className="animate-spin text-[#008DFF]" />
          <span>Hydrating verified visit details from Google Sheets V2…</span>
        </div>
      </div>
    );
  }

  if (routeVisitId && !selectedVisit && detailErrorCode === 'forbidden') {
    return (
      <AccessDeniedScreen
        title="Visit Access Restricted"
        description="This store visit record belongs to another field executive and cannot be viewed under your current account."
        actionLabel="Back to Visit Logs"
        onAction={handleCloseVisit}
      />
    );
  }

  if (routeVisitId && !selectedVisit && (detailErrorCode === 'not_found' || detailError)) {
    return (
      <RouteNotFoundScreen
        title="Visit Record Not Found"
        description={`No verified store visit record matched ID "${routeVisitId}".`}
        actionLabel="Back to Visit Logs"
        onAction={handleCloseVisit}
      />
    );
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      <MoreSubViewHeader
        eyebrow="FIELD OPERATIONS / HISTORY"
        title="VISIT LOGS"
        subtitle={`${filteredVisits.length} verified store visit${filteredVisits.length === 1 ? '' : 's'}`}
        onBack={() => (selectedVisit ? handleCloseVisit() : onBack())}
      />

      {selectedVisit ? (
        <div className="flex-1 overflow-y-auto px-4 md:px-6 py-4 pb-28 md:pb-8">
          <div className="max-w-4xl mx-auto space-y-4">
            <div className="cockpit-panel rounded-[16px] p-4 md:p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="font-mono text-xs font-bold text-[#0066FF] dark:text-[#00C8FF] ov-tabular">
                    {formatDateOnly(selectedVisit.date)} · {selectedVisit.visitId}
                  </p>
                  <h2 className="font-heading text-2xl font-extrabold uppercase text-[var(--text-primary)]">
                    {selectedVisit.outletName}
                  </h2>
                  <p className="text-xs text-[var(--text-secondary)] ov-tabular">
                    Check-In: {selectedVisit.checkInTime} · Check-Out: {selectedVisit.checkOutTime} ·
                    Duration: {selectedVisit.durationLabel}
                  </p>
                </div>

                <div className="flex flex-col items-end gap-1.5 shrink-0">
                  <span
                    className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                      selectedVisit.completionStatus === 'Completed'
                        ? 'bg-[#22C55E]/15 border-[#22C55E]/40 text-emerald-700 dark:text-[#22C55E]'
                        : 'bg-[#FFB800]/15 border-[#FFB800]/40 text-amber-700 dark:text-[#FFB800]'
                    }`}
                  >
                    {selectedVisit.completionStatus}
                  </span>
                  {selectedVisit.isPendingSync && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 border border-amber-500/35 text-amber-600 dark:text-amber-400">
                      <CloudOff size={10} />
                      Pending Sync
                    </span>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {[
                  {
                    label: 'Share of Shelf',
                    value: formatKpiNumber(selectedVisit.sosPct, '%'),
                    tone: 'text-[#0066FF] dark:text-[#00C8FF]'
                  },
                  {
                    label: 'Planogram',
                    value: formatKpiNumber(selectedVisit.planogramPct, '%'),
                    tone: 'text-[#22C55E]'
                  },
                  {
                    label: 'OOS SKUs',
                    value: formatKpiNumber(selectedVisit.oosCount),
                    tone:
                      selectedVisit.oosCount !== null && selectedVisit.oosCount > 0
                        ? 'text-[#EF4444]'
                        : 'text-[var(--text-primary)]'
                  },
                  {
                    label: 'Focus SKU Comp.',
                    value: formatKpiNumber(selectedVisit.focusSkuCompliancePct, '%'),
                    tone: 'text-[var(--text-primary)]'
                  }
                ].map((m) => (
                  <div key={m.label} className="cockpit-surface-elevated rounded-[12px] p-3">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                      {m.label}
                    </p>
                    <p className={`font-heading text-2xl font-extrabold mt-0.5 ov-tabular ${m.tone}`}>
                      {m.value}
                    </p>
                  </div>
                ))}
              </div>

              {isLoadingDetail && (
                <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
                  <Loader2 size={13} className="animate-spin text-[#008DFF]" />
                  <span>Loading complete visit audit details from Google Sheets V2...</span>
                </div>
              )}

              {detailError && (
                <div className="flex items-center gap-2 text-xs text-amber-600 dark:text-amber-400">
                  <AlertTriangle size={13} />
                  <span>{detailError} — showing synced summary.</span>
                </div>
              )}

              <div className="space-y-1.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  Audit Types Recorded
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {selectedVisit.auditTypes.map((type) => (
                    <span
                      key={type}
                      className="px-2.5 py-1 rounded-[10px] cockpit-surface-elevated text-xs font-semibold text-[var(--text-primary)]"
                    >
                      {type}
                    </span>
                  ))}
                </div>
              </div>

              {visitDetail && visitDetail.categoryAudits.length > 0 && (
                <div className="space-y-2">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                    Category Breakdown ({visitDetail.categoryAudits.length})
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {visitDetail.categoryAudits.map((ca) => {
                      const pgScore = getAuditPlanogramScore(ca);
                      const oosVal = getAuditOosCount(ca);
                      return (
                        <div
                          key={ca.auditId || `${ca.visitId}_${ca.category}`}
                          className="cockpit-surface-elevated rounded-[12px] p-2.5 space-y-1"
                        >
                          <p className="text-xs font-bold text-[var(--text-primary)]">
                            {ca.category}
                          </p>
                          <p className="text-[11px] text-[var(--text-secondary)] ov-tabular">
                            SOS {formatKpiNumber(ca.shareOfShelfPct ?? ca.primarySharePct, '%')} · PG{' '}
                            {formatKpiNumber(pgScore, '%')} · OOS {formatKpiNumber(oosVal)}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {visitDetail && (
                <div className="space-y-3">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                    Field Intelligence Datasets (5 Modules)
                  </p>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {[
                      {
                        title: '1. Our Market Intel',
                        rows: visitDetail.ourMarketIntel || [],
                        formatRow: (r: any) => [
                          { k: 'Category', v: r.category },
                          { k: 'Price Tag OK', v: r.price_tag_ok ?? r.os_price_tag_ok },
                          { k: 'Damaged Stock', v: r.damaged_stock ?? r.os_damaged_stock },
                          { k: 'POSM / Gondola', v: r.gondola_available ?? r.dn_gondola_available },
                          { k: 'Promo Active', v: r.our_promo_active ?? r.os_promo_active },
                          { k: 'Details', v: r.our_promo_details || r.price_tag_notes || r.notes }
                        ]
                      },
                      {
                        title: '2. Competitor Intel',
                        rows: visitDetail.competitorIntel || [],
                        formatRow: (r: any) => [
                          { k: 'Category', v: r.category },
                          { k: 'Competitor Promo', v: r.competitor_promo ?? r.ci_promo_active },
                          { k: 'Brand', v: r.competitor_brand ?? r.ci_brand },
                          { k: 'Promo Details', v: r.competitor_promo_details || r.ci_promo_details || r.notes },
                          { k: 'Secondary Display', v: r.comp_secondary_display ?? r.dn_comp_pallet }
                        ]
                      },
                      {
                        title: '3. New Product Intel',
                        rows: visitDetail.newProductIntel || [],
                        formatRow: (r: any) => [
                          { k: 'Category', v: r.category },
                          { k: 'Brand', v: r.brand || r.np_brand },
                          { k: 'Product Name', v: r.product_name || r.np_name },
                          { k: 'Pack Size', v: r.pack_size || r.np_pack_size },
                          { k: 'Price (QAR)', v: r.price || r.np_price },
                          { k: 'Origin / Notes', v: r.origin || r.notes || r.np_notes }
                        ]
                      },
                      {
                        title: '4. Store / Backroom Intel',
                        rows: visitDetail.storeIntel || [],
                        formatRow: (r: any) => [
                          { k: 'Category', v: r.category },
                          { k: 'Backroom Stock', v: r.backroom_stock ?? r.bs_available },
                          { k: 'Stock Level', v: r.stock_level || r.bs_stock_level },
                          { k: 'Cleanliness / Issues', v: r.store_issues || r.backroom_notes || r.notes }
                        ]
                      },
                      {
                        title: '5. Sales / Order Intel',
                        rows: visitDetail.salesIntel || [],
                        formatRow: (r: any) => [
                          { k: 'Category', v: r.category },
                          { k: 'Order Placed', v: r.order_placed ?? r.so_order_placed },
                          { k: 'LPO / Order Ref', v: r.lpo_number || r.order_ref },
                          { k: 'Feedback / Risk', v: r.buyer_feedback || r.delisting_risk || r.notes }
                        ]
                      }
                    ].map((section) => (
                      <div
                        key={section.title}
                        className="cockpit-surface-elevated rounded-[12px] p-3 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-[#0066FF] dark:text-[#00C8FF]">
                            {section.title}
                          </p>
                          <span className="text-[10px] font-mono text-[var(--text-muted)]">
                            {section.rows.length} {section.rows.length === 1 ? 'record' : 'records'}
                          </span>
                        </div>
                        {section.rows.length === 0 ? (
                          <p className="text-[11px] text-[var(--text-muted)] italic">N/A — No entries recorded</p>
                        ) : (
                          <div className="space-y-1.5">
                            {section.rows.map((row: any, idx: number) => {
                              const fields = section
                                .formatRow(row)
                                .map((f) => ({
                                  k: f.k,
                                  v:
                                    f.v === undefined || f.v === null || String(f.v).trim() === ''
                                      ? 'N/A'
                                      : String(f.v).trim()
                                }));
                              return (
                                <div
                                  key={row.row_key || `${section.title}_${idx}`}
                                  className="rounded-[9px] bg-black/5 dark:bg-white/[0.03] px-2.5 py-2 space-y-0.5 text-[11px]"
                                >
                                  {fields.map((f) => (
                                    <div key={f.k} className="flex justify-between gap-2">
                                      <span className="text-[var(--text-muted)] shrink-0">{f.k}:</span>
                                      <span className="text-[var(--text-primary)] font-medium text-right break-words">
                                        {f.v}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {selectedVisit.notes.length > 0 && (
                <div className="cockpit-surface-elevated rounded-[12px] p-3.5 space-y-1.5">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                    Visit Notes & Observations
                  </p>
                  {selectedVisit.notes.map((n, idx) => (
                    <p key={idx} className="text-xs text-[var(--text-secondary)]">
                      • {n}
                    </p>
                  ))}
                </div>
              )}

              {selectedVisit.photos.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                      Associated Photos ({selectedVisit.photos.length})
                    </p>
                    <button
                      type="button"
                      onClick={() => onOpenGalleryForOutlet(selectedVisit.outletName)}
                      className="text-xs font-semibold text-[#0066FF] dark:text-[#00C8FF] flex items-center gap-1 cursor-pointer"
                    >
                      <Images size={13} />
                      View in Gallery
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {selectedVisit.photos.map((url, idx) => (
                      <div
                        key={idx}
                        className="aspect-[4/3] rounded-[10px] overflow-hidden border border-[#104878]"
                      >
                        <ResilientDriveImage
                          src={url}
                          alt={`Visit photo ${idx + 1}`}
                          className="w-full h-full object-cover"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto px-4 md:px-6 py-4 pb-28 md:pb-8">
          <div className="max-w-6xl mx-auto space-y-3.5">
            {(persistence.isStale || persistence.error) && (
              <div className="cockpit-panel rounded-[14px] px-3.5 py-2.5 border-amber-500/40 bg-amber-500/10 flex items-center gap-2 text-xs text-amber-700 dark:text-amber-300">
                <AlertTriangle size={14} className="shrink-0" />
                <span>
                  {persistence.error || 'Showing previously synced visit records while reconnecting.'}
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
              <div className="relative md:col-span-2">
                <Search
                  size={15}
                  className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search outlet name, SAP code, or category..."
                  className="w-full min-h-[44px] pl-10 pr-4 rounded-[14px] cockpit-surface-elevated text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[#008DFF]"
                />
              </div>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                aria-label="From date"
                className="min-h-[44px] rounded-[14px] cockpit-surface-elevated px-3 text-xs text-[var(--text-primary)]"
              />
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                aria-label="To date"
                className="min-h-[44px] rounded-[14px] cockpit-surface-elevated px-3 text-xs text-[var(--text-primary)]"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {(['All', 'Completed', 'In Progress'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setStatusFilter(tab)}
                    className={`min-h-[38px] px-3.5 rounded-[12px] text-xs font-semibold cursor-pointer ${
                      statusFilter === tab
                        ? 'bg-[#0066FF] text-white'
                        : 'cockpit-surface-elevated text-[var(--text-secondary)]'
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>

              {(dateFrom || dateTo || persistence.hasMoreHistory) && (
                <button
                  type="button"
                  disabled={persistence.isLoadingMore}
                  onClick={handleLoadMoreHistory}
                  className="min-h-[38px] px-3.5 rounded-[12px] cockpit-surface-elevated border-[#008DFF]/40 hover:border-[#008DFF] text-xs font-bold uppercase tracking-wider font-heading text-[#0066FF] dark:text-[#00C8FF] cursor-pointer disabled:opacity-60 inline-flex items-center gap-1.5"
                >
                  {persistence.isLoadingMore && <Loader2 size={12} className="animate-spin" />}
                  <span>
                    {persistence.isLoadingMore
                      ? 'Querying Sheets V2...'
                      : dateFrom || dateTo
                      ? 'Search Date Range (>30d)'
                      : 'Load Older Visits (>30d)'}
                  </span>
                </button>
              )}
            </div>

            {persistence.isBootstrapping && visitLogs.length === 0 ? (
              <div className="space-y-2.5">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="cockpit-panel rounded-[15px] h-24 animate-pulse" />
                ))}
              </div>
            ) : filteredVisits.length === 0 ? (
              <div className="cockpit-panel rounded-[16px] p-8 text-center space-y-2">
                <ClipboardCheck size={24} className="mx-auto text-indigo-400" />
                <p className="font-heading text-lg font-bold uppercase text-[var(--text-primary)]">
                  No Recorded Visits Found
                </p>
                <p className="text-xs text-[var(--text-secondary)] max-w-sm mx-auto">
                  Verified store visits synced to Google Sheets V2 will appear chronologically here.
                  {dateFrom ? ' For dates older than 30 days, query the archive below.' : ''}
                </p>
                <div className="pt-2">
                  <button
                    type="button"
                    disabled={persistence.isLoadingMore}
                    onClick={handleLoadMoreHistory}
                    className="min-h-[40px] px-4 rounded-[12px] cockpit-surface-elevated text-xs font-bold uppercase tracking-wider font-heading text-[#0066FF] dark:text-[#00C8FF] hover:border-[#008DFF] cursor-pointer disabled:opacity-60"
                  >
                    {persistence.isLoadingMore
                      ? 'Loading Older History...'
                      : dateFrom || dateTo
                      ? 'Search Selected Date Range in Sheets V2'
                      : 'Load Older Visits (Up to 365 Days)'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredVisits.map((v) => (
                  <button
                    key={v.visitId}
                    type="button"
                    onClick={() => handleOpenVisit(v.visitId)}
                    className="w-full cockpit-panel rounded-[15px] p-3.5 text-left hover:border-[#008DFF] transition-all cursor-pointer flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)] ov-tabular">
                        <span className="inline-flex items-center gap-1 font-semibold text-[#0066FF] dark:text-[#00C8FF]">
                          <Calendar size={12} />
                          {formatDateOnly(v.date)}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Clock size={12} />
                          {v.checkInTime} – {v.checkOutTime} ({v.durationLabel})
                        </span>
                      </div>
                      <p className="font-heading text-lg font-bold uppercase text-[var(--text-primary)] truncate">
                        {v.outletName}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-secondary)] ov-tabular">
                        <span>{v.auditTypes.join(', ')}</span>
                        <span className="text-[#0066FF] dark:text-[#00C8FF] font-semibold">
                          · SOS {formatKpiNumber(v.sosPct, '%')}
                        </span>
                        <span className="text-[#22C55E] font-semibold">
                          · Planogram {formatKpiNumber(v.planogramPct, '%')}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {v.isPendingSync && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 border border-amber-500/35 text-amber-600 dark:text-amber-400">
                          Pending Sync
                        </span>
                      )}
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[10px] font-semibold border ${
                          v.completionStatus === 'Completed'
                            ? 'bg-[#22C55E]/15 border-[#22C55E]/40 text-emerald-700 dark:text-[#22C55E]'
                            : 'bg-[#FFB800]/15 border-[#FFB800]/40 text-amber-700 dark:text-[#FFB800]'
                        }`}
                      >
                        {v.completionStatus}
                      </span>
                      <ChevronRight size={16} className="text-[var(--text-muted)]" />
                    </div>
                  </button>
                ))}

                {persistence.hasMoreHistory && (
                  <div className="flex justify-center pt-2">
                    <button
                      type="button"
                      disabled={persistence.isLoadingMore}
                      onClick={handleLoadMoreHistory}
                      className="min-h-[44px] px-5 rounded-[14px] cockpit-surface-elevated text-xs font-bold uppercase tracking-wider font-heading text-[#0066FF] dark:text-[#00C8FF] hover:border-[#008DFF] cursor-pointer disabled:opacity-60 inline-flex items-center gap-2"
                    >
                      {persistence.isLoadingMore && <Loader2 size={14} className="animate-spin" />}
                      <span>
                        {persistence.isLoadingMore ? 'Loading Older Visits...' : 'Load Older Visits'}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
