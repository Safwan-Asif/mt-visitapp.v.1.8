# PJP Route Map View Redesign & Clean Map Experience

Redesigns the PJP Route Map View across mobile and desktop into a cohesive, clutter-free field-navigation workspace that hides distracting commercial POIs in Light and Dark modes, draws the active road route immediately on entry, eliminates overlapping popups, and provides true end-to-end route optimization.

---

## User Review & Critical Decisions

> [!IMPORTANT]
> All four core UX and routing choices were confirmed during clarification and drive this architecture:
> - **Clean Light & Dark Map Style**: Light Mode renders a clean light road canvas with all shops, hospitals, businesses, and transit POI labels hidden—matching Dark Mode's focused view of outlet pins and the PJP route line.
> - **Auto-Drawn Road Route on Open**: Entering PJP Route automatically fetches and draws the road-following polyline for the current stop sequence (and persists it for the day so reloads never erase the route).
> - **Stop-Card Selection Without Pin Popups**: Tapping any outlet pin updates the floating stop card (mobile) or active-stop banner (desktop) and pans the camera without opening a redundant map InfoWindow popup.
> - **End-to-End Route Optimization**: Pressing Optimise evaluates the full stop set from the executive's start location rather than locking the farthest store as a fixed destination.

> [!NOTE]
> Automatic route drawing on open and end-to-end optimization invoke the Google Maps Platform **Routes API** (`computeRoutes`), cached server-side and per-day locally to minimize duplicate requests and billing usage.

---

## 1. Overview & Core Concept

- **What It Does**: Transforms the PJP Route Map View from a bare pin-drop canvas into a responsive route cockpit where field executives immediately see their road-following daily path, step sequentially through outlets on the map, inspect stop progress, launch turn-by-turn navigation, add unmapped stores, or trigger full route optimization.
- **Target Audience & Context**: Modern Trade field sales executives in Doha switching dynamically between outdoor daylight (Light Mode) and in-vehicle/evening lighting (Dark Mode) across mobile phones and tablet/desktop split views.
- **Key Value**: Removes visual map clutter (shops, hospitals, overlapping badges, duplicate white popups), ensures the route line is immediately visible without manual button presses or lost on refresh, and streamlines one-handed thumb navigation between stops.

---

## 2. User Experience & Visual Design

### Key User Flows

1. **Immediate Route Awareness on Entry**: Opening PJP Route automatically resolves the executive's starting origin (live GPS when granted, falling back cleanly to Old Doha Port), fetches the road-following polyline for the active stop sequence, and fits the map viewport cleanly around all stops and the route path.
2. **Pin & Card Synchronization (Mobile & Desktop)**:
   - On launch, focus defaults to the **next incomplete stop** in sequence rather than blindly selecting Stop #1 when already completed.
   - Tapping any numbered outlet pin on the map selects that stop, highlights its pin with an electric-blue halo, pans the map with bottom-card-aware padding so the pin stays clearly visible, and updates the floating stop card (mobile) or top active-stop banner (desktop)—with **no InfoWindow popup**.
   - On mobile, `<` and `>` controls inside the floating card cycle sequentially across stops without requiring precise pin taps; a compact external **Navigate** button opens turn-by-turn directions, while tapping the card body opens Pre-Visit Outlet Details.
3. **One-Tap End-to-End Optimization & Reset**:
   - Tapping **Optimise** runs true end-to-end sequence optimization from the executive's current origin, reorders stops, redraws the road polyline, updates leg distances/ETAs, and persists the ordered route, polyline, legs, and origin for the current Doha calendar day.
   - Tapping **Reset** restores the original scheduled order and automatically refreshes its baseline road polyline.
4. **Consistent Top Controls Across List & Map**: Switching between `List` and `Map` keeps the unified header (`Back`, `PJP Route`, `Reset`, `Optimise`, `+ Add Store`) and segmented pill switcher anchored cleanly in place without visual remount jitter.

### Visual Identity & Theme

