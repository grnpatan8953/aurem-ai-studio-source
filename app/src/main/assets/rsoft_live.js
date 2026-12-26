/* AUREM — R-SOFT Direct Live Price Integration (Web Layer — Phase 2)
 * Pure ES module + optional browser singleton (window.auremLivePrice).
 *
 * Security & correctness posture:
 * - Defaults to LIVE OFF on every fresh session (never persisted across app restarts).
 * - Enforces authorization in BOTH native Android and JS (fails closed when offline,
 *   blocked, revoked, or missing Barcode Generator permission).
 * - Aligned with verified Windows 11 Retail-Soft Version 4.0 Back Office Check Barcode
 *   enquiry workflow (Shift+B) — no SQL access, no R-SOFT API, no DB credentials.
 * - Distinguishes masterRetailPrice, scannedItemRate, and verified effectiveSellingPrice.
 * - Preserves exact decimal monetary values (BigInt fixed-point scale 4; never float-rounded).
 * - Never guesses promotional prices from discount text/rules.
 * - Validates SP vs MRP only on an equivalent quantity and unit basis.
 * - Never returns or labels mock, Excel (REG-STAT), Product Memory, or manual prices as LIVE.
 */

export const LIVE_SCHEMA_VERSION = '2.0';
export const MIN_LIVE_TIMEOUT_MS = 1500;
export const DEFAULT_LIVE_TIMEOUT_MS = 6000;
export const MAX_LIVE_TIMEOUT_MS = 12000;
export const DEFAULT_MAX_SOURCE_AGE_MS = 2 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
const DIGITS_RE = /^\d{5,18}$/;
const CODE9_RE = /^\d{9}$/;
const DECIMAL_RE = /^\d+(?:\.\d{1,4})?$/;
const SCALE_4 = 10000n;

export const LIVE_CONNECTION = Object.freeze({
  DISABLED: 'DISABLED',
  NOT_CONFIGURED: 'NOT_CONFIGURED',
  CONNECTING: 'CONNECTING',
  CONNECTED: 'CONNECTED',
  DISCONNECTED: 'DISCONNECTED',
  BRIDGE_OFFLINE: 'BRIDGE_OFFLINE',
  PC_BUSY: 'PC_BUSY',
  LOOKUP_NOT_READY: 'LOOKUP_NOT_READY',
  UNAUTHORIZED: 'UNAUTHORIZED',
  TIMEOUT: 'TIMEOUT',
  ERROR: 'ERROR',
});

export const PROVENANCE = Object.freeze({
  RSOFT_LIVE: 'RSOFT_LIVE',
  RSOFT_LIVE_EDITED: 'RSOFT_LIVE_EDITED',
  EXCEL_REG_STAT: 'EXCEL_REG_STAT',
  PRODUCT_MEMORY: 'PRODUCT_MEMORY',
  MANUAL: 'MANUAL',
  SAVED_SNAPSHOT: 'SAVED_SNAPSHOT',
  UNKNOWN: 'UNKNOWN',
});

export const PRICE_BASIS = Object.freeze({
  PER_UNIT: 'PER_UNIT',
  TOTAL_FOR_QTY: 'TOTAL_FOR_QTY',
  WEIGHTED_ITEM: 'WEIGHTED_ITEM',
  PACK_TOTAL: 'PACK_TOTAL',
  UNKNOWN: 'UNKNOWN',
});

export const PRICE_COMPARISON = Object.freeze({
  EQUIVALENT_OK: 'EQUIVALENT_OK',
  EQUIVALENT_CONVERTED_OK: 'EQUIVALENT_CONVERTED_OK',
  BASIS_NOT_EQUIVALENT_SKIPPED: 'BASIS_NOT_EQUIVALENT_SKIPPED',
  MRP_ABSENT: 'MRP_ABSENT',
  EXCEEDS_MRP: 'EXCEEDS_MRP',
  AMBIGUOUS_UNIT_BASIS: 'AMBIGUOUS_UNIT_BASIS',
});

export const LIVE_LABELS = Object.freeze({
  en: Object.freeze({
    liveOff: 'LIVE OFF',
    liveOn: 'LIVE ON',
    checking: 'Checking…',
    liveBadge: 'R-SOFT LIVE',
    liveEditedBadge: 'LIVE · Edited',
    liveOnlyHint: 'LIVE only · not in Excel',
    basisSkippedHint: 'SP vs MRP check skipped (qty/unit basis differs)',
    retailRateDiffHint: 'Retail differs from scanned rate',
    excelBadge: 'Excel REG-STAT',
    memoryBadge: 'Product Memory',
    manualBadge: 'Manual Price',
    snapshotBadge: 'Saved Snapshot',
    unknownBadge: 'Unverified Price',
    verifiedAt: 'Checked',
    fetching: 'Checking live price from R-SOFT PC…',
    notConfigured: 'R-SOFT PC bridge is not configured yet. Price not verified live.',
    disconnected: 'Store PC unavailable. Price not verified live.',
    bridgeOffline: 'Windows PC bridge is offline or unreachable.',
    pcBusy: 'Store PC enquiry window is busy. Try again shortly.',
    lookupNotReady: 'Retail-Soft Check Barcode window is not ready.',
    priceAmbiguous: 'Price is ambiguous in Retail-Soft and needs verification.',
    discountUnverified: 'Discount detected without a verified effective selling price.',
    retailRateConflict: 'Master Retail differs from Scanned Item Rate without verified SP.',
    unitMismatch: 'Cannot compare SP against MRP due to mismatched units.',
    ambiguousUnitBasis: 'Multi-qty/weighted item has SP above MRP without clear unit basis.',
    staleTimestamp: 'R-SOFT live reading is stale and was rejected.',
    timeout: 'Store PC did not reply in time. Price not verified live.',
    unauthorized: 'LIVE mode requires owner-approved access and active internet.',
    revoked: 'LIVE mode turned OFF automatically because access changed.',
    notFound: 'Product not found in R-SOFT live lookup.',
    mismatch: 'Live response barcode did not match the scanned product.',
    validationError: 'Live price response failed safety checks.',
    editedHint: 'Manually edited after live lookup.',
    fallbackNotice: 'Existing Excel/manual prices are NOT marked as LIVE.',
    toggleTitle: 'R-SOFT Live Price Mode (Authorized only)',
    pcPendingHint: 'Awaiting Windows PC bridge setup — live lookup inactive.',
  }),
  gu: Object.freeze({
    liveOff: 'LIVE OFF',
    liveOn: 'LIVE ON',
    checking: 'ચકાસી રહ્યા છીએ…',
    liveBadge: 'R-SOFT લાઈવ',
    liveEditedBadge: 'લાઈવ · બદલેલ',
    liveOnlyHint: 'ફક્ત LIVE · Excel માં નથી',
    basisSkippedHint: 'SP અને MRP સરખામણી છોડી છે (જથ્થો/એકમ અલગ)',
    retailRateDiffHint: 'રિટેલ અને સ્કેન કરેલ દર અલગ છે',
    excelBadge: 'Excel REG-STAT',
    memoryBadge: 'પ્રોડક્ટ મેમરી',
    manualBadge: 'મેન્યુઅલ ભાવ',
    snapshotBadge: 'સેવ કરેલ સ્નેપશોટ',
    unknownBadge: 'ચકાસ્યા વગરનો ભાવ',
    verifiedAt: 'સમય',
    fetching: 'R-SOFT PC પરથી લાઈવ ભાવ ચકાસી રહ્યા છીએ…',
    notConfigured: 'R-SOFT PC બ્રિજ હજી સેટ કરેલ નથી. ભાવ લાઈવ ચકાસાયેલ નથી.',
    disconnected: 'સ્ટોર PC ઉપલબ્ધ નથી. ભાવ લાઈવ ચકાસાયેલ નથી.',
    bridgeOffline: 'Windows PC બ્રિજ ઓફલાઈન છે અથવા પહોંચી શકાતું નથી.',
    pcBusy: 'સ્ટોર PC ની તપાસ વિન્ડો વ્યસ્ત છે. થોડી વાર પછી ફરી પ્રયાસ કરો.',
    lookupNotReady: 'Retail-Soft Check Barcode વિન્ડો તૈયાર નથી.',
    priceAmbiguous: 'Retail-Soft માં ભાવ અસ્પષ્ટ છે, ચકાસણી જરૂરી છે.',
    discountUnverified: 'ડિસ્કાઉન્ટ છે પણ ચકાસાયેલ અંતિમ વેચાણ ભાવ મળ્યો નથી.',
    retailRateConflict: 'માસ્ટર રિટેલ અને સ્કેન કરેલ દર અલગ છે, ચકાસાયેલ SP નથી.',
    unitMismatch: 'એકમ અલગ હોવાથી SP અને MRP ની સરખામણી થઈ શકતી નથી.',
    ambiguousUnitBasis: 'વજન/જથ્થાવાળી આઇટમ માટે સ્પષ્ટ એકમ આધાર વગર SP > MRP છે.',
    staleTimestamp: 'R-SOFT લાઈવ ભાવ જૂનો હોવાથી નકારવામાં આવ્યો છે.',
    timeout: 'સ્ટોર PC તરફથી સમયસર જવાબ મળ્યો નથી. ભાવ લાઈવ ચકાસાયેલ નથી.',
    unauthorized: 'LIVE મોડ માટે માલિકની મંજૂરી અને ઇન્ટરનેટ જરૂરી છે.',
    revoked: 'મંજૂરી બદલાતા LIVE મોડ આપોઆપ બંધ થઈ ગયો છે.',
    notFound: 'R-SOFT લાઈવમાં આ પ્રોડક્ટ મળી નથી.',
    mismatch: 'લાઈવ જવાબનો બારકોડ સ્કેન કરેલી પ્રોડક્ટ સાથે મેળ ખાતો નથી.',
    validationError: 'લાઈવ ભાવનો જવાબ ચકાસણીમાં નિષ્ફળ ગયો છે.',
    editedHint: 'લાઈવ ભાવ પછી મેન્યુઅલી બદલેલ છે.',
    fallbackNotice: 'Excel કે મેન્યુઅલ ભાવ LIVE તરીકે બતાવવામાં આવતા નથી.',
    toggleTitle: 'R-SOFT લાઈવ ભાવ મોડ (માત્ર મંજૂર વપરાશકર્તા માટે)',
    pcPendingHint: 'Windows PC બ્રિજ સેટઅપ બાકી છે — લાઈવ ચકાસણી બંધ છે.',
  }),
});

