import test from 'node:test';
import assert from 'node:assert/strict';

import {
  interpretLocalCommand,
  validateAiPlan,
  buildSafeContextHint,
  buildSmartVoiceText,
  createDuplicateGuard,
  createAiContext
} from '../../main/assets/aurem_ai_planner.js';
import { createAiController } from '../../main/assets/aurem_ai_controller.js';
import {
  parseOfferInstruction,
  calculateExpectedPriceRange,
  evaluateOfferForProduct,
  compareOfferItems
} from '../../main/assets/offer_manager_helpers.js';
import { searchLooseProducts } from '../../main/assets/loose_matching.js';
import { normalizeBulkBoardSize } from '../../main/assets/bulk_excel.js';

const SAMPLE_LOOSE_MASTER = [
  { machine: '01', bansal: '002000102', name: 'L.SUGAR BULK-1 kg', gujrati: 'છૂટક ખાંડ', english: 'LOOSE SUGAR' },
  { machine: '05', bansal: '002019980', name: 'L.ATTA BULK-1 nos', gujrati: 'ઘઉં નો લોટ', english: 'WHEAT FLOUR' },
  { machine: '10', bansal: '002019214', name: 'L.CHANA DALL BULK-1 kg', gujrati: 'છૂટક ચણા દાળ', english: 'L.CHANA DALL' },
  { machine: '11', bansal: '002019217', name: 'L.MASUR DALL BULK-1 kg', gujrati: 'છૂટક મસૂર દાળ', english: 'L.MASUR DALL' },
  { machine: '14', bansal: '002019224', name: 'L.TOOR DALL KORI BULK-1 kg', gujrati: 'છૂટક તુવેર દાળ કોરી', english: 'L.TOOR DALL KORI' },
  { machine: '20', bansal: '002023177', name: 'L.BASMATI BIRYANI BULK-1 kg', gujrati: 'બાસમતી બિરિયાની ચોખા', english: 'BASMATI BIRYANI RICE' },
  { machine: '21', bansal: '002019016', name: 'L.BASMATI PULAVE RICE BULK-1 kg', gujrati: 'બાસમતી પુલાવ ચોખા', english: 'BASMATI PULAV RICE' }
];

test('AUREM AI local-first interpreter handles EN/HI/GU commands offline', () => {
  const cases = [
    ['Find BADAM', 'search_stock', { query: 'BADAM' }],
    ['Check pending FOCUS', 'check_focus', { filter: 'pending', scope: 'all' }],
    ['Open Notebook Boards', 'open_notebook', {}],
    ['Show below-cost products', 'check_below_cost', { scope: 'exceeded' }],
    ['Compare offers', 'compare_transition', { scope: 'active', filter: 'prepare' }],
    ['Select all boards', 'prepare_boards', { selectAll: true }],
    ['BADAM dhundo', 'search_stock', { query: 'BADAM' }],
    ['બદામ શોધો', 'search_stock', { query: 'બદામ' }],
    ['ફોકસ તપાસો', 'check_focus', { filter: 'pending', scope: 'all' }],
    ['Open Loose Boards', 'open_section', { section: 'loose' }],
    ['002938404', 'search_stock', { query: '002938404' }]
  ];

  for (const [cmd, expectedAction, expectedSubset] of cases) {
    const res = interpretLocalCommand(cmd, createAiContext());
    assert.equal(res.matched, true, `Expected local match for "${cmd}"`);
    assert.equal(res.plan.ok, true, `Expected valid plan for "${cmd}"`);
    assert.equal(res.plan.steps[0].action, expectedAction, `Wrong action for "${cmd}"`);
    for (const [k, v] of Object.entries(expectedSubset)) {
      assert.equal(res.plan.steps[0].args[k], v, `Wrong arg "${k}" for "${cmd}"`);
    }
  }
});

