# MARVIZ AI — More Workspace Final Implementation Report (MW-01 through MW-05)

**Generated:** 2026-12-03  
**Scope:** Completion of MW-01 Final Corrections, MW-02 (Operational Records), MW-03 (Product Master & Catalogue), MW-04 (Governed Planogram Management), and MW-05 (Secondary Modules).

---

## 1. Module-by-Module Completion Status

| Phase | Module | Code Status | Production Activation Requirement | Summary of Changes |
| :--- | :--- | :--- | :--- | :--- |
| **MW-01** | **Requests** | **Complete** | Redeploy updated `google-sheets-v2/Code.gs` | Private-by-default Google Drive attachment uploads, authenticated backend Drive streaming (`fetch_drive_file_content`), scalable record-level Drive ownership check (`verify_drive_file_owner`), IndexedDB offline attachment storage (`mta_photos_db`), owner-scoped legacy draft migration (`migrateOrPurgeLegacyStorage`), strict supervisor RBAC & history integrity. |
| **MW-02** | **Outlet Directory** | **Complete** | Active immediately on frontend/server deploy | Connected `assignedOutletPool` to `buildAssignedOutletPoolForExecutive` so executives see their **complete assigned outlet master** (all assignments + full schedule + customer master) and supervisors see the **complete authorized team directory** with executive filter. SAP codes enforced as stable identifiers; historical visits & actual performance linked; read-only in-app with `"Request Outlet Info Correction"` CTA pre-filling MW-01 Requests. |
| **MW-02** | **Visit History** | **Complete** | Active immediately on frontend/server deploy | Eliminated all erroneous `focusSkuCompliancePct = planogramPct` substitutions (now strictly uses genuine `focusSkuCompliancePct` or `null` -> `N/A`). Rendered all **five field intelligence datasets** (`Our Market Intel`, `Competitor Intel`, `New Product Intel`, `Store / Backroom Intel`, `Sales / Order Intel`) with `N/A` fallbacks. Added `>30 days` historical date-range query and pagination controls. |
| **MW-02** | **Gallery** | **Complete** | Redeploy updated `google-sheets-v2/Code.gs` | Removed arbitrary 250-photo authorization cap via scalable `verify_drive_file_owner` scan across all historical sheets. Removed Original/Analysed toggle (retaining AI-annotated shelf photos only). Added authenticated photo downloads (`?download=1&filename=...`), supervisor executive filter, historical date filters, and clickable Visit Reference links (`/visits/:visitId`). |
| **MW-03** | **Product Catalogue** | **Complete** | Run `setupProductMasterSchema()` in PJP Master Sheet & populate CSV data | Removed all 15 synthetic SKUs, fabricated barcodes, and CSS bottle packshot mocks (`QFI_PRODUCT_CATALOGUE = []`). Added `Product_Master` and `Outlet_Assortment` schemas, Apps Script setup helper, CSV templates, authenticated `/api/products` and `/api/products/assortment` routes, live catalogue UI with honest unpopulated empty states, and explicit **brand-level Vision AI vs SKU-level tracking** helpers (`resolveOutletSkuRequirements`, `evaluateFocusSkuCompliance`). |
| **MW-04** | **Planogram Library** | **Complete** | Deploy `/google-sheets-planogram/Code.gs` & set `PLANOGRAM_API_KEY` | Secured Planogram Apps Script with shared `PLANOGRAM_API_KEY` and `LockService`. Implemented governed 5-state lifecycle (`Draft → Approved → Scheduled → Active → Superseded`), immutable versioning, atomic superseding on activation, scheduled auto-activation, version history viewer, SKU requirements display, supervisor-only `POST /api/planograms` & `PATCH /api/planograms/:id/status`, and in-app supervisor authoring/transition UI. Preserved `evaluatePlanogramCompliance` math identically. |
| **MW-05** | **My Performance** | **Complete** | Active immediately (optional `VITE_PERFORMANCE_APP_URL`) | Hardened `PerformancePortalScreen.tsx` with strict HTTPS allowlist (`buildSafePerformancePortalUrl`), query parameter sanitization, automatic stripping of sensitive auth/token params, and explicit security notice. |
| **MW-05** | **Settings** | **Complete** | Active immediately on frontend deploy | Scoped `theme` and `textScale` per signed-in `user.username` (`mta_prefs_v2__<slug>`) in `ThemeContext.tsx` and synced from `App.tsx`. Fixed Live Preview double-scaling bug in `SettingsModule.tsx` (`1.05rem` / `0.82rem` instead of multiplying by `textScale` a second time). |
| **MW-05** | **Help & Support** | **Complete** | Active immediately (optional support contact env vars) | Removed fabricated phone (`+974 4400 2026`), fabricated email (`mt.supervisor@qfi.qa`), and placeholder hours. Connected directly to persistent MW-01 `Technical Support` requests with auto-captured diagnostics and live list of the user's own support tickets. Direct phone/email cards render **only** when explicitly configured via `VITE_SUPPORT_CONTACT_PHONE` / `VITE_SUPPORT_CONTACT_EMAIL`. |

