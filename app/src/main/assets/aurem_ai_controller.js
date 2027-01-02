/* ============================================================================
 * AUREM AI — Secure Allowlisted Operation Controller
 * ----------------------------------------------------------------------------
 * Executes ONLY validated plans from aurem_ai_planner.js by delegating to
 * existing AUREM engines via injected handlers.
 * - Treats every plan as an untrusted suggestion.
 * - Confirms print / replace / destructive actions before running.
 * - Stops dependent steps on failure and reports honest partial completion.
 * - Never executes eval / arbitrary JS / shell / external URLs.
 * ============================================================================ */

import {
  validateAiPlan,
  createDuplicateGuard,
  createAiContext
} from './aurem_ai_planner.js';

export function createAiController({ handlers = {}, confirmAction = null, onLog = null } = {}) {
  let context = createAiContext();
  const dupGuard = createDuplicateGuard(3500);

  function emitLog(level, op, corrId, durationMs, result, errorCode, detail) {
    if (typeof onLog === 'function') {
      try { onLog(level, 'ai_controller', op, { corrId, durationMs, result, errorCode, detail }); } catch (_) {}
    } else if (typeof window !== 'undefined' && typeof window.auremLogEvent === 'function') {
      try { window.auremLogEvent(level, 'ai_controller', op, { corrId, durationMs, result, errorCode, detail }); } catch (_) {}
    }
  }

  function getContext() {
    return { ...context };
  }

  function resetContext() {
    context = createAiContext();
    dupGuard.reset();
  }

  function updateContext(patch = {}) {
    context = { ...context, ...patch };
  }

  async function executePlan(rawPlan, { nowMs = Date.now(), skipConfirm = false, corrId = '' } = {}) {
    const validated = validateAiPlan(rawPlan);
    if (!validated.ok) {
      emitLog('ERROR', 'validate_plan', corrId, 0, 'rejected', 'INVALID_PLAN', validated.error || 'Plan rejected');
      return {
        ok: false,
        partial: false,
        corrId,
        summary: validated.error || 'Plan rejected by safety validator.',
        stepResults: [],
        cards: [],
        context: getContext()
      };
    }

    if (dupGuard.shouldBlock(validated, nowMs)) {
      emitLog('WARN', 'duplicate_guard', corrId, 0, 'blocked', 'DUPLICATE', 'Duplicate mutating plan skipped');
      return {
        ok: false,
        duplicateBlocked: true,
        partial: false,
        corrId,
        summary: 'Same action just ran a moment ago — skipped to prevent duplicates.',
        stepResults: [],
        cards: [],
        context: getContext()
      };
    }

    const stepResults = [];
    const cards = [];
    let failed = false;
    let needsClarification = false;

    for (let i = 0; i < validated.steps.length; i++) {
      const step = validated.steps[i];
      const stepStart = Date.now();
      emitLog('INFO', `step_${step.action}`, corrId, -1, 'start', '', `step=${i + 1}/${validated.steps.length}`);

      // Confirmation gate for destructive / print / replace operations
      if (step.requiresConfirm && !skipConfirm && typeof confirmAction === 'function') {
        const okToProceed = await confirmAction(step);
        if (!okToProceed) {
          emitLog('INFO', `step_${step.action}`, corrId, Date.now() - stepStart, 'cancelled', '', 'User declined confirmation');
          stepResults.push({
            index: i,
            action: step.action,
            ok: false,
            cancelled: true,
            message: `Cancelled "${step.label}".`
          });
          failed = true;
          break;
        }
      }

      const fn = handlers[step.action];
      if (typeof fn !== 'function') {
        emitLog('ERROR', `step_${step.action}`, corrId, Date.now() - stepStart, 'missing_handler', 'NO_HANDLER', step.action);
        stepResults.push({
          index: i,
          action: step.action,
          ok: false,
          message: `Action "${step.action}" is not available in this context.`
        });
        failed = true;
        break;
      }

      try {
        const out = await fn(step.args, getContext());
        if (!out || out.ok === false) {
          const msg = out?.message || `Could not complete "${step.label}".`;
          emitLog('ERROR', `step_${step.action}`, corrId, Date.now() - stepStart, 'failed', out?.errorCode || 'STEP_FAILED', msg);
          stepResults.push({
            index: i,
            action: step.action,
            ok: false,
            message: msg
          });
          if (out?.contextPatch) updateContext(out.contextPatch);
          if (out?.card) cards.push(out.card);
          failed = true;
          // Stop dependent steps immediately on failure
          if (i + 1 < validated.steps.length) {
            emitLog('INFO', 'dependent_steps', corrId, -1, 'skipped', '', `skipped=${validated.steps.length - i - 1}`);
          }
          break;
        }
        emitLog('INFO', `step_${step.action}`, corrId, Date.now() - stepStart, 'ok', '', out.message || step.label);
        stepResults.push({
          index: i,
          action: step.action,
          ok: true,
          message: out.message || `Completed ${step.label}.`,
          data: out.data || null
        });
        if (out.pendingClarification || step.action === 'clarify') needsClarification = true;
        updateContext({
          lastAction: step.action,
          lastResultSummary: out.message || '',
          pendingClarification: out.pendingClarification || null,
          ...(out.contextPatch || {})
        });
        if (out.card) cards.push(out.card);
      } catch (err) {
        const errMsg = err?.message || `Error during "${step.label}".`;
        emitLog('ERROR', `step_${step.action}`, corrId, Date.now() - stepStart, 'exception', err?.name || 'Error', errMsg);
        stepResults.push({
          index: i,
          action: step.action,
          ok: false,
          message: errMsg
        });
        failed = true;
        break;
      }
    }

    const okCount = stepResults.filter(r => r.ok).length;
    const partial = failed && okCount > 0;
    const summary = failed
      ? (partial
          ? `Completed ${okCount} of ${validated.steps.length} steps. Stopped: ${stepResults[stepResults.length - 1]?.message || 'error'}`
          : (stepResults[stepResults.length - 1]?.message || 'Action could not be completed.'))
      : (stepResults.length === 1
          ? stepResults[0].message
          : stepResults.map(r => r.message).filter(Boolean).join(' • '));

    return {
      ok: !failed,
      partial,
      needsClarification,
      corrId,
      source: validated.source,
      summary,
      stepResults,
      cards,
      context: getContext()
    };
  }

  return {
    executePlan,
    getContext,
    resetContext,
    updateContext
  };
}