test('AUREM AI handles contextual follow-ups and multi-step chains', () => {
  const disambCtx = {
    ...createAiContext(),
    lastQuery: 'BADAM',
    pendingClarification: { kind: 'stock_disambiguation', query: 'BADAM' }
  };
  const fu1 = interpretLocalCommand('500g', disambCtx);
  assert.equal(fu1.matched, true);
  assert.equal(fu1.plan.steps[0].action, 'search_stock');
  assert.equal(fu1.plan.steps[0].args.query, 'BADAM 500g');

  const fu2 = interpretLocalCommand('Make them 1/9', disambCtx);
  assert.equal(fu2.matched, true);
  assert.equal(fu2.plan.steps[0].action, 'prepare_boards');
  assert.equal(fu2.plan.steps[0].args.size, '1/9');

  const fu3 = interpretLocalCommand('Make two more', disambCtx);
  assert.equal(fu3.matched, true);
  assert.equal(fu3.plan.steps[0].action, 'prepare_boards');
  assert.equal(fu3.plan.steps[0].args.deltaCopies, 2);

  const fu4 = interpretLocalCommand('Change board size to 1/4', disambCtx);
  assert.equal(fu4.matched, true);
  assert.equal(fu4.plan.steps[0].args.size, '1/4');

  const chain = interpretLocalCommand('Check Jan FOCUS, show changed, prepare 1/9 x 2, preview', createAiContext());
  assert.equal(chain.matched, true);
  assert.deepEqual(
    chain.plan.steps.map(s => s.action),
    ['check_focus', 'compare_transition', 'prepare_boards', 'prepare_print']
  );
  assert.equal(chain.plan.steps[2].args.size, '1/9');
  assert.equal(chain.plan.steps[2].args.copies, 2);
});

test('AUREM AI validator rejects unknown actions, bad args, and >5 steps', () => {
  assert.equal(validateAiPlan({ steps: [{ action: 'exec_js', args: {} }] }).ok, false);
  assert.equal(validateAiPlan({ steps: [{ action: 'delete_all', args: {} }] }).ok, false);
  assert.equal(validateAiPlan({ steps: [{ action: 'prepare_boards', args: { size: '1/7' } }] }).ok, false);
  assert.equal(validateAiPlan({ steps: [{ action: 'prepare_boards', args: { copies: 999 } }] }).ok, false);
  const sixSteps = Array.from({ length: 6 }, () => ({ action: 'open_notebook', args: {} }));
  assert.equal(validateAiPlan({ steps: sixSteps }).ok, false);

  const hint = buildSafeContextHint({
    activeMode: 'offers',
    lastAction: 'check_focus',
    lastSection: 'focus',
    hasSelection: true,
    selectedCount: 3,
    clientSessionToken: 'SECRET',
    stockProducts: { '001': { cost: 100 } }
  });
  assert.equal('clientSessionToken' in hint, false);
  assert.equal('stockProducts' in hint, false);
});

test('AUREM AI controller stops on failure, confirms prints, and prevents duplicates', async () => {
  let confirmCalls = 0;
  const executed = [];
  const ctrl = createAiController({
    confirmAction: async () => {
      confirmCalls++;
      return false;
    },
    handlers: {
      check_focus: async () => {
        executed.push('check_focus');
        return { ok: true, message: 'FOCUS checked' };
      },
      compare_transition: async () => {
        executed.push('compare_transition');
        return { ok: false, message: 'No previous FOCUS file loaded.' };
      },
      prepare_boards: async () => {
        executed.push('prepare_boards');
        return { ok: true, message: 'Prepared boards' };
      },
      prepare_print: async () => {
        executed.push('prepare_print');
        return { ok: true, message: 'Printed' };
      }
    }
  });

  const partial = await ctrl.executePlan({
    steps: [
      { action: 'check_focus', args: {} },
      { action: 'compare_transition', args: {} },
      { action: 'prepare_boards', args: {} }
    ]
  });
  assert.equal(partial.ok, false);
  assert.equal(partial.partial, true);
  assert.deepEqual(executed, ['check_focus', 'compare_transition']);
  assert.match(partial.summary, /Completed 1 of 3/);

  const printRes = await ctrl.executePlan({ steps: [{ action: 'prepare_print', args: { target: 'spooler' } }] });
  assert.equal(confirmCalls, 1);
  assert.equal(printRes.ok, false);
  assert.equal(printRes.stepResults[0].cancelled, true);

  const dupGuard = createDuplicateGuard(3000);
  const plan = { steps: [{ action: 'prepare_boards', args: { size: '1/9', copies: 2 } }] };
  assert.equal(dupGuard.shouldBlock(plan, 1000), false);
  assert.equal(dupGuard.shouldBlock(plan, 2000), true);
  assert.equal(dupGuard.shouldBlock(plan, 5000), false);

  const spoken = buildSmartVoiceText('Updated: 10 • Pending: 2 https://example.com/secret\nNext line');
  assert.equal(spoken.includes('https://'), false);
  assert.equal(spoken.includes('\n'), false);
});