---

## 2. Modified and Created Files

### Created Files
1. `/google-sheets-pjp/ProductMasterSetup.gs` — Non-destructive Apps Script to create `Product_Master` and `Outlet_Assortment` tabs with headers and validations in the PJP Master Data spreadsheet.
2. `/templates/Product_Master_template.csv` — Ready-to-fill CSV template for QFI Product Master (headers only, zero synthetic SKUs).
3. `/templates/Outlet_Assortment_template.csv` — Ready-to-fill CSV template for per-outlet SAP SKU assortments (headers only, zero synthetic rows).
4. `/google-sheets-planogram/Code.gs` — Governed MW-04 Planograms Apps Script with `PLANOGRAM_API_KEY`, `LockService`, 5-state lifecycle, immutable versioning, atomic superseding, and scheduled auto-activation.
5. `/src/services/productMasterService.ts` — Authenticated client service for `/api/products`, `/api/products/assortment`, and brand-level vs SKU-level requirement/compliance evaluation.
6. `/tests/mw02-mw05-more-workspace.test.ts` — Automated integration, RBAC, lifecycle, security, and KPI regression test suite for MW-01 corrections and MW-02 through MW-05.
7. `/MARVIZ_MORE_WORKSPACE_FINAL_REPORT.md` — This consolidated report.

### Modified Files
1. `/google-sheets-v2/Code.gs` — Private-by-default request attachment uploads, `verify_drive_file_owner` (eliminates 250-photo cap), and `fetch_drive_file_content` (authenticated private Drive streaming).
2. `/serverApp.ts` — Scalable Drive ownership verification, private Drive streaming fallback + `?download=1`, MW-03 `GET /api/products` & `GET /api/products/assortment`, MW-04 hardened `GET /api/planograms` + supervisor-only `POST /api/planograms` & `PATCH /api/planograms/:id/status`.
3. `/src/types.ts` — Added `DetectionGranularity`, `ProductMasterRecord`, `OutletAssortmentRecord`, `PlanogramLifecycleStatus`, `PlanogramSkuRequirement`, and extended `PlanogramRecord` with governance fields.
4. `/src/utils/photoStorage.ts` — Added IndexedDB helpers (`buildRequestAttachmentIdbKey`, `saveRequestAttachmentToIndexedDB`, `getRequestAttachmentFromIndexedDB`, `deleteRequestAttachmentFromIndexedDB`) reusing `mta_photos_db`.
5. `/src/services/requestsService.ts` — IndexedDB offline attachment persistence + cleanup and owner-scoped `migrateOrPurgeLegacyStorage(scope)`.
6. `/src/services/pjpService.ts` — Upgraded `buildAssignedOutletPoolForExecutive` for full executive assigned master and full supervisor authorized team directory.
7. `/src/services/planogramService.ts` — Added governance field normalization, `fetchAllPlanograms`, `createPlanogramVersion`, and `transitionPlanogramStatus` (keeping `evaluatePlanogramCompliance` 100% intact).
8. `/src/data/productCatalogue.ts` — Removed all synthetic SKUs (`QFI_PRODUCT_CATALOGUE = []`) and exported authoritative sheet column constants.
9. `/src/ThemeContext.tsx` — Per-user preference isolation (`mta_prefs_v2__<username>`) and `setActiveUser`.
10. `/src/App.tsx` — Switched `assignedOutletPool` to `buildAssignedOutletPoolForExecutive`, synced `ThemeContext.setActiveUser`, and wired MW-02/MW-03/MW-04/MW-05 props.
11. `/src/components/more/MoreWorkspaceScreen.tsx` — Removed static synthetic SKU badge and normalized active planogram count.
12. `/src/components/more/OutletDirectoryModule.tsx` — Full assigned master + supervisor executive filter, recorded visit counts, read-only banner, and `"Request Outlet Info Correction"` CTA.
13. `/src/components/more/VisitLogsModule.tsx` — Corrected Focus SKU Compliance mapping, rendered all 5 field intelligence datasets, and added `>30d` historical query support.
14. `/src/components/more/GalleryModule.tsx` — Removed Original/Analysed toggle, added authenticated download button, supervisor executive filter, and clickable visit reference.
15. `/src/components/more/ProductCatalogueModule.tsx` — Rewritten for live `Product_Master` & `Outlet_Assortment` data, real packshots, Focus/Mandatory/Outlet filters, and honest unpopulated empty state.
16. `/src/components/more/PlanogramLibraryModule.tsx` — Added lifecycle status tabs, version history timeline, SKU requirements display, supervisor authoring modal, and governed lifecycle transition actions.
17. `/src/components/more/SettingsModule.tsx` — Fixed text-size Live Preview double-scaling bug and indicated per-user storage.
18. `/src/components/more/HelpSupportModule.tsx` — Removed fabricated contacts, integrated persistent `Technical Support` ticket creation + ticket list, and gated optional contact channels on env vars.
19. `/src/components/PerformancePortalScreen.tsx` — Strict HTTPS allowlist (`buildSafePerformancePortalUrl`), query sanitization, and zero-token-leakage protection.
20. `/.env.example` — Documented new optional MW-03, MW-04, and MW-05 environment variables.

