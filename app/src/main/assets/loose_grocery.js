/* AUREM Dynamic Loose Grocery Board Generator
   Authoritative replacement for legacy 51-page Word document catalog.
   Faithful reproduction of authoritative reference image_b7bac9b2.png (WHEAT FLOUR / ₹32.50 / Machine Code 05).
   Integrates all 53 assigned products from LOOSE_MACHINE_CODE_NAMES_COMPLETED master.
   Deterministic offline SVG rendering, stock retail SP resolution, override memory, and multi-copy A4 export. */

import {money, parseMoneyCents, normalizeBansal, resolveCode} from './core.js';
import {renderBoardPagesPdf} from './preview.js';
import {exportDescriptorPdf} from './turbo_export.js';
import {attachAutoUppercase} from './app.js';
import {getLiveErrorMessage,formatLiveTimestamp,parsePositiveDecimal} from './rsoft_live.js';
import {searchLooseProducts} from './loose_matching.js';

const L$ = id => document.getElementById(id);
const lEsc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

async function blobToBase64(blob) {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const chunk = 0x8000;
  let bin = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + chunk, bytes.length)));
  }
  return btoa(bin);
}

export function normalizeLooseCode(raw) {
  return normalizeBansal(raw);
}

export const AUREM_LOOSE_MASTER = [
  { machine: '01', bansal: '002000102', name: 'L.SUGAR BULK-1 kg', gujrati: 'છૂટક ખાંડ', english: 'LOOSE SUGAR' },
  { machine: '02', bansal: '002017959', name: 'L.POHA BULK-1 kg', gujrati: 'પૌવા', english: 'POHA' },
  { machine: '03', bansal: '002017960', name: 'L.NAYLON POHA BULK-1 kg', gujrati: 'નાયલોન પૌવા', english: 'NAYLON POHA' },
  { machine: '04', bansal: '002026251', name: 'L.CHUR POHA BULK-1 kg', gujrati: 'ચુર પૌવા', english: 'CHUR POHA' },
  { machine: '05', bansal: '002019980', name: 'L.ATTA BULK-1 nos', gujrati: 'ઘઉં નો લોટ', english: 'WHEAT FLOUR' },
  { machine: '06', bansal: '002030011', name: 'L.BAJARI ATAA BULK-1 kg', gujrati: 'બાજરી નો લોટ', english: 'BAJARI FLOUR' },
  { machine: '07', bansal: '002019981', name: 'L.BESAN BULK-1 kg', gujrati: 'છૂટક બેસન', english: 'BESAN' },
  { machine: '08', bansal: '002020987', name: 'L.MAIDA BULK-1 kg', gujrati: 'છૂટક મેંદો', english: 'MAIDA' },
  { machine: '09', bansal: '002020988', name: 'L.SOOJI BULK-1 kg', gujrati: 'છૂટક સોજી', english: 'SOOJI' },
  { machine: '10', bansal: '002019214', name: 'L.CHANA DALL BULK-1 kg', gujrati: 'છૂટક ચણા દાળ', english: 'L.CHANA DALL' },
  { machine: '11', bansal: '002019217', name: 'L.MASUR DALL BULK-1 kg', gujrati: 'છૂટક મસૂર દાળ', english: 'L.MASUR DALL' },
  { machine: '12', bansal: '002017954', name: 'L.MOONG DALL BULK-1 kg', gujrati: 'છૂટક મગ દાળ', english: 'L.MOONG DALL' },
  { machine: '13', bansal: '002017958', name: 'L.MOONG FADA BULK-1 kg', gujrati: 'છૂટક મગ ફાડા', english: 'L.MOONG FADA' },
  { machine: '14', bansal: '002019224', name: 'L.TOOR DALL KORI BULK-1 kg', gujrati: 'છૂટક તુવેર દાળ કોરી', english: 'L.TOOR DALL KORI' },
  { machine: '15', bansal: '002019221', name: 'L.TOOR DALL OILY DESHI BULK-1 kg', gujrati: 'છૂટક તુવેર દાળ તેલયુક્ત', english: 'L.TOOR DALL OILY DESHI' },
  { machine: '16', bansal: '002023176', name: 'L.TUVERDALL OILY {IM}BULK-1 kg', gujrati: 'L.JUVAR DHANI', english: 'L.TOOR DALL OILY [IMP]' },
  { machine: '17', bansal: '002019234', name: 'L.URAD DALL BULK-1 kg', gujrati: 'છૂટક અડદ દાળ', english: 'L.URAD DALL' },
  { machine: '18', bansal: '002004745', name: 'L. CHORA WHITE BULK-1 kg', gujrati: 'છુટક ચોરા સફેદ', english: 'L.CHORA WHITE' },
  { machine: '19', bansal: '002023252', name: 'L.MIX KATHOD BULK-1 kg', gujrati: 'છૂટક મિક્ષ કઠોળ', english: 'L.MIX KATHOD' },
  { machine: '20', bansal: '002023177', name: 'L.BASMATI BIRYANI BULK-1 kg', gujrati: 'બાસમતી બિરિયાની ચોખા', english: 'BASMATI BIRYANI RICE' },
  { machine: '21', bansal: '002019016', name: 'L.BASMATI PULAVE RICE BULK-1 kg', gujrati: 'બાસમતી પુલાવ ચોખા', english: 'BASMATI PULAV RICE' },
  { machine: '22', bansal: '002019963', name: 'L.KANKI BULK-1 kg', gujrati: 'છૂટક કણકી', english: 'KANAKI RICE' },
  { machine: '23', bansal: '002019778', name: 'L.RICE BOIL BASMATI BULK-1 kg', gujrati: 'ચોખા બોઇલ બાસમતી', english: 'L.RICE BOIL BASMATI' },
  { machine: '24', bansal: '002019777', name: 'L.RICE BOIL KOLAM BULK-1 kg', gujrati: 'ચોખા બોઇલ કોલમ', english: 'L.RICE BOIL KOLAM' },
  { machine: '25', bansal: '002017965', name: 'L.RICE JIRASAR BULK-1 kg', gujrati: 'ચોખા જીરાસર', english: 'L.RICE JIRASAR' },
  { machine: '26', bansal: '002017966', name: 'L.RICE LACHKARI BULK-1 kg', gujrati: 'ચોખા લચકારી', english: 'L.RICE LACHKARI' },
  { machine: '27', bansal: '002023602', name: 'L.RICE LONG GRAIN BULK-1 kg', gujrati: 'ચોખા લોન્ગ ગ્રેન', english: 'L.RICE LONG GRAIN' },
  { machine: '28', bansal: '002026400', name: 'L.RICE MASOORI BULK-1 kg', gujrati: 'ચોખા મસૂરી', english: 'L.RICE MASOORI' },
  { machine: '29', bansal: '002019226', name: 'L.RICE PARIMAL BULK-1 kg', gujrati: 'ચોખા પરીમલ', english: 'L.RICE PARIMAL' },
  { machine: '30', bansal: '002003169', name: 'L.RICE SHREE RAM WADA KOLAM BULK-1 kg', gujrati: 'ચોખા શ્રી રામ વડા કોલમ', english: 'L.RICE SHREE RAM WADA KOLAM' },
  { machine: '31', bansal: '002019776', name: 'L.RICE STEAM LACHKARI KOLAM BULK-1 kg', gujrati: 'ચોખા સ્ટીમ લચકારી કોલમ', english: 'L.RICE STEAM LACHKARI KOLAM' },
  { machine: '32', bansal: '002003282', name: 'L.JEERA BULK-1 kg', gujrati: 'છૂટક જીરા', english: 'L.JEERA' },
  { machine: '33', bansal: '002019229', name: 'L.WHEAT SHARBATI BULK-1 kg', gujrati: 'ઘઉં શરબતી', english: 'L.WHEAT SHARBATI' },
  { machine: '34', bansal: '002023591', name: 'L.BAJARI BULK-1 kg', gujrati: 'છૂટક બાજરી', english: 'L.BAJARI' },
  { machine: '35', bansal: '002023590', name: 'L.JUVAR BULK-1 kg', gujrati: 'છૂટક જુવાર', english: 'L.JUVAR' },
  { machine: '36', bansal: '002019106', name: 'L.SABUDANA BULK-1 kg', gujrati: 'છૂટક સાબુદાણા', english: 'L.SABUDANA' },
  { machine: '37', bansal: '002019227', name: 'L.GROUDNUT BULK-1 kg', gujrati: 'છૂટક સીંગદાણા', english: 'L.GROUDNUT' },
  { machine: '38', bansal: '002019216', name: 'L.CHANA BROWN BULK-1 kg', gujrati: 'છૂટક ચણા', english: 'L.CHANA' },
  { machine: '39', bansal: '002019215', name: 'L.KABULI CHANA BULK-1 kg', gujrati: 'છૂટક કાબુલી ચણા', english: 'L.CHANA KABULI' },
  { machine: '40', bansal: '002019219', name: 'L.GREEN PEAS BULK-1 kg', gujrati: 'છૂટક લીલા વટાણા', english: 'L.GREEN PEAS' },
  { machine: '41', bansal: '002017952', name: 'L.MOONG BULK-1 kg', gujrati: 'છૂટક મગ', english: 'L.MOONG' },
  { machine: '42', bansal: '002023589', name: 'L.SOYABEAN WADI BULK-1 kg', gujrati: 'સોયાબીન વડી', english: 'L.SOYABEAN WADI' },
  { machine: '43', bansal: '002008253', name: 'L.MIXDAL BULK-1 kg', gujrati: 'છૂટક મિક્ષ દાળ', english: 'L.MIX DALL' },
  { machine: '44', bansal: '002023896', name: 'L.PASTA ALBOW BULK-1 kg', gujrati: 'છૂટક પાસ્તા એલ્બો', english: 'L.PASTA ELBOW' },
  { machine: '45', bansal: '002021839', name: 'L.FRARI POTATO WFR BULK-1 kg', gujrati: 'ફરાળી બટાકા વેફર', english: 'L.FARARI POTATO WAFFER' },
  { machine: '46', bansal: '002021602', name: 'L.FRYMS BULK-1 kg', gujrati: 'છૂટક ફ્રાયમ્સ', english: 'L.FRYMS' },
  { machine: '47', bansal: '002021838', name: 'L.PASTA SPRING BULK-1 kg', gujrati: 'છૂટક પાસ્તા', english: 'L.PASTA' },
  { machine: '48', bansal: '002002870', name: 'L.PIPE FRYUMS BULLK BULK-1 kg', gujrati: 'પાઇપ ફ્રાયમ્સ', english: 'L.PIPE FRYUMS' },
  { machine: '49', bansal: '002024000', name: 'L.RICE PAPDI BULK-1 kg', gujrati: 'ચોખા પાપડી', english: 'L.RICE PAPDI' },
  { machine: '50', bansal: '002022644', name: 'L.MAKHANA BULK-1 kg', gujrati: 'છૂટક મખાના', english: 'L.MAKHANA' },
  { machine: '51', bansal: '002004722', name: 'L.VATANA WHITE BULK-1 kg', gujrati: 'છુટક વટાણા સફેદ', english: 'LOOSE VATANA WHITE' },
  { machine: '52', bansal: '002022835', name: 'JUVAR DHANI BULK-1 kg', gujrati: 'છૂટક જુવાર ધાણી', english: 'L.JUVAR DHANI' },
  { machine: '53', bansal: '002022062', name: 'L.MAKAI DHANI BULK-1 kg', gujrati: 'છૂટક મકાઈ ધાણી', english: 'L.MAKAI DHANI' }
];

