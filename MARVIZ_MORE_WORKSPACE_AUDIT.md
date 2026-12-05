# MARVIZ AI — More Workspace: Independent Functionality & Data Integration Audit

**Audit Date:** 2026-12-03  
**Audit Scope:** Full read-only source-code, API, persistence, Google Sheets schema, and RBAC inspection of the entire **More Workspace** (`MoreWorkspaceScreen.tsx` and all 9 child modules).  
**Code Modifications Made:** **None** (strict read-only investigation pending approval).

---

## 1. Executive Summary

An independent, line-by-line inspection of the frontend components, services, Express/Vercel serverless backend (`serverApp.ts`), authentication layer (`serverAuth.ts`), and Google Apps Script V2 (`google-sheets-v2/Code.gs`) confirms the core concern: **the More Workspace currently mixes three real backend-integrated modules with multiple UI-only, hardcoded, or silently broken modules.**

### Overall Readiness Verdict: **NOT PRODUCTION READY FOR FULL OPERATIONAL USE**

| Severity | Count | Headline Finding |
| :--- | :---: | :--- |
| **P0 Critical** | **4** | (1) **Requests** silently drops all Google Sheets writes (no `field_requests` tab or Apps Script handlers exist; backend returns fake `sheetsSynced: true` while storing data in ephemeral Vercel `/tmp` + `localStorage`). (2) **Outlet Directory** receives only **1 day's PJP stops** (`assignedOutletPool`), hiding monthly assigned outlets from executives and hiding the entire team/Customer Master directory from supervisors. (3) **Visit History** fabricates `focusSkuCompliancePct` by copying `planogramPct` and fails to render any of the 5 field-intel / questionnaire tables returned by `/api/visits/:visitId`. (4) **Gallery** Drive-proxy authorization hard-caps executive lookup at 250 photos (`limit: 250, cursor: 0`), returning HTTP 403 for older photos, while `original_photo_drive_url` is never populated at capture time. |
| **P1 High** | **6** | (1) **Product Catalogue** is 100% hardcoded (`15` synthetic SKUs with CSS fake packshots/barcodes) and completely disconnected from OOS, Focus SKU, Planograms, and Roboflow. (2) **My Performance** is an unauthenticated external URL launcher passing plain `?repId=` & `?executive=` query params, ignoring MARVIZ's own `/api/performance/summary` API. (3) **Planogram Library** is strictly read-only with no upload/version-history/approval UI and calls an unauthenticated Apps Script Web App URL. (4) **Settings** uses non-user-scoped browser `localStorage` only, has a double-scaling Live Preview bug, and displays inaccurate Sign Out preservation copy. (5) **Help & Support** is 100% static with placeholder contact details, no ticketing workflow, and a factually false FAQ claiming offline requests auto-sync to Google Sheets. (6) Hardcoded 3-category outlet completion thresholds (`>= 3`) remain in `OutletDirectoryModule.tsx` and `VisitLogsModule.tsx`. |
| **P2 Medium** | **5** | Missing Gallery photo download button; missing Supervisor executive-filter UI in Gallery and Visit History; client-side-only date filtering in Visit History when querying >30 days; `/api/pjp/live` exposes full `customerMaster`/`masterOutlets` payloads to non-supervisor executives; `Requests` lacks offline queue retry/flusher, edit/cancel/delete, and supervisor notifications. |
| **P3 Low** | **3** | No app version/diagnostics view in Settings/Support; no link-back from Gallery modal to Visit Detail; redundant legacy `sheet2` / `INITIAL_OUTLETS` fallback paths creating technical debt. |

### Maturity Summary Across All 9 Modules

- **Fully functional:** `0 / 9`
- **Functional but incomplete:** `2 / 9` (Gallery, Visit History)
- **Read-only (connected to live dataset):** `2 / 9` (Outlet Directory *[mis-scoped]*, Planogram Library)
- **Broken (silently non-persistent backend):** `1 / 9` (Requests)
- **Frontend only / Hardcoded Data:** `4 / 9` (Product Catalogue, My Performance, Settings, Help & Support)

---

## 2. Functionality Maturity Matrix

