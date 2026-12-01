/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { AnimatePresence } from 'motion/react';
import { LogOut, Sun, Moon } from 'lucide-react';
import { UserProfile, ScreenType, Outlet, CategoryType, CategoryAuditRecord, PlanogramRecord } from './types';
import { INITIAL_OUTLETS, getInitialOutletsForExecutive, MasterOutletOption } from './constants';
import { useTheme } from './ThemeContext';
import { LoginScreen } from './components/LoginScreen';
import { PJPScreen } from './components/PJPScreen';
import { OutletOverview } from './components/OutletOverview';
import { CameraWorkflowScreen } from './components/CameraWorkflowScreen';
import { DashboardScreen } from './components/DashboardScreen';
import { AddOutletModal } from './components/AddOutletModal';
import { DesktopSidebar, MobileBottomNav, AppTab } from './components/NavigationShell';
import { MoreWorkspaceScreen } from './components/more/MoreWorkspaceScreen';
import { HomeAnalyticsScreen } from './components/HomeAnalyticsScreen';
import { MobileMapScreen } from './components/map/MobileMapScreen';
import { getDohaDateKey, getDohaClockShort } from './utils/dohaTime';
import {
  apiFetch,
  logoutServerSession,
  setOnUnauthorizedHandler,
  verifyServerSession
} from './utils/authSession';
import { fetchActivePlanograms, getCachedActivePlanograms } from './services/planogramService';
import { fetchFieldRequests, getCachedFieldRequests } from './services/requestsService';
import {
  LivePjpDataset,
  fetchLivePjpData,
  getCachedLivePjpData,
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

/**
 * Strip heavy base64 image strings before saving to localStorage to prevent QuotaExceededError.
 * Full images remain preserved in React memory state and are transmitted to the backend proxy & Google Sheet.
 */
function sanitizeAuditsForStorage(auditsRecord: Record<string, CategoryAuditRecord>): Record<string, CategoryAuditRecord> {
  const sanitized: Record<string, CategoryAuditRecord> = {};
  for (const [key, record] of Object.entries(auditsRecord)) {
    sanitized[key] = {
      ...record,
      photoDataUrl: record.photoDataUrl && record.photoDataUrl.startsWith('data:') && record.photoDataUrl.length > 500 ? '' : record.photoDataUrl,
      annotatedPhotoUrl: record.annotatedPhotoUrl && record.annotatedPhotoUrl.startsWith('data:') && record.annotatedPhotoUrl.length > 500 ? '' : record.annotatedPhotoUrl,
      annotatedImage: record.annotatedImage && record.annotatedImage.startsWith('data:') && record.annotatedImage.length > 500 ? '' : record.annotatedImage,
    };
  }
  return sanitized;
}

/**
 * Safely writes to localStorage, catching QuotaExceededError and freeing stale cache if needed.
 */
function safeSetLocalStorage(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch (err: any) {
    console.warn(`[Storage] Quota protection caught for "${key}":`, err?.message);
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && (k.startsWith('mta_audits') && k !== key)) {
          localStorage.removeItem(k);
        }
      }
      localStorage.setItem(key, value);
    } catch {
      // Graceful fallback: do not throw or crash application UI
    }
  }
}

// Initial storage self-healing to clear any pre-existing bloated keys from previous sessions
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

    const cachedPjp = getCachedLivePjpData();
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
    if (savedTodayRoute && hasLiveCache) {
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
      restoredOutlets = getInitialOutletsForExecutive(verifiedUser.name);
    }

    return {
      outlets: restoredOutlets,
      audits: parsedAudits,
      isCustomPjpRoute: Boolean(savedTodayRoute),
      customRouteDate: savedTodayRoute?.date || null
    };
  } catch {
    return {
      outlets: getInitialOutletsForExecutive(verifiedUser.name),
      audits: {},
      isCustomPjpRoute: false,
      customRouteDate: null
    };
  }
}

