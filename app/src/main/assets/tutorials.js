/* ============================================================================
 * AUREM Phase 3 — Interactive Bilingual Guided Tutorial Engine (EN + ગુજરાતી)
 * Non-blocking 4-pane spotlight overlay, action-based advancement, visualViewport
 * keyboard safety, persistent preferences, and isolated Practice Mode.
 * ============================================================================ */

import {
  TUTORIAL_CATEGORIES,
  TUTORIAL_REGISTRY,
  getTutorialById,
  getTutorialsByCategory,
  searchTutorials,
  getStepText
} from './tutorial_registry.js';

export const TUTORIAL_STORAGE_KEY = 'aurem_tutorials_v1';

const UI_COPY = {
  en: {
    headerBtn: 'Tutorials',
    headerTitle: 'Interactive Guided Tutorials',
    hubEyebrow: 'AUREM / TRAINING',
    hubTitle: 'Interactive Tutorials',
    hubSubtitle: 'Learn every AUREM workflow step by step inside the real app.',
    searchPlaceholder: 'Search features (e.g. Barcode, Gujarati, Notebook, Print)...',
    allCategory: 'All',
    progressLabel: (done, total) => `${done} / ${total} Completed`,
    practiceTitle: 'Practice Mode (Safe Sandbox)',
    practiceDesc: 'Uses temporary sample products and blocks all writes to stock, audit, and history. Everything resets when you exit.',
    practiceBanner: 'PRACTICE SANDBOX ACTIVE — No real shop data will be modified',
    exitPractice: 'Exit Practice',
    resumeHeading: 'Paused Tutorial',
    resumeBtn: 'Resume',
    discardResumeBtn: 'Discard',
    statusNew: 'New',
    statusInProgress: 'In Progress',
    statusDone: 'Completed ✓',
    stepsCount: (n, min) => `${n} steps · ~${min} min`,
    startBtn: 'Start',
    restartBtn: 'Restart',
    continueTutBtn: 'Continue',
    closeHub: 'Close',
    welcomeTitle: 'Need a quick tour of AUREM?',
    welcomeBody: 'Try short, interactive step-by-step guides in English or ગુજરાતી right inside the real controls.',
    welcomeOpen: 'Open Tutorials',
    welcomeDismiss: 'Not Now',
    stepCounter: (cur, total) => `Step ${cur} of ${total}`,
    back: '← Back',
    next: 'Next →',
    continueAction: 'Continue →',
    skip: 'Skip',
    exit: 'Exit',
    finishDone: 'Done',
    browseMore: 'All Tutorials',
    completedTitle: 'Tutorial Complete!',
    completedBody: (name) => `You finished "${name}". You can repeat it anytime from Tutorials.`,
    waitClick: 'Tap the highlighted control to continue.',
    waitInput: 'Type into the highlighted box, then tap Next →',
    waitInputReady: 'Input received! Tap Next → or press Enter.',
    waitChange: 'Choose an option in the highlighted control.',
    waitDetails: 'Tap the highlighted section to expand it.',
    waitActionOrContinue: 'Try the highlighted control, or tap Continue →',
    waitInfo: 'Review the highlighted area and tap Continue →',
    targetUnavailable: 'This control is hidden or requires stock/permission first. You may tap Skip or Continue →',
    noSearchMatches: 'No tutorials match that search.',
    switchToSample: 'Enable Practice Sandbox'
  },
  gu: {
    headerBtn: 'ટ્યુટોરિયલ',
    headerTitle: 'માર્ગદર્શિત ટ્યુટોરિયલ્સ',
    hubEyebrow: 'AUREM / તાલીમ',
    hubTitle: 'ઇન્ટરેક્ટિવ ટ્યુટોરિયલ્સ',
    hubSubtitle: 'અસલી એપમાં દરેક કામ પગલું-દર-પગલું સરળતાથી શીખો.',
    searchPlaceholder: 'ફીચર શોધો (દા.ત. બારકોડ, ગુજરાતી, નોટબુક, પ્રિન્ટ)...',
    allCategory: 'બધું',
    progressLabel: (done, total) => `${done} / ${total} પૂર્ણ`,
    practiceTitle: 'પ્રેક્ટિસ મોડ (સુરક્ષિત સેન્ડબોક્સ)',
    practiceDesc: 'કામચલાઉ નમૂનાની વસ્તુઓ વાપરે છે અને અસલી સ્ટોક, ઓડિટ કે હિસ્ટ્રીમાં કોઈ ફેરફાર કરતું નથી.',
    practiceBanner: 'પ્રેક્ટિસ મોડ ચાલુ છે — અસલી દુકાનનો ડેટા બદલાશે નહીં',
    exitPractice: 'પ્રેક્ટિસ બંધ કરો',
    resumeHeading: 'અધૂરું ટ્યુટોરિયલ',
    resumeBtn: 'ચાલુ રાખો',
    discardResumeBtn: 'રદ કરો',
    statusNew: 'નવું',
    statusInProgress: 'ચાલુ છે',
    statusDone: 'પૂર્ણ ✓',
    stepsCount: (n, min) => `${n} પગલાં · ~${min} મિનિટ`,
    startBtn: 'શરૂ કરો',
    restartBtn: 'ફરી શરૂ કરો',
    continueTutBtn: 'આગળ વધો',
    closeHub: 'બંધ કરો',
    welcomeTitle: 'AUREM શીખવું છે?',
    welcomeBody: 'અસલી બટનો સાથે ગુજરાતી અથવા English માં સરળ સ્ટેપ-બાય-સ્ટેપ માર્ગદર્શન અજમાવો.',
    welcomeOpen: 'ટ્યુટોરિયલ ખોલો',
    welcomeDismiss: 'પછી',
    stepCounter: (cur, total) => `પગલું ${cur} / ${total}`,
    back: '← પાછળ',
    next: 'આગળ →',
    continueAction: 'આગળ વધો →',
    skip: 'છોડો',
    exit: 'બહાર',
    finishDone: 'પૂર્ણ',
    browseMore: 'બધા ટ્યુટોરિયલ્સ',
    completedTitle: 'ટ્યુટોરિયલ પૂર્ણ થયું!',
    completedBody: (name) => `તમે "${name}" પૂર્ણ કર્યું. જરૂર પડે ત્યારે ફરી જોઈ શકો છો.`,
    waitClick: 'આગળ વધવા હાઇલાઇટ કરેલ બટન દબાવો.',
    waitInput: 'હાઇલાઇટ કરેલ બોક્સમાં લખો, પછી આગળ → દબાવો.',
    waitInputReady: 'લખાણ ઉમેરાયું! આગળ → અથવા Enter દબાવો.',
    waitChange: 'હાઇલાઇટ કરેલ વિભાગમાંથી વિકલ્પ પસંદ કરો.',
    waitDetails: 'વિગતો ખોલવા હાઇલાઇટ કરેલ શીર્ષક દબાવો.',
    waitActionOrContinue: 'હાઇલાઇટ કરેલ બટન અજમાવો, અથવા આગળ વધો → દબાવો.',
    waitInfo: 'હાઇલાઇટ કરેલ ભાગ જુઓ અને આગળ વધો → દબાવો.',
    targetUnavailable: 'આ વિભાગ હમણાં બંધ છે અથવા પરમિશન/સ્ટોક જરૂરી છે. તમે છોડો અથવા આગળ વધો દબાવી શકો છો.',
    noSearchMatches: 'કોઈ ટ્યુટોરિયલ મળ્યું નહીં.',
    switchToSample: 'પ્રેક્ટિસ મોડ ચાલુ કરો'
  }
};

