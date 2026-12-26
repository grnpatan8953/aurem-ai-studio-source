import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  LIVE_SCHEMA_VERSION,
  MIN_LIVE_TIMEOUT_MS,
  DEFAULT_LIVE_TIMEOUT_MS,
  MAX_LIVE_TIMEOUT_MS,
  PRICE_COMPARISON,
  PROVENANCE,
  LIVE_CONNECTION,
  LIVE_LABELS,
  clampLiveTimeoutMs,
  evaluateLiveAuthorization,
  validateLiveLookupResponse,
  deriveBoardPriceProvenance,
  formatLiveBarHtml,
  getLiveErrorMessage,
  createLivePriceController,
  parsePositiveDecimal,
  parsePositivePriceCents,
} from '../../main/assets/rsoft_live.js';

const approvedOwner = (overrides = {}) => ({
  enforcementActive: true,
  status: 'APPROVED',
  blocked: false,
  isOfflineError: false,
  barcodeAllowed: true,
  barcodeStatus: 'APPROVED',
  barcodeReason: '',
  ...overrides,
});

const assetsDir = path.resolve(import.meta.dirname, '../../main/assets');

test('LIVE defaults OFF and enforces fail-closed authorization', async () => {
  let owner = approvedOwner({ barcodeAllowed: false, barcodeStatus: 'NONE' });
  const ctrl = createLivePriceController({
    getOwnerState: () => owner,
    getNativeBridge: () => null,
  });

  assert.equal(ctrl.getState().liveEnabled, false);
  assert.equal(ctrl.isLiveActive(), false);

  const denied = await ctrl.setLiveEnabled(true);
  assert.equal(denied.ok, false);
  assert.equal(ctrl.isLiveActive(), false);
  assert.equal(ctrl.getState().connectionState, LIVE_CONNECTION.UNAUTHORIZED);

  owner = approvedOwner({ isOfflineError: true, status: 'OFFLINE' });
  const offlineRes = await ctrl.setLiveEnabled(true);
  assert.equal(offlineRes.ok, false);
  assert.equal(ctrl.isLiveActive(), false);

  owner = approvedOwner({ blocked: true, status: 'REVOKED' });
  const blockedRes = await ctrl.setLiveEnabled(true);
  assert.equal(blockedRes.ok, false);
  assert.equal(ctrl.isLiveActive(), false);
});

test('Authorized toggle activates session state, persists across tab views, and returns NOT_CONFIGURED without mock prices', async () => {
  const owner = approvedOwner();
  const ctrl = createLivePriceController({
    getOwnerState: () => owner,
    getNativeBridge: () => null,
  });

  const onRes = await ctrl.setLiveEnabled(true);
  assert.equal(onRes.ok, true);
  assert.equal(ctrl.isLiveActive(), true);
  assert.equal(ctrl.getState().connectionState, LIVE_CONNECTION.NOT_CONFIGURED);

  // Calling lookup with no configured PC bridge returns NOT_CONFIGURED, never mock data
  const lookup = await ctrl.lookupProduct('013005586', '013005586');
  assert.equal(lookup.ok, false);
  assert.equal(lookup.status, 'NOT_CONFIGURED');
  assert.equal(lookup.product, undefined);

  // State stays ON until explicitly turned off or revoked
  assert.equal(ctrl.isLiveActive(), true);
  await ctrl.setLiveEnabled(false);
  assert.equal(ctrl.isLiveActive(), false);

  const offLookup = await ctrl.lookupProduct('013005586', '013005586');
  assert.equal(offLookup.ok, false);
  assert.equal(offLookup.status, 'DISABLED');
});