---

## 3. New Google Sheets Tabs and Required Columns

### A. PJP Master Data Spreadsheet (`1utP_XvGTmAmduJOujPZO31BWVnd9kRV1lez-8Wh5FTI`)

#### Tab 1: `Product_Master`
`sku_code`, `sap_item_code`, `barcode`, `sku_name`, `brand`, `brand_color`, `category`, `sub_category`, `pack_size`, `packaging_config`, `unit_weight_g`, `focus_sku`, `oos_tracking_enabled`, `detection_granularity`, `status`, `packshot_url`, `description`, `effective_from`, `updated_at`

#### Tab 2: `Outlet_Assortment`
`assortment_id`, `sap_code`, `sku_code`, `mandatory_flag`, `focus_sku`, `target_facings`, `planogram_row`, `listing_status`, `effective_from`, `effective_to`, `notes`, `updated_at`

### B. Planograms Spreadsheet (Existing `Planograms` Tab — Non-Destructive Column Additions)
Existing columns preserved: `planogram_id`, `sap_code`, `cust_name`, `category`, `version`, `status`, `target_sos`, `bays_json`, `brand_totals_json`, `total_faces`, `rows_found`, `image_original_url`, `image_annotated_url`, `notes`, `created_by`, `created_at`, `updated_by`, `updated_at`, `superseded_at`  
New MW-04 governance columns appended automatically by `setupPlanogramGovernanceSchema()`:
`effective_from`, `effective_to`, `approved_by`, `approved_at`, `change_request_id`, `sku_requirements_json`

### C. Audit V2 Spreadsheet (`1ZNy_T7Di2sIgtJ_v90ECtwM2c1qD-_poZFjOMQsmaQ8`)
Existing MW-01 tabs (`field_requests`, `field_request_history`) remain unchanged in schema; new read actions (`verify_drive_file_owner`, `fetch_drive_file_content`) operate across all existing tabs without modifying existing audit sheets.

---

## 4. Required Business Datasets and Ready-to-Fill Templates

1. **Product Master CSV Template:** `/templates/Product_Master_template.csv`
   - Must be populated by QFI Commercial / Master Data with real SAP material codes, official EAN-13/UPC barcodes, pack sizes, real Google Drive or HTTPS packshot URLs, `focus_sku` flags, and `detection_granularity` (`brand_level` for current Vision AI models, `sku_level` only where SKU-level models or manual checks are enabled).
2. **Outlet Assortment CSV Template:** `/templates/Outlet_Assortment_template.csv`
   - Must map real outlet `sap_code` values (matching `Customer_Master`) to listed `sku_code` values, with `mandatory_flag`, `focus_sku`, optional `target_facings`, `planogram_row`, and `listing_status`.
3. **Important Data Integrity Note:** Zero synthetic products, zero fake barcodes, and zero fabricated phone/email contact details remain in MARVIZ AI. Until QFI populates `Product_Master` and `Outlet_Assortment`, the Product Catalogue displays a clear, honest configuration/empty state.

---

## 5. Required Environment Variables