test('Smart Offer Interpreter parses all approved Buy/Get, Direct SP, Rupee Off, Percent Off variants and rejects ambiguous/mixed', () => {
  const buyGetCases = [
    ['BUY1 GET 1 FREE', 1, 1],
    ['BUY 1 GET ONE FREE', 1, 1],
    ['BUY ONE GET ONE', 1, 1],
    ['B1G1', 1, 1],
    ['1+1 FREE', 1, 1],
    ['BUY 1 GET 2 FREE', 1, 2],
    ['B1G2', 1, 2],
    ['1+2 FREE', 1, 2],
    ['BUY TWO GET TWO FREE', 2, 2],
    ['B2G2', 2, 2]
  ];
  for (const [text, buy, get] of buyGetCases) {
    const p = parseOfferInstruction(text);
    assert.equal(p.ok, true, `Failed to parse "${text}": ${p.reason}`);
    assert.equal(p.kind, 'buy_get', text);
    assert.equal(p.buy, buy, text);
    assert.equal(p.get, get, text);
  }

  const spCases = [
    '539/- RS ONLY',
    '539 RS ONLY',
    'ONLY RS 539',
    '₹539 ONLY',
    '539 ONLY',
    'RS. 539 ONLY',
    'ONLY 539/-'
  ];
  for (const text of spCases) {
    const p = parseOfferInstruction(text);
    assert.equal(p.ok, true, `Failed to parse "${text}": ${p.reason}`);
    assert.equal(p.kind, 'direct_sp', text);
    assert.equal(p.spCents, 53900, text);
  }

  const rsOffCases = [
    ['120/- RS OFF', 12000],
    ['61/- RS OFF', 6100],
    ['SAVE RS 120', 12000],
    ['LESS ₹120', 12000],
    ['DISCOUNT OF 120 RUPEES', 12000]
  ];
  for (const [text, cents] of rsOffCases) {
    const p = parseOfferInstruction(text);
    assert.equal(p.ok, true, `Failed to parse "${text}": ${p.reason}`);
    assert.equal(p.kind, 'rupee_off', text);
    assert.equal(p.offCents, cents, text);
  }

  const pctCases = ['20% OFF', '20 PERCENT DISCOUNT', 'FLAT 20%', '20% ON MRP'];
  for (const text of pctCases) {
    const p = parseOfferInstruction(text);
    assert.equal(p.ok, true, `Failed to parse "${text}": ${p.reason}`);
    assert.equal(p.kind, 'percent_off', text);
    assert.equal(p.pctText, '20', text);
  }

  // Reject ambiguous and mixed-product bundles
  assert.equal(parseOfferInstruction('FLAT 99').ok, false);
  assert.equal(parseOfferInstruction('FLAT RS 99').ok, false);
  assert.equal(parseOfferInstruction('BUY 1 GET 1 MIX ASSORTED').ok, false);
  assert.equal(parseOfferInstruction('COMBO FREE GIFT').ok, false);
});

