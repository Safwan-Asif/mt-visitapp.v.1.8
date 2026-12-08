import React from 'react';
import { TrendingDown, TrendingUp, Minus } from 'lucide-react';
import { MapOutlet, SOS_TARGET_PCT } from '../../data/data';
import { formatKpiNumber } from '../../services/auditPersistenceService';

interface OutletKPIRowProps {
  outlet: MapOutlet;
  compact?: boolean;
}

function getSosTone(pct: number): {
  boxClass: string;
  valueClass: string;
  badgeText: string;
} {
  if (pct > SOS_TARGET_PCT) {
    return {
      boxClass: 'border-emerald-500/35 dark:border-emerald-500/40 bg-emerald-500/10 dark:bg-emerald-950/30',
      valueClass: 'text-emerald-700 dark:text-emerald-300',
      badgeText: '>50%'
    };
  }
  if (pct >= 43) {
    return {
      boxClass: 'border-amber-500/40 dark:border-amber-500/45 bg-amber-500/10 dark:bg-amber-950/30',
      valueClass: 'text-amber-700 dark:text-amber-300',
      badgeText: 'Target 50%'
    };
  }
  return {
    boxClass: 'border-red-500/40 dark:border-red-500/45 bg-red-500/10 dark:bg-red-950/35',
    valueClass: 'text-red-700 dark:text-red-300',
    badgeText: '<50%'
  };
}

export const OutletKPIRow: React.FC<OutletKPIRowProps> = ({ outlet, compact = false }) => {
  const hasAudit = outlet.hasAuditHistory !== false;
  const hasPlanogramScore = hasAudit && outlet.planogramPercentage !== null;
  const planDelta =
    outlet.planogramPercentage !== null && outlet.previousPlanogramPercentage !== null
      ? outlet.planogramPercentage - outlet.previousPlanogramPercentage
      : 0;
  const planTone = !hasPlanogramScore
    ? 'ov-chart-well'
    : (outlet.planogramPercentage as number) < 70
    ? 'border-red-500/40 dark:border-red-500/45 bg-red-500/10 dark:bg-red-950/35'
    : (outlet.planogramPercentage as number) < 82
    ? 'border-amber-500/40 dark:border-amber-500/45 bg-amber-500/10 dark:bg-amber-950/30'
    : 'border-emerald-500/35 dark:border-emerald-500/40 bg-emerald-500/10 dark:bg-emerald-950/30';

  const hasOos = hasAudit && outlet.oosSkuCount !== null;
  const oosTone = !hasOos
    ? 'ov-chart-well'
    : (outlet.oosSkuCount as number) >= 4
    ? 'border-red-500/40 dark:border-red-500/45 bg-red-500/10 dark:bg-red-950/35'
    : (outlet.oosSkuCount as number) >= 1
    ? 'border-amber-500/40 dark:border-amber-500/45 bg-amber-500/10 dark:bg-amber-950/30'
    : 'border-emerald-500/35 dark:border-emerald-500/40 bg-emerald-500/10 dark:bg-emerald-950/30';

  const categories = [
    { label: 'Flour SOS', value: outlet.flourSosPct },
    { label: 'Edible Oil SOS', value: outlet.edibleOilSosPct },
    { label: 'Pasta SOS', value: outlet.pastaSosPct }
  ];

  const row1Pad = compact ? 'px-3 py-2' : 'px-3 py-2';
  const row2Pad = compact ? 'px-2 py-1.5' : 'px-2 py-2';

  return (
    <div className="space-y-2">
      {/* Row 1: 2 Cards — Planogram & OOS SKUs */}
      <div className="grid grid-cols-2 gap-2">
        <div className={`rounded-xl border ${row1Pad} ${planTone}`}>
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              Planogram
            </span>
            {hasPlanogramScore ? (
              planDelta > 0 ? (
                <TrendingUp size={13} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : planDelta < 0 ? (
                <TrendingDown size={13} className="text-red-600 dark:text-red-400 shrink-0" />
              ) : (
                <Minus size={13} className="text-[var(--text-muted)] shrink-0" />
              )
            ) : (
              <span className="text-[9px] font-semibold text-[var(--text-muted)]">
                {hasAudit ? 'No planogram' : 'Pending'}
              </span>
            )}
          </div>
          <div className="font-heading text-[21px] font-bold leading-tight text-[var(--text-primary)] ov-tabular mt-0.5">
            {hasPlanogramScore ? formatKpiNumber(outlet.planogramPercentage, '%') : 'N/A'}
          </div>
        </div>

        <div className={`rounded-xl border ${row1Pad} ${oosTone}`}>
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              OOS SKUs
            </span>
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                !hasOos
                  ? 'bg-slate-400 dark:bg-slate-500'
                  : (outlet.oosSkuCount as number) >= 4
                  ? 'bg-red-500 dark:bg-red-400'
                  : (outlet.oosSkuCount as number) >= 1
                  ? 'bg-amber-500 dark:bg-amber-400'
                  : 'bg-emerald-500 dark:bg-emerald-400'
              }`}
            />
          </div>
          <div className="font-heading text-[21px] font-bold leading-tight text-[var(--text-primary)] ov-tabular mt-0.5">
            {hasOos ? (
              <>
                {outlet.oosSkuCount}{' '}
                <span className="text-[12px] font-semibold text-[var(--text-secondary)]">
                  {outlet.oosSkuCount === 1 ? 'SKU' : 'SKUs'}
                </span>
              </>
            ) : (
              'N/A'
            )}
          </div>
        </div>
      </div>

      {/* Row 2: 3 SOS Category Cards (Target > 50%) */}
      <div>
        <div className="flex items-center justify-between px-0.5 mb-1">
          <span className="text-[9.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
            Share of Shelf (SOS)
          </span>
          <span className="text-[9.5px] font-semibold text-[#0066FF] dark:text-sky-300/90 ov-tabular">
            Target &gt; {SOS_TARGET_PCT}%
          </span>
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {categories.map((cat) => {
            const hasCatValue = hasAudit && cat.value !== null;
            const tone = hasCatValue
              ? getSosTone(cat.value as number)
              : {
                  boxClass: 'ov-chart-well',
                  valueClass: 'text-[var(--text-secondary)]',
                  badgeText: 'Pending'
                };
            return (
              <div key={cat.label} className={`rounded-xl border ${row2Pad} ${tone.boxClass}`}>
                <div className="text-[9.5px] font-semibold text-[var(--text-secondary)] leading-tight truncate">
                  {cat.label}
                </div>
                <div className="flex items-baseline justify-between gap-1 mt-0.5">
                  <span
                    className={`font-heading text-[18px] font-bold leading-none ov-tabular ${tone.valueClass}`}
                  >
                    {hasCatValue ? formatKpiNumber(cat.value, '%') : 'N/A'}
                  </span>
                  <span className="text-[8.5px] font-semibold text-[var(--text-muted)] shrink-0">
                    {hasCatValue ? ((cat.value as number) > SOS_TARGET_PCT ? 'OK' : 'LOW') : 'WAIT'}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