export function createDefaultTutorialState() {
  return {
    version: 1,
    lang: 'en',
    completedIds: [],
    skippedIds: [],
    inProgress: null, // { tutorialId, stepIndex, updatedAt }
    firstPromptDismissed: false,
    practiceModePreferred: false
  };
}

export function normalizeTutorialState(raw) {
  const def = createDefaultTutorialState();
  if (!raw || typeof raw !== 'object') return def;
  const lang = raw.lang === 'gu' ? 'gu' : 'en';
  const completedIds = Array.isArray(raw.completedIds)
    ? [...new Set(raw.completedIds.map(x => String(x || '').trim()).filter(Boolean))]
    : [];
  const skippedIds = Array.isArray(raw.skippedIds)
    ? [...new Set(raw.skippedIds.map(x => String(x || '').trim()).filter(Boolean))]
    : [];
  let inProgress = null;
  if (raw.inProgress && typeof raw.inProgress === 'object' && raw.inProgress.tutorialId) {
    const tut = getTutorialById(String(raw.inProgress.tutorialId));
    if (tut && tut.steps.length) {
      const idx = Math.max(0, Math.min(tut.steps.length - 1, Number(raw.inProgress.stepIndex) || 0));
      inProgress = {
        tutorialId: tut.tutorialId,
        stepIndex: idx,
        updatedAt: Number(raw.inProgress.updatedAt) || Date.now()
      };
    }
  }
  return {
    version: 1,
    lang,
    completedIds,
    skippedIds,
    inProgress,
    firstPromptDismissed: !!raw.firstPromptDismissed,
    practiceModePreferred: !!raw.practiceModePreferred
  };
}

export function parseTutorialState(jsonText) {
  try {
    if (!jsonText || typeof jsonText !== 'string') return createDefaultTutorialState();
    return normalizeTutorialState(JSON.parse(jsonText));
  } catch (_) {
    return createDefaultTutorialState();
  }
}

export function serializeTutorialState(state) {
  return JSON.stringify(normalizeTutorialState(state));
}

export function shouldShowFirstLaunchPrompt(state) {
  const norm = normalizeTutorialState(state);
  return !norm.firstPromptDismissed && norm.completedIds.length === 0 && !norm.inProgress;
}

export function markTutorialCompleted(state, tutorialId) {
  const next = normalizeTutorialState(state);
  if (tutorialId && !next.completedIds.includes(tutorialId)) {
    next.completedIds = [...next.completedIds, tutorialId];
  }
  next.skippedIds = next.skippedIds.filter(id => id !== tutorialId);
  if (next.inProgress?.tutorialId === tutorialId) {
    next.inProgress = null;
  }
  next.firstPromptDismissed = true;
  return next;
}

export function markTutorialSkipped(state, tutorialId) {
  const next = normalizeTutorialState(state);
  if (tutorialId && !next.skippedIds.includes(tutorialId)) {
    next.skippedIds = [...next.skippedIds, tutorialId];
  }
  if (next.inProgress?.tutorialId === tutorialId) {
    next.inProgress = null;
  }
  next.firstPromptDismissed = true;
  return next;
}

export function savePausedProgress(state, tutorialId, stepIndex) {
  const next = normalizeTutorialState(state);
  const tut = getTutorialById(tutorialId);
  if (!tut) return next;
  next.inProgress = {
    tutorialId,
    stepIndex: Math.max(0, Math.min(tut.steps.length - 1, Number(stepIndex) || 0)),
    updatedAt: Date.now()
  };
  next.firstPromptDismissed = true;
  return next;
}

/**
 * Pure geometry calculator for spotlight cutout panes, highlight ring,
 * directional arrow, and floating coach card — handles visualViewport keyboard
 * bounds and guarantees zero horizontal overflow.
 */