test('Revocation automatically turns LIVE OFF and cancels active lookups', async () => {
  let owner = approvedOwner();
  let cancelledId = '';
  const native = {
    setRSoftLiveEnabled(enabled, reqId) {
      queueMicrotask(() => ctrl.handleToggleResult(reqId, {
        ok: true,
        liveEnabled: enabled,
        authorized: true,
        bridgeConfigured: true,
        connectionState: enabled ? LIVE_CONNECTION.CONNECTED : LIVE_CONNECTION.DISABLED,
      }));
    },
    lookupRSoftLivePrice() {},
    cancelRSoftLiveLookup(reqId) { cancelledId = reqId; },
  };
  const ctrl = createLivePriceController({
    getOwnerState: () => owner,
    getNativeBridge: () => native,
    timeoutMs: 2000,
  });

  await ctrl.setLiveEnabled(true);
  assert.equal(ctrl.isLiveActive(), true);

  const lookupPromise = ctrl.lookupProduct('013005586', '013005586');
  owner = approvedOwner({ barcodeAllowed: false, barcodeStatus: 'REVOKED' });
  ctrl.onOwnerAccessChanged(owner);

  const res = await lookupPromise;
  assert.equal(ctrl.isLiveActive(), false);
  assert.equal(ctrl.getState().connectionState, LIVE_CONNECTION.UNAUTHORIZED);
  assert.equal(res.status, 'UNAUTHORIZED');
  assert.equal(cancelledId, '');
});

test('Handles rapid scans, duplicate in-flight dedupe, stale async response rejection, and timeout', async () => {
  const owner = approvedOwner();
  const captured = [];
  const now = Date.now();
  const native = {
    setRSoftLiveEnabled(enabled, reqId) {
      queueMicrotask(() => ctrl.handleToggleResult(reqId, {
        ok: true,
        liveEnabled: enabled,
        authorized: true,
        bridgeConfigured: true,
        connectionState: LIVE_CONNECTION.CONNECTED,
      }));
    },
    lookupRSoftLivePrice(barcode, expectedCode9, reqId) {
      captured.push({ barcode, expectedCode9, reqId });
    },
    cancelRSoftLiveLookup() {},
  };

  const ctrl = createLivePriceController({
    getOwnerState: () => owner,
    getNativeBridge: () => native,
    timeoutMs: MIN_LIVE_TIMEOUT_MS,
  });
  await ctrl.setLiveEnabled(true);

  const pA = ctrl.lookupProduct('011111111', '011111111');
  const dup = await ctrl.lookupProduct('011111111', '011111111');
  assert.equal(dup.status, 'DUPLICATE_IGNORED');

  const pB = ctrl.lookupProduct('022222222', '022222222');
  const resA = await pA;
  assert.equal(resA.status, 'CANCELLED');

  // Late response for A must be ignored
  const staleOutcome = ctrl.handleLookupResult(captured[0].reqId, {
    ok: true,
    schemaVersion: LIVE_SCHEMA_VERSION,
    status: 'FOUND',
    sourceTimestampMs: now,
    product: {
      barcode: '011111111',
      bansalCode9: '011111111',
      productName: 'STALE ITEM',
      mrp: '100',
      sellingPrice: '90',
    },
  });
  assert.equal(staleOutcome.ignored, true);

  // Valid response for B succeeds
  ctrl.handleLookupResult(captured[1].reqId, {
    ok: true,
    schemaVersion: LIVE_SCHEMA_VERSION,
    status: 'FOUND',
    connectionState: LIVE_CONNECTION.CONNECTED,
    sourceTimestampMs: now,
    product: {
      barcode: '022222222',
      bansalCode9: '022222222',
      productName: 'FRESH ITEM',
      mrp: '199',
      sellingPrice: '149',
      lookupTimestampMs: now,
    },
  });
  const resB = await pB;
  assert.equal(resB.ok, true);
  assert.equal(resB.product.productName, 'FRESH ITEM');
  assert.equal(resB.product.provenance, PROVENANCE.RSOFT_LIVE);

  // Timeout triggers cleanly (clamped to MIN_LIVE_TIMEOUT_MS = 1500ms)
  const pTimeout = await ctrl.lookupProduct('033333333', '033333333');
  assert.equal(pTimeout.ok, false);
  assert.equal(pTimeout.status, 'TIMEOUT');
});