function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

export function clampLiveTimeoutMs(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_LIVE_TIMEOUT_MS;
  return Math.max(MIN_LIVE_TIMEOUT_MS, Math.min(MAX_LIVE_TIMEOUT_MS, Math.round(n)));
}

export function detectLiveUiLang() {
  try {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage?.getItem('aurem-tutorial-lang')
        || window.localStorage?.getItem('aurem-lang')
        || '';
      if (String(saved).toLowerCase().startsWith('gu')) return 'gu';
    }
    if (typeof document !== 'undefined') {
      const docLang = document.documentElement?.lang || '';
      if (String(docLang).toLowerCase().startsWith('gu')) return 'gu';
    }
  } catch (_) {}
  return 'en';
}

export function getLiveLabels(lang = null) {
  const key = (lang || detectLiveUiLang()) === 'gu' ? 'gu' : 'en';
  return LIVE_LABELS[key];
}

export function normalizeLiveBarcode(raw) {
  return String(raw ?? '').trim().replace(/\s+/g, '');
}

export function isValidLiveBarcode(raw) {
  return DIGITS_RE.test(normalizeLiveBarcode(raw));
}

export function normalizeLiveUnit(raw) {
  const key = String(raw ?? '').trim().toUpperCase();
  if (!key) return '';
  if (['KG', 'KGS', 'KILO', 'KILOGRAM'].includes(key)) return 'KG';
  if (['G', 'GM', 'GMS', 'GRAM', 'GRAMS'].includes(key)) return 'G';
  if (['L', 'LT', 'LTR', 'LTRS', 'LITRE', 'LITRES', 'LITER'].includes(key)) return 'LTR';
  if (['ML', 'MLS'].includes(key)) return 'ML';
  if (['PC', 'PCS', 'NO', 'NOS', 'EA', 'EACH', 'UNIT', 'UNITS'].includes(key)) return 'NOS';
  return key.slice(0, 12);
}

export function parsePriceBasis(raw) {
  const key = String(raw ?? '').trim().toUpperCase();
  return Object.prototype.hasOwnProperty.call(PRICE_BASIS, key) ? PRICE_BASIS[key] : PRICE_BASIS.UNKNOWN;
}

/**
 * Exact fixed-point decimal parser using BigInt (scale 4 = 10,000ths of a rupee).
 * Never uses binary floating-point math, so sub-paisa digits (e.g. 143.755) are preserved.
 */
export function parsePositiveDecimal(raw, maxScale = 4) {
  if (raw === null || raw === undefined) return null;
  const cleaned = String(raw).trim().replace(/,/g, '').replace(/₹/g, '').trim();
  if (!cleaned || !DECIMAL_RE.test(cleaned)) return null;
  const [intPart, fracRaw = ''] = cleaned.split('.');
  if (fracRaw.length > maxScale) return null;
  const fracPadded = fracRaw.padEnd(4, '0');
  const scaled = BigInt(intPart) * SCALE_4 + BigInt(fracPadded);
  if (scaled <= 0n) return null;
  const trimmedFrac = fracRaw.replace(/0+$/, '');
  return {
    scaled,
    scale: trimmedFrac.length,
    normalized: trimmedFrac.length === 0 ? String(BigInt(intPart)) : `${BigInt(intPart)}.${trimmedFrac}`,
  };
}

export function formatScaledExactMoney(scaled) {
  if (typeof scaled !== 'bigint' || scaled <= 0n) return '';
  const whole = scaled / SCALE_4;
  const frac4 = String(scaled % SCALE_4).padStart(4, '0');
  const trimmed = frac4.replace(/0+$/, '');
  if (trimmed.length === 0) return whole.toString();
  if (trimmed.length === 1) return `${whole}.${trimmed}0`;
  return `${whole}.${trimmed}`;
}

export function formatExactMoney(rawOrParsed) {
  if (rawOrParsed === null || rawOrParsed === undefined || rawOrParsed === '') return '';
  if (typeof rawOrParsed === 'bigint') return formatScaledExactMoney(rawOrParsed);
  if (typeof rawOrParsed === 'object' && typeof rawOrParsed.scaled === 'bigint') {
    return formatScaledExactMoney(rawOrParsed.scaled);
  }
  const parsed = parsePositiveDecimal(rawOrParsed, 4);
  return parsed ? formatScaledExactMoney(parsed.scaled) : '';
}

export function formatExactQty(parsed) {
  if (!parsed || typeof parsed.scaled !== 'bigint' || parsed.scaled <= 0n) return '';
  return parsed.normalized;
}