| Variable | Scope | Required? | Purpose |
| :--- | :--- | :--- | :--- |
| `USE_SHEETS_V2` | Server | Yes (`true`) | Enables persistent Audit V2 & Field Requests backend |
| `SHEETS_V2_URL` | Server | Yes | Deployed Audit V2 Apps Script Web App URL |
| `SHEETS_V2_API_KEY` | Server | Yes | Matches `API_KEY` Script Property in Audit V2 Apps Script |
| `PLANOGRAMS_WEB_APP_URL` | Server | Yes (has default) | Deployed MW-04 Planograms Apps Script Web App URL |
| `PLANOGRAM_API_KEY` | Server | **Yes for MW-04 writes** | Shared secret matching `PLANOGRAM_API_KEY` Script Property in Planograms Apps Script |
| `PJP_MASTER_SHEET_ID` | Server | Optional (defaults to live ID) | PJP Master Data Google Spreadsheet ID |
| `PJP_GID_PRODUCT_MASTER` | Server | Optional | Explicit numeric GID for `Product_Master` tab (GViz sheet-name lookup works automatically if omitted) |
| `PJP_GID_OUTLET_ASSORTMENT` | Server | Optional | Explicit numeric GID for `Outlet_Assortment` tab (GViz sheet-name lookup works automatically if omitted) |
| `VITE_PERFORMANCE_APP_URL` | Client | Optional | Custom HTTPS Performance Portal URL (defaults to `https://mt-performance-app.vercel.app/`) |
| `VITE_SUPPORT_CONTACT_EMAIL` | Client | Optional | Real support desk email (hidden if unset) |
| `VITE_SUPPORT_CONTACT_PHONE` | Client | Optional | Real support desk phone (hidden if unset) |

---

## 6. Updated Apps Script Files

1. **`/google-sheets-v2/Code.gs`** (Audit V2 Spreadsheet):
   - Private-by-default request attachments (`REQUEST_ATTACHMENTS_PUBLIC_VIEW` defaults to restricted).
   - New `verify_drive_file_owner` action scanning all historical audit, vision job, intel, and request rows.
   - New `fetch_drive_file_content` action (API_KEY-gated, 10MB limit) streaming private Drive images to `/api/drive/image`.
2. **`/google-sheets-pjp/ProductMasterSetup.gs`** (PJP Master Data Spreadsheet):
   - Run `setupProductMasterSchema()` once to create `Product_Master` and `Outlet_Assortment` tabs non-destructively.
3. **`/google-sheets-planogram/Code.gs`** (Planograms Spreadsheet):
   - Run `setupPlanogramGovernanceSchema()` once to append governance columns non-destructively.
   - Implements `PLANOGRAM_API_KEY` authentication, `LockService`, 5-state lifecycle (`Draft → Approved → Scheduled → Active → Superseded`), immutable versioning, atomic superseding, and scheduled auto-activation.

---

## 7. Exact Deployment Instructions (Chronological Order)

1. **Deploy Audit V2 Apps Script (`google-sheets-v2/Code.gs`)**:
   - Open Audit V2 Sheet (`1ZNy_T7Di2sIgtJ_v90ECtwM2c1qD-_poZFjOMQsmaQ8`) → Extensions → Apps Script.
   - Paste updated `/google-sheets-v2/Code.gs`.
   - Confirm Script Property `API_KEY` matches server `SHEETS_V2_API_KEY` (leave `REQUEST_ATTACHMENTS_PUBLIC_VIEW` unset or `false` for private Drive attachments).
   - Deploy → Manage deployments → Edit → **New version** → Deploy.
2. **Initialize PJP Master Product Tabs (`google-sheets-pjp/ProductMasterSetup.gs`)**:
   - Open PJP Master Data Sheet (`1utP_XvGTmAmduJOujPZO31BWVnd9kRV1lez-8Wh5FTI`) → Extensions → Apps Script.
   - Add `/google-sheets-pjp/ProductMasterSetup.gs` and run `setupProductMasterSchema()` once.
   - Import QFI's real data into `Product_Master` and `Outlet_Assortment` using `/templates/Product_Master_template.csv` and `/templates/Outlet_Assortment_template.csv`.
   - Ensure the spreadsheet remains readable by the backend CSV proxy (or set explicit `PJP_GID_PRODUCT_MASTER` / `PJP_GID_OUTLET_ASSORTMENT` env vars).