export default function App() {
  const { isDark, toggleTheme } = useTheme();

  const [isCheckingSession, setIsCheckingSession] = useState<boolean>(true);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [outlets, setOutlets] = useState<Outlet[]>(INITIAL_OUTLETS);
  const [audits, setAudits] = useState<Record<string, CategoryAuditRecord>>({});
  const [currentScreen, setCurrentScreen] = useState<ScreenType>('LOGIN');
  const [activeTab, setActiveTab] = useState<AppTab>('map');
  const [outletOriginTab, setOutletOriginTab] = useState<'map' | 'pjp'>('map');
  const [isFinishingOutlet, setIsFinishingOutlet] = useState<boolean>(false);
  const [isMobileMapSheetOpen, setIsMobileMapSheetOpen] = useState<boolean>(false);
  const [isPjpOutletDetailOpen, setIsPjpOutletDetailOpen] = useState<boolean>(false);
  const [isMapsQuotaExceeded, setIsMapsQuotaExceeded] = useState<boolean>(false);

  useEffect(() => {
    const handleQuotaExceeded = () => setIsMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handleQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', handleQuotaExceeded);
  }, []);

  const [selectedOutlet, setSelectedOutlet] = useState<Outlet | null>(() => {
    try {
      const savedId = localStorage.getItem('mta_selected_outlet_id');
      if (savedId) {
        const found = outlets.find((o) => o.id === savedId);
        return found || null;
      }
      return null;
    } catch {
      return null;
    }
  });

  const [selectedCategory, setSelectedCategory] = useState<CategoryType | null>(() => {
    return (localStorage.getItem('mta_selected_category') as CategoryType) || null;
  });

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
  const [requestsCount, setRequestsCount] = useState<number>(
    () => getCachedFieldRequests().filter((r) => r.status === 'Pending').length
  );
  const [pjpRequestedFilter, setPjpRequestedFilter] = useState<{
    value: 'ALL' | 'PENDING' | 'PLANOGRAM' | 'DONE';
    nonce: number;
  } | null>(null);
  const [planograms, setPlanograms] = useState<PlanogramRecord[]>(() => getCachedActivePlanograms());
  const [livePjpDataset, setLivePjpDataset] = useState<LivePjpDataset>(() => getCachedLivePjpData());
  const [liveMasterOutlets, setLiveMasterOutlets] = useState<MasterOutletOption[]>(
    () => getCachedLivePjpData().masterOutlets
  );
  const [livePjpVisits, setLivePjpVisits] = useState<PjpVisitRow[]>(
    () => getCachedLivePjpData().visits
  );
  const [isSyncingMatch, setIsSyncingMatch] = useState<boolean>(false);
  const [isCustomPjpRoute, setIsCustomPjpRoute] = useState<boolean>(false);
  const [customRouteDate, setCustomRouteDate] = useState<string | null>(null);

  useEffect(() => {
    setOnUnauthorizedHandler(() => {
      setUser(null);
      setSelectedOutlet(null);
      setSelectedCategory(null);
      setIsFinishingOutlet(false);
      setIsMobileMapSheetOpen(false);
      setIsPjpOutletDetailOpen(false);
      setCurrentScreen('LOGIN');
    });
    return () => setOnUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    let active = true;
    // Remove legacy unsigned client user storage so client localStorage can never assert identity/roles
    try {
      localStorage.removeItem('mta_user');
    } catch {}

    verifyServerSession()
      .then((res) => {
        if (!active) return;
        if (res.authenticated && res.profile) {
          const restored = restoreWorkspaceForVerifiedUser(res.profile);
          setUser(res.profile);
          setOutlets(restored.outlets);
          setAudits(restored.audits);
          setIsCustomPjpRoute(restored.isCustomPjpRoute);
          setCustomRouteDate(restored.customRouteDate);
          setCurrentScreen('PJP');
          syncPjpAndPlanograms(res.profile.name, res.profile.repId, restored.audits, false);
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
    if (!user) return;
    let active = true;
    fetchFieldRequests()
      .then((res) => {
        if (!active) return;
        setRequestsCount(res.requests.filter((r) => r.status === 'Pending').length);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [user?.repId]);

  const syncPjpAndPlanograms = async (
    execName?: string,
    execRepId?: string,
    auditsSnapshot?: Record<string, CategoryAuditRecord>,
    forceReconcileCustom: boolean = false
  ) => {
    setIsSyncingMatch(true);
    try {
      const [livePlans, livePjp] = await Promise.all([
        fetchActivePlanograms(true),
        fetchLivePjpData(true)
      ]);
      if (livePlans.length > 0) setPlanograms(livePlans);
      setLivePjpDataset(livePjp);
      if (livePjp.masterOutlets.length > 0) setLiveMasterOutlets(livePjp.masterOutlets);
      if (livePjp.visits.length > 0) setLivePjpVisits(livePjp.visits);

      if (execName) {
        const activeAudits = auditsSnapshot || audits;
        const savedToday = !forceReconcileCustom
          ? loadTodayCustomPjpRoute(user?.username)
          : null;

        if (forceReconcileCustom || !savedToday) {
          setIsCustomPjpRoute(false);
          setCustomRouteDate(null);
          if (forceReconcileCustom) {
            clearTodayCustomPjpRoute(user?.username);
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

  const lastSavedOutletsJsonRef = useRef<string>('');
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const serialized = JSON.stringify(outlets);
      if (serialized === lastSavedOutletsJsonRef.current) return;
      lastSavedOutletsJsonRef.current = serialized;
      if (user?.username) {
        safeSetLocalStorage(`mta_outlets_${user.username}`, serialized);
      }
      safeSetLocalStorage('mta_outlets', serialized);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [outlets, user?.username]);

  const lastSavedAuditsJsonRef = useRef<string>('');
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const sanitized = sanitizeAuditsForStorage(audits);
      const serialized = JSON.stringify(sanitized);
      if (serialized === lastSavedAuditsJsonRef.current) return;
      lastSavedAuditsJsonRef.current = serialized;
      if (user?.username) {
        safeSetLocalStorage(`mta_audits_${user.username}`, serialized);
      }
      safeSetLocalStorage('mta_audits', serialized);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [audits, user?.username]);

  useEffect(() => {
    if (selectedOutlet) {
      safeSetLocalStorage('mta_selected_outlet_id', selectedOutlet.id);
    } else {
      try {
        localStorage.removeItem('mta_selected_outlet_id');
      } catch {}
    }
  }, [selectedOutlet]);

  useEffect(() => {
    if (selectedCategory) {
      safeSetLocalStorage('mta_selected_category', selectedCategory);
    } else {
      try {
        localStorage.removeItem('mta_selected_category');
      } catch {}
    }
  }, [selectedCategory]);

  const handleLogin = (userProfile: UserProfile) => {
    setUser(userProfile);
    try {
      localStorage.removeItem('mta_user');
    } catch {}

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

    try {
      const cachedPjp = getCachedLivePjpData();
      const savedUserOutlets = localStorage.getItem(userOutletsKey);
      const parsedSaved: Outlet[] = savedUserOutlets ? JSON.parse(savedUserOutlets) : [];
      const savedTodayRoute = loadTodayCustomPjpRoute(userProfile.username);
      const hasLiveCache =
        (cachedPjp.scheduleRows?.length || 0) > 0 || (cachedPjp.visits?.length || 0) > 0;

      if (savedTodayRoute && hasLiveCache) {
        setIsCustomPjpRoute(true);
        setCustomRouteDate(savedTodayRoute.date);
        const reconciled = reconcileOutletsWithLivePjp(
          Array.isArray(parsedSaved) ? parsedSaved : [],
          userProfile.name,
          cachedPjp,
          userProfile.repId,
          parsedAudits
        );
        const ordered = applySavedRouteOrder(reconciled, savedTodayRoute.orderedIds);
        setOutlets(ordered);
        safeSetLocalStorage(userOutletsKey, JSON.stringify(ordered));
      } else if (savedTodayRoute && Array.isArray(parsedSaved) && parsedSaved.length > 0) {
        setIsCustomPjpRoute(true);
        setCustomRouteDate(savedTodayRoute.date);
        setOutlets(applySavedRouteOrder(parsedSaved, savedTodayRoute.orderedIds));
      } else if (hasLiveCache) {
        setIsCustomPjpRoute(false);
        setCustomRouteDate(null);
        const reconciled = reconcileOutletsWithLivePjp(
          Array.isArray(parsedSaved) ? parsedSaved : [],
          userProfile.name,
          cachedPjp,
          userProfile.repId,
          parsedAudits
        );
        setOutlets(reconciled);
        safeSetLocalStorage(userOutletsKey, JSON.stringify(reconciled));
      } else if (
        Array.isArray(parsedSaved) &&
        parsedSaved.some((o) => o.id.startsWith('out-sap-') || o.isUnmapped)
      ) {
        setIsCustomPjpRoute(false);
        setCustomRouteDate(null);
        setOutlets(parsedSaved);
      } else {
        setIsCustomPjpRoute(false);
        setCustomRouteDate(null);
        setOutlets(getInitialOutletsForExecutive(userProfile.name));
      }
    } catch {
      setIsCustomPjpRoute(false);
      setCustomRouteDate(null);
      setOutlets(getInitialOutletsForExecutive(userProfile.name));
    }

    setSelectedOutlet(null);
    setSelectedCategory(null);
    setIsFinishingOutlet(false);
    setOutletOriginTab('map');
    setActiveTab('map');
    setCurrentScreen('PJP');

    syncPjpAndPlanograms(userProfile.name, userProfile.repId, parsedAudits, false);
  };

  const handleLogout = useCallback(() => {
    void logoutServerSession();
    setUser(null);
    setSelectedOutlet(null);
    setSelectedCategory(null);
    setIsFinishingOutlet(false);
    setIsMobileMapSheetOpen(false);
    setIsPjpOutletDetailOpen(false);
    setCurrentScreen('LOGIN');
  }, []);

  const handleSelectTab = useCallback((tab: AppTab) => {
    setActiveTab(tab);
    setIsFinishingOutlet(false);
    setIsMobileMapSheetOpen(false);
    setIsPjpOutletDetailOpen(false);
    setSelectedCategory(null);
    if (tab === 'pjp') {
      setPjpRequestedFilter(null);
    }

    if (tab === 'today') {
      setSelectedOutlet(null);
      setCurrentScreen('DASHBOARD');
    } else if (tab === 'pjp') {
      setSelectedOutlet(null);
      setCurrentScreen('PJP');
    } else {
      setSelectedOutlet(null);
      setCurrentScreen('PJP');
    }
  }, []);

  const navigateToPendingPjp = useCallback(() => {
    setPjpRequestedFilter({ value: 'PENDING', nonce: Date.now() });
    setActiveTab('pjp');
    setIsFinishingOutlet(false);
    setIsMobileMapSheetOpen(false);
    setIsPjpOutletDetailOpen(false);
    setSelectedCategory(null);
    setSelectedOutlet(null);
    setCurrentScreen('PJP');
  }, []);

  const handleSaveAudit = (record: CategoryAuditRecord, deferExit: boolean = false) => {
    if (!selectedOutlet || !selectedCategory) return;

    const auditKey = `${selectedOutlet.id}_${selectedCategory}`;
    setAudits((prev) => ({
      ...prev,
      [auditKey]: record
    }));

    const updatedSelectedProgress = {
      ...selectedOutlet.progress,
      [selectedCategory]: 'Completed' as const
    };
    const allSelectedCompleted = Object.values(updatedSelectedProgress).every(
      (st) => st === 'Completed'
    );
    const nextSelectedOutlet: Outlet = {
      ...selectedOutlet,
      progress: updatedSelectedProgress,
      status: allSelectedCompleted ? 'Completed' : 'In Progress'
    };
    setSelectedOutlet(nextSelectedOutlet);

    setOutlets((prev) =>
      prev.map((o) => (o.id === selectedOutlet.id ? nextSelectedOutlet : o))
    );

    if (!deferExit) {
      setCurrentScreen('OUTLET_OVERVIEW');
    }
  };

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
    safeSetLocalStorage('mta_outlets', JSON.stringify(nextOutlets));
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
      : INITIAL_OUTLETS;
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
    setSelectedOutlet(null);
    setSelectedCategory(null);
    setIsFinishingOutlet(false);
    setIsMobileMapSheetOpen(false);
    setIsPjpOutletDetailOpen(false);
    setActiveTab('pjp');
    setCurrentScreen('PJP');
  };

  const assignedOutletPool = useMemo(
    () =>
      user
        ? buildExecutiveOutletsFromLivePjp(user.name, livePjpDataset, user.repId, audits)
        : outlets,
    [user, livePjpDataset, outlets, audits]
  );

  const isAuthenticated = Boolean(user) && currentScreen !== 'LOGIN';
  const isOutletFocused =
    currentScreen === 'OUTLET_OVERVIEW' ||
    currentScreen === 'CAMERA_WORKFLOW' ||
    isFinishingOutlet ||
    isPjpOutletDetailOpen;
  const hideDesktopSidebar = isOutletFocused;
  const hideMobileBottomNav = isOutletFocused || (activeTab === 'map' && isMobileMapSheetOpen);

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
        {/* Compact Mobile Top Header (Hidden on Desktop/Tablet, Active Audits/Outlet views, Map, Overview, PJP Route, and More) */}
        {isAuthenticated && !isOutletFocused && activeTab !== 'map' && activeTab !== 'pjp' && activeTab !== 'home' && activeTab !== 'more' && (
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
          {isCheckingSession && (
            <div className="flex-1 flex flex-col items-center justify-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-[#0066FF] text-white font-extrabold text-xs flex items-center justify-center shadow-lg">
                QFI
              </div>
              <p className="text-xs font-semibold text-[var(--text-secondary)]">
                Verifying secure session…
              </p>
            </div>
          )}

          {!isCheckingSession && currentScreen === 'LOGIN' && <LoginScreen onLogin={handleLogin} />}

          {isAuthenticated && currentScreen === 'CAMERA_WORKFLOW' && selectedOutlet && selectedCategory && (
            <CameraWorkflowScreen
              key={`${selectedOutlet.id}_${selectedCategory}`}
              outlet={selectedOutlet}
              category={selectedCategory}
              existingAudit={audits[`${selectedOutlet.id}_${selectedCategory}`]}
              onSaveAudit={handleSaveAudit}
              onBack={() => setCurrentScreen('OUTLET_OVERVIEW')}
              onSelectNextCategory={(nextCategory) => setSelectedCategory(nextCategory)}
              userProfile={user || undefined}
            />
          )}

          {isAuthenticated && currentScreen === 'OUTLET_OVERVIEW' && selectedOutlet && (
            <OutletOverview
              outlet={selectedOutlet}
              audits={audits}
              planograms={planograms}
              isLastPendingOutlet={
                outlets.filter(
                  (o) => o.id !== selectedOutlet.id && o.status !== 'Completed'
                ).length === 0
              }
              onFinishScreenChange={setIsFinishingOutlet}
              onBack={() => {
                setIsFinishingOutlet(false);
                setSelectedOutlet(null);
                setActiveTab(outletOriginTab);
                setCurrentScreen('PJP');
              }}
              onSelectCategory={(category) => {
                setSelectedCategory(category);
                setCurrentScreen('CAMERA_WORKFLOW');
              }}
              onFinishOutlet={(confidence) => {
                setIsFinishingOutlet(false);
                setOutlets((prev) =>
                  prev.map((o) =>
                    o.id === selectedOutlet.id
                      ? { ...o, status: 'Completed', dataConfidence: confidence }
                      : o
                  )
                );
                const dohaToday = getDohaDateKey();
                const visitId = selectedOutlet.visitId || `visit_${selectedOutlet.id}_${dohaToday}`;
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
                        start_time: '09:00',
                        end_time: getDohaClockShort(),
                        rep: user?.name || 'Safwan Asif',
                        outlet: selectedOutlet.name,
                        gps_lat: null,
                        gps_lng: null,
                        data_confidence: confidence,
                        categories_completed: 'Flour, Edible Oil, Pasta',
                        app_version: '2.0.0'
                      },
                      tables: {}
                    }
                  })
                }).catch(() => {});
              }}
            />
          )}

          {isAuthenticated && currentScreen !== 'CAMERA_WORKFLOW' && currentScreen !== 'OUTLET_OVERVIEW' && (
            <>
              {activeTab === 'home' && (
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

              {activeTab === 'map' && (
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
                    const flourDone =
                      mapOutlet.visitStatus === 'completed' ||
                      Boolean(audits[`${fallbackId}_Flour`] || (mapSap && audits[`${mapSap}_Flour`]));
                    const oilDone =
                      mapOutlet.visitStatus === 'completed' ||
                      Boolean(audits[`${fallbackId}_Edible Oil`] || (mapSap && audits[`${mapSap}_Edible Oil`]));
                    const pastaDone =
                      mapOutlet.visitStatus === 'completed' ||
                      Boolean(audits[`${fallbackId}_Pasta`] || (mapSap && audits[`${mapSap}_Pasta`]));

                    const progress = {
                      Flour: (flourDone ? 'Completed' : 'Not Started') as 'Completed' | 'Not Started',
                      'Edible Oil': (oilDone ? 'Completed' : 'Not Started') as 'Completed' | 'Not Started',
                      Pasta: (pastaDone ? 'Completed' : 'Not Started') as 'Completed' | 'Not Started'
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

                    setOutletOriginTab('map');
                    setSelectedOutlet(targetOutlet);
                    setCurrentScreen('OUTLET_OVERVIEW');
                  }}
                  onMoreDetails={(outletId, mapOutlet) => {
                    setMapAnalyticsTarget({
                      id: mapOutlet.sapCode ? `sap-${mapOutlet.sapCode}` : outletId,
                      name: mapOutlet.name,
                      area: mapOutlet.area,
                      nonce: Date.now()
                    });
                    setActiveTab('home');
                    setCurrentScreen('DASHBOARD');
                  }}
                  onNavigateTab={(tab) => handleSelectTab(tab)}
                  onOutletSheetOpenChange={setIsMobileMapSheetOpen}
                  onLogout={handleLogout}
                  focusedOutletRequest={mapFocusTarget}
                />
              )}

              {activeTab === 'more' && user && (
                <MoreWorkspaceScreen
                  executive={user}
                  assignedOutlets={assignedOutletPool}
                  audits={audits}
                  livePjpDataset={livePjpDataset}
                  planograms={planograms}
                  onOpenOutletInAnalytics={(outlet) => {
                    setMapAnalyticsTarget({
                      id: outlet.code ? `sap-${outlet.code}` : outlet.id,
                      name: outlet.name,
                      area: outlet.branch,
                      nonce: Date.now()
                    });
                    setActiveTab('home');
                    setCurrentScreen('DASHBOARD');
                  }}
                  onOpenOutletOnMap={(outlet) => {
                    setMapFocusTarget({
                      sapCode: outlet.code,
                      id: outlet.id,
                      name: outlet.name,
                      nonce: Date.now()
                    });
                    setActiveTab('map');
                    setCurrentScreen('PJP');
                  }}
                  onPendingRequestsCountChange={setRequestsCount}
                  onLogout={handleLogout}
                />
              )}

              {activeTab === 'pjp' && (
                <PJPScreen
                  outlets={outlets}
                  assignedPool={assignedOutletPool}
                  audits={audits}
                  livePjpDataset={livePjpDataset}
                  executive={user}
                  planograms={planograms}
                  isSyncingMatch={isSyncingMatch}
                  onRefreshMatch={() => syncPjpAndPlanograms(user?.name, user?.repId, audits, true)}
                  requestedFilter={pjpRequestedFilter}
                  isCustomRoute={isCustomPjpRoute}
                  onResetCustomRoute={handleResetCustomRoute}
                  onSaveCustomRoute={handleSaveCustomRoute}
                  onBackToGeoIntel={() => handleSelectTab('map')}
                  onViewDailySummary={() => handleSelectTab('today')}
                  onOutletDetailOpenChange={setIsPjpOutletDetailOpen}
                  onSelectOutlet={(outlet) => {
                    setOutletOriginTab('pjp');
                    setSelectedOutlet(outlet);
                    setCurrentScreen('OUTLET_OVERVIEW');
                    fetchActivePlanograms(true)
                      .then((list) => {
                        if (list.length > 0) setPlanograms(list);
                      })
                      .catch(() => {});
                  }}
                  onOpenAddModal={() => setIsAddOutletModalOpen(true)}
                />
              )}

              {activeTab === 'today' && (
                <DashboardScreen
                  outlets={outlets}
                  audits={audits}
                  executive={user}
                  onBack={navigateToPendingPjp}
                  onNavigateToPendingPjp={navigateToPendingPjp}
                  onResetData={handleResetData}
                />
              )}
            </>
          )}
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar (hidden smoothly when an outlet is opened, during active audits, & login) */}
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
        executiveName={user?.name || 'Safwan Asif'}
        liveMasterOutlets={liveMasterOutlets}
        planograms={planograms}
      />
      </div>
    </div>
  );
}
