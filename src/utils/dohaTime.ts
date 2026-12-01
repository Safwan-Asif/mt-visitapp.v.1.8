/**
 * Canonical Asia/Qatar (UTC+3, Doha) operational date/time utilities.
 * Ensures midnight boundaries (00:00–02:59 Doha time) never fall back to yesterday's UTC date.
 */

export const DOHA_TIME_ZONE = 'Asia/Qatar';

function toValidDate(input?: Date | number | string): Date {
  if (input instanceof Date) {
    return Number.isNaN(input.getTime()) ? new Date() : input;
  }
  if (typeof input === 'number') {
    const d = new Date(input);
    return Number.isNaN(d.getTime()) ? new Date() : d;
  }
  if (typeof input === 'string' && input.trim()) {
    const d = new Date(input);
    return Number.isNaN(d.getTime()) ? new Date() : d;
  }
  return new Date();
}

function getDohaUtcFallback(date: Date): Date {
  // Qatar Standard Time is fixed UTC+3 year-round (no DST)
  return new Date(date.getTime() + 3 * 60 * 60 * 1000);
}

/**
 * Returns YYYY-MM-DD in Asia/Qatar timezone.
 */
export function getDohaDateKey(input?: Date | number | string): string {
  const date = toValidDate(input);
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: DOHA_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(date);
  } catch {
    const shifted = getDohaUtcFallback(date);
    const y = shifted.getUTCFullYear();
    const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    const d = String(shifted.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
}

/**
 * Returns compact YYYYMMDD in Asia/Qatar timezone.
 */
export function getDohaCompactDateKey(input?: Date | number | string): string {
  return getDohaDateKey(input).replace(/-/g, '');
}

/**
 * Returns HH:mm:ss (24-hour) in Asia/Qatar timezone.
 */
export function getDohaTimeKey(input?: Date | number | string): string {
  const date = toValidDate(input);
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: DOHA_TIME_ZONE,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    }).format(date);
  } catch {
    const shifted = getDohaUtcFallback(date);
    return `${String(shifted.getUTCHours()).padStart(2, '0')}:${String(
      shifted.getUTCMinutes()
    ).padStart(2, '0')}:${String(shifted.getUTCSeconds()).padStart(2, '0')}`;
  }
}

/**
 * Returns HH:mm (24-hour) in Asia/Qatar timezone.
 */
export function getDohaClockShort(input?: Date | number | string): string {
  return getDohaTimeKey(input).slice(0, 5);
}

/**
 * Returns lowercase English weekday name in Asia/Qatar timezone.
 */
export function getDohaWeekday(input?: Date | number | string): string {
  const date = toValidDate(input);
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: DOHA_TIME_ZONE,
      weekday: 'long'
    })
      .format(date)
      .toLowerCase();
  } catch {
    const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    return days[getDohaUtcFallback(date).getUTCDay()];
  }
}

/**
 * Returns readable Asia/Qatar timestamp string (YYYY-MM-DD HH:mm:ss) for audit logs/sheets.
 */
export function getDohaTimestampString(input?: Date | number | string): string {
  return `${getDohaDateKey(input)} ${getDohaTimeKey(input)}`;
}
