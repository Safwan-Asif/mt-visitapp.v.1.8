import React from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { ChevronLeft, ChevronRight, Navigation, Check } from 'lucide-react';
import { Outlet } from '../../types';
import { PjpGoogleMap, PjpMapOutletItem } from '../PjpGoogleMap';
import {
  OptimizedRouteLeg,
  PjpStopLifecycleInfo,
  PjpStopLifecycleStatus,
  resolveOutletCoordinates
} from '../../services/pjpService';

interface PjpMapViewProps {
  outlets: Outlet[];
  mapItems: PjpMapOutletItem[];
  selectedOutletId: string | null;
  onSelectOutletId: (id: string) => void;
  onSelectOutletDetails: (outlet: Outlet) => void;
  origin: { lat: number; lng: number; source: 'gps' | 'old_doha_port' };
  encodedPolyline?: string;
  isOptimizedRoute?: boolean;
  isFetchingRoute?: boolean;
  isDark: boolean;
  onRequestRefreshOrigin?: () => void;
  legByOutletId: Record<string, OptimizedRouteLeg>;
  estimatedLegsById: Record<string, OptimizedRouteLeg>;
  lifecycleByOutletId?: Record<string, PjpStopLifecycleInfo>;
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

export const PjpMapView: React.FC<PjpMapViewProps> = ({
  outlets,
  mapItems,
  selectedOutletId,
  onSelectOutletId,
  onSelectOutletDetails,
  origin,
  encodedPolyline,
  isOptimizedRoute = false,
  isFetchingRoute = false,
  isDark,
  onRequestRefreshOrigin,
  legByOutletId,
  estimatedLegsById,
  lifecycleByOutletId
}) => {
  const shouldReduceMotion = useReducedMotion();

  const firstPendingOutletId =
    outlets.find((o) => {
      const info = lifecycleByOutletId?.[o.id];
      if (info) return info.status !== 'Completed';
      return !Object.values(o.progress).every((s) => s === 'Completed');
    })?.id || null;

  const focusOutlet =
    outlets.find((o) => o.id === selectedOutletId) ||
    outlets.find((o) => o.id === firstPendingOutletId) ||
    outlets[0] ||
    null;

  const focusIdx = focusOutlet ? outlets.findIndex((o) => o.id === focusOutlet.id) : -1;
  const stopIndex = focusIdx >= 0 ? focusIdx + 1 : 0;
  const hasPrev = focusIdx > 0;
  const hasNext = focusIdx >= 0 && focusIdx < outlets.length - 1;

  const focusItem = focusOutlet
    ? mapItems.find((m) => m.outlet.id === focusOutlet.id)
    : undefined;
  const focusCoords = focusOutlet
    ? focusItem?.coords || resolveOutletCoordinates(focusOutlet, Math.max(0, focusIdx))
    : null;

  const focusLifecycle = focusOutlet ? lifecycleByOutletId?.[focusOutlet.id] : undefined;
  const progressDoneCount = focusOutlet
    ? Object.values(focusOutlet.progress).filter((s) => s === 'Completed').length
    : 0;
  const doneCount = focusLifecycle ? focusLifecycle.confirmedCategoriesCount : progressDoneCount;
  const lifecycleStatus: PjpStopLifecycleStatus =
    focusLifecycle?.status ||
    (focusOutlet?.isUnmapped || focusOutlet?.sequence === 'Ad-Hoc'
      ? 'Non-Planned'
      : doneCount >= 3
      ? 'Completed'
      : doneCount > 0
      ? 'In Progress'
      : 'Planned');
  const isDone =
    lifecycleStatus === 'Completed' ||
    (lifecycleStatus === 'Non-Planned' && doneCount >= 3);
  const isPartial = lifecycleStatus === 'In Progress';
  const isNextStop = Boolean(focusOutlet && focusOutlet.id === firstPendingOutletId);

  const statusEyebrow =
    lifecycleStatus === 'Planned' && isNextStop
      ? 'PLANNED · NEXT'
      : lifecycleStatus.toUpperCase();

  const statusToneClass =
    lifecycleStatus === 'Completed'
      ? 'text-[#16A34A] dark:text-[#4ADE80]'
      : lifecycleStatus === 'Missed'
      ? 'text-rose-600 dark:text-rose-400'
      : lifecycleStatus === 'Delayed'
      ? 'text-sky-600 dark:text-sky-300'
      : lifecycleStatus === 'Non-Planned'
      ? 'text-purple-600 dark:text-purple-300'
      : isNextStop
      ? 'text-[#0066FF] dark:text-[#00C8FF]'
      : isPartial
      ? 'text-amber-600 dark:text-amber-400'
      : 'text-[var(--text-secondary)]';

  const badgeToneClass = isDone
    ? 'bg-[#22C55E] text-white shadow-[0_0_12px_rgba(34,197,94,0.4)]'
    : lifecycleStatus === 'Missed'
    ? 'bg-rose-500 text-white'
    : isNextStop
    ? 'btn-electric-blue text-white'
    : isPartial
    ? 'bg-amber-500 text-slate-950'
    : 'glass-subtle border border-[var(--border-glass-strong)] text-[var(--text-primary)]';

  const roadLeg = focusOutlet ? legByOutletId[focusOutlet.id] : undefined;
  const estLeg = focusOutlet ? estimatedLegsById[focusOutlet.id] : undefined;
  const displayLeg = roadLeg || estLeg;
  const isEstimated = !roadLeg && Boolean(estLeg);

  const navigateHref = focusCoords
    ? `https://www.google.com/maps/dir/?api=1&destination=${focusCoords.lat},${focusCoords.lng}&travelmode=driving`
    : '#';

  return (
    <motion.div
      initial={shouldReduceMotion ? { opacity: 1 } : { opacity: 0, x: 8 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.2 }}
      className="flex-1 flex flex-col min-h-0 w-full overflow-hidden px-3.5 pb-[calc(80px+env(safe-area-inset-bottom,0px))] md:p-0"
    >
      {/* Map Viewport + Floating Bottom Stop Card */}
      <div className="relative flex-1 min-h-[300px] rounded-3xl overflow-hidden border border-[var(--border-glass-strong)] shadow-xl">
        <PjpGoogleMap
          items={mapItems}
          selectedOutletId={focusOutlet?.id || null}
          onSelectOutletId={onSelectOutletId}
          origin={origin}
          encodedPolyline={encodedPolyline}
          isOptimizedRoute={isOptimizedRoute}
          isFetchingRoute={isFetchingRoute}
          isDark={isDark}
          hasBottomOverlay={true}
          onRequestRefreshOrigin={onRequestRefreshOrigin}
          className="rounded-3xl border-0"
        />

        {/* Floating Stop Card (updates without pin popup) */}
        {focusOutlet && (
          <div className="absolute inset-x-3 bottom-3 z-20 pointer-events-none">
            <div className="pointer-events-auto w-full glass-panel-strong rounded-2xl px-3 py-2.5 shadow-2xl border border-[var(--border-glass-strong)]">
              {/* Top Stepper & Status Eyebrow */}
              <div className="flex items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-[var(--border-glass)]/60">
                <button
                  type="button"
                  disabled={!hasPrev}
                  onClick={() => hasPrev && onSelectOutletId(outlets[focusIdx - 1].id)}
                  aria-label="Previous stop"
                  title="Previous stop"
                  className="min-w-[44px] min-h-[44px] -my-2 -ml-1.5 rounded-xl flex items-center justify-center text-[var(--text-primary)] hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-30 cursor-pointer disabled:cursor-default active:scale-95 transition-all"
                >
                  <ChevronLeft size={18} />
                </button>

                <div className="min-w-0 flex items-center justify-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider truncate tabular-nums">
                  <span className={statusToneClass}>{statusEyebrow}</span>
                  <span className="text-[var(--text-muted)]">·</span>
                  <span className="text-[var(--text-secondary)]">
                    Stop {String(stopIndex).padStart(2, '0')}/{String(outlets.length).padStart(2, '0')}
                  </span>
                  {focusOutlet.code && (
                    <>
                      <span className="text-[var(--text-muted)]">·</span>
                      <span className="font-mono text-[var(--text-muted)]">
                        {focusOutlet.code}
                      </span>
                    </>
                  )}
                </div>

                <button
                  type="button"
                  disabled={!hasNext}
                  onClick={() => hasNext && onSelectOutletId(outlets[focusIdx + 1].id)}
                  aria-label="Next stop"
                  title="Next stop"
                  className="min-w-[44px] min-h-[44px] -my-2 -mr-1.5 rounded-xl flex items-center justify-center text-[var(--text-primary)] hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-30 cursor-pointer disabled:cursor-default active:scale-95 transition-all"
                >
                  <ChevronRight size={18} />
                </button>
              </div>

              {/* Main Stop Info + Navigate + Open Details */}
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onSelectOutletDetails(focusOutlet)}
                  className="flex-1 min-w-0 min-h-[44px] flex items-center gap-2.5 text-left cursor-pointer active:scale-[0.99] transition-transform"
                >
                  <div
                    className={`w-9 h-9 rounded-full flex items-center justify-center font-extrabold text-xs tabular-nums shrink-0 ${badgeToneClass}`}
                  >
                    {isDone ? <Check size={15} strokeWidth={2.8} /> : String(stopIndex).padStart(2, '0')}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-[13.5px] font-extrabold text-[var(--text-primary)] truncate">
                      {focusOutlet.name}
                    </p>
                    <p className="text-[11px] text-[var(--text-secondary)] tabular-nums truncate mt-0.5">
                      {displayLeg
                        ? `${formatKm(displayLeg.distanceMeters)} · ${formatMins(
                            displayLeg.durationSeconds
                          )}${isEstimated ? ' (est.)' : ''}`
                        : focusOutlet.branch}{' '}
                      <span className="text-[var(--text-muted)]">·</span>{' '}
                      <span className="font-bold text-[#008DFF] dark:text-[#00C8FF]">
                        {doneCount}/3
                      </span>
                    </p>
                  </div>
                </button>

                <div className="flex items-center gap-1.5 shrink-0">
                  {focusCoords && (
                    <a
                      href={navigateHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Navigate to ${focusOutlet.name}`}
                      title="Open Turn-by-Turn Directions in Google Maps"
                      className="w-11 h-11 rounded-full glass-subtle border border-[#008DFF]/35 text-[#0066FF] dark:text-[#00C8FF] hover:border-[#008DFF] flex items-center justify-center cursor-pointer active:scale-95 transition-all"
                    >
                      <Navigation size={16} />
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => onSelectOutletDetails(focusOutlet)}
                    aria-label={`Open ${focusOutlet.name} details`}
                    title="Open Outlet Details"
                    className="w-11 h-11 rounded-full btn-electric-blue flex items-center justify-center cursor-pointer active:scale-95 transition-all"
                  >
                    <ChevronRight size={18} />
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </motion.div>
  );
};
