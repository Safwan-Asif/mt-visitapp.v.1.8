import React, { useEffect, useState } from 'react';
import { Lock, User, Delete, CheckCircle, Sun, Moon, ChevronDown } from 'lucide-react';
import { UserProfile } from '../types';
import { useTheme } from '../ThemeContext';
import {
  getCachedExecutives,
  SyncedExecutiveProfile
} from '../services/pjpService';
import { apiFetch, setAuthSessionToken } from '../utils/authSession';

interface LoginScreenProps {
  onLogin: (user: UserProfile) => void;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({ onLogin }) => {
  const { isDark, toggleTheme } = useTheme();
  const [executives, setExecutives] = useState<SyncedExecutiveProfile[]>(() =>
    getCachedExecutives()
  );
  const [selectedExecutiveUsername, setSelectedExecutiveUsername] = useState<string>(
    () => getCachedExecutives()[0]?.username || ''
  );
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isLoadingRoster, setIsLoadingRoster] = useState(true);
  const [rosterAttempt, setRosterAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    apiFetch('/api/auth/executives')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        const liveExecs: SyncedExecutiveProfile[] = Array.isArray(data.executives)
          ? data.executives
          : [];
        if (liveExecs.length > 0) {
          setExecutives(liveExecs);
          setSelectedExecutiveUsername((prev) =>
            liveExecs.some((e) => e.username === prev) ? prev : liveExecs[0].username
          );
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setIsLoadingRoster(false);
      });
    return () => {
      active = false;
    };
  }, [rosterAttempt]);

  const activeExecutive =
    executives.find((p) => p.username === selectedExecutiveUsername) || executives[0];
  const isPinDisabled = isSubmitting || !activeExecutive;

  const attemptLogin = async (pinStr: string) => {
    if (isSubmitting || !activeExecutive) return;
    if (pinStr.length !== 4) {
      setError('PIN must be 4 digits');
      return;
    }
    setIsSubmitting(true);
    setError(null);
    try {
      const res = await apiFetch('/api/pjp/verify-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: activeExecutive.username, pin: pinStr })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok || !data?.profile) {
        setPin('');
        setError(data?.error || `Invalid PIN for ${activeExecutive?.name || 'Executive'}`);
        return;
      }
      if (data.token) {
        setAuthSessionToken(data.token);
      }
      const profile: UserProfile = {
        name: data.profile.name,
        username: data.profile.username,
        role: data.profile.role,
        territory: data.profile.territory,
        repId: data.profile.repId
      };
      onLogin(profile);
    } catch {
      setPin('');
      setError('Unable to reach authentication server. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleKeyPress = (num: string) => {
    if (isPinDisabled) return;
    if (error) {
      setError(null);
      setPin(num);
      return;
    }
    if (pin.length < 4) {
      const nextPin = pin + num;
      setPin(nextPin);
      setError(null);
      if (nextPin.length === 4) {
        void attemptLogin(nextPin);
      }
    }
  };

  const handleDelete = () => {
    if (isPinDisabled) return;
    setPin((prev) => prev.slice(0, -1));
    setError(null);
  };

  const keyDownHandlerRef = React.useRef<(e: KeyboardEvent) => void>(() => {});
  keyDownHandlerRef.current = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || isPinDisabled) return;
    if (/^[0-9]$/.test(e.key)) {
      e.preventDefault();
      handleKeyPress(e.key);
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      handleDelete();
    } else if (e.key === 'Enter' && pin.length === 4) {
      e.preventDefault();
      void attemptLogin(pin);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => keyDownHandlerRef.current(e);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div className="ov-scope flex-1 w-full h-full overflow-y-auto flex flex-col justify-between md:justify-center p-4 md:p-8 select-none ov-atmospheric-canvas">
      <div className="w-full max-w-sm md:max-w-3xl mx-auto flex flex-col gap-4 md:gap-5 my-auto">
        {/* Top Bar with Brand Tag & Theme Toggle */}
        <div className="flex justify-between items-center px-1">
          <div className="flex items-center gap-2">
            <span
              className={`w-2 h-2 rounded-full ${
                isDark ? 'bg-[#00C8FF] shadow-[0_0_10px_rgba(0,200,255,0.8)]' : 'bg-[#0066FF]'
              }`}
            />
            <span className="text-[11px] font-bold tracking-widest uppercase text-[#0066FF] dark:text-[#00C8FF]">
              Qatar Food Industries
            </span>
          </div>

          <button
            type="button"
            onClick={toggleTheme}
            className="min-h-[40px] px-3 rounded-xl ov-panel hover:brightness-105 transition-[transform,opacity,background-color,border-color,color] duration-150 flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)] cursor-pointer active:scale-95"
            title={isDark ? 'Switch to Frosted Light' : 'Switch to Dark Glass'}
            aria-label={isDark ? 'Switch to Frosted Light' : 'Switch to Dark Glass'}
          >
            {isDark ? (
              <Sun size={14} className="text-[#FFB800]" />
            ) : (
              <Moon size={14} className="text-[#0066FF]" />
            )}
            <span className="text-[11px] font-semibold">
              {isDark ? 'Light' : 'Dark'}
            </span>
          </button>
        </div>

        {/* Main Frosted Glass Login Surface */}
        <div className="ov-panel-elevated rounded-3xl p-5 md:p-8 grid grid-cols-1 md:grid-cols-2 gap-5 md:gap-8 items-center">
          {/* Left Column: Brand & Executive Selector */}
          <div className="flex flex-col items-center md:items-start text-center md:text-left space-y-4">
            <div className="flex items-center gap-3.5">
              <div
                className={`w-14 h-14 rounded-2xl flex flex-col items-center justify-center shadow-lg shrink-0 ${
                  isDark
                    ? 'btn-electric-blue'
                    : 'bg-[#0066FF] text-white shadow-[#0066FF]/25'
                }`}
              >
                <span className="text-sm font-extrabold tracking-wider leading-none">
                  QFI
                </span>
                <span className="text-[8px] font-bold uppercase tracking-widest opacity-85 mt-0.5">
                  MT
                </span>
              </div>
              <div>
                <h1 className="font-heading italic text-2xl md:text-3xl font-extrabold tracking-tight text-[var(--text-primary)]">
                  MARVIZ AI
                </h1>
                <p className="text-xs text-[var(--text-secondary)]">
                  Modern Trade Sales Channel
                </p>
              </div>
            </div>

            {/* Executive Name Selector */}
            <div className="w-full ov-glass-recessed rounded-2xl p-3 flex items-center gap-3">
              <div
                className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                  isDark
                    ? 'bg-[#0066FF]/20 text-[#00C8FF] border border-[#008DFF]/30'
                    : 'bg-[#0066FF]/10 text-[#0066FF] border border-[#0066FF]/15'
                }`}
              >
                <User size={16} />
              </div>

              <div className="flex-1 min-w-0 text-left">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] uppercase font-bold tracking-wider text-[#0066FF] dark:text-[#00C8FF]">
                    Executive
                  </span>
                  <span className="text-[10px] font-mono ov-tabular font-bold text-[var(--text-secondary)]">
                    {activeExecutive?.repId}
                  </span>
                </div>

                <div className="relative mt-0.5 flex items-center">
                  <select
                    value={activeExecutive?.username || ''}
                    disabled={isPinDisabled}
                    onChange={(e) => {
                      setSelectedExecutiveUsername(e.target.value);
                      setPin('');
                      setError(null);
                    }}
                    aria-label="Executive Name"
                    className="w-full appearance-none bg-transparent text-sm font-bold pr-6 focus:outline-none cursor-pointer text-[var(--text-primary)]"
                  >
                    {!activeExecutive && (
                      <option value="">{isLoadingRoster ? 'Loading executives…' : 'No executives available'}</option>
                    )}
                    {executives.map((exec) => (
                      <option
                        key={exec.username}
                        value={exec.username}
                        className={
                          isDark
                            ? 'bg-[#061C35] text-[#F1F5FF]'
                            : 'bg-white text-[#0B1D36]'
                        }
                      >
                        {exec.name}
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    size={15}
                    className="absolute right-0 pointer-events-none text-[var(--accent-cyan)]"
                  />
                </div>
              </div>
            </div>

            {!activeExecutive && (
              <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]" role="status">
                {isLoadingRoster ? 'Loading the executive roster…' : (
                  <>
                    <span>Executive roster is unavailable.</span>
                    <button
                      type="button"
                      className="font-semibold underline"
                      onClick={() => {
                        setIsLoadingRoster(true);
                        setRosterAttempt((attempt) => attempt + 1);
                      }}
                    >
                      Retry
                    </button>
                  </>
                )}
              </div>
            )}

            <p className="hidden md:block text-xs text-[var(--text-secondary)] leading-relaxed">
              Sign in with your 4-digit executive PIN to launch today&apos;s Modern Trade PJP
              route and shelf verification tools.
            </p>
          </div>

          {/* Right Column: PIN Dots, Keypad & Sign In CTA */}
          <div className="flex flex-col items-center space-y-4">
            <div className="flex flex-col items-center space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)]">
                <Lock size={13} className="text-[var(--accent-cyan)]" />
                <span>Enter 4-Digit Security PIN</span>
              </div>

              {/* 4 PIN Dots */}
              <div className="flex items-center gap-4 pt-1">
                {[0, 1, 2, 3].map((index) => {
                  const isFilled = pin.length > index;
                  return (
                    <div
                      key={index}
                      className={`w-3.5 h-3.5 rounded-full transition-[transform,opacity,background-color,border-color,color] duration-150 duration-200 ${
                        isFilled
                          ? isDark
                            ? 'bg-[#00C8FF] scale-110 shadow-[0_0_12px_rgba(0,200,255,0.65)]'
                            : 'bg-[#0066FF] scale-110 shadow-sm'
                          : isDark
                          ? 'bg-[#0B2542] border border-[#104878]'
                          : 'bg-[#0066FF]/10 border border-[#0066FF]/25'
                      }`}
                    />
                  );
                })}
              </div>

              {error && (
                <p className="text-xs font-semibold text-[#EF4444] tracking-wide pt-0.5">
                  {error}
                </p>
              )}
            </div>

            {/* Tactile Frosted Numeric Keypad */}
            <div className="grid grid-cols-3 gap-2 w-full max-w-[276px]">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                <button
                  key={digit}
                  type="button"
                  onClick={() => handleKeyPress(digit)}
                  disabled={isPinDisabled}
                  className="h-12 rounded-2xl ov-glass-recessed hover:border-[#0066FF]/40 dark:hover:border-[#00C8FF]/45 hover:brightness-105 text-base font-bold ov-tabular text-[var(--text-primary)] transition-[transform,opacity,background-color,border-color,color] duration-150 flex items-center justify-center active:scale-95 cursor-pointer"
                >
                  {digit}
                </button>
              ))}

              <div className="h-12 rounded-2xl ov-glass-recessed opacity-40" aria-hidden="true" />

              <button
                type="button"
                onClick={() => handleKeyPress('0')}
                disabled={isPinDisabled}
                className="h-12 rounded-2xl ov-glass-recessed hover:border-[#0066FF]/40 dark:hover:border-[#00C8FF]/45 hover:brightness-105 text-base font-bold ov-tabular text-[var(--text-primary)] transition-[transform,opacity,background-color,border-color,color] duration-150 flex items-center justify-center active:scale-95 cursor-pointer disabled:opacity-60"
              >
                0
              </button>

              <button
                type="button"
                onClick={handleDelete}
                disabled={isPinDisabled}
                className="h-12 rounded-2xl ov-glass-recessed hover:border-rose-500/40 text-[var(--text-secondary)] hover:text-[#EF4444] transition-[transform,opacity,background-color,border-color,color] duration-150 flex items-center justify-center active:scale-95 cursor-pointer disabled:opacity-60"
                aria-label="Delete last digit"
              >
                <Delete size={18} />
              </button>
            </div>

            <button
              type="button"
              onClick={() => attemptLogin(pin)}
              disabled={pin.length !== 4 || isPinDisabled}
              className={`w-full max-w-[276px] min-h-[48px] py-3 rounded-2xl font-bold text-xs tracking-wide transition-[transform,opacity,background-color,border-color,color] duration-150 flex items-center justify-center gap-2 ${
                pin.length === 4 && !isPinDisabled
                  ? isDark
                    ? 'btn-electric-blue active:scale-[0.99] cursor-pointer'
                    : 'bg-[#0066FF] text-white shadow-lg shadow-[#0066FF]/25 hover:brightness-110 active:scale-[0.99] cursor-pointer'
                  : 'ov-glass-recessed text-[var(--text-muted)] cursor-not-allowed opacity-75'
              }`}
            >
              <CheckCircle size={15} />
              <span className="whitespace-nowrap">
                {isSubmitting ? 'Verifying PIN…' : 'Sign In & Start Route'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
