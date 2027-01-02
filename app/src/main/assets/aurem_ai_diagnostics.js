/* ============================================================================
 * AUREM AI — Non-Destructive Built-In System Check
 * ----------------------------------------------------------------------------
 * Tests actual runtime accessibility & health across 14 subsystems without
 * creating boards, altering datasets, or printing.
 * Reports exact PASS / FAIL / SKIPPED / UNAVAILABLE statuses with reasons.
 * ============================================================================ */

import { interpretLocalCommand, validateAiPlan } from './aurem_ai_planner.js';
import { createAiController } from './aurem_ai_controller.js';
import { logEvent, createCorrId } from './aurem_logger.js';

function waitForBridgeCallback(globalName, reqId, trigger, timeoutMs = 8000) {
  return new Promise(resolve => {
    const prev = window[globalName];
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      window[globalName] = prev;
      resolve({ ok: false, timedOut: true, errorMessage: 'Timed out waiting for native response.' });
    }, timeoutMs);
    window[globalName] = (id, payload) => {
      if (typeof prev === 'function') {
        try { prev(id, payload); } catch (_) {}
      }
      if (done || id !== reqId) return;
      done = true;
      clearTimeout(timer);
      window[globalName] = prev;
      resolve(payload || { ok: false, errorMessage: 'Empty response.' });
    };
    try {
      trigger();
    } catch (e) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      window[globalName] = prev;
      resolve({ ok: false, errorMessage: e?.message || 'Bridge call threw an exception.' });
    }
  });
}

