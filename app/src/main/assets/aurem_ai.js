/* ============================================================================
 * AUREM AI — Central Operational Assistant Overlay UI
 * ----------------------------------------------------------------------------
 * - Persistent compact dark/gold floating button with wake-standby dot.
 * - Local-first execution via aurem_ai_planner.js + aurem_ai_controller.js.
 * - Authenticated Cloud Worker fallback ONLY after explicit cloud consent.
 * - Shared correlation IDs & diagnostic logging via aurem_logger.js.
 * - Built-in non-destructive 14-point System Check via aurem_ai_diagnostics.js.
 * - Native Android tap-to-speak + hands-free "Hey AUREM" Voice Overlay.
 * ============================================================================ */

import {
  interpretLocalCommand,
  buildSafeContextHint,
  buildSmartVoiceText
} from './aurem_ai_planner.js';
import { createAiController } from './aurem_ai_controller.js';
import { createCorrId, logEvent, openLogRecorderDialog } from './aurem_logger.js';
import { runAuremSystemCheck } from './aurem_ai_diagnostics.js';

const CONSENT_STORAGE_KEY = 'auremAiCloudConsentV1';

const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[ch]));

const QUICK_ACTIONS = [
  { label: 'Check FOCUS', command: 'Check pending FOCUS' },
  { label: 'Prepare Boards', command: 'Prepare boards' },
  { label: 'Find Product', prefill: 'Find ' },
  { label: 'Below Cost', command: 'Show below-cost products' },
  { label: 'Compare Offers', command: 'Compare offers' },
  { label: 'Notebook Boards', command: 'Open Notebook Boards' }
];

