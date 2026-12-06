import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  TUTORIAL_CATEGORIES,
  TUTORIAL_REGISTRY,
  validateTutorialRegistry,
  getTutorialById,
  getTutorialsByCategory,
  searchTutorials,
  getStepText
} from '../../main/assets/tutorial_registry.js';

import {
  createDefaultTutorialState,
  parseTutorialState,
  serializeTutorialState,
  shouldShowFirstLaunchPrompt,
  markTutorialCompleted,
  markTutorialSkipped,
  savePausedProgress,
  computeSpotlightGeometry
} from '../../main/assets/tutorials.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = path.resolve(__dirname, '../../main/assets');
const ROOT_DIR = path.resolve(__dirname, '../../../..');

test('Tutorial registry passes full schema, uniqueness, and bilingual EN/GU validation', () => {
  const res = validateTutorialRegistry(TUTORIAL_REGISTRY);
  assert.equal(res.ok, true, 'Registry validation errors: ' + res.errors.join('; '));
  assert.ok(TUTORIAL_REGISTRY.length >= 16, 'Expected all AUREM workflow tutorials to be registered');

  // Verify Gujarati Unicode script appears in every tutorial and step
  const gujaratiRx = /[\u0A80-\u0AFF]/;
  for (const cat of TUTORIAL_CATEGORIES) {
    assert.ok(gujaratiRx.test(cat.gu), `Category ${cat.id} should have Gujarati Unicode text`);
  }
  for (const tut of TUTORIAL_REGISTRY) {
    assert.ok(gujaratiRx.test(tut.title.gu), `${tut.tutorialId} title.gu missing Gujarati script`);
    assert.ok(gujaratiRx.test(tut.summary.gu), `${tut.tutorialId} summary.gu missing Gujarati script`);
    for (const step of tut.steps) {
      assert.ok(gujaratiRx.test(step.title.gu), `${tut.tutorialId}/${step.stepId} title.gu missing Gujarati script`);
      assert.ok(gujaratiRx.test(step.gu), `${tut.tutorialId}/${step.stepId} body gu missing Gujarati script`);
    }
  }
});

