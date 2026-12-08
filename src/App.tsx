/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { Suspense, useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams
} from 'react-router-dom';
import { AnimatePresence } from 'motion/react';
import { LogOut, Sun, Moon } from 'lucide-react';
import {
  UserProfile,
  Outlet,
  CategoryType,
  CategoryAuditRecord,
  PlanogramRecord,
  FieldRequest,
  FieldRequestPrefill,
  isSupervisorRole
} from './types';
import { CATEGORIES, MasterOutletOption } from './constants';
import { useTheme } from './ThemeContext';
import { LoginScreen } from './components/LoginScreen';
import { AddOutletModal } from './components/AddOutletModal';
import { DesktopSidebar, MobileBottomNav, AppTab } from './components/NavigationShell';
import {
  AccessDeniedScreen,
  MarvizRouteFallback,
  RouteErrorBoundary,
  RouteNotFoundScreen,
  lazyWithRetry
} from './components/RouteStatusScreens';
import { MoreWorkspaceScreen } from './components/more/MoreWorkspaceScreen';
import { getDohaDateKey, getDohaClockShort } from './utils/dohaTime';
import {
  apiFetch,
  logoutServerSession,
  setOnUnauthorizedHandler,
  verifyServerSession
} from './utils/authSession';
import {
  clearPlanogramCache,
  fetchActivePlanograms,
  getCachedActivePlanograms,
  getPlanogramSyncStatus,
  normalizeSapCode
} from './services/planogramService';
import { clearProductMasterCache } from './services/productMasterService';
import {
  RequestUserScope,
  fetchFieldRequests,
  flushPendingFieldRequests,
  getCachedFieldRequests,
  clearFieldRequestsReadCache
} from './services/requestsService';
import {
  LivePjpDataset,
  fetchLivePjpData,
  getCachedLivePjpData,
  getFallbackPjpDataset,
  clearLivePjpCache,
  buildExecutiveOutletsFromLivePjp,
  buildAssignedOutletPoolForExecutive,
  reconcileOutletsWithLivePjp,
  getTodayDohaDateKey,
  loadTodayCustomPjpRoute,
  saveTodayCustomPjpRoute,
  clearTodayCustomPjpRoute,
  applySavedRouteOrder,
  OptimizedRouteLeg
} from './services/pjpService';
import { PjpVisitRow } from './data/pjpMasterData';
import { useAuditPersistence } from './context/AuditPersistenceContext';
import {
  applyTodayAuditsToOutlets,
  clearActiveWorkspaceSnapshot,
  clearExecutiveClientCaches,
  saveActiveWorkspaceSnapshot
} from './services/auditPersistenceService';
import {
  ROUTES,
  buildOutletAuditPath,
  buildOutletPath,
  buildPjpRoutePath,
  buildVisitDetailPath,
  getActiveTabFromPathname,
  getOutletRouteParam,
  isValidPjpRouteId,
  matchOutletByRouteParam,
  parseCategoryFromQuerySlug,
  validateInternalRedirect
} from './routing/routeConfig';

const MobileMapScreen = lazyWithRetry(() =>
  import('./components/map/MobileMapScreen').then((m) => ({ default: m.MobileMapScreen }))
);
const HomeAnalyticsScreen = lazyWithRetry(() =>
  import('./components/HomeAnalyticsScreen').then((m) => ({ default: m.HomeAnalyticsScreen }))
);
const PJPScreen = lazyWithRetry(() =>
  import('./components/PJPScreen').then((m) => ({ default: m.PJPScreen }))
);
const DashboardScreen = lazyWithRetry(() =>
  import('./components/DashboardScreen').then((m) => ({ default: m.DashboardScreen }))
);
const OutletOverview = lazyWithRetry(() =>
  import('./components/OutletOverview').then((m) => ({ default: m.OutletOverview }))
);
const CameraWorkflowScreen = lazyWithRetry(() =>
  import('./components/CameraWorkflowScreen').then((m) => ({ default: m.CameraWorkflowScreen }))
);
const RequestsModule = lazyWithRetry(() =>
  import('./components/more/RequestsModule').then((m) => ({ default: m.RequestsModule }))
);
const GalleryModule = lazyWithRetry(() =>
  import('./components/more/GalleryModule').then((m) => ({ default: m.GalleryModule }))
);
const OutletDirectoryModule = lazyWithRetry(() =>
  import('./components/more/OutletDirectoryModule').then((m) => ({
    default: m.OutletDirectoryModule
  }))
);
const VisitLogsModule = lazyWithRetry(() =>
  import('./components/more/VisitLogsModule').then((m) => ({ default: m.VisitLogsModule }))
);
const PlanogramLibraryModule = lazyWithRetry(() =>
  import('./components/more/PlanogramLibraryModule').then((m) => ({
    default: m.PlanogramLibraryModule
  }))
);
const ProductCatalogueModule = lazyWithRetry(() =>
  import('./components/more/ProductCatalogueModule').then((m) => ({
    default: m.ProductCatalogueModule
  }))
);
const SettingsModule = lazyWithRetry(() =>
  import('./components/more/SettingsModule').then((m) => ({ default: m.SettingsModule }))
);
const HelpSupportModule = lazyWithRetry(() =>
  import('./components/more/HelpSupportModule').then((m) => ({ default: m.HelpSupportModule }))
);
const PerformancePortalScreen = lazyWithRetry(() =>
  import('./components/PerformancePortalScreen').then((m) => ({
    default: m.PerformancePortalScreen
  }))
);

function sanitizeAuditsForStorage(
  auditsRecord: Record<string, CategoryAuditRecord>
): Record<string, CategoryAuditRecord> {
  const sanitized: Record<string, CategoryAuditRecord> = {};
  for (const [key, record] of Object.entries(auditsRecord)) {
    sanitized[key] = {
      ...record,
      photoDataUrl:
        record.photoDataUrl && record.photoDataUrl.startsWith('data:') && record.photoDataUrl.length > 500
          ? ''
          : record.photoDataUrl,
      annotatedPhotoUrl:
        record.annotatedPhotoUrl &&
        record.annotatedPhotoUrl.startsWith('data:') &&
        record.annotatedPhotoUrl.length > 500
          ? ''
          : record.annotatedPhotoUrl,
      annotatedImage:
        record.annotatedImage &&
        record.annotatedImage.startsWith('data:') &&
        record.annotatedImage.length > 500
          ? ''
          : record.annotatedImage
    };
  }
  return sanitized;
}

function safeSetLocalStorage(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch (err: any) {
    console.warn(`[Storage] Quota protection caught for "${key}":`, err?.message);
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && k.startsWith('mta_audits') && k !== key) {
          localStorage.removeItem(k);
        }
      }
      localStorage.setItem(key, value);
    } catch {
      // Graceful fallback
    }
  }
}

try {
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith('mta_audits')) {
      const val = localStorage.getItem(k);
      if (val && val.length > 100000) {
        try {
          const parsed = JSON.parse(val);
          const cleaned = sanitizeAuditsForStorage(parsed);
          localStorage.setItem(k, JSON.stringify(cleaned));
        } catch {
          localStorage.removeItem(k);
        }
      }
    }
  }
} catch {
  // Ignore quota errors during initial sweep
}

function restoreWorkspaceForVerifiedUser(verifiedUser: UserProfile): {
  outlets: Outlet[];
  audits: Record<string, CategoryAuditRecord>;
  isCustomPjpRoute: boolean;
  customRouteDate: string | null;
} {
  try {
    const userOutletsKey = `mta_outlets_${verifiedUser.username}`;
    const userAuditsKey = `mta_audits_${verifiedUser.username}`;

    let parsedAudits: Record<string, CategoryAuditRecord> = {};
    try {
      const rawAudits = localStorage.getItem(userAuditsKey);
      if (rawAudits) parsedAudits = JSON.parse(rawAudits) || {};
    } catch {
      parsedAudits = {};
    }

    const cachedPjp = getCachedLivePjpData(verifiedUser.username);
    const savedUserOutlets = localStorage.getItem(userOutletsKey);
    let parsedOutlets: Outlet[] = [];
    try {
      parsedOutlets = savedUserOutlets ? JSON.parse(savedUserOutlets) : [];
    } catch {
      parsedOutlets = [];
    }

    const savedTodayRoute = loadTodayCustomPjpRoute(verifiedUser.username);
    const hasLiveCache =
      (cachedPjp.scheduleRows?.length || 0) > 0 || (cachedPjp.visits?.length || 0) > 0;

    let restoredOutlets: Outlet[];
    if (cachedPjp.status === 'empty') {
      restoredOutlets = [];
    } else if (savedTodayRoute && hasLiveCache) {
      const reconciled = reconcileOutletsWithLivePjp(
        Array.isArray(parsedOutlets) ? parsedOutlets : [],
        verifiedUser.name,
        cachedPjp,
        verifiedUser.repId,
        parsedAudits
      );
      restoredOutlets = applySavedRouteOrder(reconciled, savedTodayRoute.orderedIds);
    } else if (savedTodayRoute && Array.isArray(parsedOutlets) && parsedOutlets.length > 0) {
      restoredOutlets = applySavedRouteOrder(parsedOutlets, savedTodayRoute.orderedIds);
    } else if (hasLiveCache) {
      restoredOutlets = reconcileOutletsWithLivePjp(
        Array.isArray(parsedOutlets) ? parsedOutlets : [],
        verifiedUser.name,
        cachedPjp,
        verifiedUser.repId,
        parsedAudits
      );
    } else if (Array.isArray(parsedOutlets) && parsedOutlets.length > 0) {
      restoredOutlets = parsedOutlets;
    } else {
      restoredOutlets = [];
    }

    return {
      outlets: restoredOutlets,
      audits: parsedAudits,
      isCustomPjpRoute: Boolean(savedTodayRoute),
      customRouteDate: savedTodayRoute?.date || null
    };
  } catch {
    return {
      outlets: [],
      audits: {},
      isCustomPjpRoute: false,
      customRouteDate: null
    };
  }
}