export function computeSpotlightGeometry(targetRect, viewport = { width: 390, height: 844, offsetTop: 0, offsetLeft: 0 }, cardDims = { width: 350, height: 240 }) {
  const vw = Math.max(280, Number(viewport.width) || 390);
  const vh = Math.max(240, Number(viewport.height) || 844);
  const vTop = Number(viewport.offsetTop) || 0;
  const vLeft = Number(viewport.offsetLeft) || 0;

  const pad = 6;
  const rx = Math.max(vLeft + 4, (Number(targetRect?.left) || 0) - pad);
  const ry = Math.max(vTop + 4, (Number(targetRect?.top) || 0) - pad);
  const rawRight = Math.min(vLeft + vw - 4, (Number(targetRect?.right) || (rx + 40)) + pad);
  const rawBottom = Math.min(vTop + vh - 4, (Number(targetRect?.bottom) || (ry + 40)) + pad);
  const rw = Math.max(24, rawRight - rx);
  const rh = Math.max(24, rawBottom - ry);

  const ringRect = { left: rx, top: ry, width: rw, height: rh, right: rx + rw, bottom: ry + rh };

  const panes = {
    top: { left: 0, top: 0, width: vw + vLeft, height: Math.max(0, ry) },
    bottom: { left: 0, top: ringRect.bottom, width: vw + vLeft, height: Math.max(0, (vTop + vh) - ringRect.bottom + 400) },
    left: { left: 0, top: ry, width: Math.max(0, rx), height: rh },
    right: { left: ringRect.right, top: ry, width: Math.max(0, (vLeft + vw) - ringRect.right + 40), height: rh }
  };

  const margin = 10;
  const cardW = Math.min(440, Math.max(260, Math.min(cardDims.width || 350, vw - margin * 2)));
  const cardH = Math.min(vh - margin * 2, Math.max(150, Number(cardDims.height) || 230));
  const spaceBelow = (vTop + vh) - ringRect.bottom;
  const spaceAbove = ringRect.top - vTop;

  let placement = 'below';
  let cardTop = ringRect.bottom + 14;
  if (spaceBelow < cardH + 22 && spaceAbove >= spaceBelow) {
    placement = 'above';
    cardTop = ringRect.top - cardH - 14;
  }
  cardTop = Math.max(vTop + margin, Math.min(vTop + vh - cardH - margin, cardTop));

  const targetCenterX = rx + rw / 2;
  const cardLeft = Math.max(vLeft + margin, Math.min(vLeft + vw - cardW - margin, targetCenterX - cardW / 2));

  // Point arrow toward target
  const arrowLeft = Math.max(vLeft + 14, Math.min(vLeft + vw - 42, targetCenterX - 14));
  let arrowTop = placement === 'below' ? ringRect.bottom + 2 : ringRect.top - 28;
  arrowTop = Math.max(vTop + 4, Math.min(vTop + vh - 32, arrowTop));
  const arrowRotation = placement === 'below' ? 0 : 180; // 0 = arrow points UP into target

  return {
    ringRect,
    panes,
    cardPos: { left: Math.round(cardLeft), top: Math.round(cardTop), width: Math.round(cardW) },
    arrow: { left: Math.round(arrowLeft), top: Math.round(arrowTop), rotation: arrowRotation, placement }
  };
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function loadPersistedState() {
  try {
    if (typeof window !== 'undefined' && typeof window.AUREMNative?.getTutorialStateJson === 'function') {
      const nativeRaw = window.AUREMNative.getTutorialStateJson();
      if (nativeRaw && nativeRaw.trim().startsWith('{')) {
        return parseTutorialState(nativeRaw);
      }
    }
  } catch (_) {}
  try {
    if (typeof localStorage !== 'undefined') {
      const localRaw = localStorage.getItem(TUTORIAL_STORAGE_KEY);
      if (localRaw) return parseTutorialState(localRaw);
    }
  } catch (_) {}
  return createDefaultTutorialState();
}

function persistState(state) {
  const json = serializeTutorialState(state);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(TUTORIAL_STORAGE_KEY, json);
    }
  } catch (_) {}
  try {
    if (typeof window !== 'undefined' && typeof window.AUREMNative?.saveTutorialStateJson === 'function') {
      window.AUREMNative.saveTutorialStateJson(json);
    }
  } catch (_) {}
}

