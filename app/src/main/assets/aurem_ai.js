/* ============================================================================
 * AUREM AI — Central Operational Assistant Overlay UI
 * ----------------------------------------------------------------------------
 * - Persistent compact dark/gold floating button (never destroys active work).
 * - Local-first execution via aurem_ai_planner.js + aurem_ai_controller.js.
 * - Authenticated Cloud Worker fallback ONLY after explicit cloud consent.
 * - Native Android tap-to-speak Voice + Smart TTS via AUREMNative bridge.
 * - Reuses existing Attachment pickers (File to Boards / Offers / Photo OCR).
 * ============================================================================ */

import {
  interpretLocalCommand,
  buildSafeContextHint,
  buildSmartVoiceText
} from './aurem_ai_planner.js';
import { createAiController } from './aurem_ai_controller.js';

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
  let cloudConsent = readConsent();
  let pendingCloudCommand = '';
  let messages = [makeWelcomeMessage()];
  let activePlanReqId = '';
  let voiceState = {
    listening: false,
    speaking: false,
    muted: false,
    language: 'en-IN',
    speechRate: 1.0
  };
  let cardActionsMap = new Map();
  let cardActionSeq = 0;

  const controller = createAiController({
    handlers,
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

  function speakBrief(text) {
    if (voiceState.muted) return;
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

  // Create persistent FAB
  const fab = document.createElement('button');
  fab.type = 'button';
  fab.id = 'auremAiFab';
  fab.className = 'aurem-ai-fab';
  fab.setAttribute('aria-label', 'Open AUREM AI');
  fab.setAttribute('data-testid', 'aurem_ai_fab');
  fab.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8z"/></svg><span>AI</span>`;
  document.body.appendChild(fab);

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
        <label style="margin-left:auto">
          <input type="checkbox" id="auremAiConsentToggle"> Cloud Planner
        </label>
      </div>

      <div class="aurem-ai-quick-row" id="auremAiQuickRow">
        ${QUICK_ACTIONS.map((q, idx) => `<button type="button" class="aurem-ai-chip" data-ai-quick="${idx}">${esc(q.label)}</button>`).join('')}
      </div>

      <div id="auremAiThread" class="aurem-ai-thread" role="log" aria-live="polite"></div>

      <div id="auremAiConsentBox" class="aurem-ai-consent-box hidden">
        <strong>Allow Cloud Command Planning?</strong>
        <div style="margin-top:3px;color:var(--muted)">Only your short typed/spoken command (up to 500 chars) and tiny screen context are sent to AUREM's authenticated Worker. Full Stock Reports, Item Master, costs, credentials, and spreadsheets never leave your device.</div>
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

  function renderHeaderState() {
    const muteBtn = $('auremAiMuteBtn');
    if (muteBtn) {
      muteBtn.classList.toggle('is-active', voiceState.muted);
      muteBtn.title = voiceState.muted ? 'Voice Muted (tap to unmute)' : 'Voice ON (tap to mute)';
      muteBtn.innerHTML = voiceState.muted
        ? `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`
        : `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>`;
    }
    const micBtn = $('auremAiMicBtn');
    if (micBtn) {
      micBtn.classList.toggle('is-listening', Boolean(voiceState.listening));
    }
    const langSel = $('auremAiLangSel');
    if (langSel) langSel.value = voiceState.language || 'en-IN';
    const rateSel = $('auremAiRateSel');
    if (rateSel) rateSel.value = String(voiceState.speechRate || 1.0);
    const consentTog = $('auremAiConsentToggle');
    if (consentTog) consentTog.checked = cloudConsent;
    const badge = $('auremAiModeBadge');
    if (badge) badge.textContent = cloudConsent ? 'Local + Cloud' : 'Local Only';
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

  async function runPlanAndReport(plan, sourceLabel = 'Local') {
    const res = await controller.executePlan(plan);
    const meta = res.partial
      ? `AUREM AI · Partial (${sourceLabel})`
      : res.ok
        ? `AUREM AI · ${sourceLabel}`
        : `AUREM AI · ${sourceLabel}`;
    pushMsg({
      role: 'assistant',
      meta,
      text: res.summary,
      error: !res.ok && !res.partial,
      cards: res.cards || []
    });
    if (res.summary) speakBrief(res.summary);
  }

  function requestCloudPlanner(command) {
    if (!window.AUREMNative?.requestAuremAiPlan) {
      pushMsg({
        role: 'assistant',
        meta: 'AUREM AI · Offline',
        text: 'Cloud planner is only available inside the installed AUREM Android app. Try a local command like "Find BADAM", "Check pending FOCUS", or "Open Notebook Boards".',
        error: true,
        cards: []
      });
      return;
    }
    if (!cloudConsent) {
      pendingCloudCommand = command;
      $('auremAiConsentBox')?.classList.remove('hidden');
      return;
    }
    const reqId = `ai_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    activePlanReqId = reqId;
    const hint = JSON.stringify(buildSafeContextHint(controller.getContext()));
    setVoiceBanner('Thinking via AUREM Cloud Planner…');
    try {
      window.AUREMNative.requestAuremAiPlan(command, true, hint, reqId);
    } catch (e) {
      setVoiceBanner('');
      pushMsg({ role: 'assistant', meta: 'AUREM AI · Error', text: e?.message || 'Cloud planner failed.', error: true, cards: [] });
    }
  }

  async function handleSubmit(raw) {
    const text = String(raw || '').trim();
    if (!text) return;
    stopSpeech();
    if ($('auremAiInput')) $('auremAiInput').value = '';
    $('auremAiConsentBox')?.classList.add('hidden');
    attachOpen = false;
    $('auremAiAttachMenu')?.classList.add('hidden');
    pushMsg({ role: 'user', text });

    const local = interpretLocalCommand(text, controller.getContext());
    if (local.matched && local.plan?.ok) {
      await runPlanAndReport(local.plan, 'Local');
      return;
    }
    requestCloudPlanner(text);
  }

  function openSheet() {
    isOpen = true;
    syncNativeVoiceState();
    renderHeaderState();
    renderThread();
    overlay.classList.remove('hidden');
    $('auremAiInput')?.focus();
  }

  function closeSheet() {
    isOpen = false;
    overlay.classList.add('hidden');
    setVoiceBanner('');
    try { window.AUREMNative?.stopAuremAiVoice?.(); } catch (_) {}
  }

  // Global native callbacks
  window.onAuremAiPlanResult = async (reqId, res) => {
    if (reqId !== activePlanReqId) return;
    activePlanReqId = '';
    setVoiceBanner('');
    if (!res || !res.ok) {
      const msg = res?.errorMessage || 'Cloud AI could not plan this request. Offline commands still work.';
      pushMsg({ role: 'assistant', meta: 'AUREM AI · Cloud Notice', text: msg, error: true, cards: [] });
      return;
    }
    await runPlanAndReport({ source: 'cloud', steps: res.steps || [], question: res.question || '' }, 'Cloud');
  };

  window.onAuremAiVoiceEvent = (event, payload) => {
    if (event === 'voice_listening') {
      voiceState.listening = true;
      setVoiceBanner('Listening… tap Mic again to stop.');
      renderHeaderState();
    } else if (event === 'voice_processing') {
      setVoiceBanner('Processing speech…');
    } else if (event === 'voice_partial') {
      if (payload?.text && $('auremAiInput')) {
        $('auremAiInput').value = payload.text;
      }
    } else if (event === 'voice_result') {
      voiceState.listening = false;
      setVoiceBanner('');
      if (payload?.text && $('auremAiInput')) {
        // Put transcript into input field for user review/editing (never blind-submit)
        $('auremAiInput').value = payload.text;
        $('auremAiInput').focus();
      }
      renderHeaderState();
    } else if (event === 'voice_error') {
      voiceState.listening = false;
      setVoiceBanner(payload?.message || 'Voice input unavailable.');
      renderHeaderState();
    } else if (event === 'voice_state' || event === 'tts_start' || event === 'tts_done' || event === 'tts_error') {
      if (payload && typeof payload === 'object') {
        voiceState = { ...voiceState, ...payload };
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
  });
  $('auremAiSettingsBtn')?.addEventListener('click', () => {
    settingsOpen = !settingsOpen;
    $('auremAiSettingsBar')?.classList.toggle('hidden', !settingsOpen);
  });
  $('auremAiMuteBtn')?.addEventListener('click', () => {
    voiceState.muted = !voiceState.muted;
    if (voiceState.muted) stopSpeech();
    try {
      window.AUREMNative?.setAuremAiVoiceConfig?.(voiceState.muted, voiceState.language, Number(voiceState.speechRate) || 1.0);
    } catch (_) {}
    renderHeaderState();
  });
  $('auremAiLangSel')?.addEventListener('change', e => {
    voiceState.language = e.target.value;
    try {
      window.AUREMNative?.setAuremAiVoiceConfig?.(voiceState.muted, voiceState.language, Number(voiceState.speechRate) || 1.0);
    } catch (_) {}
  });
  $('auremAiRateSel')?.addEventListener('change', e => {
    voiceState.speechRate = Number(e.target.value) || 1.0;
    try {
      window.AUREMNative?.setAuremAiVoiceConfig?.(voiceState.muted, voiceState.language, voiceState.speechRate);
    } catch (_) {}
  });
  $('auremAiConsentToggle')?.addEventListener('change', e => {
    saveConsent(e.target.checked);
    renderHeaderState();
  });
  $('auremAiConsentAllowBtn')?.addEventListener('click', () => {
    saveConsent(true);
    renderHeaderState();
    $('auremAiConsentBox')?.classList.add('hidden');
    const cmd = pendingCloudCommand;
    pendingCloudCommand = '';
    if (cmd) requestCloudPlanner(cmd);
  });
  $('auremAiConsentDenyBtn')?.addEventListener('click', () => {
    saveConsent(false);
    renderHeaderState();
    pendingCloudCommand = '';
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

  return {
    open: openSheet,
    close: closeSheet,
    submit: handleSubmit,
    controller
  };
}