test('Validator rejects mock flag, mismatched barcode, invalid prices, and accepts 16-digit prefix9 match', () => {
  const now = 1_700_000_001_000;
  const req = { requestId: 'r1', barcode: '0130055860014300', expectedCode9: '013005586' };

  const ok = validateLiveLookupResponse({
    ok: true,
    schemaVersion: '2.0',
    requestId: 'r1',
    status: 'FOUND',
    sourceTimestampMs: now - 1000,
    product: {
      barcode: '013005586',
      bansalCode9: '013005586',
      productName: 'BANSAL ITEM',
      mrp: '200',
      sellingPrice: '143',
    },
  }, req, { nowMs: now });
  assert.equal(ok.ok, true);
  assert.equal(ok.product.mrpCents, 20000);
  assert.equal(ok.product.sellingPriceCents, 14300);

  const mock = validateLiveLookupResponse({
    ok: true,
    schemaVersion: '2.0',
    mock: true,
    status: 'FOUND',
    sourceTimestampMs: now - 1000,
    product: { barcode: '013005586', bansalCode9: '013005586', productName: 'FAKE', mrp: '100', sellingPrice: '50' },
  }, req, { nowMs: now });
  assert.equal(mock.ok, false);
  assert.equal(mock.errorCode, 'MOCK_REJECTED');

  const mismatch = validateLiveLookupResponse({
    ok: true,
    schemaVersion: '2.0',
    status: 'FOUND',
    sourceTimestampMs: now - 1000,
    product: { barcode: '099999999', bansalCode9: '099999999', productName: 'WRONG', mrp: '100', sellingPrice: '50' },
  }, req, { nowMs: now });
  assert.equal(mismatch.status, 'BARCODE_MISMATCH');

  const badPrice = validateLiveLookupResponse({
    ok: true,
    schemaVersion: '2.0',
    status: 'FOUND',
    sourceTimestampMs: now - 1000,
    product: { barcode: '013005586', bansalCode9: '013005586', productName: 'BAD PRICE', mrp: '100', sellingPrice: '120' },
  }, req, { nowMs: now });
  assert.equal(badPrice.errorCode, 'SP_EXCEEDS_MRP');

  assert.equal(parsePositivePriceCents('0'), null);
  assert.equal(parsePositivePriceCents('-10'), null);
  assert.equal(parsePositivePriceCents('143.50'), 14350);
  assert.equal(parsePositivePriceCents('143.755'), null);
});

