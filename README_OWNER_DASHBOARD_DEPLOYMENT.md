# AUREM Owner Control & Dashboard — Deployment Guide

This guide walks Mahir (AUREM Owner) step-by-step through deploying the standalone **Owner Control Worker** (`/owner-control-worker/`) and **Owner Dashboard** (`/owner-dashboard/`) to Cloudflare, configuring Google Sign-In, testing owner security, and connecting the Android APK safely.

> **Important Rollout Status (Before You Deploy):**
> Inside the Android app (`app/src/main/java/com/aurem/app/OwnerAccessManager.kt`), Owner Control currently ships with:
> - `OWNER_ENFORCEMENT_ACTIVE = false`
> - `OWNER_CONTROL_ENDPOINT = ""`
>
> Keep those values unchanged while you deploy and verify the Cloudflare Worker and Owner Dashboard. Existing AUREM Android features, AI Board Studio, and `/cloudflare/worker.js` are untouched and unaffected.

---

## Step 1 — Prerequisites on Your Computer

1. Make sure you have a **Cloudflare** account (free tier works with Workers, SQLite Durable Objects, and Pages).
2. Install **Node.js** (LTS version) if not already installed.
3. Open a terminal and install Cloudflare's Wrangler CLI:
   ```bash
   npm install -g wrangler
   ```
4. Log in to your Cloudflare account:
   ```bash
   wrangler login
   ```
   A browser tab will open so you can authorize Wrangler in Cloudflare.

---

## Step 2 — Confirm Worker Configuration & Durable Object Migration Storage

Open `/owner-control-worker/wrangler.toml` and confirm it matches your project settings:

- `name = "aurem-owner-control"` (separate from AUREM's existing AI Cloudflare Worker)
- `main = "worker.js"`
- `[vars]`:
  - `ALLOWED_CLIENT_IDS = "119004603451-bnmu5tolkta41d5fgas0geueekpmf8bj.apps.googleusercontent.com"`
  - `OWNER_EMAILS = "mindforge8953@gmail.com"`
- `[[durable_objects.bindings]]`:
  - `name = "OWNER_CONTROL_DO"`
  - `class_name = "AuremOwnerControlDO"`
- `[[migrations]]`:
  - `tag = "v1"`
  - `new_sqlite_classes = ["AuremOwnerControlDO"]`

The Durable Object binding (`OWNER_CONTROL_DO`) and SQLite migration (`v1` / `AuremOwnerControlDO`) store all device records, restricted Google accounts, global lock state, `policyRevision`, reauth challenges, and `ACCESS HISTORY` permanently on Cloudflare.

---

## Step 3 — Deploy `/owner-control-worker/` Using Wrangler *(Manual Step)*

1. In your terminal, navigate to the `owner-control-worker` folder inside this project:
   ```bash
   cd owner-control-worker
   ```
2. Run:
   ```bash
   wrangler deploy
   ```
3. Wrangler will print your deployed Worker HTTPS URL, for example:
   ```text
   https://aurem-owner-control.<your-subdomain>.workers.dev
   ```
4. Copy that exact HTTPS URL (no trailing slash).
5. **Verify the Worker Health Endpoint:** Open a browser tab and visit:
   ```text
   https://aurem-owner-control.<your-subdomain>.workers.dev/health
   ```
   Confirm you see:
   ```json
   {"ok":true,"service":"aurem-owner-control"}
   ```

---

## Step 4 — Deploy `/owner-dashboard/` to Cloudflare Pages *(Manual Step)*

Never bundle `/owner-dashboard/` inside the Android APK. Host it as a static website on Cloudflare Pages so you can open it from Chrome on any phone, tablet, or computer.

1. From the root of this project, deploy `/owner-dashboard` directly with Wrangler Pages:
   ```bash
   wrangler pages deploy owner-dashboard --project-name=aurem-owner-dashboard
   ```
   *(Alternatively, in the Cloudflare Dashboard -> **Workers & Pages** -> **Create** -> **Pages** -> **Upload assets**, upload the three files inside `/owner-dashboard/`: `index.html`, `style.css`, and `app.js`.)*
2. Cloudflare Pages will give you a live HTTPS URL such as:
   ```text
   https://aurem-owner-dashboard.pages.dev
   ```
3. Copy that exact Cloudflare Pages origin URL (for example `https://aurem-owner-dashboard.pages.dev`, **without** a trailing `/`).

---

## Step 5 — Add Your Dashboard URL to Google Cloud Console *(Manual Step)*

Google Identity Services (`Sign in with Google`) will only issue tokens to approved website origins.

1. Open **Google Cloud Console** -> **APIs & Services** -> **Credentials**.
2. Select the existing Web OAuth Client ID:
   ```text
   119004603451-bnmu5tolkta41d5fgas0geueekpmf8bj.apps.googleusercontent.com
   ```
3. Under **Authorized JavaScript origins**, click **ADD URI** and enter your exact Cloudflare Pages URL:
   ```text
   https://aurem-owner-dashboard.pages.dev
   ```
   *(If you ever test locally using a local server, you can also add `http://localhost:8080` temporarily.)*
4. Click **Save**. Changes in Google Cloud Console typically take 1–5 minutes to take effect.

---

## Step 6 — Configure `DASHBOARD_ALLOWED_ORIGINS` & Optional `OWNER_SUBS` *(Manual Step)*

Lock the Worker's admin CORS and browser origin guard to your exact Cloudflare Pages URL so unauthorized third-party websites cannot call admin APIs.

1. Open `/owner-control-worker/wrangler.toml` (or go to **Cloudflare Dashboard -> Workers & Pages -> `aurem-owner-control` -> Settings -> Variables and Secrets**).
2. Add or uncomment `DASHBOARD_ALLOWED_ORIGINS` with your exact Cloudflare Pages origin (no trailing slash):
   ```toml
   DASHBOARD_ALLOWED_ORIGINS = "https://aurem-owner-dashboard.pages.dev"
   ```
3. *(Recommended extra security after your first owner sign-in)* Pin your immutable Google Subject ID (`sub`) in `OWNER_SUBS`:
   - You can look up your Google `sub` once after signing in, or run `wrangler secret put OWNER_SUBS` from `owner-control-worker/`.
   - When `OWNER_SUBS` is set, only that exact immutable Google account ID is accepted even if emails change.
4. Redeploy the Worker so the updated variables take effect:
   ```bash
   cd owner-control-worker
   wrangler deploy
   ```

---

## Step 7 — Open the Dashboard in Chrome & Sign In as Owner *(Manual Step)*

1. Open Chrome on your phone, tablet, or laptop and visit your Cloudflare Pages URL (for example `https://aurem-owner-dashboard.pages.dev`).
2. Under **Owner Connection & Google Sign-In**:
   - Paste your Worker URL (e.g. `https://aurem-owner-control.<your-subdomain>.workers.dev`).
   - Confirm Google Web Client ID is `119004603451-bnmu5tolkta41d5fgas0geueekpmf8bj.apps.googleusercontent.com`.
   - Tap **Save & Test Worker URL**. Confirm the notice says `Worker URL verified (...)` and `/health` passed.
3. Tap **Sign in with Google** and choose `mindforge8953@gmail.com`.
4. Confirm the dashboard loads:
   - Status pill at top right reads **`ACTIVE — AUREM ACCESS ENABLED`**
   - Counters (`Total Devices`, `Approved`, `Pending`, `Disabled / Rej`, `Restricted Accts`) appear
   - Sections for Pending, Approved, Disabled/Rejected, **RESTRICTED GOOGLE ACCOUNTS**, and **ACCESS HISTORY** are visible.

---

## Step 8 — Verify Unauthorized Account Blocking *(Manual Step)*

Confirm no non-owner can view data or run actions:

1. Open an **Incognito** Chrome window (or sign out of the Owner Dashboard).
2. Open your Cloudflare Pages Dashboard URL, enter the Worker URL, and tap **Save & Test Worker URL**.
3. Sign in with **any other Google account** (NOT `mindforge8953@gmail.com`).
4. Confirm:
   - The Worker rejects the token with HTTP `403` (`Google account is not authorized as AUREM Owner`).
   - The top pill shows **`UNAUTHORIZED ACCOUNT`**.
   - Device lists, Google account restrictions, and access history remain completely hidden.

---

## Step 9 — Connect the Android App Only After Backend & Dashboard Verification

Once Steps 1–8 work smoothly in Chrome:

1. Open `app/src/main/java/com/aurem/app/OwnerAccessManager.kt`.
2. Update the two rollout constants in `companion object`:
   ```kotlin
   const val OWNER_ENFORCEMENT_ACTIVE = true
   const val OWNER_CONTROL_ENDPOINT = "https://aurem-owner-control.<your-subdomain>.workers.dev"
   ```
3. Build and sign your release APK cleanly (without modifying `signingConfigs`, `debug.keystore`, or `PERMANENT_WEB_CLIENT_ID`).

> **Note on Pre-Phase-4 APKs:** Older APKs built before `OwnerAccessManager.kt` do not communicate with this Worker and cannot be remotely locked. Only APKs compiled with `OWNER_ENFORCEMENT_ACTIVE = true` enforce remote Owner Control.

---

## Step 10 — Manual Physical Two-Phone Test Checklist *(Requires Real Phones)*

Test these scenarios on two physical Android phones (**Phone A** and **Phone B**) using the newly built enforcement-enabled APK:

1. **Unauthenticated Launch:** Open AUREM on Phone A while signed out of Google -> app stays locked (`SIGN IN WITH GOOGLE TO CONTINUE`).
2. **Pending Registration Isolation:** Sign into Account X on Phone A -> Phone A stays locked (`DEVICE PENDING APPROVAL`), appears under **Pending Approval Requests** in the Dashboard, and Account X is **not** attached to `linkedAccounts` yet.
3. **Approve Device:** In Dashboard, tap **APPROVE DEVICE** on Phone A -> tap **Re-check Authorization** on Phone A -> AUREM unlocks and Account X now appears in Phone A's `linkedAccounts`.
4. **Reject Isolation:** Register Phone B (while Pending with Account Z) -> tap **REJECT DEVICE** on Phone B -> confirm Account Z still works normally on approved Phone A.
5. **Revoke Device Only:** On Phone A, tap **Revoke Device Only** -> confirm Phone A locks (`AUREM ACCESS DISABLED`), while Account X still works if signed into another approved phone. Tap **Restore Device Only** to re-enable Phone A.
6. **Revoke Device + Linked Accounts (Cascade):** Tap **Revoke Device + Linked Accounts** on Phone A -> review the linked account list inside the confirmation modal -> confirm -> Phone A locks (`AUREM ACCESS DISABLED`). Now sign into **Account X on approved Phone B** -> Phone B immediately locks with `AUREM ACCESS DISABLED` (`ACCOUNT_RESTRICTED`).
7. **Restore Device Only vs Restore Cascade:**
   - Tap **Restore Device Only** on Phone A -> Phone A remains blocked while using Account X, but unlocks if you switch Phone A to an unrestricted Account Y.
   - Add a **Direct Restriction** on Account X, then tap **Restore Device + Linked Accounts** on Phone A -> confirm the cascade lock from Phone A is removed while the **Direct** restriction stays active under **RESTRICTED GOOGLE ACCOUNTS**.
8. **Direct Account Restriction & Pre-Emptive Email:** Restrict an email directly before login, then sign in with that Google account on an approved phone -> confirm immediate lock and automatic binding to its immutable Google `sub`.
9. **Disable All Devices / Enable All Devices:**
   - Tap **DISABLE ALL DEVICES** -> complete **Step 1 · Fresh Interactive Google Confirmation** inside the dialog (a fresh token minted after opening the dialog), enter an optional reason, type `DISABLE ALL DEVICES` exactly, and confirm.
   - Verify the header changes to **`DISABLED — ALL AUREM DEVICES BLOCKED`** and approved phones block on their next check and before printing/PDF/sharing.
   - Tap **ENABLE ALL DEVICES** -> verify status returns to **`ACTIVE — AUREM ACCESS ENABLED`** while individual device revocations and restricted accounts remain intact.
   - *Note on Google Sign-In dialog:* Clicking the Google confirmation button inside the `DISABLE ALL DEVICES` modal requests a fresh interactive confirmation bound to a single-use server nonce (`POST /api/admin/reauth-challenge`). If your Chrome profile already has an active Google session, Google Identity Services may confirm with one tap without asking for your Google password again unless Google requires a password step.
10. **Offline & Reinstall Checks:**
    - Reinstall AUREM on an approved Phone A (new Keystore key) -> verify it moves back to **PENDING** rather than bypassing revocation.
    - Reinstall AUREM on a **DISABLED** Phone A -> verify it stays **REVOKED** permanently.
    - Verify a revoked phone cannot regain access when airplane mode / offline.
11. **Access History Audit:** Confirm approvals, rejections, revocations, restores, account restrictions, global pauses, and denied access attempts all appear in **ACCESS HISTORY** (filterable by event type) and survive page refreshes.

---

## Step 11 — Emergency Owner Recovery

If you lose access to `mindforge8953@gmail.com`:

1. Log in to **Cloudflare Dashboard -> Workers & Pages -> `aurem-owner-control` -> Settings -> Variables**.
2. Add a backup Google email to `OWNER_EMAILS` (and update `OWNER_SUBS` if pinned), then redeploy.
3. Open the Owner Dashboard in Chrome, sign in with the backup owner account, and restore devices or tap **ENABLE ALL DEVICES**.
