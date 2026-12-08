import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  MapPin,
  ArrowRight,
  Eye,
  ChevronLeft,
  ChevronRight,
  Sparkles,
  RotateCcw,
  Plus,
  Navigation
} from 'lucide-react';
import {
  CategoryAuditRecord,
  Outlet,
  PlanogramRecord,
  UserProfile
} from '../types';
import { useTheme } from '../ThemeContext';
import { useAuditPersistence } from '../context/AuditPersistenceContext';
import {
  LivePjpDataset,
  OLD_DOHA_PORT_FALLBACK,
  OptimizedPjpRouteResult,
  OptimizedRouteLeg,
  derivePjpScheduleLifecycle,
  getCachedLivePjpData,
  loadTodayBaselinePjpRoute,
  loadTodayCustomPjpRoute,
  optimizePjpRouteWithGoogleMaps,
  resolveOutletCoordinates,
  saveTodayBaselinePjpRoute,
  saveTodayCustomPjpRoute
} from '../services/pjpService';
import { PjpGoogleMap, PjpMapOutletItem } from './PjpGoogleMap';
import { PjpLandingView } from './pjp/PjpLandingView';
import { PjpListView } from './pjp/PjpListView';
import { PjpMapView } from './pjp/PjpMapView';
import { SegmentedPillSwitch } from './pjp/PjpPrimitives';
import { PreVisitOutletDetailsView } from './pjp/PreVisitOutletDetailsView';

type PjpStage = 'landing' | 'route' | 'details';
type PjpViewMode = 'list' | 'map';

interface PJPScreenProps {
  outlets: Outlet[];
  assignedPool?: Outlet[];
  audits?: Record<string, CategoryAuditRecord>;
  livePjpDataset?: LivePjpDataset;
  onSelectOutlet: (outlet: Outlet) => void;
  onOpenAddModal: () => void;
  isCustomRoute?: boolean;
  onResetCustomRoute?: () => void;
  onSaveCustomRoute?: (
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
  onBackToGeoIntel?: () => void;
  onViewDailySummary?: () => void;
  onOutletDetailOpenChange?: (isOpen: boolean) => void;
  executive?: UserProfile | null;
  planograms?: PlanogramRecord[];
  isSyncingMatch?: boolean;
  onRefreshMatch?: () => void;
  requestedFilter?: {
    value: 'ALL' | 'PENDING' | 'PLANOGRAM' | 'DONE';
    nonce: number;
  } | null;
  routeStage?: 'landing' | 'route';
  routeId?: string;
  onStartRoute?: () => void;
  onBackToLanding?: () => void;
}

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function estimateRoadSequenceMetrics(
  origin: { lat: number; lng: number },
  orderedList: Outlet[],
  coordsById: Record<string, { lat: number; lng: number }>
): {
  legs: OptimizedRouteLeg[];
  totalDistanceMeters: number;
  totalDurationSeconds: number;
} {
  const legs: OptimizedRouteLeg[] = [];
  let prevId = 'origin';
  let prevLat = origin.lat;
  let prevLng = origin.lng;
  let totalDistanceMeters = 0;
  let totalDurationSeconds = 0;

  orderedList.forEach((o, idx) => {
    const c = coordsById[o.id] || resolveOutletCoordinates(o, idx);
    const roadDist = Math.round(haversineMeters(prevLat, prevLng, c.lat, c.lng) * 1.28);
    const roadSec = orderedList.length > 0 ? Math.max(120, Math.round(roadDist / 7.8 + 90)) : 0;
    legs.push({
      fromId: prevId,
      toId: o.id,
      distanceMeters: roadDist,
      durationSeconds: roadSec
    });
    totalDistanceMeters += roadDist;
    totalDurationSeconds += roadSec;
    prevId = o.id;
    prevLat = c.lat;
    prevLng = c.lng;
  });

  return { legs, totalDistanceMeters, totalDurationSeconds };
}

function nearestNeighborOrder(
  origin: { lat: number; lng: number },
  list: Outlet[],
  coordsById: Record<string, { lat: number; lng: number }>
): Outlet[] {
  const remaining = [...list];
  const result: Outlet[] = [];
  let curLat = origin.lat;
  let curLng = origin.lng;

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const c = coordsById[remaining[i].id] || resolveOutletCoordinates(remaining[i], i);
      const d = haversineMeters(curLat, curLng, c.lat, c.lng);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    const [chosen] = remaining.splice(bestIdx, 1);
    result.push(chosen);
    const chosenCoords = coordsById[chosen.id] || resolveOutletCoordinates(chosen, 0);
    curLat = chosenCoords.lat;
    curLng = chosenCoords.lng;
  }

  return result;
}

function pickInitialOutletId(list: Outlet[]): string | null {
  const firstPending = list.find(
    (o) => !Object.values(o.progress).every((s) => s === 'Completed')
  );
  return firstPending?.id || list[0]?.id || null;
}

