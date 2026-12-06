# AUREM Owner Control Dashboard (Standalone Web App)

Open `/owner-dashboard/` in **Chrome** on any personal phone, tablet, or computer — or deploy this static folder privately to **Cloudflare Pages**.

- **Do NOT bundle this folder inside the AUREM Android APK.**
- Contains **no owner credentials or secrets**; authentication uses Google Identity Services (`gsi/client`) directly against your deployed `/owner-control-worker/` Worker (`https://...workers.dev`).
- Before first use, make sure your hosting origin (e.g., `http://localhost:8080` or `https://your-dashboard.pages.dev`) is added under **Authorized JavaScript origins** in Google Cloud Console for OAuth Client ID `119004603451-bnmu5tolkta41d5fgas0geueekpmf8bj.apps.googleusercontent.com`.

## Owner Control Actions

- **Verified Google Sign-In:** When enforcement is active on the Android app, every client device must present a verified Google ID token before access is granted.
- **Revoke Device Only** vs **Revoke Device + Linked Accounts:** Use **Revoke Device Only** to disable a single installation, or **Revoke Device + Linked Accounts** (with confirmation listing linked accounts) to disable the device and automatically restrict every verified Google account linked to that approved device across all phones.
- **Restore Device Only (Default)** vs **Restore Device + Linked Accounts:** **Restore Device Only** re-enables a single device while leaving cascaded Google account restrictions active until you intentionally choose **Restore Device + Linked Accounts** or restore individual accounts below.
- **Direct Google Account Restriction:** Restrict or restore any Google account by email or immutable `sub` under **Restricted Google Accounts**. Pre-emptive email restrictions automatically bind to the account's `sub` on its next verified sign-in.