test('Phase 2: price roles, exact decimals, unverified discounts, staleness, basis equivalence, and error states', () => {
  const now = 1_700_000_001_000;
  const req = { requestId: 'r2', barcode: '0001234560014375', expectedCode9: '000123456' };

  // Retail vs Item Rate conflict without effectiveSellingPrice -> PRICE_AMBIGUOUS
  const conflict = validateLiveLookupResponse({
    schemaVersion: '2.0',
    requestId: 'r2',
    status: 'FOUND',
    sourceTimestampMs: now - 500,
    product: {
      originalBarcode: '0001234560014375',
      bansalCode9: '000123456',
      productName: 'OIL',
      mrp: '199',
      masterRetailPrice: '160',
      scannedItemRate: '150',
    },
  }, req, { nowMs: now });
  assert.equal(conflict.status, 'PRICE_AMBIGUOUS');
  assert.equal(conflict.errorCode, 'RETAIL_RATE_CONFLICT');

  // Exact sub-paisa decimal preserved without rounding
  const exact = validateLiveLookupResponse({
    schemaVersion: '2.0',
    requestId: 'r2',
    status: 'FOUND',
    sourceTimestampMs: now - 500,
    product: {
      originalBarcode: '0001234560014375',
      bansalCode9: '000123456',
      productName: 'OIL',
      itemCode: 'I-1',
      itemQty: '0.500',
      itemUom: 'KGS',
      mrp: '199.50',
      masterRetailPrice: '160',
      scannedItemRate: '150',
      effectiveSellingPrice: '143.755',
      specialDiscountRaw: '5% OFF',
      discountVerified: true,
    },
  }, req, { nowMs: now });
  assert.equal(exact.ok, true);
  assert.equal(exact.product.originalBarcode, '0001234560014375');
  assert.equal(exact.product.effectiveSellingPrice, '143.755');
  assert.equal(exact.product.sellingPriceCents, 0);
  assert.equal(exact.product.itemUom, 'KG');
  assert.equal(parsePositiveDecimal('143.755').scaled > parsePositiveDecimal('143.75').scaled, true);

  // Unverified discount text rejected
  const discUnver = validateLiveLookupResponse({
    schemaVersion: '2.0',
    requestId: 'r2',
    status: 'FOUND',
    sourceTimestampMs: now - 500,
    product: {
      barcode: '0001234560014375',
      bansalCode9: '000123456',
      productName: 'SOAP',
      mrp: '100',
      sellingPrice: '90',
      specialDiscountRaw: '10% OFF',
      discountVerified: false,
    },
  }, req, { nowMs: now });
  assert.equal(discUnver.status, 'PRICE_AMBIGUOUS');
  assert.equal(discUnver.errorCode, 'DISCOUNT_UNVERIFIED');

  // Stale timestamp rejected
  const stale = validateLiveLookupResponse({
    schemaVersion: '2.0',
    requestId: 'r2',
    status: 'FOUND',
    sourceTimestampMs: now - 180_000,
    product: { barcode: '0001234560014375', bansalCode9: '000123456', productName: 'OLD', mrp: '100', sellingPrice: '90' },
  }, req, { nowMs: now });
  assert.equal(stale.errorCode, 'STALE_SOURCE_TIMESTAMP');

  // TOTAL_FOR_QTY vs PER_UNIT equivalence
  const eqOk = validateLiveLookupResponse({
    schemaVersion: '2.0',
    requestId: 'r2',
    status: 'FOUND',
    sourceTimestampMs: now - 500,
    product: {
      barcode: '0001234560014375',
      bansalCode9: '000123456',
      productName: 'PACK',
      itemQty: '2',
      itemUom: 'PCS',
      mrp: '100',
      sellingPrice: '180',
      priceBasis: 'TOTAL_FOR_QTY',
      mrpBasis: 'PER_UNIT',
    },
  }, req, { nowMs: now });
  assert.equal(eqOk.ok, true);
  assert.equal(eqOk.product.priceComparisonStatus, PRICE_COMPARISON.EQUIVALENT_CONVERTED_OK);

  const unitConflict = validateLiveLookupResponse({
    schemaVersion: '2.0',
    requestId: 'r2',
    status: 'FOUND',
    sourceTimestampMs: now - 500,
    product: {
      barcode: '0001234560014375',
      bansalCode9: '000123456',
      productName: 'RICE',
      mrp: '100',
      sellingPrice: '90',
      spUom: 'KG',
      mrpUom: 'G',
    },
  }, req, { nowMs: now });
  assert.equal(unitConflict.errorCode, 'UNIT_MISMATCH');

  // Weighted item with unknown MRP basis skipped
  const weighted = validateLiveLookupResponse({
    schemaVersion: '2.0',
    requestId: 'r2',
    status: 'FOUND',
    sourceTimestampMs: now - 500,
    product: {
      barcode: '0001234560014375',
      bansalCode9: '000123456',
      productName: 'DAL',
      itemQty: '1.500',
      itemUom: 'KG',
      mrp: '100',
      sellingPrice: '150',
      priceBasis: 'WEIGHTED_ITEM',
      mrpBasis: 'UNKNOWN',
    },
  }, req, { nowMs: now });
  assert.equal(weighted.ok, true);
  assert.equal(weighted.product.priceComparisonStatus, PRICE_COMPARISON.BASIS_NOT_EQUIVALENT_SKIPPED);

  // Error statuses + bilingual EN/GU labels
  for (const st of ['PC_BUSY', 'LOOKUP_NOT_READY', 'PRODUCT_NOT_FOUND', 'PRICE_AMBIGUOUS', 'BRIDGE_OFFLINE']) {
    const r = validateLiveLookupResponse({ schemaVersion: '2.0', requestId: 'r2', status: st }, req, { nowMs: now });
    assert.equal(r.ok, false);
    assert.ok(getLiveErrorMessage(r, 'en').length > 0);
    assert.ok(getLiveErrorMessage(r, 'gu').length > 0);
  }

  // Timeout clamping
  assert.equal(DEFAULT_LIVE_TIMEOUT_MS, 6000);
  assert.equal(clampLiveTimeoutMs(500), MIN_LIVE_TIMEOUT_MS);
  assert.equal(clampLiveTimeoutMs(99999), MAX_LIVE_TIMEOUT_MS);
  assert.equal(clampLiveTimeoutMs(7500), 7500);
});