type RouteOutletResolution =
  | { status: 'loading' }
  | { status: 'ready'; outlet: Outlet }
  | { status: 'forbidden' }
  | { status: 'not_found' };

interface PjpRouteAdapterProps {
  routeStage: 'landing' | 'route';
  outlets: Outlet[];
  assignedPool: Outlet[];
  audits: Record<string, CategoryAuditRecord>;
  livePjpDataset: LivePjpDataset;
  executive: UserProfile | null;
  planograms: PlanogramRecord[];
  isSyncingMatch: boolean;
  onRefreshMatch: () => void;
  isCustomRoute: boolean;
  onResetCustomRoute: () => void;
  onSaveCustomRoute: (
    nextOutlets: Outlet[],
    meta?: {
      notice?: string;
      totalDistanceMeters?: number;
      totalDurationSeconds?: number;
      legs?: OptimizedRouteLeg[];
      encodedPolyline?: string;
      origin?: { lat: number; lng: number; source: 'gps' | 'old_doha_port' };
      isOptimized?: boolean;
    }
  ) => void;
  onOutletDetailOpenChange: (open: boolean) => void;
  onPlanogramsLoaded: (list: PlanogramRecord[]) => void;
  onOpenAddModal: () => void;
}

const PjpRouteAdapter: React.FC<PjpRouteAdapterProps> = ({
  routeStage,
  outlets,
  assignedPool,
  audits,
  livePjpDataset,
  executive,
  planograms,
  isSyncingMatch,
  onRefreshMatch,
  isCustomRoute,
  onResetCustomRoute,
  onSaveCustomRoute,
  onOutletDetailOpenChange,
  onPlanogramsLoaded,
  onOpenAddModal
}) => {
  const { routeId } = useParams<{ routeId: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();

  const pjpFilterParam = (searchParams.get('filter') || '').toUpperCase();
  const requestedFilter = useMemo(
    () => (pjpFilterParam === 'PENDING' ? { value: 'PENDING' as const, nonce: 1 } : null),
    [pjpFilterParam]
  );

  if (routeStage === 'route' && !isValidPjpRouteId(routeId)) {
    return (
      <RouteNotFoundScreen
        title="Invalid PJP Route"
        description={`The route identifier "${routeId || ''}" is not valid.`}
        actionLabel="Open Today's PJP"
        onAction={() => navigate(ROUTES.PJP, { replace: true })}
      />
    );
  }

  return (
    <PJPScreen
      outlets={outlets}
      assignedPool={assignedPool}
      audits={audits}
      livePjpDataset={livePjpDataset}
      executive={executive}
      planograms={planograms}
      isSyncingMatch={isSyncingMatch}
      onRefreshMatch={onRefreshMatch}
      requestedFilter={requestedFilter}
      routeStage={routeStage}
      routeId={routeId}
      onStartRoute={() => navigate(buildPjpRoutePath('today'))}
      onBackToLanding={() => navigate(ROUTES.PJP)}
      isCustomRoute={isCustomRoute}
      onResetCustomRoute={onResetCustomRoute}
      onSaveCustomRoute={onSaveCustomRoute}
      onBackToGeoIntel={() => navigate(ROUTES.GEOINTEL)}
      onViewDailySummary={() => navigate(ROUTES.TODAY)}
      onOutletDetailOpenChange={onOutletDetailOpenChange}
      onSelectOutlet={(outlet) => {
        navigate(buildOutletPath(getOutletRouteParam(outlet)), {
          state: { originPath: location.pathname }
        });
        fetchActivePlanograms(false)
          .then((list) => {
            if (getPlanogramSyncStatus().status !== 'unavailable') {
              onPlanogramsLoaded(list);
            }
          })
          .catch(() => {});
      }}
      onOpenAddModal={onOpenAddModal}
    />
  );
};

interface OutletDetailRouteProps {
  resolveRouteOutlet: (rawOutletId?: string) => RouteOutletResolution;
  audits: Record<string, CategoryAuditRecord>;
  planograms: PlanogramRecord[];
  outlets: Outlet[];
  onFinishScreenChange: (open: boolean) => void;
  onFinishOutlet: (resolvedOutlet: Outlet, confidence: string) => void;
}

const OutletDetailRoute: React.FC<OutletDetailRouteProps> = ({
  resolveRouteOutlet,
  audits,
  planograms,
  outlets,
  onFinishScreenChange,
  onFinishOutlet
}) => {
  const { outletId } = useParams<{ outletId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const resolution = resolveRouteOutlet(outletId);

  if (resolution.status === 'loading') {
    return <MarvizRouteFallback message="Loading store audit overview…" />;
  }
  if (resolution.status === 'forbidden') {
    return (
      <AccessDeniedScreen
        title="Outlet Outside Your Territory"
        description="This store belongs to another executive's territory and cannot be audited from your account."
        actionLabel="Open Your PJP Route"
        onAction={() => navigate(ROUTES.PJP, { replace: true })}
      />
    );
  }
  if (resolution.status === 'not_found') {
    return (
      <RouteNotFoundScreen
        title="Outlet Not Found"
        description="We could not locate this store in your assigned route or visit history."
        actionLabel="View Assigned Outlets"
        onAction={() => navigate(ROUTES.OUTLETS, { replace: true })}
      />
    );
  }

  const resolvedOutlet = resolution.outlet;
  const originState = (location.state as { originPath?: string } | null)?.originPath;
  const backTarget =
    originState && originState.startsWith('/') ? originState : buildPjpRoutePath('today');

  return (
    <OutletOverview
      outlet={resolvedOutlet}
      audits={audits}
      planograms={planograms}
      isLastPendingOutlet={
        outlets.filter((o) => o.id !== resolvedOutlet.id && o.status !== 'Completed').length === 0
      }
      onFinishScreenChange={onFinishScreenChange}
      onBack={() => {
        onFinishScreenChange(false);
        navigate(backTarget);
      }}
      onAfterFinishExit={() => {
        onFinishScreenChange(false);
        navigate(buildPjpRoutePath('today'));
      }}
      onSelectCategory={(category) => {
        navigate(buildOutletAuditPath(getOutletRouteParam(resolvedOutlet), category));
      }}
      onFinishOutlet={(confidence) => onFinishOutlet(resolvedOutlet, confidence)}
    />
  );
};

interface OutletAuditRouteProps {
  resolveRouteOutlet: (rawOutletId?: string) => RouteOutletResolution;
  audits: Record<string, CategoryAuditRecord>;
  user: UserProfile | null;
  onSaveAudit: (
    targetOutlet: Outlet,
    targetCategory: CategoryType,
    record: CategoryAuditRecord,
    deferExit?: boolean
  ) => void;
}

const OutletAuditRoute: React.FC<OutletAuditRouteProps> = ({
  resolveRouteOutlet,
  audits,
  user,
  onSaveAudit
}) => {
  const { outletId } = useParams<{ outletId: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const resolution = resolveRouteOutlet(outletId);

  if (resolution.status === 'loading') {
    return <MarvizRouteFallback message="Restoring category audit session…" />;
  }
  if (resolution.status === 'forbidden') {
    return (
      <AccessDeniedScreen
        title="Audit Access Restricted"
        description="You are not authorized to run or resume a category audit for another executive's outlet."
        actionLabel="Open Your PJP Route"
        onAction={() => navigate(ROUTES.PJP, { replace: true })}
      />
    );
  }
  if (resolution.status === 'not_found') {
    return (
      <RouteNotFoundScreen
        title="Outlet Not Found"
        description="The requested outlet for this category audit could not be found."
        actionLabel="View Assigned Outlets"
        onAction={() => navigate(ROUTES.OUTLETS, { replace: true })}
      />
    );
  }

  const resolvedOutlet = resolution.outlet;
  const rawCatParam = searchParams.get('category');
  let activeCategory: CategoryType | null = null;
  if (rawCatParam !== null) {
    activeCategory = parseCategoryFromQuerySlug(rawCatParam);
    if (!activeCategory) {
      return (
        <RouteNotFoundScreen
          title="Invalid Audit Category"
          description={`"${rawCatParam}" is not a valid QFI category. Choose Flour, Edible Oil, or Pasta.`}
          actionLabel="Back to Store Audit"
          onAction={() =>
            navigate(buildOutletPath(getOutletRouteParam(resolvedOutlet)), { replace: true })
          }
        />
      );
    }
  } else {
    activeCategory =
      CATEGORIES.find((cat) => resolvedOutlet.progress[cat] !== 'Completed') || 'Flour';
  }

  const sap = normalizeSapCode(resolvedOutlet.code);
  const existingAudit =
    audits[`${resolvedOutlet.id}_${activeCategory}`] ||
    (sap ? audits[`out-sap-${sap}_${activeCategory}`] : undefined);

  return (
    <CameraWorkflowScreen
      key={`${resolvedOutlet.id}_${activeCategory}`}
      outlet={resolvedOutlet}
      category={activeCategory}
      existingAudit={existingAudit}
      onSaveAudit={(record, deferExit) =>
        onSaveAudit(resolvedOutlet, activeCategory!, record, deferExit)
      }
      onBack={() => navigate(buildOutletPath(getOutletRouteParam(resolvedOutlet)))}
      onSelectNextCategory={(nextCategory) =>
        navigate(buildOutletAuditPath(getOutletRouteParam(resolvedOutlet), nextCategory), {
          replace: true
        })
      }
      userProfile={user || undefined}
    />
  );
};

interface VisitLogsRouteProps {
  user: UserProfile;
  assignedOutlets: Outlet[];
  audits: Record<string, CategoryAuditRecord>;
  livePjpDataset: LivePjpDataset;
}

const VisitLogsRoute: React.FC<VisitLogsRouteProps> = ({
  user,
  assignedOutlets,
  audits,
  livePjpDataset
}) => {
  const { visitId } = useParams<{ visitId: string }>();
  const navigate = useNavigate();
  return (
    <VisitLogsModule
      executive={user}
      assignedOutlets={assignedOutlets}
      audits={audits}
      livePjpDataset={livePjpDataset}
      routeVisitId={visitId}
      onSelectVisit={(vid) => navigate(buildVisitDetailPath(vid))}
      onBackToList={() => navigate(ROUTES.VISITS)}
      onOpenGalleryForOutlet={(outletName) =>
        navigate(`${ROUTES.GALLERY}?outlet=${encodeURIComponent(outletName)}`)
      }
      onBack={() => navigate(ROUTES.MORE)}
    />
  );
};

interface RequestsRouteProps {
  user: UserProfile;
  assignedOutlets: Outlet[];
  requests: FieldRequest[];
  isLoadingRequests: boolean;
  syncError?: string | null;
  onRefresh: () => void;
  onFlushQueue: () => Promise<void>;
  onRequestCreated: (req: FieldRequest) => void;
  onRequestUpdated: (req: FieldRequest) => void;
  onRequestDiscarded: (clientRequestId: string) => void;
}

const RequestsRoute: React.FC<RequestsRouteProps> = ({
  user,
  assignedOutlets,
  requests,
  isLoadingRequests,
  syncError,
  onRefresh,
  onFlushQueue,
  onRequestCreated,
  onRequestUpdated,
  onRequestDiscarded
}) => {
  const location = useLocation();
  const navigate = useNavigate();
  const statePrefill =
    (location.state as { prefill?: FieldRequestPrefill } | null)?.prefill || null;
  return (
    <RequestsModule
      executive={user}
      assignedOutlets={assignedOutlets}
      requests={requests}
      isLoading={isLoadingRequests}
      syncError={syncError}
      onRefresh={onRefresh}
      onFlushQueue={onFlushQueue}
      onRequestCreated={onRequestCreated}
      onRequestUpdated={onRequestUpdated}
      onRequestDiscarded={onRequestDiscarded}
      prefill={statePrefill}
      onConsumePrefill={() => {
        if (statePrefill) {
          navigate(location.pathname + location.search, { replace: true, state: null });
        }
      }}
      onBack={() => navigate(ROUTES.MORE)}
    />
  );
};

export default function App() {
  const { isDark, toggleTheme, setActiveUser } = useTheme();
  const persistence = useAuditPersistence();
  const persistenceRef = useRef(persistence);
  persistenceRef.current = persistence;

  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const locationRef = useRef(location);
  locationRef.current = location;

  const [isCheckingSession, setIsCheckingSession] = useState<boolean>(true);
  const [user, setUser] = useState<UserProfile | null>(null);

  useEffect(() => {
    setActiveUser(user?.username || null);
  }, [user?.username, setActiveUser]);
  const [outlets, setOutlets] = useState<Outlet[]>([]);
  const [audits, setAudits] = useState<Record<string, CategoryAuditRecord>>({});
  const [isFinishingOutlet, setIsFinishingOutlet] = useState<boolean>(false);
  const [isMobileMapSheetOpen, setIsMobileMapSheetOpen] = useState<boolean>(false);
  const [isPjpOutletDetailOpen, setIsPjpOutletDetailOpen] = useState<boolean>(false);
  const [isMapsQuotaExceeded, setIsMapsQuotaExceeded] = useState<boolean>(false);
  const lastActiveUsernameRef = useRef<string | null>(null);
  const lastEndedSessionUsernameRef = useRef<string | null>(null);
  const reconciledJobsSignatureRef = useRef<string>('');

  useEffect(() => {
    const handleQuotaExceeded = () => setIsMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handleQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', handleQuotaExceeded);
  }, []);

  const [isAddOutletModalOpen, setIsAddOutletModalOpen] = useState<boolean>(false);
  const [mapAnalyticsTarget, setMapAnalyticsTarget] = useState<{
    id: string;
    name: string;
    area: string;
    nonce: number;
  } | null>(null);
  const [mapFocusTarget, setMapFocusTarget] = useState<{
    sapCode?: string;
    id?: string;
    name?: string;
    nonce: number;
  } | null>(null);
  const [requests, setRequests] = useState<FieldRequest[]>([]);
  const [isLoadingRequests, setIsLoadingRequests] = useState<boolean>(false);
  const [requestsSyncError, setRequestsSyncError] = useState<string | null>(null);
  const [requestsCount, setRequestsCount] = useState<number>(0);
  const [planograms, setPlanograms] = useState<PlanogramRecord[]>(() => getCachedActivePlanograms());
  const [livePjpDataset, setLivePjpDataset] = useState<LivePjpDataset>(() => getFallbackPjpDataset());
  const [liveMasterOutlets, setLiveMasterOutlets] = useState<MasterOutletOption[]>(
    () => getFallbackPjpDataset().masterOutlets
  );
  const [livePjpVisits, setLivePjpVisits] = useState<PjpVisitRow[]>(
    () => getFallbackPjpDataset().visits
  );
  const [isSyncingMatch, setIsSyncingMatch] = useState<boolean>(false);
  const [isCustomPjpRoute, setIsCustomPjpRoute] = useState<boolean>(false);
  const [customRouteDate, setCustomRouteDate] = useState<string | null>(null);

  const resetAppForLogoutOrSwitch = useCallback((prevUsername?: string | null) => {
    persistenceRef.current.clearForAccountSwitch(prevUsername || undefined);
    clearLivePjpCache(prevUsername || undefined);
    clearPlanogramCache();
    clearProductMasterCache();
    clearFieldRequestsReadCache(prevUsername);
    clearExecutiveClientCaches({
      previousUsername: prevUsername || undefined,
      clearPreviousWorkspace: true
    });
    const fallbackPjp = getFallbackPjpDataset();
    setUser(null);
    setOutlets([]);
    setAudits({});
    setPlanograms([]);
    setLivePjpDataset(fallbackPjp);
    setLiveMasterOutlets(fallbackPjp.masterOutlets);
    setLivePjpVisits(fallbackPjp.visits);
    setRequests([]);
    setRequestsSyncError(null);
    setRequestsCount(0);
    setIsCustomPjpRoute(false);
    setCustomRouteDate(null);
    setIsFinishingOutlet(false);
    setIsMobileMapSheetOpen(false);
    setIsPjpOutletDetailOpen(false);
    setIsAddOutletModalOpen(false);
    setMapAnalyticsTarget(null);
    setMapFocusTarget(null);
    reconciledJobsSignatureRef.current = '';
  }, []);

  useEffect(() => {
    setOnUnauthorizedHandler(() => {
      const prevUser = lastActiveUsernameRef.current;
      if (prevUser) {
        lastEndedSessionUsernameRef.current = prevUser;
      }
      resetAppForLogoutOrSwitch(prevUser);
      lastActiveUsernameRef.current = null;
      const curPath = locationRef.current.pathname + locationRef.current.search;
      if (
        locationRef.current.pathname !== ROUTES.LOGIN &&
        locationRef.current.pathname !== ROUTES.ROOT
      ) {
        const validated = validateInternalRedirect(curPath);
        navigate(`${ROUTES.LOGIN}?redirect=${encodeURIComponent(validated)}`, { replace: true });
      } else {
        navigate(ROUTES.LOGIN, { replace: true });
      }
    });
    return () => setOnUnauthorizedHandler(null);
  }, [navigate, resetAppForLogoutOrSwitch]);

  const loadFieldRequests = useCallback(
    async (opts?: { force?: boolean; flushFirst?: boolean }) => {
      if (!user?.username) return;
      const scope: RequestUserScope = {
        username: user.username,
        repId: user.repId,
        name: user.name,
        role: user.role
      };
      setIsLoadingRequests(true);
      try {
        if (opts?.flushFirst) {
          await flushPendingFieldRequests(scope);
        }
        const res = await fetchFieldRequests(scope, { force: Boolean(opts?.force) });
        setRequests(res.requests);
        setRequestsCount(res.requests.filter((r) => r.status === 'Pending').length);
        setRequestsSyncError(res.error || null);
      } catch (err: any) {
        setRequestsSyncError(err?.message || 'Unable to synchronize requests.');
      } finally {
        setIsLoadingRequests(false);
      }
    },
    [user?.username, user?.repId, user?.name, user?.role]
  );

  const handleFlushRequestsQueue = useCallback(async () => {
    await loadFieldRequests({ force: true, flushFirst: true });
  }, [loadFieldRequests]);

  const syncPjpAndPlanograms = async (
    execName?: string,
    execRepId?: string,
    auditsSnapshot?: Record<string, CategoryAuditRecord>,
    forceReconcileCustom: boolean = false,
    ownerUsername?: string
  ) => {
    setIsSyncingMatch(true);
    try {
      const [livePlans, livePjp] = await Promise.all([
        fetchActivePlanograms(true),
        fetchLivePjpData(true, ownerUsername || user?.username)
      ]);
      const planSyncStatus = getPlanogramSyncStatus().status;
      if (planSyncStatus !== 'unavailable') {
        setPlanograms(livePlans);
      }

      setLivePjpDataset(livePjp);
      if (livePjp.status !== 'unavailable') {
        setLiveMasterOutlets(livePjp.masterOutlets);
        setLivePjpVisits(livePjp.visits);
      }

      if (execName && livePjp.status !== 'unavailable') {
        const activeAudits = auditsSnapshot || audits;
        const activeUsername = ownerUsername || user?.username;
        const savedToday = !forceReconcileCustom
          ? loadTodayCustomPjpRoute(activeUsername)
          : null;

        if (forceReconcileCustom || !savedToday) {
          setIsCustomPjpRoute(false);
          setCustomRouteDate(null);
          if (forceReconcileCustom) {
            clearTodayCustomPjpRoute(activeUsername);
          }
          setOutlets((prev) =>
            reconcileOutletsWithLivePjp(prev, execName, livePjp, execRepId, activeAudits)
          );
        } else {
          setIsCustomPjpRoute(true);
          setCustomRouteDate(savedToday.date);
          setOutlets((prev) => {
            const reconciled = reconcileOutletsWithLivePjp(
              prev,
              execName,
              livePjp,
              execRepId,
              activeAudits
            );
            return applySavedRouteOrder(reconciled, savedToday.orderedIds);
          });
        }
      }
    } catch {
      // Non-fatal offline cache fallback
    } finally {
      setIsSyncingMatch(false);
    }
  };

  useEffect(() => {
    let active = true;
    clearExecutiveClientCaches();

    verifyServerSession()
      .then((res) => {
        if (!active) return;
        if (res.authenticated && res.profile) {
          const restored = restoreWorkspaceForVerifiedUser(res.profile);
          lastActiveUsernameRef.current = res.profile.username;
          lastEndedSessionUsernameRef.current = null;

          setUser(res.profile);
          setOutlets(restored.outlets);
          setAudits(restored.audits);
          setIsCustomPjpRoute(restored.isCustomPjpRoute);
          setCustomRouteDate(restored.customRouteDate);
          const cachedReqs = getCachedFieldRequests({
            username: res.profile.username,
            repId: res.profile.repId,
            name: res.profile.name,
            role: res.profile.role
          });
          setRequests(cachedReqs);
          setRequestsCount(cachedReqs.filter((r) => r.status === 'Pending').length);

          void syncPjpAndPlanograms(
            res.profile.name,
            res.profile.repId,
            restored.audits,
            false,
            res.profile.username
          );
          void persistenceRef.current.bootstrapForUser(res.profile, {
            knownOutlets: restored.outlets,
            reason: 'session_restore'
          });
        }
      })
      .finally(() => {
        if (active) setIsCheckingSession(false);
      });

    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!user?.username) return;
    const scope: RequestUserScope = {
      username: user.username,
      repId: user.repId,
      name: user.name,
      role: user.role
    };
    const cachedReqs = getCachedFieldRequests(scope);
    setRequests(cachedReqs);
    setRequestsCount(cachedReqs.filter((r) => r.status === 'Pending').length);
    void loadFieldRequests({ flushFirst: true });

    const handleReconnectOrResume = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void loadFieldRequests({ flushFirst: true });
    };
    window.addEventListener('online', handleReconnectOrResume);
    window.addEventListener('focus', handleReconnectOrResume);
    document.addEventListener('visibilitychange', handleReconnectOrResume);
    return () => {
      window.removeEventListener('online', handleReconnectOrResume);
      window.removeEventListener('focus', handleReconnectOrResume);
      document.removeEventListener('visibilitychange', handleReconnectOrResume);
    };
  }, [user?.username, user?.repId, loadFieldRequests]);

  // Clear stale overlay chrome flags on pathname transitions
  useEffect(() => {
    setIsFinishingOutlet(false);
    setIsMobileMapSheetOpen(false);
    setIsPjpOutletDetailOpen(false);
  }, [location.pathname]);

  // Auto-reset optimised PJP sequence automatically when Doha calendar day rolls over
  useEffect(() => {
    if (!user) return;
    const checkDayRollover = () => {
      const todayKey = getTodayDohaDateKey();
      if (isCustomPjpRoute && customRouteDate && customRouteDate !== todayKey) {
        clearTodayCustomPjpRoute(user.username);
        setIsCustomPjpRoute(false);
        setCustomRouteDate(null);
        setOutlets((prev) =>
          reconcileOutletsWithLivePjp(prev, user.name, livePjpDataset, user.repId, audits)
        );
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') checkDayRollover();
    };
    window.addEventListener('focus', checkDayRollover);
    document.addEventListener('visibilitychange', onVisibility);
    const interval = window.setInterval(checkDayRollover, 60 * 1000);
    return () => {
      window.removeEventListener('focus', checkDayRollover);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(interval);
    };
  }, [user, isCustomPjpRoute, customRouteDate, livePjpDataset, audits]);

  useEffect(() => {
    if (!user) return;
    persistence.registerKnownOutlets(outlets);
  }, [outlets, persistence.registerKnownOutlets, user]);

  useEffect(() => {
    if (!user) return;
    const todayHydrated = persistence.todayAuditsByKey;
    const todayKeys = Object.keys(todayHydrated);
    const isBackendReady = persistence.status === 'ready';

    if (!isBackendReady && todayKeys.length === 0) return;

    setAudits((prev) => {
      const next: Record<string, CategoryAuditRecord> = {};

      if (!isBackendReady) {
        for (const [k, v] of Object.entries(prev)) {
          if (v) next[k] = v;
        }
      } else {
        for (const [k, v] of Object.entries(prev)) {
          if (!v) continue;
          const isUnsynced = Boolean(v.auditId && persistence.unsyncedDrafts[v.auditId]);
          if (isUnsynced) {
            next[k] = v;
          }
        }
      }

      for (const [k, rec] of Object.entries(todayHydrated)) {
        const hasPendingLocalDraft = Boolean(
          rec.auditId && persistence.unsyncedDrafts[rec.auditId]
        );
        const sameLocalAudit = prev[k] && (!rec.auditId || prev[k].auditId === rec.auditId);
        if (!hasPendingLocalDraft) {
          next[k] = {
            ...(sameLocalAudit ? prev[k] : {}),
            ...rec,
            photoUrl:
              rec.driveUrl ||
              rec.photoUrl ||
              (sameLocalAudit ? prev[k]?.photoUrl : '') ||
              '',
            annotatedPhotoUrl:
              rec.annotatedPhotoUrl ||
              rec.driveUrl ||
              (sameLocalAudit ? prev[k]?.annotatedPhotoUrl : undefined)
          };
        } else {
          next[k] = rec;
        }
      }
      return next;
    });

    if (todayKeys.length > 0) {
      setOutlets((prev) => applyTodayAuditsToOutlets(prev, todayHydrated));
    }
  }, [persistence.todayAuditsByKey, persistence.unsyncedDrafts, persistence.status, user]);

  useEffect(() => {
    if (!user || persistence.activeVisionJobs.length === 0) return;
    const sig = persistence.activeVisionJobs
      .map((j) => `${j.audit_id}:${j.status}:${j.stale_processing ? 1 : 0}`)
      .join('|');
    if (sig === reconciledJobsSignatureRef.current) return;
    reconciledJobsSignatureRef.current = sig;
    void persistence.reconcileVisionJobs();
  }, [persistence.activeVisionJobs, persistence.reconcileVisionJobs, user]);

  const lastSavedOutletsJsonRef = useRef<string>('');
  useEffect(() => {
    if (!user?.username) return;
    const timer = window.setTimeout(() => {
      const serialized = JSON.stringify(outlets);
      if (serialized === lastSavedOutletsJsonRef.current) return;
      lastSavedOutletsJsonRef.current = serialized;
      safeSetLocalStorage(`mta_outlets_${user.username}`, serialized);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [outlets, user?.username]);

  const lastSavedAuditsJsonRef = useRef<string>('');
  useEffect(() => {
    if (!user?.username) return;
    const timer = window.setTimeout(() => {
      const sanitized = sanitizeAuditsForStorage(audits);
      const serialized = JSON.stringify(sanitized);
      if (serialized === lastSavedAuditsJsonRef.current) return;
      lastSavedAuditsJsonRef.current = serialized;
      safeSetLocalStorage(`mta_audits_${user.username}`, serialized);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [audits, user?.username]);

  const assignedOutletPool = useMemo(
    () =>
      user
        ? buildAssignedOutletPoolForExecutive({
            executive: user,
            dataset: livePjpDataset,
            appOutlets: outlets,
            audits
          })
        : outlets,
    [user, livePjpDataset, outlets, audits]
  );

  // Also include historical outlets confirmed in the executive's own backend visits/audits
  const authorizedOutlets = useMemo<Outlet[]>(() => {
    const map = new Map<string, Outlet>();
    const register = (o: Outlet) => {
      if (!o?.id) return;
      if (!map.has(o.id)) map.set(o.id, o);
    };
    outlets.forEach(register);
    assignedOutletPool.forEach(register);

    if (user) {
      for (const v of persistence.visits || []) {
        const sap = normalizeSapCode(v.sapCode);
        const oid = sap ? `out-sap-${sap}` : '';
        if (!oid || map.has(oid)) continue;
        if (sap && Array.from(map.values()).some((o) => normalizeSapCode(o.code) === sap)) continue;
        register({
          id: oid,
          code: v.sapCode || oid,
          name: v.outletName || sap || oid,
          account: (v.outletName || 'Modern Trade').split(/[\s-]+/)[0],
          branch: v.outletName || '',
          sequence: 'History',
          address: '',
          status: v.visitStatus === 'completed' ? 'Completed' : 'In Progress',
          progress: { Flour: 'Not Started', 'Edible Oil': 'Not Started', Pasta: 'Not Started' }
        });
      }
      for (const a of persistence.historicalAudits || []) {
        const sap = normalizeSapCode(a.sapCode);
        const oid = a.outletId || (sap ? `out-sap-${sap}` : '');
        if (!oid || map.has(oid)) continue;
        if (sap && Array.from(map.values()).some((o) => normalizeSapCode(o.code) === sap)) continue;
        register({
          id: oid,
          code: a.sapCode || oid,
          name: a.outletName || sap || oid,
          account: (a.outletName || 'Modern Trade').split(/[\s-]+/)[0],
          branch: a.outletName || '',
          sequence: 'History',
          address: '',
          status: 'In Progress',
          progress: { Flour: 'Not Started', 'Edible Oil': 'Not Started', Pasta: 'Not Started' }
        });
      }
      if (isSupervisorRole(user.role)) {
        for (const mo of liveMasterOutlets) {
          const sap = normalizeSapCode(mo.code);
          const oid = sap ? `out-sap-${sap}` : `out-${mo.code}`;
          if (map.has(oid)) continue;
          if (sap && Array.from(map.values()).some((o) => normalizeSapCode(o.code) === sap)) continue;
          register({
            id: oid,
            code: mo.code,
            name: mo.name,
            account: mo.account,
            branch: mo.branch,
            sequence: 'Supervisor',
            address: mo.address || mo.branch,
            latitude: mo.latitude,
            longitude: mo.longitude,
            status: 'Not Started',
            progress: { Flour: 'Not Started', 'Edible Oil': 'Not Started', Pasta: 'Not Started' }
          });
        }
      }
    }
    return Array.from(map.values());
  }, [outlets, assignedOutletPool, persistence.visits, persistence.historicalAudits, liveMasterOutlets, user]);

  // Maintain user-scoped workspace snapshot while inside /outlets/:outletId or /outlets/:outletId/audit
  useEffect(() => {
    if (!user?.username) return;
    const matchOverview = location.pathname.match(/^\/outlets\/([^/]+)$/);
    const matchAudit = location.pathname.match(/^\/outlets\/([^/]+)\/audit$/);
    const outletParam = matchAudit?.[1] || matchOverview?.[1];
    if (!outletParam) {
      clearActiveWorkspaceSnapshot(user.username);
      return;
    }
    const matched = matchOutletByRouteParam(authorizedOutlets, outletParam);
    if (!matched) return;
    const parsedCat = matchAudit ? parseCategoryFromQuerySlug(searchParams.get('category')) : null;
    saveActiveWorkspaceSnapshot({
      username: user.username,
      savedAt: Date.now(),
      date: getDohaDateKey(),
      currentScreen: matchAudit ? 'CAMERA_WORKFLOW' : 'OUTLET_OVERVIEW',
      activeTab: 'pjp',
      outletOriginTab: 'pjp',
      outlet: matched,
      selectedCategory: parsedCat
    });
  }, [location.pathname, searchParams, authorizedOutlets, user?.username]);

  const handleLogin = (userProfile: UserProfile) => {
    const prevUsername = lastActiveUsernameRef.current || lastEndedSessionUsernameRef.current;
    const isAccountSwitch =
      Boolean(prevUsername) &&
      prevUsername!.toLowerCase() !== userProfile.username.toLowerCase();

    if (isAccountSwitch) {
      resetAppForLogoutOrSwitch(prevUsername);
    } else {
      clearLivePjpCache(userProfile.username);
      clearPlanogramCache();
      clearProductMasterCache();
      clearFieldRequestsReadCache(prevUsername);
      clearExecutiveClientCaches();
    }

    lastActiveUsernameRef.current = userProfile.username;
    lastEndedSessionUsernameRef.current = null;
    lastSavedOutletsJsonRef.current = '';
    lastSavedAuditsJsonRef.current = '';
    reconciledJobsSignatureRef.current = '';
    setUser(userProfile);

    const userOutletsKey = `mta_outlets_${userProfile.username}`;
    const userAuditsKey = `mta_audits_${userProfile.username}`;
    let parsedAudits: Record<string, CategoryAuditRecord> = {};
    try {
      const savedUserAudits = localStorage.getItem(userAuditsKey);
      parsedAudits = savedUserAudits ? JSON.parse(savedUserAudits) : {};
    } catch {
      parsedAudits = {};
    }
    setAudits(parsedAudits);

    let initialRestoredOutlets: Outlet[] = [];
    try {
      const savedUserOutlets = localStorage.getItem(userOutletsKey);
      const parsedSaved: Outlet[] = savedUserOutlets ? JSON.parse(savedUserOutlets) : [];
      const savedTodayRoute = loadTodayCustomPjpRoute(userProfile.username);

      if (savedTodayRoute && Array.isArray(parsedSaved) && parsedSaved.length > 0) {
        setIsCustomPjpRoute(true);
        setCustomRouteDate(savedTodayRoute.date);
        initialRestoredOutlets = applySavedRouteOrder(parsedSaved, savedTodayRoute.orderedIds);
      } else if (
        Array.isArray(parsedSaved) &&
        parsedSaved.some((o) => o.id.startsWith('out-sap-') || o.isUnmapped)
      ) {
        setIsCustomPjpRoute(false);
        setCustomRouteDate(null);
        initialRestoredOutlets = parsedSaved;
      } else {
        setIsCustomPjpRoute(false);
        setCustomRouteDate(null);
        initialRestoredOutlets = [];
      }
    } catch {
      setIsCustomPjpRoute(false);
      setCustomRouteDate(null);
      initialRestoredOutlets = [];
    }

    setOutlets(initialRestoredOutlets);
    setIsFinishingOutlet(false);

    void syncPjpAndPlanograms(
      userProfile.name,
      userProfile.repId,
      parsedAudits,
      false,
      userProfile.username
    );
    void persistence.bootstrapForUser(userProfile, {
      force: true,
      knownOutlets: initialRestoredOutlets,
      reason: 'login'
    });

    const rawRedirect = searchParams.get('redirect');
    const destination =
      !isAccountSwitch && rawRedirect ? validateInternalRedirect(rawRedirect) : ROUTES.GEOINTEL;
    navigate(destination, { replace: true });
  };

  const handleLogout = useCallback(() => {
    const prevUsername = user?.username || lastActiveUsernameRef.current;
    if (prevUsername) {
      lastEndedSessionUsernameRef.current = prevUsername;
    }
    void logoutServerSession();
    lastActiveUsernameRef.current = null;
    resetAppForLogoutOrSwitch(prevUsername);
    navigate(ROUTES.LOGIN, { replace: true });
  }, [navigate, resetAppForLogoutOrSwitch, user?.username]);

  const handleSelectTab = useCallback((_tab: AppTab) => {
    setIsFinishingOutlet(false);
    setIsMobileMapSheetOpen(false);
    setIsPjpOutletDetailOpen(false);
  }, []);

  const navigateToPendingPjp = useCallback(() => {
    setIsFinishingOutlet(false);
    setIsMobileMapSheetOpen(false);
    setIsPjpOutletDetailOpen(false);
    navigate(`${buildPjpRoutePath('today')}?filter=PENDING`);
  }, [navigate]);

  const handleSaveAuditForOutlet = useCallback(
    (
      targetOutlet: Outlet,
      targetCategory: CategoryType,
      record: CategoryAuditRecord,
      deferExit: boolean = false
    ) => {
      const auditKey = `${targetOutlet.id}_${targetCategory}`;
      setAudits((prev) => ({
        ...prev,
        [auditKey]: record
      }));

      const updatedSelectedProgress = {
        ...targetOutlet.progress,
        [targetCategory]: 'Completed' as const
      };
      const allSelectedCompleted = Object.values(updatedSelectedProgress).every(
        (st) => st === 'Completed'
      );
      const nextSelectedOutlet: Outlet = {
        ...targetOutlet,
        progress: updatedSelectedProgress,
        status: allSelectedCompleted ? 'Completed' : 'In Progress'
      };

      setOutlets((prev) => {
        const exists = prev.some((o) => o.id === targetOutlet.id);
        return exists
          ? prev.map((o) => (o.id === targetOutlet.id ? nextSelectedOutlet : o))
          : [nextSelectedOutlet, ...prev];
      });

      if (!deferExit) {
        navigate(buildOutletPath(getOutletRouteParam(targetOutlet)));
      }
    },
    [navigate]
  );

  const handleAddNewOutlet = (newOutlet: Outlet) => {
    setOutlets((prev) => [newOutlet, ...prev]);
  };

  const handleSaveCustomRoute = (
    nextOutlets: Outlet[],
    meta?: {
      notice?: string;
      totalDistanceMeters?: number;
      totalDurationSeconds?: number;
      legs?: OptimizedRouteLeg[];
      encodedPolyline?: string;
      origin?: { lat: number; lng: number; source: 'gps' | 'old_doha_port' };
      isOptimized?: boolean;
    }
  ) => {
    const todayKey = getTodayDohaDateKey();
    setOutlets(nextOutlets);
    setIsCustomPjpRoute(true);
    setCustomRouteDate(todayKey);
    if (user?.username) {
      saveTodayCustomPjpRoute(user.username, {
        date: todayKey,
        orderedIds: nextOutlets.map((o) => o.id),
        notice: meta?.notice,
        totalDistanceMeters: meta?.totalDistanceMeters,
        totalDurationSeconds: meta?.totalDurationSeconds,
        legs: meta?.legs,
        encodedPolyline: meta?.encodedPolyline,
        origin: meta?.origin,
        isOptimized: meta?.isOptimized
      });
      safeSetLocalStorage(`mta_outlets_${user.username}`, JSON.stringify(nextOutlets));
    }
  };

  const handleResetCustomRoute = () => {
    clearTodayCustomPjpRoute(user?.username);
    setIsCustomPjpRoute(false);
    setCustomRouteDate(null);
    if (user) {
      const restored = reconcileOutletsWithLivePjp(
        outlets,
        user.name,
        livePjpDataset,
        user.repId,
        audits
      );
      setOutlets(restored);
      safeSetLocalStorage(`mta_outlets_${user.username}`, JSON.stringify(restored));
    }
  };

  const handleResetData = () => {
    const defaultOutlets = user
      ? buildExecutiveOutletsFromLivePjp(user.name, livePjpDataset, user.repId)
      : [];
    setIsCustomPjpRoute(false);
    setCustomRouteDate(null);
    setOutlets(defaultOutlets);
    setAudits({});
    if (user?.username) {
      clearTodayCustomPjpRoute(user.username);
      localStorage.removeItem(`mta_outlets_${user.username}`);
      localStorage.removeItem(`mta_audits_${user.username}`);
    }
    localStorage.removeItem('mta_outlets');
    localStorage.removeItem('mta_audits');
    localStorage.removeItem('mta_selected_outlet_id');
    localStorage.removeItem('mta_selected_category');
    setIsFinishingOutlet(false);
    setIsMobileMapSheetOpen(false);
    setIsPjpOutletDetailOpen(false);
    navigate(ROUTES.PJP, { replace: true });
  };

  const activeTab = getActiveTabFromPathname(location.pathname);
  const isLoginRoute = location.pathname === ROUTES.LOGIN;
  const isOutletRoute = /^\/outlets\/[^/]+(\/audit)?\/?$/.test(location.pathname);
  const isCameraAuditRoute = /^\/outlets\/[^/]+\/audit\/?$/.test(location.pathname);
  const isAuthenticated = Boolean(user) && !isCheckingSession && !isLoginRoute;
  const isOutletFocused = isOutletRoute || isFinishingOutlet || isPjpOutletDetailOpen;
  const hideDesktopSidebar = isOutletFocused;
  const hideMobileBottomNav = isOutletFocused || (activeTab === 'map' && isMobileMapSheetOpen);

  // Resolve outlet and check executive ownership/territory scope
  const resolveRouteOutlet = useCallback(
    (
      rawOutletId?: string
    ):
      | { status: 'loading' }
      | { status: 'ready'; outlet: Outlet }
      | { status: 'forbidden' }
      | { status: 'not_found' } => {
      if (!rawOutletId) return { status: 'not_found' };
      const matchedAuthorized = matchOutletByRouteParam(authorizedOutlets, rawOutletId);
      if (matchedAuthorized) {
        return { status: 'ready', outlet: matchedAuthorized };
      }
      if (persistence.isBootstrapping || isSyncingMatch) {
        return { status: 'loading' };
      }
      // Check if outlet belongs to master catalog / another rep's territory
      let decoded = rawOutletId.trim();
      try {
        decoded = decodeURIComponent(decoded).trim();
      } catch {
        // ignore decode error
      }
      const lower = decoded.toLowerCase();
      const sapStripped = lower.startsWith('out-sap-')
        ? lower.slice('out-sap-'.length)
        : lower.startsWith('sap-')
        ? lower.slice('sap-'.length)
        : lower;

      const existsInOtherTerritory =
        liveMasterOutlets.some(
          (m) =>
            (m.code || '').toLowerCase() === lower ||
            (m.code || '').toLowerCase() === sapStripped
        ) ||
        (livePjpDataset.customerMaster || []).some(
          (cm) =>
            normalizeSapCode(cm.sapCode).toLowerCase() === sapStripped ||
            normalizeSapCode(cm.sapCode).toLowerCase() === lower
        );

      if (existsInOtherTerritory && user && !isSupervisorRole(user.role)) {
        return { status: 'forbidden' };
      }
      return { status: 'not_found' };
    },
    [authorizedOutlets, persistence.isBootstrapping, isSyncingMatch, liveMasterOutlets, livePjpDataset.customerMaster, user]
  );

  // Guard helper for protected routes
  const requireProtectedAuth = (element: React.ReactNode): React.ReactNode => {
    if (!user) {
      const fullPath = location.pathname + location.search;
      if (location.pathname === ROUTES.ROOT || location.pathname === ROUTES.LOGIN) {
        return <Navigate to={ROUTES.LOGIN} replace />;
      }
      const safeTarget = validateInternalRedirect(fullPath);
      const suffix =
        safeTarget && safeTarget !== ROUTES.GEOINTEL
          ? `?redirect=${encodeURIComponent(safeTarget)}`
          : '';
      return <Navigate to={`${ROUTES.LOGIN}${suffix}`} replace />;
    }
    return element;
  };

  const handleFinishOutletForRoute = useCallback(
    (resolvedOutlet: Outlet, confidence: string) => {
      setIsFinishingOutlet(false);
      setOutlets((prev) =>
        prev.map((o) =>
          o.id === resolvedOutlet.id
            ? { ...o, status: 'Completed', dataConfidence: confidence }
            : o
        )
      );
      const dohaToday = getDohaDateKey();
      const visitId = resolvedOutlet.visitId || `visit_${resolvedOutlet.id}_${dohaToday}`;
      apiFetch('/api/sheets/apps-script-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          auditId: `${visitId}|finish_outlet`,
          payload: {
            action: 'sync_visit',
            visit_id: visitId,
            visit: {
              visit_id: visitId,
              date: dohaToday,
              start_time: getDohaClockShort(),
              end_time: getDohaClockShort(),
              rep: user?.name || '',
              rep_id: user?.repId || '',
              outlet: resolvedOutlet.name,
              sap_code: resolvedOutlet.code || '',
              gps_lat: null,
              gps_lng: null,
              data_confidence: confidence,
              categories_completed: 'Flour, Edible Oil, Pasta',
              visit_status: 'completed',
              app_version: '2.0.0'
            },
            tables: {}
          }
        })
      })
        .then((res) => {
          if (res.ok) {
            void persistenceRef.current.revalidateAfterAuditSave({
              knownOutlets: outlets
            });
          }
        })
        .catch(() => {});
    },
    [outlets, user?.name, user?.repId]
  );

  const handleRequestCreated = useCallback((newReq: FieldRequest) => {
    setRequests((prev) => {
      const next = [
        newReq,
        ...prev.filter(
          (r) =>
            r.id !== newReq.id &&
            (!newReq.clientRequestId || r.clientRequestId !== newReq.clientRequestId)
        )
      ];
      setRequestsCount(next.filter((r) => r.status === 'Pending').length);
      return next;
    });
  }, []);

  const handleRequestUpdated = useCallback((updatedReq: FieldRequest) => {
    setRequests((prev) => {
      const next = prev.map((r) =>
        r.id === updatedReq.id ||
        (updatedReq.clientRequestId && r.clientRequestId === updatedReq.clientRequestId)
          ? updatedReq
          : r
      );
      setRequestsCount(next.filter((r) => r.status === 'Pending').length);
      return next;
    });
  }, []);

  const handleRequestDiscarded = useCallback((clientRequestId: string) => {
    setRequests((prev) => {
      const next = prev.filter(
        (r) => r.id !== clientRequestId && r.clientRequestId !== clientRequestId
      );
      setRequestsCount(next.filter((r) => r.status === 'Pending').length);
      return next;
    });
  }, []);

  return (
    <div
      className={`h-[100dvh] w-full overflow-hidden flex flex-col relative antialiased select-none transition-colors duration-300 ov-atmospheric-canvas ${
        isDark ? 'text-[#F1F5FF]' : 'text-[#0B1D36]'
      }`}
    >
      {isMapsQuotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm shrink-0">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      {isAuthenticated &&
        user &&
        !isCameraAuditRoute &&
        (persistence.isBootstrapping ||
          persistence.isRevalidating ||
          persistence.isStale ||
          persistence.unsyncedCount > 0 ||
          Boolean(persistence.error)) && (
          <div
            role="status"
            aria-live="polite"
            className={`px-3 py-1.5 text-[11px] font-medium flex items-center justify-between gap-2 border-b shrink-0 z-40 ${
              persistence.error || persistence.isStale
                ? 'bg-amber-500/15 border-amber-500/30 text-amber-800 dark:text-amber-200'
                : 'bg-sky-500/10 border-sky-500/20 text-sky-900 dark:text-sky-100'
            }`}
          >
            <span className="truncate">
              {persistence.isBootstrapping
                ? 'Syncing 30-day audit history from Google Sheets V2…'
                : persistence.isRevalidating
                ? 'Refreshing latest audit records…'
                : persistence.unsyncedCount > 0
                ? `${persistence.unsyncedCount} offline audit draft(s) saved locally pending sync.`
                : persistence.error || 'Showing cached audit records (reconnecting…)'}
            </span>
            <div className="flex items-center gap-2 shrink-0">
              {persistence.unsyncedCount > 0 && (
                <button
                  type="button"
                  disabled={persistence.isRetryingUnsynced}
                  onClick={() => void persistence.retryAllUnsyncedDrafts()}
                  className="px-2 py-0.5 rounded-md bg-amber-600 text-white font-semibold hover:bg-amber-500 disabled:opacity-60 cursor-pointer"
                >
                  {persistence.isRetryingUnsynced ? 'Retrying…' : 'Sync Drafts'}
                </button>
              )}
              {(persistence.isStale || persistence.error) && !persistence.isBootstrapping && (
                <button
                  type="button"
                  onClick={() =>
                    void persistence.bootstrapForUser(user, {
                      force: true,
                      knownOutlets: outlets,
                      reason: 'manual_retry'
                    })
                  }
                  className="px-2 py-0.5 rounded-md border border-current/30 font-semibold hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                >
                  Retry Sync
                </button>
              )}
            </div>
          </div>
        )}

      <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden relative">
        {/* Desktop / Tablet Frosted Glass Left Sidebar Rail */}
        <AnimatePresence initial={false}>
          {isAuthenticated && user && !hideDesktopSidebar && (
            <DesktopSidebar
              key="desktop-sidebar-rail"
              activeTab={activeTab}
              onSelectTab={handleSelectTab}
              requestsCount={requestsCount}
              executive={user}
              onLogout={handleLogout}
            />
          )}
        </AnimatePresence>

        {/* Main Content Shell */}
        <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden relative z-10">
          {isAuthenticated && !isOutletFocused && activeTab === 'today' && (
            <header className="md:hidden h-12 px-4 glass-nav border-b flex items-center justify-between shrink-0 z-20">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-7 h-7 rounded-xl flex items-center justify-center text-[11px] font-extrabold shrink-0 bg-[#0066FF] text-[#F1F5FF] shadow-[0_0_12px_rgba(0,102,255,0.45)]">
                  QFI
                </div>
                <h1 className="text-sm font-extrabold tracking-tight truncate text-[var(--text-primary)]">
                  QFI MARVIZ AI
                </h1>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={toggleTheme}
                  className="w-10 h-10 rounded-xl flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
                  title={isDark ? 'Switch to Frosted Light' : 'Switch to Dark Glass'}
                  aria-label="Toggle Theme"
                >
                  {isDark ? <Sun size={16} className="text-amber-400" /> : <Moon size={16} />}
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="w-10 h-10 rounded-xl flex items-center justify-center text-[var(--text-secondary)] hover:text-rose-600 dark:hover:text-rose-400 hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
                  title="Sign Out"
                  aria-label="Sign Out"
                >
                  <LogOut size={16} />
                </button>
              </div>
            </header>
          )}

          {/* Active Route Viewport */}
          <main className="flex-1 overflow-hidden relative flex flex-col">
            {isCheckingSession ? (
              <MarvizRouteFallback message="Verifying secure session…" />
            ) : (
              <RouteErrorBoundary
                resetKey={`${location.pathname}${location.search}`}
                onNavigateHome={() => navigate(ROUTES.GEOINTEL)}
              >
                <Suspense fallback={<MarvizRouteFallback />}>
                <Routes>
                  <Route
                    path={ROUTES.ROOT}
                    element={
                      <Navigate to={user ? ROUTES.GEOINTEL : ROUTES.LOGIN} replace />
                    }
                  />

                  <Route
                    path={ROUTES.LOGIN}
                    element={
                      user ? (
                        <Navigate
                          to={validateInternalRedirect(searchParams.get('redirect'))}
                          replace
                        />
                      ) : (
                        <LoginScreen onLogin={handleLogin} />
                      )
                    }
                  />

                  <Route
                    path={ROUTES.GEOINTEL}
                    element={requireProtectedAuth(
                      <MobileMapScreen
                        executive={user}
                        appOutlets={outlets}
                        audits={audits}
                        livePjpDataset={livePjpDataset}
                        useCustomAppRoute={isCustomPjpRoute}
                        isSyncingPjp={isSyncingMatch}
                        onStartOutletVisit={(mapOutlet) => {
                          const lowerName = mapOutlet.name.toLowerCase();
                          const mapSap = (mapOutlet.sapCode || '').trim();
                          const existing =
                            (mapSap
                              ? outlets.find((o) => String(o.code || '').trim() === mapSap)
                              : undefined) ||
                            outlets.find((o) => o.id === mapOutlet.id) ||
                            outlets.find(
                              (o) =>
                                o.name.toLowerCase().includes(lowerName) ||
                                lowerName.includes(o.name.toLowerCase().split(' - ')[0])
                            );

                          const fallbackId = mapSap ? `out-sap-${mapSap}` : mapOutlet.id;
                          const hasTodayCategory = (cat: 'Flour' | 'Edible Oil' | 'Pasta') =>
                            Boolean(
                              audits[`${fallbackId}_${cat}`] ||
                                audits[`${mapOutlet.id}_${cat}`] ||
                                (mapSap && audits[`out-sap-${mapSap}_${cat}`]) ||
                                (mapSap && audits[`${mapSap}_${cat}`]) ||
                                persistence.todayAuditsByKey[`${fallbackId}_${cat}`] ||
                                (mapSap &&
                                  persistence.todayAuditsByKey[`out-sap-${mapSap}_${cat}`])
                            );
                          const flourDone = hasTodayCategory('Flour');
                          const oilDone = hasTodayCategory('Edible Oil');
                          const pastaDone = hasTodayCategory('Pasta');

                          const progress = {
                            Flour: (flourDone ? 'Completed' : 'Not Started') as
                              | 'Completed'
                              | 'Not Started',
                            'Edible Oil': (oilDone ? 'Completed' : 'Not Started') as
                              | 'Completed'
                              | 'Not Started',
                            Pasta: (pastaDone ? 'Completed' : 'Not Started') as
                              | 'Completed'
                              | 'Not Started'
                          };
                          const doneCount = [flourDone, oilDone, pastaDone].filter(Boolean).length;

                          const targetOutlet: Outlet = existing || {
                            id: fallbackId,
                            code: mapSap || mapOutlet.id,
                            name: mapOutlet.name,
                            account: mapOutlet.name.split(' - ')[0].split(' ')[0],
                            branch: mapOutlet.area.split(',')[0].trim(),
                            sequence:
                              mapOutlet.visitOrder !== null
                                ? String(mapOutlet.visitOrder)
                                : 'GeoIntel',
                            address: mapOutlet.area,
                            latitude: mapOutlet.latitude,
                            longitude: mapOutlet.longitude,
                            status:
                              doneCount === 3
                                ? 'Completed'
                                : doneCount > 0
                                ? 'In Progress'
                                : 'Not Started',
                            progress
                          };

                          if (!existing) {
                            setOutlets((prev) =>
                              prev.some((o) => o.id === targetOutlet.id)
                                ? prev
                                : [targetOutlet, ...prev]
                            );
                          }

                          navigate(buildOutletPath(getOutletRouteParam(targetOutlet)), {
                            state: { originPath: ROUTES.GEOINTEL }
                          });
                        }}
                        onMoreDetails={(outletId, mapOutlet) => {
                          setMapAnalyticsTarget({
                            id: mapOutlet.sapCode ? `sap-${mapOutlet.sapCode}` : outletId,
                            name: mapOutlet.name,
                            area: mapOutlet.area,
                            nonce: Date.now()
                          });
                          navigate(
                            `${ROUTES.OVERVIEW}?outlet=${encodeURIComponent(
                              mapOutlet.sapCode ? `sap-${mapOutlet.sapCode}` : outletId
                            )}`
                          );
                        }}
                        onNavigateTab={(tab) =>
                          navigate(tab === 'home' ? ROUTES.OVERVIEW : ROUTES.PJP)
                        }
                        onOutletSheetOpenChange={setIsMobileMapSheetOpen}
                        onLogout={handleLogout}
                        focusedOutletRequest={mapFocusTarget}
                      />
                    )}
                  />

                  <Route
                    path={ROUTES.OVERVIEW}
                    element={requireProtectedAuth(
                      <HomeAnalyticsScreen
                        executive={user}
                        outlets={outlets}
                        pjpVisits={livePjpVisits}
                        masterOutlets={liveMasterOutlets}
                        sheet2Visits={livePjpDataset.sheet2Visits || []}
                        sheet2Audits={livePjpDataset.sheet2Audits || []}
                        audits={audits}
                        planograms={planograms}
                        isSyncingPjp={isSyncingMatch}
                        onSyncPjp={() => syncPjpAndPlanograms(user?.name, user?.repId, audits)}
                        onNavigateToPendingPjp={navigateToPendingPjp}
                        selectedMapOutlet={mapAnalyticsTarget}
                        onClearMapOutlet={() => setMapAnalyticsTarget(null)}
                      />
                    )}
                  />

                  <Route
                    path={ROUTES.TODAY}
                    element={requireProtectedAuth(
                      <DashboardScreen
                        outlets={outlets}
                        audits={audits}
                        executive={user}
                        onBack={navigateToPendingPjp}
                        onNavigateToPendingPjp={navigateToPendingPjp}
                        onResetData={handleResetData}
                      />
                    )}
                  />

                  <Route
                    path={ROUTES.PJP}
                    element={requireProtectedAuth(
                      <PjpRouteAdapter
                        routeStage="landing"
                        outlets={outlets}
                        assignedPool={assignedOutletPool}
                        audits={audits}
                        livePjpDataset={livePjpDataset}
                        executive={user}
                        planograms={planograms}
                        isSyncingMatch={isSyncingMatch}
                        onRefreshMatch={() =>
                          syncPjpAndPlanograms(user?.name, user?.repId, audits, true)
                        }
                        isCustomRoute={isCustomPjpRoute}
                        onResetCustomRoute={handleResetCustomRoute}
                        onSaveCustomRoute={handleSaveCustomRoute}
                        onOutletDetailOpenChange={setIsPjpOutletDetailOpen}
                        onPlanogramsLoaded={setPlanograms}
                        onOpenAddModal={() => setIsAddOutletModalOpen(true)}
                      />
                    )}
                  />

                  <Route
                    path={ROUTES.PJP_ROUTE}
                    element={requireProtectedAuth(
                      <PjpRouteAdapter
                        routeStage="route"
                        outlets={outlets}
                        assignedPool={assignedOutletPool}
                        audits={audits}
                        livePjpDataset={livePjpDataset}
                        executive={user}
                        planograms={planograms}
                        isSyncingMatch={isSyncingMatch}
                        onRefreshMatch={() =>
                          syncPjpAndPlanograms(user?.name, user?.repId, audits, true)
                        }
                        isCustomRoute={isCustomPjpRoute}
                        onResetCustomRoute={handleResetCustomRoute}
                        onSaveCustomRoute={handleSaveCustomRoute}
                        onOutletDetailOpenChange={setIsPjpOutletDetailOpen}
                        onPlanogramsLoaded={setPlanograms}
                        onOpenAddModal={() => setIsAddOutletModalOpen(true)}
                      />
                    )}
                  />

                  <Route
                    path={ROUTES.OUTLETS}
                    element={requireProtectedAuth(
                      <OutletDirectoryModule
                        executiveName={user?.name || ''}
                        executiveRepId={user?.repId}
                        executiveRole={user?.role}
                        assignedOutlets={assignedOutletPool}
                        livePjpDataset={livePjpDataset}
                        audits={audits}
                        onRequestInfoCorrection={(prefill) =>
                          navigate(ROUTES.REQUESTS, {
                            state: { prefill: { ...prefill, nonce: Date.now() } }
                          })
                        }
                        onViewOutletAnalytics={(outlet) => {
                          setMapAnalyticsTarget({
                            id: outlet.code ? `sap-${outlet.code}` : outlet.id,
                            name: outlet.name,
                            area: outlet.branch,
                            nonce: Date.now()
                          });
                          navigate(
                            `${ROUTES.OVERVIEW}?outlet=${encodeURIComponent(
                              outlet.code ? `sap-${outlet.code}` : outlet.id
                            )}`
                          );
                        }}
                        onViewVisitLogs={(outletName) =>
                          navigate(`${ROUTES.VISITS}?q=${encodeURIComponent(outletName)}`)
                        }
                        onViewGallery={(outletName) =>
                          navigate(`${ROUTES.GALLERY}?outlet=${encodeURIComponent(outletName)}`)
                        }
                        onViewOnMap={(outlet) => {
                          setMapFocusTarget({
                            sapCode: outlet.code,
                            id: outlet.id,
                            name: outlet.name,
                            nonce: Date.now()
                          });
                          navigate(
                            `${ROUTES.GEOINTEL}?outlet=${encodeURIComponent(
                              outlet.code || outlet.id
                            )}`
                          );
                        }}
                        onBack={() => navigate(ROUTES.MORE)}
                      />
                    )}
                  />

                  <Route
                    path={ROUTES.OUTLET_DETAIL}
                    element={requireProtectedAuth(
                      <OutletDetailRoute
                        resolveRouteOutlet={resolveRouteOutlet}
                        audits={audits}
                        planograms={planograms}
                        outlets={outlets}
                        onFinishScreenChange={setIsFinishingOutlet}
                        onFinishOutlet={handleFinishOutletForRoute}
                      />
                    )}
                  />

                  <Route
                    path={ROUTES.OUTLET_AUDIT}
                    element={requireProtectedAuth(
                      <OutletAuditRoute
                        resolveRouteOutlet={resolveRouteOutlet}
                        audits={audits}
                        user={user}
                        onSaveAudit={handleSaveAuditForOutlet}
                      />
                    )}
                  />

                  <Route
                    path={ROUTES.VISITS}
                    element={requireProtectedAuth(
                      <VisitLogsRoute
                        user={user!}
                        assignedOutlets={assignedOutletPool}
                        audits={audits}
                        livePjpDataset={livePjpDataset}
                      />
                    )}
                  />

                  <Route
                    path={ROUTES.VISIT_DETAIL}
                    element={requireProtectedAuth(
                      <VisitLogsRoute
                        user={user!}
                        assignedOutlets={assignedOutletPool}
                        audits={audits}
                        livePjpDataset={livePjpDataset}
                      />
                    )}
                  />

                  <Route
                    path={ROUTES.GALLERY}
                    element={requireProtectedAuth(
                      <GalleryModule
                        executive={user!}
                        assignedOutlets={assignedOutletPool}
                        executivesList={livePjpDataset.executives}
                        audits={audits}
                        onOpenVisit={(visitId) => navigate(buildVisitDetailPath(visitId))}
                        onBack={() => navigate(ROUTES.MORE)}
                      />
                    )}
                  />

                  <Route
                    path={ROUTES.PLANOGRAMS}
                    element={requireProtectedAuth(
                      <PlanogramLibraryModule
                        executive={user!}
                        planograms={planograms}
                        assignedOutlets={assignedOutletPool}
                        livePjpDataset={livePjpDataset}
                        onPlanogramsChanged={() => {
                          void fetchActivePlanograms(true).then((livePlans) => {
                            setPlanograms(livePlans);
                          });
                        }}
                        onRequestPlanogramChange={(prefill) =>
                          navigate(ROUTES.REQUESTS, {
                            state: { prefill: { ...prefill, nonce: Date.now() } }
                          })
                        }
                        onBack={() => navigate(ROUTES.MORE)}
                      />
                    )}
                  />

                  <Route
                    path={ROUTES.CATALOGUE}
                    element={requireProtectedAuth(
                      <ProductCatalogueModule
                        assignedOutlets={assignedOutletPool}
                        onBack={() => navigate(ROUTES.MORE)}
                      />
                    )}
                  />

                  <Route
                    path={ROUTES.MORE}
                    element={requireProtectedAuth(
                      <MoreWorkspaceScreen
                        executive={user!}
                        assignedOutlets={assignedOutletPool}
                        planograms={planograms}
                        onPendingRequestsCountChange={setRequestsCount}
                      />
                    )}
                  />

                  <Route
                    path={ROUTES.REQUESTS}
                    element={requireProtectedAuth(
                      <RequestsRoute
                        user={user!}
                        assignedOutlets={assignedOutletPool}
                        requests={requests}
                        isLoadingRequests={isLoadingRequests}
                        syncError={requestsSyncError}
                        onRefresh={() => void loadFieldRequests({ force: true, flushFirst: true })}
                        onFlushQueue={handleFlushRequestsQueue}
                        onRequestCreated={handleRequestCreated}
                        onRequestUpdated={handleRequestUpdated}
                        onRequestDiscarded={handleRequestDiscarded}
                      />
                    )}
                  />

                  <Route
                    path={ROUTES.PERFORMANCE}
                    element={requireProtectedAuth(
                      <PerformancePortalScreen
                        executive={user!}
                        onBack={() => navigate(ROUTES.MORE)}
                      />
                    )}
                  />

                  <Route
                    path={ROUTES.SETTINGS}
                    element={requireProtectedAuth(
                      <SettingsModule
                        executive={user!}
                        onLogout={handleLogout}
                        onBack={() => navigate(ROUTES.MORE)}
                      />
                    )}
                  />

                  <Route
                    path={ROUTES.SUPPORT}
                    element={requireProtectedAuth(
                      <HelpSupportModule
                        executive={user!}
                        assignedOutlets={assignedOutletPool}
                        requests={requests}
                        onRequestCreated={handleRequestCreated}
                        onOpenRequests={() => navigate(ROUTES.REQUESTS)}
                        onBack={() => navigate(ROUTES.MORE)}
                      />
                    )}
                  />

                  <Route
                    path="*"
                    element={
                      user ? (
                        <RouteNotFoundScreen
                          onAction={() => navigate(ROUTES.GEOINTEL, { replace: true })}
                        />
                      ) : (
                        <Navigate to={ROUTES.LOGIN} replace />
                      )
                    }
                  />
                </Routes>
              </Suspense>
              </RouteErrorBoundary>
            )}
          </main>
        </div>

        {/* Mobile Bottom Navigation Bar */}
        <AnimatePresence initial={false}>
          {isAuthenticated && !hideMobileBottomNav && (
            <MobileBottomNav
              key="mobile-bottom-nav"
              activeTab={activeTab}
              onSelectTab={handleSelectTab}
              requestsCount={requestsCount}
            />
          )}
        </AnimatePresence>

        {/* Add Ad-Hoc Store Modal */}
        <AddOutletModal
          isOpen={isAddOutletModalOpen}
          onClose={() => setIsAddOutletModalOpen(false)}
          onAdd={handleAddNewOutlet}
          currentCount={outlets.length}
          existingOutlets={outlets}
          executiveName={user?.name || ''}
          executiveRole={user?.role || ''}
          liveMasterOutlets={liveMasterOutlets}
          planograms={planograms}
        />
      </div>
    </div>
  );
}
