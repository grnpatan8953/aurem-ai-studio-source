import test from 'node:test';
import assert from 'node:assert/strict';

import {
  redactLogText,
  createCorrId,
  startLogRecording,
  endLogRecording,
  clearLogRecording,
  isLogRecording,
  logEvent,
  withTimedOp,
  getFullLogText,
  getLastErrorText,
  getLogState
} from '../../main/assets/aurem_logger.js';
import { createAiController } from '../../main/assets/aurem_ai_controller.js';
import { runAuremSystemCheck } from '../../main/assets/aurem_ai_diagnostics.js';

test('aurem_logger redacts secrets, enforces end-recording stop, and tracks corrId', async () => {
  clearLogRecording();
  assert.equal(isLogRecording(), false);

  const redacted = redactLogText('Bearer xyz.abc.123 email=store@example.com api_key=AIzaSy12345678901234567890 data:image/png;base64,ABC123');
  assert.ok(!redacted.includes('xyz.abc.123'));
  assert.ok(!redacted.includes('store@example.com'));
  assert.ok(!redacted.includes('AIzaSy12345678901234567890'));
  assert.ok(!redacted.includes('ABC123'));
  assert.ok(redacted.includes('[REDACTED]'));
  assert.ok(redacted.includes('[DATA_URL_REDACTED]'));

  logEvent('INFO', 'test', 'ignored_before_start');
  assert.equal(getLogState().eventCount, 0);

  startLogRecording({ stockCount: 100, token: 'hidden_tok' });
  assert.equal(isLogRecording(), true);
  const cid = createCorrId('ai');
  assert.ok(cid.startsWith('ai_'));

  logEvent('INFO', 'ai_ui', 'submit', { corrId: cid, result: 'ok', detail: 'check focus' });
  await withTimedOp('test', 'timed_ok', async () => ({ ok: true, message: 'done' }), cid);
  logEvent('ERROR', 'gateway', 'http_400', { corrId: cid, errorCode: 'HTTP_400', detail: 'Bad request' });

  const errText = getLastErrorText();
  assert.ok(errText.includes('HTTP_400'));
  assert.ok(errText.includes(`corr=${cid}`));

  endLogRecording();
  assert.equal(isLogRecording(), false);
  const countAfterEnd = getLogState().eventCount;
  logEvent('INFO', 'test', 'ignored_after_end');
  assert.equal(getLogState().eventCount, countAfterEnd);

  const full = getFullLogText();
  assert.ok(!full.includes('hidden_tok'));
  assert.ok(full.includes('session_started'));
  assert.ok(full.includes('session_ended'));

  clearLogRecording();
  assert.equal(getLogState().hasLog, false);
});

test('aurem_ai_controller propagates corrId, logs skipped dependent steps, and flags clarification', async () => {
  const logs = [];
  const ctrl = createAiController({
    onLog: (lvl, mod, op, meta) => logs.push({ lvl, mod, op, meta }),
    handlers: {
      check_focus: async () => ({ ok: false, errorCode: 'FOCUS_MISSING', message: 'No FOCUS imported.' }),
      open_notebook: async () => ({ ok: true, message: 'Opened Notebook' }),
      clarify: async args => ({ ok: true, pendingClarification: { kind: 'clarify' }, message: args.question })
    }
  });

  const failed = await ctrl.executePlan({
    steps: [
      { action: 'check_focus', args: {} },
      { action: 'open_notebook', args: {} }
    ]
  }, { corrId: 'corr_42', skipConfirm: true });

  assert.equal(failed.ok, false);
  assert.equal(failed.corrId, 'corr_42');
  assert.ok(logs.some(l => l.op === 'step_check_focus' && l.meta.result === 'failed' && l.meta.corrId === 'corr_42'));
  assert.ok(logs.some(l => l.op === 'dependent_steps' && l.meta.result === 'skipped' && l.meta.corrId === 'corr_42'));

  const clarifyRes = await ctrl.executePlan({
    steps: [{ action: 'clarify', args: { question: 'Which pack size?' } }]
  }, { corrId: 'corr_43', skipConfirm: true });
  assert.equal(clarifyRes.ok, true);
  assert.equal(clarifyRes.needsClarification, true);
});

test('runAuremSystemCheck executes non-destructively and reports honest statuses', async () => {
  const prevWin = globalThis.window;
  globalThis.window = {
    auremAddBulkCoreBoards: async () => ({ added: 0, updated: 0 })
  };
  try {
    const out = await runAuremSystemCheck({
      cloudConsent: false,
      getDatasetStatus: async () => ({
        stockLoaded: true,
        stockCount: 512,
        coreFocusLoaded: true,
        coreFocusCount: 40,
        nonCoreFocusLoaded: false,
        nonCoreFocusCount: 0,
        permanentLoaded: true,
        permanentCount: 15
      }),
      getOfferSummary: async () => ({
        loadError: '',
        datasets: {
          stockLoaded: true,
          stockCount: 512,
          coreFocusLoaded: true,
          coreFocusCount: 40,
          nonCoreFocusLoaded: false,
          nonCoreFocusCount: 0,
          permanentLoaded: true,
          permanentCount: 15
        }
      })
    });
    assert.ok(out.results.length >= 12);
    const byName = Object.fromEntries(out.results.map(r => [r.name, r.status]));
    assert.equal(byName['Stock Report'], 'PASS');
    assert.equal(byName['CORE FOCUS'], 'PASS');
    assert.equal(byName['NON-CORE FOCUS'], 'UNAVAILABLE');
    assert.equal(byName['PERMANENT Offers'], 'PASS');
    assert.equal(byName['Local Planner'], 'PASS');
    assert.equal(byName['Action Controller'], 'PASS');
    assert.equal(byName['Board Preparation'], 'PASS');
    assert.equal(byName['Wake-Word Engine'], 'UNAVAILABLE');
  } finally {
    globalThis.window = prevWin;
  }
});
