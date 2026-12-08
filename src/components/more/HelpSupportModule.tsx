import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Inbox,
  LifeBuoy,
  Loader2,
  Mail,
  Phone,
  Send
} from 'lucide-react';
import {
  FieldRequest,
  FieldRequestDiagnostics,
  FieldRequestPriority,
  Outlet,
  UserProfile
} from '../../types';
import { createFieldRequest } from '../../services/requestsService';
import { MoreSubViewHeader, formatDateOnly } from './MoreSharedUI';

interface HelpSupportModuleProps {
  executive: UserProfile;
  assignedOutlets?: Outlet[];
  requests?: FieldRequest[];
  onRequestCreated?: (req: FieldRequest) => void;
  onOpenRequests?: () => void;
  onBack: () => void;
}

const QUICK_FAQS = [
  {
    q: 'How are Planogram Compliance bands scored?',
    a: 'Compliant requires 85% or higher, Partial spans 70%–84%, and Non-Compliant is below 70%. Both Brand-wise and Company-wise scores contribute to overall category compliance.'
  },
  {
    q: 'When should I submit a Request instead of editing locally?',
    a: 'Use Requests whenever a store requires a permanent PJP route change, approved planogram revision, POSM replenishment, or SAP outlet metadata correction.'
  },
  {
    q: 'What happens if shelf photos or support tickets are submitted with weak connectivity?',
    a: 'Completed audits and support requests are cached on-device (including IndexedDB attachment storage) and automatically synced to the Google Sheets V2 backend once connectivity stabilizes.'
  }
];

function collectRuntimeDiagnostics(): FieldRequestDiagnostics {
  return {
    appVersion: 'MARVIZ-AI-MW05',
    route: typeof window !== 'undefined' ? window.location.pathname : '/support',
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 180) : 'unknown',
    online: typeof navigator !== 'undefined' ? navigator.onLine : true,
    capturedAt: new Date().toISOString()
  };
}