test('Provenance never marks Excel, Product Memory, Manual, or History snapshots as LIVE', () => {
  const excelProv = deriveBoardPriceProvenance({}, { mrp: '100', retail: '90' }, { lang: 'en' });
  assert.equal(excelProv.provenance, PROVENANCE.EXCEL_REG_STAT);
  assert.doesNotMatch(excelProv.label, /LIVE/i);

  const manualProv = deriveBoardPriceProvenance({ mrpOverride: '120', spOverride: '99' }, { mrp: '100', retail: '90' }, { lang: 'en' });
  assert.equal(manualProv.provenance, PROVENANCE.MANUAL);
  assert.doesNotMatch(manualProv.label, /LIVE/i);

  const liveProv = deriveBoardPriceProvenance({
    liveSnapshot: { verified: true, edited: false, provenance: 'RSOFT_LIVE', lookupTimestampMs: Date.now() },
  }, null, { lang: 'en' });
  assert.equal(liveProv.provenance, PROVENANCE.RSOFT_LIVE);

  const editedProv = deriveBoardPriceProvenance({
    liveSnapshot: { verified: true, edited: true, provenance: 'RSOFT_LIVE', lookupTimestampMs: Date.now() },
  }, null, { lang: 'gu' });
  assert.equal(editedProv.provenance, PROVENANCE.RSOFT_LIVE_EDITED);
  assert.equal(editedProv.label, LIVE_LABELS.gu.liveEditedBadge);

  const histProv = deriveBoardPriceProvenance({
    liveSnapshot: { verified: true, edited: false, provenance: 'RSOFT_LIVE', lookupTimestampMs: Date.now() },
  }, null, { isHistory: true, lang: 'en' });
  assert.equal(histProv.provenance, PROVENANCE.SAVED_SNAPSHOT);

  const errHtml = formatLiveBarHtml({
    choice: { liveError: { status: 'NOT_CONFIGURED' } },
    liveActive: true,
    lang: 'en',
  });
  assert.match(errHtml, /not configured/i);
  assert.match(errHtml, /NOT marked as LIVE/);

  const liveOnlyHtml = formatLiveBarHtml({
    choice: {
      liveOnly: true,
      liveSnapshot: {
        verified: true,
        edited: false,
        itemQty: '0.5',
        itemUom: 'KG',
        priceComparisonStatus: PRICE_COMPARISON.BASIS_NOT_EQUIVALENT_SKIPPED,
        lookupTimestampMs: Date.now(),
      },
    },
    liveActive: true,
    lang: 'en',
  });
  assert.match(liveOnlyHtml, /LIVE only/);
  assert.match(liveOnlyHtml, /0\.5 KG/);
});

test('LIVE toggle exists ONLY inside Barcode Generator, LIVE-only lookup paths exist, and rsoft_live.js is registered in sw.js', () => {
  const inventorySrc = fs.readFileSync(path.join(assetsDir, 'inventory.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(assetsDir, 'app.js'), 'utf8');
  const noncoreSrc = fs.readFileSync(path.join(assetsDir, 'noncore.js'), 'utf8');
  const looseSrc = fs.readFileSync(path.join(assetsDir, 'loose_grocery.js'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(assetsDir, 'index.html'), 'utf8');
  const swSrc = fs.readFileSync(path.join(assetsDir, 'sw.js'), 'utf8');

  assert.match(inventorySrc, /id="invLivePriceToggle"/);
  assert.match(inventorySrc, /id="invBcFormCard"/);
  assert.doesNotMatch(appSrc, /invLivePriceToggle|setLiveEnabled\(/);
  assert.doesNotMatch(noncoreSrc, /invLivePriceToggle|setLiveEnabled\(/);
  assert.doesNotMatch(looseSrc, /invLivePriceToggle|setLiveEnabled\(/);
  assert.doesNotMatch(indexHtml, /invLivePriceToggle/);
  assert.match(appSrc, /requestCoreLiveLookupByBarcode/);
  assert.match(appSrc, /liveOnly:!excelProd/);
  assert.match(noncoreSrc, /requestNonCoreLiveLookupByBarcode/);
  assert.match(noncoreSrc, /liveOnly:!excelProd/);
  assert.match(noncoreSrc, /!c\.liveOnly/);
  assert.match(swSrc, /\.\/rsoft_live\.js/);
  assert.match(indexHtml, /id="coreLivePriceBar"/);
  assert.match(noncoreSrc, /id="nLivePriceBar"/);
  assert.equal(evaluateLiveAuthorization(approvedOwner({ enforcementActive: false })).authorized, true);
});