function isElementVisible(el) {
  if (!el || !el.isConnected) return false;
  if (el.closest('.hidden') || el.hasAttribute('hidden')) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

export function initTutorials() {
  if (typeof document === 'undefined' || typeof window === 'undefined') return null;

  let tutState = loadPersistedState();
  let activeSession = null; // { tutorialId, stepIndex, completedScreen: false, abortController: AbortController|null, inputReady: false }
  let hubCategory = 'all';
  let hubSearch = '';
  let hubVisible = false;
  let practiceActive = false;
  let rafRepositionId = 0;

  const esc = escapeHtml;
  const t = () => UI_COPY[tutState.lang === 'gu' ? 'gu' : 'en'];

  /* -----------------------------------------------------------------------
   * Header Help / Tutorials Button & Practice Banner & Welcome Banner
   * ----------------------------------------------------------------------- */
  function mountHeaderButton() {
    const actions = document.querySelector('.masthead-actions');
    if (!actions || document.getElementById('tutorialsHubBtn')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'tutorialsHubBtn';
    btn.className = 'tutorials-header-btn';
    btn.innerHTML = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg><span class="tutorials-btn-label">${esc(t().headerBtn)}</span>`;
    btn.title = t().headerTitle;
    btn.setAttribute('aria-label', t().headerTitle);
    const themeBtn = document.getElementById('themeToggle');
    if (themeBtn && themeBtn.parentElement === actions) {
      actions.insertBefore(btn, themeBtn);
    } else {
      actions.appendChild(btn);
    }
    btn.addEventListener('click', () => openHub());
  }

  function syncHeaderButtonCopy() {
    const btn = document.getElementById('tutorialsHubBtn');
    if (!btn) return;
    const lbl = btn.querySelector('.tutorials-btn-label');
    if (lbl) lbl.textContent = t().headerBtn;
    btn.title = t().headerTitle;
    btn.setAttribute('aria-label', t().headerTitle);
  }

  function renderPracticeBanner() {
    let banner = document.getElementById('tutorialPracticeBanner');
    if (!practiceActive) {
      banner?.remove();
      return;
    }
    if (!banner) {
      const shell = document.querySelector('.app-shell');
      if (!shell) return;
      banner = document.createElement('div');
      banner.id = 'tutorialPracticeBanner';
      banner.className = 'tutorial-practice-banner';
      shell.prepend(banner);
    }
    banner.innerHTML = `<span>✦ ${esc(t().practiceBanner)}</span><button type="button" id="tutorialExitPracticeBtn" class="tutorial-btn">${esc(t().exitPractice)}</button>`;
    banner.querySelector('#tutorialExitPracticeBtn')?.addEventListener('click', () => {
      exitPracticeMode();
    });
  }

  function enterPracticeMode() {
    if (practiceActive) return true;
    const ok = window.auremEnterTutorialPractice?.();
    if (ok !== false) {
      practiceActive = true;
      renderPracticeBanner();
      return true;
    }
    return false;
  }

  function exitPracticeMode() {
    if (!practiceActive) return;
    window.auremExitTutorialPractice?.();
    practiceActive = false;
    renderPracticeBanner();
  }

  function renderFirstLaunchBanner() {
    const existing = document.getElementById('tutorialWelcomeBanner');
    if (!shouldShowFirstLaunchPrompt(tutState) || activeSession) {
      existing?.remove();
      return;
    }
    if (existing) return;
    const shell = document.querySelector('.app-shell');
    if (!shell) return;
    const div = document.createElement('section');
    div.id = 'tutorialWelcomeBanner';
    div.className = 'tutorial-welcome-banner';
    div.setAttribute('role', 'region');
    div.setAttribute('aria-label', 'AUREM Interactive Tutorials');
    const updateWelcomeContent = () => {
      const c = t();
      div.innerHTML = `
        <div class="tutorial-welcome-head">
          <div>
            <h2 class="tutorial-welcome-title">✦ ${esc(c.welcomeTitle)}</h2>
            <p class="tutorial-welcome-copy">${esc(c.welcomeBody)}</p>
          </div>
          <div class="tutorial-lang-switch" role="group" aria-label="Tutorial language">
            <button type="button" data-wel-lang="en" class="${tutState.lang === 'en' ? 'active' : ''}">EN</button>
            <button type="button" data-wel-lang="gu" class="${tutState.lang === 'gu' ? 'active' : ''}">ગુજ</button>
          </div>
        </div>
        <div class="tutorial-welcome-actions">
          <button type="button" id="tutorialWelcomeOpenBtn" class="action primary">${esc(c.welcomeOpen)}</button>
          <button type="button" id="tutorialWelcomeDismissBtn" class="action ghost">${esc(c.welcomeDismiss)}</button>
        </div>
      `;
      div.querySelectorAll('[data-wel-lang]').forEach(b => b.addEventListener('click', () => {
        setLanguage(b.dataset.welLang);
        updateWelcomeContent();
      }));
      div.querySelector('#tutorialWelcomeOpenBtn')?.addEventListener('click', () => {
        tutState = { ...tutState, firstPromptDismissed: true };
        persistState(tutState);
        div.remove();
        openHub();
      });
      div.querySelector('#tutorialWelcomeDismissBtn')?.addEventListener('click', () => {
        tutState = { ...tutState, firstPromptDismissed: true };
        persistState(tutState);
        div.remove();
      });
    };
    updateWelcomeContent();
    const tabs = shell.querySelector('.mode-tabs');
    if (tabs && tabs.nextSibling) {
      shell.insertBefore(div, tabs.nextSibling);
    } else {
      shell.prepend(div);
    }
  }

  function setLanguage(lang) {
    tutState = { ...tutState, lang: lang === 'gu' ? 'gu' : 'en' };
    persistState(tutState);
    syncHeaderButtonCopy();
    if (practiceActive) renderPracticeBanner();
    if (hubVisible) renderHub();
    if (activeSession) renderActiveCoachCard();
  }

  /* -----------------------------------------------------------------------
   * Tutorial Hub Modal
   * ----------------------------------------------------------------------- */
  function ensureHubRoot() {
    let hub = document.getElementById('tutorialsHubDialog');
    if (!hub) {
      hub = document.createElement('div');
      hub.id = 'tutorialsHubDialog';
      hub.className = 'tutorials-hub-overlay hidden';
      hub.setAttribute('role', 'dialog');
      hub.setAttribute('aria-modal', 'true');
      hub.setAttribute('aria-labelledby', 'tutorialsHubTitle');
      document.body.appendChild(hub);
      hub.addEventListener('click', e => {
        if (e.target === hub) closeHub();
      });
    }
    return hub;
  }

  function openHub() {
    hubVisible = true;
    renderHub();
  }

  function closeHub() {
    hubVisible = false;
    document.getElementById('tutorialsHubDialog')?.classList.add('hidden');
  }

  function renderHub() {
    const hub = ensureHubRoot();
    hub.classList.remove('hidden');
    const c = t();
    const lang = tutState.lang === 'gu' ? 'gu' : 'en';
    const doneCount = tutState.completedIds.length;
    const totalCount = TUTORIAL_REGISTRY.length;
    const filtered = searchTutorials(hubSearch, hubCategory);
    const paused = tutState.inProgress ? getTutorialById(tutState.inProgress.tutorialId) : null;

    hub.innerHTML = `
      <div class="tutorials-hub-card">
        <div class="tutorials-hub-head">
          <div>
            <span class="eyebrow">${esc(c.hubEyebrow)}</span>
            <h2 id="tutorialsHubTitle">${esc(c.hubTitle)}</h2>
            <p class="mini" style="margin:4px 0 0 0">${esc(c.hubSubtitle)}</p>
          </div>
          <div style="display:flex;align-items:center;gap:8px">
            <div class="tutorial-lang-switch" role="group" aria-label="Language toggle">
              <button type="button" data-hub-lang="en" class="${lang === 'en' ? 'active' : ''}">EN</button>
              <button type="button" data-hub-lang="gu" class="${lang === 'gu' ? 'active' : ''}">ગુજ</button>
            </div>
            <button type="button" id="tutorialsHubCloseX" class="info-chip-btn" aria-label="${esc(c.closeHub)}">✕</button>
          </div>
        </div>

        <div class="tutorials-hub-controls">
          <span class="tag">${esc(c.progressLabel(doneCount, totalCount))}</span>
        </div>

        <div class="tutorials-practice-box">
          <label>
            <input type="checkbox" id="tutorialPracticeCheckbox" ${practiceActive || tutState.practiceModePreferred ? 'checked' : ''}>
            <span>${esc(c.practiceTitle)}</span>
          </label>
          <span class="mini">${esc(c.practiceDesc)}</span>
        </div>

        ${paused ? `
          <div class="tutorials-resume-box">
            <div>
              <div class="mini" style="font-weight:800;color:var(--good)">${esc(c.resumeHeading)}</div>
              <strong>${esc(paused.title[lang] || paused.title.en)}</strong>
              <div class="mini">${esc(c.stepCounter(tutState.inProgress.stepIndex + 1, paused.steps.length))}</div>
            </div>
            <div style="display:flex;gap:6px">
              <button type="button" id="hubResumeBtn" class="action primary compact-action">${esc(c.resumeBtn)}</button>
              <button type="button" id="hubDiscardResumeBtn" class="action ghost compact-action">${esc(c.discardResumeBtn)}</button>
            </div>
          </div>
        ` : ''}

        <input type="search" id="tutorialsHubSearch" class="tutorials-hub-search" value="${esc(hubSearch)}" placeholder="${esc(c.searchPlaceholder)}" aria-label="${esc(c.searchPlaceholder)}">

        <div class="tutorials-category-pills" role="tablist" aria-label="Tutorial categories">
          <button type="button" class="tutorials-cat-pill ${hubCategory === 'all' ? 'active' : ''}" data-hub-cat="all">${esc(c.allCategory)}</button>
          ${TUTORIAL_CATEGORIES.map(cat => `
            <button type="button" class="tutorials-cat-pill ${hubCategory === cat.id ? 'active' : ''}" data-hub-cat="${esc(cat.id)}">${esc(cat[lang] || cat.en)}</button>
          `).join('')}
        </div>

        <div class="tutorials-list">
          ${filtered.length ? filtered.map(tut => {
            const isDone = tutState.completedIds.includes(tut.tutorialId);
            const isPaused = tutState.inProgress?.tutorialId === tut.tutorialId;
            const statusClass = isDone ? 'done' : (isPaused ? 'in-progress' : '');
            const statusText = isDone ? c.statusDone : (isPaused ? c.statusInProgress : c.statusNew);
            const actionLabel = isPaused ? c.continueTutBtn : (isDone ? c.restartBtn : c.startBtn);
            return `
              <article class="tutorial-item-card ${isDone ? 'is-completed' : ''}" data-tut-card="${esc(tut.tutorialId)}">
                <div class="tutorial-item-head">
                  <h3 class="tutorial-item-title">${esc(tut.title[lang] || tut.title.en)}</h3>
                  <span class="tutorial-status-badge ${statusClass}">${esc(statusText)}</span>
                </div>
                <p class="tutorial-item-summary">${esc(tut.summary[lang] || tut.summary.en)}</p>
                <div class="tutorial-item-foot">
                  <span class="mini">${esc(c.stepsCount(tut.steps.length, tut.estimatedMinutes || 2))}</span>
                  <button type="button" class="action ${isDone ? 'ghost' : 'primary'} compact-action" data-start-tut="${esc(tut.tutorialId)}">${esc(actionLabel)}</button>
                </div>
              </article>
            `;
          }).join('') : `<p class="quiet">${esc(c.noSearchMatches)}</p>`}
        </div>
      </div>
    `;

    hub.querySelectorAll('[data-hub-lang]').forEach(b => b.addEventListener('click', () => setLanguage(b.dataset.hubLang)));
    hub.querySelector('#tutorialsHubCloseX')?.addEventListener('click', closeHub);
    hub.querySelector('#tutorialPracticeCheckbox')?.addEventListener('change', e => {
      const checked = !!e.target.checked;
      tutState = { ...tutState, practiceModePreferred: checked };
      persistState(tutState);
      if (checked) enterPracticeMode();
      else exitPracticeMode();
    });
    hub.querySelector('#tutorialsHubSearch')?.addEventListener('input', e => {
      hubSearch = e.target.value;
      const list = hub.querySelector('.tutorials-list');
      if (list) renderHub();
      const inp = document.getElementById('tutorialsHubSearch');
      if (inp) {
        inp.focus();
        inp.setSelectionRange(hubSearch.length, hubSearch.length);
      }
    });
    hub.querySelectorAll('[data-hub-cat]').forEach(b => b.addEventListener('click', () => {
      hubCategory = b.dataset.hubCat || 'all';
      renderHub();
    }));
    hub.querySelector('#hubResumeBtn')?.addEventListener('click', () => {
      if (paused) startTutorial(paused.tutorialId, tutState.inProgress.stepIndex);
    });
    hub.querySelector('#hubDiscardResumeBtn')?.addEventListener('click', () => {
      tutState = { ...tutState, inProgress: null };
      persistState(tutState);
      renderHub();
    });
    hub.querySelectorAll('[data-start-tut]').forEach(b => b.addEventListener('click', () => {
      const id = b.dataset.startTut;
      const startAt = tutState.inProgress?.tutorialId === id ? tutState.inProgress.stepIndex : 0;
      startTutorial(id, startAt);
    }));
  }

  /* -----------------------------------------------------------------------
   * Interactive Overlay & Spotlight Engine
   * ----------------------------------------------------------------------- */
  function ensureOverlayRoot() {
    let root = document.getElementById('tutorialOverlayRoot');
    if (!root) {
      root = document.createElement('div');
      root.id = 'tutorialOverlayRoot';
      root.className = 'tutorial-overlay-root hidden';
      root.innerHTML = `
        <div class="tutorial-scrim-pane" id="tutPaneTop"></div>
        <div class="tutorial-scrim-pane" id="tutPaneBottom"></div>
        <div class="tutorial-scrim-pane" id="tutPaneLeft"></div>
        <div class="tutorial-scrim-pane" id="tutPaneRight"></div>
        <div class="tutorial-spotlight-ring" id="tutSpotlightRing"></div>
        <svg class="tutorial-arrow-pointer" id="tutArrowPointer" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M12 3l7 8h-4.5v10h-5V11H5l7-8z"/>
        </svg>
        <div class="tutorial-coach-card" id="tutCoachCard" role="dialog" aria-live="polite"></div>
      `;
      document.body.appendChild(root);
    }
    return root;
  }

  function clearStepBindings() {
    if (activeSession?.abortController) {
      try { activeSession.abortController.abort(); } catch (_) {}
      activeSession.abortController = null;
    }
  }

  async function ensureStepRoute(route = {}) {
    if (!route || typeof route !== 'object') return;
    if (route.mode && typeof window.auremSetAppMode === 'function') {
      window.auremSetAppMode(route.mode);
    }
    if (route.mode === 'core' && route.coreTab) {
      const btn = document.querySelector(`#coreNav [data-tab="${route.coreTab}"]`);
      if (btn && !btn.classList.contains('active')) btn.click();
    }
    if (route.mode === 'noncore' && route.nonCoreSub) {
      const btn = document.querySelector(`#noncoreMount [data-nsub="${route.nonCoreSub}"]`);
      if (btn && !btn.classList.contains('active')) btn.click();
    }
    if (route.mode === 'stock' && route.stockSub) {
      const btn = document.querySelector(`#invSubtabs [data-inv-sub="${route.stockSub}"]`);
      if (btn && !btn.classList.contains('active')) btn.click();
    }
    if (route.mode === 'offers' && route.offerSub && typeof window.auremSetOfferSubTab === 'function') {
      window.auremSetOfferSubTab(route.offerSub);
    }
    if (route.mode === 'vkf9' && route.vkf9View && typeof window.auremSetVkf9View === 'function') {
      window.auremSetVkf9View(route.vkf9View);
    }
    if (Array.isArray(route.openDetails)) {
      for (const sel of route.openDetails) {
        const det = document.querySelector(sel);
        if (det && 'open' in det) det.open = true;
      }
    }
    await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 45)));
  }

  function resolveStepTarget(step) {
    if (!step) return { element: null, unavailable: true };
    const candidates = [step.target, step.fallbackTarget].filter(Boolean);
    for (const sel of candidates) {
      const el = document.querySelector(sel);
      if (isElementVisible(el)) {
        const isDisabled = !!el.disabled || el.getAttribute('aria-disabled') === 'true';
        return { element: el, unavailable: isDisabled, usedFallback: sel !== step.target };
      }
    }
    return { element: null, unavailable: true };
  }

  function getViewportBounds() {
    const vv = window.visualViewport;
    if (vv) {
      return {
        width: vv.width || window.innerWidth,
        height: vv.height || window.innerHeight,
        offsetTop: vv.offsetTop || 0,
        offsetLeft: vv.offsetLeft || 0
      };
    }
    return {
      width: window.innerWidth || document.documentElement.clientWidth || 390,
      height: window.innerHeight || document.documentElement.clientHeight || 844,
      offsetTop: 0,
      offsetLeft: 0
    };
  }

  function applyGeometryToOverlay(targetEl) {
    if (!activeSession) return;
    const root = ensureOverlayRoot();
    const card = root.querySelector('#tutCoachCard');
    const ring = root.querySelector('#tutSpotlightRing');
    const arrow = root.querySelector('#tutArrowPointer');
    const pTop = root.querySelector('#tutPaneTop');
    const pBottom = root.querySelector('#tutPaneBottom');
    const pLeft = root.querySelector('#tutPaneLeft');
    const pRight = root.querySelector('#tutPaneRight');
    const vp = getViewportBounds();
    const cardRect = card ? card.getBoundingClientRect() : { width: 350, height: 220 };

    if (activeSession.completedScreen || !targetEl || !isElementVisible(targetEl)) {
      // Center coach card cleanly with full backdrop scrim
      ring.style.display = 'none';
      arrow.style.display = 'none';
      pTop.style.cssText = 'left:0;top:0;width:100vw;height:100vh;';
      pBottom.style.cssText = 'width:0;height:0;';
      pLeft.style.cssText = 'width:0;height:0;';
      pRight.style.cssText = 'width:0;height:0;';
      const w = Math.min(440, Math.max(260, vp.width - 20));
      const h = Math.min(vp.height - 24, cardRect.height || 240);
      card.style.width = `${Math.round(w)}px`;
      card.style.left = `${Math.round(vp.offsetLeft + Math.max(10, (vp.width - w) / 2))}px`;
      card.style.top = `${Math.round(vp.offsetTop + Math.max(12, (vp.height - h) / 2))}px`;
      return;
    }

    ring.style.display = '';
    arrow.style.display = '';
    const rect = targetEl.getBoundingClientRect();
    const geom = computeSpotlightGeometry(rect, vp, {
      width: cardRect.width || 350,
      height: cardRect.height || 230
    });

    const setBox = (el, b) => {
      el.style.left = `${b.left}px`;
      el.style.top = `${b.top}px`;
      el.style.width = `${b.width}px`;
      el.style.height = `${b.height}px`;
    };
    setBox(pTop, geom.panes.top);
    setBox(pBottom, geom.panes.bottom);
    setBox(pLeft, geom.panes.left);
    setBox(pRight, geom.panes.right);
    setBox(ring, geom.ringRect);

    arrow.style.left = `${geom.arrow.left}px`;
    arrow.style.top = `${geom.arrow.top}px`;
    arrow.style.transform = `rotate(${geom.arrow.rotation}deg)`;

    card.style.width = `${geom.cardPos.width}px`;
    card.style.left = `${geom.cardPos.left}px`;
    card.style.top = `${geom.cardPos.top}px`;
  }

  function scheduleReposition() {
    if (rafRepositionId || !activeSession) return;
    rafRepositionId = requestAnimationFrame(() => {
      rafRepositionId = 0;
      if (!activeSession) return;
      if (activeSession.completedScreen) {
        applyGeometryToOverlay(null);
      } else {
        const tut = getTutorialById(activeSession.tutorialId);
        const step = tut?.steps[activeSession.stepIndex];
        const res = resolveStepTarget(step);
        applyGeometryToOverlay(res.element);
      }
    });
  }

  let globalRepositionController = null;
  function attachRepositionObservers() {
    globalRepositionController?.abort();
    const ctrl = new AbortController();
    globalRepositionController = ctrl;
    window.addEventListener('scroll', scheduleReposition, { capture: true, passive: true, signal: ctrl.signal });
    window.addEventListener('resize', scheduleReposition, { passive: true, signal: ctrl.signal });
    window.visualViewport?.addEventListener('resize', scheduleReposition, { passive: true, signal: ctrl.signal });
    window.visualViewport?.addEventListener('scroll', scheduleReposition, { passive: true, signal: ctrl.signal });
  }

  function detachRepositionObservers() {
    globalRepositionController?.abort();
    globalRepositionController = null;
  }

  function bindStepActionListener(step, targetInfo) {
    clearStepBindings();
    const ctrl = new AbortController();
    activeSession.abortController = ctrl;
    const { element, unavailable } = targetInfo;

    if (!element || unavailable || step.actionType === 'info') return;

    const advance = (delayMs = 150) => {
      if (!activeSession) return;
      setTimeout(() => {
        if (activeSession) goToStep(activeSession.stepIndex + 1);
      }, delayMs);
    };

    if (step.actionType === 'click') {
      element.addEventListener('click', () => advance(140), { capture: true, once: true, signal: ctrl.signal });
      return;
    }

    if (step.actionType === 'details-open') {
      const det = element.closest('details') || (element.tagName === 'DETAILS' ? element : null);
      if (det && det.open) {
        activeSession.inputReady = true;
        renderActiveCoachCard();
      } else if (det) {
        det.addEventListener('toggle', () => {
          if (det.open) advance(120);
        }, { signal: ctrl.signal });
      }
      return;
    }

    if (step.actionType === 'change') {
      element.addEventListener('change', () => advance(140), { signal: ctrl.signal });
      return;
    }

    if (step.actionType === 'input') {
      const inputEl = (element.matches('input, textarea, select') ? element : element.querySelector('input, textarea')) || element;
      const checkReady = () => {
        const val = String(inputEl.value ?? '').trim();
        const nextReady = val.length > 0;
        if (nextReady !== activeSession.inputReady) {
          activeSession.inputReady = nextReady;
          const hintEl = document.getElementById('tutActionHint');
          const nextBtn = document.getElementById('tutNextBtn');
          if (hintEl) {
            hintEl.textContent = nextReady ? t().waitInputReady : t().waitInput;
            hintEl.className = 'tutorial-action-hint' + (nextReady ? ' is-ready' : '');
          }
          if (nextBtn) nextBtn.disabled = !nextReady;
        }
      };
      checkReady();
      inputEl.addEventListener('input', checkReady, { signal: ctrl.signal });
      inputEl.addEventListener('keydown', e => {
        if (e.key === 'Enter' && inputEl.tagName !== 'TEXTAREA' && String(inputEl.value ?? '').trim().length > 0) {
          advance(120);
        }
      }, { signal: ctrl.signal });
      return;
    }

    if (step.actionType === 'action-or-continue') {
      const onInteracted = () => advance(160);
      if (element.matches('input, textarea')) {
        element.addEventListener('keydown', e => {
          if (e.key === 'Enter' && String(element.value ?? '').trim().length > 0) onInteracted();
        }, { signal: ctrl.signal });
      } else {
        element.addEventListener('click', onInteracted, { capture: true, once: true, signal: ctrl.signal });
      }
    }
  }

  function renderActiveCoachCard() {
    if (!activeSession) return;
    const root = ensureOverlayRoot();
    root.classList.remove('hidden');
    const card = root.querySelector('#tutCoachCard');
    const tut = getTutorialById(activeSession.tutorialId);
    if (!tut) return stopTutorial({ savePause: false });

    const c = t();
    const lang = tutState.lang === 'gu' ? 'gu' : 'en';

    if (activeSession.completedScreen) {
      const tutTitle = tut.title[lang] || tut.title.en;
      card.innerHTML = `
        <div class="tutorial-coach-top">
          <div class="tutorial-step-meta">
            <span class="tutorial-step-pill">✓ 100%</span>
            ${practiceActive ? `<span class="tutorial-sandbox-pill">SANDBOX</span>` : ''}
          </div>
          <div class="tutorial-lang-switch" role="group" aria-label="Language toggle">
            <button type="button" data-tut-lang="en" class="${lang === 'en' ? 'active' : ''}">EN</button>
            <button type="button" data-tut-lang="gu" class="${lang === 'gu' ? 'active' : ''}">ગુજ</button>
          </div>
        </div>
        <h3 class="tutorial-coach-title">✦ ${esc(c.completedTitle)}</h3>
        <p class="tutorial-coach-body">${esc(c.completedBody(tutTitle))}</p>
        <div class="tutorial-coach-actions">
          <div class="tutorial-coach-actions-left">
            <button type="button" id="tutRestartDoneBtn" class="tutorial-btn">${esc(c.restartBtn)}</button>
            <button type="button" id="tutBrowseMoreBtn" class="tutorial-btn">${esc(c.browseMore)}</button>
          </div>
          <div class="tutorial-coach-actions-right">
            <button type="button" id="tutDoneCloseBtn" class="tutorial-btn primary">${esc(c.finishDone)}</button>
          </div>
        </div>
      `;
      card.querySelectorAll('[data-tut-lang]').forEach(b => b.addEventListener('click', () => setLanguage(b.dataset.tutLang)));
      card.querySelector('#tutRestartDoneBtn')?.addEventListener('click', () => startTutorial(tut.tutorialId, 0));
      card.querySelector('#tutBrowseMoreBtn')?.addEventListener('click', () => {
        stopTutorial({ savePause: false });
        openHub();
      });
      card.querySelector('#tutDoneCloseBtn')?.addEventListener('click', () => stopTutorial({ savePause: false }));
      applyGeometryToOverlay(null);
      return;
    }

    const step = tut.steps[activeSession.stepIndex];
    const stepCopy = getStepText(step, lang);
    const total = tut.steps.length;
    const cur = activeSession.stepIndex + 1;
    const pct = Math.round((cur / total) * 100);
    const targetInfo = activeSession.lastTargetInfo || resolveStepTarget(step);

    const requiresExplicitClick = step.actionType === 'click' || step.actionType === 'change' || step.actionType === 'details-open';
    const isInputStep = step.actionType === 'input';
    const canContinueNow =
      targetInfo.unavailable ||
      step.actionType === 'info' ||
      step.actionType === 'action-or-continue' ||
      activeSession.inputReady;

    let hintText = c.waitInfo;
    let hintClass = 'tutorial-action-hint';
    if (targetInfo.unavailable) {
      hintText = c.targetUnavailable;
      hintClass = 'tutorial-action-hint is-warn';
    } else if (step.actionType === 'click') hintText = c.waitClick;
    else if (step.actionType === 'change') hintText = c.waitChange;
    else if (step.actionType === 'details-open') hintText = c.waitDetails;
    else if (step.actionType === 'action-or-continue') hintText = c.waitActionOrContinue;
    else if (isInputStep) {
      hintText = activeSession.inputReady ? c.waitInputReady : c.waitInput;
      if (activeSession.inputReady) hintClass = 'tutorial-action-hint is-ready';
    }

    const showPrimaryNextBtn = !requiresExplicitClick || targetInfo.unavailable;
    const primaryLabel = step.actionType === 'info' || step.actionType === 'action-or-continue' || targetInfo.unavailable
      ? c.continueAction
      : c.next;

    card.innerHTML = `
      <div class="tutorial-coach-top">
        <div class="tutorial-step-meta">
          <span class="tutorial-step-pill">${esc(c.stepCounter(cur, total))}</span>
          ${practiceActive ? `<span class="tutorial-sandbox-pill">SANDBOX</span>` : ''}
        </div>
        <div class="tutorial-lang-switch" role="group" aria-label="Language toggle">
          <button type="button" data-tut-lang="en" class="${lang === 'en' ? 'active' : ''}">EN</button>
          <button type="button" data-tut-lang="gu" class="${lang === 'gu' ? 'active' : ''}">ગુજ</button>
        </div>
      </div>
      <div class="tutorial-progress-track"><div class="tutorial-progress-fill" style="width:${pct}%"></div></div>
      <h3 class="tutorial-coach-title">${esc(stepCopy.title)}</h3>
      <p class="tutorial-coach-body">${esc(stepCopy.body)}</p>
      <div id="tutActionHint" class="${hintClass}">${esc(hintText)}</div>
      <div class="tutorial-coach-actions">
        <div class="tutorial-coach-actions-left">
          <button type="button" id="tutBackBtn" class="tutorial-btn" ${activeSession.stepIndex === 0 ? 'disabled' : ''}>${esc(c.back)}</button>
          <button type="button" id="tutSkipBtn" class="tutorial-btn subtle">${esc(c.skip)}</button>
          <button type="button" id="tutExitBtn" class="tutorial-btn subtle">${esc(c.exit)}</button>
        </div>
        <div class="tutorial-coach-actions-right">
          ${(!practiceActive && targetInfo.unavailable && tut.supportsPracticeSample)
            ? `<button type="button" id="tutSampleModeBtn" class="tutorial-btn">${esc(c.switchToSample)}</button>`
            : ''}
          ${showPrimaryNextBtn
            ? `<button type="button" id="tutNextBtn" class="tutorial-btn primary" ${!canContinueNow ? 'disabled' : ''}>${esc(primaryLabel)}</button>`
            : ''}
        </div>
      </div>
    `;

    card.querySelectorAll('[data-tut-lang]').forEach(b => b.addEventListener('click', () => setLanguage(b.dataset.tutLang)));
    card.querySelector('#tutBackBtn')?.addEventListener('click', () => {
      if (activeSession && activeSession.stepIndex > 0) goToStep(activeSession.stepIndex - 1);
    });
    card.querySelector('#tutNextBtn')?.addEventListener('click', () => {
      if (activeSession) goToStep(activeSession.stepIndex + 1);
    });
    card.querySelector('#tutSkipBtn')?.addEventListener('click', () => {
      if (!activeSession) return;
      if (activeSession.stepIndex + 1 < tut.steps.length) {
        goToStep(activeSession.stepIndex + 1);
      } else {
        tutState = markTutorialSkipped(tutState, tut.tutorialId);
        persistState(tutState);
        stopTutorial({ savePause: false });
      }
    });
    card.querySelector('#tutExitBtn')?.addEventListener('click', () => {
      stopTutorial({ savePause: true });
    });
    card.querySelector('#tutSampleModeBtn')?.addEventListener('click', async () => {
      enterPracticeMode();
      await goToStep(activeSession.stepIndex);
    });

    applyGeometryToOverlay(targetInfo.element);
  }

  async function goToStep(index) {
    if (!activeSession) return;
    const tut = getTutorialById(activeSession.tutorialId);
    if (!tut) return stopTutorial({ savePause: false });

    clearStepBindings();

    if (index >= tut.steps.length) {
      activeSession.completedScreen = true;
      activeSession.lastTargetInfo = { element: null, unavailable: false };
      tutState = markTutorialCompleted(tutState, tut.tutorialId);
      persistState(tutState);
      renderActiveCoachCard();
      return;
    }

    const clamped = Math.max(0, index);
    activeSession.stepIndex = clamped;
    activeSession.completedScreen = false;
    activeSession.inputReady = false;

    tutState = savePausedProgress(tutState, tut.tutorialId, clamped);
    persistState(tutState);

    const step = tut.steps[clamped];
    await ensureStepRoute(step.route);
    if (!activeSession || activeSession.stepIndex !== clamped) return;

    const targetInfo = resolveStepTarget(step);
    activeSession.lastTargetInfo = targetInfo;

    if (targetInfo.element) {
      try {
        targetInfo.element.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
      } catch (_) {}
      await new Promise(resolve => setTimeout(resolve, 140));
    }
    if (!activeSession || activeSession.stepIndex !== clamped) return;

    renderActiveCoachCard();
    bindStepActionListener(step, targetInfo);
    scheduleReposition();
  }

  async function startTutorial(tutorialId, stepIndex = 0) {
    const tut = getTutorialById(tutorialId);
    if (!tut) return;
    closeHub();
    document.getElementById('tutorialWelcomeBanner')?.remove();
    if (tutState.practiceModePreferred && !practiceActive) {
      enterPracticeMode();
    }
    activeSession = {
      tutorialId,
      stepIndex: Math.max(0, Math.min(tut.steps.length - 1, Number(stepIndex) || 0)),
      completedScreen: false,
      abortController: null,
      inputReady: false,
      lastTargetInfo: null
    };
    attachRepositionObservers();
    await goToStep(activeSession.stepIndex);
  }

  function stopTutorial({ savePause = true } = {}) {
    clearStepBindings();
    detachRepositionObservers();
    if (activeSession && !activeSession.completedScreen && savePause) {
      tutState = savePausedProgress(tutState, activeSession.tutorialId, activeSession.stepIndex);
      persistState(tutState);
    }
    activeSession = null;
    document.getElementById('tutorialOverlayRoot')?.classList.add('hidden');
    if (practiceActive) {
      exitPracticeMode();
    }
    renderFirstLaunchBanner();
    window.auremMaybePresentUpdateModal?.();
  }

  mountHeaderButton();
  renderFirstLaunchBanner();

  const api = {
    openHub,
    closeHub,
    startTutorial,
    stopTutorial,
    setLanguage,
    enterPracticeMode,
    exitPracticeMode,
    getState: () => ({ ...tutState })
  };
  window.auremTutorials = api;
  return api;
}
