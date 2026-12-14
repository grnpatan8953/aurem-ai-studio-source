/* Pure Automatic Update Available Popup Gating & Copy Helpers */

export function getUpdatePopupCopy(updateState = {}) {
  const s = updateState || {};
  const status = String(s.status || 'IDLE').toUpperCase();
  const hasNewUpdate =
    status === 'UPDATE_AVAILABLE' ||
    status === 'DOWNLOADING' ||
    status === 'VERIFYING' ||
    status === 'PERMISSION_REQUIRED' ||
    status === 'READY_TO_INSTALL';

  const heading = hasNewUpdate
    ? 'New AUREM Update Available!'
    : (status === 'UP_TO_DATE'
      ? 'Up to Date'
      : (status === 'ERROR' ? 'Update Check Issue' : 'Check for Updates'));

  const badge = hasNewUpdate ? 'NEW RELEASE READY' : 'AUREM APP UPDATE';
  const primaryLabel = s.hasVerifiedApk ? 'Install Update' : 'Update Now';
  const secondaryLabel = 'Not Now';

  return { hasNewUpdate, heading, badge, primaryLabel, secondaryLabel };
}

export function evaluateAutoUpdatePrompt({
  updateState = {},
  autoPromptShownVersion = 0,
  blockers = {}
} = {}) {
  const s = updateState || {};
  const status = String(s.status || '').toUpperCase();
  const verCode = Number(s.latestVersionCode || 0);
  const installedCode = Number(s.installedVersionCode || 0);

  if (status !== 'UPDATE_AVAILABLE') {
    return { shouldShow: false, nextShownVersion: autoPromptShownVersion, reason: 'not-available' };
  }
  if (!s.isAutoCheck) {
    return { shouldShow: false, nextShownVersion: autoPromptShownVersion, reason: 'manual-check' };
  }
  if (s.dismissedLater) {
    return { shouldShow: false, nextShownVersion: autoPromptShownVersion, reason: 'dismissed-later' };
  }
  if (!(verCode > 0) || (installedCode > 0 && verCode <= installedCode)) {
    return { shouldShow: false, nextShownVersion: autoPromptShownVersion, reason: 'version-not-newer' };
  }
  if (autoPromptShownVersion === verCode) {
    return { shouldShow: false, nextShownVersion: autoPromptShownVersion, reason: 'already-shown-session' };
  }

  const blockerKeys = [
    'ownerBlocked',
    'scannerOpen',
    'dialogOpen',
    'miniPreviewVisible',
    'tutorialVisible',
    'editorVisible',
    'inputFocused',
    'exportBusy'
  ];
  for (const key of blockerKeys) {
    if (blockers[key]) {
      return { shouldShow: false, nextShownVersion: autoPromptShownVersion, reason: `blocked:${key}` };
    }
  }

  return { shouldShow: true, nextShownVersion: verCode, reason: 'ready' };
}