export function migrateLoosePriceMemory(rawMem) {
  const src = rawMem && typeof rawMem === 'object' ? rawMem : {};
  const next = {};
  let changed = false;
  const masterByMachine = new Map(AUREM_LOOSE_MASTER.map(p => [p.machine, p.bansal]));
  for (const [k, val] of Object.entries(src)) {
    const cleanVal = String(val ?? '').trim();
    if (!cleanVal) continue;
    const key = String(k).trim();
    if (/^\d{1,2}$/.test(key)) {
      const mKey = key.padStart(2, '0');
      next[mKey] = cleanVal;
      const b = masterByMachine.get(mKey);
      if (b && !next[b]) next[b] = cleanVal;
      if (mKey !== key) changed = true;
    } else if (/^\d{1,9}$/.test(key)) {
      const canon = normalizeLooseCode(key);
      next[canon] = cleanVal;
      if (canon !== key) changed = true;
    } else {
      next[key] = cleanVal;
    }
  }
  return { memory: next, changed };
}

export function getLooseStockProduct(bansalCode, master, overrides = {}) {
  const canon = normalizeLooseCode(bansalCode);
  if (!master?.products || !canon) return null;
  if (master.products[canon]) return master.products[canon];
  const unpadded = canon.replace(/^0+/, '');
  if (unpadded && master.products[unpadded]) return master.products[unpadded];
  const resolved = resolveCode(canon, master, overrides);
  if (resolved.status === 'MATCH' && resolved.product) return resolved.product;
  return null;
}