| Module | Component(s) | Maturity Classification | Primary Evidence |
| :--- | :--- | :--- | :--- |
| **Requests** | `RequestsModule.tsx`, `requestsService.ts` | **Broken** *(UI complete; Sheets persistence silently broken)* | `serverApp.ts:5129–5425` posts `get_requests` / `sync_request` / `update_request_status` to Apps Script V2, but `google-sheets-v2/Code.gs:245–357` has **no handlers** and `SCHEMAS` (`Code.gs:20–98`) has **no `field_requests` tab**. `Code.gs:346` returns HTTP 200 `{ ok: false, error: "Unsupported action" }`, which `serverApp.ts:5190` treats as success (`return res.ok`). Data only lives in ephemeral `/tmp/qfi-mta-data/field_requests.json` and `localStorage` (`mta_field_requests_v1`). |
| **Gallery** | `GalleryModule.tsx`, `MoreSharedUI.tsx` | **Functional but incomplete** | Connected to Sheets V2 via `GET /api/gallery` (`Code.gs:2475–2592`) and `GET /api/drive/image` (`serverApp.ts:1894–1958`) with cursor pagination and RBAC. Missing download button; `original_photo_drive_url` is never written during capture; executive Drive proxy auth caps at 250 photos; outlet dropdown limited to today's PJP stops. |
| **Outlet Directory** | `OutletDirectoryModule.tsx` | **Read-only** *(and mis-scoped)* | Live data from 4-tab PJP Google Sheet (`GET /api/pjp/live`) + Sheets V2 KPI enrichment. Zero Create/Edit/Delete UI or APIs. **P0 bug:** `App.tsx:990–996, 1825` passes `assignedOutletPool` (1 single day's PJP stops only) instead of all assigned outlets (executive) or full `Customer_Master` (supervisor). Hardcoded `>= 3` categories bug at line 207. |
| **Visit History** | `VisitLogsModule.tsx` | **Functional but incomplete** | Connected to Sheets V2 via `/api/data/bootstrap`, `/api/audits/history`, and `/api/visits/:visitId` with strict record-level RBAC (403/404) and pagination. **P0 bugs:** `focusSkuCompliancePct` copies `planogramPct` (lines 335/460/536/583/764); ignores all 5 questionnaire/intel tables returned by `/api/visits/:visitId`; hardcoded `>= 3` completion at line 270; read-only. |
| **Planogram Library** | `PlanogramLibraryModule.tsx`, `planogramService.ts` | **Read-only** | Connected to separate Planograms Apps Script Web App (`GET /api/planograms`, Tab `Planograms`, `gid=847697659`) and actively used by Camera Workflow compliance (`evaluatePlanogramCompliance`). No upload, edit, approval, or version-history UI (superseded rows dropped at `planogramService.ts:129`); unauthenticated upstream GAS call. |
| **Product Catalogue** | `ProductCatalogueModule.tsx`, `src/data/productCatalogue.ts` | **Frontend only** *(Hardcoded Data)* | Static 15-SKU TypeScript array (`QFI_PRODUCT_CATALOGUE`). Zero API, zero database/sheet, synthetic SAP codes/barcodes, pure CSS fake packshots (`PackshotVisual`), completely disconnected from OOS, Focus SKU, Planograms, and Roboflow. |
| **My Performance** | `PerformancePortalScreen.tsx` | **Frontend only** *(External Application Launcher)* | Renders a static launch card opening `https://mt-performance-app.vercel.app/?repId=...&executive=...` in a new tab. Displays zero in-app KPIs despite `/api/performance/summary` already existing in `serverApp.ts:2422`. No authenticated SSO handoff. |
| **Settings** | `SettingsModule.tsx`, `ThemeContext.tsx` | **Frontend only** | Theme (`mta_theme`) and text scale (`mta_text_scale`) stored exclusively in non-user-scoped browser `localStorage`. No backend sync, no notification/language/offline-cache controls, double-scaled text preview bug, misleading Sign Out copy. |
| **Help & Support** | `HelpSupportModule.tsx` | **Frontend only** *(Hardcoded Data)* | Hardcoded static phone (`+974 4400 2026`), email (`mt.supervisor@qfi.qa`), and 3 static FAQs (FAQ #3 falsely claims offline requests auto-sync to Google Sheets). No ticketing, no issue submission, no API or dataset. |

---

## 3. Complete Dataset Mapping Matrix

*Data Source taxonomy strictly follows audit classification standards.*

| Module | Data Source | Spreadsheet / Tab | API Endpoint | Read Support | Write Support | Persistent Storage | Cross-Device Sync | Current Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **More Workspace Hub** (`MoreWorkspaceScreen.tsx`) | Mixed (Aggregates child badges from Temporary Server Storage, Legacy/External Apps Script, Hardcoded Data) | Multiple (see rows below) | `GET /api/requests`, `GET /api/planograms`, `GET /api/pjp/live` | Yes (badge counts) | No | Partial (depends on child module) | Partial | Functional hub; badges reflect upstream scoping/persistence bugs |
| **Requests** | `Temporary Server Storage` + `localStorage` *(intended `Google Sheets V2`, broken)* | None active *(code attempts non-existent `field_requests` tab on `1ZNy_T7Di2sIgtJ_v90ECtwM2c1qD-_poZFjOMQsmaQ8`)* | `GET /api/requests`, `POST /api/requests`, `PATCH /api/requests/:id` | Yes (from `/tmp` + `localStorage`) | Partial (writes to ephemeral `/tmp` + `localStorage`; Sheets write silently fails) | **No** (Vercel `/tmp` resets on cold start; `localStorage` cleared on Sign Out) | **No** | **Broken (P0)** |
| **Gallery** | `Google Sheets V2` + `Google Drive` | Audit V2 (`1ZNy_T7Di2sIgtJ_v90ECtwM2c1qD-_poZFjOMQsmaQ8`): `category_audits`, `our_market_intel`, `competitor_intel`, `new_product_intel`, `store_intel` + Drive Folder (`19gOKo7bgAMoB4zu_DBSbodeEr_wMGJCL`) | `GET /api/gallery`, `GET /api/drive/image` | Yes (paginated, scoped) | No (photos written via audit workflow only) | **Yes** | **Yes** | **Functional but incomplete (P0/P1)** |
| **Outlet Directory** | `Google Sheets V2` + `Legacy Google Sheets` *(4-tab PJP Master CSV)* | PJP Master (`1utP_XvGTmAmduJOujPZO31BWVnd9kRV1lez-8Wh5FTI`): `Customer_Master` (`gid=0`), `Executive_Assignments` (`gid=1612685523`), `PJP_Schedule` (`gid=1710652195`) + Audit V2 (`visits`, `category_audits`) | `GET /api/pjp/live`, `GET /api/data/bootstrap` | Yes (read-only; mis-scoped to 1-day stops) | **No** | **Yes** (externally maintained in Sheet) | **Yes** | **Read-only & mis-scoped (P0)** |
| **Visit History** | `Google Sheets V2` + `localStorage` *(unsynced drafts)* | Audit V2 (`1ZNy_T7Di2sIgtJ_v90ECtwM2c1qD-_poZFjOMQsmaQ8`): `visits`, `category_audits` *(API also returns `planogram_compliance`, `planogram_scorecard_acks`, `our_market_intel`, `competitor_intel`, `new_product_intel`, `store_intel`, `sales_intel`, `vision_jobs` — unused in UI)* | `GET /api/data/bootstrap`, `GET /api/audits/history`, `GET /api/visits/:visitId` | Yes (paginated + detail) | **No** | **Yes** | **Yes** | **Functional but incomplete (P0)** |
| **Planogram Library** | `Legacy Google Sheets` *(External Planograms GAS)* + `Google Drive` + `localStorage` cache | Separate Planograms Sheet (`Planograms` tab, `gid=847697659`) via GAS `AKfycbxK37aAtr99B6ulD2FxRklFYfO587iHceiJtE00OcDhxdfbdJqx3-b0UifjRcMf8RHQAQ` | `GET /api/planograms`, `GET /api/drive/image` | Yes (active versions only) | **No** | **Yes** (externally maintained) | **Yes** | **Read-only (P1)** |
| **Product Catalogue** | `Hardcoded Data` | None | None | Yes (static array) | **No** | **No** (baked into JS bundle) | **No** (code deploy required) | **Frontend only (P1)** |
| **My Performance** | `External Application` *(no internal data fetched)* | External app (`https://mt-performance-app.vercel.app/`) | None *(does not call existing `/api/performance/summary`)* | External redirect only | **No** | External only | External only | **Frontend only (P1)** |
| **Settings** | `localStorage` | None | `POST /api/auth/logout` (Sign Out only) | Yes (device-local) | Yes (device-local `mta_theme`, `mta_text_scale`) | **No** (device browser only) | **No** | **Frontend only (P1)** |
| **Help & Support** | `Hardcoded Data` / `No Data Source` | None | None | Static text only | **No** | **No** | **No** | **Frontend only (P1)** |

---

## 4. Detailed Module-by-Module Audit

### 4.1 More Workspace Hub (`src/components/more/MoreWorkspaceScreen.tsx`)
- **Functionality:** Landing directory organizing 9 modules into 4 groups (`FIELD OPERATIONS`, `RESOURCE LIBRARY`, `PERFORMANCE`, `PREFERENCES & SUPPORT`). Displays dynamic badges for Requests (`pendingRequestsCount`), Outlet Directory (`assignedOutlets.length`), Planogram Library (`activePlanogramsCount`), and Product Catalogue (`QFI_PRODUCT_CATALOGUE.length`).
- **Findings:**
  - **[P1]** Calls `fetchFieldRequests()` independently on mount (`MoreWorkspaceScreen.tsx:59–74`) even though `App.tsx:749–760, 854–857` already fetches requests on login — redundant API call.
  - **[P0]** `assignedOutlets.length` badge reflects `assignedOutletPool` (1-day PJP stops only) rather than total assigned outlets.

---

### 4.2 Requests (`RequestsModule.tsx`, `requestsService.ts`, `serverApp.ts:5109–5425`, `Code.gs`)
- **Current Functionality:**
  - Supports 6 request types (`Manager Visit`, `Planogram Change`, `PJP Modification`, `POSM Requirement`, `Outlet Information Correction`, `Other`), 3 priorities (`Normal`, `High`, `Urgent`), 4 statuses (`Pending`, `Approved`, `Rejected`, `Completed`), outlet selection, description, compressed JPEG attachment (`maxW=1080`, quality `0.78`), optional `planogramRef` prefill from Planogram Library, status tabs, search, detail view with status timeline, and role-gated supervisor controls (`Approve`, `Reject`, `Mark Completed`, `managerRemarks`).
- **Critical Findings:**
  1. **[P0 Critical] Silent Google Sheets Persistence Failure:**
     - `serverApp.ts:5129–5195` (`syncRequestToGoogleSheets`) posts `action: 'sync_request'` and `action: 'update_request_status'` with `tables: { field_requests: [...] }` to `sheetsV2Url`.
     - `serverApp.ts:5212–5220` posts `action: 'get_requests'` to `sheetsV2Url`.
     - **Verified in `google-sheets-v2/Code.gs:20–98` and `245–357`:** There is **NO `field_requests` tab** in `SCHEMAS` and **NO handler** for `get_requests`, `sync_request`, or `update_request_status`. `doPost` falls through to line 346: `return jsonResponse({ ok: false, error: "Unsupported action: " + data.action }, 400);`.
     - Because Google Apps Script `ContentService` **always responds with HTTP 200** (ignoring the unused `statusCode` parameter in `jsonResponse(obj, statusCode)` at `Code.gs:1552–1555`), `serverApp.ts:5190` (`return res.ok;`) **falsely returns `sheetsSynced: true`** while zero rows are written to Google Sheets!
  2. **[P0 Critical] Ephemeral `/tmp` & Broken Cross-Device / Supervisor Visibility:**
     - `serverApp.ts:471–490` stores `FIELD_REQUESTS_FILE` in `/tmp/qfi-mta-data/field_requests.json` on Vercel Serverless.
     - Each Vercel serverless cold start or concurrent Lambda container has an isolated, ephemeral `/tmp`. A request submitted by an executive on one Lambda instance is **invisible** to a supervisor hitting another Lambda instance or after container recycling.
     - `PATCH /api/requests/:id` (`serverApp.ts:5378–5385`) looks up the request exclusively in `readPersistedRequests()` (`/tmp`). When the supervisor's request hits a different container, approval/rejection fails with **HTTP 404 (`Request not found`)**.
  3. **[P0 Critical] Attachments & Status History Dropped Before Sheets Sync:**
     - `rowPayload` (`serverApp.ts:5143–5164`) completely omits `attachmentDataUrl` (never uploads evidence photo to Google Drive!) and omits `statusHistory`. Evidence photos only live inside ephemeral `/tmp/qfi-mta-data/field_requests.json` (up to 2.5MB base64 each) and browser `localStorage` (which silently fails once 5MB quota is exceeded).
  4. **[P1 High] No Offline Retry Queue & Data Loss on Sign Out:**
     - If offline, `createFieldRequest` saves an optimistic record with `syncState: 'queued'` in `localStorage` (`mta_field_requests_v1`). There is **no background retry flusher** anywhere in the codebase to push `queued` requests once connectivity returns.
     - On Sign Out, `App.tsx:702` calls `clearFieldRequestsCache()`, permanently deleting locally queued requests.
  5. **[P1 High] Broken Outlet Dropdown Scope:**
     - `RequestsModule` receives `assignedOutlets={assignedOutletPool}` (`App.tsx:1967`), restricting the outlet selector to **today's PJP stops only** (executives cannot select an outlet from another PJP day without choosing "General / All Outlets").
  6. **[P2 Medium] Incomplete Lifecycle & Notifications:**
     - No edit, withdraw/cancel, or delete capability for pending requests.
     - No comment thread / back-and-forth messaging (only single `managerRemarks` on status change).
     - No push, email, or persistent notification delivery to supervisors or executives; only an in-app badge fetched on login/visit.
     - `referenceCode` (`serverApp.ts:5310, 5315`) uses `existing.length + 1` from `/tmp`, causing duplicate `REQ-2026-0001` collisions after every cold start.
- **RBAC Enforcement:**
  - Server enforces `requireAuth` on all routes, derives `createdByName`/`createdByRepId`/`createdByRole` strictly from `req.authSession`, filters `GET /api/requests` to own records for executives (`serverApp.ts:5268–5270`), and enforces `requireSupervisor` on `PATCH /api/requests/:id` (`serverApp.ts:5364`). RBAC design is solid once backed by real persistent storage.

---

### 4.3 Gallery (`GalleryModule.tsx`, `MoreSharedUI.tsx`, `serverApp.ts:1789–1958, 2349–2419`, `Code.gs:2475–2592`)
- **Current Functionality:**
  - Paginated photo archive loading from `GET /api/gallery` (48 items/page, cursor-based) merged with confirmed Sheets V2 `historicalAudits` and confirmed local today audits.
  - Supports search, outlet filter, category filter, date-range (`from` / `to`), full-screen viewer modal with pinch-to-zoom and zoom buttons (`100%`–`350%`), `Analysed` / `Original` toggle (when distinct URLs exist), and metadata panel (SOS, Planogram, OOS, Branch, Captured By, Time, Visit Ref).
  - Images render via `ResilientDriveImage` (`MoreSharedUI.tsx:53–131`), which tries `/api/drive/image?id=...` first, then falls back to direct Google Drive URLs (`lh3.googleusercontent.com` / `drive.google.com/thumbnail`), and finally displays a `No preview` fallback if unavailable/deleted.
- **Findings:**
  1. **[P0 Critical] Executive Drive Proxy Authorization Fails (HTTP 403) Beyond 250 Photos:**
     - `isDriveFileAuthorizedForExecutive` (`serverApp.ts:1850–1856`) authorizes an executive's `/api/drive/image` request by calling `query_gallery` with hardcoded `limit: 250, cursor: 0`.
     - Any executive who has captured >250 photos (shelf + field intel photos combined — easily reached in ~3–4 weeks by an active executive) will receive **HTTP 403 Forbidden** when viewing older photos in Gallery!
     - `ResilientDriveImage` then falls back to unauthenticated direct Drive URLs (`MoreSharedUI.tsx:91–93`), which break whenever Drive files are not shared publicly with "Anyone with link".
  2. **[P0 Critical] Original Shelf Photos Never Persisted (`Original` vs `Analysed` Toggle Mostly Dead):**
     - `Code.gs:65` defines `original_photo_drive_url` in `category_audits` and `handleQueryGallery` (`Code.gs:2533–2539`) emits `"original"` items when populated.
     - However, grep verification across `src/` confirms `original_photo_drive_url` is **never assigned or uploaded** during audit submission (`CameraWorkflowScreen.tsx` / `googleSheetsService.ts` only populate `annotated_drive_photo_url`). As a result, historical records from Sheets V2 only contain the annotated image; the `Analysed / Original` toggle is hidden on nearly all archived photos.
  3. **[P2 Medium] No Download Photo Action:**
     - `GalleryModule.tsx` contains **no Download button** anywhere in the grid or modal viewer. Field executives and supervisors cannot download evidence photos for escalation or trade presentations.
  4. **[P2 Medium] Missing Supervisor Executive Filter & Narrow Outlet Filter:**
     - While `GET /api/gallery` supports `?repId=` for supervisors (`serverApp.ts:2371`), `GalleryModule.tsx` provides **no Executive selector dropdown** for supervisors to filter photos by executive.
     - The outlet dropdown (`GalleryModule.tsx:660–672`) merges `assignedOutlets` (today's stops only) with currently loaded photos, so older outlets not yet paged into view cannot be filtered easily.
  5. **[P2 Medium] 30-Day Default Window Friction:**
     - When `dateFrom` is blank, `GET /api/gallery` defaults to the last 30 days (`serverApp.ts:2367`). Older photos are reachable only if the user manually selects an earlier `From` date — there is no quick "Last 30d / 90d / All History" toggle or indicator explaining that default results are capped at 30 days.
  6. **[P3 Low] No Deep-Link from Photo Modal to Visit Detail:**
     - The modal displays `Visit Ref` as plain text (`GalleryModule.tsx:909`) instead of linking to `/visits/:visitId`.

---

### 4.4 Outlet Directory (`OutletDirectoryModule.tsx`, `App.tsx:990–996, 1825`, `pjpService.ts:359–470`, `serverApp.ts:4038–4563`)
- **Current Functionality:**
  - Displays outlet cards and an outlet detail view with SAP Code (copyable), Account, Channel, Area/Branch, GPS Coordinates (copyable), Visit Frequency (derived from `scheduleRows`), Last Visit Date, Last SOS %, Last Planogram %, and Today's Status, plus 4 Quick Actions (`View Outlet Analytics`, `View on Map`, `View Visit Logs`, `View Gallery`).
  - Data comes from PJP Master Google Sheet (`1utP_XvGTmAmduJOujPZO31BWVnd9kRV1lez-8Wh5FTI`) via `GET /api/pjp/live` + Sheets V2 visit/audit hydration.
- **Findings:**
  1. **[P0 Critical] Severe Scoping Defect — Shows Only 1 Day's PJP Stops (and Breaks Supervisor View):**
     - `App.tsx:990–996` constructs `assignedOutletPool` via `buildExecutiveOutletsFromLivePjp(user.name, livePjpDataset, user.repId, audits)` (`pjpService.ts:359–425`).
     - Inside `buildExecutiveOutletsFromLivePjp`, line 403 picks **one single schedule date** (`pickScheduleDateForExecutive`) and filters strictly to `execVisits.filter(v => v.date === targetDate)`!
     - **Impact for Executives:** Instead of seeing all outlets assigned to them in `Executive_Assignments`, executives only see the ~5–8 outlets scheduled for today (or if no PJP schedule matches, **4 hardcoded demo outlets** from `INITIAL_OUTLETS` at `pjpService.ts:400`!).
     - **Impact for Supervisors:** `App.tsx:1825` passes `assignedOutletPool` (NOT `authorizedOutlets`, which includes `liveMasterOutlets` for supervisors at `App.tsx:1043–1063`) to `OutletDirectoryModule`. Supervisors with no personal PJP stops see only 4 hardcoded demo stores instead of the full Modern Trade `Customer_Master` directory!
  2. **[P1 High] Hardcoded 3-Category Completion Rule:**
     - `OutletDirectoryModule.tsx:207` computes status using `todayConfirmedCats.size >= 3 ? 'Completed' : ...`, ignoring `plannedCategories` for outlets that carry only 1 or 2 QFI categories.
  3. **[P1 High] Strictly Read-Only (No Outlet Lifecycle Management):**
     - No Create Outlet, Edit Outlet metadata (GPS, channel, status), or Deactivate/Archive controls exist in UI or backend API. All changes require manual editing in the Google Sheet `Customer_Master` tab (up to 5-minute server cache lag).
  4. **[P2 Medium] Over-Exposed Master Data to Non-Supervisors in `/api/pjp/live`:**
     - `serverApp.ts:4169–4178` scopes `assignments`, `scheduleRows`, and `visits` for executives, but still returns the **entire unfiltered `customerMaster` and `masterOutlets` arrays** (including other executives' assigned stores) in the JSON response.
  5. **[P2 Medium] Missing Outlet Filters & Executive Attribution:**
     - Supports Account & Status filters, but has no Channel filter (`Hypermarket` / `Supermarket` / `Express`), Area filter, or (for supervisors) Assigned Executive filter.

---

### 4.5 Visit History (`VisitLogsModule.tsx`, `AuditPersistenceContext.tsx`, `serverApp.ts:2203–2346`, `Code.gs:2337–2473`)
- **Current Functionality:**
  - Chronological list of visits merged from Sheets V2 (`visits`, `category_audits`), local unsynced drafts (explicitly labeled `In Progress` + `Pending Sync`), and non-overlapping `sheet2Visits`/`sheet2Audits` reconciliation data.
  - Supports search (outlet/SAP/category), `from`/`to` date inputs, status filter (`All`, `Completed`, `In Progress`), URL query sync, `Load Older Visits` pagination, and deep-linked visit detail (`/visits/:visitId`) with live hydration via `GET /api/visits/:visitId`, 403 (`AccessDeniedScreen`), and 404 (`RouteNotFoundScreen`).
- **Findings:**
  1. **[P0 Critical] Questionnaire & Field Intel Data Fetched From Backend But Never Displayed:**
     - `GET /api/visits/:visitId` (`serverApp.ts:2326–2342`) returns complete visit detail: `ourMarketIntel`, `competitorIntel`, `newProductIntel`, `storeIntel`, `salesIntel`, `planogramCompliance`, `planogramScorecardAcks`, and `visionJobs`.
     - `AuditPersistenceContext.tsx:790–803` hydrates and caches all of these arrays onto `visitDetail`.
     - **Verified in `VisitLogsModule.tsx:855–1026`:** The detail UI **only reads `visitDetail.categoryAudits`**! None of the 5 field-intel questionnaire tables (price tags, POSM, gondola, damaged stock, competitor promos, new product launches, backroom/OOS reasons, orders received) nor the bay/row `planogramCompliance` diagnostics nor `planogramScorecardAcks` executive notes are rendered anywhere!
  2. **[P0 Critical] Fabricated / Mis-labeled `focusSkuCompliancePct` KPI:**
     - In `VisitLogsModule.tsx` lines `335–338`, `460–463`, `536–539`, `583`, and `764–768`, `focusSkuCompliancePct` is **hard-copied from `planogramPct`** (`pgVals` average) instead of reading actual Focus SKU compliance (`focus_sku_compliance_pct` column in `category_audits` or SKU-level OOS/presence calculation). The Visit Detail UI displays this duplicate number under the label `"Focus SKU Compliance"` (line 906–907).
  3. **[P1 High] Hardcoded 3-Category Completion Threshold:**
     - `VisitLogsModule.tsx:270` uses `const isCompleted = explicitCompleted || confirmedCatCount >= 3;`, which misclassifies outlets carrying <3 categories as `In Progress` unless `visit_status` was explicitly saved as `"completed"`.
  4. **[P2 Medium] Date Range Filter Only Filters Already-Loaded 30-Day Window:**
     - Selecting `dateFrom` older than 30 days (`VisitLogsModule.tsx:1053–1066`) only filters the client-side `visitLogs` array loaded from bootstrap (`days=30`). It does **not** automatically trigger `persistence.loadMoreHistory({ from: dateFrom, to: dateTo })` — users see `"No Recorded Visits Found"` unless they notice and click `"Load Older Visits"`.
  5. **[P2 Medium] Missing Supervisor Executive Filter & Review Workflow:**
     - Supervisors receive team visits from Sheets V2, yet `VisitLogsModule` shows neither the **executive name** on each visit list card nor an **Executive filter dropdown** (even though `/api/audits/history` accepts `?repId=`).
     - Read-only: no supervisor sign-off/flagging or visit correction workflow.

---

### 4.6 Planogram Library (`PlanogramLibraryModule.tsx`, `planogramService.ts`, `planogramConfig.ts`, `serverApp.ts:39–41, 3969–4034`)
- **Current Functionality:**
  - Displays approved read-only shelf layouts grouped/filterable by Account, Category (`Edible Oil`, `Flour`, `Pasta`), and Search (outlet name / SAP code / brand).
  - Renders actual annotated/original shelf layout images via `ResilientDriveImage` (with zoom `100%`–`300%`) plus an interactive bay/row schematic generated from `bays_json` and `brand_totals_json` with QFI total facings, target SoS %, version badge, updated date, and notes.
  - **Confirmed Operational Link:** Actively connected to the Camera Workflow compliance engine (`findActivePlanogramForOutlet` & `evaluatePlanogramCompliance` in `planogramService.ts:276–789`).
  - `"Request Planogram Change"` button navigates to `/requests` with prefilled `planogramRef` (`planogramId`, `version`, `category`, `outletName`, `outletSapCode`).
- **Findings:**
  1. **[P1 High] Strictly Read-Only — No Upload, Edit, Approval, or Versioning UI/API:**
     - Only `GET /api/planograms` exists in `serverApp.ts`. There are no `POST`, `PUT`, or `PATCH` endpoints to upload new planograms, draw/edit bays, approve revisions, or supersede old versions. All maintenance occurs externally in the standalone Planograms Google Sheet (`gid=847697659`).
  2. **[P1 High] Historical Versions Hidden:**
     - `planogramService.ts:129` and `PlanogramLibraryModule.tsx:96` filter strictly to `status === 'active'`, discarding superseded planograms. Supervisors and executives cannot view version history or compare v1 vs v2 changes.
  3. **[P1 High] Unauthenticated Upstream Planograms Apps Script Endpoint:**
     - `serverApp.ts:3997–4002` calls `PLANOGRAMS_WEB_APP_URL` with `{ action: 'planograms' }` and **no API key**. Unlike Sheets V2 (which fails closed on missing/invalid `api_key`), this external Apps Script Web App URL has no server-to-server authentication configured in MARVIZ.
     - Note also: `PLANOGRAMS_WEB_APP_URL` is redundantly hardcoded in both `serverApp.ts:41` and `src/config/planogramConfig.ts:4–5` (exposing the raw external Apps Script URL in the client bundle!).
  4. **[P2 Medium] Dependent on Broken Requests Module for Change Requests:**
     - Clicking `"Request Planogram Change"` pre-fills `RequestsModule`, whose submissions currently fail to persist to Google Sheets.
  5. **[P2 Medium] No "My Assigned Outlets Only" Toggle:**
     - Displays all active planograms company-wide without a filter for an executive's assigned outlets.

---

### 4.7 Product Catalogue (`ProductCatalogueModule.tsx`, `src/data/productCatalogue.ts`)
- **Current Functionality:**
  - Displays 15 hardcoded QFI SKUs (6 Edible Oil, 5 Flour, 4 Pasta) with search, category filter, brand filter, detail drawer, `Front` / `Back` toggle, and working clipboard `Copy` buttons for SKU Code, SAP Item Code, and Barcode.
- **Findings:**
  1. **[P1 High] 100% Hardcoded Static File — Zero Backend / Zero Persistence:**
     - `QFI_PRODUCT_CATALOGUE` (`src/data/productCatalogue.ts:4–190`) is a static TypeScript array compiled into the frontend JS bundle. Adding, editing, or discontinuing a SKU requires a developer code change and redeployment.
  2. **[P1 High] Synthetic Placeholder Data & Fake Visuals:**
     - SAP Item Codes (`40010201`, `30010101`, `20010101`…) and EAN-13 Barcodes (`6291001015011`…) are sequential synthetic placeholders, not synced from SAP/QFI Product Master.
     - `PackshotVisual` (`ProductCatalogueModule.tsx:14–106`) renders **CSS colored rectangles** — no real product photos exist, and the `Back` view renders a **hardcoded 9-bar decorative barcode array** (`[2, 1, 3, 1, 2, 1, 2, 3, 1]`) identical for every SKU.
  3. **[P1 High] Completely Disconnected from Core Audit & AI Modules:**
     - Grep across the entire repository confirms `QFI_PRODUCT_CATALOGUE` is imported **only** by `ProductCatalogueModule.tsx` and `MoreWorkspaceScreen.tsx` (for the `"15 SKUs"` badge).
     - **OOS Questionnaire / Reporting:** Uses brand-level detection (`detectedOosBrands` in `CameraWorkflowScreen.tsx:3974`), not SKU records from `productCatalogue.ts`.
     - **Focus SKU Monitoring:** `serverApp.ts:2060–2064` (`OWN_BRANDS_MAP`) and `constants.ts:122–126` (`CATEGORY_BRANDS`) operate strictly on **brand classes**, not SKUs.
     - **Planogram Compliance:** Uses `PLANOGRAM_OWN_BRANDS` (`planogramConfig.ts:42–46`), not SKUs.
     - **Roboflow Detection Classes:** Mapped strictly to brand labels (`F1`, `F2`, `F3`, `PREM`, `SR`, `KFM`, `YARA`, `ZAIN`, `ADEERA`, `AL RAI`, `DAWI`, `QFM`, `QFM PREM`, `OTHER`), with zero `roboflow_class` mapping in `productCatalogue.ts`.
  4. **[P2 Medium] Missing Product Lifecycle Fields:**
     - `CatalogSku` (`src/types.ts:376–387`) has no `status` (`active` / `discontinued` / `new_launch`), `is_focus_sku`, `roboflow_class`, `image_front_url`, `image_back_url`, `launch_date`, or `updated_at` fields.

---

### 4.8 My Performance (`PerformancePortalScreen.tsx`, `MoreWorkspaceScreen.tsx:167–176`)
- **Current Functionality:**
  - From More Workspace, clicking `"My Performance"` navigates to `/performance` (`PerformancePortalScreen.tsx`), which renders a single card displaying the destination URL and a `"Launch Performance Portal"` anchor (`target="_blank" rel="noopener noreferrer"`) opening `VITE_PERFORMANCE_APP_URL` (default: **`https://mt-performance-app.vercel.app/`**).
- **Findings:**
  1. **[P1 High] Unauthenticated Identity Passing via Plaintext Query Params:**
     - `PerformancePortalScreen.tsx:25–26` appends `?repId=<repId>&executive=<name>` directly to the external URL.
     - There is **no signed token, SSO handoff, or session exchange**. If the external portal trusts `repId` from the query string, any executive can edit the URL to view another executive's scorecard; if it ignores query params and demands separate authentication, executives face double login friction.
  2. **[P1 High] Disconnected From MARVIZ's Own Live Performance Engine:**
     - MARVIZ already has an authenticated, Sheets-V2-backed `GET /api/performance/summary` endpoint (`serverApp.ts:2422–2703`) computing PJP Adherence, SOS, Planogram Compliance, Focus SKU Presence, Outlet Coverage, and Trend series.
     - `/performance` displays **none** of these verified metrics inside MARVIZ — it provides zero value offline or if the external Vercel app is down/unreachable.
  3. **[P2 Medium] No Supervisor Team Scorecard View:**
     - Supervisors see the exact same individual external launcher with no ability to inspect executive-by-executive KPI leaderboards from More Workspace.

---

### 4.9 Settings (`SettingsModule.tsx`, `ThemeContext.tsx`, `App.tsx:699–725`)
- **Current Functionality:**
  - Light / Dark display theme preview cards (`mta_theme` in `localStorage`).
  - Text Size scaling selector (`90%`, `100%`, `110%`, `120%` -> `mta_text_scale` in `localStorage`, updating `document.documentElement.style.fontSize` and `--marviz-text-scale`).
  - Read-only Account card displaying `executive.name`, `@executive.username (executive.repId)`, and `executive.role`.
  - Sign Out button with confirmation dialog invoking `handleLogout` -> `POST /api/auth/logout` + `resetAppForLogoutOrSwitch`.
- **Findings:**
  1. **[P1 High] Device-Local Only (`localStorage`) & Not User-Scoped:**
     - Preferences are never saved to a backend or Google Sheet and **do not synchronize across devices**.
     - Keys `mta_theme` and `mta_text_scale` are global per browser rather than per username, so switching executives on a shared tablet overwrites each other's display settings.
  2. **[P1 High] Inaccurate Sign Out Modal Copy:**
     - `SettingsModule.tsx:239` tells the user: `"Saved PJP routes, cached planograms, and synced requests remain preserved for your next login."`
     - In reality, `App.tsx:701–702` calls `clearLivePjpCache()` and `clearFieldRequestsCache()` on logout. Because requests fail to persist to Google Sheets, signing out **destroys locally queued/cached requests**.
  3. **[P1 High] Double-Scaling Text Size Preview Bug:**
     - `ThemeContext.tsx:62` scales root `html.style.fontSize = 16 * textScale` px (making `1rem = 16 * textScale`).
     - `SettingsModule.tsx:163,169` then sets inline `fontSize: ${1.05 * textScale}rem` and `${0.82 * textScale}rem` on the Live Preview — applying `textScale²` (e.g., `120%` renders at `144%`!).
  4. **[P2 Medium] Missing Essential Operational Settings:**
     - No Notification preferences, no Language selector (English / Arabic), no Offline Sync Queue viewer / manual Force Sync button, no Clear Local Cache tool, and no App Version / Sync Digest status indicator.

---

### 4.10 Help & Support (`HelpSupportModule.tsx`)
- **Current Functionality:**
  - Static Supervisor Contact Card (`Modern Trade Field Desk`, hardcoded phone `+974 4400 2026` with `tel:` link & copy button, hardcoded email `mt.supervisor@qfi.qa` with `mailto:` link & copy button).
  - Accordion with 3 hardcoded `QUICK_FAQS`.
- **Findings:**
  1. **[P1 High] 100% Static / Hardcoded — No Support Workflow or Dataset:**
     - Zero backend endpoints, zero Google Sheet tabs, no in-app issue/bug reporting form, no ticket tracking, no screenshot attachment, and no supervisor escalation log.
  2. **[P1 High] Factually False Offline Sync Claim in FAQ #3:**
     - `HelpSupportModule.tsx:20` states: *"Completed audits and requests are safely cached on-device and automatically synced to the Google Sheets backend once connectivity stabilizes."*
     - **Contradicted by code:** Queued requests have neither an automatic background sync worker nor a Google Sheets V2 tab/handler.
  3. **[P2 Medium] Unverified Placeholder Contact Information:**
     - `+974 4400 2026` and `mt.supervisor@qfi.qa` are hardcoded string literals (`HelpSupportModule.tsx:28–29`), not dynamically populated from the `Executives` sheet or a configuration tab.
  4. **[P3 Low] Missing Field Diagnostics:**
     - No "Copy Diagnostics" button (app version, executive ID, sync digest, pending drafts count, online status) to help supervisors/IT troubleshoot field issues.

---

## 5. Existing Google Sheets Architecture & Tab Responsibilities

MARVIZ AI currently relies on **3 separate Google Spreadsheets** and **1 Google Drive folder**:

### Spreadsheet A — MARVIZ Audit V2 Database (`1ZNy_T7Di2sIgtJ_v90ECtwM2c1qD-_poZFjOMQsmaQ8`)
*Managed via `/google-sheets-v2/Code.gs` (API-key authenticated Apps Script V2). Authoritative operational audit store.*

| Tab Name | Responsibility | Primary Key / Row Key | Used by More Workspace? |
| :--- | :--- | :--- | :--- |
| `visits` | Store visit header records (date, start/end time, rep, rep_id, sap_code, outlet, GPS, categories_completed, visit_status) | `visit_id` | Yes — Visit History, Outlet Directory |
| `category_audits` | Completed category audit KPIs (facings, SOS, brand breakdown, planogram score, compliance status, OOS count, Drive URLs) | `row_key` / `audit_id` | Yes — Visit History, Gallery, Outlet Directory |
| `our_market_intel` | Own-brand merchandising audit answers (price tags, shelf strips, wobblers, shelf position, damaged stock, gondola, promo pallet, OOS SKUs, photos) | `row_key` | Partial — Gallery pulls photo columns; **Visit History ignores answers** |
| `competitor_intel` | Competitor promos, pricing, displays, photos | `row_key` | Partial — Gallery pulls `photo_url`; **Visit History ignores rows** |
| `new_product_intel` | New competitor/market SKU sightings & photos | `row_key` | Partial — Gallery pulls `photo_url`; **Visit History ignores rows** |
| `store_intel` | Backroom stock checks, OOS reasons, last delivery, backroom photo | `row_key` | Partial — Gallery pulls `backroom_photo`; **Visit History ignores rows** |
| `sales_intel` | Store order received, SKU count, metric tons | `row_key` | **No** (returned by `/api/visits/:visitId`, ignored by UI) |
| `planogram_compliance` | Bay/row/brand planned vs actual facing diagnostics | `row_key` | **No** (returned by `/api/visits/:visitId`, ignored by UI) |
| `planogram_scorecard_acks` | Executive planogram scorecard acknowledgement & executive notes | `row_key` | Partial — mapped onto audit record; notes not surfaced in Visit History |
| `vision_jobs` | Durable Vision AI job state machine & deduplication lock (`claim_token`, `execution_id`, `callback_id`, `result_json`) | `audit_id` | Indirect — Drive proxy auth checks active jobs |
| `masters` | Static brand-to-category Own/Competitor lookup (`DEFAULT_MASTERS`, 16 rows) | `brand` + `category` | **No** |
| `sync_log` | Apps Script action/error audit trail | append-only | **No** |
| `migration_log` | Historical backfill execution log | `migration_id` | **No** |
| `migration_unmatched` | Unmatched legacy rows flagged during backfill | `migration_id` + row | **No** |

### Spreadsheet B — PJP & Master Data Sheet (`1utP_XvGTmAmduJOujPZO31BWVnd9kRV1lez-8Wh5FTI`)
*Read via public CSV export endpoints in `serverApp.ts:4281–4300` (5-min server cache). Manually maintained externally.*

| Tab Name | GID | Responsibility | Used by More Workspace? |
| :--- | :---: | :--- | :--- |
| `Customer_Master` | `0` | Master outlet directory (`sap_code`, `cust_name`, `account`, `branch`, `area`, `channel`, `latitude`, `longitude`, `status`) | Yes — Outlet Directory enrichment (but restricted by `assignedOutletPool` bug) |
| `Executive_Assignments` | `1612685523` | Monthly executive-to-outlet assignments (`month`, `rep_id`, `executive`, `sap_code`, `is_active`) | **Under-used** — `OutletDirectoryModule` ignores full monthly assignments due to 1-day filter in `buildExecutiveOutletsFromLivePjp` |
| `PJP_Schedule` | `1710652195` | Daily dated visit schedules (`date`, `day`, `rep_id`, `executive`, `sap_code`, `visit_order`, `planned_categories`) | Yes — Visit frequency & today's outlet pool |
| `Executives` | `1561394590` | Executive roster, rep_id, username, PIN, territory, role | Auth/scoping only (not used for Help & Support supervisor contacts) |

### Spreadsheet C — Planograms Sheet (`gid=847697659`, accessed via `PLANOGRAMS_WEB_APP_URL`)
*Read via `POST { action: 'planograms' }` in `serverApp.ts:3997` (unauthenticated GAS Web App).*

| Tab Name | GID | Responsibility | Used by More Workspace? |
| :--- | :---: | :--- | :--- |
| `Planograms` | `847697659` | Store/category planogram layouts (`planogram_id`, `sap_code`, `cust_name`, `category`, `version`, `status`, `superseded_at`, `bays_json`, `brand_totals_json`, `total_faces`, `rows_found`, `image_original_url`, `image_annotated_url`, `target_sos`, `notes`, `created_by/at`, `updated_by/at`) | Yes — Planogram Library (read-only, active rows only) & Camera Compliance |

### Google Drive Storage (`19gOKo7bgAMoB4zu_DBSbodeEr_wMGJCL`)
*Hierarchical folder structure `"MT Visit Photos / YYYY-MM / <outlet> /"` managed by `Code.gs` `handleUploadDrivePhoto`.*
- Used by Gallery via `/api/drive/image`. **Not yet used** for Request evidence attachments or Product Catalogue packshots.

---

## 6. Missing Datasets & Schema Requirements

Where existing sheets already serve the domain, **reuse/extension is recommended** over creating fragmented spreadsheets.

### 6.1 `field_requests` (Requests Master) — **NEW TAB REQUIRED (P0)**
- **Reuse Opportunity:** Add directly to **Spreadsheet A (Audit V2)** (`1ZNy_T7Di2sIgtJ_v90ECtwM2c1qD-_poZFjOMQsmaQ8`) inside `google-sheets-v2/Code.gs` so it inherits `LockService`, `API_KEY` validation, Drive photo upload (`MT Request Attachments / YYYY-MM /`), and `sync_digest`.
- **Unique ID:** `request_id` (UUID/deterministic ID) + human-readable `reference_code` (atomic counter stored in `PropertiesService`, eliminating `/tmp` collisions).
- **Columns:** `request_id`, `reference_code`, `type`, `priority`, `status`, `outlet_sap_code`, `outlet_name`, `planogram_id`, `planogram_version`, `planogram_category`, `description`, `attachment_drive_id`, `attachment_drive_url`, `created_by_rep_id`, `created_by_name`, `created_by_role`, `created_at`, `assigned_supervisor_rep_id`, `reviewed_by_rep_id`, `reviewed_by_name`, `reviewed_at`, `manager_remarks`, `resolved_at`, `updated_at`, `is_cancelled`.
- **Relationships:** `outlet_sap_code` -> `Customer_Master.sap_code`; `created_by_rep_id` / `reviewed_by_rep_id` -> `Executives.rep_id`; `planogram_id` -> `Planograms.planogram_id`.
- **Required APIs:** `GET /api/requests` (with status/type/rep filters), `POST /api/requests` (uploads attachment to Drive first, writes row to Sheets V2), `PATCH /api/requests/:id` (supervisor decision OR executive cancel/edit while `Pending`).
- **Owner & Permissions:** Owner: MT Operations Lead. Executives: Create, Read own, Cancel/Edit own while `Pending`. Supervisors: Read all team, Approve/Reject/Complete, Add remarks.

### 6.2 `field_request_history` (Request Status History) — **NEW TAB REQUIRED (P1)**
- **Location:** **Spreadsheet A (Audit V2)**.
- **Unique ID:** `history_id` (`request_id|seq`).
- **Columns:** `history_id`, `request_id`, `reference_code`, `from_status`, `to_status`, `actor_rep_id`, `actor_name`, `actor_role`, `note`, `timestamp`.
- **Relationships:** `request_id` -> `field_requests.request_id`.
- **Permissions:** Append-only on every create/transition/comment; Read scoped identically to parent request.

### 6.3 `Product_Master` (Product Catalogue) — **NEW TAB REQUIRED (P1)**
- **Location:** **Spreadsheet B (PJP & Master Data Sheet)** or **Spreadsheet A (Audit V2)** (recommended: Spreadsheet B alongside `Customer_Master`, or Spreadsheet A if Apps Script write-API CRUD is desired).
- **Unique ID:** `sku_code` (with unique constraint on `sap_item_code` and `barcode`).
- **Columns:** `sku_code`, `sap_item_code`, `barcode`, `product_name`, `brand_code`, `category`, `pack_size`, `packaging_config`, `description`, `is_focus_sku`, `roboflow_class`, `status` (`active` | `new_launch` | `discontinued`), `image_front_drive_id`, `image_front_url`, `image_back_drive_id`, `image_back_url`, `sort_order`, `updated_by`, `updated_at`.
- **Relationships:** `brand_code` -> `masters.brand` & `PLANOGRAM_OWN_BRANDS`; `roboflow_class` -> Roboflow/n8n detection labels; `sku_code` -> OOS SKU checklist & Focus SKU KPI calculations.
- **Required APIs:** `GET /api/catalogue` (cached, all authenticated users), `POST /api/catalogue` & `PATCH /api/catalogue/:skuCode` (Supervisor/Admin only).
- **Owner & Permissions:** Owner: Trade Marketing / Brand Manager. Executives: Read-only. Supervisors/Admin: Create, Update, Deactivate.

### 6.4 Planogram Master & Planogram Versions — **REUSE EXISTING `Planograms` TAB (`gid=847697659`) (P1)**
- **Reuse Assessment:** The existing `Planograms` tab **already stores versioned rows** (`planogram_id`, `sap_code`, `category`, `version`, `status` = `active`/`superseded`, `superseded_at`, `created_by`, `updated_by`). **No separate `Planogram Versions` tab is needed** unless binary approval audit trails are required.
- **Missing Pieces:**
  1. Add `API_KEY` verification to the Planograms Apps Script Web App (`PLANOGRAMS_WEB_APP_URL`) and move URL strictly server-side.
  2. Expose `?includeHistory=1` on `GET /api/planograms` so Planogram Library can show previous superseded versions per outlet + category.
  3. Add Supervisor-only `POST /api/planograms` (creates new version `v+1`, atomically marks previous active row `superseded` with `superseded_at`, uploads layout photo to Drive) and `PATCH /api/planograms/:id/status`.

### 6.5 Outlet Master — **REUSE EXISTING `Customer_Master` TAB (`gid=0`) (P0/P1)**
- **Reuse Assessment:** **Do NOT create a duplicate `Outlet Master` tab.** `Customer_Master` in Spreadsheet B (`1utP_XvGTmAmduJOujPZO31BWVnd9kRV1lez-8Wh5FTI`) is already the authoritative store master.
- **Recommended Additions to `Customer_Master`:** Add optional columns `applicable_categories` (e.g., `Flour, Edible Oil, Pasta` — resolves the hardcoded 3-category completion bug globally), `contact_person`, `contact_phone`, `updated_by`, `updated_at`.
- **Missing APIs (if in-app outlet editing is approved):** Deploy an authenticated Apps Script Web App on Spreadsheet B (instead of read-only CSV export) supporting Supervisor-only `POST /api/outlets` and `PATCH /api/outlets/:sapCode`.

### 6.6 `executive_preferences` (Executive Preferences) — **NEW TAB OPTIONAL (P2)**
- **Location:** **Spreadsheet A (Audit V2)** (small 12-row table: 10 executives + 2 supervisors).
- **Unique ID:** `rep_id`.
- **Columns:** `rep_id`, `username`, `theme` (`dark` | `light`), `text_scale`, `language` (`en` | `ar`), `notifications_enabled`, `default_landing_route`, `updated_at`.
- **Required APIs:** `GET /api/preferences`, `PATCH /api/preferences` (strictly scoped to `req.authSession.repId`).
- **Permissions:** Each user reads/writes only their own row.

### 6.7 `support_tickets` (Support Tickets) — **NEW TAB OPTIONAL (P2)**
- **Location:** **Spreadsheet A (Audit V2)** (or optionally merged into `field_requests` as a `Technical Support` request type if you prefer a unified supervisor inbox).
- **Unique ID:** `ticket_id` (`SUP-YYYY-NNNN`).
- **Columns:** `ticket_id`, `rep_id`, `rep_name`, `category` (`App Bug` | `Camera/AI` | `Sync Issue` | `Account/Access` | `Other`), `subject`, `description`, `screenshot_drive_url`, `diagnostics_json` (app version, sync digest, user agent), `status` (`Open` | `In Progress` | `Resolved`), `assigned_to`, `resolution_note`, `created_at`, `updated_at`.
- **Required APIs:** `GET /api/support/tickets`, `POST /api/support/tickets`, `PATCH /api/support/tickets/:id` (Supervisor/Admin).

### 6.8 `notifications` (Notification Records) — **NEW TAB RECOMMENDED (P2)**
- **Location:** **Spreadsheet A (Audit V2)**.
- **Unique ID:** `notification_id`.
- **Columns:** `notification_id`, `recipient_rep_id`, `type` (`request_created` | `request_approved` | `request_rejected` | `planogram_updated` | `support_reply`), `title`, `message`, `entity_type`, `entity_id`, `target_route`, `is_read`, `read_at`, `created_at`.
- **Required APIs:** `GET /api/notifications`, `PATCH /api/notifications/:id/read`, `POST /api/notifications/read-all`.
- **Permissions:** Users can only read/mark-read notifications where `recipient_rep_id === session.repId`.

---

## 7. Functional vs Non-Functional Buttons & Interactions Audit

| Module | Button / Control | Status | Technical Details / Defect |
| :--- | :--- | :---: | :--- |
| **More Hub** | All 9 module navigation tiles | **Functional** | Routes via React Router (`ROUTES.*`). |
| **Requests** | `New Request` / `Cancel` / Type / Outlet / Priority / Description | **Partial** | Works in UI, but Outlet dropdown only lists today's PJP stops (`assignedOutletPool`). |
| **Requests** | `Attach Evidence Photo` / `Remove` | **Partial** | Compresses photo in browser, saved only to `/tmp` & `localStorage`; **never uploaded to Drive or Sheets**. |
| **Requests** | `Submit Request` | **Broken (Persistence)** | Posts to `/api/requests`, gets fake `sheetsSynced: true`, stored only in ephemeral `/tmp` + `localStorage`. |
| **Requests** | `Approve` / `Reject` / `Mark Completed` (Supervisor) | **Broken (Cross-Device)** | Works only if hitting the exact same warm Vercel container; returns **404** after cold start or across instances; Sheets update silently fails. |
| **Requests** | `Refresh` button | **Partial** | Calls `GET /api/requests`, which fails silently on Apps Script `get_requests` and returns `/tmp` + `localStorage`. |
| **Gallery** | Search, Category chips, Outlet select, Date From/To | **Functional** | Queries `/api/gallery` with filters (except outlet dropdown is limited to today's PJP stops + loaded items). |
| **Gallery** | `Load More Photos` | **Functional** | Cursor pagination via `/api/gallery`. |
| **Gallery** | Modal Zoom (`+`, `-`, `Reset`, pinch-to-zoom), Close | **Functional** | Smooth transform scaling `100%`–`350%`. |
| **Gallery** | `Analysed` / `Original` toggle | **Mostly Non-Functional** | Only appears if `originalUrl !== annotatedUrl`; because `original_photo_drive_url` is never written at capture time, toggle is hidden on Sheets V2 history. |
| **Gallery** | **Download Photo** | **Missing** | No download button exists in component. |
| **Outlet Directory** | Search, Account filter, Status tabs | **Functional (on truncated list)** | Filters correctly, but underlying list is truncated to 1 day's PJP stops. |
| **Outlet Directory** | `Copy` SAP Code / `Copy` GPS Coordinates | **Functional** | Copies to clipboard with visual checkmark feedback. |
| **Outlet Directory** | `View Outlet Analytics`, `View on Map`, `View Visit Logs`, `View Gallery` | **Functional** | Navigates with query params (`?outlet=...`, `?q=...`). |
| **Outlet Directory** | **Add / Edit / Archive Outlet** | **Missing** | Read-only UI. |
| **Visit History** | Search, Status filter (`All`/`Completed`/`In Progress`), Click visit card | **Functional** | Opens `/visits/:visitId` and fetches `/api/visits/:visitId`. |
| **Visit History** | Date From / Date To inputs | **Partial** | Only filters already-loaded 30-day client cache; does **not** fetch older dates from backend automatically. |
| **Visit History** | `Load Older Visits` | **Functional** | Paginates `/api/audits/history`. |
| **Visit History** | `View in Gallery` (in Visit Detail) | **Functional** | Navigates to `/gallery?outlet=<outletName>`. |
| **Visit History** | **View Questionnaire / Market Intel / Competitor Intel / OOS Reasons** | **Missing** | Data returned by API, zero UI rendered. |
| **Planogram Library** | Search, Account filter, Category chips, Card click, Zoom (`+`/`-`/`Reset`) | **Functional** | Works on active planograms. |
| **Planogram Library** | `Request Planogram Change` | **Partial (Broken Downstream)** | Prefills `/requests`, which lacks durable persistence. |
| **Planogram Library** | **Upload / Edit / Approve / Version History** | **Missing** | Strictly read-only active view. |
| **Product Catalogue** | Search, Category chips, Brand select, SKU card click | **Functional (Static Data)** | Filters 15 hardcoded SKUs. |
| **Product Catalogue** | `Front` / `Back` packshot toggle | **Mock / Simulated** | Flips CSS graphic mockup with fake static 9-bar barcode. |
| **Product Catalogue** | `Copy` SKU Code / SAP Item Code / Barcode | **Functional (Synthetic Data)** | Copies hardcoded placeholder codes. |
| **Product Catalogue** | **Add / Edit / Discontinue SKU** | **Missing** | Strictly read-only hardcoded file. |
| **My Performance** | `Launch Performance Portal` | **Functional (External Link)** | Opens `https://mt-performance-app.vercel.app/?repId=...&executive=...` in new tab without auth token. |
| **My Performance** | `Back to More` | **Functional** | Navigates to `/more`. |
| **Settings** | `Light Mode` / `Dark Mode` cards | **Functional (Device-Local)** | Persists to `localStorage` (`mta_theme`) only. |
| **Settings** | Text Size (`Small` / `Default` / `Large` / `Extra Large`) | **Functional (Buggy Preview)** | Updates global `html` font size in `localStorage` (`mta_text_scale`), but Live Preview double-scales (`scale²`). |
| **Settings** | `Sign Out` -> `Stay Signed In` / `Confirm Sign Out` | **Functional (Misleading Copy)** | Calls `/api/auth/logout` and clears session, PJP cache, and Requests cache (contradicting modal preservation text). |
| **Help & Support** | `Call Supervisor` (`tel:`), `Email Supervisor` (`mailto:`), Copy Phone/Email | **Functional (Static Placeholder)** | Triggers OS dialer/mail client for hardcoded `+974 4400 2026` / `mt.supervisor@qfi.qa`. |
| **Help & Support** | Quick FAQ accordions (3 items) | **Functional (1 False Answer)** | Expands/collapses; FAQ #3 inaccurately promises automatic offline request sync. |
| **Help & Support** | **Submit Support Ticket / Report Issue** | **Missing** | No form or workflow exists. |

---

## 8. Incomplete User Journeys

1. **Executive Submits Request -> Supervisor Approves -> Executive Tracks Status (BROKEN):**
   - Executive submits a "Planogram Change" or "Manager Visit" request with an evidence photo. UI displays `"Request submitted & synced to Google Sheets"`.
   - In reality, Sheets V2 rejects the unknown action silently, the photo is never uploaded to Drive, and the record lives only in one Vercel container's `/tmp`.
   - Supervisor logs in on another device/container -> **never sees the request** (or gets HTTP 404 when attempting approval). If the executive signs out, their local copy is wiped too.
2. **Supervisor Reviews Team Outlet Portfolio in Outlet Directory (BROKEN):**
   - Supervisor opens More -> Outlet Directory expecting to inspect all Modern Trade outlets across all 10 executives.
   - Because `OutletDirectoryModule` receives `assignedOutletPool` (today's personal PJP stops), the supervisor sees either only their own daily stops or 4 hardcoded demo stores.
3. **Executive Looks Up an Outlet Scheduled Tomorrow to Submit a Request or Check History (BROKEN):**
   - Because `assignedOutletPool` filters `PJP_Schedule` to a single date, outlets assigned to the executive on other days of the month disappear from Outlet Directory and Requests' outlet picker.
4. **Supervisor Audits a Completed Visit's Full Questionnaire & Competitor Intel in Visit History (INCOMPLETE):**
   - Supervisor opens `/visits/:visitId` to check whether price tags were OK, what competitor promotions were spotted, why OOS occurred, or whether an order was received.
   - Despite the backend returning all 5 intel tables, the UI only displays summary SOS/Planogram/OOS numbers and photos — the supervisor must open Google Sheets directly to read field intelligence.
5. **Executive Compares Original vs AI-Annotated Shelf Photo or Downloads Photo in Gallery (INCOMPLETE):**
   - Executive opens an archived audit photo in Gallery -> cannot toggle to Original (never saved to Drive/Sheets), cannot download the photo for the store manager, and receives 403 errors on photos older than their latest 250 captures.
6. **Trade Marketing Updates a Planogram or Launches a New SKU (UNSUPPORTED IN APP):**
   - Neither Planogram Library nor Product Catalogue has an admin/supervisor write workflow; Product Catalogue requires editing TypeScript source code and redeploying the entire application.
7. **Executive Views Personal KPI Scorecard in My Performance (DISCONNECTED):**
   - Executive taps "My Performance" -> leaves MARVIZ entirely for an external URL with unauthenticated query params instead of viewing verified MARVIZ KPIs seamlessly.

---

## 9. Data Persistence & Synchronization Gaps

| Gap | Affected Module(s) | Technical Root Cause | Severity |
| :--- | :--- | :--- | :---: |
| **Silent Apps Script Action Rejection** | Requests | `serverApp.ts:5190` checks `res.ok` (always `true` for GAS HTTP 200) instead of parsing `json.ok === true`. `Code.gs` has no `field_requests` tab or handlers. | **P0** |
| **Ephemeral Serverless `/tmp` Storage** | Requests | `FIELD_REQUESTS_FILE` stored in `/tmp/qfi-mta-data/field_requests.json` (`serverApp.ts:474,490`), lost across Vercel cold starts and never shared across concurrent Lambda instances. | **P0** |
| **Missing Offline Queue Sync Flusher** | Requests | `requestsService.ts` writes `syncState: 'queued'` to `localStorage`, but no reconnection listener or retry job exists to flush queued requests to `/api/requests`. | **P1** |
| **Original Shelf Photo Not Saved** | Gallery, Visit History | `original_photo_drive_url` column exists in `Code.gs:65`, but capture/sync pipeline only uploads and persists `annotated_drive_photo_url`. | **P0** |
| **No Persistent Backend for Preferences** | Settings | `ThemeContext.tsx` writes only to non-user-scoped browser `localStorage` (`mta_theme`, `mta_text_scale`). | **P1** |
| **Hardcoded Static Product Catalogue** | Product Catalogue | `QFI_PRODUCT_CATALOGUE` lives in `src/data/productCatalogue.ts`, never persisted in Sheets/DB. | **P1** |
| **Cache Lag on Read-Only Master Sheets** | Outlet Directory, Planogram Library | 5-minute in-memory server TTL + localStorage cache on `/api/pjp/live` and `/api/planograms`; no manual "Sync Master Data" trigger in More Workspace. | **P2** |
| **Logout Wipes Unsynced Local Requests** | Requests, Settings | `App.tsx:702` calls `clearFieldRequestsCache()` unconditionally on logout, deleting queued requests even though Settings modal promises preservation. | **P1** |

---

## 10. Executive vs Supervisor Permission (RBAC) Gaps

*Role predicate is consistent across frontend (`src/types.ts:389` `isSupervisorRole`) and backend (`serverAuth.ts:525` `isServerSupervisorRole`): matches `senior`, `supervisor`, `manager`, `admin`, `lead`, `head`.*

| Area | Current State | Gap / Risk | Severity |
| :--- | :--- | :--- | :---: |
| **Outlet Directory (Supervisor View)** | Receives `assignedOutletPool` (1-day personal PJP stops) instead of full `Customer_Master` / team outlets. | Supervisors cannot browse team outlets in Outlet Directory. | **P0** |
| **Gallery Drive Image Proxy (Executive >250 Photos)** | `isDriveFileAuthorizedForExecutive` (`serverApp.ts:1851`) fetches only the latest 250 gallery items. | Executives get false **HTTP 403** on their own older photos. | **P0** |
| **Requests Approval (Supervisor)** | Server enforces `requireSupervisor` on `PATCH /api/requests/:id`, UI gates controls with `canApprove`. | Backend RBAC is correct, but broken `/tmp` storage prevents supervisors from actually seeing/approving executive requests cross-device. | **P0** |
| **`/api/pjp/live` Data Exposure (Executive)** | Returns unfiltered `customerMaster` and `masterOutlets` (all company outlets + other reps' assignments) to regular executives (`serverApp.ts:4170,4175`). | Non-supervisor executives receive other executives' store lists in network payload. | **P2** |
| **Planograms Upstream Auth** | `GET /api/planograms` requires MARVIZ session, but upstream `PLANOGRAMS_WEB_APP_URL` accepts unauthenticated POSTs and its URL is exposed in `src/config/planogramConfig.ts:4`. | Anyone inspecting the JS bundle can call the Planograms GAS URL directly bypassing MARVIZ auth. | **P1** |
| **My Performance External Handoff** | Plaintext `?repId=` & `?executive=` query params passed to `mt-performance-app.vercel.app`. | No authenticated identity proof; trivially spoofable if external app trusts query params. | **P1** |
| **Gallery & Visit History Supervisor Filtering** | Backend `/api/gallery` and `/api/audits/history` support `?repId=` for supervisors, but UI exposes no Executive filter dropdown (and Visit History list cards omit executive name). | Supervisors cannot filter photos or visits by specific executive in UI. | **P2** |
| **Settings Shared-Device Isolation** | `mta_theme` and `mta_text_scale` stored globally in `localStorage`. | Changing accessibility/theme affects all users signing into a shared device. | **P2** |

---

## 11. Technical Debt & Redundant Implementations

1. **Duplicate / Conflicting Brand & SKU Definitions Across 4 Places:**
   - `src/constants.ts` (`CATEGORY_BRANDS`, `BRAND_COLORS`)
   - `src/config/planogramConfig.ts` (`PLANOGRAM_OWN_BRANDS`, `PLANOGRAM_COMPETITOR_BRANDS`)
   - `serverApp.ts:2060` (`OWN_BRANDS_MAP`)
   - `google-sheets-v2/Code.gs:100` (`DEFAULT_MASTERS`)
   - `src/data/productCatalogue.ts` (`QFI_PRODUCT_CATALOGUE` — completely isolated from all 4 above)
2. **Duplicate `PLANOGRAMS_WEB_APP_URL` Hardcoding:** Defined in both `serverApp.ts:39–41` and client-exposed `src/config/planogramConfig.ts:4–5` (client code never calls it directly; only `/api/planograms` is called).
3. **Redundant `fetchFieldRequests()` Trigger:** Fetched both in `App.tsx:854–857` on login AND again inside `MoreWorkspaceScreen.tsx:59–74` on every mount.
4. **Hardcoded `>= 3` Category Completion Logic Still Present in More Modules:** Found in `OutletDirectoryModule.tsx:207` and `VisitLogsModule.tsx:270` despite multi-outlet category variability.
5. **Legacy `INITIAL_OUTLETS` Demo Store Fallback (`pjpService.ts:400`):** Silently substitutes 4 hardcoded demo stores whenever an executive or supervisor has no matching PJP rows for the selected date.
6. **Dead / Unrendered Payload Overhead on `/api/visits/:visitId`:** Apps Script reads and serializes 8 tabs (`our_market_intel`, `competitor_intel`, `new_product_intel`, `store_intel`, `sales_intel`, `planogram_compliance`, `planogram_scorecard_acks`, `vision_jobs`) on every visit detail view, but `VisitLogsModule.tsx` discards 7 of them.
7. **Quadratic Text-Scale Live Preview (`SettingsModule.tsx:163,169`):** Combines `rem` (already scaled by root `html.fontSize`) with manual `* textScale` multiplier.

---

## 12. Recommended Improvements (Prioritized by Severity)

### P0 Critical (Must Fix Before Operational Rollout)
1. **Implement Real Google Sheets V2 Persistence for Requests:**
   - Add `field_requests` and `field_request_history` tabs + `get_requests`, `sync_request`, `update_request_status` handlers to `google-sheets-v2/Code.gs`.
   - Upload request evidence attachments to Google Drive (`MT Request Attachments / YYYY-MM /`) via `handleUploadDrivePhoto` instead of dropping them or stuffing base64 into `/tmp`.
   - Update `serverApp.ts` `/api/requests*` to parse `json.ok === true` from Apps Script, remove `/tmp` as authoritative store (fail closed if Sheets V2 fails), use atomic sequence IDs in `PropertiesService`, and fetch from Sheets V2 on `PATCH /api/requests/:id`.
2. **Fix Outlet Pool Scoping Across More Workspace:**
   - Build a dedicated `executiveAssignedOutlets` selector from **all active `Executive_Assignments` rows** (joined with `Customer_Master`), not just today's single-day `PJP_Schedule` stops; remove silent fallback to 4 hardcoded `INITIAL_OUTLETS`.
   - Pass full `Customer_Master` outlets (tagged with assigned executive) to `OutletDirectoryModule`, `RequestsModule`, `GalleryModule`, and `VisitLogsModule` for **Supervisors**.
3. **Fix Visit History Data Integrity & Render Full Visit Detail:**
   - Stop copying `planogramPct` into `focusSkuCompliancePct` in `VisitLogsModule.tsx`; display actual `focus_sku_compliance_pct` (or `N/A` if unavailable).
   - Render the already-hydrated `ourMarketIntel`, `competitorIntel`, `newProductIntel`, `storeIntel`, `salesIntel`, `planogramCompliance`, and `planogramScorecardAcks` sections in the Visit Detail view.
4. **Fix Gallery Drive Authorization Cap & Original Photo Persistence:**
   - Fix `isDriveFileAuthorizedForExecutive` (`serverApp.ts:1850`) by adding a targeted `verify_drive_file_owner` action in `Code.gs` (checking exact `drive_id` ownership without a 250-item truncation cap).
   - Persist `original_photo_drive_url` during audit upload/sync (or hide the `Original` toggle cleanly until original uploads are enabled).

### P1 High (Operational Completeness & Accuracy)
5. **Migrate Product Catalogue to a Persistent `Product_Master` Tab & Connect to Operations:**
   - Create `Product_Master` sheet tab + `GET/POST/PATCH /api/catalogue` APIs, replace synthetic SAP codes/barcodes with verified QFI data, upload real packshots to Drive, and link `is_focus_sku` / `sku_code` / `roboflow_class` to OOS checklists and Focus SKU KPIs.
6. **Upgrade My Performance to Hybrid In-App + Secure Portal View:**
   - Render live in-app KPIs on `/performance` using MARVIZ's existing `/api/performance/summary` endpoint (works offline via cached snapshot, adds Supervisor team view).
   - Keep external MT KPI Scorecard link as a secondary action, and either remove plaintext `repId` query params or implement a signed short-lived SSO handoff token if the external app supports it.
7. **Secure & Enhance Planogram Library:**
   - Remove hardcoded `PLANOGRAMS_WEB_APP_URL` from client-side `src/config/planogramConfig.ts`; add `API_KEY` verification to the Planograms Apps Script.
   - Expose version history (`includeHistory=1`) in Planogram Library and add Supervisor-only Upload/Update/Supersede workflow (if in-app management is approved).
8. **Fix Hardcoded 3-Category Completion Thresholds:**
   - Replace `>= 3` checks in `OutletDirectoryModule.tsx:207` and `VisitLogsModule.tsx:270` with each outlet's actual `plannedCategories` / `applicable_categories`.
9. **Fix Settings & Help/Support Accuracy and Persistence:**
   - User-scope `localStorage` keys (`mta_theme_<username>`, `mta_text_scale_<username>`) and optionally sync to `executive_preferences` tab.
   - Fix `SettingsModule.tsx` double-scaled Live Preview and align Sign Out modal copy with actual cache behavior (preserve queued unsynced drafts/requests on sign out until synced).
   - Replace hardcoded Help & Support contact placeholders with live supervisor contact info, correct FAQ #3, and add an in-app Support Ticket / Issue Report form + diagnostic copy button.

### P2 Medium (UX & Governance Polish)
10. **Add Gallery Download Button, Executive Filter (Supervisors), Date Presets, and Visit Detail Link.**
11. **Add Visit History Server-Side Date Re-Querying (>30 Days) & Supervisor Executive Filter + Rep Name on Cards.**
12. **Add Offline Queue Flusher, Cancel/Edit Pending Request, and In-App Notification Records (`notifications` tab) for Requests.**
13. **Scope `customerMaster` / `masterOutlets` in `/api/pjp/live` for non-supervisor executives** (only send outlets assigned to the executive or needed for ad-hoc territory rules).

---

## 13. Prioritized Implementation Roadmap

| Phase | Target Scope | Estimated Effort | Dependencies / Outcomes |
| :--- | :--- | :---: | :--- |
| **Phase A — P0 Data Integrity & Persistence Fixes** | 1. Add `field_requests` & `field_request_history` to `Code.gs` + Drive attachment upload + fix `/api/requests*` fail-closed persistence.<br>2. Fix `assignedOutletPool` (all `Executive_Assignments` for executives; full `Customer_Master` for supervisors) + remove `INITIAL_OUTLETS` fallback.<br>3. Fix `VisitLogsModule` fake `focusSkuCompliancePct` + render all 5 field-intel & planogram tables.<br>4. Fix Gallery 250-photo Drive proxy auth cap + add Download button. | 3–4 days | Requires deploying updated `google-sheets-v2/Code.gs` Web App version. Unblocks reliable daily use of Requests, Outlet Directory, Visit History, and Gallery. |
| **Phase B — Resource Library & Performance Modernization** | 1. Create `Product_Master` tab + `/api/catalogue` API + real Drive packshots + link to OOS/Focus SKU.<br>2. Secure `PLANOGRAMS_WEB_APP_URL` (server-only + API key), add Planogram version history viewer (and optional Supervisor upload UI).<br>3. Build in-app My Performance scorecard screen backed by `/api/performance/summary` + external portal button.<br>4. Fix hardcoded `>= 3` category completion logic across More modules. | 3–5 days | Requires QFI master SKU list (real SAP codes, barcodes, packshots) & approval on Planogram in-app editing scope. |
| **Phase C — Operational Polish, Settings & Support** | 1. Add Supervisor executive filters to Gallery & Visit History + auto-query Visit History for >30d dates.<br>2. Add `executive_preferences` sync (or user-scoped settings) + fix Live Preview double-scaling + fix Sign Out copy/queue preservation + add Offline Sync Queue viewer.<br>3. Replace static Help & Support contacts, fix FAQ #3, add Support Ticket submission + Diagnostics export.<br>4. Add `notifications` tab & inbox bell for Request status updates. | 2–3 days | Completes full cross-device operational readiness for all 9 More Workspace modules. |

---

## 14. Decisions Requiring User Approval Before Implementation

Please confirm your preferences on the following items before any code or Google Sheets changes are made:

1. **Requests Storage Location:** Approve adding `field_requests` and `field_request_history` tabs directly into **Audit V2 Spreadsheet (`1ZNy_T7Di2sIgtJ_v90ECtwM2c1qD-_poZFjOMQsmaQ8`)** and storing request evidence photos in Google Drive (`MT Request Attachments / YYYY-MM /`).
2. **Original Shelf Photos in Gallery:** Should we upload and store the **unannotated original shelf photo** alongside the AI-annotated photo on every audit (`original_photo_drive_url`) so the Gallery `Original / Analysed` toggle works historically (doubles Drive photo storage), or keep annotated-only and remove the unused toggle?
3. **Outlet Directory Write Permissions:** Should Outlet Directory remain **read-only** (managed in `Customer_Master` Google Sheet, with executive corrections routed via Requests) or should **Supervisors** be allowed to create/edit/deactivate outlets directly inside MARVIZ?
4. **Planogram Library Write Permissions:** Should Planogram Library stay **read-only with added Version History** (managed via the existing Planograms tool/sheet), or should **Supervisors** be able to upload/supersede planograms directly inside MARVIZ?
5. **Product Catalogue Master Data:** Confirm whether you will supply the official QFI **Product Master** (real SAP item codes, EAN-13 barcodes, Focus SKU flags, and packshot images) and whether `Product_Master` should live in Spreadsheet B (Master Data) or Spreadsheet A (Audit V2).
6. **My Performance Direction:** Approve rendering live in-app KPIs from MARVIZ's `/api/performance/summary` inside `/performance` while keeping the external `mt-performance-app.vercel.app` link as an optional launch button (and confirm whether the external app requires SSO or should stop receiving plaintext `?repId=` query params).
7. **Support Tickets vs Unified Requests:** Should technical/field support issues use a dedicated `support_tickets` tab in Help & Support, or route into the unified `field_requests` workflow under a `Technical Support` category? Also please confirm the real **Modern Trade Supervisor phone number and email address** to replace the hardcoded placeholders.
8. **Executive Preferences Sync:** Should Settings (`theme`, `textScale`, and future language/notification preferences) sync cross-device via an `executive_preferences` tab in Audit V2, or remain strictly user-scoped device-local?
