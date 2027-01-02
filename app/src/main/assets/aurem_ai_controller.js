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

export function createAiController({ handlers = {}, confirmAction = null } = {}) {
  let context = createAiContext();
  const dupGuard = createDuplicateGuard(3500);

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

  async function executePlan(rawPlan, { nowMs = Date.now(), skipConfirm = false } = {}) {
    const validated = validateAiPlan(rawPlan);
    if (!validated.ok) {
      return {
        ok: false,
        partial: false,
        summary: validated.error || 'Plan rejected by safety validator.',
        stepResults: [],
        cards: [],
        context: getContext()
      };
    }

    if (dupGuard.shouldBlock(validated, nowMs)) {
      return {
        ok: false,
        duplicateBlocked: true,
        partial: false,
        summary: 'Same action just ran a moment ago — skipped to prevent duplicates.',
        stepResults: [],
        cards: [],
        context: getContext()
      };
    }

    const stepResults = [];
    const cards = [];
    let failed = false;

    for (let i = 0; i < validated.steps.length; i++) {
      const step = validated.steps[i];

      // Confirmation gate for destructive / print / replace operations
      if (step.requiresConfirm && !skipConfirm && typeof confirmAction === 'function') {
        const okToProceed = await confirmAction(step);
        if (!okToProceed) {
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
          break;
        }
        stepResults.push({
          index: i,
          action: step.action,
          ok: true,
          message: out.message || `Completed ${step.label}.`,
          data: out.data || null
        });
        updateContext({
          lastAction: step.action,
          lastResultSummary: out.message || '',
          pendingClarification: out.pendingClarification || null,
          ...(out.contextPatch || {})
        });
        if (out.card) cards.push(out.card);
      } catch (err) {
        stepResults.push({
          index: i,
          action: step.action,
          ok: false,
          message: err?.message || `Error during "${step.label}".`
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