export function getLooseStockPriceInfo(bansalCode, ctx) {
  const canon = normalizeLooseCode(bansalCode);
  const products = ctx?.master?.products;
  const hasMaster = !!(products && Object.keys(products).length);
  const product = hasMaster ? getLooseStockProduct(canon, ctx.master, ctx.overrides || {}) : null;
  const retailRaw = product?.retail !== undefined && product?.retail !== null ? String(product.retail).trim() : '';
  const cents = retailRaw ? parseMoneyCents(retailRaw) : null;
  return {
    canonicalCode: canon,
    hasMaster,
    product,
    retail: cents !== null && cents > 0 ? retailRaw : ''
  };
}

export function resolveLooseEffectivePrice({ item, priceMemory = {}, ctx = null }) {
  const canon = normalizeLooseCode(item?.bansal);
  const unpadded = canon.replace(/^0+/, '');
  const saved = String(priceMemory?.[canon] || (unpadded ? priceMemory?.[unpadded] : '') || priceMemory?.[item?.machine] || '').trim();
  const stockInfo = getLooseStockPriceInfo(canon, ctx);
  if (saved && parseMoneyCents(saved) !== null && parseMoneyCents(saved) > 0) {
    return {
      price: saved,
      source: 'Custom Saved Override',
      statusText: `Price Source: Custom Saved Override (₹${saved}) · CODE ${canon}`,
      tone: 'good',
      canonicalCode: canon,
      hasStockPrice: !!stockInfo.retail,
      stockRetail: stockInfo.retail
    };
  }
  if (stockInfo.retail) {
    return {
      price: stockInfo.retail,
      source: 'REG-STAT Retail SP',
      statusText: `Price Source: REG-STAT Retail SP (₹${stockInfo.retail}) · CODE ${canon}`,
      tone: 'good',
      canonicalCode: canon,
      hasStockPrice: true,
      stockRetail: stockInfo.retail
    };
  }
  return {
    price: '',
    source: stockInfo.hasMaster ? 'Not found in REG-STAT' : 'No REG-STAT loaded',
    statusText: stockInfo.hasMaster
      ? `CODE ${canon} missing from REG-STAT — enter price manually`
      : `Import REG-STAT or enter selling price manually (CODE ${canon})`,
    tone: 'warn',
    canonicalCode: canon,
    hasStockPrice: false,
    stockRetail: ''
  };
}

export function resolveLooseProductQuery(raw, ctx = null) {
  const q = String(raw || '').trim();
  if (!q) return null;

  if (/^\d{1,2}$/.test(q)) {
    const normMachine = q.padStart(2, '0');
    const byMachine = AUREM_LOOSE_MASTER.find(x => x.machine === normMachine || x.machine === q);
    if (byMachine) return byMachine;
  }

  if (/^\d{16}$/.test(q)) {
    const prefix9 = normalizeLooseCode(q.slice(0, 9));
    const byPrefix = AUREM_LOOSE_MASTER.find(x => normalizeLooseCode(x.bansal) === prefix9);
    if (byPrefix) return byPrefix;
  }

  if (/^\d{1,9}$/.test(q)) {
    const canonQ = normalizeLooseCode(q);
    const byCanon = AUREM_LOOSE_MASTER.find(x => normalizeLooseCode(x.bansal) === canonQ);
    if (byCanon) return byCanon;
  }

  if (/^\d{10,18}$/.test(q) && ctx?.master?.products) {
    const resolved = resolveCode(q, ctx.master, ctx.overrides || {});
    if (resolved.status === 'MATCH' && resolved.code) {
      const canonCode = normalizeLooseCode(resolved.code);
      const byResolved = AUREM_LOOSE_MASTER.find(x => normalizeLooseCode(x.bansal) === canonCode);
      if (byResolved) return byResolved;
    }
  }

  const lower = q.toLowerCase();
  return AUREM_LOOSE_MASTER.find(x =>
    x.english.toLowerCase().includes(lower) ||
    x.gujrati.includes(q) ||
    x.name.toLowerCase().includes(lower)
  ) || null;
}

const DB_KEY = 'auremLoosePriceMemory';

function getDb() {
  return new Promise((yes, no) => {
    const r = indexedDB.open('AUREM_Offline_Data', 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('data')) r.result.createObjectStore('data'); };
    r.onsuccess = () => yes(r.result);
    r.onerror = () => no(r.error);
  });
}

async function loadLoosePriceMemory() {
  let db = null;
  try {
    db = await getDb();
    return await new Promise((yes, no) => {
      const tx = db.transaction('data', 'readonly'), r = tx.objectStore('data').get(DB_KEY);
      r.onsuccess = () => yes(r.result && typeof r.result === 'object' ? r.result : {});
      r.onerror = () => no(r.error);
    });
  } catch (_) {
    return {};
  } finally {
    db?.close();
  }
}

async function saveLoosePriceMemory(mem) {
  let db = null;
  try {
    db = await getDb();
    await new Promise((yes, no) => {
      const tx = db.transaction('data', 'readwrite');
      tx.objectStore('data').put(mem, DB_KEY);
      tx.oncomplete = yes;
      tx.onerror = () => no(tx.error);
    });
  } finally {
    db?.close();
  }
}

/**
 * Format price value cleanly (e.g. 32.50 or 32)
 */
function formatLoosePrice(val) {
  const cleaned = String(val ?? '').replace(/[₹,\s]/g, '');
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num <= 0) return '0.00';
  if (Number.isInteger(num)) return num.toString();
  return num.toFixed(2);
}

let _lgMeasureCtx = null;
function measureLgText(text, fontSize, fontFamily, isGujarati = false) {
  try {
    if (typeof document !== 'undefined') {
      _lgMeasureCtx ??= document.createElement('canvas').getContext('2d');
      if (_lgMeasureCtx) {
        _lgMeasureCtx.font = `900 ${fontSize}px ${fontFamily}`;
        const w = _lgMeasureCtx.measureText(String(text)).width;
        if (w > 0) return w;
      }
    }
  } catch (_) {}
  const str = String(text || '');
  if (isGujarati) {
    // Combining vowel signs / halant contribute minimal horizontal advance
    let eff = 0;
    for (const ch of str) {
      if (/[\u0A81-\u0A83\u0ABC\u0ABE-\u0ACD\u0AE2\u0AE3]/.test(ch)) eff += 0.14;
      else if (ch === ' ') eff += 0.28;
      else eff += 0.62;
    }
    return Math.max(fontSize * 0.5, eff * fontSize);
  }
  let eff = 0;
  for (const ch of str) {
    if (ch === ' ') eff += 0.30;
    else if (/[IJL1.,'!]/.test(ch)) eff += 0.36;
    else if (/[MW@]/.test(ch)) eff += 0.88;
    else eff += 0.66;
  }
  return Math.max(fontSize * 0.5, eff * fontSize);
}

function splitBalancedWordLines(text) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (words.length <= 1) {
    const clean = String(text || '').trim();
    if (clean.length <= 18) return [clean];
    const mid = Math.ceil(clean.length / 2);
    return [clean.slice(0, mid), clean.slice(mid)];
  }
  let best = null;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' ');
    const b = words.slice(i).join(' ');
    const score = Math.max(a.length, b.length) + Math.abs(a.length - b.length) * 0.25;
    if (!best || score < best.score) best = { lines: [a, b], score };
  }
  return best ? best.lines : [words.join(' ')];
}