test('FOCUS accuracy rules: 002938404 539/- RS ONLY, Godrej 61/- RS OFF, zero-stock included, B1G2 exact rounding only', () => {
  // 8 BADAM 500g (002938404): 539/- RS ONLY with current SP 499 => NOT UPDATED
  const badamEval = evaluateOfferForProduct(
    { code: '002938404', offer: '539/- RS ONLY' },
    { code: '002938404', name: '8 BADAM 500g', mrp: '650', retail: '499', stock: 0 }
  );
  assert.equal(badamEval.ok, true);
  assert.equal(badamEval.status, 'need_update');
  assert.equal(badamEval.requiredSp, '539');
  assert.equal(badamEval.currentSp, '499');

  // Attached Excel screenshot: GODREJ AIR FRESH POCKET PACK OF 4-40 g | 002003874 | MRP 260 | SP 199 | 61/- RS OFF
  const godrejEval = evaluateOfferForProduct(
    { code: '002003874', offer: '61/- RS OFF' },
    { code: '002003874', name: 'GODREJ AIR FRESH POCKET PACK OF 4-40 g', mrp: '260', retail: '199', cost: '186.66', stock: 0 }
  );
  assert.equal(godrejEval.ok, true);
  assert.equal(godrejEval.status, 'matched');

  // Zero/negative stock items MUST still be evaluated in compareOfferItems
  const cmp = compareOfferItems(
    [
      { code: '002938404', offer: '539/- RS ONLY' },
      { code: '002003874', offer: '61/- RS OFF' }
    ],
    {
      master: {
        products: {
          '002938404': { name: '8 BADAM 500g', mrp: '650', retail: '499', stock: -2 },
          '002003874': { name: 'GODREJ AIR FRESH', mrp: '260', retail: '199', stock: 0 }
        }
      }
    }
  );
  assert.equal(cmp.total, 2);
  assert.equal(cmp.counts.need_update, 1);
  assert.equal(cmp.counts.matched, 1);

  // B1G2 MRP 80: accepts ONLY 26.66 and 26.67 (not 26.65 or 26.68)
  const b1g2Rule = parseOfferInstruction('B1G2');
  const b1g2Range = calculateExpectedPriceRange(b1g2Rule, 8000);
  assert.equal(b1g2Range.minCents, 2666);
  assert.equal(b1g2Range.maxCents, 2667);
  assert.equal(evaluateOfferForProduct({ code: '1', offer: 'B1G2' }, { mrp: '80', retail: '26.66' }).status, 'matched');
  assert.equal(evaluateOfferForProduct({ code: '1', offer: 'B1G2' }, { mrp: '80', retail: '26.67' }).status, 'matched');
  assert.equal(evaluateOfferForProduct({ code: '1', offer: 'B1G2' }, { mrp: '80', retail: '26.65' }).status, 'need_update');
  assert.equal(evaluateOfferForProduct({ code: '1', offer: 'B1G2' }, { mrp: '80', retail: '26.68' }).status, 'need_update');

  // Ordinary direct SP has NO 1-paisa tolerance
  assert.equal(evaluateOfferForProduct({ code: '1', offer: '539 ONLY' }, { mrp: '650', retail: '538.99' }).status, 'need_update');
});

test('Loose Boards live smart search supports partial, multi-word, CODE, leading zeros, typo tolerance & ranking', () => {
  const byExact = searchLooseProducts('05', SAMPLE_LOOSE_MASTER);
  assert.equal(byExact[0].machine, '05');

  const byNoZero = searchLooseProducts('2019980', SAMPLE_LOOSE_MASTER);
  assert.equal(byNoZero[0].bansal, '002019980');

  const byPartialCode = searchLooseProducts('0020192', SAMPLE_LOOSE_MASTER);
  assert.ok(byPartialCode.length >= 2);
  assert.ok(byPartialCode.every(x => x.bansal.includes('0020192')));

  const byMultiWordAnyOrder = searchLooseProducts('flour wheat', SAMPLE_LOOSE_MASTER);
  assert.equal(byMultiWordAnyOrder[0].machine, '05');

  const byTypo = searchLooseProducts('basmatti riec', SAMPLE_LOOSE_MASTER);
  assert.ok(byTypo.some(x => x.english.includes('BASMATI')));
});

test('FILE TO BOARDS rejects Excel date serial numbers as board sizes', () => {
  assert.equal(normalizeBulkBoardSize('46026'), '');
  assert.equal(normalizeBulkBoardSize('46266'), '');
  assert.equal(normalizeBulkBoardSize(46026), '');
  assert.equal(normalizeBulkBoardSize('9'), '1/9');
  assert.equal(normalizeBulkBoardSize('0.111111111'), '1/9');
});
