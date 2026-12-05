import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import {
  CategoryAuditRecord,
  CategoryType,
  Outlet,
  UserProfile
} from '../types';
import { apiFetch, sanitizeExternalText } from '../utils/authSession';
import { getDohaDateKey } from '../utils/dohaTime';
import {
  orchestrateAuditSaveSync,
  OrchestratedAuditSyncParams
} from '../services/googleSheetsService';
import { clearLivePjpCache } from '../services/pjpService';
import { clearFieldRequestsCache } from '../services/requestsService';
import {
  BackendActiveVisionJob,
  BackendCategoryAuditRow,
  BackendVisitRow,
  BootstrapCachePayload,
  HydratedCategoryAudit,
  HydratedVisitSummary,
  IntelSummariesSnapshot,
  PerformanceSummaryData,
  PersistenceLifecycleStatus,
  SyncDigestInfo,
  UnsyncedAuditDraft,
  clearExecutiveClientCaches,
  dedupeHydratedAudits,
  dedupeHydratedVisits,
  loadBootstrapCache,
  loadUnsyncedDrafts,
  mapBackendCategoryAuditRow,
  mapBackendVisitRow,
  matchesUserIdentityForCache,
  reconcileConfirmedTodayAudits,
  reconcileTodayAuditsWithBackend,
  saveBootstrapCache,
  saveUnsyncedDrafts
} from '../services/auditPersistenceService';

export interface VisitDetailHydrationResult {
  visitId: string;
  visit: HydratedVisitSummary | null;
  categoryAudits: HydratedCategoryAudit[];
  planogramCompliance: any[];
  planogramScorecardAcks: any[];
  ourMarketIntel: any[];
  competitorIntel: any[];
  newProductIntel: any[];
  storeIntel: any[];
  salesIntel: any[];
  visionJobs: BackendActiveVisionJob[];
  syncDigest: SyncDigestInfo | null;
}

export interface GalleryPhotoItem {
  id: string;
  drive_id: string;
  drive_url: string;
  proxy_url: string;
  photo_type: string;
  source_table: string;
  visit_id: string;
  audit_id: string;
  date: string;
  timestamp: string;
  rep_id: string;
  rep_name: string;
  sap_code: string;
  outlet_name: string;
  category: string;
  caption: string;
}

export interface AuditPersistenceContextValue {
  currentUser: UserProfile | null;
  status: PersistenceLifecycleStatus;
  isBootstrapping: boolean;
  isLoadingMore: boolean;
  isRevalidating: boolean;
  isLoadingSummary: boolean;
  isStale: boolean;
  error: string | null;
  lastSyncedAt: string | null;
  syncDigest: SyncDigestInfo | null;
  loadedDays: number;
  sinceDate: string | null;
  untilDate: string | null;
  hasMoreHistory: boolean;
  nextCursor: string | null;
  totalMatched: number;
  visits: HydratedVisitSummary[];
  historicalAudits: HydratedCategoryAudit[];
  todayAuditsByKey: Record<string, CategoryAuditRecord>;
  confirmedTodayAuditsByKey: Record<string, CategoryAuditRecord>;
  intelSummaries: IntelSummariesSnapshot;
  activeVisionJobs: BackendActiveVisionJob[];
  performanceSummary: PerformanceSummaryData | null;
  unsyncedDrafts: Record<string, UnsyncedAuditDraft>;
  unsyncedCount: number;
  isRetryingUnsynced: boolean;
  bootstrapForUser: (
    profile: UserProfile,
    options?: {
      force?: boolean;
      days?: number;
      knownOutlets?: Outlet[];
      reason?: string;
    }
  ) => Promise<void>;
  loadMoreHistory: (options?: {
    from?: string;
    to?: string;
    limit?: number;
    knownOutlets?: Outlet[];
  }) => Promise<{ loadedCount: number; hasMore: boolean }>;
  refreshPerformanceSummary: (options?: {
    from?: string;
    to?: string;
    category?: string;
    repId?: string;
    force?: boolean;
  }) => Promise<PerformanceSummaryData | null>;
  revalidateAfterAuditSave: (options?: {
    knownOutlets?: Outlet[];
    auditId?: string;
  }) => Promise<void>;
  fetchVisitDetail: (
    visitId: string,
    force?: boolean
  ) => Promise<VisitDetailHydrationResult | null>;
  fetchGalleryPage: (params?: {
    from?: string;
    to?: string;
    sapCode?: string;
    category?: string;
    cursor?: number;
    limit?: number;
    repId?: string;
    force?: boolean;
  }) => Promise<{
    items: GalleryPhotoItem[];
    total: number;
    hasMore: boolean;
    nextCursor: string | null;
  } | null>;
  reconcileVisionJobs: () => Promise<BackendActiveVisionJob[]>;
  registerKnownOutlets: (outlets: Outlet[]) => void;
  registerUnsyncedDraft: (draft: {
    auditId: string;
    visitId: string;
    outletId: string;
    sapCode?: string;
    outletName: string;
    category: CategoryType;
    record: CategoryAuditRecord;
    syncParams?: OrchestratedAuditSyncParams;
    failedTargets?: Array<'apps_script' | 'sheet_write'>;
    failedPhotoIds?: string[];
    lastError?: string;
  }) => void;
  markDraftSynced: (auditId: string, knownOutlets?: Outlet[]) => Promise<void>;
  retryUnsyncedDraft: (auditId: string) => Promise<boolean>;
  retryAllUnsyncedDrafts: () => Promise<{ succeeded: number; failed: number }>;
  clearForAccountSwitch: (previousUsername?: string) => void;
}