export function fitLooseWordArt(text, {
  fontFamily,
  baseFontSize,
  minFontSize,
  singleY,
  twoLineYs,
  targetWidth = 920,
  minScaleX = 0.56,
  maxScaleX = 3.6,
  baseStroke = 2.4,
  isGujarati = false
}) {
  const clean = String(text || '').trim().replace(/\s+/g, ' ');
  if (!clean) return { lines: [{ text: '', y: singleY, fontSize: baseFontSize, scaleX: 1, strokeWidth: baseStroke }], targetWidth };

  const natBase = measureLgText(clean, baseFontSize, fontFamily, isGujarati);
  const rawScale = targetWidth / Math.max(1, natBase);

  if (rawScale >= minScaleX) {
    const sx = Math.min(maxScaleX, rawScale);
    const sw = Math.max(0.8, Math.min(baseStroke, baseStroke / Math.sqrt(Math.max(0.8, sx))));
    return {
      lines: [{ text: clean, y: singleY, fontSize: baseFontSize, scaleX: sx, strokeWidth: sw, fittedWidth: natBase * sx }],
      targetWidth
    };
  }

  // Reduce height smoothly before wrapping so names remain single-line WordArt whenever readable
  const shrunkFont = Math.max(minFontSize, Math.floor(baseFontSize * (targetWidth / (Math.max(1, natBase) * minScaleX))));
  const natShrunk = measureLgText(clean, shrunkFont, fontFamily, isGujarati);
  const shrunkScale = targetWidth / Math.max(1, natShrunk);
  if (shrunkScale >= minScaleX) {
    const sx = Math.min(1.0, shrunkScale);
    const sw = Math.max(0.75, Math.min(baseStroke, baseStroke * (shrunkFont / baseFontSize) / Math.sqrt(Math.max(0.8, sx))));
    return {
      lines: [{ text: clean, y: singleY, fontSize: shrunkFont, scaleX: sx, strokeWidth: sw, fittedWidth: natShrunk * sx }],
      targetWidth
    };
  }

  // Exceptionally long name fallback: balanced 2 lines inside band without overlapping neighboring zones
  const parts = splitBalancedWordLines(clean);
  const twoFont = Math.max(44, Math.round(minFontSize * 0.74));
  return {
    lines: parts.map((lineText, idx) => {
      const nat = measureLgText(lineText, twoFont, fontFamily, isGujarati);
      const lineScale = Math.min(1.18, Math.max(minScaleX, targetWidth / Math.max(1, nat)));
      const sw = Math.max(0.7, Math.min(1.8, (baseStroke * 0.65) / Math.sqrt(Math.max(0.8, lineScale))));
      return {
        text: lineText,
        y: twoLineYs[idx] ?? singleY,
        fontSize: twoFont,
        scaleX: lineScale,
        strokeWidth: sw,
        fittedWidth: nat * lineScale
      };
    }),
    targetWidth
  };
}

export function fitLoosePrice(displayPrice) {
  const clean = String(displayPrice || '—').trim() || '—';
  const fontFamily = 'AuremSerif,AuremSans,DejaVu Serif,Georgia,Times New Roman,serif';
  const MAX_W = 560; // Safe band x=162..722 centered at x=442 (leaves gaps before ₹ <=148 and Only/MachineBox >=741)
  const MAX_FONT = 460;
  const MIN_FONT = 220;
  const MIN_COMPRESS_X = 0.50;
  const MAX_STRETCH_X = 1.48;
  const natAtMax = measureLgText(clean, MAX_FONT, fontFamily, false);

  let fontSize = MAX_FONT;
  let priceW = MAX_W;
  if (natAtMax <= MAX_W) {
    // Short prices (e.g. 8, 45, 85): fill safe space prominently without over-stretching single digits
    priceW = Math.min(MAX_W, Math.round(natAtMax * MAX_STRETCH_X));
    if (clean.length >= 2) priceW = MAX_W;
  } else if (MAX_W / natAtMax >= MIN_COMPRESS_X) {
    fontSize = MAX_FONT;
    priceW = MAX_W;
  } else {
    fontSize = Math.max(MIN_FONT, Math.floor(MAX_FONT * (MAX_W / (natAtMax * MIN_COMPRESS_X))));
    priceW = MAX_W;
  }

  const priceX = 442;
  const priceY = 374;
  const strokeWidth = Math.max(2.6, Math.min(4.2, +((fontSize / 430) * 4).toFixed(2)));
  return { fontSize, priceW, priceX, priceY, strokeWidth, minX: priceX - priceW / 2, maxX: priceX + priceW / 2 };
}

/**
 * Builds the Loose Grocery SVG board with WordArt-fitted English and Gujarati product names,
 * preserving Machine Code box, selling price, PER KG, Only, ₹ symbol, double border, and exact dimensions.
 */