3. **Deploy Governed Planograms Apps Script (`google-sheets-planogram/Code.gs`)**:
   - Open the Planograms Google Sheet → Extensions → Apps Script.
   - Paste `/google-sheets-planogram/Code.gs`.
   - Project Settings → Script Properties → Add `PLANOGRAM_API_KEY` with a strong random secret (at least 32 chars).
   - Run `setupPlanogramGovernanceSchema()` once (verifies row 1 governance columns without touching existing planogram rows).
   - Deploy → Manage deployments → Edit → **New version** → Execute as: Me → Access: Anyone → Deploy.
4. **Configure Hosting / Vercel Environment Variables**:
   - Set `PLANOGRAM_API_KEY` to the exact secret configured in Step 3.
   - Verify `PLANOGRAMS_WEB_APP_URL`, `SHEETS_V2_URL`, `SHEETS_V2_API_KEY`, `USE_SHEETS_V2="true"`, and `SESSION_SECRET`.
   - Optionally set `PJP_GID_PRODUCT_MASTER`, `PJP_GID_OUTLET_ASSORTMENT`, `VITE_SUPPORT_CONTACT_EMAIL`, `VITE_SUPPORT_CONTACT_PHONE`, and `VITE_PERFORMANCE_APP_URL`.
5. **Build & Deploy MARVIZ AI Application**:
   - Run `npm run lint` (`tsc --noEmit`) and `npm run build`.
   - Deploy to production hosting and verify `/api/health`, `/api/products`, `/api/planograms`, and `/api/requests`.

---

## 8. Automated Test and Regression Results

All automated test suites, TypeScript checks, and production build checks passed with **0 errors**:

- **`tests/mw01-requests.test.ts`**: **10/10 subtests PASS** (executive create + attachment, cross-device supervisor view, approve → complete history, duplicate idempotency + concurrent lock, no false sync success, offline queue + account switching isolation, RBAC & attachment validation, type-specific rules, existing GAS/server regression check, concurrent 409 conflict handling).
- **`tests/mw02-mw05-more-workspace.test.ts`**: **7/7 subtests PASS**:
  1. MW-01/MW-02: Private Drive image streaming via GAS (`fetch_drive_file_content`), scalable `verify_drive_file_owner`, authenticated `?download=1` attachment header, and 403 block on unauthorized file IDs.
  2. MW-02: `buildAssignedOutletPoolForExecutive` returns full assigned outlet master for executives and complete authorized team directory for supervisors.
  3. MW-02: Verified `VisitLogsModule.tsx` never substitutes `planogramPct` for `focusSkuCompliancePct` and renders all 5 field intelligence datasets.
  4. MW-03: Verified `QFI_PRODUCT_CATALOGUE.length === 0`, authenticated `/api/products` & `/api/products/assortment`, and brand-level vs SKU-level `evaluateFocusSkuCompliance` behavior.
  5. MW-04: Verified unauthenticated 401, executive 403 on write, Draft visibility hidden from executives, invalid `Draft → Active` jump rejected with 400, governed `Draft → Approved → Active` lifecycle, and atomic superseding (`supersededIds: [v1Id]`) upon v2 activation.
  6. MW-04 Regression: Verified `evaluatePlanogramCompliance` produces exact 100% COMPLIANT score on full match and exact 70% missing-brand cap when a planned QFI own-brand has 0 faces.
  7. MW-05: Verified per-user `ThemeContext` storage isolation, `SettingsModule.tsx` double-scaling fix, `PerformancePortalScreen.tsx` HTTPS allowlist + token stripping, and zero fabricated support phone/email in `HelpSupportModule.tsx`.
- **Total Automated Test Result**: **19/19 checks passed, 0 failed**.
- **TypeScript Lint (`tsc --noEmit`)**: **0 errors**.
- **Production Build (`vite build`)**: **Succeeded**.

---

## 9. Live UAT Checklist

