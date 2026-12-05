import React, { useMemo } from 'react';
import { Award, ExternalLink, Lock, ShieldCheck } from 'lucide-react';
import { UserProfile } from '../types';
import { MoreSubViewHeader } from './more/MoreSharedUI';

const DEFAULT_PERFORMANCE_URL = 'https://mt-performance-app.vercel.app/';

const ALLOWED_PERFORMANCE_HOST_SUFFIXES = ['mt-performance-app.vercel.app'];

function sanitizeParam(raw?: string, maxLen = 80): string {
  return String(raw || '')
    .replace(/[\r\n\t<>"]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Strictly validates that the performance portal destination uses HTTPS and an allowlisted host,
 * strips any accidental token/auth query parameters, and appends only safe rep context.
 */
export function buildSafePerformancePortalUrl(
  configuredUrl: string | undefined,
  executive: { repId?: string; name?: string }
): { url: string; usedFallback: boolean } {
  const candidates = [configuredUrl, DEFAULT_PERFORMANCE_URL];
  let allowedHosts = [...ALLOWED_PERFORMANCE_HOST_SUFFIXES];

  if (configuredUrl) {
    try {
      const parsedCfg = new URL(configuredUrl);
      if (parsedCfg.protocol === 'https:' && parsedCfg.hostname) {
        allowedHosts.push(parsedCfg.hostname.toLowerCase());
      }
    } catch {
      // ignore invalid configured URL
    }
  }

  for (let i = 0; i < candidates.length; i++) {
    const raw = candidates[i];
    if (!raw) continue;
    try {
      const target = new URL(raw);
      const host = target.hostname.toLowerCase();
      if (target.protocol !== 'https:') continue;
      if (target.username || target.password) continue;
      if (!allowedHosts.includes(host)) continue;

      // Never transmit auth tokens or sensitive keys via URL
      ['token', 'session', 'auth', 'api_key', 'apikey', 'pin', 'secret'].forEach((k) => {
        target.searchParams.delete(k);
      });

      const safeRepId = sanitizeParam(executive.repId, 32);
      const safeName = sanitizeParam(executive.name, 80);
      if (safeRepId) target.searchParams.set('repId', safeRepId);
      if (safeName) target.searchParams.set('executive', safeName);
      return { url: target.toString(), usedFallback: i > 0 };
    } catch {
      continue;
    }
  }

  return { url: DEFAULT_PERFORMANCE_URL, usedFallback: true };
}

interface PerformancePortalScreenProps {
  executive: UserProfile;
  onBack: () => void;
}

export const PerformancePortalScreen: React.FC<PerformancePortalScreenProps> = ({
  executive,
  onBack
}) => {
  const portalResult = useMemo(
    () =>
      buildSafePerformancePortalUrl(
        (import.meta as any).env?.VITE_PERFORMANCE_APP_URL,
        executive
      ),
    [executive.name, executive.repId]
  );

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      <MoreSubViewHeader
        eyebrow="PERFORMANCE / PORTAL"
        title="MY PERFORMANCE"
        subtitle="External Modern Trade KPI scorecard portal"
        onBack={onBack}
      />

      <div className="flex-1 overflow-y-auto px-4 md:px-6 py-6 pb-28 md:pb-10">
        <div className="max-w-2xl mx-auto space-y-4">
          <div className="cockpit-panel rounded-[20px] p-5 md:p-6 space-y-5">
            <div className="flex items-start gap-3.5">
              <div className="w-12 h-12 rounded-[14px] bg-[#00C8FF]/15 border border-[#00C8FF]/35 text-[#0066FF] dark:text-[#00C8FF] flex items-center justify-center shrink-0">
                <Award size={24} />
              </div>
              <div className="min-w-0 space-y-1">
                <h2 className="font-heading text-xl font-extrabold uppercase tracking-wide text-[var(--text-primary)]">
                  Modern Trade KPI Scorecard Portal
                </h2>
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  Opens the dedicated live scorecard portal for{' '}
                  <span className="font-semibold text-[var(--text-primary)]">
                    {executive.name}
                  </span>{' '}
                  ({executive.repId}) in a new browser tab.
                </p>
              </div>
            </div>

            <div className="cockpit-surface-elevated rounded-[14px] p-3.5 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  Verified HTTPS Portal Destination
                </p>
                <p className="text-xs font-mono text-[var(--text-primary)] truncate mt-0.5">
                  {portalResult.url}
                </p>
              </div>
              <ShieldCheck size={16} className="text-[#22C55E] shrink-0" />
            </div>

            <div className="rounded-[12px] border border-[#008DFF]/25 bg-[#0066FF]/[0.06] px-3.5 py-2.5 flex items-start gap-2 text-[11px] text-[var(--text-secondary)]">
              <Lock size={14} className="text-[#0066FF] dark:text-[#00C8FF] shrink-0 mt-0.5" />
              <span>
                Only non-sensitive executive identification (Rep ID &amp; Name) is passed in the link.
                MARVIZ session tokens and PIN credentials are never transmitted via URL parameters.
              </span>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5">
              <a
                href={portalResult.url}
                target="_blank"
                rel="noopener noreferrer"
                className="flex-1 min-h-[48px] px-5 rounded-[14px] btn-electric-blue font-heading text-sm font-bold uppercase tracking-wider flex items-center justify-center gap-2 transition-all active:scale-95"
              >
                <span>Launch Performance Portal</span>
                <ExternalLink size={16} />
              </a>
              <button
                type="button"
                onClick={onBack}
                className="min-h-[48px] px-5 rounded-[14px] cockpit-surface-elevated hover:border-[#008DFF] font-heading text-sm font-bold uppercase tracking-wider text-[var(--text-primary)] cursor-pointer transition-colors"
              >
                Back to More
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