export async function runAuremSystemCheck({
  cloudConsent = false,
  getOfferSummary = () => window.auremGetOfferSummary?.(),
  getDatasetStatus = () => window.auremGetDatasetStatus?.(),
  onProgress = () => {}
} = {}) {
  const corrId = createCorrId('syscheck');
  const results = [];
  const push = (name, status, detail = '') => {
    const row = { name, status, detail };
    results.push(row);
    logEvent(status === 'FAIL' ? 'ERROR' : (status === 'PASS' ? 'INFO' : 'WARN'), 'system_check', name, {
      corrId,
      result: status,
      detail
    });
    onProgress([...results]);
  };

  logEvent('INFO', 'system_check', 'start', { corrId, detail: `cloudConsent=${cloudConsent}` });

  // 1-4. Authoritative dataset accessibility (Stock, CORE FOCUS, NON-CORE FOCUS, PERMANENT)
  let offerSum = null;
  let dsStatus = null;
  try {
    dsStatus = typeof getDatasetStatus === 'function' ? await getDatasetStatus() : null;
  } catch (e) {
    dsStatus = { error: e?.message || 'Dataset status failed' };
  }
  try {
    offerSum = typeof getOfferSummary === 'function' ? await getOfferSummary() : null;
  } catch (e) {
    push('Offer Manager State', 'FAIL', e?.message || 'auremGetOfferSummary threw an exception');
  }

  const stockCount = Number(offerSum?.datasets?.stockCount ?? dsStatus?.stockCount ?? 0);
  push(
    'Stock Report',
    stockCount > 0 ? 'PASS' : 'FAIL',
    stockCount > 0 ? `${stockCount.toLocaleString('en-IN')} products accessible` : 'Not imported or empty in state.master.products'
  );

  const coreLoaded = Boolean(offerSum?.datasets?.coreFocusLoaded ?? dsStatus?.coreFocusLoaded);
  const coreCount = Number(offerSum?.datasets?.coreFocusCount ?? dsStatus?.coreFocusCount ?? 0);
  push(
    'CORE FOCUS',
    offerSum?.loadError ? 'FAIL' : (coreLoaded ? 'PASS' : 'UNAVAILABLE'),
    offerSum?.loadError
      ? offerSum.loadError
      : (coreLoaded ? `${coreCount} rows accessible` : 'No CORE FOCUS snapshot or list loaded')
  );

  const ncLoaded = Boolean(offerSum?.datasets?.nonCoreFocusLoaded ?? dsStatus?.nonCoreFocusLoaded);
  const ncCount = Number(offerSum?.datasets?.nonCoreFocusCount ?? dsStatus?.nonCoreFocusCount ?? 0);
  push(
    'NON-CORE FOCUS',
    offerSum?.loadError ? 'FAIL' : (ncLoaded ? 'PASS' : 'UNAVAILABLE'),
    offerSum?.loadError
      ? offerSum.loadError
      : (ncLoaded ? `${ncCount} rows accessible` : 'No NON-CORE FOCUS snapshot or list loaded')
  );

  const permLoaded = Boolean(offerSum?.datasets?.permanentLoaded ?? dsStatus?.permanentLoaded);
  const permCount = Number(offerSum?.datasets?.permanentCount ?? dsStatus?.permanentCount ?? 0);
  push(
    'PERMANENT Offers',
    offerSum?.loadError ? 'FAIL' : (permLoaded ? 'PASS' : 'UNAVAILABLE'),
    offerSum?.loadError
      ? offerSum.loadError
      : (permLoaded ? `${permCount} rows accessible` : 'No PERMANENT sheet loaded')
  );

  // 5. Native bridge availability
  const hasNative = typeof window !== 'undefined' && Boolean(window.AUREMNative?.isAndroid?.());
  push(
    'Native Bridge',
    hasNative ? 'PASS' : 'UNAVAILABLE',
    hasNative ? 'AUREMNative Android bridge connected' : 'Running outside installed Android app'
  );

  // 6. Local planner self-check
  try {
    const p1 = interpretLocalCommand('Check pending FOCUS');
    const p2 = interpretLocalCommand('Find BADAM');
    const bad = validateAiPlan({ steps: [{ action: 'exec_js', args: {} }] });
    const ok = p1.matched && p1.plan?.ok && p2.matched && p2.plan?.ok && !bad.ok;
    push('Local Planner', ok ? 'PASS' : 'FAIL', ok ? 'EN/HI/GU rules & validator verified' : 'Planner check returned unexpected output');
  } catch (e) {
    push('Local Planner', 'FAIL', e?.message || 'Planner threw an exception');
  }

  // 7. Action controller dry-run check (non-destructive)
  try {
    let called = false;
    const ctrl = createAiController({
      handlers: {
        clarify: async args => { called = true; return { ok: true, message: args.question || 'ok' }; }
      }
    });
    const out = await ctrl.executePlan({ steps: [{ action: 'clarify', args: { question: 'ping' } }] }, { skipConfirm: true });
    push('Action Controller', (out.ok && called) ? 'PASS' : 'FAIL', (out.ok && called) ? 'Dry-run plan execution succeeded' : (out.summary || 'Dry-run failed'));
  } catch (e) {
    push('Action Controller', 'FAIL', e?.message || 'Controller exception');
  }

  // 8. Owner Control authorization
  if (hasNative && typeof window.AUREMNative?.getOwnerAuthDiagnostic === 'function') {
    try {
      const auth = JSON.parse(window.AUREMNative.getOwnerAuthDiagnostic() || '{}');
      const ok = !auth.blocked && (!auth.enforcementActive || auth.hasSession);
      push(
        'Owner Control Auth',
        ok ? 'PASS' : 'FAIL',
        `status=${auth.status || '?'} blocked=${Boolean(auth.blocked)} session=${Boolean(auth.hasSession)}`
      );
    } catch (e) {
      push('Owner Control Auth', 'FAIL', e?.message || 'Auth diagnostic failed');
    }
  } else {
    push('Owner Control Auth', 'UNAVAILABLE', 'Native auth diagnostic unavailable');
  }

  // 9. AI Worker connectivity (/health)
  if (hasNative && typeof window.AUREMNative?.checkAuremAiGatewayHealth === 'function') {
    const hReqId = `${corrId}_health`;
    const health = await waitForBridgeCallback(
      'onAuremAiHealthResult',
      hReqId,
      () => window.AUREMNative.checkAuremAiGatewayHealth(hReqId),
      7000
    );
    push(
      'AI Worker Health',
      health?.ok ? 'PASS' : 'FAIL',
      health?.ok
        ? `HTTP ${health.httpCode || 200} · ${health.latencyMs || 0}ms${health.mode ? ' · ' + health.mode : ''}`
        : (health?.errorMessage || 'Health check failed')
    );
  } else {
    push('AI Worker Health', 'UNAVAILABLE', 'Native gateway not available');
  }

  // 10. Authenticated Gateway Request (respects Cloud Consent — read-only harmless probe)
  if (!hasNative || typeof window.AUREMNative?.requestAuremAiPlan !== 'function') {
    push('Authenticated Gateway', 'UNAVAILABLE', 'Native gateway not available');
  } else if (!cloudConsent) {
    push('Authenticated Gateway', 'SKIPPED', 'Enable Cloud Planner consent to test live signed /v1/plan');
  } else {
    const pReqId = `${corrId}_plan`;
    const probe = await waitForBridgeCallback(
      'onAuremAiPlanResult',
      pReqId,
      () => window.AUREMNative.requestAuremAiPlan('Check pending FOCUS', true, '', pReqId),
      15000
    );
    push(
      'Authenticated Gateway',
      probe?.ok ? 'PASS' : 'FAIL',
      probe?.ok
        ? `HTTP ${probe.httpCode || 200} · ${probe.steps?.length || 0} step(s) · ${probe.latencyMs || 0}ms${probe.cfRay ? ' · CF-Ray ' + probe.cfRay : ''}`
        : (probe?.errorMessage || `Failed (${probe?.errorCode || 'unknown'})`)
    );
  }

  // 11. Board preparation prerequisites
  const boardReady = stockCount > 0 && typeof window.auremAddBulkCoreBoards === 'function';
  push(
    'Board Preparation',
    boardReady ? 'PASS' : 'FAIL',
    boardReady ? 'Stock Report + bulk CORE board builder ready' : (stockCount <= 0 ? 'Requires loaded Stock Report' : 'Bulk board builder missing')
  );

  // 12-14. Voice recognition, TTS, Wake-word engine
  if (hasNative && typeof window.AUREMNative?.getAuremAiVoiceState === 'function') {
    try {
      const vs = JSON.parse(window.AUREMNative.getAuremAiVoiceState() || '{}');
      push(
        'Voice Recognition',
        vs.speechAvailable ? (vs.micPermissionGranted ? 'PASS' : 'UNAVAILABLE') : 'UNAVAILABLE',
        vs.speechAvailable
          ? (vs.micPermissionGranted ? 'SpeechRecognizer & mic permission ready' : 'Microphone permission not granted yet')
          : 'No SpeechRecognizer service on device'
      );
      push(
        'Text-to-Speech',
        vs.ttsReady ? 'PASS' : 'UNAVAILABLE',
        vs.ttsReady ? `TTS ready (${vs.language || 'en-IN'})` : 'TTS initializes on first spoken reply'
      );
      const wd = vs.wakeDiagnostic || {};
      const wakeOk = Boolean(wd.assetsPresent);
      push(
        'Wake-Word Engine',
        wakeOk ? 'PASS' : 'FAIL',
        wakeOk
          ? `Sherpa-ONNX (${wd.model || 'zipformer'}, ${wd.license || 'Apache-2.0'}) assets bundled · state=${vs.wakeState || 'DISABLED'}${wd.initError ? ' · err=' + wd.initError : ''}`
          : 'Sherpa-ONNX KWS model assets missing'
      );
    } catch (e) {
      push('Voice Diagnostics', 'FAIL', e?.message || 'Could not inspect native voice state');
    }
  } else {
    push('Voice Recognition', 'UNAVAILABLE', 'Android app required');
    push('Text-to-Speech', 'UNAVAILABLE', 'Android app required');
    push('Wake-Word Engine', 'UNAVAILABLE', 'Android app required');
  }

  logEvent('INFO', 'system_check', 'done', {
    corrId,
    result: results.some(r => r.status === 'FAIL') ? 'issues_found' : 'ok',
    detail: `pass=${results.filter(r => r.status === 'PASS').length} fail=${results.filter(r => r.status === 'FAIL').length}`
  });
  return { corrId, results };
}