- **Aesthetic Direction**: Marviz AI Premium Enterprise Digital Cockpit—dark frosted navy surfaces (`#04152B` / `#061C35`) in Dark Mode and crisp frosted slate-white glass (`#F4F7FB` / `#FFFFFF`) in Light Mode, paired with Electric Blue (`#0066FF`) and Cyan (`#00C8FF`) accents.
- **POI-Free Map Canvas**:
  - **Light Mode**: Soft neutral land (`#F3F6FA`), muted water (`#DCE8F7`), crisp white/light-gray arterial roads, subtle district context, and **zero** shop, hospital, restaurant, or transit icons/labels.
  - **Dark Mode**: Deep navy/slate land and muted road geometry with POI/transit clutter suppressed so cyan route paths (`#00C8FF`) and status pins stand out cleanly.
  - **Optional Satellite Toggle**: Compact map-layer button on the canvas lets executives switch temporarily between Clean Road and Satellite views when verifying storefront entrances.
- **Custom Marviz Outlet Pins**: Numbered circular/teardrop badges (`01`, `02`, ...) with semantic status colors paired with explicit labels/icons:
  - **Completed**: Emerald (`#22C55E`) with checkmark/number
  - **In Progress**: Amber (`#FFB800`)
  - **Pending**: Deep Slate (`#1E293B`)
  - **Selected**: Elevated Electric Blue (`#0066FF`) with Cyan (`#00C8FF`) glow ring
- **Typography & Spatial Discipline**: `Barlow Condensed` for route headings and numeric counters (`tabular-nums`), clean sans-serif body text for branch names and distance/ETA readouts, `>= 44px` touch targets on all floating map controls and stop-card buttons, and a top-left origin pill (`Start: GPS` / `Start: Old Doha Port`) kept well clear of the bottom floating card.

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1 — Raster Styling + Custom HTML Overlay Pins vs. Default `DEMO_MAP_ID` Vector Map**
  - *Chosen Approach*: When no custom Cloud Map ID is configured, omit `DEMO_MAP_ID`, render Google Maps in `RASTER` mode with an explicit `styles` configuration that turns off `poi`, `poi.business`, `poi.medical`, and `transit` visibility, and render custom Marviz pins using Google Maps `OverlayView` portals (reserving `mapId` + `AdvancedMarker` when a custom Cloud Map ID is explicitly supplied).
  - *Why*: Google Maps ignores client-side `styles` whenever any `mapId` (including `DEMO_MAP_ID`) is active, which caused Light Mode to display bright shop and hospital POIs. Removing `DEMO_MAP_ID` for default deployments guarantees 100% suppression of unwanted Light Mode POIs while keeping zero-legacy, crisp custom React pins without deprecated `google.maps.Marker`.
  - *Alternatives Considered*: Leaving `DEMO_MAP_ID` and asking the user to manually build and link a Cloud Console Map Style ID (rejected because it fails out-of-the-box in Light Mode); replacing Google Maps with Leaflet tiles (rejected to preserve native Google Maps rendering alongside Google Routes API polylines).

- **Decision 2 — End-to-End Route Optimization Without Forced Farthest Destination**
  - *Chosen Approach*: Update the backend route optimizer to evaluate natural end-stop candidates (and run `computeRoutes` with `optimizeWaypointOrder: true`) so Google selects the shortest/fastest open-ended tour rather than pinning the single farthest store as the final stop; fall back to nearest-neighbor ordering plus a dashed coordinate polyline if offline or rate-limited.
  - *Why*: Pinning the farthest stop forced backtracking whenever stores clustered differently relative to Doha highways.
  - *Alternatives Considered*: Using a fixed round-trip back to origin (rejected per user selection for an open-ended field route).

- **Decision 3 — Unified Route Header & Auto-Hydrated Route Persistence**
  - *Chosen Approach*: Hoist the PJP header and `List | Map` segmented control above the list/map viewport, automatically fetch the baseline road route when entering PJP Route (debounced and cached by stop signature + quantized origin), and save `encodedPolyline` + `origin` in the daily custom-route cache.
  - *Why*: Eliminates header flicker, keeps `+ Add Store` available from Map View, and ensures the blue/cyan route line appears immediately on open and survives page refreshes.

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### Architecture & Component Diagram