test('Every tutorial target and fallbackTarget selector maps to real DOM elements in AUREM source', () => {
  const assetSources = fs.readdirSync(ASSETS_DIR)
    .filter(f => /\.(html|js)$/i.test(f))
    .map(f => fs.readFileSync(path.join(ASSETS_DIR, f), 'utf8'))
    .join('\n');

  const checkSelector = (sel, contextLabel) => {
    if (!sel) return;
    // Strip trailing pseudo/descendant tag like " summary" for ID check
    const idMatches = [...sel.matchAll(/#([A-Za-z0-9_-]+)/g)].map(m => m[1]);
    for (const id of idMatches) {
      const idRx = new RegExp(`(?:id\\s*=\\s*["']${id}["'])`);
      assert.ok(
        idRx.test(assetSources),
        `Missing DOM id="${id}" referenced by ${contextLabel} (${sel})`
      );
    }
    const classMatches = [...sel.matchAll(/\.([A-Za-z0-9_-]+)/g)].map(m => m[1]);
    for (const cls of classMatches) {
      assert.ok(
        assetSources.includes(cls),
        `Missing CSS class "${cls}" referenced by ${contextLabel} (${sel})`
      );
    }
    const dataAttrMatches = [...sel.matchAll(/\[(data-[a-z-]+)="([^"]+)"\]/g)];
    for (const [, attr, val] of dataAttrMatches) {
      assert.ok(
        assetSources.includes(`${attr}="${val}"`),
        `Missing attribute ${attr}="${val}" referenced by ${contextLabel} (${sel})`
      );
    }
  };

  for (const tut of TUTORIAL_REGISTRY) {
    for (const step of tut.steps) {
      checkSelector(step.target, `${tut.tutorialId}/${step.stepId}.target`);
      if (step.fallbackTarget) {
        checkSelector(step.fallbackTarget, `${tut.tutorialId}/${step.stepId}.fallbackTarget`);
      }
    }
  }
});

test('Tutorial Hub search and category filtering work in both English and Gujarati', () => {
  assert.ok(getTutorialById('core_floor_walk'));
  assert.ok(getTutorialById('barcode_generator'));
  assert.ok(getTutorialById('custom_smart_replica'));

  const coreOnly = getTutorialsByCategory('core');
  assert.equal(coreOnly.length, 2);

  const enMatches = searchTutorials('Barcode');
  assert.ok(enMatches.some(t => t.tutorialId === 'barcode_generator'));

  const guMatches = searchTutorials('ગુજરાતી');
  assert.ok(guMatches.length >= 2, 'Gujarati keyword search should match bilingual tutorials');

  const step = getTutorialById('noncore_walk_edit').steps[0];
  assert.equal(getStepText(step, 'en').title, step.title.en);
  assert.equal(getStepText(step, 'gu').title, step.title.gu);
});

test('Tutorial state persistence supports pause/resume, skip, completion, and first-launch dismissal', () => {
  let state = createDefaultTutorialState();
  assert.equal(shouldShowFirstLaunchPrompt(state), true);

  // Pausing saves step progress and suppresses first-launch banner
  state = savePausedProgress(state, 'core_floor_walk', 3);
  assert.equal(state.inProgress?.tutorialId, 'core_floor_walk');
  assert.equal(state.inProgress?.stepIndex, 3);
  assert.equal(shouldShowFirstLaunchPrompt(state), false);

  // Completing clears inProgress and records completion
  state = markTutorialCompleted(state, 'core_floor_walk');
  assert.deepEqual(state.completedIds, ['core_floor_walk']);
  assert.equal(state.inProgress, null);

  // Skipping records skip
  state = markTutorialSkipped(state, 'custom_round_boards');
  assert.deepEqual(state.skippedIds, ['custom_round_boards']);

  // Round-trip serialization
  const raw = serializeTutorialState(state);
  const parsed = parseTutorialState(raw);
  assert.deepEqual(parsed.completedIds, ['core_floor_walk']);
  assert.deepEqual(parsed.skippedIds, ['custom_round_boards']);
  assert.equal(parsed.firstPromptDismissed, true);

  // Corrupt JSON fallback
  const safe = parseTutorialState('{bad-json');
  assert.equal(safe.lang, 'en');
  assert.deepEqual(safe.completedIds, []);
});

test('Spotlight geometry clamps inside narrow mobile viewports and flips above target when keyboard opens', () => {
  // Normal 360dp phone with target near top
  const geomTop = computeSpotlightGeometry(
    { left: 20, top: 80, right: 300, bottom: 130 },
    { width: 360, height: 780, offsetTop: 0, offsetLeft: 0 },
    { width: 340, height: 220 }
  );
  assert.equal(geomTop.arrow.placement, 'below');
  assert.ok(geomTop.cardPos.left >= 10);
  assert.ok(geomTop.cardPos.left + geomTop.cardPos.width <= 350);

  // Small visualViewport (soft keyboard open) with target near bottom of remaining space
  const geomKeyboard = computeSpotlightGeometry(
    { left: 24, top: 340, right: 336, bottom: 390 },
    { width: 360, height: 420, offsetTop: 0, offsetLeft: 0 },
    { width: 340, height: 210 }
  );
  assert.equal(geomKeyboard.arrow.placement, 'above');
  assert.ok(geomKeyboard.cardPos.top >= 10);
  assert.ok(geomKeyboard.cardPos.top < 340);
});

test('Service Worker offline cache and AUREM_WHATS_NEW.md release notes are properly wired', () => {
  const sw = fs.readFileSync(path.join(ASSETS_DIR, 'sw.js'), 'utf8');
  assert.ok(sw.includes('./tutorials.css'));
  assert.ok(sw.includes('./tutorial_registry.js'));
  assert.ok(sw.includes('./tutorials.js'));

  const whatsNew = fs.readFileSync(path.join(ROOT_DIR, 'AUREM_WHATS_NEW.md'), 'utf8');
  assert.ok(whatsNew.includes("## What's New"));
  assert.ok(whatsNew.includes('Interactive Guided Tutorials'));
  assert.ok(whatsNew.includes('ગુજરાતી'));
  assert.ok(!/gradle|keystore|github action/i.test(whatsNew), 'Release notes must avoid CI/build jargon');
});