export function exactScaledToCentsOrNull(scaled) {
  if (typeof scaled !== 'bigint' || scaled <= 0n) return null;
  if (scaled % 100n !== 0n) return null;
  const cents = scaled / 100n;
  const num = Number(cents);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

/**
 * Legacy helper returning integer paisa/cents ONLY when value is positive and scale <= 2.
 * Never rounds away sub-paisa digits (returns null for e.g. 143.755).
 */
export function parsePositivePriceCents(raw) {
  const parsed = parsePositiveDecimal(raw, 2);
  if (!parsed) return null;
  return exactScaledToCentsOrNull(parsed.scaled);
}

export function formatCentsValue(cents) {
  if (!Number.isFinite(cents) || cents <= 0) return '';
  const whole = Math.floor(cents / 100);
  const frac = cents % 100;
  return frac === 0 ? String(whole) : `${whole}.${String(frac).padStart(2, '0')}`;
}

export function formatLiveTimestamp(tsMs, lang = 'en') {
  const ms = Number(tsMs);
  if (!Number.isFinite(ms) || ms <= 0) return '';
  try {
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString(lang === 'gu' ? 'gu-IN' : 'en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch (_) {
    return '';
  }
}

function hasNonEmptyDiscountSignal(productObj) {
  if (!productObj || typeof productObj !== 'object') return false;
  const fields = [
    productObj.specialDiscountRaw,
    productObj.discountOnMrpRaw,
    productObj.discountPeriodRaw,
    productObj.applicableWeekdaysRaw,
  ];
  return fields.some(val => {
    const t = String(val ?? '').trim().toUpperCase();
    return t !== '' && t !== '0' && t !== '0.0' && t !== '0.00' && t !== 'NONE' && t !== 'NA' && t !== 'N/A' && t !== '-';
  });
}

function compareExactValues(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function evaluateLiveAuthorization(ownerState) {
  if (!ownerState || typeof ownerState !== 'object') {
    return {
      authorized: false,
      code: 'STATE_MISSING',
      message: LIVE_LABELS.en.unauthorized,
    };
  }
  const enforced = ownerState.enforcementActive !== false;
  if (!enforced) {
    return { authorized: true, code: 'ROLLOUT_DISABLED', message: '' };
  }
  const status = String(ownerState.status || '').toUpperCase();
  const offline = !!ownerState.isOfflineError || status === 'OFFLINE' || status === 'NETWORK_UNAVAILABLE';
  if (offline) {
    return { authorized: false, code: 'OFFLINE', message: LIVE_LABELS.en.unauthorized };
  }
  if (ownerState.blocked || status !== 'APPROVED') {
    return {
      authorized: false,
      code: status || 'NOT_APPROVED',
      message: ownerState.message || LIVE_LABELS.en.unauthorized,
    };
  }
  const bp = ownerState.barcodePermission || {};
  const allowed = !!ownerState.barcodeAllowed || !!bp.allowed;
  if (!allowed) {
    return {
      authorized: false,
      code: String(ownerState.barcodeStatus || bp.status || 'PERMISSION_REQUIRED').toUpperCase(),
      message: ownerState.barcodeReason || bp.reason || LIVE_LABELS.en.unauthorized,
    };
  }
  return { authorized: true, code: 'AUTHORIZED', message: '' };
}

export function validateLiveLookupResponse(payload, request = {}, opts = {}) {
  const allowMockForTests = !!opts.allowMockForTests;
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const maxSourceAgeMs = Number.isFinite(opts.maxSourceAgeMs) ? opts.maxSourceAgeMs : DEFAULT_MAX_SOURCE_AGE_MS;
  const reqId = String(request.requestId || '');
  const reqSeq = Number(request.requestSequence || 0);

  if (!payload || typeof payload !== 'object') {
    return { ok: false, status: 'VALIDATION_ERROR', errorCode: 'MALFORMED_PAYLOAD', message: 'Empty or invalid live response.', requestId: reqId, requestSequence: reqSeq };
  }
  if (payload.mock === true && !allowMockForTests) {
    return { ok: false, status: 'VALIDATION_ERROR', errorCode: 'MOCK_REJECTED', message: 'Simulated/mock responses are rejected in production.', requestId: reqId, requestSequence: reqSeq };
  }
  if (String(payload.schemaVersion || '') !== LIVE_SCHEMA_VERSION) {
    return { ok: false, status: 'VALIDATION_ERROR', errorCode: 'UNSUPPORTED_SCHEMA', message: `Unsupported live bridge schema version (${payload.schemaVersion || 'missing'}).`, requestId: reqId, requestSequence: reqSeq };
  }
  if (reqId && payload.requestId && String(payload.requestId) !== reqId) {
    return { ok: false, status: 'STALE_REJECTED', errorCode: 'REQUEST_ID_MISMATCH', message: 'Mismatched live response request ID ignored.', requestId: reqId, requestSequence: reqSeq };
  }
  const respNonce = String(payload.nonce ?? payload.responseNonce ?? '');
  if (request.nonce && respNonce !== String(request.nonce)) {
    return { ok: false, status: 'VALIDATION_ERROR', errorCode: 'NONCE_MISMATCH', message: 'Live response nonce verification failed.', requestId: reqId, requestSequence: reqSeq };
  }

  const status = String(payload.status || '').toUpperCase();
  if (status === 'NOT_FOUND' || status === 'PRODUCT_NOT_FOUND') {
    return { ok: false, status: 'NOT_FOUND', errorCode: 'PRODUCT_NOT_FOUND', message: payload.message || LIVE_LABELS.en.notFound, requestId: reqId, requestSequence: reqSeq, connectionState: payload.connectionState || LIVE_CONNECTION.CONNECTED };
  }
  if (status === 'PC_BUSY') {
    return { ok: false, status: 'PC_BUSY', errorCode: 'PC_BUSY', message: payload.message || LIVE_LABELS.en.pcBusy, requestId: reqId, requestSequence: reqSeq, connectionState: LIVE_CONNECTION.PC_BUSY };
  }
  if (status === 'LOOKUP_NOT_READY') {
    return { ok: false, status: 'LOOKUP_NOT_READY', errorCode: 'LOOKUP_NOT_READY', message: payload.message || LIVE_LABELS.en.lookupNotReady, requestId: reqId, requestSequence: reqSeq, connectionState: LIVE_CONNECTION.LOOKUP_NOT_READY };
  }
  if (status === 'PRICE_AMBIGUOUS') {
    return { ok: false, status: 'PRICE_AMBIGUOUS', errorCode: payload.errorCode || 'PRICE_AMBIGUOUS', message: payload.message || LIVE_LABELS.en.priceAmbiguous, requestId: reqId, requestSequence: reqSeq, connectionState: payload.connectionState || LIVE_CONNECTION.CONNECTED };
  }
  if (status === 'BRIDGE_OFFLINE') {
    return { ok: false, status: 'BRIDGE_OFFLINE', errorCode: payload.errorCode || 'BRIDGE_OFFLINE', message: payload.message || LIVE_LABELS.en.bridgeOffline, requestId: reqId, requestSequence: reqSeq, connectionState: LIVE_CONNECTION.BRIDGE_OFFLINE };
  }
  if (status !== 'FOUND' || payload.ok === false) {
    return {
      ok: false,
      status: status || 'VALIDATION_ERROR',
      errorCode: payload.errorCode || status || 'LIVE_ERROR',
      message: payload.message || LIVE_LABELS.en.validationError,
      requestId: reqId,
      requestSequence: reqSeq,
      connectionState: payload.connectionState || LIVE_CONNECTION.ERROR,
    };
  }

  const prod = payload.product;
  if (!prod || typeof prod !== 'object') {
    return { ok: false, status: 'VALIDATION_ERROR', errorCode: 'MISSING_PRODUCT', message: 'Live response missing product details.', requestId: reqId, requestSequence: reqSeq };
  }
  if (prod.mock === true && !allowMockForTests) {
    return { ok: false, status: 'VALIDATION_ERROR', errorCode: 'MOCK_REJECTED', message: 'Simulated/mock product rejected in production.', requestId: reqId, requestSequence: reqSeq };
  }
  if (prod.priceAmbiguous === true) {
    return { ok: false, status: 'PRICE_AMBIGUOUS', errorCode: 'PRICE_AMBIGUOUS', message: prod.ambiguityReason || LIVE_LABELS.en.priceAmbiguous, requestId: reqId, requestSequence: reqSeq, connectionState: LIVE_CONNECTION.CONNECTED };
  }

  const returnedBarcode = normalizeLiveBarcode(prod.originalBarcode ?? prod.barcode);
  const returnedCode9 = String(prod.bansalCode9 || '').trim();
  if (!CODE9_RE.test(returnedCode9)) {
    return { ok: false, status: 'VALIDATION_ERROR', errorCode: 'INVALID_BANSAL_CODE', message: 'Live product is missing a valid 9-digit Bansal CODE.', requestId: reqId, requestSequence: reqSeq };
  }

  const requestedBarcode = normalizeLiveBarcode(request.barcode);
  const requestedCode9 = String(request.expectedCode9 || '').trim()
    || (requestedBarcode.length === 16 && DIGITS_RE.test(requestedBarcode) ? requestedBarcode.slice(0, 9)
      : (CODE9_RE.test(requestedBarcode) ? requestedBarcode : ''));

  const barcodeMatches = !requestedBarcode
    || (returnedBarcode && returnedBarcode === requestedBarcode)
    || returnedCode9 === requestedBarcode
    || (requestedBarcode.length === 16 && requestedBarcode.slice(0, 9) === returnedCode9);
  const code9Matches = !requestedCode9 || returnedCode9 === requestedCode9;

  if (!barcodeMatches || !code9Matches) {
    return {
      ok: false,
      status: 'BARCODE_MISMATCH',
      errorCode: 'BARCODE_MISMATCH',
      requestedBarcode: requestedBarcode || requestedCode9,
      returnedBarcode: returnedBarcode || returnedCode9,
      message: LIVE_LABELS.en.mismatch,
      requestId: reqId,
      requestSequence: reqSeq,
      connectionState: LIVE_CONNECTION.CONNECTED,
    };
  }

  const productName = String(prod.productName || '').trim().replace(/\s+/g, ' ');
  if (!productName) {
    return { ok: false, status: 'VALIDATION_ERROR', errorCode: 'EMPTY_PRODUCT_NAME', message: 'Live product name is empty.', requestId: reqId, requestSequence: reqSeq };
  }

  // Timestamp & staleness validation
  const rawSourceTs = payload.sourceTimestampMs !== undefined ? payload.sourceTimestampMs : prod.sourceTimestampMs;
  const sourceTs = Number(rawSourceTs);
  if (!Number.isFinite(sourceTs) || sourceTs <= 0 || sourceTs > nowMs + MAX_FUTURE_SKEW_MS) {
    return { ok: false, status: 'VALIDATION_ERROR', errorCode: 'INVALID_TIMESTAMP', message: 'Live response timestamp is missing or invalid.', requestId: reqId, requestSequence: reqSeq };
  }
  if (maxSourceAgeMs > 0 && (nowMs - sourceTs) > maxSourceAgeMs) {
    return { ok: false, status: 'VALIDATION_ERROR', errorCode: 'STALE_SOURCE_TIMESTAMP', message: LIVE_LABELS.en.staleTimestamp, requestId: reqId, requestSequence: reqSeq };
  }

  // Optional metadata (preserve exact decimals and raw enquiry text)
  const itemCode = String(prod.itemCode || '').trim().slice(0, 40);
  const itemQtyRaw = String(prod.itemQty ?? '').trim();
  const itemQtyParsed = itemQtyRaw === '' ? null : parsePositiveDecimal(itemQtyRaw, 4);
  if (itemQtyRaw !== '' && !itemQtyParsed) {
    return { ok: false, status: 'VALIDATION_ERROR', errorCode: 'INVALID_QTY', message: `Invalid item quantity (${itemQtyRaw}).`, requestId: reqId, requestSequence: reqSeq };
  }
  const itemUom = normalizeLiveUnit(prod.itemUom);
  const mrpUom = normalizeLiveUnit(prod.mrpUom || itemUom);
  const spUom = normalizeLiveUnit(prod.spUom || itemUom);
  const wholesaleRaw = String(prod.wholesalePrice ?? '').trim();
  const wholesaleParsed = wholesaleRaw === '' ? null : parsePositiveDecimal(wholesaleRaw, 4);
  const closingStock = String(prod.closingStock ?? '').trim().slice(0, 32);
  const specialDiscountRaw = String(prod.specialDiscountRaw ?? '').trim().slice(0, 160);
  const discountOnMrpRaw = String(prod.discountOnMrpRaw ?? '').trim().slice(0, 160);
  const discountPeriodRaw = String(prod.discountPeriodRaw ?? '').trim().slice(0, 160);
  const applicableWeekdaysRaw = String(prod.applicableWeekdaysRaw ?? '').trim().slice(0, 120);
  const discountVerified = prod.discountVerified === true;

  // Distinguish master retail price, scanned item rate, and verified effective selling price
  const masterRetailRaw = String(prod.masterRetailPrice ?? '').trim();
  const scannedRateRaw = String(prod.scannedItemRate ?? '').trim();
  const effectiveSpRaw = String(prod.effectiveSellingPrice ?? '').trim();
  const legacySpRaw = String(prod.sellingPrice ?? '').trim();
  const mrpRaw = String(prod.mrp ?? '').trim();

  const masterRetailParsed = masterRetailRaw === '' ? null : parsePositiveDecimal(masterRetailRaw, 4);
  if (masterRetailRaw !== '' && !masterRetailParsed) {
    return { ok: false, status: 'VALIDATION_ERROR', errorCode: 'INVALID_MASTER_RETAIL', message: 'Invalid master retail price.', requestId: reqId, requestSequence: reqSeq };
  }
  const scannedRateParsed = scannedRateRaw === '' ? null : parsePositiveDecimal(scannedRateRaw, 4);
  if (scannedRateRaw !== '' && !scannedRateParsed) {
    return { ok: false, status: 'VALIDATION_ERROR', errorCode: 'INVALID_ITEM_RATE', message: 'Invalid scanned item rate.', requestId: reqId, requestSequence: reqSeq };
  }
  const mrpParsed = mrpRaw === '' ? null : parsePositiveDecimal(mrpRaw, 4);
  if (mrpRaw !== '' && !mrpParsed) {
    return { ok: false, status: 'VALIDATION_ERROR', errorCode: 'INVALID_MRP', message: 'Invalid MRP value.', requestId: reqId, requestSequence: reqSeq };
  }

  // Never guess promotional prices from discount text/rules
  if (hasNonEmptyDiscountSignal(prod) && (!discountVerified || (effectiveSpRaw === '' && legacySpRaw === ''))) {
    return {
      ok: false,
      status: 'PRICE_AMBIGUOUS',
      errorCode: 'DISCOUNT_UNVERIFIED',
      message: LIVE_LABELS.en.discountUnverified,
      requestId: reqId,
      requestSequence: reqSeq,
      connectionState: LIVE_CONNECTION.CONNECTED,
    };
  }

  let effectiveSpParsed = null;
  if (effectiveSpRaw !== '') {
    effectiveSpParsed = parsePositiveDecimal(effectiveSpRaw, 4);
    if (!effectiveSpParsed) {
      return { ok: false, status: 'VALIDATION_ERROR', errorCode: 'INVALID_SP', message: 'Invalid effective selling price.', requestId: reqId, requestSequence: reqSeq };
    }
  } else if (masterRetailParsed && scannedRateParsed && masterRetailParsed.scaled !== scannedRateParsed.scaled) {
    return {
      ok: false,
      status: 'PRICE_AMBIGUOUS',
      errorCode: 'RETAIL_RATE_CONFLICT',
      message: `Master Retail (${formatScaledExactMoney(masterRetailParsed.scaled)}) differs from Scanned Item Rate (${formatScaledExactMoney(scannedRateParsed.scaled)}) without a verified effective selling price.`,
      requestId: reqId,
      requestSequence: reqSeq,
      connectionState: LIVE_CONNECTION.CONNECTED,
    };
  } else if (legacySpRaw !== '') {
    effectiveSpParsed = parsePositiveDecimal(legacySpRaw, 4);
    if (!effectiveSpParsed) {
      return { ok: false, status: 'VALIDATION_ERROR', errorCode: 'INVALID_SP', message: 'Invalid selling price.', requestId: reqId, requestSequence: reqSeq };
    }
  } else {
    return {
      ok: false,
      status: 'PRICE_AMBIGUOUS',
      errorCode: 'MISSING_EFFECTIVE_SP',
      message: 'Missing verified effective selling price from Retail-Soft lookup.',
      requestId: reqId,
      requestSequence: reqSeq,
      connectionState: LIVE_CONNECTION.CONNECTED,
    };
  }

  // Equivalent quantity & unit basis validation for SP vs MRP using exact BigInt math
  const priceBasis = parsePriceBasis(prod.priceBasis);
  const mrpBasis = parsePriceBasis(prod.mrpBasis);
  let priceComparisonStatus = PRICE_COMPARISON.EQUIVALENT_OK;

  if (!mrpParsed) {
    priceComparisonStatus = PRICE_COMPARISON.MRP_ABSENT;
  } else {
    const unitsConflict = mrpUom !== '' && spUom !== '' && mrpUom !== spUom;
    const qtyIsNotOne = itemQtyParsed !== null && itemQtyParsed.scaled !== SCALE_4;

    if (unitsConflict) {
      return {
        ok: false,
        status: 'PRICE_AMBIGUOUS',
        errorCode: 'UNIT_MISMATCH',
        message: `Cannot compare selling price (${spUom}) against MRP (${mrpUom}) due to mismatched units.`,
        requestId: reqId,
        requestSequence: reqSeq,
        connectionState: LIVE_CONNECTION.CONNECTED,
      };
    } else if (priceBasis === PRICE_BASIS.TOTAL_FOR_QTY && mrpBasis === PRICE_BASIS.PER_UNIT && itemQtyParsed) {
      // Compare (sp * SCALE_4) vs (mrp * qty) at scale 8 without float rounding
      const spScaled8 = effectiveSpParsed.scaled * SCALE_4;
      const eqMrpScaled8 = mrpParsed.scaled * itemQtyParsed.scaled;
      if (compareExactValues(spScaled8, eqMrpScaled8) > 0) {
        return {
          ok: false,
          status: 'VALIDATION_ERROR',
          errorCode: 'SP_EXCEEDS_MRP',
          message: `Total selling price (${formatScaledExactMoney(effectiveSpParsed.scaled)}) exceeds MRP × Qty.`,
          requestId: reqId,
          requestSequence: reqSeq,
        };
      }
      priceComparisonStatus = PRICE_COMPARISON.EQUIVALENT_CONVERTED_OK;
    } else if (priceBasis === PRICE_BASIS.PER_UNIT && mrpBasis === PRICE_BASIS.TOTAL_FOR_QTY && itemQtyParsed) {
      const eqSpScaled8 = effectiveSpParsed.scaled * itemQtyParsed.scaled;
      const mrpScaled8 = mrpParsed.scaled * SCALE_4;
      if (compareExactValues(eqSpScaled8, mrpScaled8) > 0) {
        return {
          ok: false,
          status: 'VALIDATION_ERROR',
          errorCode: 'SP_EXCEEDS_MRP',
          message: 'Selling price × Qty exceeds pack MRP.',
          requestId: reqId,
          requestSequence: reqSeq,
        };
      }
      priceComparisonStatus = PRICE_COMPARISON.EQUIVALENT_CONVERTED_OK;
    } else if (
      qtyIsNotOne
      && (priceBasis === PRICE_BASIS.WEIGHTED_ITEM || priceBasis === PRICE_BASIS.PACK_TOTAL || priceBasis === PRICE_BASIS.TOTAL_FOR_QTY)
      && mrpBasis === PRICE_BASIS.UNKNOWN
    ) {
      priceComparisonStatus = PRICE_COMPARISON.BASIS_NOT_EQUIVALENT_SKIPPED;
    } else if (
      qtyIsNotOne
      && priceBasis === PRICE_BASIS.UNKNOWN
      && mrpBasis === PRICE_BASIS.UNKNOWN
      && compareExactValues(effectiveSpParsed.scaled, mrpParsed.scaled) > 0
    ) {
      return {
        ok: false,
        status: 'PRICE_AMBIGUOUS',
        errorCode: 'AMBIGUOUS_UNIT_BASIS',
        message: `Multi-qty/weighted item (${itemQtyParsed.normalized}${itemUom ? ' ' + itemUom : ''}) has SP (${formatScaledExactMoney(effectiveSpParsed.scaled)}) > MRP (${formatScaledExactMoney(mrpParsed.scaled)}) without quantity basis.`,
        requestId: reqId,
        requestSequence: reqSeq,
        connectionState: LIVE_CONNECTION.CONNECTED,
      };
    } else if (compareExactValues(effectiveSpParsed.scaled, mrpParsed.scaled) > 0) {
      return {
        ok: false,
        status: 'VALIDATION_ERROR',
        errorCode: 'SP_EXCEEDS_MRP',
        message: `Live selling price (${formatScaledExactMoney(effectiveSpParsed.scaled)}) exceeds MRP (${formatScaledExactMoney(mrpParsed.scaled)}).`,
        requestId: reqId,
        requestSequence: reqSeq,
      };
    }
  }

  const effSpText = formatScaledExactMoney(effectiveSpParsed.scaled);
  const mrpText = mrpParsed ? formatScaledExactMoney(mrpParsed.scaled) : '';
  const masterRetailText = masterRetailParsed ? formatScaledExactMoney(masterRetailParsed.scaled) : '';
  const scannedRateText = scannedRateParsed ? formatScaledExactMoney(scannedRateParsed.scaled) : '';
  const lookupTs = Number(prod.lookupTimestampMs) > 0 ? Number(prod.lookupTimestampMs) : nowMs;
  const finalBarcode = returnedBarcode || requestedBarcode || returnedCode9;

  return {
    ok: true,
    status: 'FOUND',
    requestId: reqId,
    requestSequence: reqSeq,
    connectionState: payload.connectionState || LIVE_CONNECTION.CONNECTED,
    product: {
      barcode: finalBarcode,
      originalBarcode: finalBarcode,
      bansalCode9: returnedCode9,
      itemCode,
      productName: productName.toUpperCase(),
      itemQty: itemQtyParsed ? formatExactQty(itemQtyParsed) : '',
      itemUom,
      mrp: mrpText,
      masterRetailPrice: masterRetailText,
      scannedItemRate: scannedRateText,
      effectiveSellingPrice: effSpText,
      sellingPrice: effSpText,
      wholesalePrice: wholesaleParsed ? formatScaledExactMoney(wholesaleParsed.scaled) : '',
      closingStock,
      specialDiscountRaw,
      discountOnMrpRaw,
      discountPeriodRaw,
      applicableWeekdaysRaw,
      priceBasis,
      mrpBasis,
      mrpUom,
      spUom,
      priceComparisonStatus,
      discountVerified,
      mrpCents: mrpParsed ? (exactScaledToCentsOrNull(mrpParsed.scaled) ?? 0) : 0,
      sellingPriceCents: exactScaledToCentsOrNull(effectiveSpParsed.scaled) ?? 0,
      masterRetailPriceCents: masterRetailParsed ? (exactScaledToCentsOrNull(masterRetailParsed.scaled) ?? 0) : 0,
      scannedItemRateCents: scannedRateParsed ? (exactScaledToCentsOrNull(scannedRateParsed.scaled) ?? 0) : 0,
      sourceTimestampMs: sourceTs,
      lookupTimestampMs: lookupTs,
      provenance: PROVENANCE.RSOFT_LIVE,
      bridgeId: String(payload.bridgeId || prod.bridgeId || ''),
      responseNonce: respNonce,
    },
  };
}

export function deriveBoardPriceProvenance(choice, baseProduct = null, opts = {}) {
  const isHistory = !!opts.isHistory;
  const lang = opts.lang || detectLiveUiLang();
  const labels = getLiveLabels(lang);

  if (isHistory) {
    const snap = choice?.liveSnapshot;
    const ts = Number(snap?.lookupTimestampMs || 0);
    return {
      provenance: PROVENANCE.SAVED_SNAPSHOT,
      label: labels.snapshotBadge,
      tone: 'snap',
      timestampMs: ts,
      edited: !!(snap?.verified && snap?.edited),
      detail: snap?.verified
        ? (snap.edited ? `${labels.snapshotBadge} (${labels.liveEditedBadge})` : `${labels.snapshotBadge} (${labels.liveBadge})`)
        : labels.snapshotBadge,
    };
  }

  const snap = choice?.liveSnapshot;
  if (snap && snap.verified === true && snap.provenance !== PROVENANCE.EXCEL_REG_STAT && snap.provenance !== PROVENANCE.MANUAL) {
    const edited = !!snap.edited;
    const ts = Number(snap.lookupTimestampMs || 0);
    return {
      provenance: edited ? PROVENANCE.RSOFT_LIVE_EDITED : PROVENANCE.RSOFT_LIVE,
      label: edited ? labels.liveEditedBadge : labels.liveBadge,
      tone: edited ? 'edited' : 'live',
      timestampMs: ts,
      edited,
      detail: edited ? labels.editedHint : (ts ? `${labels.verifiedAt} ${formatLiveTimestamp(ts, lang)}` : ''),
    };
  }

  if (choice?.isManual) {
    return { provenance: PROVENANCE.MANUAL, label: labels.manualBadge, tone: 'neutral', timestampMs: 0, edited: false, detail: '' };
  }

  const hasManualOverride = Boolean(
    (choice?.mrpOverride !== undefined && String(choice.mrpOverride).trim() !== '')
    || (choice?.spOverride !== undefined && String(choice.spOverride).trim() !== '')
    || (choice?.mrp !== undefined && String(choice.mrp).trim() !== '')
    || (choice?.sp !== undefined && String(choice.sp).trim() !== '')
  );
  if (hasManualOverride) {
    return { provenance: PROVENANCE.MANUAL, label: labels.manualBadge, tone: 'neutral', timestampMs: 0, edited: false, detail: '' };
  }

  if (baseProduct && (baseProduct.mrp !== undefined || baseProduct.retail !== undefined)) {
    return { provenance: PROVENANCE.EXCEL_REG_STAT, label: labels.excelBadge, tone: 'neutral', timestampMs: 0, edited: false, detail: '' };
  }

  return { provenance: PROVENANCE.UNKNOWN, label: labels.unknownBadge, tone: 'neutral', timestampMs: 0, edited: false, detail: '' };
}

export function getLiveErrorMessage(errObj, lang = null) {
  const labels = getLiveLabels(lang);
  const st = String(errObj?.status || errObj?.connectionState || '').toUpperCase();
  const code = String(errObj?.errorCode || '').toUpperCase();
  if (code === 'DISCOUNT_UNVERIFIED') return labels.discountUnverified;
  if (code === 'RETAIL_RATE_CONFLICT') return labels.retailRateConflict;
  if (code === 'UNIT_MISMATCH') return labels.unitMismatch;
  if (code === 'AMBIGUOUS_UNIT_BASIS') return labels.ambiguousUnitBasis;
  if (code === 'STALE_SOURCE_TIMESTAMP') return labels.staleTimestamp;
  if (st === 'NOT_CONFIGURED') return labels.notConfigured;
  if (st === 'BRIDGE_OFFLINE') return labels.bridgeOffline;
  if (st === 'PC_BUSY') return labels.pcBusy;
  if (st === 'LOOKUP_NOT_READY') return labels.lookupNotReady;
  if (st === 'PRICE_AMBIGUOUS') return errObj?.message || labels.priceAmbiguous;
  if (st === 'DISCONNECTED') return labels.disconnected;
  if (st === 'TIMEOUT') return labels.timeout;
  if (st === 'UNAUTHORIZED') return labels.unauthorized;
  if (st === 'NOT_FOUND' || st === 'PRODUCT_NOT_FOUND') return labels.notFound;
  if (st === 'BARCODE_MISMATCH') return labels.mismatch;
  if (st === 'VALIDATION_ERROR') return errObj?.message || labels.validationError;
  return errObj?.message || labels.disconnected;
}

export function formatLiveBarHtml({ loading = false, choice = null, baseProduct = null, isHistory = false, liveActive = false, lang = null } = {}) {
  const effectiveLang = lang || detectLiveUiLang();
  const labels = getLiveLabels(effectiveLang);

  if (loading && !isHistory) {
    return `<span class="live-prov-pill is-loading">${escHtml(labels.fetching)}</span>`;
  }

  if (isHistory) {
    const p = deriveBoardPriceProvenance(choice, baseProduct, { isHistory: true, lang: effectiveLang });
    const tsTxt = p.timestampMs ? ` · ${escHtml(formatLiveTimestamp(p.timestampMs, effectiveLang))}` : '';
    return `<span class="live-prov-pill is-snap">${escHtml(p.detail)}${tsTxt}</span>`;
  }

  if (choice?.liveError && liveActive) {
    const msg = getLiveErrorMessage(choice.liveError, effectiveLang);
    return `<span class="live-prov-pill is-err">⚠ ${escHtml(msg)}</span><span class="live-bar-meta">${escHtml(labels.fallbackNotice)}</span>`;
  }

  if (choice?.liveSnapshot?.verified) {
    const snap = choice.liveSnapshot;
    const p = deriveBoardPriceProvenance(choice, baseProduct, { isHistory: false, lang: effectiveLang });
    const cls = p.tone === 'edited' ? 'is-edited' : 'is-live';
    const metaParts = [];
    if (p.detail) metaParts.push(p.detail);
    if (choice.liveOnly) metaParts.push(labels.liveOnlyHint);
    if (snap.itemQty) {
      metaParts.push(`${snap.itemQty}${snap.itemUom ? ' ' + snap.itemUom : ''}`);
    }
    if (snap.priceComparisonStatus === PRICE_COMPARISON.BASIS_NOT_EQUIVALENT_SKIPPED) {
      metaParts.push(labels.basisSkippedHint);
    }
    if (snap.masterRetailPrice && snap.scannedItemRate && snap.masterRetailPrice !== snap.scannedItemRate) {
      metaParts.push(`${labels.retailRateDiffHint} (R ₹${snap.masterRetailPrice} / Rate ₹${snap.scannedItemRate})`);
    }
    const meta = metaParts.length ? `<span class="live-bar-meta">${escHtml(metaParts.join(' · '))}</span>` : '';
    return `<span class="live-prov-pill ${cls}">● ${escHtml(p.label)}</span>${meta}`;
  }

  if (liveActive) {
    const p = deriveBoardPriceProvenance(choice, baseProduct, { isHistory: false, lang: effectiveLang });
    return `<span class="live-prov-pill is-neutral">${escHtml(p.label)}</span><span class="live-bar-meta">${escHtml(labels.fallbackNotice)}</span>`;
  }

  return '';
}

export function createLivePriceController(options = {}) {
  const getNativeBridge = options.getNativeBridge || (() => (typeof window !== 'undefined' ? window.AUREMNative : null));
  const getOwnerState = options.getOwnerState || (() => (typeof window !== 'undefined' && typeof window.auremGetOwnerAccessState === 'function' ? window.auremGetOwnerAccessState() : { enforcementActive: false, blocked: false, barcodeAllowed: true }));
  const onStateChange = typeof options.onStateChange === 'function' ? options.onStateChange : (() => {});
  let timeoutMs = clampLiveTimeoutMs(options.timeoutMs);
  const allowMockForTests = !!options.allowMockForTests;
  const nowFn = options.nowFn || (() => Date.now());
  const maxSourceAgeMs = Number.isFinite(options.maxSourceAgeMs) ? options.maxSourceAgeMs : DEFAULT_MAX_SOURCE_AGE_MS;

  let state = {
    liveEnabled: false,
    busy: false,
    connectionState: LIVE_CONNECTION.DISABLED,
    bridgeConfigured: false,
    authorized: false,
    authReasonCode: 'INIT',
    authMessage: '',
    lastMessage: '',
    lastChangedAt: 0,
    timeoutMs,
  };

  let latestSeq = 0;
  let activeLookup = null; // { requestId, seq, key, timer, resolve }
  const pendingToggles = new Map(); // requestId -> { timer, resolve }

  function emitState() {
    const snap = getState();
    onStateChange(snap);
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      try {
        window.dispatchEvent(new CustomEvent('aurem-live-price-state-changed', { detail: snap }));
      } catch (_) {}
    }
    return snap;
  }

  function syncNativeSnapshot() {
    const native = getNativeBridge();
    if (typeof native?.getRSoftLiveState !== 'function') return;
    try {
      const raw = native.getRSoftLiveState();
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (parsed && typeof parsed === 'object') {
        applyNativeState(parsed, false);
      }
    } catch (_) {}
  }

  function getTimeoutMs() {
    return timeoutMs;
  }

  function setTimeoutMs(ms) {
    timeoutMs = clampLiveTimeoutMs(ms);
    state = { ...state, timeoutMs };
    return timeoutMs;
  }

  function getState() {
    const auth = evaluateLiveAuthorization(getOwnerState());
    const effectiveEnabled = state.liveEnabled && auth.authorized;
    return {
      ...state,
      timeoutMs,
      authorized: auth.authorized,
      authReasonCode: auth.code,
      authMessage: auth.message,
      liveEnabled: effectiveEnabled,
    };
  }

  function isLiveActive() {
    const auth = evaluateLiveAuthorization(getOwnerState());
    return state.liveEnabled && auth.authorized;
  }

  function clearActiveLookup(reasonStatus = null, reasonMessage = '') {
    if (!activeLookup) return;
    const prev = activeLookup;
    activeLookup = null;
    if (prev.timer) clearTimeout(prev.timer);
    if (reasonStatus) {
      prev.resolve({
        ok: false,
        status: reasonStatus,
        requestId: prev.requestId,
        requestSequence: prev.seq,
        errorCode: reasonStatus,
        message: reasonMessage || reasonStatus,
        connectionState: state.connectionState,
      });
    }
  }

  function applyNativeState(payload, emit = true) {
    if (!payload || typeof payload !== 'object') return getState();
    const auth = evaluateLiveAuthorization(getOwnerState());
    const nativeAllowed = payload.authorized !== false && auth.authorized;
    const nextEnabled = !!payload.liveEnabled && nativeAllowed;
    if (Number.isFinite(Number(payload.timeoutMs)) && Number(payload.timeoutMs) > 0) {
      timeoutMs = clampLiveTimeoutMs(payload.timeoutMs);
    }
    if (state.liveEnabled && !nextEnabled) {
      clearActiveLookup('UNAUTHORIZED', payload.message || LIVE_LABELS.en.revoked);
    }
    state = {
      ...state,
      liveEnabled: nextEnabled,
      bridgeConfigured: !!payload.bridgeConfigured,
      authorized: nativeAllowed,
      timeoutMs,
      connectionState: payload.connectionState || (nextEnabled ? LIVE_CONNECTION.NOT_CONFIGURED : LIVE_CONNECTION.DISABLED),
      authReasonCode: payload.authReasonCode || auth.code,
      authMessage: payload.authMessage || auth.message,
      lastMessage: typeof payload.message === 'string' ? payload.message : state.lastMessage,
      lastChangedAt: nowFn(),
    };
    return emit ? emitState() : getState();
  }

  function onOwnerAccessChanged(ownerState) {
    const auth = evaluateLiveAuthorization(ownerState);
    if (!auth.authorized && (state.liveEnabled || activeLookup)) {
      clearActiveLookup('UNAUTHORIZED', LIVE_LABELS.en.revoked);
      state = {
        ...state,
        liveEnabled: false,
        authorized: false,
        connectionState: LIVE_CONNECTION.UNAUTHORIZED,
        authReasonCode: auth.code,
        authMessage: auth.message,
        lastMessage: LIVE_LABELS.en.revoked,
        lastChangedAt: nowFn(),
      };
      emitState();
    } else if (auth.authorized !== state.authorized) {
      state = {
        ...state,
        authorized: auth.authorized,
        authReasonCode: auth.code,
        authMessage: auth.message,
        lastChangedAt: nowFn(),
      };
      emitState();
    }
  }

  function handleToggleResult(requestId, payload) {
    const entry = pendingToggles.get(requestId);
    const parsed = typeof payload === 'string' ? (() => { try { return JSON.parse(payload); } catch (_) { return null; } })() : payload;
    state.busy = false;
    if (parsed && typeof parsed === 'object') {
      applyNativeState(parsed, false);
    }
    emitState();
    if (entry) {
      pendingToggles.delete(requestId);
      if (entry.timer) clearTimeout(entry.timer);
      entry.resolve({
        ok: !!(parsed && parsed.ok !== false && state.liveEnabled === entry.requestedEnabled),
        state: getState(),
        message: parsed?.message || state.lastMessage || '',
      });
    }
  }

  function setLiveEnabled(enabled) {
    const target = !!enabled;
    const auth = evaluateLiveAuthorization(getOwnerState());

    if (!target) {
      clearActiveLookup('CANCELLED', 'Live mode turned off.');
      const native = getNativeBridge();
      const reqId = `livetog-${nowFn()}-${Math.random().toString(36).slice(2, 7)}`;
      state = {
        ...state,
        liveEnabled: false,
        busy: false,
        connectionState: auth.authorized ? (state.bridgeConfigured ? LIVE_CONNECTION.DISCONNECTED : LIVE_CONNECTION.DISABLED) : LIVE_CONNECTION.UNAUTHORIZED,
        lastMessage: '',
        lastChangedAt: nowFn(),
      };
      if (typeof native?.setRSoftLiveEnabled === 'function') {
        try { native.setRSoftLiveEnabled(false, reqId); } catch (_) {}
      }
      emitState();
      return Promise.resolve({ ok: true, state: getState(), message: '' });
    }

    if (!auth.authorized) {
      clearActiveLookup('UNAUTHORIZED', auth.message);
      state = {
        ...state,
        liveEnabled: false,
        busy: false,
        connectionState: LIVE_CONNECTION.UNAUTHORIZED,
        authReasonCode: auth.code,
        authMessage: auth.message,
        lastMessage: auth.message || LIVE_LABELS.en.unauthorized,
        lastChangedAt: nowFn(),
      };
      emitState();
      return Promise.resolve({ ok: false, state: getState(), message: state.lastMessage });
    }

    const native = getNativeBridge();
    if (typeof native?.setRSoftLiveEnabled !== 'function') {
      state = {
        ...state,
        liveEnabled: true,
        busy: false,
        bridgeConfigured: false,
        connectionState: LIVE_CONNECTION.NOT_CONFIGURED,
        lastMessage: LIVE_LABELS.en.notConfigured,
        lastChangedAt: nowFn(),
      };
      emitState();
      return Promise.resolve({ ok: true, state: getState(), message: LIVE_LABELS.en.notConfigured });
    }

    const reqId = `livetog-${nowFn()}-${Math.random().toString(36).slice(2, 7)}`;
    state = { ...state, busy: true, connectionState: LIVE_CONNECTION.CONNECTING, lastChangedAt: nowFn() };
    emitState();

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (!pendingToggles.has(reqId)) return;
        pendingToggles.delete(reqId);
        state = {
          ...state,
          busy: false,
          liveEnabled: false,
          connectionState: LIVE_CONNECTION.TIMEOUT,
          lastMessage: LIVE_LABELS.en.timeout,
          lastChangedAt: nowFn(),
        };
        emitState();
        resolve({ ok: false, state: getState(), message: LIVE_LABELS.en.timeout });
      }, Math.max(timeoutMs, 8000));

      pendingToggles.set(reqId, { timer, resolve, requestedEnabled: true });
      try {
        native.setRSoftLiveEnabled(true, reqId);
      } catch (err) {
        clearTimeout(timer);
        pendingToggles.delete(reqId);
        state = {
          ...state,
          busy: false,
          liveEnabled: false,
          connectionState: LIVE_CONNECTION.ERROR,
          lastMessage: err?.message || LIVE_LABELS.en.unauthorized,
          lastChangedAt: nowFn(),
        };
        emitState();
        resolve({ ok: false, state: getState(), message: state.lastMessage });
      }
    });
  }

  function handleLookupResult(requestId, payload) {
    const parsed = typeof payload === 'string' ? (() => { try { return JSON.parse(payload); } catch (_) { return null; } })() : payload;
    if (!activeLookup || activeLookup.requestId !== requestId) {
      return { ignored: true, reason: 'STALE_OR_UNKNOWN' };
    }
    const entry = activeLookup;
    if (entry.seq !== latestSeq) {
      clearActiveLookup('STALE_REJECTED', 'Newer product selected.');
      return { ignored: true, reason: 'STALE_SEQUENCE' };
    }
    activeLookup = null;
    if (entry.timer) clearTimeout(entry.timer);

    const validated = validateLiveLookupResponse(
      parsed,
      { requestId: entry.requestId, requestSequence: entry.seq, barcode: entry.barcode, expectedCode9: entry.expectedCode9 },
      { allowMockForTests, nowMs: nowFn(), maxSourceAgeMs },
    );

    if (validated.connectionState) {
      state = { ...state, connectionState: validated.connectionState, lastChangedAt: nowFn() };
    }
    if (!validated.ok && validated.status === 'UNAUTHORIZED') {
      state = { ...state, liveEnabled: false, authorized: false, connectionState: LIVE_CONNECTION.UNAUTHORIZED, lastMessage: validated.message || LIVE_LABELS.en.revoked, lastChangedAt: nowFn() };
      emitState();
    }
    entry.resolve(validated);
    return validated;
  }

  function lookupProduct(barcodeRaw, expectedCode9Raw = '') {
    const auth = evaluateLiveAuthorization(getOwnerState());
    if (!auth.authorized) {
      if (state.liveEnabled) onOwnerAccessChanged(getOwnerState());
      return Promise.resolve({
        ok: false,
        status: 'UNAUTHORIZED',
        errorCode: auth.code,
        message: auth.message || LIVE_LABELS.en.unauthorized,
        connectionState: LIVE_CONNECTION.UNAUTHORIZED,
      });
    }
    if (!state.liveEnabled) {
      return Promise.resolve({
        ok: false,
        status: 'DISABLED',
        errorCode: 'LIVE_OFF',
        message: 'LIVE mode is OFF.',
        connectionState: LIVE_CONNECTION.DISABLED,
      });
    }

    const barcode = normalizeLiveBarcode(barcodeRaw);
    const expectedCode9 = String(expectedCode9Raw || '').trim();
    if (!isValidLiveBarcode(barcode)) {
      return Promise.resolve({
        ok: false,
        status: 'VALIDATION_ERROR',
        errorCode: 'INVALID_BARCODE',
        message: 'Enter or scan a valid numeric barcode (5-18 digits).',
        connectionState: state.connectionState,
      });
    }

    const dedupeKey = `${barcode}|${expectedCode9}`;
    if (activeLookup && activeLookup.key === dedupeKey) {
      return Promise.resolve({
        ok: false,
        status: 'DUPLICATE_IGNORED',
        errorCode: 'DUPLICATE_REQUEST',
        barcode,
        message: 'Duplicate live lookup already in progress.',
        connectionState: state.connectionState,
      });
    }

    const native = getNativeBridge();
    if (typeof native?.lookupRSoftLivePrice !== 'function') {
      state = { ...state, bridgeConfigured: false, connectionState: LIVE_CONNECTION.NOT_CONFIGURED, lastChangedAt: nowFn() };
      emitState();
      return Promise.resolve({
        ok: false,
        status: 'NOT_CONFIGURED',
        errorCode: 'BRIDGE_NOT_CONFIGURED',
        message: LIVE_LABELS.en.notConfigured,
        connectionState: LIVE_CONNECTION.NOT_CONFIGURED,
      });
    }

    if (activeLookup) {
      const prevId = activeLookup.requestId;
      clearActiveLookup('CANCELLED', 'Replaced by newer product scan.');
      try { native.cancelRSoftLiveLookup?.(prevId); } catch (_) {}
    }

    const seq = ++latestSeq;
    const requestId = `live-${seq}-${nowFn()}-${Math.random().toString(36).slice(2, 6)}`;

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (!activeLookup || activeLookup.requestId !== requestId) return;
        activeLookup = null;
        try { native.cancelRSoftLiveLookup?.(requestId); } catch (_) {}
        state = { ...state, connectionState: LIVE_CONNECTION.TIMEOUT, lastMessage: LIVE_LABELS.en.timeout, lastChangedAt: nowFn() };
        emitState();
        resolve({
          ok: false,
          status: 'TIMEOUT',
          errorCode: 'REQUEST_TIMEOUT',
          requestId,
          requestSequence: seq,
          message: LIVE_LABELS.en.timeout,
          connectionState: LIVE_CONNECTION.TIMEOUT,
        });
      }, timeoutMs);

      activeLookup = { requestId, seq, key: dedupeKey, barcode, expectedCode9, timer, resolve };
      try {
        native.lookupRSoftLivePrice(barcode, expectedCode9, requestId);
      } catch (err) {
        clearTimeout(timer);
        if (activeLookup?.requestId === requestId) activeLookup = null;
        resolve({
          ok: false,
          status: 'DISCONNECTED',
          errorCode: 'BRIDGE_ERROR',
          requestId,
          requestSequence: seq,
          message: err?.message || LIVE_LABELS.en.disconnected,
          connectionState: LIVE_CONNECTION.DISCONNECTED,
        });
      }
    });
  }

  function cancelActiveLookup() {
    if (!activeLookup) return;
    const prevId = activeLookup.requestId;
    clearActiveLookup('CANCELLED', 'Cancelled.');
    try { getNativeBridge()?.cancelRSoftLiveLookup?.(prevId); } catch (_) {}
  }

  return {
    getState,
    isLiveActive,
    getTimeoutMs,
    setTimeoutMs,
    syncNativeSnapshot,
    setLiveEnabled,
    lookupProduct,
    cancelActiveLookup,
    onOwnerAccessChanged,
    handleNativeStateChanged: (payload) => applyNativeState(payload, true),
    handleToggleResult,
    handleLookupResult,
  };
}

// Install global browser singleton only when running in a browser/WebView
if (typeof window !== 'undefined' && !window.auremLivePrice) {
  const controller = createLivePriceController();
  window.auremLivePrice = controller;
  window.onAuremLivePriceToggleResult = (requestId, payload) => controller.handleToggleResult(requestId, payload);
  window.onAuremLivePriceStateChanged = (payload) => controller.handleNativeStateChanged(payload);
  window.onAuremLivePriceResult = (requestId, payload) => controller.handleLookupResult(requestId, payload);
  window.addEventListener('aurem-owner-access-changed', (e) => {
    controller.onOwnerAccessChanged(e?.detail || null);
  });
}