const EMPTY_INTEL: IntelSummariesSnapshot = {
  ourMarketIntel: [],
  competitorIntel: [],
  newProductIntel: [],
  storeIntel: [],
  salesIntel: [],
  planogramScorecardAcks: []
};

const AuditPersistenceContext = createContext<AuditPersistenceContextValue | null>(null);

const FOCUS_SYNC_COOLDOWN_MS = 20_000;
const PERIODIC_REVALIDATE_MS = 90_000;

export const AuditPersistenceProvider: React.FC<{ children: React.ReactNode }> = ({
  children
}) => {
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);
  const [status, setStatus] = useState<PersistenceLifecycleStatus>('idle');
  const [isBootstrapping, setIsBootstrapping] = useState<boolean>(false);
  const [isLoadingMore, setIsLoadingMore] = useState<boolean>(false);
  const [isRevalidating, setIsRevalidating] = useState<boolean>(false);
  const [isLoadingSummary, setIsLoadingSummary] = useState<boolean>(false);
  const [isStale, setIsStale] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [syncDigest, setSyncDigest] = useState<SyncDigestInfo | null>(null);
  const [loadedDays, setLoadedDays] = useState<number>(30);
  const [sinceDate, setSinceDate] = useState<string | null>(null);
  const [untilDate, setUntilDate] = useState<string | null>(null);
  const [hasMoreHistory, setHasMoreHistory] = useState<boolean>(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [totalMatched, setTotalMatched] = useState<number>(0);

  const [visits, setVisits] = useState<HydratedVisitSummary[]>([]);
  const [historicalAudits, setHistoricalAudits] = useState<HydratedCategoryAudit[]>([]);
  const [intelSummaries, setIntelSummaries] = useState<IntelSummariesSnapshot>(EMPTY_INTEL);
  const [activeVisionJobs, setActiveVisionJobs] = useState<BackendActiveVisionJob[]>([]);
  const [performanceSummary, setPerformanceSummary] = useState<PerformanceSummaryData | null>(null);
  const [unsyncedDrafts, setUnsyncedDrafts] = useState<Record<string, UnsyncedAuditDraft>>({});
  const [isRetryingUnsynced, setIsRetryingUnsynced] = useState<boolean>(false);
  const [knownOutlets, setKnownOutlets] = useState<Outlet[]>([]);

  const activeUserRef = useRef<UserProfile | null>(null);
  const knownOutletsRef = useRef<Outlet[]>([]);
  const knownOutletsSigRef = useRef<string>('');
  const requestGenRef = useRef<number>(0);
  const lastDigestCheckAtRef = useRef<number>(0);
  const visitsRef = useRef<HydratedVisitSummary[]>([]);
  const auditsRef = useRef<HydratedCategoryAudit[]>([]);
  const intelRef = useRef<IntelSummariesSnapshot>(EMPTY_INTEL);
  const perfRef = useRef<PerformanceSummaryData | null>(null);
  const activeJobsRef = useRef<BackendActiveVisionJob[]>([]);
  const syncDigestRef = useRef<SyncDigestInfo | null>(null);
  const visitDetailCacheRef = useRef<Map<string, VisitDetailHydrationResult>>(new Map());
  const inFlightBootstrapRef = useRef<Promise<void> | null>(null);

  visitsRef.current = visits;
  auditsRef.current = historicalAudits;
  intelRef.current = intelSummaries;
  perfRef.current = performanceSummary;
  activeJobsRef.current = activeVisionJobs;
  syncDigestRef.current = syncDigest;

  const registerKnownOutlets = useCallback((outlets: Outlet[]) => {
    knownOutletsRef.current = outlets;
    const sig = outlets
      .map((o) => `${o.id}:${o.code || ''}:${o.name || ''}`)
      .join('|');
    if (sig === knownOutletsSigRef.current) return;
    knownOutletsSigRef.current = sig;
    setKnownOutlets(outlets);
  }, []);

  const resetInMemoryState = useCallback(() => {
    visitDetailCacheRef.current.clear();
    inFlightBootstrapRef.current = null;
    lastDigestCheckAtRef.current = 0;
    knownOutletsRef.current = [];
    knownOutletsSigRef.current = '';
    setKnownOutlets([]);
    setStatus('idle');
    setIsBootstrapping(false);
    setIsLoadingMore(false);
    setIsRevalidating(false);
    setIsLoadingSummary(false);
    setIsStale(false);
    setError(null);
    setLastSyncedAt(null);
    setSyncDigest(null);
    setLoadedDays(30);
    setSinceDate(null);
    setUntilDate(null);
    setHasMoreHistory(false);
    setNextCursor(null);
    setTotalMatched(0);
    setVisits([]);
    setHistoricalAudits([]);
    setIntelSummaries(EMPTY_INTEL);
    setActiveVisionJobs([]);
    setPerformanceSummary(null);
    setUnsyncedDrafts({});
  }, []);

  const clearForAccountSwitch = useCallback(
    (previousUsername?: string) => {
      requestGenRef.current += 1;
      const prevUser = previousUsername || activeUserRef.current?.username;
      activeUserRef.current = null;
      setCurrentUser(null);
      resetInMemoryState();
      clearLivePjpCache();
      clearFieldRequestsCache();
      clearExecutiveClientCaches({
        previousUsername: prevUser,
        clearPreviousWorkspace: true
      });
    },
    [resetInMemoryState]
  );

  const persistSnapshotToUserCache = useCallback(
    (
      profile: UserProfile,
      snapshot: {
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
    ) => {
      const payload: BootstrapCachePayload = {
        username: profile.username,
        repId: profile.repId,
        savedAt: Date.now(),
        ...snapshot
      };
      saveBootstrapCache(payload);
    },
    []
  );

  const pruneConfirmedDrafts = useCallback(
    (profile: UserProfile, confirmedIds: string[]) => {
      if (confirmedIds.length === 0) return;
      const idSet = new Set(confirmedIds);
      setUnsyncedDrafts((prev) => {
        const next: Record<string, UnsyncedAuditDraft> = {};
        let changed = false;
        for (const [k, v] of Object.entries(prev)) {
          if (v && idSet.has(v.auditId)) {
            changed = true;
          } else if (v) {
            next[k] = v;
          }
        }
        if (changed) {
          saveUnsyncedDrafts(profile.username, next);
          return next;
        }
        return prev;
      });
    },
    []
  );

  const refreshPerformanceSummary = useCallback(
    async (options?: {
      from?: string;
      to?: string;
      category?: string;
      repId?: string;
      force?: boolean;
    }): Promise<PerformanceSummaryData | null> => {
      const profile = activeUserRef.current;
      if (!profile) return null;
      const gen = requestGenRef.current;
      setIsLoadingSummary(true);

      try {
        const params = new URLSearchParams();
        if (options?.from) params.set('from', options.from);
        if (options?.to) params.set('to', options.to);
        if (options?.category) params.set('category', options.category);
        if (options?.repId) params.set('repId', options.repId);
        if (options?.force) params.set('force', '1');
        const qs = params.toString();

        const res = await apiFetch(`/api/performance/summary${qs ? `?${qs}` : ''}`);
        const json = await res.json().catch(() => null);
        if (gen !== requestGenRef.current) return null;

        if (!res.ok || !json?.ok) {
          throw new Error(json?.error || `Performance summary request failed (${res.status})`);
        }

        const summary: PerformanceSummaryData = {
          period: json.period,
          scope: json.scope,
          syncDigest: json.syncDigest || null,
          kpis: json.kpis,
          categoryBreakdown: Array.isArray(json.categoryBreakdown) ? json.categoryBreakdown : [],
          focusSkuPerformance: Array.isArray(json.focusSkuPerformance)
            ? json.focusSkuPerformance
            : []
        };

        setPerformanceSummary(summary);
        if (summary.syncDigest) {
          setSyncDigest(summary.syncDigest);
        }

        persistSnapshotToUserCache(profile, {
          days: loadedDays,
          sinceDate: sinceDate || summary.period.sinceDate,
          untilDate: untilDate || summary.period.untilDate,
          syncDigest: summary.syncDigest || syncDigestRef.current,
          visits: visitsRef.current,
          audits: auditsRef.current,
          intelSummaries: intelRef.current,
          activeVisionJobs: activeJobsRef.current,
          performanceSummary: summary,
          hasMoreHistory,
          nextCursor,
          totalMatched
        });

        return summary;
      } catch (err: any) {
        if (gen !== requestGenRef.current) return null;
        console.warn('[AuditPersistence] Summary refresh failed (keeping last valid summary):', err?.message);
        setIsStale(true);
        setError((prev) => prev || err?.message || 'Unable to refresh performance summary');
        return perfRef.current;
      } finally {
        if (gen === requestGenRef.current) {
          setIsLoadingSummary(false);
        }
      }
    },
    [hasMoreHistory, loadedDays, nextCursor, persistSnapshotToUserCache, sinceDate, totalMatched, untilDate]
  );

  const bootstrapForUser = useCallback(
    async (
      profile: UserProfile,
      options?: {
        force?: boolean;
        days?: number;
        knownOutlets?: Outlet[];
        reason?: string;
      }
    ): Promise<void> => {
      if (!profile?.username) return;

      if (options?.knownOutlets && options.knownOutlets.length > 0) {
        registerKnownOutlets(options.knownOutlets);
      }

      const prevUser = activeUserRef.current;
      const isAccountSwitch = Boolean(prevUser && !matchesUserIdentityForCache(prevUser, profile));
      if (isAccountSwitch) {
        requestGenRef.current += 1;
        resetInMemoryState();
        clearLivePjpCache();
        clearFieldRequestsCache();
        clearExecutiveClientCaches({
          previousUsername: prevUser?.username,
          clearPreviousWorkspace: true
        });
      }

      if (!prevUser || isAccountSwitch) {
        activeUserRef.current = profile;
        setCurrentUser(profile);
        clearExecutiveClientCaches();

        // Warm immediately from user-scoped draft & last known backend snapshot (never shared keys)
        const userDrafts = loadUnsyncedDrafts(profile.username);
        setUnsyncedDrafts(userDrafts);

        const cached = loadBootstrapCache(profile.username);
        if (cached && (!cached.repId || cached.repId.toLowerCase() === profile.repId.toLowerCase())) {
          setVisits(cached.visits || []);
          setHistoricalAudits(cached.audits || []);
          setIntelSummaries(cached.intelSummaries || EMPTY_INTEL);
          setActiveVisionJobs(cached.activeVisionJobs || []);
          setPerformanceSummary(cached.performanceSummary || null);
          setSyncDigest(cached.syncDigest || null);
          setLoadedDays(cached.days || 30);
          setSinceDate(cached.sinceDate || null);
          setUntilDate(cached.untilDate || null);
          setHasMoreHistory(Boolean(cached.hasMoreHistory));
          setNextCursor(cached.nextCursor || null);
          setTotalMatched(Number(cached.totalMatched) || 0);
        }
      }

      if (inFlightBootstrapRef.current && !options?.force) {
        return inFlightBootstrapRef.current;
      }

      const gen = requestGenRef.current;
      const days = Math.min(90, Math.max(1, options?.days || 30));
      const hadExistingData = auditsRef.current.length > 0 || visitsRef.current.length > 0;

      if (hadExistingData) {
        setIsRevalidating(true);
        setStatus('revalidating');
      } else {
        setIsBootstrapping(true);
        setStatus('hydrating');
      }
      setError(null);

      const task = (async () => {
        try {
          const forceFlag = options?.force ? '1' : '0';
          const [bootstrapRes, summaryRes] = await Promise.all([
            apiFetch(`/api/data/bootstrap?days=${days}&force=${forceFlag}`),
            apiFetch(`/api/performance/summary${options?.force ? '?force=1' : ''}`)
          ]);

          const bootstrapJson = await bootstrapRes.json().catch(() => null);
          const summaryJson = await summaryRes.json().catch(() => null);

          if (gen !== requestGenRef.current) return;

          if (!bootstrapRes.ok || !bootstrapJson?.ok) {
            throw new Error(
              bootstrapJson?.error || `Failed to load audit records (HTTP ${bootstrapRes.status})`
            );
          }

          const outletsPool = options?.knownOutlets || knownOutletsRef.current;
          const scorecardAcks = Array.isArray(bootstrapJson.intelSummaries?.planogramScorecardAcks)
            ? bootstrapJson.intelSummaries.planogramScorecardAcks
            : [];

          const mappedVisits = dedupeHydratedVisits(
            (Array.isArray(bootstrapJson.visits) ? bootstrapJson.visits : [])
              .map((v: BackendVisitRow) => mapBackendVisitRow(v))
              .filter((v: HydratedVisitSummary | null): v is HydratedVisitSummary => Boolean(v))
          );

          const mappedAudits = dedupeHydratedAudits(
            (Array.isArray(bootstrapJson.categoryAudits) ? bootstrapJson.categoryAudits : [])
              .map((a: BackendCategoryAuditRow) =>
                mapBackendCategoryAuditRow(a, outletsPool, scorecardAcks)
              )
              .filter((a: HydratedCategoryAudit | null): a is HydratedCategoryAudit => Boolean(a))
          );

          // If user already paginated further back on this session, merge rather than truncating older pages
          const mergedAudits = dedupeHydratedAudits([
            ...mappedAudits,
            ...auditsRef.current.filter((older) =>
              Boolean(older.date && bootstrapJson.sinceDate && older.date < bootstrapJson.sinceDate)
            )
          ]);
          const mergedVisits = dedupeHydratedVisits([...mappedVisits, ...visitsRef.current]);

          const nextIntel: IntelSummariesSnapshot = {
            ourMarketIntel: Array.isArray(bootstrapJson.intelSummaries?.ourMarketIntel)
              ? bootstrapJson.intelSummaries.ourMarketIntel
              : [],
            competitorIntel: Array.isArray(bootstrapJson.intelSummaries?.competitorIntel)
              ? bootstrapJson.intelSummaries.competitorIntel
              : [],
            newProductIntel: Array.isArray(bootstrapJson.intelSummaries?.newProductIntel)
              ? bootstrapJson.intelSummaries.newProductIntel
              : [],
            storeIntel: Array.isArray(bootstrapJson.intelSummaries?.storeIntel)
              ? bootstrapJson.intelSummaries.storeIntel
              : [],
            salesIntel: Array.isArray(bootstrapJson.intelSummaries?.salesIntel)
              ? bootstrapJson.intelSummaries.salesIntel
              : [],
            planogramScorecardAcks: scorecardAcks
          };

          const jobs: BackendActiveVisionJob[] = Array.isArray(bootstrapJson.activeVisionJobs)
            ? bootstrapJson.activeVisionJobs
            : [];

          let nextSummary = perfRef.current;
          if (summaryRes.ok && summaryJson?.ok) {
            nextSummary = {
              period: summaryJson.period,
              scope: summaryJson.scope,
              syncDigest: summaryJson.syncDigest || null,
              kpis: summaryJson.kpis,
              categoryBreakdown: Array.isArray(summaryJson.categoryBreakdown)
                ? summaryJson.categoryBreakdown
                : [],
              focusSkuPerformance: Array.isArray(summaryJson.focusSkuPerformance)
                ? summaryJson.focusSkuPerformance
                : []
            };
          }

          const nextDigest: SyncDigestInfo | null =
            bootstrapJson.syncDigest || nextSummary?.syncDigest || null;

          setVisits(mergedVisits);
          setHistoricalAudits(mergedAudits);
          setIntelSummaries(nextIntel);
          setActiveVisionJobs(jobs);
          if (nextSummary) setPerformanceSummary(nextSummary);
          setSyncDigest(nextDigest);
          setLoadedDays(Number(bootstrapJson.days) || days);
          setSinceDate(bootstrapJson.sinceDate || null);
          setUntilDate(bootstrapJson.untilDate || null);
          setHasMoreHistory(Boolean(bootstrapJson.hasMoreHistory));
          setNextCursor(bootstrapJson.nextCursor ? String(bootstrapJson.nextCursor) : null);
          setTotalMatched(Number(bootstrapJson.totalMatched) || mergedAudits.length);
          setIsStale(false);
          setError(null);
          setStatus('ready');
          setLastSyncedAt(new Date().toISOString());
          lastDigestCheckAtRef.current = Date.now();

          // Reconcile unsynced drafts: prune any draft now confirmed on Sheets V2
          const currentDrafts = loadUnsyncedDrafts(profile.username);
          const { confirmedDraftIds } = reconcileTodayAuditsWithBackend({
            backendAudits: mergedAudits,
            unsyncedDrafts: currentDrafts,
            knownOutlets: outletsPool
          });
          if (confirmedDraftIds.length > 0) {
            pruneConfirmedDrafts(profile, confirmedDraftIds);
          }

          persistSnapshotToUserCache(profile, {
            days: Number(bootstrapJson.days) || days,
            sinceDate: bootstrapJson.sinceDate || '',
            untilDate: bootstrapJson.untilDate || '',
            syncDigest: nextDigest,
            visits: mergedVisits,
            audits: mergedAudits,
            intelSummaries: nextIntel,
            activeVisionJobs: jobs,
            performanceSummary: nextSummary,
            hasMoreHistory: Boolean(bootstrapJson.hasMoreHistory),
            nextCursor: bootstrapJson.nextCursor ? String(bootstrapJson.nextCursor) : null,
            totalMatched: Number(bootstrapJson.totalMatched) || mergedAudits.length
          });
        } catch (err: any) {
          if (gen !== requestGenRef.current) return;
          const offline =
            typeof navigator !== 'undefined' && navigator.onLine === false;
          const msg =
            err?.message ||
            (offline
              ? 'Offline — showing last synced records.'
              : 'Unable to reach audit backend — preserving previously synced data.');
          console.warn('[AuditPersistence] Bootstrap error (preserving valid records):', msg);
          setIsStale(true);
          setError(msg);
          setStatus(offline ? 'offline_stale' : 'error');
        } finally {
          if (gen === requestGenRef.current) {
            setIsBootstrapping(false);
            setIsRevalidating(false);
          }
          inFlightBootstrapRef.current = null;
        }
      })();

      inFlightBootstrapRef.current = task;
      return task;
    },
    [persistSnapshotToUserCache, pruneConfirmedDrafts, registerKnownOutlets, resetInMemoryState]
  );

  const loadMoreHistory = useCallback(
    async (options?: {
      from?: string;
      to?: string;
      limit?: number;
      knownOutlets?: Outlet[];
    }): Promise<{ loadedCount: number; hasMore: boolean }> => {
      const profile = activeUserRef.current;
      if (!profile) return { loadedCount: 0, hasMore: false };
      if (isLoadingMore) return { loadedCount: 0, hasMore: hasMoreHistory };

      const gen = requestGenRef.current;
      setIsLoadingMore(true);
      setError(null);

      try {
        const params = new URLSearchParams();
        const cursorToUse = options?.from || options?.to ? '0' : nextCursor || '0';
        params.set('cursor', cursorToUse);
        params.set('limit', String(options?.limit || 100));
        if (options?.from) params.set('from', options.from);
        if (options?.to) params.set('to', options.to);
        if (!options?.from && !options?.to) {
          // If cursor was exhausted within 30 days or caller asks for historical pages, query full window
          if (nextCursor) {
            params.set('days', String(loadedDays));
          } else {
            params.set('days', '365');
          }
        }

        const res = await apiFetch(`/api/audits/history?${params.toString()}`);
        const json = await res.json().catch(() => null);
        if (gen !== requestGenRef.current) {
          return { loadedCount: 0, hasMore: false };
        }
        if (!res.ok || !json?.ok) {
          throw new Error(json?.error || `Failed to load older history (HTTP ${res.status})`);
        }

        const outletsPool = options?.knownOutlets || knownOutletsRef.current;
        const acks = Array.isArray(json.intelSummaries?.planogramScorecardAcks)
          ? json.intelSummaries.planogramScorecardAcks
          : intelRef.current.planogramScorecardAcks;

        const newVisits = (Array.isArray(json.visits) ? json.visits : [])
          .map((v: BackendVisitRow) => mapBackendVisitRow(v))
          .filter((v: HydratedVisitSummary | null): v is HydratedVisitSummary => Boolean(v));

        const newAudits = (Array.isArray(json.categoryAudits) ? json.categoryAudits : [])
          .map((a: BackendCategoryAuditRow) => mapBackendCategoryAuditRow(a, outletsPool, acks))
          .filter((a: HydratedCategoryAudit | null): a is HydratedCategoryAudit => Boolean(a));

        const mergedAudits = dedupeHydratedAudits([...auditsRef.current, ...newAudits]);
        const mergedVisits = dedupeHydratedVisits([...visitsRef.current, ...newVisits]);
        const nextMore = Boolean(json.hasMore);
        const nextCur = json.nextCursor ? String(json.nextCursor) : null;

        setVisits(mergedVisits);
        setHistoricalAudits(mergedAudits);
        setHasMoreHistory(nextMore);
        setNextCursor(nextCur);
        if (json.totalMatched !== undefined) {
          setTotalMatched(Math.max(Number(json.totalMatched) || 0, mergedAudits.length));
        }
        if (json.syncDigest) setSyncDigest(json.syncDigest);
        if (options?.from) setSinceDate(options.from);
        else if (!nextCursor) setLoadedDays(365);

        setIsStale(false);
        setStatus('ready');

        persistSnapshotToUserCache(profile, {
          days: options?.from || !nextCursor ? 365 : loadedDays,
          sinceDate: options?.from || sinceDate || '',
          untilDate: untilDate || '',
          syncDigest: json.syncDigest || syncDigestRef.current,
          visits: mergedVisits,
          audits: mergedAudits,
          intelSummaries: intelRef.current,
          activeVisionJobs: activeJobsRef.current,
          performanceSummary: perfRef.current,
          hasMoreHistory: nextMore,
          nextCursor: nextCur,
          totalMatched: Math.max(Number(json.totalMatched) || 0, mergedAudits.length)
        });

        return { loadedCount: newAudits.length, hasMore: nextMore };
      } catch (err: any) {
        if (gen !== requestGenRef.current) return { loadedCount: 0, hasMore: hasMoreHistory };
        setError(err?.message || 'Failed to paginate older history');
        setIsStale(true);
        return { loadedCount: 0, hasMore: hasMoreHistory };
      } finally {
        if (gen === requestGenRef.current) {
          setIsLoadingMore(false);
        }
      }
    },
    [hasMoreHistory, isLoadingMore, loadedDays, nextCursor, persistSnapshotToUserCache, sinceDate, untilDate]
  );

  const fetchVisitDetail = useCallback(
    async (visitId: string, force: boolean = false): Promise<VisitDetailHydrationResult | null> => {
      const cleanId = sanitizeExternalText(visitId, 160);
      if (!cleanId) return null;
      if (!force && visitDetailCacheRef.current.has(cleanId)) {
        return visitDetailCacheRef.current.get(cleanId) || null;
      }

      const gen = requestGenRef.current;
      const res = await apiFetch(
        `/api/visits/${encodeURIComponent(cleanId)}${force ? '?force=1' : ''}`
      );
      const json = await res.json().catch(() => null);
      if (gen !== requestGenRef.current) return null;
      if (!res.ok || !json?.ok) {
        throw new Error(json?.error || `Failed to load visit detail (${res.status})`);
      }

      const mappedVisit = json.visit ? mapBackendVisitRow(json.visit) : null;
      const acks = Array.isArray(json.planogramScorecardAcks) ? json.planogramScorecardAcks : [];
      const mappedAudits = dedupeHydratedAudits(
        (Array.isArray(json.categoryAudits) ? json.categoryAudits : [])
          .map((a: BackendCategoryAuditRow) =>
            mapBackendCategoryAuditRow(a, knownOutletsRef.current, acks)
          )
          .filter((a: HydratedCategoryAudit | null): a is HydratedCategoryAudit => Boolean(a))
      );

      const detail: VisitDetailHydrationResult = {
        visitId: cleanId,
        visit: mappedVisit,
        categoryAudits: mappedAudits,
        planogramCompliance: Array.isArray(json.planogramCompliance) ? json.planogramCompliance : [],
        planogramScorecardAcks: acks,
        ourMarketIntel: Array.isArray(json.ourMarketIntel) ? json.ourMarketIntel : [],
        competitorIntel: Array.isArray(json.competitorIntel) ? json.competitorIntel : [],
        newProductIntel: Array.isArray(json.newProductIntel) ? json.newProductIntel : [],
        storeIntel: Array.isArray(json.storeIntel) ? json.storeIntel : [],
        salesIntel: Array.isArray(json.salesIntel) ? json.salesIntel : [],
        visionJobs: Array.isArray(json.visionJobs) ? json.visionJobs : [],
        syncDigest: json.syncDigest || null
      };

      visitDetailCacheRef.current.set(cleanId, detail);
      return detail;
    },
    []
  );

  const fetchGalleryPage = useCallback(
    async (params?: {
      from?: string;
      to?: string;
      sapCode?: string;
      category?: string;
      cursor?: number;
      limit?: number;
      repId?: string;
      force?: boolean;
    }) => {
      const gen = requestGenRef.current;
      const qs = new URLSearchParams();
      if (params?.from) qs.set('from', params.from);
      if (params?.to) qs.set('to', params.to);
      if (params?.sapCode) qs.set('sapCode', params.sapCode);
      if (params?.category) qs.set('category', params.category);
      if (params?.cursor !== undefined) qs.set('cursor', String(params.cursor));
      if (params?.limit !== undefined) qs.set('limit', String(params.limit));
      if (params?.repId) qs.set('repId', params.repId);
      if (params?.force) qs.set('force', '1');

      const res = await apiFetch(`/api/gallery${qs.toString() ? `?${qs.toString()}` : ''}`);
      const json = await res.json().catch(() => null);
      if (gen !== requestGenRef.current) return null;
      if (!res.ok || !json?.ok) {
        throw new Error(json?.error || `Gallery request failed (${res.status})`);
      }

      return {
        items: Array.isArray(json.items) ? (json.items as GalleryPhotoItem[]) : [],
        total: Number(json.total) || 0,
        hasMore: Boolean(json.hasMore),
        nextCursor: json.nextCursor ? String(json.nextCursor) : null
      };
    },
    []
  );

  /**
   * Checks active or stale-lease Vision AI jobs cleanly without triggering duplicate n8n executions.
   */
  const reconcileVisionJobs = useCallback(async (): Promise<BackendActiveVisionJob[]> => {
    const profile = activeUserRef.current;
    const jobs = activeJobsRef.current;
    if (!profile || !jobs || jobs.length === 0) return [];

    const gen = requestGenRef.current;
    const updatedJobs: BackendActiveVisionJob[] = [];

    for (const job of jobs) {
      if (!job?.audit_id) continue;
      try {
        const res = await apiFetch(`/api/audits/jobs/${encodeURIComponent(job.audit_id)}`);
        const json = await res.json().catch(() => null);
        if (gen !== requestGenRef.current) return [];

        if (!res.ok || !json?.ok || !json.found) {
          updatedJobs.push(job);
          continue;
        }

        let currentJob: BackendActiveVisionJob = {
          ...job,
          status: json.status || job.status,
          stage: json.stage || job.stage,
          execution_id: json.execution_id || job.execution_id,
          drive_id: json.drive_id || job.drive_id,
          drive_url: json.drive_url || job.drive_url,
          error_message: json.error_message || job.error_message,
          recoverable_abandoned_claim: Boolean(json.recoverable_abandoned_claim),
          stale_processing: Boolean(json.stale_processing),
          requires_execution_reconciliation: Boolean(json.requires_execution_reconciliation),
          updated_at: json.updated_at || job.updated_at
        };

        // Read-only stale lease reconciliation against n8n Execution API when execution_id exists
        if (
          currentJob.stale_processing &&
          currentJob.execution_id &&
          currentJob.category &&
          (currentJob.status === 'processing' || currentJob.status === 'submitted')
        ) {
          const recRes = await apiFetch('/api/audits/jobs/claim', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              auditId: currentJob.audit_id,
              category: currentJob.category,
              visitId: currentJob.visit_id || '',
              outletId: currentJob.outlet_id || '',
              bayKey: currentJob.bay_key || '',
              allowFailedRetry: false,
              allowStaleClaimRecovery: false
            })
          });
          const recJson = await recRes.json().catch(() => null);
          if (gen !== requestGenRef.current) return [];
          if (recRes.ok && recJson?.ok) {
            currentJob = {
              ...currentJob,
              status: recJson.status || currentJob.status,
              stage: recJson.stage || currentJob.stage,
              stale_processing: Boolean(recJson.stale_processing),
              requires_execution_reconciliation: Boolean(recJson.requires_execution_reconciliation),
              error_message: recJson.error_message || currentJob.error_message
            };
          }
        }

        updatedJobs.push(currentJob);
      } catch {
        updatedJobs.push(job);
      }
    }

    if (gen === requestGenRef.current) {
      setActiveVisionJobs(updatedJobs);
    }
    return updatedJobs;
  }, []);

  const revalidateAfterAuditSave = useCallback(
    async (options?: { knownOutlets?: Outlet[]; auditId?: string }) => {
      const profile = activeUserRef.current;
      if (!profile) return;
      if (options?.auditId) {
        // Invalidate cached visit detail if audit belonged to a specific visit
        const visitPrefix = options.auditId.split('|')[0];
        if (visitPrefix) visitDetailCacheRef.current.delete(visitPrefix);
      }
      await bootstrapForUser(profile, {
        force: true,
        days: loadedDays,
        knownOutlets: options?.knownOutlets || knownOutletsRef.current,
        reason: 'post_audit_save'
      });
    },
    [bootstrapForUser, loadedDays]
  );

  const registerUnsyncedDraft = useCallback(
    (input: {
      auditId: string;
      visitId: string;
      outletId: string;
      sapCode?: string;
      outletName: string;
      category: CategoryType;
      record: CategoryAuditRecord;
      syncParams?: OrchestratedAuditSyncParams;
      failedTargets?: Array<'apps_script' | 'sheet_write'>;
      failedPhotoIds?: string[];
      lastError?: string;
    }) => {
      const profile = activeUserRef.current;
      if (!profile) return;
      const nowIso = new Date().toISOString();
      const auditKey = `${input.outletId}_${input.category}`;
      const todayDate = getDohaDateKey();

      setUnsyncedDrafts((prev) => {
        const existing = Object.values(prev).find((d) => d.auditId === input.auditId);
        const next: Record<string, UnsyncedAuditDraft> = {
          ...prev,
          [input.auditId]: {
            auditId: input.auditId,
            visitId: input.visitId,
            outletId: input.outletId,
            sapCode: input.sapCode,
            outletName: input.outletName,
            category: input.category,
            auditKey,
            date: todayDate,
            record: input.record,
            syncParams: input.syncParams || existing?.syncParams,
            failedTargets: input.failedTargets || existing?.failedTargets || ['apps_script'],
            failedPhotoIds: input.failedPhotoIds || existing?.failedPhotoIds || [],
            lastError: input.lastError,
            createdAt: existing?.createdAt || nowIso,
            updatedAt: nowIso,
            retryCount: (existing?.retryCount || 0) + (existing ? 1 : 0)
          }
        };
        saveUnsyncedDrafts(profile.username, next);
        return next;
      });
    },
    []
  );

  const markDraftSynced = useCallback(
    async (auditId: string, outletsPool?: Outlet[]) => {
      const profile = activeUserRef.current;
      if (!profile) return;
      setUnsyncedDrafts((prev) => {
        if (!prev[auditId]) return prev;
        const next = { ...prev };
        delete next[auditId];
        saveUnsyncedDrafts(profile.username, next);
        return next;
      });
      await revalidateAfterAuditSave({ knownOutlets: outletsPool, auditId });
    },
    [revalidateAfterAuditSave]
  );

  const retryUnsyncedDraft = useCallback(
    async (auditId: string): Promise<boolean> => {
      const profile = activeUserRef.current;
      const draft = unsyncedDrafts[auditId];
      if (!profile || !draft || !draft.syncParams) return false;

      setIsRetryingUnsynced(true);
      try {
        const res = await orchestrateAuditSaveSync({
          ...draft.syncParams,
          targets:
            draft.failedTargets && draft.failedTargets.length > 0
              ? draft.failedTargets
              : undefined,
          forceRetry: true
        });
        if (res.success) {
          await markDraftSynced(auditId, knownOutletsRef.current);
          return true;
        }
        registerUnsyncedDraft({
          auditId: draft.auditId,
          visitId: draft.visitId,
          outletId: draft.outletId,
          sapCode: draft.sapCode,
          outletName: draft.outletName,
          category: draft.category,
          record: draft.record,
          syncParams: draft.syncParams,
          failedTargets: res.failedTargets,
          failedPhotoIds: res.failedPhotoIds,
          lastError: res.message || 'Retry failed'
        });
        return false;
      } catch (err: any) {
        registerUnsyncedDraft({
          auditId: draft.auditId,
          visitId: draft.visitId,
          outletId: draft.outletId,
          sapCode: draft.sapCode,
          outletName: draft.outletName,
          category: draft.category,
          record: draft.record,
          syncParams: draft.syncParams,
          failedTargets: draft.failedTargets,
          failedPhotoIds: draft.failedPhotoIds,
          lastError: err?.message || 'Network error during retry'
        });
        return false;
      } finally {
        setIsRetryingUnsynced(false);
      }
    },
    [markDraftSynced, registerUnsyncedDraft, unsyncedDrafts]
  );

  const retryAllUnsyncedDrafts = useCallback(async (): Promise<{
    succeeded: number;
    failed: number;
  }> => {
    const drafts = Object.values(unsyncedDrafts);
    let succeeded = 0;
    let failed = 0;
    for (const d of drafts) {
      const ok = await retryUnsyncedDraft(d.auditId);
      if (ok) succeeded++;
      else failed++;
    }
    return { succeeded, failed };
  }, [retryUnsyncedDraft, unsyncedDrafts]);

  // Cross-device background synchronization on focus / visibility / online reconnect
  useEffect(() => {
    if (!currentUser) return;

    const triggerBackgroundRevalidation = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const now = Date.now();
      if (now - lastDigestCheckAtRef.current < FOCUS_SYNC_COOLDOWN_MS) return;
      lastDigestCheckAtRef.current = now;
      if (activeUserRef.current) {
        void bootstrapForUser(activeUserRef.current, {
          force: false,
          days: loadedDays,
          reason: 'cross_device_focus_sync'
        });
      }
    };

    window.addEventListener('focus', triggerBackgroundRevalidation);
    window.addEventListener('online', triggerBackgroundRevalidation);
    document.addEventListener('visibilitychange', triggerBackgroundRevalidation);
    const timer = window.setInterval(triggerBackgroundRevalidation, PERIODIC_REVALIDATE_MS);

    return () => {
      window.removeEventListener('focus', triggerBackgroundRevalidation);
      window.removeEventListener('online', triggerBackgroundRevalidation);
      document.removeEventListener('visibilitychange', triggerBackgroundRevalidation);
      window.clearInterval(timer);
    };
  }, [bootstrapForUser, currentUser, loadedDays]);

  const todayAuditsByKey = useMemo(() => {
    const { todayAuditsByKey: merged } = reconcileTodayAuditsWithBackend({
      backendAudits: historicalAudits,
      unsyncedDrafts,
      knownOutlets,
      todayDate: getDohaDateKey()
    });
    return merged;
  }, [historicalAudits, unsyncedDrafts, knownOutlets]);

  const confirmedTodayAuditsByKey = useMemo(() => {
    return reconcileConfirmedTodayAudits({
      backendAudits: historicalAudits,
      knownOutlets,
      todayDate: getDohaDateKey()
    });
  }, [historicalAudits, knownOutlets]);

  const unsyncedCount = useMemo(() => Object.keys(unsyncedDrafts).length, [unsyncedDrafts]);

  const value = useMemo<AuditPersistenceContextValue>(
    () => ({
      currentUser,
      status,
      isBootstrapping,
      isLoadingMore,
      isRevalidating,
      isLoadingSummary,
      isStale,
      error,
      lastSyncedAt,
      syncDigest,
      loadedDays,
      sinceDate,
      untilDate,
      hasMoreHistory,
      nextCursor,
      totalMatched,
      visits,
      historicalAudits,
      todayAuditsByKey,
      confirmedTodayAuditsByKey,
      intelSummaries,
      activeVisionJobs,
      performanceSummary,
      unsyncedDrafts,
      unsyncedCount,
      isRetryingUnsynced,
      bootstrapForUser,
      loadMoreHistory,
      refreshPerformanceSummary,
      revalidateAfterAuditSave,
      fetchVisitDetail,
      fetchGalleryPage,
      reconcileVisionJobs,
      registerKnownOutlets,
      registerUnsyncedDraft,
      markDraftSynced,
      retryUnsyncedDraft,
      retryAllUnsyncedDrafts,
      clearForAccountSwitch
    }),
    [
      currentUser,
      status,
      isBootstrapping,
      isLoadingMore,
      isRevalidating,
      isLoadingSummary,
      isStale,
      error,
      lastSyncedAt,
      syncDigest,
      loadedDays,
      sinceDate,
      untilDate,
      hasMoreHistory,
      nextCursor,
      totalMatched,
      visits,
      historicalAudits,
      todayAuditsByKey,
      confirmedTodayAuditsByKey,
      intelSummaries,
      activeVisionJobs,
      performanceSummary,
      unsyncedDrafts,
      unsyncedCount,
      isRetryingUnsynced,
      bootstrapForUser,
      loadMoreHistory,
      refreshPerformanceSummary,
      revalidateAfterAuditSave,
      fetchVisitDetail,
      fetchGalleryPage,
      reconcileVisionJobs,
      registerKnownOutlets,
      registerUnsyncedDraft,
      markDraftSynced,
      retryUnsyncedDraft,
      retryAllUnsyncedDrafts,
      clearForAccountSwitch
    ]
  );

  return (
    <AuditPersistenceContext.Provider value={value}>
      {children}
    </AuditPersistenceContext.Provider>
  );
};

export function useAuditPersistence(): AuditPersistenceContextValue {
  const ctx = useContext(AuditPersistenceContext);
  if (!ctx) {
    throw new Error('useAuditPersistence must be used inside AuditPersistenceProvider');
  }
  return ctx;
}
