/// <reference types="google.maps" />
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { apiFetch } from '../utils/authSession';
import {
  APIProvider,
  Map as GoogleMap,
  AdvancedMarker,
  Polyline,
  useMap,
  useMapsLibrary,
  useApiLoadingStatus,
  APILoadingStatus,
  ColorScheme,
  RenderingType
} from '@vis.gl/react-google-maps';
import {
  Navigation,
  MapPin,
  Loader2,
  Maximize2,
  Crosshair,
  Layers,
  Plus,
  Minus,
  Check
} from 'lucide-react';
import { Outlet } from '../types';
import { decodeEncodedPolyline } from '../utils/dohaCoords';

export interface PjpMapOutletItem {
  outlet: Outlet;
  coords: { lat: number; lng: number };
  stopNumber?: number;
  legDistanceMeters?: number;
  legDurationSeconds?: number;
}

interface PjpGoogleMapProps {
  items: PjpMapOutletItem[];
  selectedOutletId: string | null;
  onSelectOutletId: (id: string) => void;
  origin?: { lat: number; lng: number; source: 'gps' | 'old_doha_port' } | null;
  encodedPolyline?: string;
  isOptimizedRoute?: boolean;
  isFetchingRoute?: boolean;
  isDark: boolean;
  hasBottomOverlay?: boolean;
  onRequestRefreshOrigin?: () => void;
  className?: string;
}

const DOHA_DEFAULT_CENTER = { lat: 25.2854, lng: 51.531 };

/**
 * Clean Light Mode map style: hides all shops, hospitals, businesses,
 * restaurants, attractions, and transit POIs so only clean roads,
 * water, subtle district labels, outlet pins, and the PJP route line appear.
 */