function resolveStartOrigin(): Promise<{
  lat: number;
  lng: number;
  source: 'gps' | 'old_doha_port';
}> {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      resolve({
        lat: OLD_DOHA_PORT_FALLBACK.lat,
        lng: OLD_DOHA_PORT_FALLBACK.lng,
        source: 'old_doha_port'
      });
      return;
    }

    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve({
          lat: OLD_DOHA_PORT_FALLBACK.lat,
          lng: OLD_DOHA_PORT_FALLBACK.lng,
          source: 'old_doha_port'
        });
      }
    }, 3500);

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        const { latitude, longitude } = pos.coords;
        if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
          resolve({ lat: latitude, lng: longitude, source: 'gps' });
        } else {
          resolve({
            lat: OLD_DOHA_PORT_FALLBACK.lat,
            lng: OLD_DOHA_PORT_FALLBACK.lng,
            source: 'old_doha_port'
          });
        }
      },
      () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve({
          lat: OLD_DOHA_PORT_FALLBACK.lat,
          lng: OLD_DOHA_PORT_FALLBACK.lng,
          source: 'old_doha_port'
        });
      },
      { enableHighAccuracy: false, timeout: 3200, maximumAge: 60000 }
    );
  });
}

function formatKm(meters?: number): string {
  if (!meters || meters <= 0) return '—';
  return `${(meters / 1000).toFixed(1)} km`;
}

function formatMins(seconds?: number): string {
  if (!seconds || seconds <= 0) return '';
  const mins = Math.max(1, Math.round(seconds / 60));
  if (mins < 60) return `${mins} min`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
}

const VIEW_MODE_KEY = 'mta_pjp_view_mode_v2';

