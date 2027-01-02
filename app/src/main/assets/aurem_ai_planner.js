/* ============================================================================
 * AUREM AI — Pure Local-First Planner, Context Engine & Strict Plan Validator
 * ----------------------------------------------------------------------------
 * Zero DOM dependencies (fully testable in Node.js).
 * - Handles common, offline, contextual, and EN/HI/GU commands locally first.
 * - Strictly validates untrusted Cloudflare Worker /v1/plan responses against
 *   the 11 allowlisted actions and max 5 steps.
 * - Builds tiny non-sensitive context hints (never Stock/costs/keys).
 * ============================================================================ */

export const AI_ALLOWED_ACTIONS = Object.freeze([
  'search_stock',
  'check_focus',
  'check_permanent',
  'check_below_cost',
  'compare_transition',
  'prepare_boards',
  'open_notebook',
  'prepare_print',
  'export_report',
  'open_section',
  'clarify'
]);

const ALLOWED_ACTION_SET = new Set(AI_ALLOWED_ACTIONS);

export const AI_MAX_STEPS = 5;
export const AI_MAX_COMMAND_LENGTH = 500;

const ALLOWED_SECTIONS = new Set([
  'core', 'core_scan', 'core_boards',
  'noncore', 'noncore_scan', 'noncore_boards', 'loose', 'notebook',
  'import', 'stock', 'audit',
  'offers', 'focus', 'permanent', 'transition',
  'vkf9', 'below_cost', 'history'
]);

const ALLOWED_BOARD_SIZES = new Set(['1/20', '1/9', '1/8', '1/4', '1/3', '1/2', '1/1']);
const ALLOWED_REPORT_TYPES = new Set(['focus', 'permanent', 'below_cost', 'transition', 'product_memory']);

const CONFIRM_REQUIRED_ACTIONS = new Set(['prepare_print']);

const WORD_NUMS = {
  one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  ek: 1, do: 2, teen: 3, char: 4, paanch: 5
};

export function createAiContext() {
  return {
    activeMode: 'core',
    lastAction: '',
    lastSection: '',
    lastQuery: '',
    lastProductCodes: [],
    lastCandidates: [],
    lastBoardSize: '',
    lastCopies: 1,
    pendingClarification: null,
    lastResultSummary: '',
    hasSelection: false,
    selectedCount: 0,
    focusFilter: ''
  };
}

/**
 * Tiny non-sensitive hint allowed to accompany consented POST /v1/plan calls.
 * NEVER includes Stock Reports, product lists, costs, prices, or credentials.
 */
export function buildSafeContextHint(ctx = {}) {
  return {
    activeMode: String(ctx?.activeMode || 'core').slice(0, 32),
    lastAction: String(ctx?.lastAction || '').slice(0, 32),
    lastSection: String(ctx?.lastSection || '').slice(0, 32),
    hasSelection: Boolean(ctx?.hasSelection),
    selectedCount: Math.max(0, Math.min(9999, Math.trunc(Number(ctx?.selectedCount) || 0)))
  };
}