export const HelpSupportModule: React.FC<HelpSupportModuleProps> = ({
  executive,
  assignedOutlets = [],
  requests = [],
  onRequestCreated,
  onOpenRequests,
  onBack
}) => {
  const [openFaqIdx, setOpenFaqIdx] = useState<number | null>(0);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Only show direct phone/email if explicitly configured via environment variables (no fabricated numbers)
  const configuredPhone = String((import.meta as any).env?.VITE_SUPPORT_CONTACT_PHONE || '').trim();
  const configuredEmail = String((import.meta as any).env?.VITE_SUPPORT_CONTACT_EMAIL || '').trim();

  // Persistent Technical Support ticket composer (routes into MW-01 field_requests)
  const [priority, setPriority] = useState<FieldRequestPriority>('Normal');
  const [outletCode, setOutletCode] = useState<string>('');
  const [issueSummary, setIssueSummary] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitBanner, setSubmitBanner] = useState<{
    tone: 'ok' | 'warn' | 'err';
    text: string;
  } | null>(null);

  const mySupportTickets = useMemo(() => {
    const myRep = String(executive.repId || '').replace(/^#/, '').trim().toLowerCase();
    const myName = String(executive.name || '').trim().toLowerCase();
    return requests
      .filter((r) => {
        if (r.type !== 'Technical Support') return false;
        const rRep = String(r.createdByRepId || '').replace(/^#/, '').trim().toLowerCase();
        const rName = String(r.createdByName || '').trim().toLowerCase();
        return (myRep && rRep === myRep) || (myName && rName === myName);
      })
      .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0))
      .slice(0, 8);
  }, [requests, executive.repId, executive.name]);

  const handleCopy = (label: string, val: string) => {
    try {
      navigator.clipboard.writeText(val);
      setCopiedKey(label);
      window.setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      // ignore
    }
  };

  const handleSubmitTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanDesc = issueSummary.trim();
    if (cleanDesc.length < 8) {
      setSubmitBanner({
        tone: 'err',
        text: 'Please describe the technical issue (at least 8 characters).'
      });
      return;
    }

    setIsSubmitting(true);
    setSubmitBanner(null);

    const matchedOutlet = outletCode
      ? assignedOutlets.find((o) => o.code === outletCode || o.id === outletCode)
      : undefined;

    try {
      const diagnostics = collectRuntimeDiagnostics();
      const result = await createFieldRequest(
        {
          username: executive.username,
          repId: executive.repId,
          name: executive.name,
          role: executive.role
        },
        {
          type: 'Technical Support',
          priority,
          outletId: matchedOutlet?.id || '',
          outletSapCode: matchedOutlet?.code || '',
          outletName: matchedOutlet?.name || 'Application / General',
          description: cleanDesc,
          diagnostics
        }
      );

      if (!result.request) {
        setSubmitBanner({
          tone: 'err',
          text: result.error || 'Unable to submit Technical Support request.'
        });
        return;
      }

      onRequestCreated?.(result.request);
      setIssueSummary('');
      setOutletCode('');
      setPriority('Normal');

      if (result.synced) {
        setSubmitBanner({
          tone: 'ok',
          text: `Ticket ${result.request.referenceCode || result.request.id} logged to Field Requests with device diagnostics.`
        });
      } else {
        setSubmitBanner({
          tone: 'warn',
          text: `Ticket ${result.request.referenceCode || result.request.id} saved on device and queued for sync (${result.error || 'offline'}).`
        });
      }
    } catch (err: any) {
      setSubmitBanner({
        tone: 'err',
        text: err?.message || 'Unable to submit Technical Support request.'
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const statusTone = (status: FieldRequest['status']) => {
    switch (status) {
      case 'Completed':
      case 'Approved':
        return 'bg-emerald-500/15 text-emerald-700 dark:text-[#22C55E] border-emerald-500/35';
      case 'Rejected':
        return 'bg-rose-500/15 text-rose-700 dark:text-[#FF3B5C] border-rose-500/35';
      case 'Cancelled':
        return 'bg-slate-500/15 text-slate-600 dark:text-slate-400 border-slate-500/35';
      default:
        return 'bg-amber-500/15 text-amber-700 dark:text-[#FFB800] border-amber-500/35';
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      <MoreSubViewHeader
        eyebrow="PREFERENCES & SUPPORT / ASSISTANCE"
        title="HELP & SUPPORT"
        subtitle="Technical support tickets & Modern Trade field SOPs"
        onBack={onBack}
      />

      <div className="flex-1 overflow-y-auto px-4 md:px-6 py-4 pb-28 md:pb-8">
        <div className="max-w-3xl mx-auto space-y-4">
          {/* Persistent Technical Support Ticket Submission (Unified MW-01 Field Requests) */}
          <section className="cockpit-panel rounded-[16px] p-4 md:p-5 space-y-4 border-[#008DFF]/35">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#0066FF] dark:text-[#00C8FF]">
                  PERSISTENT TECHNICAL SUPPORT
                </p>
                <h2 className="font-heading text-2xl font-extrabold uppercase text-[var(--text-primary)] mt-0.5">
                  Report a Technical Issue
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  Routed directly into the MARVIZ Field Requests workflow with automatic app diagnostics.
                </p>
              </div>
              <div className="w-11 h-11 rounded-[14px] bg-[#0066FF]/15 border border-[#008DFF]/40 flex items-center justify-center text-[#0066FF] dark:text-[#00C8FF] shrink-0">
                <LifeBuoy size={20} />
              </div>
            </div>

            {submitBanner && (
              <div
                className={`rounded-[12px] px-3.5 py-2.5 text-xs flex items-start gap-2 border ${
                  submitBanner.tone === 'ok'
                    ? 'bg-emerald-500/12 border-emerald-500/40 text-emerald-700 dark:text-[#22C55E]'
                    : submitBanner.tone === 'warn'
                    ? 'bg-amber-500/12 border-amber-500/40 text-amber-700 dark:text-[#FFB800]'
                    : 'bg-rose-500/12 border-rose-500/40 text-rose-700 dark:text-[#FF3B5C]'
                }`}
              >
                {submitBanner.tone === 'ok' ? (
                  <CheckCircle2 size={15} className="shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle size={15} className="shrink-0 mt-0.5" />
                )}
                <span>{submitBanner.text}</span>
              </div>
            )}

            <form onSubmit={handleSubmitTicket} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)] block mb-1">
                    Priority
                  </label>
                  <select
                    value={priority}
                    onChange={(e) => setPriority(e.target.value as FieldRequestPriority)}
                    className="w-full min-h-[42px] rounded-[12px] cockpit-surface-elevated px-3 text-xs font-semibold text-[var(--text-primary)]"
                  >
                    <option value="Normal">Normal</option>
                    <option value="High">High</option>
                    <option value="Urgent">Urgent</option>
                  </select>
                </div>

                <div>
                  <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)] block mb-1">
                    Affected Outlet (Optional)
                  </label>
                  <select
                    value={outletCode}
                    onChange={(e) => setOutletCode(e.target.value)}
                    className="w-full min-h-[42px] rounded-[12px] cockpit-surface-elevated px-3 text-xs font-semibold text-[var(--text-primary)]"
                  >
                    <option value="">App-wide / Not outlet specific</option>
                    {assignedOutlets.map((o) => (
                      <option key={o.id} value={o.code || o.id}>
                        {o.name} {o.code ? `(SAP ${o.code})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)] block mb-1">
                  Issue Description
                </label>
                <textarea
                  value={issueSummary}
                  onChange={(e) => setIssueSummary(e.target.value)}
                  rows={3}
                  maxLength={1200}
                  placeholder="Describe what happened, which screen you were on, and any error message shown..."
                  className="w-full rounded-[12px] cockpit-surface-elevated px-3.5 py-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[#008DFF]"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-[var(--text-muted)]">
                  Auto-attached: route, viewport, connectivity &amp; browser metadata.
                </span>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="min-h-[44px] px-5 rounded-[12px] btn-electric-blue font-heading text-sm font-bold uppercase tracking-wider inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
                >
                  {isSubmitting ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />}
                  <span>Submit Support Ticket</span>
                </button>
              </div>
            </form>
          </section>

          {/* User's Recent Technical Support Tickets */}
          <section className="cockpit-panel rounded-[16px] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Inbox size={16} className="text-[#0066FF] dark:text-[#00C8FF]" />
                <h3 className="font-heading text-base font-bold uppercase tracking-wider text-[var(--text-primary)]">
                  My Technical Support Tickets ({mySupportTickets.length})
                </h3>
              </div>
              {onOpenRequests && (
                <button
                  type="button"
                  onClick={onOpenRequests}
                  className="text-xs font-semibold text-[#0066FF] dark:text-[#00C8FF] hover:underline cursor-pointer"
                >
                  Open Full Requests Queue
                </button>
              )}
            </div>

            {mySupportTickets.length === 0 ? (
              <p className="text-xs text-[var(--text-secondary)]">
                No technical support tickets submitted yet. Any ticket you submit above is persisted in Field Requests and visible to supervisors.
              </p>
            ) : (
              <div className="space-y-2">
                {mySupportTickets.map((t) => (
                  <div
                    key={t.id}
                    className="cockpit-surface-elevated rounded-[12px] p-3 space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-mono font-bold text-[var(--text-primary)]">
                        {t.id} · {t.priority}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-[6px] border text-[10px] font-bold uppercase ${statusTone(
                          t.status
                        )}`}
                      >
                        {t.status}
                      </span>
                    </div>
                    <p className="text-xs text-[var(--text-primary)]">{t.description}</p>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                      <span>{formatDateOnly(t.createdAt)}</span>
                      {t.managerRemarks && (
                        <span className="text-[#0066FF] dark:text-[#00C8FF]">
                          Supervisor: {t.managerRemarks}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Optional Direct Support Contact (rendered ONLY when explicitly configured via env) */}
          {(configuredPhone || configuredEmail) && (
            <section className="cockpit-panel rounded-[16px] p-4 space-y-3">
              <h3 className="font-heading text-base font-bold uppercase tracking-wider text-[var(--text-primary)]">
                Configured Support Desk Channels
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {configuredPhone && (
                  <div className="cockpit-surface-elevated rounded-[14px] p-3 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                        Direct Phone
                      </p>
                      <a
                        href={`tel:${configuredPhone.replace(/\s+/g, '')}`}
                        className="text-xs font-mono font-bold text-[var(--text-primary)] hover:text-[#00C8FF] ov-tabular"
                      >
                        {configuredPhone}
                      </a>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <a
                        href={`tel:${configuredPhone.replace(/\s+/g, '')}`}
                        className="min-h-[38px] min-w-[38px] rounded-[10px] bg-[#0066FF]/15 text-[#0066FF] dark:text-[#00C8FF] flex items-center justify-center"
                        aria-label="Call Support"
                      >
                        <Phone size={15} />
                      </a>
                      <button
                        type="button"
                        onClick={() => handleCopy('phone', configuredPhone)}
                        className="min-h-[38px] min-w-[38px] rounded-[10px] cockpit-panel flex items-center justify-center text-[var(--text-secondary)] cursor-pointer"
                        aria-label="Copy Phone"
                      >
                        {copiedKey === 'phone' ? <Check size={14} /> : <Copy size={14} />}
                      </button>
                    </div>
                  </div>
                )}

                {configuredEmail && (
                  <div className="cockpit-surface-elevated rounded-[14px] p-3 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                        Support Email
                      </p>
                      <a
                        href={`mailto:${configuredEmail}`}
                        className="text-xs font-semibold text-[var(--text-primary)] hover:text-[#00C8FF] truncate block"
                      >
                        {configuredEmail}
                      </a>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <a
                        href={`mailto:${configuredEmail}`}
                        className="min-h-[38px] min-w-[38px] rounded-[10px] bg-[#0066FF]/15 text-[#0066FF] dark:text-[#00C8FF] flex items-center justify-center"
                        aria-label="Email Support"
                      >
                        <Mail size={15} />
                      </a>
                      <button
                        type="button"
                        onClick={() => handleCopy('email', configuredEmail)}
                        className="min-h-[38px] min-w-[38px] rounded-[10px] cockpit-panel flex items-center justify-center text-[var(--text-secondary)] cursor-pointer"
                        aria-label="Copy Email"
                      >
                        {copiedKey === 'email' ? <Check size={14} /> : <Copy size={14} />}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </section>
          )}

          {/* Quick SOP Reference */}
          <section className="cockpit-panel rounded-[16px] overflow-hidden divide-y divide-[#D5E2F2] dark:divide-[#104878]/80">
            <div className="px-4 py-3">
              <h3 className="font-heading text-base font-bold uppercase tracking-wider text-[var(--text-primary)]">
                Quick Field Reference
              </h3>
            </div>
            {QUICK_FAQS.map((faq, idx) => {
              const isOpen = openFaqIdx === idx;
              return (
                <div key={faq.q}>
                  <button
                    type="button"
                    onClick={() => setOpenFaqIdx(isOpen ? null : idx)}
                    className="w-full px-4 py-3.5 text-left flex items-center justify-between gap-3 cursor-pointer hover:bg-[#0066FF]/[0.04]"
                  >
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      {faq.q}
                    </span>
                    <ChevronDown
                      size={16}
                      className={`text-[var(--text-muted)] shrink-0 transition-transform ${
                        isOpen ? 'rotate-180 text-[#00C8FF]' : ''
                      }`}
                    />
                  </button>
                  {isOpen && (
                    <div className="px-4 pb-3.5 text-xs text-[var(--text-secondary)] leading-relaxed">
                      {faq.a}
                    </div>
                  )}
                </div>
              );
            })}
          </section>
        </div>
      </div>
    </div>
  );
};
