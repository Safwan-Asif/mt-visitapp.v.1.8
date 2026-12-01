import { useState, useEffect } from 'react';
import { apiFetch } from './authSession';

const DRIVE_FILE_ID_REGEX = /^[a-zA-Z0-9_-]{10,120}$/;

/**
 * Extracts a Google Drive File ID from any common Drive/Googleusercontent URL format:
 * - https://drive.google.com/file/d/<ID>/view?usp=sharing
 * - https://drive.google.com/open?id=<ID>
 * - https://drive.google.com/uc?export=view&id=<ID>
 * - https://drive.google.com/thumbnail?id=<ID>&sz=w1600
 * - https://drive.usercontent.google.com/download?id=<ID>&export=view
 * - https://lh3.googleusercontent.com/d/<ID> or /d/<ID>=w1600
 */
export function extractGoogleDriveFileId(url: string | null | undefined): string {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';

  // Reject data/blob URLs immediately
  if (trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return '';

  // Check explicit bare Drive ID only if it has no slashes/dots/colons
  if (!/[/:.?=&\s]/.test(trimmed) && DRIVE_FILE_ID_REGEX.test(trimmed)) {
    return trimmed;
  }

  // Only inspect Google Drive / Googleusercontent URLs
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return '';
  }

  const host = parsed.hostname.toLowerCase();
  const isGoogleDriveHost =
    host === 'drive.google.com' ||
    host.endsWith('.drive.google.com') ||
    host === 'drive.usercontent.google.com' ||
    host === 'docs.google.com' ||
    host.endsWith('.googleusercontent.com');

  if (!isGoogleDriveHost) return '';

  const matchFileD = parsed.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (matchFileD?.[1] && DRIVE_FILE_ID_REGEX.test(matchFileD[1])) {
    return matchFileD[1];
  }

  const matchShortD = parsed.pathname.match(/\/d\/([a-zA-Z0-9_-]+)/);
  if (matchShortD?.[1]) {
    const cleanId = matchShortD[1].split('=')[0];
    if (DRIVE_FILE_ID_REGEX.test(cleanId)) {
      return cleanId;
    }
  }

  const idParam = parsed.searchParams.get('id');
  if (idParam && DRIVE_FILE_ID_REGEX.test(idParam.trim())) {
    return idParam.trim();
  }

  return '';
}

export function isGoogleDriveImageUrl(url: string | null | undefined): boolean {
  return Boolean(extractGoogleDriveFileId(url));
}

/**
 * Converts any Google Drive view or share link into a directly renderable image URL.
 */
export function toDirectDriveImageUrl(url: string | null | undefined): string {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';

  const fileId = extractGoogleDriveFileId(trimmed);
  if (fileId) {
    return `https://lh3.googleusercontent.com/d/${fileId}`;
  }

  return trimmed;
}

/**
 * Alternative fallback Drive thumbnail URL for rendering in <img> tags.
 */
export function toAlternativeDriveImageUrl(url: string | null | undefined): string {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';

  const fileId = extractGoogleDriveFileId(trimmed);
  if (fileId) {
    return `https://drive.google.com/thumbnail?id=${fileId}&sz=w1600`;
  }

  return trimmed;
}

const MAX_CACHE_ENTRIES = 60;
const driveBlobUrlCache = new Map<string, string>();
const driveInFlightRequests = new Map<string, Promise<string | null>>();

/**
 * Fetches a Google Drive image through the authenticated `/api/drive/image` proxy
 * and caches a same-origin `blob:` URL so <img> tags and <canvas> work reliably
 * without third-party cookie blocking, Referer 403s, or CORS tainting.
 */
export async function resolveDriveImageToBlobUrl(url: string | null | undefined): Promise<string | null> {
  const fileId = extractGoogleDriveFileId(url);
  if (!fileId) return null;

  const cached = driveBlobUrlCache.get(fileId);
  if (cached) return cached;

  const existingPromise = driveInFlightRequests.get(fileId);
  if (existingPromise) return existingPromise;

  const promise = (async () => {
    try {
      const response = await apiFetch(`/api/drive/image?id=${encodeURIComponent(fileId)}`, {
        method: 'GET'
      });
      if (!response.ok) return null;

      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      if (!contentType.startsWith('image/')) return null;

      const blob = await response.blob();
      if (!blob || blob.size === 0) return null;

      const objectUrl = URL.createObjectURL(blob);
      if (driveBlobUrlCache.size >= MAX_CACHE_ENTRIES) {
        const oldestKey = driveBlobUrlCache.keys().next().value;
        if (oldestKey) {
          const oldUrl = driveBlobUrlCache.get(oldestKey);
          if (oldUrl) {
            try {
              URL.revokeObjectURL(oldUrl);
            } catch {}
          }
          driveBlobUrlCache.delete(oldestKey);
        }
      }
      driveBlobUrlCache.set(fileId, objectUrl);
      return objectUrl;
    } catch {
      return null;
    } finally {
      driveInFlightRequests.delete(fileId);
    }
  })();

  driveInFlightRequests.set(fileId, promise);
  return promise;
}

/**
 * React hook that returns a same-origin `blob:` URL for Google Drive links when possible,
 * while retaining fallback support for direct Drive URLs.
 */
export function useResolvedDriveImage(url: string | null | undefined): {
  resolvedUrl: string | undefined;
  isDriveUrl: boolean;
  isResolving: boolean;
} {
  const fileId = extractGoogleDriveFileId(url);
  const [blobUrl, setBlobUrl] = useState<string | null>(() =>
    fileId ? driveBlobUrlCache.get(fileId) || null : null
  );
  const [isResolving, setIsResolving] = useState<boolean>(() =>
    Boolean(fileId && !driveBlobUrlCache.get(fileId))
  );

  useEffect(() => {
    if (!fileId) {
      setBlobUrl(null);
      setIsResolving(false);
      return;
    }

    const cached = driveBlobUrlCache.get(fileId);
    if (cached) {
      setBlobUrl(cached);
      setIsResolving(false);
      return;
    }

    let active = true;
    setIsResolving(true);
    resolveDriveImageToBlobUrl(url)
      .then((resUrl) => {
        if (!active) return;
        setBlobUrl(resUrl);
        setIsResolving(false);
      })
      .catch(() => {
        if (!active) return;
        setIsResolving(false);
      });

    return () => {
      active = false;
    };
  }, [url, fileId]);

  if (!url) {
    return { resolvedUrl: undefined, isDriveUrl: false, isResolving: false };
  }
  if (!fileId) {
    return { resolvedUrl: url, isDriveUrl: false, isResolving: false };
  }

  return {
    resolvedUrl: isResolving ? undefined : (blobUrl || toDirectDriveImageUrl(url) || url),
    isDriveUrl: true,
    isResolving
  };
}