export function looseGrocerySvg(item, priceOverride = '') {
  const W = 1000, H = 705;
  const machineCode = String(item.machine || '05').padStart(2, '0');
  const gujrati = String(item.gujrati || 'ઘઉં નો લોટ').trim().replace(/\s+/g, ' ');
  const english = String(item.english || 'WHEAT FLOUR').trim().replace(/\s+/g, ' ').toUpperCase();
  const hasExplicitPrice = priceOverride !== '' && priceOverride !== null && priceOverride !== undefined && parseMoneyCents(priceOverride) !== null && parseMoneyCents(priceOverride) > 0;
  const fallbackPrice = item.price && parseMoneyCents(item.price) ? item.price : '';
  const displayPrice = hasExplicitPrice
    ? formatLoosePrice(priceOverride)
    : (fallbackPrice ? formatLoosePrice(fallbackPrice) : '—');

  // Auto-fitted selling price bounded inside safe x=162..722 and y<=374
  const { fontSize: priceFontSize, priceW, priceX, priceY, strokeWidth: priceStrokeW } = fitLoosePrice(displayPrice);

  // WordArt-fitted Gujarati name inside x=40..960 (target width 920)
  // Intact Unicode run preserves full HarfBuzz/Skia Gujarati shaping and matras.
  const gujFontFamily = "'AuremGujarati','Noto Sans Gujarati','Nirmala UI','Shruti',sans-serif";
  const gujFit = fitLooseWordArt(gujrati, {
    fontFamily: gujFontFamily,
    baseFontSize: 112,
    minFontSize: 74,
    singleY: 506,
    twoLineYs: [452, 516],
    targetWidth: 920,
    minScaleX: 0.56,
    maxScaleX: 3.6,
    baseStroke: 1.6,
    isGujarati: true
  });
  const gujSvg = gujFit.lines.map(ln =>
    `<text data-zone="loose-gujarati-name" data-scale-x="${ln.scaleX.toFixed(3)}" x="0" y="0" transform="translate(500 ${ln.y}) scale(${ln.scaleX.toFixed(4)} 1)" text-anchor="middle" font-family="${gujFontFamily}" font-size="${ln.fontSize}" font-weight="900" stroke="black" stroke-width="${ln.strokeWidth.toFixed(2)}" paint-order="stroke" fill="black">${lEsc(ln.text)}</text>`
  ).join('');

  // WordArt-fitted heavy condensed English bottom banner inside x=40..960 (target width 920)
  const engFontFamily = "'Arial Black',Impact,'DejaVu Sans Condensed',sans-serif";
  const engFit = fitLooseWordArt(english, {
    fontFamily: engFontFamily,
    baseFontSize: 116,
    minFontSize: 72,
    singleY: 652,
    twoLineYs: [598, 660],
    targetWidth: 920,
    minScaleX: 0.56,
    maxScaleX: 3.6,
    baseStroke: 2.8,
    isGujarati: false
  });
  const engSvg = engFit.lines.map(ln =>
    `<text data-zone="loose-english-name" data-scale-x="${ln.scaleX.toFixed(3)}" x="0" y="0" transform="translate(500 ${ln.y}) scale(${ln.scaleX.toFixed(4)} 1)" text-anchor="middle" font-family="${engFontFamily}" font-size="${ln.fontSize}" font-weight="900" stroke="black" stroke-width="${ln.strokeWidth.toFixed(2)}" paint-order="stroke" fill="black">${lEsc(ln.text)}</text>`
  ).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <rect width="${W}" height="${H}" fill="white"/>

    <!-- Double heavy black border -->
    <rect x="12" y="12" width="976" height="681" fill="none" stroke="black" stroke-width="12"/>
    <rect x="22" y="22" width="956" height="661" fill="none" stroke="black" stroke-width="4"/>

    <!-- Top-Right Machine Code Box -->
    <g id="machineCodeBox">
      <rect x="748" y="38" width="216" height="208" fill="none" stroke="black" stroke-width="7"/>
      <text x="856" y="86" text-anchor="middle" font-family="AuremCondensed,AuremSans,Impact,Arial Black,sans-serif" font-size="40" font-weight="900" stroke="black" stroke-width="1.2" paint-order="stroke" fill="black" textLength="198" lengthAdjust="spacingAndGlyphs">MACHINE CODE</text>
      <line x1="748" y1="104" x2="964" y2="104" stroke="black" stroke-width="6"/>
      <text x="856" y="218" text-anchor="middle" font-family="Arial Black,Impact,DejaVu Sans,sans-serif" font-size="132" font-weight="900" stroke="black" stroke-width="3" paint-order="stroke" fill="black">${lEsc(machineCode)}</text>
      <!-- PER KG directly below box -->
      <text x="856" y="294" text-anchor="middle" font-family="AuremCondensed,AuremSans,Arial Black,Impact,sans-serif" font-size="46" font-weight="900" stroke="black" stroke-width="1.5" paint-order="stroke" fill="black">PER KG</text>
    </g>

    <!-- Dominant price row with ₹ symbol -->
    <text x="40" y="336" font-family="AuremSans,AuremCondensed,Arial Black,DejaVu Sans,sans-serif" font-size="158" font-weight="900" fill="black">₹</text>
    <text x="${priceX}" y="${priceY}" text-anchor="middle" font-family="AuremSerif,AuremSans,DejaVu Serif,Georgia,Times New Roman,serif" font-size="${priceFontSize}" font-weight="900" stroke="black" stroke-width="${priceStrokeW}" paint-order="stroke" fill="black" textLength="${priceW.toFixed(0)}" lengthAdjust="spacingAndGlyphs">${lEsc(displayPrice)}</text>

    <!-- 'Only' on the right of the price -->
    <text x="858" y="384" text-anchor="middle" font-family="AuremSerif,AuremSans,Georgia,DejaVu Serif,serif" font-size="94" font-weight="900" stroke="black" stroke-width="2.5" paint-order="stroke" fill="black">Only</text>

    <!-- WordArt-fitted Gujarati name line -->
    ${gujSvg}

    <!-- WordArt-fitted English name along the bottom -->
    ${engSvg}
  </svg>`;
}

/**
 * Multi-copy 1/1 A4 landscape page plan
 */
export function loosePagePlan(item, priceOverride = '', copies = 1) {
  const total = Math.max(1, Math.min(300, parseInt(copies, 10) || 1));
  const board = looseGrocerySvg(item, priceOverride);
  const wMm = 297, hMm = 210; // A4 landscape

  const svgs = [];
  for (let i = 0; i < total; i++) {
    let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${wMm}mm" height="${hMm}mm" viewBox="0 0 ${wMm} ${hMm}"><rect width="${wMm}" height="${hMm}" fill="white"/>`;
    s += board.replace(/^<svg[^>]*>/, `<svg x="0" y="0" width="${wMm}" height="${hMm}" viewBox="0 0 1000 705" preserveAspectRatio="none">`);
    s += '</svg>';
    svgs.push(s);
  }

  return { svgs, pagesCount: total, totalCopies: total, size: '1/1' };
}

export function looseBoardPdfDescriptors(item, priceOverride = '', copies = 1) {
  const total = Math.max(1, Math.min(300, parseInt(copies, 10) || 1));
  const board = looseGrocerySvg(item, priceOverride);
  const wMm = 297, hMm = 210;
  return Array.from({ length: total }, () => ({
    prefix: 'loose',
    pwmm: wMm,
    phmm: hMm,
    boards: [{ x: 0, y: 0, w: wMm, h: hMm, svg: board }]
  }));
}

/**
 * Mounts the Loose Grocery Board Generator into the container
 */
