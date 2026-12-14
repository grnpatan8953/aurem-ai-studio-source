import test from 'node:test';
import assert from 'node:assert/strict';

const { evaluateAutoUpdatePrompt, getUpdatePopupCopy } = await import('../../main/assets/updater_popup.js');

const baseRelease = {
  status: 'UPDATE_AVAILABLE',
  installedVersionCode: 10,
  installedVersionName: '2.0.0',
  latestVersionCode: 11,
  latestVersionName: '2.1.0',
  releaseNotes: '- Smart Replica 3.0\n- Faster Custom Board PDFs',
  isAutoCheck: true,
  dismissedLater: false,
  hasVerifiedApk: false
};

test('Update Available popup uses clear title, release copy, and Update Now / Not Now labels', () => {
  const copy = getUpdatePopupCopy(baseRelease);
  assert.equal(copy.hasNewUpdate, true);
  assert.equal(copy.heading, 'New AUREM Update Available!');
  assert.equal(copy.primaryLabel, 'Update Now');
  assert.equal(copy.secondaryLabel, 'Not Now');

  const readyCopy = getUpdatePopupCopy({ ...baseRelease, status: 'READY_TO_INSTALL', hasVerifiedApk: true });
  assert.equal(readyCopy.primaryLabel, 'Install Update');
});

test('Auto update popup triggers on startup when newer version is detected and context is safe', () => {
  const res = evaluateAutoUpdatePrompt({
    updateState: baseRelease,
    autoPromptShownVersion: 0,
    blockers: {}
  });
  assert.equal(res.shouldShow, true);
  assert.equal(res.nextShownVersion, 11);
  assert.equal(res.reason, 'ready');
});

test('Auto update popup suppresses safely during scanner, dialogs, tutorials, active editors, focused input, owner lock, and exports', () => {
  const blockerNames = [
    'ownerBlocked',
    'scannerOpen',
    'dialogOpen',
    'miniPreviewVisible',
    'tutorialVisible',
    'editorVisible',
    'inputFocused',
    'exportBusy'
  ];
  for (const name of blockerNames) {
    const blocked = evaluateAutoUpdatePrompt({
      updateState: baseRelease,
      autoPromptShownVersion: 0,
      blockers: { [name]: true }
    });
    assert.equal(blocked.shouldShow, false, `Expected blocker ${name} to defer auto-popup`);
    assert.equal(blocked.reason, `blocked:${name}`);
    assert.equal(blocked.nextShownVersion, 0);
  }

  // Once blocker clears, deferred check presents immediately
  const unblocked = evaluateAutoUpdatePrompt({
    updateState: baseRelease,
    autoPromptShownVersion: 0,
    blockers: {}
  });
  assert.equal(unblocked.shouldShow, true);
  assert.equal(unblocked.nextShownVersion, 11);
});

test('Not Now prevents repeat prompt for same versionCode but triggers automatically when newer versionCode releases', () => {
  const dismissedSame = evaluateAutoUpdatePrompt({
    updateState: { ...baseRelease, dismissedLater: true },
    autoPromptShownVersion: 0,
    blockers: {}
  });
  assert.equal(dismissedSame.shouldShow, false);
  assert.equal(dismissedSame.reason, 'dismissed-later');

  // Same session already shown once
  const sameSession = evaluateAutoUpdatePrompt({
    updateState: baseRelease,
    autoPromptShownVersion: 11,
    blockers: {}
  });
  assert.equal(sameSession.shouldShow, false);
  assert.equal(sameSession.reason, 'already-shown-session');

  // Newer versionCode v12 arrives -> dismissedLater reset by AppUpdaterManager & auto-popup appears
  const newerRelease = evaluateAutoUpdatePrompt({
    updateState: { ...baseRelease, latestVersionCode: 12, latestVersionName: '2.2.0', dismissedLater: false },
    autoPromptShownVersion: 11,
    blockers: {}
  });
  assert.equal(newerRelease.shouldShow, true);
  assert.equal(newerRelease.nextShownVersion, 12);
});

test('Up-to-date, equal versionCode, or downgrade builds do not auto-popup', () => {
  const equalVer = evaluateAutoUpdatePrompt({
    updateState: { ...baseRelease, latestVersionCode: 10 },
    autoPromptShownVersion: 0,
    blockers: {}
  });
  assert.equal(equalVer.shouldShow, false);
  assert.equal(equalVer.reason, 'version-not-newer');

  const upToDate = evaluateAutoUpdatePrompt({
    updateState: { ...baseRelease, status: 'UP_TO_DATE' },
    autoPromptShownVersion: 0,
    blockers: {}
  });
  assert.equal(upToDate.shouldShow, false);
});
