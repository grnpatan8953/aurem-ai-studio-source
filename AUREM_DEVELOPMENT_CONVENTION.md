# AUREM Future Development & Release Convention

When adding or modifying any feature in AUREM using Google AI Studio, follow this workflow:

## 1. Workflow: Develop → Push → Update
1. **Develop in AI Studio:** Build and verify features locally inside the project. Do not push automatically from agent turns.
2. **Update Interactive Tutorials:** Add or update the corresponding guide in `app/src/main/assets/tutorial_registry.js` with verified live DOM selectors, action types, and accurate bilingual copy (`en` + `gu`).
3. **Update Real Feature Release Notes:** Replace the bullet points in root `AUREM_WHATS_NEW.md` with clear, truthful, supermarket-staff-friendly descriptions of what actually changed in this release (avoid Gradle/CI/internal jargon).
4. **Verify Before Pushing:** Run JavaScript checks (`node --test app/src/test/js/*.test.mjs`) and Gradle unit tests (`gradle :app:testDebugUnitTest`).
5. **Push Changes to GitHub:** User manually syncs/pushes to `main`. GitHub Actions runs tests, signs the APK with the permanent release keystore, extracts `AUREM_WHATS_NEW.md` into the release's `## What's New` section, and publishes the update.
6. **Open AUREM → Update:** Staff tap **Updates** in AUREM to read the real feature release notes and install the new build.