export function normalizeCommandText(raw) {
  return String(raw ?? '')
    .replace(/\u00A0/g, ' ')
    .replace(/[“”"'`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, AI_MAX_COMMAND_LENGTH);
}

function parseBoardSizeToken(text) {
  const s = String(text || '');
  const mFrac = s.match(/\b1\s*\/\s*(20|9|8|4|3|2|1)\b/i);
  if (mFrac) {
    const d = mFrac[1];
    // Preserve CORE/NON-CORE convention: user-facing "1/9" maps to canonical "1/9"
    return `1/${d}`;
  }
  if (/\b(?:full\s*a4|a4\s*full|full\s*page|1\/1)\b/i.test(s)) return '1/1';
  const mSizeWord = s.match(/\b(?:size|to|make)\s+(20|9|8|4|3|2|1)\b/i);
  if (mSizeWord) return `1/${mSizeWord[1]}`;
  return '';
}

function parseCopiesToken(text) {
  const s = String(text || '');
  // "1/9 x 2", "x3", "2 copies", "make two more", "3 boards"
  const mx = s.match(/\bx\s*(\d{1,3})\b/i);
  if (mx) {
    const n = Number(mx[1]);
    if (n >= 1 && n <= 300) return n;
  }
  const mc = s.match(/\b(\d{1,3})\s*(?:copies|copy|boards?|pcs?)\b/i);
  if (mc) {
    const n = Number(mc[1]);
    if (n >= 1 && n <= 300) return n;
  }
  const mw = s.match(/\b(?:make\s+|add\s+|prepare\s+)(one|two|three|four|five|six|seven|eight|nine|ten|ek|do|teen|char|paanch)\s*(?:more|copies|copy|boards?)?\b/i);
  if (mw) {
    return WORD_NUMS[mw[1].toLowerCase()] || null;
  }
  return null;
}

function sanitizeSection(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (ALLOWED_SECTIONS.has(s)) return s;
  if (s === 'offer_manager' || s === 'offers_manager') return 'offers';
  if (s === 'loose_boards' || s === 'loose_grocery') return 'loose';
  if (s === 'notebook_boards') return 'notebook';
  if (s === 'below_cost_checker' || s === 'bcc') return 'below_cost';
  if (s === 'focus_transition' || s === 'transitions') return 'transition';
  if (s === 'permanent_offers') return 'permanent';
  if (s === 'core_focus' || s === 'noncore_focus') return 'focus';
  if (s === 'mall_audit') return 'audit';
  if (s === 'file_to_boards' || s === 'import_data') return 'import';
  if (s === 'vkf9_manager') return 'vkf9';
  return '';
}

function sanitizeReportType(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (ALLOWED_REPORT_TYPES.has(s)) return s;
  if (s.includes('below')) return 'below_cost';
  if (s.includes('perm')) return 'permanent';
  if (s.includes('trans')) return 'transition';
  if (s.includes('focus')) return 'focus';
  if (s.includes('memory')) return 'product_memory';
  return '';
}

/**
 * Strictly validates and normalizes an untrusted plan (from Worker or local parser).
 * Rejects unknown actions, invalid argument shapes, and caps step count at 5.
 */
export function validateAiPlan(rawPlan) {
  if (!rawPlan || typeof rawPlan !== 'object') {
    return { ok: false, error: 'Invalid AI plan object.', steps: [] };
  }
  const rawSteps = Array.isArray(rawPlan.steps) ? rawPlan.steps : [];
  if (rawSteps.length === 0) {
    const q = String(rawPlan.question || '').trim().slice(0, 240);
    if (q) {
      return {
        ok: true,
        source: rawPlan.source || 'cloud',
        question: q,
        steps: [{ action: 'clarify', args: { question: q }, label: 'Clarify request', requiresConfirm: false }]
      };
    }
    return { ok: false, error: 'AI plan contains no actions.', steps: [] };
  }
  if (rawSteps.length > AI_MAX_STEPS) {
    return { ok: false, error: `AI plan exceeds maximum ${AI_MAX_STEPS} steps.`, steps: [] };
  }

  const steps = [];
  for (let i = 0; i < rawSteps.length; i++) {
    const s = rawSteps[i];
    if (!s || typeof s !== 'object') {
      return { ok: false, error: `Step ${i + 1} is malformed.`, steps: [] };
    }
    const action = String(s.action || '').trim().toLowerCase();
    if (!ALLOWED_ACTION_SET.has(action)) {
      return { ok: false, error: `Unsupported action "${action}" blocked.`, steps: [] };
    }
    const a = (s.args && typeof s.args === 'object' && !Array.isArray(s.args)) ? s.args : {};
    const validatedArgs = validateActionArgs(action, a);
    if (!validatedArgs.ok) {
      return { ok: false, error: validatedArgs.error, steps: [] };
    }
    const requiresConfirm = Boolean(s.requiresConfirm) || CONFIRM_REQUIRED_ACTIONS.has(action) || validatedArgs.args.mode === 'replace';
    steps.push({
      action,
      args: validatedArgs.args,
      label: String(s.label || action.replace(/_/g, ' ')).trim().slice(0, 100),
      requiresConfirm
    });
  }

  return {
    ok: true,
    source: rawPlan.source || 'cloud',
    question: String(rawPlan.question || '').trim().slice(0, 240),
    steps
  };
}

function validateActionArgs(action, args) {
  switch (action) {
    case 'search_stock': {
      const query = String(args.query || '').trim().slice(0, 80);
      if (!query) return { ok: false, error: 'search_stock requires a product name or code.' };
      return { ok: true, args: { query } };
    }
    case 'check_focus': {
      const filter = ['pending', 'not_updated', 'updated', 'changed', 'all', 'review'].includes(String(args.filter || '').toLowerCase())
        ? String(args.filter).toLowerCase()
        : 'pending';
      const scope = ['core', 'noncore', 'all'].includes(String(args.scope || '').toLowerCase())
        ? String(args.scope).toLowerCase()
        : 'all';
      const period = String(args.period || '').trim().slice(0, 32);
      return { ok: true, args: { filter, scope, ...(period ? { period } : {}) } };
    }
    case 'check_permanent': {
      const filter = ['not_updated', 'updated', 'below_cost', 'all'].includes(String(args.filter || '').toLowerCase())
        ? String(args.filter).toLowerCase()
        : 'not_updated';
      return { ok: true, args: { filter } };
    }
    case 'check_below_cost': {
      const scope = ['all', 'exceeded', 'hide_zero', 'positive_only'].includes(String(args.scope || '').toLowerCase())
        ? String(args.scope).toLowerCase()
        : 'exceeded';
      return { ok: true, args: { scope } };
    }
    case 'compare_transition': {
      const scope = ['core', 'noncore', 'active'].includes(String(args.scope || '').toLowerCase())
        ? String(args.scope).toLowerCase()
        : 'active';
      const filter = ['prepare', 'changed', 'price_changed', 'remove', 'keep', 'all'].includes(String(args.filter || '').toLowerCase())
        ? String(args.filter).toLowerCase()
        : 'prepare';
      return { ok: true, args: { scope, filter } };
    }
    case 'prepare_boards': {
      const sizeRaw = String(args.size || '').trim();
      const size = sizeRaw ? (ALLOWED_BOARD_SIZES.has(sizeRaw) ? sizeRaw : parseBoardSizeToken(sizeRaw)) : '';
      if (sizeRaw && !size) return { ok: false, error: `Unsupported board size "${sizeRaw}".` };
      let copies = null;
      if (args.copies !== undefined && args.copies !== null && args.copies !== '') {
        const c = Number(args.copies);
        if (!Number.isInteger(c) || c < 1 || c > 300) {
          return { ok: false, error: `Invalid copies "${args.copies}" (must be 1-300).` };
        }
        copies = c;
      }
      let deltaCopies = null;
      if (args.deltaCopies !== undefined && args.deltaCopies !== null) {
        const dc = Number(args.deltaCopies);
        if (!Number.isInteger(dc) || dc < 1 || dc > 50) {
          return { ok: false, error: `Invalid extra copy count "${args.deltaCopies}".` };
        }
        deltaCopies = dc;
      }
      const mode = args.mode === 'replace' ? 'replace' : 'merge';
      const source = ['from_last', 'focus_changed', 'selected', 'active'].includes(String(args.source || '').toLowerCase())
        ? String(args.source).toLowerCase()
        : 'active';
      const selectAll = Boolean(args.selectAll);
      const codes = Array.isArray(args.codes)
        ? args.codes.map(c => String(c || '').trim()).filter(c => /^\d{1,18}$/.test(c)).slice(0, 100)
        : [];
      return {
        ok: true,
        args: {
          ...(size ? { size } : {}),
          ...(copies !== null ? { copies } : {}),
          ...(deltaCopies !== null ? { deltaCopies } : {}),
          mode,
          source,
          ...(selectAll ? { selectAll: true } : {}),
          ...(codes.length ? { codes } : {})
        }
      };
    }
    case 'open_notebook': {
      return { ok: true, args: {} };
    }
    case 'prepare_print': {
      const target = ['preview', 'spooler', 'core', 'noncore'].includes(String(args.target || '').toLowerCase())
        ? String(args.target).toLowerCase()
        : 'preview';
      return { ok: true, args: { target } };
    }
    case 'export_report': {
      const report = sanitizeReportType(args.report || args.type || '');
      if (!report) return { ok: false, error: 'Specify which report to export (focus, permanent, below_cost, transition).' };
      return { ok: true, args: { report } };
    }
    case 'open_section': {
      const section = sanitizeSection(args.section || args.target || '');
      if (!section) return { ok: false, error: `Unsupported app section "${args.section || ''}".` };
      return { ok: true, args: { section } };
    }
    case 'clarify': {
      const question = String(args.question || 'Could you clarify which product or action you want?').trim().slice(0, 240);
      return { ok: true, args: { question } };
    }
    default:
      return { ok: false, error: `Action "${action}" is not allowed.` };
  }
}

/**
 * Local-first deterministic command interpreter.
 * Supports English, Hinglish/Hindi, and Gujarati common store commands,
 * plus conversational follow-ups and multi-step chains.
 * Returns { matched: true, plan } when handled locally, or { matched: false }
 * when the Cloud Worker planner can be consulted (if consented + online).
 */
export function interpretLocalCommand(rawCommand, context = {}) {
  const cmd = normalizeCommandText(rawCommand);
  if (!cmd) {
    return { matched: true, plan: validateAiPlan({ source: 'local', question: 'Type or speak a command to begin.' }) };
  }
  const lower = cmd.toLowerCase();

  // 1. Follow-up resolution for pending clarification (e.g. user said "Find BADAM", AI asked which pack -> user says "500g")
  if (context?.pendingClarification?.kind === 'stock_disambiguation' && context.lastQuery) {
    const looksLikeVariant = /\b\d+(?:\.\d+)?\s*(?:g|gm|gms|kg|ml|l|lt|ltr|pcs?|pack)\b/i.test(lower)
      || (cmd.split(/\s+/).length <= 3 && !/\b(check|open|show|export|print|find|search|compare|make|change|set|select|prepare|add|boards?)\b/i.test(lower));
    if (looksLikeVariant) {
      const refined = `${context.lastQuery} ${cmd}`.trim();
      return {
        matched: true,
        plan: validateAiPlan({
          source: 'local',
          steps: [{ action: 'search_stock', args: { query: refined }, label: `Find ${refined}` }]
        })
      };
    }
  }

  // 2. Contextual follow-ups for boards (e.g. "Make two more", "Make them 1/9", "Select all boards", "Change board size to 1/4")
  if (/\b(?:make|add)\s+(?:(\d{1,2}|one|two|three|four|five|ek|do|teen)\s+)?more\b/i.test(lower)) {
    const m = lower.match(/\b(?:make|add)\s+(?:(\d{1,2}|one|two|three|four|five|ek|do|teen)\s+)?more\b/i);
    const rawN = m?.[1];
    const delta = rawN ? (Number(rawN) || WORD_NUMS[rawN] || 1) : 1;
    return {
      matched: true,
      plan: validateAiPlan({
        source: 'local',
        steps: [{ action: 'prepare_boards', args: { source: 'from_last', deltaCopies: Math.min(50, Math.max(1, delta)) }, label: `Add ${delta} more copy/copies` }]
      })
    };
  }

  if (/\bselect\s+all\s+boards?\b/i.test(lower)) {
    return {
      matched: true,
      plan: validateAiPlan({
        source: 'local',
        steps: [{ action: 'prepare_boards', args: { source: 'active', selectAll: true }, label: 'Select all boards' }]
      })
    };
  }

  const sizeFollow = lower.match(/\b(?:make\s+them|change\s+(?:the\s+)?(?:board\s+)?size(?:\s+to)?|set\s+(?:board\s+)?size(?:\s+to)?)\s+(.+)$/i);
  if (sizeFollow) {
    const sz = parseBoardSizeToken(sizeFollow[1]);
    if (sz) {
      return {
        matched: true,
        plan: validateAiPlan({
          source: 'local',
          steps: [{ action: 'prepare_boards', args: { source: 'from_last', size: sz }, label: `Set board size to ${sz}` }]
        })
      };
    }
  }

  // 3. Multi-step chain detection (e.g. "Check Jan FOCUS, show changed, prepare 1/9 x 2, preview")
  const hasChainSignals = (lower.includes(',') || /\b(?:then|and\s+then|->|→)\b/i.test(lower));
  if (hasChainSignals && /\b(?:focus|transition|changed|prepare|preview|print|export)\b/i.test(lower)) {
    const steps = [];
    if (/\bfocus\b|\bફોકસ\b/i.test(lower)) {
      const periodHit = cmd.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i);
      const filter = /\bchanged\b/i.test(lower) ? 'changed' : 'pending';
      steps.push({ action: 'check_focus', args: { filter, scope: 'all', ...(periodHit ? { period: periodHit[1] } : {}) }, label: 'Check FOCUS' });
    }
    if (/\b(?:transition|compare|changed)\b/i.test(lower) && steps.every(s => s.action !== 'compare_transition') && /\bcompare|transition|changed\b/i.test(lower)) {
      steps.push({ action: 'compare_transition', args: { scope: 'active', filter: 'changed' }, label: 'Show changed offers' });
    }
    if (/\bprepare|board/i.test(lower)) {
      const sz = parseBoardSizeToken(lower);
      const copies = parseCopiesToken(lower);
      steps.push({
        action: 'prepare_boards',
        args: { source: steps.length ? 'focus_changed' : 'active', ...(sz ? { size: sz } : {}), ...(copies ? { copies } : {}) },
        label: `Prepare boards${sz ? ' ' + sz : ''}${copies ? ' x ' + copies : ''}`
      });
    }
    if (/\bpreview\b/i.test(lower)) {
      steps.push({ action: 'prepare_print', args: { target: 'preview' }, label: 'Open print preview' });
    } else if (/\bprint\b/i.test(lower)) {
      steps.push({ action: 'prepare_print', args: { target: 'spooler' }, label: 'Prepare print' });
    }
    if (/\bexport\b/i.test(lower)) {
      const report = sanitizeReportType(lower) || (steps.some(s => s.action === 'compare_transition') ? 'transition' : 'focus');
      steps.push({ action: 'export_report', args: { report }, label: `Export ${report}` });
    }
    if (steps.length >= 2 && steps.length <= AI_MAX_STEPS) {
      return { matched: true, plan: validateAiPlan({ source: 'local', steps }) };
    }
  }

  // 4. Single-intent local rules (EN / Hinglish / Gujarati)

  // Notebook Boards
  if (/\bnotebook(?:\s+boards?)?\b|નોટબુક/i.test(cmd)) {
    return {
      matched: true,
      plan: validateAiPlan({ source: 'local', steps: [{ action: 'open_notebook', args: {}, label: 'Open Notebook Boards' }] })
    };
  }

  // Below Cost Checker
  if (/\bbelow[\s-]?cost\b|cost\s+se\s+kam|કોસ્ટ/i.test(cmd)) {
    if (/\bexport\b/i.test(lower)) {
      return {
        matched: true,
        plan: validateAiPlan({ source: 'local', steps: [{ action: 'export_report', args: { report: 'below_cost' }, label: 'Export below-cost report' }] })
      };
    }
    return {
      matched: true,
      plan: validateAiPlan({ source: 'local', steps: [{ action: 'check_below_cost', args: { scope: 'exceeded' }, label: 'Check below-cost products' }] })
    };
  }

  // Permanent Offers
  if (/\bpermanent\b|પર્મેનન્ટ|કાયમી/i.test(cmd)) {
    if (/\bexport\b/i.test(lower)) {
      return {
        matched: true,
        plan: validateAiPlan({ source: 'local', steps: [{ action: 'export_report', args: { report: 'permanent' }, label: 'Export permanent offers' }] })
      };
    }
    const filter = /\bupdated\b/i.test(lower) && !/\bnot|below|pending/i.test(lower) ? 'updated' : 'not_updated';
    return {
      matched: true,
      plan: validateAiPlan({ source: 'local', steps: [{ action: 'check_permanent', args: { filter }, label: 'Check permanent offers' }] })
    };
  }

  // Transition / Compare Offers
  if (/\b(?:compare\s+offers?|focus\s+transition|transition)\b|ઓફર\s+સરખાવો|ટ્રાન્ઝિશન/i.test(cmd)) {
    if (/\bexport\b/i.test(lower)) {
      return {
        matched: true,
        plan: validateAiPlan({ source: 'local', steps: [{ action: 'export_report', args: { report: 'transition' }, label: 'Export transition report' }] })
      };
    }
    const scope = /\bcore\b/i.test(lower) && !/\bnon[\s-]?core\b/i.test(lower) ? 'core' : (/\bnon[\s-]?core\b/i.test(lower) ? 'noncore' : 'active');
    return {
      matched: true,
      plan: validateAiPlan({ source: 'local', steps: [{ action: 'compare_transition', args: { scope, filter: 'prepare' }, label: 'Compare FOCUS transition' }] })
    };
  }

  // FOCUS Offers
  if (/\bfocus\b|ફોકસ/i.test(cmd)) {
    const scope = /\bnon[\s-]?core\b/i.test(lower) ? 'noncore' : (/\bcore\b/i.test(lower) ? 'core' : 'all');
    const filter = /\bnot[\s-]?updated|pending|baaki|બાકી/i.test(lower)
      ? 'pending'
      : (/\bupdated\b/i.test(lower) ? 'updated' : (/\bchanged\b/i.test(lower) ? 'changed' : 'pending'));
    const periodHit = cmd.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i);
    return {
      matched: true,
      plan: validateAiPlan({
        source: 'local',
        steps: [{ action: 'check_focus', args: { filter, scope, ...(periodHit ? { period: periodHit[1] } : {}) }, label: `Check ${scope === 'all' ? '' : scope.toUpperCase() + ' '}FOCUS (${filter})` }]
      })
    };
  }

  // Loose Boards
  if (/\bloose(?:\s+boards?|\s+grocery)?\b|છૂટક/i.test(cmd)) {
    return {
      matched: true,
      plan: validateAiPlan({ source: 'local', steps: [{ action: 'open_section', args: { section: 'loose' }, label: 'Open Loose Boards' }] })
    };
  }

  // Export reports
  if (/\bexport\b|એક્સપોર્ટ/i.test(cmd)) {
    const report = sanitizeReportType(lower) || 'focus';
    return {
      matched: true,
      plan: validateAiPlan({ source: 'local', steps: [{ action: 'export_report', args: { report }, label: `Export ${report.replace('_', ' ')}` }] })
    };
  }

  // Print preview / print
  if (/\b(?:print\s+preview|show\s+preview|open\s+preview)\b|પ્રિવ્યૂ/i.test(cmd)) {
    return {
      matched: true,
      plan: validateAiPlan({ source: 'local', steps: [{ action: 'prepare_print', args: { target: 'preview' }, label: 'Open print preview' }] })
    };
  }
  if (/^\s*print\b/i.test(lower)) {
    const target = /\bnon[\s-]?core\b/i.test(lower) ? 'noncore' : (/\bcore\b/i.test(lower) ? 'core' : 'spooler');
    return {
      matched: true,
      plan: validateAiPlan({ source: 'local', steps: [{ action: 'prepare_print', args: { target }, label: 'Prepare print' }] })
    };
  }

  // Prepare boards
  if (/\b(?:prepare|make|create|banavo)\s+(?:the\s+)?boards?\b|બોર્ડ\s+બનાવો/i.test(cmd) || /\bprepare\s+1\s*\/\s*(?:20|9|8|4|3|2|1)\b/i.test(lower)) {
    const sz = parseBoardSizeToken(lower);
    const copies = parseCopiesToken(lower);
    return {
      matched: true,
      plan: validateAiPlan({
        source: 'local',
        steps: [{
          action: 'prepare_boards',
          args: { source: 'active', ...(sz ? { size: sz } : {}), ...(copies ? { copies } : {}) },
          label: `Prepare boards${sz ? ' ' + sz : ''}${copies ? ' x ' + copies : ''}`
        }]
      })
    };
  }

  // Direct section open commands
  const openMatch = lower.match(/^(?:open|go\s+to|show|switch\s+to|kholo)\s+(.+)$/i);
  if (openMatch) {
    const candidate = sanitizeSection(openMatch[1].replace(/\b(?:tab|page|section|manager|screen)\b/gi, '').trim());
    if (candidate) {
      return {
        matched: true,
        plan: validateAiPlan({ source: 'local', steps: [{ action: 'open_section', args: { section: candidate }, label: `Open ${candidate.replace('_', ' ')}` }] })
      };
    }
  }
  if (/^(?:ખોલો|જુઓ)\s*(.+)$/.test(cmd)) {
    const tail = cmd.replace(/^(?:ખોલો|જુઓ)\s*/, '').trim();
    if (/vkf9/i.test(tail)) return { matched: true, plan: validateAiPlan({ source: 'local', steps: [{ action: 'open_section', args: { section: 'vkf9' }, label: 'Open VKF9' }] }) };
    if (/સ્ટોક|stock/i.test(tail)) return { matched: true, plan: validateAiPlan({ source: 'local', steps: [{ action: 'open_section', args: { section: 'stock' }, label: 'Open Stock' }] }) };
  }

  // Product / Stock search (EN / Hinglish / Gujarati)
  const searchEn = cmd.match(/^(?:find|search|lookup|look\s+up|check\s+price\s+of|price\s+of|where\s+is)\s+(.+)$/i);
  const searchHi = !searchEn ? cmd.match(/^(.+?)\s+(?:dhundo|khojo|dikhao|check\s+karo|rate\s+batao|price\s+batao)$/i) : null;
  const searchGu = (!searchEn && !searchHi) ? cmd.match(/^(.+?)\s*(?:શોધો|બતાવો|ભાવ)$/) : null;
  const searchRaw = (searchEn?.[1] || searchHi?.[1] || searchGu?.[1] || '').trim();
  if (searchRaw && searchRaw.length >= 2) {
    return {
      matched: true,
      plan: validateAiPlan({
        source: 'local',
        steps: [{ action: 'search_stock', args: { query: searchRaw.slice(0, 80) }, label: `Find ${searchRaw.slice(0, 40)}` }]
      })
    };
  }

  // Bare product code (5-14 digits)
  if (/^\d{5,14}$/.test(cmd)) {
    return {
      matched: true,
      plan: validateAiPlan({
        source: 'local',
        steps: [{ action: 'search_stock', args: { query: cmd }, label: `Find CODE ${cmd}` }]
      })
    };
  }

  // Not confidently handled locally -> allow consented Cloud Worker planner fallback
  return { matched: false, reason: 'Unrecognized local command.' };
}

/**
 * Prevents accidental double execution of identical mutating plans inside windowMs.
 */
export function createDuplicateGuard(windowMs = 3500) {
  let lastSig = '';
  let lastAt = 0;
  return {
    shouldBlock(plan, nowMs = Date.now()) {
      const sig = JSON.stringify((plan?.steps || []).map(s => ({ a: s.action, args: s.args })));
      if (!sig || sig === '[]') return false;
      const isMutating = (plan?.steps || []).some(s => s.action === 'prepare_boards' || s.action === 'prepare_print' || s.action === 'export_report');
      if (!isMutating) return false;
      if (sig === lastSig && (nowMs - lastAt) >= 0 && (nowMs - lastAt) < windowMs) {
        return true;
      }
      lastSig = sig;
      lastAt = nowMs;
      return false;
    },
    reset() {
      lastSig = '';
      lastAt = 0;
    }
  };
}

/**
 * Builds a brief, human-friendly sentence for Smart TTS (never dumps JSON or raw URLs).
 */
export function buildSmartVoiceText(summary = '') {
  const clean = String(summary || '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[\r\n]+/g, '. ')
    .replace(/[•·|]+/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  return clean.length > 160 ? `${clean.slice(0, 157).trim()}...` : clean;
}