```text
┌───────────────────────────────────────────────────────────────────────────┐
│                         PJP Route Workspace Shell                         │
│  • Unified Top Bar (Back · Title · Reset · Optimise · + Add Store)        │
│  • Shared List | Map Segmented Switch                                     │
│  • Route Lifecycle Controller (Auto-Route Fetch · Optimise · Daily Cache) │
└─────────────────────────┬───────────────────────────────┬─────────────────┘
                          │                               │
          ┌───────────────▼───────────────┐   ┌───────────▼──────────────────┐
          │   Desktop Left / Mobile List  │   │  Mobile Map / Desktop Right  │
          │   Ordered Stop Cards + ETAs   │   │  Active Stop Banner (md+)    │
          └───────────────────────────────┘   │  Floating Stop Card (<md)    │
                                              └───────────┬──────────────────┘
                                                          │
                                              ┌───────────▼──────────────────┐
                                              │    Google Map Viewport       │
                                              │  • Clean POI-Free Styles     │
                                              │    (Light / Dark / Sat)      │
                                              │  • Road Polyline + Dashed    │
                                              │    Offline Sequence Fallback │
                                              │  • Custom Marviz Pins        │
                                              │  • Floating Map Controls     │
                                              │    (Fit · GPS · Style)       │
                                              │  • Bottom-Aware Camera Fit   │
                                              └───────────┬──────────────────┘
                                                          │ POST
                                              ┌───────────▼──────────────────┐
                                              │  Server Routes API Proxy     │
                                              │  • Google Routes v2          │
                                              │    computeRoutes + Caching   │
                                              │  • End-to-End Stop Ordering  │
                                              └──────────────────────────────┘
```

### Data Model & State

- **Active Route State**: Holds `orderedIds`, `legs` (`fromId`, `toId`, `distanceMeters`, `durationSeconds`), `totalDistanceMeters`, `totalDurationSeconds`, `encodedPolyline`, `origin` (`lat`, `lng`, `source`), and `isOptimized` flag distinguishing baseline schedule routes from user-optimized routes.
- **Daily Persistence Payload**: Stores the active route payload keyed by executive username and Doha calendar date (`YYYY-MM-DD` in `Asia/Qatar`), including `encodedPolyline` and `origin` so page reloads restore both stop order and road geometry without extra API calls.
- **Selected Stop Resolution**: Tracks explicit `selectedOutletId` initialized to the first incomplete stop; updates synchronously across map pin clicks, `<` / `>` card steppers, and desktop list selection.

### Interactive Component & State Mapping

- **Map Initialization & Theme Sync**: Watches `isDark` and local `mapViewStyle` (`clean` vs `satellite`), applying the corresponding POI-free `styles` configuration and `colorScheme` cleanly whenever theme or map mode toggles.
- **Auto-Route Hydration**: On entering the `route` stage (or whenever stops change via `+ Add Store` or `Reset`) when no matching cached polyline exists, resolves origin once and invokes the server route proxy (`optimizeWaypointOrder: false` for baseline schedule drawing, `optimizeWaypointOrder: true` when **Optimise** is clicked).
- **Camera & Padding Controller**: Computes `fitBounds` using asymmetric padding (`bottom: 140` on mobile to clear the floating stop card; balanced `48px` on desktop) and smooth `panTo` with subtle offset when stepping between stops; exposes imperative **Fit Full Route** and **Center on My GPS** triggers from the floating canvas controls.
- **Backend End-to-End Optimizer**: Updates the route-optimization handler to avoid blindly fixing the farthest stop as destination when optimizing multi-stop routes—evaluating optimal candidate endpoints using Routes API / matrix heuristics so the final sequence minimizes total driving cost from start to finish.
