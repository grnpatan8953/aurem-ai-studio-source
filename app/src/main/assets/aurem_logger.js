/* ============================================================================
 * AUREM Shared Application Log Recorder (JS + Native Timeline Bridge)
 * ----------------------------------------------------------------------------
 * - Zero overhead when not recording.
 * - Redacts secrets/tokens/emails/base64 before crossing the bridge.
 * - Connects JS and Kotlin events with shared correlation IDs.
 * - Provides permanent compact Settings UI + unobtrusive global REC pill.
 * - Falls back cleanly to bounded in-memory buffer outside Android WebView.
 * ============================================================================ */

const MEM_MAX_EVENTS = 500;
let memRecording = false;
let memStartedAt = 0;
let memEndedAt = 0;
let memEvents = [];
let memTruncated = false;
let memLastError = '';
let globalHooksInstalled = false;
let uiTimer = null;
let stateProvider = () => ({});

export function redactLogText(raw, maxLen = 420) {
  if (raw === null || raw === undefined) return '';
  let s = String(raw).replace(/\r/g, ' ').replace(/\n/g, ' | ').trim();
  s = s.replace(/data:[a-zA-Z0-9/+.\-]+;base64,[A-Za-z0-9+/=]+/g, '[DATA_URL_REDACTED]');
  s = s.replace(/\bBearer\s+[A-Za-z0-9._\-+/=]+/gi, 'Bearer [REDACTED]');
  s = s.replace(/AIza[0-9A-Za-z_\-]{20,}/g, '[API_KEY_REDACTED]');
  s = s.replace(/\beyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{6,}\b/g, '[JWT_REDACTED]');
  s = s.replace(/([?&](?:token|key|sig|signature|auth|code|session)=)[^&\s]+/gi, '$1[REDACTED]');
  s = s.replace(/(["']?(?:authorization|clientSessionToken|idToken|sessionToken|token|password|passwd|secret|api[_-]?key|apikey|signature|publicKeySpki|privateKey|cookie)["']?\s*[:=]\s*["']?)([^\s"',}&\]]+)/gi, '$1[REDACTED]');
  s = s.replace(/[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g, m => {
    const at = m.indexOf('@');
    return at > 2 ? `${m.slice(0, 2)}***${m.slice(at)}` : '***';
  });
  s = s.replace(/(?<![A-Za-z0-9+/=])[A-Za-z0-9+/]{80,}={0,2}(?![A-Za-z0-9+/=])/g, '[B64_REDACTED]');
  return s.length > maxLen ? `${s.slice(0, maxLen - 3)}...` : s;
}

export function createCorrId(prefix = 'op') {
  return `${String(prefix).replace(/[^a-z0-9_]/gi, '').slice(0, 8)}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function hasNativeRecorder() {
  return typeof window !== 'undefined' && typeof window.AUREMNative?.getAuremLogState === 'function';
}

export function getLogState() {
  if (hasNativeRecorder()) {
    try {
      const parsed = JSON.parse(window.AUREMNative.getAuremLogState() || '{}');
      return {
        recording: Boolean(parsed.recording),
        recovered: Boolean(parsed.recovered),
        truncated: Boolean(parsed.truncated),
        hasLog: Boolean(parsed.hasLog),
        eventCount: Number(parsed.eventCount || 0),
        bytesWritten: Number(parsed.bytesWritten || 0),
        elapsedMs: Number(parsed.elapsedMs || 0),
        hasLastError: Boolean(parsed.hasLastError),
        sessionId: String(parsed.sessionId || '')
      };
    } catch (_) {}
  }
  const now = Date.now();
  const elapsedMs = memStartedAt <= 0 ? 0 : (memRecording ? now - memStartedAt : memEndedAt - memStartedAt);
  return {
    recording: memRecording,
    recovered: false,
    truncated: memTruncated,
    hasLog: memEvents.length > 0,
    eventCount: memEvents.length,
    bytesWritten: 0,
    elapsedMs: Math.max(0, elapsedMs),
    hasLastError: Boolean(memLastError),
    sessionId: memStartedAt ? `mem_${memStartedAt}` : ''
  };
}

export function isLogRecording() {
  if (hasNativeRecorder()) {
    try {
      return Boolean(window.AUREMNative.isAuremLogRecording?.());
    } catch (_) {}
  }
  return memRecording;
}

export function logEvent(level, moduleName, op, {
  corrId = '',
  durationMs = -1,
  result = '',
  errorCode = '',
  detail = ''
} = {}) {
  if (!isLogRecording()) return;
  const cleanLevel = String(level || 'INFO').toUpperCase();
  const safeMod = redactLogText(moduleName, 40);
  const safeOp = redactLogText(op, 64);
  const safeCorr = redactLogText(corrId, 48);
  const safeRes = redactLogText(result, 48);
  const safeErr = redactLogText(errorCode, 48);
  const safeDetail = redactLogText(typeof detail === 'string' ? detail : JSON.stringify(detail ?? ''), 800);
  const dur = Number.isFinite(Number(durationMs)) && Number(durationMs) >= 0 ? Math.round(Number(durationMs)) : -1;

  if (hasNativeRecorder()) {
    try {
      window.AUREMNative.recordAuremLogEvent(cleanLevel, safeMod, safeOp, safeCorr, dur, safeRes, safeErr, safeDetail);
    } catch (_) {}
    return;
  }
  if (memEvents.length >= MEM_MAX_EVENTS) {
    memTruncated = true;
    return;
  }
  const line = `${new Date().toISOString()} ${cleanLevel.padEnd(5)} [JS/${safeMod}] ${safeOp}${safeCorr ? ' corr=' + safeCorr : ''}${dur >= 0 ? ' ' + dur + 'ms' : ''}${safeRes ? ' result=' + safeRes : ''}${safeErr ? ' err=' + safeErr : ''}${safeDetail ? ' — ' + safeDetail : ''}`;
  memEvents.push(line);
  if (cleanLevel === 'ERROR') memLastError = line;
}

export async function withTimedOp(moduleName, op, fn, corrId = '') {
  const start = Date.now();
  try {
    const out = await fn();
    const ok = out === undefined ? true : (out?.ok !== false);
    logEvent(ok ? 'INFO' : 'WARN', moduleName, op, {
      corrId,
      durationMs: Date.now() - start,
      result: ok ? 'ok' : 'failed',
      detail: typeof out?.message === 'string' ? out.message : ''
    });
    return out;
  } catch (err) {
    logEvent('ERROR', moduleName, op, {
      corrId,
      durationMs: Date.now() - start,
      result: 'exception',
      errorCode: err?.name || 'Error',
      detail: err?.message || String(err)
    });
    throw err;
  }
}

export function startLogRecording(snapshotObj = null) {
  const snap = snapshotObj || (typeof stateProvider === 'function' ? stateProvider() : null);
  const snapStr = snap ? redactLogText(JSON.stringify(snap), 850) : '';
  if (hasNativeRecorder()) {
    try {
      window.AUREMNative.startAuremLogRecording(snapStr);
      refreshRecUi();
      return getLogState();
    } catch (_) {}
  }
  memRecording = true;
  memStartedAt = Date.now();
  memEndedAt = 0;
  memEvents = [];
  memTruncated = false;
  memLastError = '';
  logEvent('INFO', 'log_recorder', 'session_started', { detail: snapStr || 'In-memory session started' });
  refreshRecUi();
  return getLogState();
}

export function endLogRecording() {
  if (hasNativeRecorder()) {
    try {
      window.AUREMNative.endAuremLogRecording();
      refreshRecUi();
      return getLogState();
    } catch (_) {}
  }
  if (memRecording) {
    logEvent('INFO', 'log_recorder', 'session_ended', { durationMs: Date.now() - memStartedAt, result: 'ok', detail: `events=${memEvents.length}` });
    memRecording = false;
    memEndedAt = Date.now();
  }
  refreshRecUi();
  return getLogState();
}

export function clearLogRecording() {
  if (hasNativeRecorder()) {
    try {
      window.AUREMNative.clearAuremLogRecording();
      refreshRecUi();
      return getLogState();
    } catch (_) {}
  }
  memRecording = false;
  memStartedAt = 0;
  memEndedAt = 0;
  memEvents = [];
  memTruncated = false;
  memLastError = '';
  refreshRecUi();
  return getLogState();
}

export function getFullLogText() {
  if (hasNativeRecorder()) {
    try {
      return String(window.AUREMNative.getAuremFullLogText?.() || '');
    } catch (_) {}
  }
  if (!memEvents.length) return '';
  return `=== AUREM DIAGNOSTIC LOG (Web Memory) ===\nEvents: ${memEvents.length}${memTruncated ? ' (TRUNCATED)' : ''}\n${memEvents.join('\n')}\n`;
}

export function getLastErrorText() {
  if (hasNativeRecorder()) {
    try {
      return String(window.AUREMNative.getAuremLastErrorText?.() || '');
    } catch (_) {}
  }
  return memLastError;
}

export async function copyCompleteLog(toast = () => {}) {
  if (hasNativeRecorder() && typeof window.AUREMNative.copyAuremLog === 'function') {
    const ok = window.AUREMNative.copyAuremLog(false);
    toast(ok ? 'Complete diagnostic log copied.' : 'No recorded log to copy.');
    return ok;
  }
  const text = getFullLogText();
  if (!text) { toast('No recorded log to copy.'); return false; }
  try {
    await navigator.clipboard.writeText(text);
    toast('Complete diagnostic log copied.');
    return true;
  } catch (_) {
    toast('Clipboard unavailable.');
    return false;
  }
}

export async function copyLastError(toast = () => {}) {
  if (hasNativeRecorder() && typeof window.AUREMNative.copyAuremLog === 'function') {
    const ok = window.AUREMNative.copyAuremLog(true);
    toast(ok ? 'Last error copied.' : 'No error recorded in this session.');
    return ok;
  }
  const text = getLastErrorText();
  if (!text) { toast('No error recorded in this session.'); return false; }
  try {
    await navigator.clipboard.writeText(text);
    toast('Last error copied.');
    return true;
  } catch (_) {
    toast('Clipboard unavailable.');
    return false;
  }
}

export function shareLog(toast = () => {}) {
  if (hasNativeRecorder() && typeof window.AUREMNative.shareAuremLog === 'function') {
    const ok = window.AUREMNative.shareAuremLog();
    if (!ok) toast('No recorded log to share.');
    return ok;
  }
  toast('Share log works in the installed AUREM Android app. Use Copy Complete Log.');
  return false;
}

function formatElapsed(ms) {
  const totalSec = Math.floor(Math.max(0, ms) / 1000);
  const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const ss = String(totalSec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export function refreshRecUi() {
  if (typeof document === 'undefined') return;
  const st = getLogState();
  const pill = document.getElementById('auremRecPill');
  if (pill) {
    pill.classList.toggle('hidden', !st.recording);
    if (st.recording) {
      const txt = pill.querySelector('.rec-pill-text');
      if (txt) txt.textContent = `REC ${formatElapsed(st.elapsedMs)} · ${st.eventCount}`;
    }
  }
  const panel = document.getElementById('auremLogRecorderCard');
  if (panel) {
    const statusEl = panel.querySelector('#auremLogStatusText');
    const metaEl = panel.querySelector('#auremLogMetaText');
    const startBtn = panel.querySelector('#auremLogStartBtn');
    const endBtn = panel.querySelector('#auremLogEndBtn');
    const afterRow = panel.querySelector('#auremLogAfterActions');
    const lastErrBtn = panel.querySelector('#auremLogCopyErrBtn');

    if (st.recording) {
      if (statusEl) statusEl.innerHTML = `<span class="aurem-rec-dot" aria-hidden="true"></span> Recording active · ${formatElapsed(st.elapsedMs)}`;
      if (metaEl) metaEl.textContent = `${st.eventCount} event(s) captured${st.truncated ? ' (limit reached — truncated)' : ''}`;
      startBtn?.classList.add('hidden');
      endBtn?.classList.remove('hidden');
      afterRow?.classList.add('hidden');
    } else if (st.hasLog) {
      if (statusEl) statusEl.textContent = st.recovered ? 'Recovered interrupted recording' : 'Recording saved';
      if (metaEl) metaEl.textContent = `${st.eventCount} event(s) · ${formatElapsed(st.elapsedMs)}${st.truncated ? ' (truncated)' : ''}`;
      startBtn?.classList.remove('hidden');
      endBtn?.classList.add('hidden');
      afterRow?.classList.remove('hidden');
      if (lastErrBtn) lastErrBtn.disabled = !st.hasLastError;
    } else {
      if (statusEl) statusEl.textContent = 'Ready to record';
      if (metaEl) metaEl.textContent = 'Captures sanitized JS & Android events locally (no external upload).';
      startBtn?.classList.remove('hidden');
      endBtn?.classList.add('hidden');
      afterRow?.classList.add('hidden');
    }
  }

  if (st.recording && !uiTimer) {
    uiTimer = setInterval(refreshRecUi, 1000);
  } else if (!st.recording && uiTimer) {
    clearInterval(uiTimer);
    uiTimer = null;
  }
}

export function openLogRecorderDialog() {
  const dlg = document.getElementById('auremLogRecorderModal');
  if (!dlg) return;
  dlg.classList.remove('hidden');
  refreshRecUi();
}

export function closeLogRecorderDialog() {
  document.getElementById('auremLogRecorderModal')?.classList.add('hidden');
}

export function mountAuremLogRecorder({ getSnapshot = () => ({}), toast = () => {} } = {}) {
  stateProvider = getSnapshot;
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;

  if (!globalHooksInstalled) {
    globalHooksInstalled = true;
    window.addEventListener('error', ev => {
      logEvent('ERROR', 'window', 'js_error', {
        errorCode: ev?.error?.name || 'Error',
        detail: `${ev?.message || 'Script error'} @ ${ev?.filename ? ev.filename.split('/').pop() : '?'}:${ev?.lineno || 0}`
      });
    });
    window.addEventListener('unhandledrejection', ev => {
      const r = ev?.reason;
      logEvent('ERROR', 'window', 'unhandled_rejection', {
        errorCode: r?.name || 'PromiseRejection',
        detail: r?.message || String(r || 'Unhandled rejection')
      });
    });
    window.auremLogEvent = logEvent;
    window.auremOpenLogRecorder = openLogRecorderDialog;
  }

  // Global unobtrusive red REC pill across all screens while recording
  if (!document.getElementById('auremRecPill')) {
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.id = 'auremRecPill';
    pill.className = 'aurem-rec-pill hidden';
    pill.setAttribute('aria-label', 'Recording diagnostics. Tap to manage or stop.');
    pill.innerHTML = `<span class="aurem-rec-dot" aria-hidden="true"></span><span class="rec-pill-text">REC 00:00</span>`;
    pill.addEventListener('click', openLogRecorderDialog);
    document.body.appendChild(pill);
  }

  // Permanent Log Recorder modal/sheet accessible from Settings & Diagnostics
  if (!document.getElementById('auremLogRecorderModal')) {
    const modal = document.createElement('div');
    modal.id = 'auremLogRecorderModal';
    modal.className = 'aurem-log-overlay hidden';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'AUREM Log Recorder');
    modal.innerHTML = `
      <div class="aurem-log-card" id="auremLogRecorderCard">
        <div class="aurem-log-head">
          <strong>AUREM LOG RECORDER</strong>
          <button type="button" id="auremLogCloseBtn" class="aurem-ai-icon-btn" aria-label="Close Log Recorder">✕</button>
        </div>
        <div id="auremLogStatusText" class="aurem-log-status">Ready to record</div>
        <div id="auremLogMetaText" class="mini" style="color:var(--muted);margin-bottom:12px;"></div>
        <div class="aurem-log-primary-row">
          <button type="button" id="auremLogStartBtn" class="action primary">START RECORDING</button>
          <button type="button" id="auremLogEndBtn" class="action danger hidden">END RECORDING</button>
        </div>
        <div id="auremLogAfterActions" class="aurem-log-after hidden">
          <button type="button" id="auremLogCopyAllBtn" class="action ghost compact-action">Copy Complete Log</button>
          <button type="button" id="auremLogShareBtn" class="action ghost compact-action">Share Log</button>
          <button type="button" id="auremLogCopyErrBtn" class="action ghost compact-action">Copy Last Error</button>
          <button type="button" id="auremLogClearBtn" class="action ghost compact-action">Clear Recording</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    modal.addEventListener('click', e => { if (e.target === modal) closeLogRecorderDialog(); });
    modal.querySelector('#auremLogCloseBtn')?.addEventListener('click', closeLogRecorderDialog);
    modal.querySelector('#auremLogStartBtn')?.addEventListener('click', () => {
      startLogRecording();
      toast('Diagnostic recording started.');
    });
    modal.querySelector('#auremLogEndBtn')?.addEventListener('click', () => {
      endLogRecording();
      toast('Diagnostic recording saved.');
    });
    modal.querySelector('#auremLogCopyAllBtn')?.addEventListener('click', () => copyCompleteLog(toast));
    modal.querySelector('#auremLogShareBtn')?.addEventListener('click', () => shareLog(toast));
    modal.querySelector('#auremLogCopyErrBtn')?.addEventListener('click', () => copyLastError(toast));
    modal.querySelector('#auremLogClearBtn')?.addEventListener('click', () => {
      clearLogRecording();
      toast('Diagnostic recording cleared.');
    });
  }

  refreshRecUi();
  return {
    open: openLogRecorderDialog,
    close: closeLogRecorderDialog,
    start: startLogRecording,
    end: endLogRecording,
    clear: clearLogRecording,
    refresh: refreshRecUi
  };
}