export const PJPScreen: React.FC<PJPScreenProps> = ({
  outlets,
  assignedPool,
  audits = {},
  livePjpDataset,
  onSelectOutlet,
  onOpenAddModal,
  isCustomRoute = false,
  onResetCustomRoute,
  onSaveCustomRoute,
  onViewDailySummary,
  onOutletDetailOpenChange,
  executive,
  planograms = [],
  isSyncingMatch = false,
  onRefreshMatch,
  requestedFilter,
  routeStage,
  routeId: _routeId,
  onStartRoute,
  onBackToLanding
}) => {
  const { isDark } = useTheme();
  const persistence = useAuditPersistence();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlStopId = (searchParams.get('stop') || '').trim();
  const urlViewParam = searchParams.get('view');
  const urlFilterParam = (searchParams.get('filter') || '').toUpperCase();

  const [stage, setStage] = useState<PjpStage>(() => {
    if (routeStage === 'route') {
      return urlStopId ? 'details' : 'route';
    }
    if (routeStage === 'landing') {
      return urlStopId ? 'details' : 'landing';
    }
    return requestedFilter?.value === 'PENDING' || urlFilterParam === 'PENDING' ? 'route' : 'landing';
  });
  const [viewMode, setViewMode] = useState<PjpViewMode>(() => {
    if (urlViewParam === 'list' || urlViewParam === 'map') return urlViewParam;
    try {
      const saved = localStorage.getItem(VIEW_MODE_KEY);
      if (saved === 'list' || saved === 'map') return saved;
    } catch {}
    return 'list';
  });

  useEffect(() => {
    if (!routeStage) return;
    if (urlStopId) {
      setStage('details');
    } else {
      setStage(routeStage);
    }
  }, [routeStage, urlStopId]);

  const handleChangeViewMode = useCallback(
    (mode: PjpViewMode) => {
      setViewMode((prev) => (prev === mode ? prev : mode));
      try {
        localStorage.setItem(VIEW_MODE_KEY, mode);
      } catch {}
      const currentView = searchParams.get('view');
      const needsParamUpdate =
        mode === 'list' ? currentView !== null : currentView !== mode;
      if (needsParamUpdate) {
        setSearchParams(
          (prev) => {
            const next = new URLSearchParams(prev);
            if (mode === 'list') next.delete('view');
            else next.set('view', mode);
            return next;
          },
          { replace: true }
        );
      }
    },
    [searchParams, setSearchParams]
  );

  useEffect(() => {
    if (urlViewParam === 'list' || urlViewParam === 'map') {
      setViewMode((prev) => (prev === urlViewParam ? prev : urlViewParam));
    }
  }, [urlViewParam]);

  const lastAppliedFilterKeyRef = useRef<string | null>(null);
  const requestedFilterValue = requestedFilter?.value || null;
  const requestedFilterNonce = requestedFilter?.nonce ?? 0;

  useEffect(() => {
    if (requestedFilterValue !== 'PENDING') {
      lastAppliedFilterKeyRef.current = null;
      return;
    }
    const key = `${requestedFilterValue}:${requestedFilterNonce}`;
    if (lastAppliedFilterKeyRef.current === key) return;
    lastAppliedFilterKeyRef.current = key;
    setStage((prev) => (prev === 'route' ? prev : 'route'));
    handleChangeViewMode('list');
  }, [requestedFilterValue, requestedFilterNonce, handleChangeViewMode]);

  const [savedToast, setSavedToast] = useState<string | null>(null);
  const [isOptimizing, setIsOptimizing] = useState<boolean>(false);
  const [isFetchingBaselineRoute, setIsFetchingBaselineRoute] = useState<boolean>(false);
  const [routeNotice, setRouteNotice] = useState<string | null>(null);
  const [optimizedRoute, setOptimizedRoute] = useState<OptimizedPjpRouteResult | null>(null);
  const [resolvedOrigin, setResolvedOrigin] = useState<{
    lat: number;
    lng: number;
    source: 'gps' | 'old_doha_port';
  }>({
    lat: OLD_DOHA_PORT_FALLBACK.lat,
    lng: OLD_DOHA_PORT_FALLBACK.lng,
    source: 'old_doha_port'
  });

  const toastTimerRef = useRef<number | null>(null);
  const attemptedBaselineSigRef = useRef<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setSavedToast(msg);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setSavedToast(null), 4500);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const fixedOutlets = useMemo(() => {
    const pool = assignedPool && assignedPool.length > 0 ? assignedPool : outlets;
    if (!isCustomRoute || outlets.length === 0) {
      return pool;
    }
    const poolById = new Map<string, Outlet>();
    pool.forEach((o) => poolById.set(o.id, o));
    const ordered: Outlet[] = [];
    const seen = new Set<string>();

    outlets.forEach((o) => {
      const fresh = poolById.get(o.id) || o;
      if (!seen.has(fresh.id)) {
        seen.add(fresh.id);
        ordered.push(fresh);
      }
    });
    pool.forEach((o) => {
      if (!seen.has(o.id)) {
        seen.add(o.id);
        ordered.push(o);
      }
    });
    return ordered;
  }, [outlets, assignedPool, isCustomRoute]);

  const [routeIds, setRouteIds] = useState<string[]>(() => fixedOutlets.map((o) => o.id));
  const [activeDetailOutletId, setActiveDetailOutletId] = useState<string | null>(
    () => urlStopId || pickInitialOutletId(fixedOutlets)
  );

  useEffect(() => {
    if (urlStopId) {
      setActiveDetailOutletId((prev) => (prev === urlStopId ? prev : urlStopId));
    }
  }, [urlStopId]);

  const fixedSignature = useMemo(() => fixedOutlets.map((o) => o.id).join('|'), [fixedOutlets]);
  useEffect(() => {
    setRouteIds(fixedOutlets.map((o) => o.id));
  }, [fixedSignature, isCustomRoute]);

  // Hydrate saved custom route (including encodedPolyline, origin, and isOptimized)
  useEffect(() => {
    if (!isCustomRoute) {
      setOptimizedRoute(null);
      setRouteNotice(null);
      return;
    }
    const saved = loadTodayCustomPjpRoute(executive?.username);
    if (saved) {
      if (saved.notice) {
        setRouteNotice(saved.notice);
      }
      const savedOrigin = saved.origin || {
        lat: OLD_DOHA_PORT_FALLBACK.lat,
        lng: OLD_DOHA_PORT_FALLBACK.lng,
        source: 'old_doha_port' as const
      };
      if (saved.origin) {
        setResolvedOrigin(saved.origin);
      }
      if (
        typeof saved.totalDistanceMeters === 'number' &&
        typeof saved.totalDurationSeconds === 'number'
      ) {
        setOptimizedRoute({
          orderedIds: saved.orderedIds,
          legs: saved.legs || [],
          totalDistanceMeters: saved.totalDistanceMeters,
          totalDurationSeconds: saved.totalDurationSeconds,
          encodedPolyline: saved.encodedPolyline || '',
          origin: savedOrigin,
          isOptimized: saved.isOptimized ?? true
        });
      }
    }
  }, [isCustomRoute, executive?.username]);

  const catalogById = useMemo(() => {
    const map = new Map<string, Outlet>();
    fixedOutlets.forEach((o) => map.set(o.id, o));
    return map;
  }, [fixedOutlets]);

  const scheduledRouteOutlets = useMemo(() => {
    return routeIds
      .map((id) => catalogById.get(id))
      .filter((o): o is Outlet => Boolean(o));
  }, [routeIds, catalogById]);

  const scheduledSignature = useMemo(
    () => scheduledRouteOutlets.map((o) => o.id).join('|'),
    [scheduledRouteOutlets]
  );

  // Ensure active selection stays valid and starts on first incomplete stop
  useEffect(() => {
    if (scheduledRouteOutlets.length === 0) {
      setActiveDetailOutletId(null);
      return;
    }
    if (!activeDetailOutletId || !scheduledRouteOutlets.some((o) => o.id === activeDetailOutletId)) {
      setActiveDetailOutletId(pickInitialOutletId(scheduledRouteOutlets));
    }
  }, [scheduledRouteOutlets, activeDetailOutletId]);

  const outletCoordsRecord = useMemo(() => {
    const rec: Record<string, { lat: number; lng: number }> = {};
    fixedOutlets.forEach((o, idx) => {
      rec[o.id] = resolveOutletCoordinates(o, idx);
    });
    return rec;
  }, [fixedOutlets]);

  // Auto-draw baseline road route when entering PJP Route (or when stops change without a polyline)
  useEffect(() => {
    if (stage !== 'route' || scheduledRouteOutlets.length === 0 || isOptimizing) {
      return;
    }

    const currentSig = scheduledSignature;
    if (
      optimizedRoute &&
      optimizedRoute.encodedPolyline &&
      optimizedRoute.orderedIds.join('|') === currentSig
    ) {
      return;
    }

    if (!isCustomRoute) {
      const cachedBaseline = loadTodayBaselinePjpRoute(executive?.username, currentSig);
      if (cachedBaseline && cachedBaseline.encodedPolyline) {
        setOptimizedRoute(cachedBaseline);
        setResolvedOrigin(cachedBaseline.origin);
        attemptedBaselineSigRef.current = currentSig;
        return;
      }
    }

    if (attemptedBaselineSigRef.current === currentSig) {
      return;
    }
    attemptedBaselineSigRef.current = currentSig;

    let cancelled = false;
    setIsFetchingBaselineRoute(true);

    (async () => {
      try {
        const origin = await resolveStartOrigin();
        if (cancelled) return;
        setResolvedOrigin(origin);

        const waypoints = scheduledRouteOutlets.map((o, idx) => {
          const c = outletCoordsRecord[o.id] || resolveOutletCoordinates(o, idx);
          return { id: o.id, lat: c.lat, lng: c.lng };
        });

        const res = await optimizePjpRouteWithGoogleMaps(origin, waypoints, {
          optimizeOrder: false
        });
        if (cancelled || !res) return;

        const hydrated: OptimizedPjpRouteResult = {
          ...res,
          origin,
          isOptimized: isCustomRoute ? (optimizedRoute?.isOptimized ?? true) : false
        };
        setOptimizedRoute(hydrated);

        if (isCustomRoute && executive?.username) {
          const existingSaved = loadTodayCustomPjpRoute(executive.username);
          if (existingSaved) {
            saveTodayCustomPjpRoute(executive.username, {
              ...existingSaved,
              legs: res.legs.length > 0 ? res.legs : existingSaved.legs,
              totalDistanceMeters:
                res.totalDistanceMeters || existingSaved.totalDistanceMeters,
              totalDurationSeconds:
                res.totalDurationSeconds || existingSaved.totalDurationSeconds,
              encodedPolyline: res.encodedPolyline,
              origin
            });
          }
        } else {
          saveTodayBaselinePjpRoute(executive?.username, currentSig, hydrated);
        }
      } catch {
        // Silent fallback: map draws dashed straight sequence polyline
      } finally {
        if (!cancelled) {
          setIsFetchingBaselineRoute(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    stage,
    scheduledRouteOutlets,
    scheduledSignature,
    isOptimizing,
    isCustomRoute,
    optimizedRoute,
    outletCoordsRecord,
    executive?.username
  ]);

  const handleRefreshOrigin = useCallback(async () => {
    if (scheduledRouteOutlets.length === 0) return;
    setIsFetchingBaselineRoute(true);
    try {
      const origin = await resolveStartOrigin();
      setResolvedOrigin(origin);
      const waypoints = scheduledRouteOutlets.map((o, idx) => {
        const c = outletCoordsRecord[o.id] || resolveOutletCoordinates(o, idx);
        return { id: o.id, lat: c.lat, lng: c.lng };
      });
      const res = await optimizePjpRouteWithGoogleMaps(origin, waypoints, {
        optimizeOrder: false
      });
      if (res) {
        const nextRoute: OptimizedPjpRouteResult = {
          ...res,
          origin,
          isOptimized: Boolean(optimizedRoute?.isOptimized)
        };
        setOptimizedRoute(nextRoute);
        if (isCustomRoute && executive?.username) {
          const existingSaved = loadTodayCustomPjpRoute(executive.username);
          if (existingSaved) {
            saveTodayCustomPjpRoute(executive.username, {
              ...existingSaved,
              legs: res.legs.length > 0 ? res.legs : existingSaved.legs,
              totalDistanceMeters:
                res.totalDistanceMeters || existingSaved.totalDistanceMeters,
              totalDurationSeconds:
                res.totalDurationSeconds || existingSaved.totalDurationSeconds,
              encodedPolyline: res.encodedPolyline,
              origin
            });
          }
        } else {
          saveTodayBaselinePjpRoute(executive?.username, scheduledSignature, nextRoute);
        }
      }
    } catch {
      // Ignore refresh failure
    } finally {
      setIsFetchingBaselineRoute(false);
    }
  }, [
    scheduledRouteOutlets,
    scheduledSignature,
    outletCoordsRecord,
    optimizedRoute?.isOptimized,
    isCustomRoute,
    executive?.username
  ]);

  const runRouteOptimization = useCallback(
    async (targetList: Outlet[]) => {
      if (targetList.length === 0) return;
      setIsOptimizing(true);
      setRouteNotice(null);

      const persistOptimized = (
        reordered: Outlet[],
        metrics: {
          legs: OptimizedRouteLeg[];
          totalDistanceMeters: number;
          totalDurationSeconds: number;
          encodedPolyline?: string;
          origin?: { lat: number; lng: number; source: 'gps' | 'old_doha_port' };
        },
        noticeLabel: string
      ) => {
        const total = reordered.length;
        const finalized = reordered.map((o, idx) => ({
          ...o,
          sequence: `${idx + 1} of ${total}`
        }));
        const nextSig = finalized.map((o) => o.id).join('|');
        attemptedBaselineSigRef.current = nextSig;
        setRouteIds(finalized.map((o) => o.id));
        setRouteNotice(noticeLabel);
        if (onSaveCustomRoute) {
          onSaveCustomRoute(finalized, {
            notice: noticeLabel,
            totalDistanceMeters: metrics.totalDistanceMeters,
            totalDurationSeconds: metrics.totalDurationSeconds,
            legs: metrics.legs,
            encodedPolyline: metrics.encodedPolyline,
            origin: metrics.origin,
            isOptimized: true
          });
        }
        showToast('Route optimised & saved for today — resets automatically tomorrow');
      };

      try {
        const origin = await resolveStartOrigin();
        setResolvedOrigin(origin);
        const waypoints = targetList.map((o, idx) => {
          const c = outletCoordsRecord[o.id] || resolveOutletCoordinates(o, idx);
          return { id: o.id, lat: c.lat, lng: c.lng };
        });
        const res = await optimizePjpRouteWithGoogleMaps(origin, waypoints, {
          optimizeOrder: true
        });
        if (res && res.orderedIds.length === targetList.length) {
          const mapById = new Map<string, Outlet>();
          targetList.forEach((o) => mapById.set(o.id, o));
          const reorderedOutlets = res.orderedIds
            .map((id) => mapById.get(id))
            .filter((o): o is Outlet => Boolean(o));
          if (reorderedOutlets.length === targetList.length) {
            setOptimizedRoute({
              ...res,
              origin,
              isOptimized: true
            });
            persistOptimized(
              reorderedOutlets,
              {
                legs: res.legs,
                totalDistanceMeters: res.totalDistanceMeters,
                totalDurationSeconds: res.totalDurationSeconds,
                encodedPolyline: res.encodedPolyline,
                origin
              },
              'Optimised Today · Resets Midnight'
            );
            return;
          }
        }

        const fallbackOrdered = nearestNeighborOrder(origin, targetList, outletCoordsRecord);
        const est = estimateRoadSequenceMetrics(origin, fallbackOrdered, outletCoordsRecord);
        setOptimizedRoute({
          orderedIds: fallbackOrdered.map((o) => o.id),
          legs: est.legs,
          totalDistanceMeters: est.totalDistanceMeters,
          totalDurationSeconds: est.totalDurationSeconds,
          encodedPolyline: '',
          origin,
          isOptimized: true
        });
        persistOptimized(
          fallbackOrdered,
          { ...est, encodedPolyline: '', origin },
          'Optimised Today · Resets Midnight'
        );
      } catch {
        const origin = {
          lat: OLD_DOHA_PORT_FALLBACK.lat,
          lng: OLD_DOHA_PORT_FALLBACK.lng,
          source: 'old_doha_port' as const
        };
        setResolvedOrigin(origin);
        const fallbackOrdered = nearestNeighborOrder(origin, targetList, outletCoordsRecord);
        const est = estimateRoadSequenceMetrics(origin, fallbackOrdered, outletCoordsRecord);
        setOptimizedRoute({
          orderedIds: fallbackOrdered.map((o) => o.id),
          legs: est.legs,
          totalDistanceMeters: est.totalDistanceMeters,
          totalDurationSeconds: est.totalDurationSeconds,
          encodedPolyline: '',
          origin,
          isOptimized: true
        });
        persistOptimized(
          fallbackOrdered,
          { ...est, encodedPolyline: '', origin },
          'Optimised Today · Resets Midnight'
        );
      } finally {
        setIsOptimizing(false);
      }
    },
    [outletCoordsRecord, onSaveCustomRoute, showToast]
  );

  const handleResetToSchedule = useCallback(() => {
    attemptedBaselineSigRef.current = null;
    setOptimizedRoute(null);
    setRouteNotice(null);
    if (onResetCustomRoute) {
      onResetCustomRoute();
    }
    showToast('Restored original PJP Schedule stop order');
  }, [onResetCustomRoute, showToast]);

  const legByOutletId = useMemo(() => {
    const map: Record<string, OptimizedRouteLeg> = {};
    if (optimizedRoute && optimizedRoute.legs) {
      optimizedRoute.legs.forEach((l) => {
        map[l.toId] = l;
      });
    }
    return map;
  }, [optimizedRoute]);

  const defaultEstimatedMetrics = useMemo(() => {
    return estimateRoadSequenceMetrics(resolvedOrigin, scheduledRouteOutlets, outletCoordsRecord);
  }, [resolvedOrigin, scheduledRouteOutlets, outletCoordsRecord]);

  const estimatedLegsById = useMemo(() => {
    const map: Record<string, OptimizedRouteLeg> = {};
    defaultEstimatedMetrics.legs.forEach((l) => {
      map[l.toId] = l;
    });
    return map;
  }, [defaultEstimatedMetrics]);

  const displayDistanceMeters =
    optimizedRoute?.totalDistanceMeters && optimizedRoute.totalDistanceMeters > 0
      ? optimizedRoute.totalDistanceMeters
      : defaultEstimatedMetrics.totalDistanceMeters;
  const displayDurationSeconds =
    optimizedRoute?.totalDurationSeconds && optimizedRoute.totalDurationSeconds > 0
      ? optimizedRoute.totalDurationSeconds
      : defaultEstimatedMetrics.totalDurationSeconds;

  const firstPendingOutletId = useMemo(() => {
    return (
      scheduledRouteOutlets.find(
        (o) => !Object.values(o.progress).every((s) => s === 'Completed')
      )?.id || null
    );
  }, [scheduledRouteOutlets]);

  const activeDetailOutlet = useMemo(() => {
    return (
      catalogById.get(activeDetailOutletId || '') ||
      catalogById.get(firstPendingOutletId || '') ||
      scheduledRouteOutlets[0] ||
      null
    );
  }, [catalogById, activeDetailOutletId, firstPendingOutletId, scheduledRouteOutlets]);

  const mapItems: PjpMapOutletItem[] = useMemo(() => {
    return scheduledRouteOutlets.map((o, idx) => {
      const leg = legByOutletId[o.id];
      return {
        outlet: o,
        coords: outletCoordsRecord[o.id] || resolveOutletCoordinates(o, idx),
        stopNumber: idx + 1,
        legDistanceMeters: leg?.distanceMeters,
        legDurationSeconds: leg?.durationSeconds
      };
    });
  }, [scheduledRouteOutlets, outletCoordsRecord, legByOutletId]);

  const activeDataset = livePjpDataset || getCachedLivePjpData();

  const pjpLifecycle = useMemo(
    () =>
      derivePjpScheduleLifecycle({
        executive: executive || null,
        dataset: activeDataset,
        outlets: scheduledRouteOutlets,
        persistedVisits: persistence.visits,
        persistedAudits: persistence.historicalAudits,
        confirmedTodayAudits: persistence.confirmedTodayAuditsByKey,
        unsyncedDrafts: persistence.unsyncedDrafts
      }),
    [
      executive,
      activeDataset,
      scheduledRouteOutlets,
      persistence.visits,
      persistence.historicalAudits,
      persistence.confirmedTodayAuditsByKey,
      persistence.unsyncedDrafts
    ]
  );

  const openOutletDetails = useCallback(
    (outlet: Outlet) => {
      setActiveDetailOutletId(outlet.id);
      setStage('details');
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set('stop', outlet.id);
          return next;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );

  const isDetailsStageOpen = stage === 'details' && Boolean(activeDetailOutlet);

  useEffect(() => {
    onOutletDetailOpenChange?.(isDetailsStageOpen);
  }, [isDetailsStageOpen, onOutletDetailOpenChange]);

  useEffect(() => {
    return () => {
      onOutletDetailOpenChange?.(false);
    };
  }, [onOutletDetailOpenChange]);

  const activeLifecycle = activeDetailOutlet ? pjpLifecycle.byOutletId[activeDetailOutlet.id] : undefined;
  const activeDoneCount = activeLifecycle
    ? activeLifecycle.confirmedCategoriesCount
    : activeDetailOutlet
    ? Object.values(activeDetailOutlet.progress).filter((s) => s === 'Completed').length
    : 0;
  const activeLifecycleStatus = activeLifecycle?.status || (activeDoneCount === 3 ? 'Completed' : activeDoneCount > 0 ? 'In Progress' : 'Planned');
  const activeIsDone =
    activeLifecycleStatus === 'Completed' ||
    (activeLifecycleStatus === 'Non-Planned' && activeDoneCount >= 3);
  const activeStopIndex = activeDetailOutlet
    ? Math.max(1, scheduledRouteOutlets.findIndex((o) => o.id === activeDetailOutlet.id) + 1)
    : 1;
  const activeIdx0 = activeStopIndex - 1;
  const activeHasPrev = activeIdx0 > 0;
  const activeHasNext = activeIdx0 >= 0 && activeIdx0 < scheduledRouteOutlets.length - 1;
  const activeIsNext = Boolean(activeDetailOutlet && activeDetailOutlet.id === firstPendingOutletId);
  const activeCoords = activeDetailOutlet
    ? outletCoordsRecord[activeDetailOutlet.id] ||
      resolveOutletCoordinates(activeDetailOutlet, Math.max(0, activeIdx0))
    : null;
  const activeLeg = activeDetailOutlet
    ? legByOutletId[activeDetailOutlet.id] || estimatedLegsById[activeDetailOutlet.id]
    : undefined;
  const activeLegIsEst = activeDetailOutlet
    ? !legByOutletId[activeDetailOutlet.id] && Boolean(estimatedLegsById[activeDetailOutlet.id])
    : false;

  const mapOrigin = optimizedRoute?.origin || resolvedOrigin;

  return (
    <div className="flex-1 flex flex-col w-full h-full overflow-hidden select-none pjp-atmospheric-canvas">
      <div className="flex-1 min-h-0 flex flex-col md:flex-row max-w-7xl mx-auto w-full md:px-6 md:py-4 md:gap-5 overflow-hidden">
        {/* LEFT / MOBILE PRIMARY VIEWPORT */}
        <div className="w-full md:w-[46%] lg:w-[43%] flex-1 md:flex-none flex flex-col min-h-0 overflow-hidden">
          {stage === 'landing' && (
            <PjpLandingView
              outlets={scheduledRouteOutlets}
              executive={executive}
              isSyncingMatch={isSyncingMatch}
              onRefreshSync={onRefreshMatch}
              onStartRoute={() => {
                if (onStartRoute) {
                  onStartRoute();
                } else {
                  setStage('route');
                }
              }}
              onSelectOutletDetails={openOutletDetails}
              onViewDailySummary={onViewDailySummary}
              lifecycleByOutletId={pjpLifecycle.byOutletId}
              lifecycleCounts={pjpLifecycle.counts}
              overdueStops={pjpLifecycle.overdueStops}
            />
          )}

          {stage === 'route' && (
            <>
              {/* Unified Top Bar + Mobile List/Map Switch (shared smoothly across List and Map) */}
              <div className="px-3.5 pt-2.5 md:px-0 md:pt-0 shrink-0">
                <div className="flex items-center justify-between gap-2 pb-2.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <button
                      type="button"
                      onClick={() => {
                        if (onBackToLanding) {
                          onBackToLanding();
                        } else {
                          setStage('landing');
                        }
                      }}
                      aria-label="Back to PJP Landing"
                      className="w-10 h-10 rounded-full glass-panel flex items-center justify-center text-[var(--text-primary)] hover:border-[#008DFF] transition-colors cursor-pointer active:scale-95 shrink-0"
                    >
                      <ChevronLeft size={19} />
                    </button>
                    <h2 className="font-heading font-extrabold text-[26px] leading-none tracking-tight text-[var(--text-primary)] truncate">
                      PJP Route
                    </h2>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {isCustomRoute && (
                      <button
                        type="button"
                        onClick={handleResetToSchedule}
                        title="Reset to scheduled PJP order"
                        className="h-9 px-2.5 rounded-full glass-subtle text-[11px] font-bold text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center gap-1 cursor-pointer active:scale-95"
                      >
                        <RotateCcw size={12} />
                        <span>Reset</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => runRouteOptimization(scheduledRouteOutlets)}
                      disabled={isOptimizing || scheduledRouteOutlets.length === 0}
                      className="h-9 px-3 rounded-full btn-electric-blue text-[11px] font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 active:scale-95"
                    >
                      <Sparkles size={13} className={isOptimizing ? 'animate-spin' : ''} />
                      <span>{isOptimizing ? 'Optimising…' : 'Optimise'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={onOpenAddModal}
                      aria-label="Add Unmapped Store"
                      title="Add Unmapped Store"
                      className="w-9 h-9 rounded-full glass-panel flex items-center justify-center text-[#008DFF] dark:text-[#00C8FF] hover:border-[#008DFF] cursor-pointer active:scale-95"
                    >
                      <Plus size={16} />
                    </button>
                  </div>
                </div>

                {/* Mobile List | Map Switch */}
                <div className="pb-2.5 md:hidden">
                  <SegmentedPillSwitch
                    value={viewMode}
                    onChange={handleChangeViewMode}
                    layoutId="pjp-list-map-switch"
                    options={[
                      { value: 'list', label: 'List' },
                      { value: 'map', label: 'Map' }
                    ]}
                  />
                </div>

                {/* Optimise / Reset Toast */}
                {savedToast && (
                  <div className="mb-2.5 px-3.5 py-2 rounded-2xl bg-[#22C55E]/15 border border-[#22C55E]/40 text-xs font-bold text-[#15803D] dark:text-[#4ADE80]">
                    {savedToast}
                  </div>
                )}
              </div>

              {/* Mobile switches between List & Map; Desktop keeps List in Left Column while Map sits in Right Column */}
              <div
                className={
                  viewMode === 'map'
                    ? 'hidden md:flex md:flex-1 md:flex-col md:min-h-0'
                    : 'flex-1 flex flex-col min-h-0'
                }
              >
                <PjpListView
                  outlets={scheduledRouteOutlets}
                  selectedOutletId={activeDetailOutlet?.id || null}
                  onSelectOutletDetails={openOutletDetails}
                  isOptimizing={isOptimizing}
                  isCustomRoute={isCustomRoute}
                  routeNotice={routeNotice}
                  legByOutletId={legByOutletId}
                  totalDistanceMeters={displayDistanceMeters}
                  totalDurationSeconds={displayDurationSeconds}
                  hideTopControls={true}
                  lifecycleByOutletId={pjpLifecycle.byOutletId}
                  overdueStops={pjpLifecycle.overdueStops}
                />
              </div>

              {viewMode === 'map' && (
                <div className="flex-1 flex flex-col min-h-0 md:hidden">
                  <PjpMapView
                    outlets={scheduledRouteOutlets}
                    mapItems={mapItems}
                    selectedOutletId={activeDetailOutlet?.id || null}
                    onSelectOutletId={setActiveDetailOutletId}
                    onSelectOutletDetails={openOutletDetails}
                    origin={mapOrigin}
                    encodedPolyline={optimizedRoute?.encodedPolyline}
                    isOptimizedRoute={Boolean(optimizedRoute?.isOptimized)}
                    isFetchingRoute={isFetchingBaselineRoute || isOptimizing}
                    isDark={isDark}
                    onRequestRefreshOrigin={handleRefreshOrigin}
                    legByOutletId={legByOutletId}
                    estimatedLegsById={estimatedLegsById}
                    lifecycleByOutletId={pjpLifecycle.byOutletId}
                  />
                </div>
              )}
            </>
          )}

          {stage === 'details' && activeDetailOutlet && (
            <PreVisitOutletDetailsView
              outlet={activeDetailOutlet}
              stopNumber={activeStopIndex}
              totalStops={scheduledRouteOutlets.length}
              audits={audits}
              livePjpDataset={activeDataset}
              planograms={planograms}
              lifecycleInfo={activeLifecycle}
              onBack={() => {
                setSearchParams(
                  (prev) => {
                    const next = new URLSearchParams(prev);
                    next.delete('stop');
                    return next;
                  },
                  { replace: true }
                );
                setStage(routeStage || 'route');
              }}
              onStartStoreAudit={onSelectOutlet}
            />
          )}
        </div>

        {/* DESKTOP SPLIT RIGHT COLUMN: Active Stop Banner + Interactive Route Map */}
        <div className="hidden md:flex md:flex-1 flex-col gap-3 min-w-0 min-h-0">
          {activeDetailOutlet ? (
            <>
              <div className="glass-panel rounded-3xl p-4 shrink-0 flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap text-[11px] font-bold">
                    <span
                      className={`px-2.5 py-0.5 rounded-full tabular-nums ${
                        activeIsDone
                          ? 'bg-[#22C55E] text-white'
                          : activeLifecycleStatus === 'Missed'
                          ? 'bg-rose-500 text-white'
                          : activeLifecycleStatus === 'In Progress'
                          ? 'bg-amber-500 text-slate-950'
                          : activeIsNext
                          ? 'btn-electric-blue text-white'
                          : 'glass-subtle text-[var(--text-primary)]'
                      }`}
                    >
                      {activeLifecycleStatus === 'Planned' && activeIsNext
                        ? 'PLANNED · NEXT'
                        : activeLifecycleStatus.toUpperCase()}{' '}
                      · {activeStopIndex}/{scheduledRouteOutlets.length}
                    </span>
                    {activeDetailOutlet.code && (
                      <span className="font-mono px-2 py-0.5 rounded-full glass-subtle text-[var(--text-primary)]">
                        SAP {activeDetailOutlet.code}
                      </span>
                    )}
                    <span className="text-[var(--text-secondary)]">
                      Categories:{' '}
                      <strong className="text-[#008DFF] dark:text-[#00C8FF] tabular-nums">
                        {activeDoneCount}/3
                      </strong>
                    </span>
                    {activeLeg && (
                      <span className="text-[var(--text-secondary)] tabular-nums">
                        · {formatKm(activeLeg.distanceMeters)}
                        {activeLeg.durationSeconds
                          ? ` · ${formatMins(activeLeg.durationSeconds)}`
                          : ''}
                        {activeLegIsEst ? ' (est.)' : ''}
                      </span>
                    )}
                  </div>
                  <h3 className="text-base font-extrabold text-[var(--text-primary)] truncate">
                    {activeDetailOutlet.name}
                  </h3>
                  <p className="text-xs text-[var(--text-secondary)] truncate">
                    {activeDetailOutlet.address || activeDetailOutlet.branch}
                  </p>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <div className="flex items-center gap-1 mr-1">
                    <button
                      type="button"
                      disabled={!activeHasPrev}
                      onClick={() =>
                        activeHasPrev &&
                        setActiveDetailOutletId(scheduledRouteOutlets[activeIdx0 - 1].id)
                      }
                      aria-label="Previous stop"
                      title="Previous stop"
                      className="w-10 h-10 rounded-full glass-subtle flex items-center justify-center text-[var(--text-primary)] hover:border-[#008DFF] disabled:opacity-35 cursor-pointer disabled:cursor-default active:scale-95 transition-all"
                    >
                      <ChevronLeft size={16} />
                    </button>
                    <button
                      type="button"
                      disabled={!activeHasNext}
                      onClick={() =>
                        activeHasNext &&
                        setActiveDetailOutletId(scheduledRouteOutlets[activeIdx0 + 1].id)
                      }
                      aria-label="Next stop"
                      title="Next stop"
                      className="w-10 h-10 rounded-full glass-subtle flex items-center justify-center text-[var(--text-primary)] hover:border-[#008DFF] disabled:opacity-35 cursor-pointer disabled:cursor-default active:scale-95 transition-all"
                    >
                      <ChevronRight size={16} />
                    </button>
                  </div>

                  {activeCoords && (
                    <a
                      href={`https://www.google.com/maps/dir/?api=1&destination=${activeCoords.lat},${activeCoords.lng}&travelmode=driving`}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="Open Turn-by-Turn Directions in Google Maps"
                      className="min-h-[42px] px-3.5 py-2 rounded-full glass-subtle border border-[#008DFF]/35 text-xs font-bold text-[#0066FF] dark:text-[#00C8FF] hover:border-[#008DFF] flex items-center gap-1.5 cursor-pointer active:scale-95 transition-all"
                    >
                      <Navigation size={13} />
                      <span>Directions</span>
                    </a>
                  )}

                  <button
                    type="button"
                    onClick={() => onSelectOutlet(activeDetailOutlet)}
                    className={`min-h-[42px] px-4 py-2 rounded-full text-xs font-extrabold tracking-wide flex items-center gap-1.5 shrink-0 cursor-pointer transition-all active:scale-95 ${
                      activeIsDone ? 'btn-emerald-glow' : 'btn-electric-blue'
                    }`}
                  >
                    {activeIsDone ? (
                      <>
                        <Eye size={14} />
                        <span>View Audit</span>
                      </>
                    ) : (
                      <>
                        <span>Start Audit</span>
                        <ArrowRight size={14} />
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div className="flex-1 min-h-[280px] rounded-3xl overflow-hidden border border-[var(--border-glass-strong)] shadow-xl">
                <PjpGoogleMap
                  items={mapItems}
                  selectedOutletId={activeDetailOutlet.id}
                  onSelectOutletId={(id) => {
                    setActiveDetailOutletId(id);
                  }}
                  origin={mapOrigin}
                  encodedPolyline={optimizedRoute?.encodedPolyline}
                  isOptimizedRoute={Boolean(optimizedRoute?.isOptimized)}
                  isFetchingRoute={isFetchingBaselineRoute || isOptimizing}
                  isDark={isDark}
                  hasBottomOverlay={false}
                  onRequestRefreshOrigin={handleRefreshOrigin}
                  className="rounded-3xl border-0"
                />
              </div>
            </>
          ) : (
            <div className="glass-panel rounded-3xl flex-1 flex flex-col items-center justify-center p-6 text-center text-xs text-[var(--text-secondary)]">
              <MapPin size={28} className="text-[var(--accent-primary)] opacity-50 mb-2" />
              Select a store to view branch details and route map.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