export function mountLooseGrocery({containerId, getContext, nToast, saveBlob, printPdf, renderPdf}) {
  const mount = L$(containerId);
  if (!mount) return;

  let currentItem = AUREM_LOOSE_MASTER.find(x => x.machine === '05') || AUREM_LOOSE_MASTER[0];
  let customPrice = '';
  let copiesCount = 1;
  let priceMemory = {};
  let previewIndex = 0;
  let activePlan = null;

  mount.innerHTML = `
    <section class="card loose-grocery-card">
      <div class="section-title">
        <h2>LOOSE GROCERY BOARDS</h2>
        <span class="tag">53 Items · 1/1 A4</span>
      </div>

      <div class="loose-search-wrap">
        <label class="field">Search Machine Code, Bansal CODE, or Name
          <input type="search" id="looseSearchInput" placeholder="Type name, partial CODE, or machine no." autocomplete="off" aria-autocomplete="list" aria-controls="looseSearchResults" aria-expanded="false">
        </label>
        <div id="looseSearchResults" class="product-search-results loose-live-results hidden" role="listbox" aria-label="Matching loose products"></div>
      </div>

      <label class="field">Assigned Loose Product (01–53)
        <select id="looseSelectProduct" class="loose-product-select">
          ${AUREM_LOOSE_MASTER.map(p => `
            <option value="${p.machine}" ${p.machine === currentItem.machine ? 'selected' : ''}>
              [${p.machine}] ${lEsc(p.english)} (${lEsc(p.gujrati)}) · ${p.bansal}
            </option>
          `).join('')}
        </select>
      </label>

      <div class="loose-params-box">
        <div class="input-grid">
          <label class="field">Machine Code
            <input type="text" id="looseMachineCode" class="loose-code-input" value="${currentItem.machine}" readonly>
          </label>
          <label class="field">Bansal CODE
            <input type="text" id="looseBansalCode" class="loose-code-input" value="${currentItem.bansal}" readonly>
          </label>
          <label class="field">Gujarati Name
            <input type="text" id="looseGujratiInput" class="loose-guj-input" value="${lEsc(currentItem.gujrati)}">
          </label>
          <label class="field">English Name
            <input type="text" id="looseEnglishInput" value="${lEsc(currentItem.english)}">
          </label>
          <label class="field loose-price-field">Retail Price ₹ (PER KG)
            <div class="loose-price-row">
              <input type="text" id="loosePriceInput" class="loose-price-input" inputmode="decimal" placeholder="Enter price">
              <button type="button" id="looseResetPriceBtn" class="action ghost loose-reset-btn" title="Reset to REG-STAT price"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>Stock Price</button>
            </div>
          </label>
          <label class="field">Copies (1/1 A4)
            <input type="number" id="looseCopiesInput" min="1" max="300" step="1" value="1">
          </label>
        </div>
        <div id="looseStockStatus" class="mini loose-stock-status">Checking REG-STAT stock price...</div>
      </div>

      <div class="custom-cta-stack">
        <button type="button" id="looseSaveMemoryBtn" class="action primary cta-full"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>Save Custom Price</button>
        <button type="button" id="looseShareWaBtn" class="action primary"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>Share on WhatsApp</button>
        <button type="button" id="loosePdfBtn" class="action ghost"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>Save 1/1 PDF</button>
        <button type="button" id="loosePrintBtn" class="action ghost cta-full"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>Print 1/1</button>
      </div>

      <div class="section-title n-stage-heading">
        <h3>1/1 A4 Sheet Preview</h3>
        <span id="loosePreviewStatus" class="tag">Sheet 1 of 1 · Code 05</span>
      </div>
      <div id="loosePreviewStage" class="sheet-stage"></div>
      <div class="pager">
        <button type="button" id="loosePrevSheet" class="action ghost">← Prev</button>
        <span id="looseSheetTag" class="tag">1 / 1</span>
        <button type="button" id="looseNextSheet" class="action ghost">Next →</button>
      </div>
    </section>
  `;

  attachAutoUppercase(L$('looseEnglishInput'));

  function getStockPrice(bansalCode) {
    return getLooseStockPriceInfo(bansalCode, getContext()).retail;
  }

  function resolveItemPrice() {
    return resolveLooseEffectivePrice({
      item: currentItem,
      priceMemory,
      ctx: getContext()
    });
  }

  function setStatusText(text, tone = '') {
    const el = L$('looseStockStatus');
    if (!el) return;
    el.textContent = text;
    el.style.color = tone === 'warn' ? 'var(--warn, #e9b957)' : tone === 'good' ? 'var(--good, #43c48c)' : 'var(--muted)';
  }

  function buildActiveBoardItem() {
    return {
      ...currentItem,
      gujrati: L$('looseGujratiInput')?.value.trim() || currentItem.gujrati,
      english: L$('looseEnglishInput')?.value.trim().toUpperCase() || currentItem.english
    };
  }

  let looseLiveSeq = 0;
  let looseLiveSnap = null;

  function requestLooseLiveLookup(item) {
    const ctrl = window.auremLivePrice;
    if (!ctrl?.isLiveActive?.() || !item) return;
    const canon = normalizeLooseCode(item.bansal);
    if (!canon) return;
    const token = ++looseLiveSeq;
    looseLiveSnap = null;
    setStatusText('Checking live price from R-SOFT PC…');
    ctrl.lookupProduct(canon, canon).then(res => {
      if (token !== looseLiveSeq || normalizeLooseCode(currentItem?.bansal) !== canon) return;
      if (!res || res.status === 'DUPLICATE_IGNORED' || res.status === 'STALE_REJECTED' || res.status === 'CANCELLED' || res.status === 'DISABLED') return;
      if (res.ok && res.status === 'FOUND' && res.product) {
        looseLiveSnap = { ...res.product, verified: true, edited: false };
        customPrice = res.product.sellingPrice;
        if (L$('loosePriceInput')) L$('loosePriceInput').value = customPrice;
        const ts = formatLiveTimestamp(res.product.lookupTimestampMs);
        setStatusText(`R-SOFT LIVE: ₹${res.product.sellingPrice}${ts ? ' · ' + ts : ''} · CODE ${canon}`, 'good');
        renderPreview();
      } else {
        looseLiveSnap = null;
        setStatusText(`⚠ ${getLiveErrorMessage(res)} (Excel/manual price not marked LIVE)`, 'warn');
      }
    });
  }

  function selectProduct(item) {
    currentItem = item;
    looseLiveSnap = null;
    L$('looseSelectProduct').value = item.machine;
    L$('looseMachineCode').value = item.machine;
    L$('looseBansalCode').value = normalizeLooseCode(item.bansal);
    L$('looseGujratiInput').value = item.gujrati;
    L$('looseEnglishInput').value = item.english;

    const prInfo = resolveItemPrice();
    customPrice = prInfo.price;
    L$('loosePriceInput').value = customPrice;
    setStatusText(prInfo.statusText, prInfo.tone);
    renderPreview();
    requestLooseLiveLookup(item);
  }

  function renderPreview() {
    const boardItem = buildActiveBoardItem();
    const typedPrice = L$('loosePriceInput')?.value.trim() || '';
    customPrice = typedPrice;
    copiesCount = Math.max(1, Math.min(300, parseInt(L$('looseCopiesInput')?.value, 10) || 1));

    activePlan = loosePagePlan(boardItem, customPrice, copiesCount);
    const totalPages = activePlan.pagesCount;
    previewIndex = Math.max(0, Math.min(previewIndex, totalPages - 1));

    L$('loosePreviewStatus').textContent = `Sheet ${previewIndex + 1} of ${totalPages} · Code ${boardItem.machine} (${boardItem.english})`;
    L$('looseSheetTag').textContent = `${previewIndex + 1} / ${totalPages}`;
    L$('loosePrevSheet').disabled = previewIndex === 0;
    L$('looseNextSheet').disabled = previewIndex >= totalPages - 1;

    const stage = L$('loosePreviewStage');
    if (stage && activePlan.svgs[previewIndex]) {
      stage.innerHTML = activePlan.svgs[previewIndex];
    }
  }

  function closeLooseResults() {
    const box = L$('looseSearchResults');
    const inp = L$('looseSearchInput');
    if (box) {
      box.classList.add('hidden');
      box.innerHTML = '';
    }
    inp?.setAttribute('aria-expanded', 'false');
  }

  function renderLooseSuggestions(raw) {
    const q = String(raw || '').trim();
    const box = L$('looseSearchResults');
    const inp = L$('looseSearchInput');
    if (!box) return [];
    if (!q) {
      closeLooseResults();
      return [];
    }
    const matches = searchLooseProducts(q, AUREM_LOOSE_MASTER, { limit: 8 });
    if (!matches.length) {
      box.innerHTML = `<div class="loose-live-empty">No loose product matched "${lEsc(q)}"</div>`;
      box.classList.remove('hidden');
      inp?.setAttribute('aria-expanded', 'true');
      return [];
    }
    box.innerHTML = matches.map(m => `
      <button type="button" class="loose-live-item" role="option" data-loose-pick="${lEsc(m.machine)}">
        <span class="loose-live-code">[${lEsc(m.machine)}]</span>
        <span class="loose-live-names"><strong>${lEsc(m.english)}</strong><small>${lEsc(m.gujrati)} · ${lEsc(m.bansal)}</small></span>
      </button>
    `).join('');
    box.classList.remove('hidden');
    inp?.setAttribute('aria-expanded', 'true');
    return matches;
  }

  function findProductByQuery(raw) {
    const q = String(raw || '').trim();
    if (!q) {
      closeLooseResults();
      return;
    }
    const matches = renderLooseSuggestions(q);
    if (matches.length === 1) {
      selectProduct(matches[0]);
      closeLooseResults();
      nToast(`Matched Machine Code ${matches[0].machine}: ${matches[0].english}`);
      return;
    }
    // Check if an exact single machine code or exact Bansal CODE was entered
    const resolved = /^\d+$/.test(q) ? resolveLooseProductQuery(q, getContext()) : null;
    if (resolved && (resolved.machine === q.padStart(2, '0') || resolved.bansal === normalizeLooseCode(q))) {
      selectProduct(resolved);
      closeLooseResults();
      nToast(`Matched Machine Code ${resolved.machine}: ${resolved.english}`);
      return;
    }
    if (matches.length > 1) {
      nToast(`${matches.length} products match — tap one from the list.`);
    } else {
      nToast(`No loose product matched "${q}".`);
    }
  }

  function requireValidExportPrice() {
    const p = L$('loosePriceInput')?.value.trim() || '';
    const cents = parseMoneyCents(p);
    if (cents === null || cents <= 0) {
      nToast('Enter a valid selling price before exporting or printing.');
      L$('loosePriceInput')?.focus();
      return '';
    }
    return p;
  }

  L$('looseSelectProduct')?.addEventListener('change', e => {
    const item = AUREM_LOOSE_MASTER.find(x => x.machine === e.target.value);
    if (item) selectProduct(item);
  });

  L$('looseSearchInput')?.addEventListener('input', e => {
    renderLooseSuggestions(e.target.value);
  });

  L$('looseSearchInput')?.addEventListener('focus', e => {
    if (String(e.target.value || '').trim()) renderLooseSuggestions(e.target.value);
  });

  L$('looseSearchInput')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      findProductByQuery(L$('looseSearchInput').value);
    } else if (e.key === 'Escape') {
      closeLooseResults();
    }
  });

  L$('looseSearchResults')?.addEventListener('click', e => {
    const btn = e.target.closest('[data-loose-pick]');
    if (!btn) return;
    const item = AUREM_LOOSE_MASTER.find(x => x.machine === btn.dataset.loosePick);
    if (!item) return;
    selectProduct(item);
    if (L$('looseSearchInput')) L$('looseSearchInput').value = '';
    closeLooseResults();
    nToast(`Loaded [${item.machine}] ${item.english}`);
  });

  document.addEventListener('click', e => {
    if (!e.target.closest?.('.loose-search-wrap')) closeLooseResults();
  });

  ['looseGujratiInput', 'looseEnglishInput', 'loosePriceInput', 'looseCopiesInput'].forEach(id => {
    L$(id)?.addEventListener('input', () => {
      if (id === 'loosePriceInput' && looseLiveSnap?.verified) {
        const nextDec = parsePositiveDecimal(L$('loosePriceInput')?.value, 4);
        const snapDec = parsePositiveDecimal(looseLiveSnap.effectiveSellingPrice || looseLiveSnap.sellingPrice, 4);
        if (!nextDec || !snapDec || nextDec.scaled !== snapDec.scaled) {
          looseLiveSnap.edited = true;
          setStatusText(`LIVE · Edited (was ₹${looseLiveSnap.effectiveSellingPrice || looseLiveSnap.sellingPrice}) · CODE ${normalizeLooseCode(currentItem?.bansal)}`, 'warn');
        }
      }
      renderPreview();
    });
    L$(id)?.addEventListener('change', renderPreview);
  });

  L$('looseResetPriceBtn')?.addEventListener('click', () => {
    looseLiveSnap = null;
    const canon = normalizeLooseCode(currentItem.bansal);
    const stock = getStockPrice(canon);
    if (stock) {
      customPrice = stock;
      L$('loosePriceInput').value = stock;
      setStatusText(`Reset to REG-STAT stock price: ₹${stock} · CODE ${canon}`, 'good');
      renderPreview();
      nToast(`Reset to REG-STAT stock price ₹${stock}`);
    } else {
      setStatusText(`CODE ${canon} not in current REG-STAT — enter price manually`, 'warn');
      nToast(`Bansal CODE ${canon} not in current REG-STAT import.`);
    }
  });

  L$('looseSaveMemoryBtn')?.addEventListener('click', async () => {
    const p = L$('loosePriceInput').value.trim();
    const dec = parsePositiveDecimal(p, 4);
    if (!dec) {
      nToast('Please enter a valid price');
      return;
    }
    const canon = normalizeLooseCode(currentItem.bansal);
    const unpadded = canon.replace(/^0+/, '');
    if (unpadded && unpadded !== canon) delete priceMemory[unpadded];
    priceMemory[canon] = p;
    priceMemory[currentItem.machine] = p;
    await saveLoosePriceMemory(priceMemory);
    if (looseLiveSnap?.verified) {
      const snapDec = parsePositiveDecimal(looseLiveSnap.effectiveSellingPrice || looseLiveSnap.sellingPrice, 4);
      looseLiveSnap.edited = (!snapDec || dec.scaled !== snapDec.scaled);
      setStatusText(looseLiveSnap.edited
        ? `LIVE · Edited saved: ₹${p} (was ₹${looseLiveSnap.effectiveSellingPrice || looseLiveSnap.sellingPrice}) · CODE ${canon}`
        : `R-SOFT LIVE saved: ₹${p} · CODE ${canon}`, looseLiveSnap.edited ? 'warn' : 'good');
    } else {
      setStatusText(`Custom override saved: ₹${p} · CODE ${canon}`, 'good');
    }
    nToast(`Saved custom price ₹${p} for Machine Code ${currentItem.machine}`);
  });

  L$('loosePrevSheet')?.addEventListener('click', () => {
    previewIndex--;
    renderPreview();
  });

  L$('looseNextSheet')?.addEventListener('click', () => {
    previewIndex++;
    renderPreview();
  });

  L$('loosePdfBtn')?.addEventListener('click', async () => {
    const validPrice = requireValidExportPrice();
    if (!validPrice) return;
    const btn = L$('loosePdfBtn');
    if (btn?.disabled) return;
    if (btn) btn.disabled = true;
    try {
      if (typeof window !== 'undefined' && typeof window.auremEnsureOwnerAccess === 'function') {
        const ok = await window.auremEnsureOwnerAccess();
        if (!ok) return;
      }
      const boardItem = buildActiveBoardItem();
      nToast('Preparing 1/1 Loose Grocery PDF...');
      const descriptors = looseBoardPdfDescriptors(boardItem, validPrice, copiesCount);
      const filename = `AUREM_LOOSE_${boardItem.machine}_${boardItem.english.replace(/\s+/g, '_')}_${Date.now()}.pdf`;
      const progress = (done, total) => {
        if (done === 1 || done === total || done % 5 === 0) nToast(`Preparing PDF · page ${done} of ${total}`);
      };
      await exportDescriptorPdf({
        keyPrefix: 'loose',
        descriptors,
        action: 'save',
        fileName: filename,
        onProgress: progress
      });
      nToast('Loose grocery board PDF saved.');
    } catch (err) {
      nToast('PDF generation failed: ' + err.message);
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  L$('looseShareWaBtn')?.addEventListener('click', async () => {
    const validPrice = requireValidExportPrice();
    if (!validPrice) return;
    const btn = L$('looseShareWaBtn');
    if (btn?.disabled) return;
    if (btn) btn.disabled = true;
    try {
      if (typeof window !== 'undefined' && typeof window.auremEnsureOwnerAccess === 'function') {
        const ok = await window.auremEnsureOwnerAccess();
        if (!ok) return;
      }
      const boardItem = buildActiveBoardItem();
      nToast('Preparing 1/1 Loose Grocery WhatsApp PDF...');
      const descriptors = looseBoardPdfDescriptors(boardItem, validPrice, copiesCount);
      const filename = `AUREM_LOOSE_${boardItem.machine}_${boardItem.english.replace(/\s+/g, '_')}_${Date.now()}.pdf`;
      const progress = (done, total) => {
        if (done === 1 || done === total || done % 5 === 0) nToast(`Preparing PDF · page ${done} of ${total}`);
      };
      await exportDescriptorPdf({
        keyPrefix: 'loose',
        descriptors,
        action: 'share',
        fileName: filename,
        targetPackage: 'whatsapp',
        onProgress: progress
      });
      nToast(window.AUREMNative ? 'Opening WhatsApp with PDF…' : 'WhatsApp sharing is active in installed app');
    } catch (err) {
      nToast('WhatsApp share failed: ' + err.message);
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  L$('loosePrintBtn')?.addEventListener('click', async () => {
    const validPrice = requireValidExportPrice();
    if (!validPrice) return;
    const btn = L$('loosePrintBtn');
    if (btn?.disabled) return;
    if (btn) btn.disabled = true;
    try {
      if (typeof window !== 'undefined' && typeof window.auremEnsureOwnerAccess === 'function') {
        const ok = await window.auremEnsureOwnerAccess();
        if (!ok) return;
      }
      const boardItem = buildActiveBoardItem();
      const title = `AUREM LOOSE GROCERY - ${boardItem.english}`;
      if (window.AUREMNative?.buildAndExecuteVectorPdf || window.AUREMNative?.printPdf) {
        nToast('Preparing print layout…');
        const descriptors = looseBoardPdfDescriptors(boardItem, validPrice, copiesCount);
        await exportDescriptorPdf({
          keyPrefix: 'loose',
          descriptors,
          action: 'print',
          jobTitle: title,
          onProgress: (done, total) => {
            if (done === 1 || done === total || done % 5 === 0) nToast(`Preparing print · page ${done} of ${total}`);
          }
        });
      } else {
        const plan = loosePagePlan(boardItem, validPrice, copiesCount);
        await printPdf(plan.svgs, title, {button: btn});
      }
    } catch (err) {
      nToast('Print error: ' + err.message);
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  window.addEventListener('aurem-master-updated', () => {
    const prInfo = resolveItemPrice();
    const currentInput = L$('loosePriceInput')?.value.trim() || '';
    if (!currentInput || prInfo.source === 'REG-STAT Retail SP') {
      customPrice = prInfo.price;
      if (L$('loosePriceInput')) L$('loosePriceInput').value = customPrice;
      setStatusText(prInfo.statusText, prInfo.tone);
      renderPreview();
    } else if (prInfo.source !== 'Custom Saved Override') {
      setStatusText(prInfo.statusText, prInfo.tone);
    }
  });

  // Initial load with non-destructive canonical leading-zero memory migration
  loadLoosePriceMemory().then(async mem => {
    const migrated = migrateLoosePriceMemory(mem);
    priceMemory = migrated.memory;
    if (migrated.changed) {
      saveLoosePriceMemory(priceMemory).catch(() => {});
    }
    selectProduct(currentItem);
  });
}