const CLEAN_LIGHT_MAP_STYLES: google.maps.MapTypeStyle[] = [
  { elementType: 'geometry', stylers: [{ color: '#f1f5f9' }] },
  { elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#64748b' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#ffffff' }, { weight: 3 }] },
  { featureType: 'poi', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.business', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.medical', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.school', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.place_of_worship', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.government', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.attraction', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.sports_complex', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.park', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.park', elementType: 'geometry', stylers: [{ color: '#e6eff7' }] },
  { featureType: 'transit', stylers: [{ visibility: 'off' }] },
  { featureType: 'transit.station', stylers: [{ visibility: 'off' }] },
  { featureType: 'transit.station.airport', stylers: [{ visibility: 'off' }] },
  { featureType: 'transit.station.rail', stylers: [{ visibility: 'off' }] },
  { featureType: 'transit.line', stylers: [{ visibility: 'off' }] },
  { featureType: 'administrative.land_parcel', stylers: [{ visibility: 'off' }] },
  { featureType: 'administrative.neighborhood', elementType: 'labels.text.fill', stylers: [{ color: '#475569' }] },
  { featureType: 'administrative.locality', elementType: 'labels.text.fill', stylers: [{ color: '#334155' }] },
  { featureType: 'landscape.man_made', elementType: 'geometry.fill', stylers: [{ color: '#e8eef5' }] },
  { featureType: 'landscape.man_made', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#ffffff' }] },
  { featureType: 'road', elementType: 'geometry.stroke', stylers: [{ color: '#dbe4f0' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#e2ecff' }] },
  { featureType: 'road.highway', elementType: 'geometry.stroke', stylers: [{ color: '#bfd4f7' }] },
  { featureType: 'road.arterial', elementType: 'labels.text.fill', stylers: [{ color: '#64748b' }] },
  { featureType: 'road.local', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#d7e6f7' }] },
  { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: '#6482a6' }] }
];

/**
 * Clean Dark Mode map style: midnight cockpit palette with all
 * distracting POIs & transit labels hidden.
 */
const CLEAN_DARK_MAP_STYLES: google.maps.MapTypeStyle[] = [
  { elementType: 'geometry', stylers: [{ color: '#071428' }] },
  { elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#647d9e' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#040d1b' }, { weight: 3 }] },
  { featureType: 'poi', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.park', elementType: 'geometry', stylers: [{ color: '#091b33' }] },
  { featureType: 'transit', stylers: [{ visibility: 'off' }] },
  { featureType: 'administrative.land_parcel', stylers: [{ visibility: 'off' }] },
  { featureType: 'administrative.neighborhood', elementType: 'labels.text.fill', stylers: [{ color: '#8ba3c4' }] },
  { featureType: 'administrative.locality', elementType: 'labels.text.fill', stylers: [{ color: '#a5b8d5' }] },
  { featureType: 'landscape.man_made', elementType: 'geometry.fill', stylers: [{ color: '#0a1b34' }] },
  { featureType: 'landscape.man_made', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#112645' }] },
  { featureType: 'road', elementType: 'geometry.stroke', stylers: [{ color: '#0a1930' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#193763' }] },
  { featureType: 'road.highway', elementType: 'geometry.stroke', stylers: [{ color: '#104878' }] },
  { featureType: 'road.local', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#020a18' }] },
  { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: '#3b587d' }] }
];

function supportsHardwareWebGL(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    const attrs: WebGLContextAttributes = { failIfMajorPerformanceCaveat: true };
    const gl =
      (canvas.getContext('webgl2', attrs) as WebGL2RenderingContext | null) ||
      (canvas.getContext('webgl', attrs) as WebGLRenderingContext | null);
    if (!gl) return false;
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    if (debugInfo) {
      const renderer = String(
        gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) || ''
      ).toLowerCase();
      if (
        renderer.includes('swiftshader') ||
        renderer.includes('llvmpipe') ||
        renderer.includes('software')
      ) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

let cachedMapsConfig: { apiKey: string; mapId: string } | null = null;
let inflightConfigPromise: Promise<{ apiKey: string; mapId: string }> | null = null;

const MapQuotaMonitor: React.FC = () => {
  const status = useApiLoadingStatus();
  useEffect(() => {
    if (status === APILoadingStatus.AUTH_FAILURE) {
      window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
    }
  }, [status]);
  return null;
};

interface OverlayPortalMarkerProps {
  position: { lat: number; lng: number };
  zIndex?: number;
  anchor?: 'bottom' | 'center';
  children: React.ReactNode;
}

const OverlayPortalMarker: React.FC<OverlayPortalMarkerProps> = ({
  position,
  zIndex = 20,
  anchor = 'bottom',
  children
}) => {
  const map = useMap();
  const mapsLib = useMapsLibrary('maps');
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const overlayRef = useRef<google.maps.OverlayView | null>(null);
  const latestRef = useRef({ position, zIndex, anchor });
  latestRef.current = { position, zIndex, anchor };

  useEffect(() => {
    if (!map || !mapsLib || typeof google === 'undefined' || !google.maps?.OverlayView) return;

    const div = document.createElement('div');
    div.style.position = 'absolute';
    div.style.transform =
      latestRef.current.anchor === 'center' ? 'translate(-50%, -50%)' : 'translate(-50%, -100%)';
    div.style.zIndex = String(latestRef.current.zIndex);
    div.style.pointerEvents = 'auto';

    if (typeof google.maps.OverlayView.preventMapHitsFrom === 'function') {
      google.maps.OverlayView.preventMapHitsFrom(div);
    }

    class ReactPinOverlay extends google.maps.OverlayView {
      onAdd() {
        const panes = this.getPanes();
        panes?.overlayMouseTarget.appendChild(div);
      }

      draw() {
        const projection = this.getProjection();
        if (!projection) return;
        const { position: pos, zIndex: z, anchor: anc } = latestRef.current;
        const pt = projection.fromLatLngToDivPixel(new google.maps.LatLng(pos.lat, pos.lng));
        if (!pt) return;
        div.style.left = `${pt.x}px`;
        div.style.top = `${pt.y}px`;
        div.style.zIndex = String(z);
        div.style.transform =
          anc === 'center' ? 'translate(-50%, -50%)' : 'translate(-50%, -100%)';
      }

      onRemove() {
        if (div.parentNode) {
          div.parentNode.removeChild(div);
        }
      }
    }

    const overlay = new ReactPinOverlay();
    overlay.setMap(map);
    overlayRef.current = overlay;
    setContainer(div);

    return () => {
      overlay.setMap(null);
      overlayRef.current = null;
      setContainer(null);
    };
  }, [map, mapsLib]);

  useEffect(() => {
    overlayRef.current?.draw();
  }, [position.lat, position.lng, zIndex, anchor]);

  if (!container) return null;
  return createPortal(children, container);
};

interface ViewportControllerProps {
  items: PjpMapOutletItem[];
  origin?: { lat: number; lng: number; source: 'gps' | 'old_doha_port' } | null;
  decodedPath: Array<{ lat: number; lng: number }>;
  encodedPolyline?: string;
  selectedOutletId: string | null;
  hasBottomOverlay: boolean;
  fitTriggerNonce: number;
  centerOriginNonce: number;
  zoomDeltaRequest: { delta: number; nonce: number } | null;
}

const MapViewportController: React.FC<ViewportControllerProps> = ({
  items,
  origin,
  decodedPath,
  encodedPolyline,
  selectedOutletId,
  hasBottomOverlay,
  fitTriggerNonce,
  centerOriginNonce,
  zoomDeltaRequest
}) => {
  const map = useMap();
  const coreLib = useMapsLibrary('core');
  const prevSelectionRef = useRef<string | null>(null);
  const lastFitSignatureRef = useRef<string>('');
  const lastZoomNonceRef = useRef<number>(0);

  const fitFullRoute = useCallback(() => {
    if (!map || !coreLib) return;
    const bounds = new coreLib.LatLngBounds();
    let count = 0;

    if (origin) {
      bounds.extend({ lat: origin.lat, lng: origin.lng });
      count++;
    }

    items.forEach((item) => {
      bounds.extend(item.coords);
      count++;
    });

    if (decodedPath.length > 0) {
      const step = Math.max(1, Math.floor(decodedPath.length / 24));
      for (let i = 0; i < decodedPath.length; i += step) {
        bounds.extend(decodedPath[i]);
      }
    }

    if (count === 1) {
      const target = items[0]?.coords || origin || DOHA_DEFAULT_CENTER;
      map.setCenter(target);
      map.setZoom(13);
      if (hasBottomOverlay) {
        map.panBy(0, 44);
      }
    } else if (count > 1) {
      map.fitBounds(bounds, {
        top: 62,
        right: 64,
        bottom: hasBottomOverlay ? 148 : 48,
        left: 48
      });
    }
  }, [map, coreLib, items, origin, decodedPath, hasBottomOverlay]);

  // Fit bounds when route geometry or stop list changes
  useEffect(() => {
    if (!map || !coreLib || items.length === 0) return;

    const fitSignature = `${encodedPolyline ? encodedPolyline.slice(0, 24) : 'seq'}|${
      origin ? `${origin.lat.toFixed(3)},${origin.lng.toFixed(3)}` : 'no-origin'
    }|${items.map((i) => i.outlet.id).join(',')}|${hasBottomOverlay ? 'mob' : 'desk'}`;

    if (lastFitSignatureRef.current === fitSignature) return;
    lastFitSignatureRef.current = fitSignature;
    fitFullRoute();
  }, [map, coreLib, items, origin, encodedPolyline, hasBottomOverlay, fitFullRoute]);

  // Imperative Fit Full Route trigger
  useEffect(() => {
    if (fitTriggerNonce === 0) return;
    fitFullRoute();
  }, [fitTriggerNonce, fitFullRoute]);

  // Imperative Center on GPS / Origin trigger
  useEffect(() => {
    if (!map || centerOriginNonce === 0 || !origin) return;
    map.panTo({ lat: origin.lat, lng: origin.lng });
    const z = map.getZoom();
    if (typeof z === 'number' && z < 13) {
      map.setZoom(13);
    }
  }, [map, centerOriginNonce, origin]);

  // Imperative Zoom +/- controls
  useEffect(() => {
    if (!map || !zoomDeltaRequest || zoomDeltaRequest.nonce === lastZoomNonceRef.current) return;
    lastZoomNonceRef.current = zoomDeltaRequest.nonce;
    const currentZoom = map.getZoom() ?? 12;
    map.setZoom(Math.min(19, Math.max(8, currentZoom + zoomDeltaRequest.delta)));
  }, [map, zoomDeltaRequest]);

  // Smoothly pan to newly selected outlet with bottom-card clearance
  useEffect(() => {
    if (!map || !selectedOutletId) return;
    if (prevSelectionRef.current === null) {
      prevSelectionRef.current = selectedOutletId;
      return;
    }
    if (prevSelectionRef.current === selectedOutletId) return;
    prevSelectionRef.current = selectedOutletId;

    const target = items.find((i) => i.outlet.id === selectedOutletId);
    if (target) {
      map.panTo(target.coords);
      const currentZoom = map.getZoom();
      if (typeof currentZoom === 'number' && currentZoom < 13) {
        map.setZoom(13);
      }
      if (hasBottomOverlay) {
        window.setTimeout(() => {
          map.panBy(0, 44);
        }, 60);
      }
    }
  }, [map, selectedOutletId, items, hasBottomOverlay]);

  return null;
};

const MarvizOutletPinVisual: React.FC<{
  item: PjpMapOutletItem;
  isSelected: boolean;
  onSelect: () => void;
}> = ({ item, isSelected, onSelect }) => {
  const { outlet, stopNumber } = item;
  const doneCategories = Object.values(outlet.progress).filter((s) => s === 'Completed').length;
  const isDone = doneCategories === 3;
  const isInProgress = doneCategories > 0 && !isDone;

  const badgeTone = isSelected
    ? 'bg-[#0066FF] border-[#00C8FF] text-white shadow-[0_0_0_4px_rgba(0,200,255,0.28),0_8px_20px_rgba(0,102,255,0.55)] scale-115'
    : isDone
    ? 'bg-[#16A34A] border-[#86EFAC] text-white shadow-[0_6px_16px_rgba(22,163,74,0.45)]'
    : isInProgress
    ? 'bg-[#D97706] border-[#FDE68A] text-white shadow-[0_6px_16px_rgba(217,119,6,0.45)]'
    : 'bg-white dark:bg-[#0B2542] border-[#0066FF]/75 dark:border-[#3B82F6]/65 text-[#0B1D36] dark:text-[#F1F5FF] shadow-[0_6px_14px_rgba(11,29,54,0.2)] dark:shadow-[0_6px_14px_rgba(2,13,31,0.5)]';

  const pointerTone = isSelected
    ? 'border-t-[#00C8FF]'
    : isDone
    ? 'border-t-[#86EFAC]'
    : isInProgress
    ? 'border-t-[#FDE68A]'
    : 'border-t-[#0066FF]/75 dark:border-t-[#3B82F6]/70';

  const labelText = typeof stopNumber === 'number' ? String(stopNumber).padStart(2, '0') : '•';

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
      aria-label={`Stop ${labelText}: ${outlet.name}`}
      className="group relative flex flex-col items-center cursor-pointer focus:outline-none select-none"
    >
      <div
        className={`relative min-w-[34px] h-[34px] px-1.5 rounded-full border-2 flex items-center justify-center font-heading font-extrabold text-[13px] tracking-tight tabular-nums transition-transform duration-150 group-hover:scale-110 ${badgeTone}`}
      >
        {isDone && !isSelected ? (
          <Check size={14} strokeWidth={3} />
        ) : (
          <span>{labelText}</span>
        )}
      </div>
      <div
        className={`w-0 h-0 border-l-[6px] border-r-[6px] border-t-[7px] border-l-transparent border-r-transparent -mt-[1px] ${pointerTone}`}
      />
    </button>
  );
};

const OriginBeaconVisual: React.FC<{ source: 'gps' | 'old_doha_port' }> = ({ source }) => (
  <div
    title={source === 'gps' ? 'Start: Current GPS Location' : 'Start: Old Doha Port'}
    className="relative flex items-center justify-center pointer-events-none select-none"
  >
    <span className="absolute w-9 h-9 rounded-full bg-[#00C8FF]/25 animate-ping" />
    <span className="relative px-2 py-1 rounded-full bg-[#0284C7] border-2 border-white text-white font-heading font-extrabold text-[10px] tracking-wider shadow-lg">
      {source === 'gps' ? 'GPS' : 'START'}
    </span>
  </div>
);

export const PjpGoogleMap: React.FC<PjpGoogleMapProps> = ({
  items,
  selectedOutletId,
  onSelectOutletId,
  origin,
  encodedPolyline,
  isOptimizedRoute = false,
  isFetchingRoute = false,
  isDark,
  hasBottomOverlay = false,
  onRequestRefreshOrigin,
  className = ''
}) => {
  const envKey = ((import.meta as any).env?.VITE_GOOGLE_MAPS_API_KEY || '').trim();
  const envMapId = ((import.meta as any).env?.VITE_GOOGLE_MAPS_MAP_ID || '').trim();
  const [apiKey, setApiKey] = useState<string>(cachedMapsConfig?.apiKey || envKey || '');
  const [mapId, setMapId] = useState<string>(cachedMapsConfig?.mapId || envMapId || 'DEMO_MAP_ID');
  const [keyLoading, setKeyLoading] = useState<boolean>(!(cachedMapsConfig?.apiKey || envKey));
  const [mapViewStyle, setMapViewStyle] = useState<'clean' | 'satellite'>('clean');
  const [fitTriggerNonce, setFitTriggerNonce] = useState(0);
  const [centerOriginNonce, setCenterOriginNonce] = useState(0);
  const [zoomDeltaRequest, setZoomDeltaRequest] = useState<{ delta: number; nonce: number } | null>(
    null
  );

  const canUseHardwareWebGL = useMemo(() => supportsHardwareWebGL(), []);
  // Use Cloud-based mapId in Dark Mode when configured; in Light Mode omit mapId/colorScheme
  // so CLEAN_LIGHT_MAP_STYLES applies cleanly and suppresses all hospitals, airports, shops, and POIs.
  const hasCustomCloudMapId = Boolean(mapId && mapId !== 'DEMO_MAP_ID');
  const useCloudVectorMap = Boolean(hasCustomCloudMapId && isDark);
  const activeMapStyles = useMemo(() => {
    if (mapViewStyle === 'satellite') return undefined;
    return isDark ? CLEAN_DARK_MAP_STYLES : CLEAN_LIGHT_MAP_STYLES;
  }, [mapViewStyle, isDark]);

  const decodedPath = useMemo(
    () => (encodedPolyline ? decodeEncodedPolyline(encodedPolyline) : []),
    [encodedPolyline]
  );

  const fallbackSequencePath = useMemo(() => {
    if (decodedPath.length > 1 || items.length === 0) return [];
    const pts: Array<{ lat: number; lng: number }> = [];
    if (origin) {
      pts.push({ lat: origin.lat, lng: origin.lng });
    }
    items.forEach((it) => pts.push(it.coords));
    return pts.length > 1 ? pts : [];
  }, [decodedPath.length, items, origin]);

  useEffect(() => {
    if (apiKey && (cachedMapsConfig?.mapId || envMapId)) {
      cachedMapsConfig = { apiKey, mapId: cachedMapsConfig?.mapId || envMapId || 'DEMO_MAP_ID' };
      setKeyLoading(false);
      return;
    }

    let cancelled = false;
    if (!inflightConfigPromise) {
      inflightConfigPromise = apiFetch('/api/maps/config')
        .then(async (r) => {
          const ct = r.headers.get('content-type') || '';
          if (!r.ok || !ct.includes('application/json')) {
            return { apiKey: envKey, mapId: envMapId || 'DEMO_MAP_ID' };
          }
          const d = await r.json();
          return {
            apiKey: String(d?.apiKey || envKey || '').trim(),
            mapId: String(d?.mapId || envMapId || 'DEMO_MAP_ID').trim() || 'DEMO_MAP_ID'
          };
        })
        .catch(() => ({ apiKey: envKey, mapId: envMapId || 'DEMO_MAP_ID' }));
    }

    inflightConfigPromise.then((resolved) => {
      if (cancelled) return;
      cachedMapsConfig = resolved;
      if (!apiKey) setApiKey(resolved.apiKey);
      if (!envMapId && resolved.mapId) setMapId(resolved.mapId);
      setKeyLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [apiKey, envKey, envMapId]);

  const handleMarkerSelect = useCallback(
    (id: string) => {
      onSelectOutletId(id);
    },
    [onSelectOutletId]
  );

  const initialCenter = useMemo(() => {
    if (selectedOutletId) {
      const found = items.find((i) => i.outlet.id === selectedOutletId);
      if (found) return found.coords;
    }
    return items[0]?.coords || DOHA_DEFAULT_CENTER;
  }, [items, selectedOutletId]);

  if (keyLoading) {
    return (
      <div
        className={`w-full h-full min-h-[240px] rounded-2xl glass-subtle flex flex-col items-center justify-center gap-2 text-xs text-[var(--text-secondary)] ${className}`}
      >
        <Loader2 size={20} className="animate-spin text-[var(--accent-primary)]" />
        <span>Loading Google Map...</span>
      </div>
    );
  }

  if (!apiKey) {
    return (
      <div
        className={`w-full h-full min-h-[240px] rounded-2xl glass-subtle flex flex-col items-center justify-center gap-2 p-4 text-center ${className}`}
      >
        <MapPin size={22} className="text-[var(--accent-primary)] opacity-60" />
        <p className="text-xs font-bold text-[var(--text-primary)]">Google Map Unavailable</p>
        <p className="text-[11px] text-[var(--text-secondary)] max-w-[260px]">
          Configure a Google Maps API key to preview outlet pins and driving routes.
        </p>
      </div>
    );
  }

  const routeLineColor = isDark ? '#00C8FF' : '#0066FF';
  const routeGlowColor = isDark ? '#0066FF' : '#3B82F6';

  return (
    <div
      className={`w-full h-full min-h-[240px] rounded-2xl overflow-hidden border border-[var(--border-glass)] relative ${className}`}
    >
      <APIProvider apiKey={apiKey} language="en" region="QA" libraries={['marker', 'geometry']}>
        <MapQuotaMonitor />
        <GoogleMap
          key={useCloudVectorMap ? `${mapId}-dark` : `clean-${isDark ? 'dark' : 'light'}`}
          mapId={useCloudVectorMap ? mapId : undefined}
          renderingType={
            useCloudVectorMap && canUseHardwareWebGL ? RenderingType.VECTOR : undefined
          }
          mapTypeId={mapViewStyle === 'satellite' ? 'satellite' : 'roadmap'}
          styles={useCloudVectorMap ? undefined : activeMapStyles}
          defaultCenter={initialCenter}
          defaultZoom={12}
          gestureHandling="greedy"
          clickableIcons={false}
          disableDefaultUI
          colorScheme={useCloudVectorMap ? ColorScheme.DARK : undefined}
          internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
          style={{ width: '100%', height: '100%' }}
        >
          <MapViewportController
            items={items}
            origin={origin}
            decodedPath={decodedPath}
            encodedPolyline={encodedPolyline}
            selectedOutletId={selectedOutletId}
            hasBottomOverlay={hasBottomOverlay}
            fitTriggerNonce={fitTriggerNonce}
            centerOriginNonce={centerOriginNonce}
            zoomDeltaRequest={zoomDeltaRequest}
          />

          {/* Road-hugging Google Routes API polyline */}
          {decodedPath.length > 1 && (
            <>
              <Polyline
                path={decodedPath}
                strokeColor={routeGlowColor}
                strokeOpacity={0.28}
                strokeWeight={9}
                zIndex={1}
              />
              <Polyline
                path={decodedPath}
                strokeColor={routeLineColor}
                strokeOpacity={0.95}
                strokeWeight={4.5}
                zIndex={2}
              />
            </>
          )}

          {/* Offline / loading dashed fallback sequence line so stops are always connected */}
          {decodedPath.length <= 1 && fallbackSequencePath.length > 1 && (
            <Polyline
              path={fallbackSequencePath}
              strokeColor={routeLineColor}
              strokeOpacity={0}
              strokeWeight={3}
              icons={[
                {
                  icon: {
                    path: 'M 0,-1 0,1',
                    strokeOpacity: 0.85,
                    scale: 3
                  },
                  offset: '0',
                  repeat: '14px'
                }
              ]}
              zIndex={2}
            />
          )}

          {/* Origin Marker */}
          {origin &&
            (useCloudVectorMap ? (
              <AdvancedMarker position={{ lat: origin.lat, lng: origin.lng }} zIndex={45}>
                <OriginBeaconVisual source={origin.source} />
              </AdvancedMarker>
            ) : (
              <OverlayPortalMarker
                position={{ lat: origin.lat, lng: origin.lng }}
                zIndex={45}
                anchor="center"
              >
                <OriginBeaconVisual source={origin.source} />
              </OverlayPortalMarker>
            ))}

          {/* Outlet Markers (No InfoWindow popup — updates stop card directly) */}
          {items.map((item) => {
            const isSelected = item.outlet.id === selectedOutletId;
            const zIndex = isSelected ? 70 : 35;

            return useCloudVectorMap ? (
              <AdvancedMarker
                key={item.outlet.id}
                position={item.coords}
                onClick={() => handleMarkerSelect(item.outlet.id)}
                title={item.outlet.name}
                zIndex={zIndex}
              >
                <MarvizOutletPinVisual
                  item={item}
                  isSelected={isSelected}
                  onSelect={() => handleMarkerSelect(item.outlet.id)}
                />
              </AdvancedMarker>
            ) : (
              <OverlayPortalMarker
                key={item.outlet.id}
                position={item.coords}
                zIndex={zIndex}
                anchor="bottom"
              >
                <MarvizOutletPinVisual
                  item={item}
                  isSelected={isSelected}
                  onSelect={() => handleMarkerSelect(item.outlet.id)}
                />
              </OverlayPortalMarker>
            );
          })}
        </GoogleMap>
      </APIProvider>

      {/* Top-Left Compact Origin & Route Status Pill (Clear of mobile bottom card) */}
      {(origin || isFetchingRoute) && (
        <div className="absolute top-3 left-3 right-16 z-20 pointer-events-none flex items-center gap-1.5 flex-wrap">
          {origin && (
            <div className="pointer-events-auto inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-white/92 dark:bg-[#04152B]/90 backdrop-blur-md border border-[var(--border-glass)] text-[var(--text-primary)] shadow-md">
              <Navigation size={11} className="text-[#0066FF] dark:text-[#00C8FF] shrink-0" />
              <span className="truncate">
                {origin.source === 'gps' ? 'GPS Start' : 'Old Doha Port'}
              </span>
              <span className="text-[var(--text-muted)]">·</span>
              <span className="text-[#0066FF] dark:text-[#00C8FF]">
                {isFetchingRoute
                  ? 'Drawing…'
                  : isOptimizedRoute
                  ? 'Optimised'
                  : decodedPath.length > 1
                  ? 'Road Route'
                  : 'Sequence'}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Top-Right Floating Map Controls (>= 44px touch targets) */}
      <div className="absolute top-3 right-3 z-20 flex flex-col gap-1.5">
        <button
          type="button"
          onClick={() => setMapViewStyle((prev) => (prev === 'clean' ? 'satellite' : 'clean'))}
          title={mapViewStyle === 'clean' ? 'Switch to Satellite view' : 'Switch to Clean Road view'}
          aria-label={mapViewStyle === 'clean' ? 'Switch to Satellite view' : 'Switch to Clean Road view'}
          className={`w-11 h-11 rounded-2xl backdrop-blur-md border flex items-center justify-center transition-colors cursor-pointer active:scale-95 shadow-md ${
            mapViewStyle === 'satellite'
              ? 'bg-[#0066FF] border-[#00C8FF]/70 text-white'
              : 'bg-white/92 dark:bg-[#04152B]/90 border-[var(--border-glass)] text-[var(--text-primary)] hover:border-[#008DFF]'
          }`}
        >
          <Layers size={17} />
        </button>

        <button
          type="button"
          onClick={() => setFitTriggerNonce((n) => n + 1)}
          title="Fit full route"
          aria-label="Fit full route"
          className="w-11 h-11 rounded-2xl bg-white/92 dark:bg-[#04152B]/90 backdrop-blur-md border border-[var(--border-glass)] text-[var(--text-primary)] hover:border-[#008DFF] flex items-center justify-center transition-colors cursor-pointer active:scale-95 shadow-md"
        >
          <Maximize2 size={16} />
        </button>

        <button
          type="button"
          onClick={() => {
            onRequestRefreshOrigin?.();
            setCenterOriginNonce((n) => n + 1);
          }}
          title="Center on start / GPS location"
          aria-label="Center on start / GPS location"
          className="w-11 h-11 rounded-2xl bg-white/92 dark:bg-[#04152B]/90 backdrop-blur-md border border-[var(--border-glass)] text-[var(--text-primary)] hover:border-[#008DFF] flex items-center justify-center transition-colors cursor-pointer active:scale-95 shadow-md"
        >
          <Crosshair size={17} />
        </button>

        <div className="rounded-2xl bg-white/92 dark:bg-[#04152B]/90 backdrop-blur-md border border-[var(--border-glass)] overflow-hidden shadow-md flex flex-col">
          <button
            type="button"
            onClick={() => setZoomDeltaRequest((prev) => ({ delta: 1, nonce: (prev?.nonce || 0) + 1 }))}
            title="Zoom in"
            aria-label="Zoom in"
            className="w-11 h-10 flex items-center justify-center text-[var(--text-primary)] hover:bg-black/5 dark:hover:bg-white/10 border-b border-[var(--border-glass)] cursor-pointer active:scale-95"
          >
            <Plus size={16} />
          </button>
          <button
            type="button"
            onClick={() => setZoomDeltaRequest((prev) => ({ delta: -1, nonce: (prev?.nonce || 0) + 1 }))}
            title="Zoom out"
            aria-label="Zoom out"
            className="w-11 h-10 flex items-center justify-center text-[var(--text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer active:scale-95"
          >
            <Minus size={16} />
          </button>
        </div>
      </div>
    </div>
  );
};