- [ ] **MW-01 Attachments:** Submit a request with an image while online → verify the created Google Drive file is **Private/Restricted** in Drive sharing settings and still renders via `/api/drive/image` for the owner and supervisor (and returns `403` for a different executive).
- [ ] **MW-01 Offline IndexedDB:** Toggle airplane mode, attach a photo to a request, submit, reload the app, reconnect, and verify it syncs cleanly once with the photo intact and clears IndexedDB afterward.
- [ ] **MW-02 Outlet Directory:** Sign in as an executive and verify ALL assigned outlets (not just today's PJP stops) appear; click `"Request Outlet Info Correction"` and verify Requests opens pre-filled with the outlet's SAP code. Sign in as a supervisor and verify the full team directory + executive filter work.
- [ ] **MW-02 Visit History:** Open a completed visit and confirm Focus SKU Compliance shows `N/A` (never Planogram Compliance %) when no SKU-level compliance was captured, all 5 field intelligence cards render with `N/A` where unpopulated, and `"Load Older Visits (>30d)"` retrieves historical visits.
- [ ] **MW-02 Gallery:** Verify the Original/Analysed toggle is removed, AI-annotated shelf photos load beyond 250 historical records, `"Download Photo"` saves the image cleanly, supervisor executive filter works, and clicking the Visit Ref opens `/visits/:visitId`.
- [ ] **MW-03 Product Catalogue:** Before populating sheets, verify an honest empty/setup-required state appears (zero fake SKUs). After importing real rows into `Product_Master` and `Outlet_Assortment`, refresh and verify real SKUs, packshots, Focus/Mandatory badges, outlet filter, and brand-level vs SKU-level indicators render accurately.
- [ ] **MW-04 Planogram Governance:** Sign in as an executive and confirm create/transition controls are absent and `POST /api/planograms` returns `403`. Sign in as a supervisor, create a Draft version, Approve it, Activate it, verify the prior Active version becomes `Superseded` with `superseded_at` in Version History, and verify an active store shelf audit scores identically using the new Active version.
- [ ] **MW-05 Settings, Support & Performance:** Switch between two user accounts on one device and confirm Dark/Light theme and Text Scale stay isolated per user; verify Settings Live Preview scales linearly (no double-scaling). Submit a Technical Support ticket in Help & Support and confirm it appears in both Help & Support and the main Requests queue (with diagnostics attached). Launch My Performance and confirm the URL is `https://` with only `repId` and `executive` query params.

---

## 10. Remaining Blockers and Genuine Limitations

1. **Production Apps Script Re-deployments Pending Manual Operator Action:** Updated `/google-sheets-v2/Code.gs` and new `/google-sheets-planogram/Code.gs` must be deployed as new Web App versions in Google Apps Script, and `PLANOGRAM_API_KEY` must be configured in both Apps Script Script Properties and server environment variables before live MW-04 writes and private Drive streaming activate in production.
2. **Real Business Master Data Pending Commercial Population:** `Product_Master` and `Outlet_Assortment` tabs must be created via `/google-sheets-pjp/ProductMasterSetup.gs` and populated with genuine QFI SKU, SAP material, barcode, and packshot data by the business team.
3. **Brand-Level Computer Vision Granularity:** MARVIZ's current Roboflow / n8n Vision AI models detect at the **brand level** (e.g., `F1`, `F2`, `YARA`, `QFM`), not individual SKU pack sizes/barcodes. Accordingly, SKU-level Focus SKU % and SKU-level OOS compliance intentionally display `N/A` (or rely on explicit SKU-level verification) until SKU-level Vision models or manual SKU checklists are enabled.
4. **Per-Device Settings Persistence:** Theme and text-scale preferences are isolated per signed-in username in browser `localStorage` (`mta_prefs_v2__<username>`), not synced cross-device to a cloud profile table.

---

## 11. Rollback Procedure

1. **Application Rollback (Frontend & Node/Express Server):**
   - Revert deployment to the previous production commit/build in Vercel / hosting provider. All existing Audit V2 sheets, PJP Master sheets, Vision AI endpoints, and KPI math remain 100% backwards-compatible.
2. **Audit V2 Apps Script (`google-sheets-v2/Code.gs`):**
   - In Google Apps Script → Deploy → Manage deployments → select the prior deployment version. Existing `field_requests` and `field_request_history` rows are non-destructive and remain intact.
   - If private Drive attachments need to revert temporarily to link-viewable while diagnosing GAS streaming, set Script Property `REQUEST_ATTACHMENTS_PUBLIC_VIEW = "true"`.
3. **Planograms Apps Script (`google-sheets-planogram/Code.gs`):**
   - Revert Web App deployment to the previous version or unset `PLANOGRAM_API_KEY` on the server (which immediately puts `/api/planograms` write routes into fail-closed `503` read-only mode while preserving `GET /api/planograms` reads of existing Active planograms). The appended governance columns in row 1 do not affect legacy column reads.
4. **PJP Master Data (`Product_Master` & `Outlet_Assortment`):**
   - Because `Product_Master` and `Outlet_Assortment` are separate tabs, existing `Customer_Master`, `Executive_Assignments`, `PJP_Schedule`, and `Executives` tabs are untouched. Clearing or removing the two new tabs cleanly restores the empty unconfigured state with zero impact on PJP routing or audits.