export function mountAuremAi({
  toast = () => {},
  handlers = {},
  onCardAction = () => {},
  openAttachment = () => {}
} = {}) {
  if (document.getElementById('auremAiFab')) return null;

  let isOpen = false;
  let attachOpen = false;
  let settingsOpen = false;
  let diagOpen = false;
  let diagRunning = false;
  let cloudConsent = readConsent();
  let pendingCloudCommand = '';
  let pendingCloudCorrId = '';
  let messages = [makeWelcomeMessage()];
  let activePlanReqId = '';
  let activeCorrId = '';
  let voiceOverlayState = 'hidden'; // hidden | wake | greeting | listening | processing | speaking | error
  let voiceOverlayText = '';
  let voiceOverlayTranscript = '';
  let voiceOverlayHideTimer = null;
  let voiceState = {
    listening: false,
    speaking: false,
    muted: false,
    language: 'en-IN',
    speechRate: 1.0,
    wakeState: 'DISABLED',
    heyAuremEnabled: false,
    activationSoundEnabled: true,
    greetingMode: 'random',
    followUpEnabled: true,
    smartVoiceEnabled: true,
    handsFreeActive: false,
    micPermissionGranted: false
  };
  let cardActionsMap = new Map();
  let cardActionSeq = 0;

  const controller = createAiController({
    handlers,
    onLog: (level, moduleName, op, meta) => logEvent(level, moduleName, op, meta),
    confirmAction: async step => {
      const msg = step.action === 'prepare_print' && step.args?.target !== 'preview'
        ? `Send boards to print dialog?\n\n(${step.label})`
        : `Confirm AUREM AI action:\n\n${step.label}`;
      return typeof window.confirm === 'function' ? window.confirm(msg) : false;
    }
  });

  function readConsent() {
    try {
      return window.localStorage?.getItem(CONSENT_STORAGE_KEY) === 'yes';
    } catch (_) {
      return false;
    }
  }

  function saveConsent(val) {
    cloudConsent = Boolean(val);
    try {
      window.localStorage?.setItem(CONSENT_STORAGE_KEY, cloudConsent ? 'yes' : 'no');
    } catch (_) {}
    logEvent('INFO', 'ai_ui', 'cloud_consent', { result: cloudConsent ? 'enabled' : 'disabled' });
  }

  function makeWelcomeMessage() {
    return {
      role: 'assistant',
      meta: 'AUREM AI · Local Ready',
      text: 'Ask me to check FOCUS, below-cost items, permanent offers, transitions, search stock, open Notebook/Loose Boards, or prepare boards.',
      cards: []
    };
  }

  function syncNativeVoiceState() {
    try {
      const raw = window.AUREMNative?.getAuremAiVoiceState?.();
      if (raw) {
        const parsed = JSON.parse(raw);
        voiceState = { ...voiceState, ...parsed };
      }
    } catch (_) {}
  }

  function pushWakeSettings(patch) {
    voiceState = { ...voiceState, ...patch };
    try {
      const raw = window.AUREMNative?.setAuremAiWakeSettings?.(JSON.stringify(patch));
      if (raw) {
        const parsed = JSON.parse(raw);
        voiceState = { ...voiceState, ...parsed };
      }
    } catch (_) {}
    renderHeaderState();
  }

  function speakBrief(text) {
    if (voiceState.muted || voiceState.smartVoiceEnabled === false) return;
    const spoken = buildSmartVoiceText(text);
    if (!spoken) return;
    try {
      window.AUREMNative?.speakAuremAi?.(spoken);
    } catch (_) {}
  }

  function stopSpeech() {
    try {
      window.AUREMNative?.stopAuremAiSpeech?.();
    } catch (_) {}
  }

  // Create persistent FAB with subtle wake-standby indicator dot
  const fab = document.createElement('button');
  fab.type = 'button';
  fab.id = 'auremAiFab';
  fab.className = 'aurem-ai-fab';
  fab.setAttribute('aria-label', 'Open AUREM AI');
  fab.setAttribute('data-testid', 'aurem_ai_fab');
  fab.innerHTML = `<span id="auremAiFabWakeDot" class="aurem-fab-wake-dot hidden" aria-hidden="true"></span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8z"/></svg><span>AI</span>`;
  document.body.appendChild(fab);

  // Create compact futuristic dark/gold hands-free Voice Overlay (NOT full-screen takeover)
  const voiceOverlay = document.createElement('div');
  voiceOverlay.id = 'auremVoiceOverlay';
  voiceOverlay.className = 'aurem-voice-overlay hidden';
  voiceOverlay.setAttribute('role', 'status');
  voiceOverlay.setAttribute('aria-live', 'polite');
  voiceOverlay.innerHTML = `
    <div class="aurem-voice-orb-wrap" aria-hidden="true">
      <div class="aurem-voice-ring"></div>
      <div class="aurem-voice-orb"></div>
    </div>
    <div class="aurem-voice-body">
      <div class="aurem-voice-head">
        <strong id="auremVoiceStatusLabel">AUREM</strong>
        <div class="aurem-voice-wave" id="auremVoiceWave" aria-hidden="true">
          <span></span><span></span><span></span><span></span><span></span>
        </div>
      </div>
      <div id="auremVoiceTranscript" class="aurem-voice-transcript">Listening…</div>
    </div>
    <div class="aurem-voice-actions">
      <button type="button" id="auremVoiceMuteBtn" class="aurem-ai-icon-btn" title="Mute voice" aria-label="Mute voice">
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>
      </button>
      <button type="button" id="auremVoiceCloseBtn" class="aurem-ai-icon-btn" title="Cancel hands-free" aria-label="Cancel voice">✕</button>
    </div>
  `;
  document.body.appendChild(voiceOverlay);

  // Create overlay sheet
  const overlay = document.createElement('div');
  overlay.id = 'auremAiOverlay';
  overlay.className = 'aurem-ai-overlay hidden';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'AUREM AI Assistant');
  overlay.innerHTML = `
    <div class="aurem-ai-sheet">
      <div class="aurem-ai-head">
        <div class="aurem-ai-brand">
          <span class="aurem-ai-dot" aria-hidden="true"></span>
          <strong>AUREM AI</strong>
          <span id="auremAiModeBadge" class="aurem-ai-mode-badge">Local First</span>
        </div>
        <div class="aurem-ai-head-actions">
          <button type="button" id="auremAiDiagBtn" class="aurem-ai-icon-btn" title="System Check & Logs" aria-label="Diagnostics and System Check">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>
          </button>
          <button type="button" id="auremAiMuteBtn" class="aurem-ai-icon-btn" title="Mute / Unmute Smart Voice" aria-label="Toggle voice output">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>
          </button>
          <button type="button" id="auremAiSettingsBtn" class="aurem-ai-icon-btn" title="Voice & Cloud Settings" aria-label="AI Settings">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
          </button>
          <button type="button" id="auremAiNewBtn" class="aurem-ai-icon-btn" title="New conversation" aria-label="New conversation">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
          </button>
          <button type="button" id="auremAiCloseBtn" class="aurem-ai-icon-btn" title="Close" aria-label="Close AUREM AI">✕</button>
        </div>
      </div>

      <div id="auremAiSettingsBar" class="aurem-ai-settings-bar hidden">
        <label class="aurem-set-toggle"><input type="checkbox" id="auremAiHeyAuremToggle"> Hey AUREM (foreground)</label>
        <label class="aurem-set-toggle"><input type="checkbox" id="auremAiChimeToggle" checked> Activation Sound</label>
        <label class="aurem-set-toggle"><input type="checkbox" id="auremAiFollowUpToggle" checked> Follow-up Listening</label>
        <label class="aurem-set-toggle"><input type="checkbox" id="auremAiSmartVoiceToggle" checked> Smart Voice Replies</label>
        <label class="aurem-set-toggle"><input type="checkbox" id="auremAiConsentToggle"> Cloud Planner</label>
        <label>Greeting
          <select id="auremAiGreetingSel">
            <option value="random">Random (Default)</option>
            <option value="fixed">Fixed</option>
            <option value="sound_only">Sound Only</option>
          </select>
        </label>
        <label>Voice Lang
          <select id="auremAiLangSel">
            <option value="en-IN">English (IN)</option>
            <option value="hi-IN">Hindi</option>
            <option value="gu-IN">Gujarati</option>
          </select>
        </label>
        <label>Speed
          <select id="auremAiRateSel">
            <option value="0.85">0.85×</option>
            <option value="1.0" selected>1.0×</option>
            <option value="1.2">1.2×</option>
            <option value="1.4">1.4×</option>
          </select>
        </label>
        <span id="auremAiWakeStatusNote" class="aurem-wake-status-note">Wake word off · foreground only, zero background mic</span>
      </div>

      <div id="auremAiDiagPanel" class="aurem-ai-diag-panel hidden">
        <div class="aurem-diag-head">
          <strong>System Check &amp; Diagnostics</strong>
          <div class="aurem-diag-actions">
            <button type="button" id="auremRunSysCheckBtn" class="action primary compact-action">Run System Check</button>
            <button type="button" id="auremDiagOpenLogsBtn" class="action ghost compact-action">Log Recorder</button>
          </div>
        </div>
        <div id="auremDiagResults" class="aurem-diag-results">
          <div class="mini" style="color:var(--muted)">Runs a non-destructive 14-point check without modifying boards or datasets.</div>
        </div>
      </div>

      <div class="aurem-ai-quick-row" id="auremAiQuickRow">
        ${QUICK_ACTIONS.map((q, idx) => `<button type="button" class="aurem-ai-chip" data-ai-quick="${idx}">${esc(q.label)}</button>`).join('')}
      </div>

      <div id="auremAiThread" class="aurem-ai-thread" role="log" aria-live="polite"></div>

      <div id="auremAiConsentBox" class="aurem-ai-consent-box hidden">
        <strong>Allow Cloud Command Planning?</strong>
        <div style="margin-top:3px;color:var(--muted)">Only your short typed/spoken command (up to 500 chars) is sent to AUREM's authenticated Worker. Full Stock Reports, Item Master, costs, credentials, and spreadsheets never leave your device.</div>
        <div class="aurem-ai-consent-actions">
          <button type="button" id="auremAiConsentAllowBtn" class="action primary compact-action">Allow &amp; Run</button>
          <button type="button" id="auremAiConsentDenyBtn" class="action ghost compact-action">Keep Local Only</button>
        </div>
      </div>

      <div id="auremAiAttachMenu" class="aurem-ai-attach-menu hidden">
        <button type="button" class="aurem-ai-chip" data-ai-attach="file_to_boards">Excel / CSV → Boards</button>
        <button type="button" class="aurem-ai-chip" data-ai-attach="offer_import">Offer / FOCUS File</button>
        <button type="button" class="aurem-ai-chip" data-ai-attach="photo_ocr">Photo OCR → Boards</button>
      </div>

      <div id="auremAiVoiceBanner" class="aurem-ai-voice-banner hidden"></div>

      <div class="aurem-ai-composer">
        <button type="button" id="auremAiAttachBtn" class="aurem-ai-icon-btn" title="Attach file or photo" aria-label="Attach">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>
        </button>
        <button type="button" id="auremAiMicBtn" class="aurem-ai-icon-btn" title="Tap to speak" aria-label="Voice input">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>
        </button>
        <input type="text" id="auremAiInput" class="aurem-ai-input" placeholder="Ask or command AUREM…" maxlength="500" autocomplete="off">
        <button type="button" id="auremAiSendBtn" class="aurem-ai-send-btn">Send</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  const $ = id => document.getElementById(id);

  function renderVoiceOverlay() {
    const el = $('auremVoiceOverlay');
    if (!el) return;
    if (voiceOverlayState === 'hidden') {
      el.classList.add('hidden');
      el.dataset.state = 'hidden';
      return;
    }
    el.classList.remove('hidden');
    el.dataset.state = voiceOverlayState;
    const labelMap = {
      wake: 'Hey AUREM',
      greeting: 'AUREM',
      listening: 'Listening…',
      processing: 'Processing…',
      speaking: 'Speaking',
      error: 'Voice Notice'
    };
    const lbl = $('auremVoiceStatusLabel');
    if (lbl) lbl.textContent = labelMap[voiceOverlayState] || 'AUREM';
    const tr = $('auremVoiceTranscript');
    if (tr) {
      tr.textContent = voiceOverlayTranscript || voiceOverlayText || (
        voiceOverlayState === 'listening' ? 'Speak your command… (say "stop" to cancel)' : ''
      );
    }
    const muteBtn = $('auremVoiceMuteBtn');
    if (muteBtn) muteBtn.classList.toggle('is-active', Boolean(voiceState.muted));
  }

  function showVoiceOverlay(state, text = '', transcript = '', autoHideMs = 0) {
    if (voiceOverlayHideTimer) {
      clearTimeout(voiceOverlayHideTimer);
      voiceOverlayHideTimer = null;
    }
    voiceOverlayState = state;
    voiceOverlayText = text;
    voiceOverlayTranscript = transcript;
    renderVoiceOverlay();
    if (autoHideMs > 0) {
      voiceOverlayHideTimer = setTimeout(() => {
        if (voiceOverlayState === state) {
          voiceOverlayState = 'hidden';
          renderVoiceOverlay();
        }
      }, autoHideMs);
    }
  }

  function updateWaveRms(rmsDb) {
    const wave = $('auremVoiceWave');
    if (!wave) return;
    const norm = Math.max(0.18, Math.min(1, (Number(rmsDb) + 2) / 12));
    wave.style.setProperty('--rms', norm.toFixed(2));
  }

  function renderHeaderState() {
    const muteBtn = $('auremAiMuteBtn');
    if (muteBtn) {
      muteBtn.classList.toggle('is-active', Boolean(voiceState.muted));
      muteBtn.title = voiceState.muted ? 'Voice Muted (tap to unmute)' : 'Voice ON (tap to mute)';
      muteBtn.innerHTML = voiceState.muted
        ? `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`
        : `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>`;
    }
    const micBtn = $('auremAiMicBtn');
    if (micBtn) micBtn.classList.toggle('is-listening', Boolean(voiceState.listening));

    const wakeDot = $('auremAiFabWakeDot');
    const isStandby = voiceState.wakeState === 'STANDBY';
    if (wakeDot) {
      wakeDot.classList.toggle('hidden', !isStandby && !voiceState.handsFreeActive);
      wakeDot.classList.toggle('is-active', Boolean(voiceState.handsFreeActive));
    }

    const langSel = $('auremAiLangSel');
    if (langSel) langSel.value = voiceState.language || 'en-IN';
    const rateSel = $('auremAiRateSel');
    if (rateSel) rateSel.value = String(voiceState.speechRate || 1.0);
    const greetSel = $('auremAiGreetingSel');
    if (greetSel) greetSel.value = voiceState.greetingMode || 'random';
    const heyTog = $('auremAiHeyAuremToggle');
    if (heyTog) heyTog.checked = Boolean(voiceState.heyAuremEnabled);
    const chimeTog = $('auremAiChimeToggle');
    if (chimeTog) chimeTog.checked = voiceState.activationSoundEnabled !== false;
    const fuTog = $('auremAiFollowUpToggle');
    if (fuTog) fuTog.checked = voiceState.followUpEnabled !== false;
    const svTog = $('auremAiSmartVoiceToggle');
    if (svTog) svTog.checked = voiceState.smartVoiceEnabled !== false;
    const consentTog = $('auremAiConsentToggle');
    if (consentTog) consentTog.checked = cloudConsent;
    const badge = $('auremAiModeBadge');
    if (badge) badge.textContent = cloudConsent ? 'Local + Cloud' : 'Local Only';
    const wakeNote = $('auremAiWakeStatusNote');
    if (wakeNote) {
      const label = isStandby
        ? 'Listening locally for "Hey AUREM" (foreground only)'
        : voiceState.heyAuremEnabled
          ? `Wake state: ${voiceState.wakeState || 'INITIALIZING'} · foreground only`
          : 'Wake word off · foreground only, zero background mic';
      wakeNote.textContent = label;
    }
  }

  function renderDiagResults(results = []) {
    const box = $('auremDiagResults');
    if (!box) return;
    if (!results.length) {
      box.innerHTML = `<div class="mini" style="color:var(--muted)">Running checks…</div>`;
      return;
    }
    box.innerHTML = results.map(r => {
      const cls = r.status === 'PASS' ? 'pass' : (r.status === 'FAIL' ? 'fail' : 'muted');
      return `<div class="aurem-diag-row">
        <span class="aurem-diag-badge ${cls}">${esc(r.status)}</span>
        <div class="aurem-diag-text"><strong>${esc(r.name)}</strong><span>${esc(r.detail || '')}</span></div>
      </div>`;
    }).join('');
  }

  function renderThread() {
    const el = $('auremAiThread');
    if (!el) return;
    cardActionsMap = new Map();
    el.innerHTML = messages.map(m => {
      const cardsHtml = (m.cards || []).map(c => {
        const btns = (c.actions || []).map(act => {
          const id = `act_${++cardActionSeq}`;
          cardActionsMap.set(id, act);
          return `<button type="button" class="aurem-ai-card-btn" data-ai-card-act="${id}">${esc(act.label)}</button>`;
        }).join('');
        return `<div class="aurem-ai-card">
          ${c.title ? `<div class="aurem-ai-card-title">${esc(c.title)}</div>` : ''}
          ${c.body ? `<div class="aurem-ai-card-body">${esc(c.body)}</div>` : ''}
          ${btns ? `<div class="aurem-ai-card-actions">${btns}</div>` : ''}
        </div>`;
      }).join('');
      return `<div class="aurem-ai-msg ${esc(m.role)}${m.error ? ' error' : ''}">
        ${m.meta ? `<span class="aurem-ai-msg-meta">${esc(m.meta)}</span>` : ''}
        <div>${esc(m.text)}</div>
        ${cardsHtml}
      </div>`;
    }).join('');
    el.scrollTop = el.scrollHeight;
  }

  function pushMsg(msg) {
    messages.push(msg);
    if (messages.length > 60) messages = messages.slice(-60);
    renderThread();
  }

  function setVoiceBanner(text = '') {
    const b = $('auremAiVoiceBanner');
    if (!b) return;
    if (!text) {
      b.classList.add('hidden');
      b.textContent = '';
    } else {
      b.textContent = text;
      b.classList.remove('hidden');
    }
  }

  function notifyHandsFreeDone(summary, needsClarification = false) {
    const spoken = buildSmartVoiceText(summary || '');
    if (window.AUREMNative?.notifyAuremAiCommandCompleted) {
      try {
        window.AUREMNative.notifyAuremAiCommandCompleted(spoken, Boolean(needsClarification));
        return;
      } catch (_) {}
    }
    if (spoken) speakBrief(spoken);
  }

  async function runPlanAndReport(plan, sourceLabel = 'Local', corrId = '') {
    const res = await controller.executePlan(plan, { corrId });
    const meta = res.partial
      ? `AUREM AI · Partial (${sourceLabel})`
      : `AUREM AI · ${sourceLabel}`;
    pushMsg({
      role: 'assistant',
      meta,
      text: res.summary,
      error: !res.ok && !res.partial,
      cards: res.cards || []
    });
    logEvent(res.ok ? 'INFO' : 'WARN', 'ai_ui', 'plan_completed', {
      corrId,
      result: res.ok ? 'ok' : (res.partial ? 'partial' : 'failed'),
      detail: `${sourceLabel} steps=${res.stepResults?.length || 0}`
    });
    notifyHandsFreeDone(res.summary, Boolean(res.needsClarification));
  }

  function requestCloudPlanner(command, corrId) {
    if (!window.AUREMNative?.requestAuremAiPlan) {
      const msg = 'Cloud planner is only available inside the installed AUREM Android app. Try a local command like "Find BADAM", "Check pending FOCUS", or "Open Notebook Boards".';
      pushMsg({ role: 'assistant', meta: 'AUREM AI · Offline', text: msg, error: true, cards: [] });
      logEvent('WARN', 'ai_ui', 'cloud_unavailable', { corrId, result: 'offline' });
      notifyHandsFreeDone(msg, false);
      return;
    }
    if (!cloudConsent) {
      pendingCloudCommand = command;
      pendingCloudCorrId = corrId;
      $('auremAiConsentBox')?.classList.remove('hidden');
      logEvent('INFO', 'ai_ui', 'cloud_consent_prompt', { corrId, result: 'awaiting' });
      if (voiceState.handsFreeActive) {
        notifyHandsFreeDone('Please confirm cloud planning on screen, or try a local command.', false);
      }
      return;
    }
    const reqId = corrId || createCorrId('ai');
    activePlanReqId = reqId;
    activeCorrId = reqId;
    // Empty contextHintJson keeps strict Worker contract intact on native side as well
    const hint = JSON.stringify(buildSafeContextHint(controller.getContext()));
    setVoiceBanner('Thinking via AUREM Cloud Planner…');
    if (voiceState.handsFreeActive) showVoiceOverlay('processing', 'Thinking…', command);
    logEvent('INFO', 'ai_ui', 'cloud_request', { corrId: reqId, detail: `cmdLen=${command.length}` });
    try {
      window.AUREMNative.requestAuremAiPlan(command, true, hint, reqId);
    } catch (e) {
      setVoiceBanner('');
      const msg = e?.message || 'Cloud planner failed.';
      logEvent('ERROR', 'ai_ui', 'cloud_request_throw', { corrId: reqId, errorCode: e?.name || 'Error', detail: msg });
      pushMsg({ role: 'assistant', meta: 'AUREM AI · Error', text: msg, error: true, cards: [] });
      notifyHandsFreeDone(msg, false);
    }
  }

  async function handleSubmit(raw, { fromHandsFree = false } = {}) {
    const text = String(raw || '').trim();
    if (!text) return;
    const corrId = createCorrId('ai');
    activeCorrId = corrId;
    stopSpeech();
    if ($('auremAiInput')) $('auremAiInput').value = '';
    $('auremAiConsentBox')?.classList.add('hidden');
    attachOpen = false;
    $('auremAiAttachMenu')?.classList.add('hidden');
    pushMsg({ role: 'user', text });
    logEvent('INFO', 'ai_ui', 'command_submitted', { corrId, detail: `handsFree=${fromHandsFree} len=${text.length}` });

    const local = interpretLocalCommand(text, controller.getContext());
    if (local.matched && local.plan?.ok) {
      logEvent('INFO', 'ai_ui', 'planner_local_match', { corrId, result: 'matched', detail: `steps=${local.plan.steps?.length || 0}` });
      await runPlanAndReport(local.plan, 'Local', corrId);
      return;
    }
    logEvent('INFO', 'ai_ui', 'planner_local_miss', { corrId, result: 'fallback_cloud' });
    requestCloudPlanner(text, corrId);
  }

  function openSheet() {
    isOpen = true;
    syncNativeVoiceState();
    renderHeaderState();
    renderThread();
    overlay.classList.remove('hidden');
    $('auremAiInput')?.focus();
    logEvent('INFO', 'ai_ui', 'overlay_opened');
  }

  function closeSheet() {
    isOpen = false;
    overlay.classList.add('hidden');
    setVoiceBanner('');
    try { window.AUREMNative?.stopAuremAiVoice?.(); } catch (_) {}
    logEvent('INFO', 'ai_ui', 'overlay_closed');
  }

  // Global native callbacks
  window.onAuremAiPlanResult = async (reqId, res) => {
    if (reqId !== activePlanReqId) return;
    const corrId = activeCorrId || reqId;
    activePlanReqId = '';
    setVoiceBanner('');
    if (!res || !res.ok) {
      const refSuffix = res?.diagRefId && !String(res?.errorMessage || '').includes(res.diagRefId)
        ? ` [Ref: ${res.diagRefId}]`
        : '';
      const msg = (res?.errorMessage || 'Cloud AI could not plan this request. Offline commands still work.') + refSuffix;
      logEvent('ERROR', 'ai_ui', 'cloud_response_error', {
        corrId,
        durationMs: Number(res?.latencyMs || -1),
        errorCode: res?.errorCode || `HTTP_${res?.httpCode || 0}`,
        detail: `${msg}${res?.cfRay ? ' CF-Ray=' + res.cfRay : ''}`
      });
      pushMsg({ role: 'assistant', meta: `AUREM AI · Cloud Notice${res?.httpCode ? ' (' + res.httpCode + ')' : ''}`, text: msg, error: true, cards: [] });
      notifyHandsFreeDone('Cloud AI could not handle that. Offline commands still work.', false);
      return;
    }
    logEvent('INFO', 'ai_ui', 'cloud_response_ok', {
      corrId,
      durationMs: Number(res?.latencyMs || -1),
      result: 'ok',
      detail: `steps=${res.steps?.length || 0}${res.cfRay ? ' CF-Ray=' + res.cfRay : ''}`
    });
    await runPlanAndReport({ source: 'cloud', steps: res.steps || [], question: res.question || '' }, 'Cloud', corrId);
  };

  window.onAuremAiVoiceEvent = (event, payload) => {
    if (event === 'wake_detected') {
      voiceState.handsFreeActive = true;
      showVoiceOverlay('wake', 'Hey AUREM…', '');
      renderHeaderState();
    } else if (event === 'wake_greeting') {
      showVoiceOverlay('greeting', payload?.text || 'Yes?', '');
      renderHeaderState();
    } else if (event === 'wake_error') {
      showVoiceOverlay('error', payload?.message || 'Wake word error', '', 3000);
      renderHeaderState();
    } else if (event === 'voice_listening') {
      voiceState.listening = true;
      setVoiceBanner('Listening… tap Mic again to stop.');
      if (voiceState.handsFreeActive) showVoiceOverlay('listening', 'Listening…', '');
      renderHeaderState();
    } else if (event === 'voice_rms') {
      if (voiceOverlayState === 'listening') updateWaveRms(payload?.rms ?? 0);
    } else if (event === 'voice_processing') {
      setVoiceBanner('Processing speech…');
      if (voiceState.handsFreeActive) showVoiceOverlay('processing', 'Processing…', voiceOverlayTranscript);
    } else if (event === 'voice_partial') {
      if (payload?.text) {
        if (voiceState.handsFreeActive) showVoiceOverlay('listening', 'Listening…', payload.text);
        else if ($('auremAiInput')) $('auremAiInput').value = payload.text;
      }
    } else if (event === 'voice_result') {
      voiceState.listening = false;
      setVoiceBanner('');
      const text = String(payload?.text || '').trim();
      if (payload?.autoSubmit && text) {
        // Hands-free wake-word flow executes spoken commands directly
        showVoiceOverlay('processing', 'Running command…', text);
        handleSubmit(text, { fromHandsFree: true });
      } else if (text && $('auremAiInput')) {
        // Tap-to-speak keeps transcript editable in input field
        $('auremAiInput').value = text;
        $('auremAiInput').focus();
      }
      renderHeaderState();
    } else if (event === 'voice_cancelled') {
      voiceState.listening = false;
      voiceState.handsFreeActive = false;
      setVoiceBanner('');
      showVoiceOverlay('hidden');
      renderHeaderState();
    } else if (event === 'voice_error') {
      voiceState.listening = false;
      const msg = payload?.message || 'Voice input unavailable.';
      setVoiceBanner(msg);
      if (voiceState.handsFreeActive) showVoiceOverlay('error', msg, '', 2600);
      renderHeaderState();
    } else if (event === 'voice_state' || event === 'tts_start' || event === 'tts_done' || event === 'tts_error') {
      if (payload && typeof payload === 'object') {
        voiceState = { ...voiceState, ...payload };
      }
      if (event === 'tts_start' && voiceState.handsFreeActive && voiceOverlayState !== 'greeting') {
        showVoiceOverlay('speaking', 'Speaking…', voiceOverlayTranscript);
      } else if ((event === 'tts_done' || event === 'tts_error' || event === 'voice_state') &&
        !voiceState.handsFreeActive && !voiceState.listening && !voiceState.speaking &&
        voiceOverlayState !== 'error') {
        showVoiceOverlay('hidden');
      }
      renderHeaderState();
    }
  };

  // Event bindings
  fab.addEventListener('click', () => {
    if (isOpen) closeSheet(); else openSheet();
  });
  overlay.addEventListener('click', e => {
    if (e.target === overlay) closeSheet();
  });
  $('auremAiCloseBtn')?.addEventListener('click', closeSheet);
  $('auremAiNewBtn')?.addEventListener('click', () => {
    stopSpeech();
    controller.resetContext();
    messages = [makeWelcomeMessage()];
    renderThread();
    toast('Started new AUREM AI conversation');
    logEvent('INFO', 'ai_ui', 'new_conversation');
  });
  $('auremAiSettingsBtn')?.addEventListener('click', () => {
    settingsOpen = !settingsOpen;
    if (settingsOpen) {
      diagOpen = false;
      $('auremAiDiagPanel')?.classList.add('hidden');
      syncNativeVoiceState();
      renderHeaderState();
    }
    $('auremAiSettingsBar')?.classList.toggle('hidden', !settingsOpen);
  });
  $('auremAiDiagBtn')?.addEventListener('click', () => {
    diagOpen = !diagOpen;
    if (diagOpen) {
      settingsOpen = false;
      $('auremAiSettingsBar')?.classList.add('hidden');
    }
    $('auremAiDiagPanel')?.classList.toggle('hidden', !diagOpen);
  });
  $('auremDiagOpenLogsBtn')?.addEventListener('click', () => openLogRecorderDialog());
  $('auremRunSysCheckBtn')?.addEventListener('click', async () => {
    if (diagRunning) return;
    diagRunning = true;
    const btn = $('auremRunSysCheckBtn');
    if (btn) { btn.disabled = true; btn.textContent = 'Checking…'; }
    renderDiagResults([]);
    try {
      const out = await runAuremSystemCheck({
        cloudConsent,
        onProgress: rows => renderDiagResults(rows)
      });
      renderDiagResults(out.results);
      const fails = out.results.filter(r => r.status === 'FAIL').length;
      toast(fails === 0 ? 'System check passed (no failures).' : `System check found ${fails} issue(s).`);
    } catch (e) {
      toast('System check error: ' + (e?.message || e));
    } finally {
      diagRunning = false;
      if (btn) { btn.disabled = false; btn.textContent = 'Run System Check'; }
    }
  });

  $('auremAiMuteBtn')?.addEventListener('click', () => {
    const nextMuted = !voiceState.muted;
    if (nextMuted) stopSpeech();
    pushWakeSettings({ muted: nextMuted });
  });
  $('auremVoiceMuteBtn')?.addEventListener('click', () => {
    const nextMuted = !voiceState.muted;
    if (nextMuted) stopSpeech();
    pushWakeSettings({ muted: nextMuted });
  });
  $('auremVoiceCloseBtn')?.addEventListener('click', () => {
    try { window.AUREMNative?.cancelAuremAiHandsFree?.(); } catch (_) {}
    voiceState.handsFreeActive = false;
    showVoiceOverlay('hidden');
    renderHeaderState();
  });
  $('auremAiHeyAuremToggle')?.addEventListener('change', e => {
    const enabled = Boolean(e.target.checked);
    if (enabled && window.AUREMNative?.requestAuremAiWakePermission) {
      pushWakeSettings({ heyAuremEnabled: true });
      try { window.AUREMNative.requestAuremAiWakePermission(); } catch (_) {}
    } else {
      pushWakeSettings({ heyAuremEnabled: enabled });
    }
  });
  $('auremAiChimeToggle')?.addEventListener('change', e => pushWakeSettings({ activationSoundEnabled: Boolean(e.target.checked) }));
  $('auremAiFollowUpToggle')?.addEventListener('change', e => pushWakeSettings({ followUpEnabled: Boolean(e.target.checked) }));
  $('auremAiSmartVoiceToggle')?.addEventListener('change', e => pushWakeSettings({ smartVoiceEnabled: Boolean(e.target.checked) }));
  $('auremAiGreetingSel')?.addEventListener('change', e => pushWakeSettings({ greetingMode: e.target.value }));
  $('auremAiLangSel')?.addEventListener('change', e => pushWakeSettings({ language: e.target.value }));
  $('auremAiRateSel')?.addEventListener('change', e => pushWakeSettings({ speechRate: Number(e.target.value) || 1.0 }));
  $('auremAiConsentToggle')?.addEventListener('change', e => {
    saveConsent(e.target.checked);
    renderHeaderState();
  });
  $('auremAiConsentAllowBtn')?.addEventListener('click', () => {
    saveConsent(true);
    renderHeaderState();
    $('auremAiConsentBox')?.classList.add('hidden');
    const cmd = pendingCloudCommand;
    const corr = pendingCloudCorrId || createCorrId('ai');
    pendingCloudCommand = '';
    pendingCloudCorrId = '';
    if (cmd) requestCloudPlanner(cmd, corr);
  });
  $('auremAiConsentDenyBtn')?.addEventListener('click', () => {
    saveConsent(false);
    renderHeaderState();
    pendingCloudCommand = '';
    pendingCloudCorrId = '';
    $('auremAiConsentBox')?.classList.add('hidden');
    pushMsg({
      role: 'assistant',
      meta: 'AUREM AI · Local Only',
      text: 'Kept local only. Try commands like "Check pending FOCUS", "Find BADAM", "Show below-cost products", or "Open Notebook Boards".',
      cards: []
    });
  });

  $('auremAiQuickRow')?.addEventListener('click', e => {
    const btn = e.target.closest('[data-ai-quick]');
    if (!btn) return;
    const item = QUICK_ACTIONS[Number(btn.dataset.aiQuick)];
    if (!item) return;
    if (item.prefill) {
      const inp = $('auremAiInput');
      if (inp) {
        inp.value = item.prefill;
        inp.focus();
      }
      return;
    }
    if (item.command) handleSubmit(item.command);
  });

  $('auremAiThread')?.addEventListener('click', e => {
    const btn = e.target.closest('[data-ai-card-act]');
    if (!btn) return;
    const act = cardActionsMap.get(btn.dataset.aiCardAct);
    if (!act) return;
    logEvent('INFO', 'ai_ui', 'card_action', { detail: act.type || '' });
    if (act.closeOverlay !== false) closeSheet();
    onCardAction(act);
  });

  $('auremAiAttachBtn')?.addEventListener('click', () => {
    attachOpen = !attachOpen;
    $('auremAiAttachMenu')?.classList.toggle('hidden', !attachOpen);
  });
  $('auremAiAttachMenu')?.addEventListener('click', e => {
    const btn = e.target.closest('[data-ai-attach]');
    if (!btn) return;
    attachOpen = false;
    $('auremAiAttachMenu')?.classList.add('hidden');
    closeSheet();
    openAttachment(btn.dataset.aiAttach);
  });

  $('auremAiMicBtn')?.addEventListener('click', () => {
    if (!window.AUREMNative?.startAuremAiVoice) {
      toast('Voice input works inside the installed AUREM Android app.');
      return;
    }
    stopSpeech();
    if (voiceState.listening) {
      window.AUREMNative.stopAuremAiVoice();
    } else {
      window.AUREMNative.startAuremAiVoice(voiceState.language || 'en-IN');
    }
  });

  $('auremAiSendBtn')?.addEventListener('click', () => handleSubmit($('auremAiInput')?.value));
  $('auremAiInput')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleSubmit($('auremAiInput')?.value);
    } else if (e.key === 'Escape') {
      closeSheet();
    }
  });

  // Initial sync so standby dot reflects persisted setting immediately
  syncNativeVoiceState();
  renderHeaderState();

  return {
    open: openSheet,
    close: closeSheet,
    submit: handleSubmit,
    controller
  };
}
