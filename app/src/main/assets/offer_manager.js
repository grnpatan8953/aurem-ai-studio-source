/* ============================================================================
 * AUREM — Offer Manager (Price Comparison + Automatic FOCUS & Transitions)
 * ----------------------------------------------------------------------------
 * - Shared bounding-box table OCR for photos/screenshots.
 * - Automatic single CORE FOCUS and NON-CORE FOCUS groups from active imports.
 * - Compact comparison rows (tap to expand details), unmatched required SP,
 *   delete saved offers (never deletes active FOCUS datasets), and embedded
 *   FOCUS Transition view (CODE + Offer SP only).
 * Preserves existing IndexedDB keys (`auremOfferCampaignsV1`,
 * `auremOfferTasksV1`, `auremOfferImportHistoryV1`).
 * ============================================================================ */

import { parseDelimited, detectTextEncoding } from './core.js';
import { parseXlsxAll, buildXlsxBytes } from './xlsx.js';
import {
  OFFER_STORAGE_KEYS,
  CAMPAIGN_TYPES,
  escapeHtml,
  getLocalTodayIso,
  formatDisplayDate,
  addDaysIso,
  validateCampaignDates,
  detectCombinedSummarySheets,
  deduplicateImportedItems,
  buildCampaignAndTasks,
  replaceCampaignTasks,
  buildOfferGroups,
  isLegacyBinaryXls,
  parseHtmlTableRows
} from './offer_manager_helpers.js';
import { runTableOcr, parseOcrTablePayload } from './ocr_table_parser.js';
import {
  FOCUS_STORAGE_KEYS,
  extractFocusOfferEntriesFromSheets,
  compareFocusTransitions,
  buildFocusTransitionWorkbookSheets,
  buildFocusTransitionShareText
} from './focus_transition.js';
import {
  PERMANENT_STORAGE_KEY,
  extractPermanentEntriesFromSheets,
  comparePermanentOffers
} from './permanent_offers.js';
import { shareReportsBundle } from './report_share.js';
import { uint8ArrayToBase64 } from './backup.js';
import {
  DEFAULT_REMINDER_TIME,
  buildReminderTimestampMs,
  scheduleSharedReminder,
  cancelSharedReminder
} from './reminders.js';

const DB_NAME = 'AUREM_Offline_Data';
const STORE_NAME = 'data';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const TRASH_ICON_SVG = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>';

function openOfferDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME);
      }
    };
    req.onerror = () => reject(req.error || Error('Could not open AUREM IndexedDB storage.'));
    req.onsuccess = () => resolve(req.result);
  });
}

async function readOfferDataFromDb() {
  const db = await openOfferDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const out = {
        campaigns: [],
        tasks: [],
        imports: [],
        focusSnapshots: { core: null, noncore: null },
        focusTransitions: { core: null, noncore: null, history: [] },
        permanentSnapshot: null
      };
      const r1 = store.get(OFFER_STORAGE_KEYS.campaigns);
      const r2 = store.get(OFFER_STORAGE_KEYS.tasks);
      const r3 = store.get(OFFER_STORAGE_KEYS.imports);
      const r4 = store.get(FOCUS_STORAGE_KEYS.snapshots);
      const r5 = store.get(FOCUS_STORAGE_KEYS.transitions);
      const r6 = store.get(PERMANENT_STORAGE_KEY);
      r1.onsuccess = () => { out.campaigns = Array.isArray(r1.result) ? r1.result : []; };
      r2.onsuccess = () => { out.tasks = Array.isArray(r2.result) ? r2.result : []; };
      r3.onsuccess = () => { out.imports = Array.isArray(r3.result) ? r3.result : []; };
      r4.onsuccess = () => {
        if (r4.result && typeof r4.result === 'object') {
          out.focusSnapshots = { core: r4.result.core || null, noncore: r4.result.noncore || null };
        }
      };
      r5.onsuccess = () => {
        if (r5.result && typeof r5.result === 'object') {
          out.focusTransitions = {
            core: r5.result.core || null,
            noncore: r5.result.noncore || null,
            history: Array.isArray(r5.result.history) ? r5.result.history : []
          };
        }
      };
      r6.onsuccess = () => { out.permanentSnapshot = r6.result || null; };
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => reject(tx.error || Error('Failed to read Offer Manager data.'));
      tx.onabort = () => reject(tx.error || Error('Offer Manager read transaction aborted.'));
    });
  } finally {
    db.close();
  }
}

async function writeOfferDataAtomic({ campaigns, tasks, imports }) {
  const db = await openOfferDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      if (campaigns !== undefined) store.put(campaigns, OFFER_STORAGE_KEYS.campaigns);
      if (tasks !== undefined) store.put(tasks, OFFER_STORAGE_KEYS.tasks);
      if (imports !== undefined) store.put(imports, OFFER_STORAGE_KEYS.imports);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || Error('Failed to save Offer Manager data.'));
      tx.onabort = () => reject(tx.error || Error('Offer Manager save transaction aborted.'));
    });
  } finally {
    db.close();
  }
}

function formatDateTimeShort(iso) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return String(iso);
  const d = getLocalTodayIso(dt);
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  return `${formatDisplayDate(d)} ${hh}:${mm}`;
}

function nextFutureDateForTime(timeStr = DEFAULT_REMINDER_TIME) {
  const today = getLocalTodayIso();
  const ts = buildReminderTimestampMs(today, timeStr);
  if (ts && ts > Date.now() + 60000) return today;
  return addDaysIso(today, 1);
}

function fileToRawBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = String(reader.result || '');
      const idx = s.indexOf(',');
      resolve(idx >= 0 ? s.slice(idx + 1) : s);
    };
    reader.onerror = () => reject(reader.error || Error('Could not read image file.'));
    reader.readAsDataURL(file);
  });
}

function sanitizeFileSlug(text) {
  return String(text || 'FOCUS_Transition').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 64) || 'FOCUS_Transition';
}

function triggerBrowserDownload(bytes, fileName, mime) {
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function mountOfferManager({ getContext = () => ({}), toast = () => {} } = {}) {
  const mount = document.getElementById('offerManagerMount');
  if (!mount) return null;

  let activeSection = 'focus'; // 'focus' | 'permanent' | 'transition'
  let activeView = 'groups'; // 'groups' | 'detail' | 'import'
  let activeGroupId = '';
  let activeResultTab = 'not_updated'; // 'not_updated' | 'updated'
  let belowCostOnly = false;
  let searchQuery = '';
  let warningsOpen = false;
  let savedListsOpen = false;
  let expandedCmpKey = '';

  // PERMANENT sub-tab state
  let permResultTab = 'not_updated'; // 'not_updated' | 'updated'
  let permBelowCostOnly = false;
  let permSearch = '';
  let permWarningsOpen = false;
  let permSnapshot = null;
  let permEval = null;

  // Standalone FOCUS Transition sub-tab state
  let transitionKind = 'NONCORE'; // 'CORE' | 'NONCORE'
  let transitionTab = 'prepare'; // 'prepare' | 'keep' | 'remove' | 'price_changed'
  let transitionSearch = '';
  let transitionReviewOpen = false;
  let transitionHistoryOpen = false;
  let transitionSelectedCodes = new Set();
  let transitionSelectionForId = '';
  let transitionPrepareSig = '';
  let transitionPrepareAt = 0;
  let transitionInFlight = false;
  let manualPrevFile = null;
  let manualNextFile = null;
  let manualTransition = null;
  let manualTransitionError = '';
  let manualComparing = false;

  let campaigns = [];
  let tasks = [];
  let importHistory = [];
  let focusSnapshots = { core: null, noncore: null };
  let focusTransitions = { core: null, noncore: null, history: [] };
  let loaded = false;
  let loadError = '';
  let writeChain = Promise.resolve();

  // Optional active imported offer (Compare Only default, never auto-saved)
  const createEmptyDraft = () => ({
    sourceFile: '',
    sheets: [],
    sheetAnalyses: [],
    combinedSheetNames: [],
    combinedWarnings: [],
    selectedSheets: new Set(),
    parsedItems: [],
    parseWarnings: [],
    offerName: '',
    offerType: 'festival',
    datesOpen: false,
    startDate: '',
    endDate: '',
    reminderOpen: false,
    reminderEnabled: false,
    reminderDate: '',
    reminderTime: DEFAULT_REMINDER_TIME,
    statusMsg: '',
    errorMsg: ''
  });
  let draft = createEmptyDraft();
  let offerGroups = [];

  function notify(msg) {
    if (typeof toast === 'function') toast(msg);
  }

  function safeContext() {
    try { return getContext() || {}; } catch { return {}; }
  }

  function activeGroup() {
    if (!offerGroups.length) return null;
    return offerGroups.find(g => g.id === activeGroupId) || null;
  }

  function ensureTransitionSelection(tr) {
    if (!tr || !tr.id) return;
    if (transitionSelectionForId === tr.id) return;
    transitionSelectionForId = tr.id;
    transitionSelectedCodes = new Set((tr.prepare || []).map(it => it.code).filter(Boolean));
  }

  function activeTransitionObject() {
    if (manualTransition && manualTransition.kind === transitionKind) return manualTransition;
    return transitionKind === 'CORE' ? (focusTransitions?.core || null) : (focusTransitions?.noncore || null);
  }

  function recomputeComparisons() {
    const ctx = safeContext();
    const draftGroup = draft.parsedItems.length
      ? { name: draft.offerName || draft.sourceFile || 'Imported Offer', sourceFile: draft.sourceFile, items: draft.parsedItems }
      : null;
    offerGroups = buildOfferGroups(campaigns, ctx, { draftGroup, focusSnapshots, focusTransitions });
    permEval = comparePermanentOffers(permSnapshot, ctx);
    if (activeGroupId && !offerGroups.some(g => g.id === activeGroupId)) {
      activeGroupId = '';
      if (activeView === 'detail') activeView = 'groups';
    }
  }

  async function ensureLoaded(force = false) {
    if (loaded && !force) return;
    try {
      const data = await readOfferDataFromDb();
      campaigns = data.campaigns;
      tasks = data.tasks;
      importHistory = data.imports;
      focusSnapshots = data.focusSnapshots || { core: null, noncore: null };
      focusTransitions = data.focusTransitions || { core: null, noncore: null, history: [] };
      permSnapshot = data.permanentSnapshot || null;
      loaded = true;
      loadError = '';
      recomputeComparisons();
    } catch (err) {
      loadError = err?.message || 'Offline storage unavailable.';
      notify(`Offer Manager storage error: ${loadError}`);
    }
  }

  function queueSave(payload) {
    writeChain = writeChain.catch(() => {}).then(() => writeOfferDataAtomic(payload));
    return writeChain;
  }

  function recomputeDraftItems() {
    const collected = [];
    const warnings = [];
    for (const analysis of draft.sheetAnalyses) {
      if (!draft.selectedSheets.has(analysis.name)) continue;
      warnings.push(...(analysis.parsed?.warnings || []));
      if (analysis.parsed?.hasHeader) collected.push(...(analysis.parsed?.items || []));
    }
    const dedup = deduplicateImportedItems(collected, { preserveConflicts: true });
    draft.parsedItems = dedup.items;
    draft.parseWarnings = warnings;
    recomputeComparisons();
  }

  async function handleFileSelected(file) {
    if (!file) return;
    draft = createEmptyDraft();
    draft.sourceFile = file.name || 'offer_file';
    draft.statusMsg = 'Reading file…';
    activeView = 'import';
    render();

    try {
      const lower = String(file.name || '').toLowerCase();
      const isImage = /^image\//i.test(file.type || '') || /\.(png|jpe?g|webp|bmp|heic|heif)$/i.test(lower);
      let sheets = [];

      if (isImage) {
        draft.statusMsg = 'Scanning photo with on-device table OCR…';
        render();
        const rawB64 = await fileToRawBase64(file);
        const ocrPayload = await runTableOcr(rawB64, 'offer-ocr');
        const parsedOcr = parseOcrTablePayload(ocrPayload);
        window.auremLogEvent?.('INFO', 'offer_ocr', 'table_parsed', { result: parsedOcr.items.length ? 'ok' : 'empty', detail: `rows=${parsedOcr.items.length} warnings=${(parsedOcr.warnings || []).length}` });
        if (!parsedOcr.items.length) {
          throw Error('No readable offer rows detected in this image. Try a clearer crop or import Excel/CSV.');
        }
        draft.parsedItems = parsedOcr.items;
        draft.offerName = String(file.name || 'Photo Offer').replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
        draft.parseWarnings = Array.isArray(parsedOcr.warnings) ? parsedOcr.warnings : [];
        draft.statusMsg = `Loaded ${parsedOcr.items.length} row(s) for Compare Only.`;
        recomputeComparisons();
        activeGroupId = 'draft_compare';
        activeResultTab = 'not_updated';
        belowCostOnly = false;
        expandedCmpKey = '';
        activeView = 'detail';
        render();
        return;
      }

      if (lower.endsWith('.xlsx')) {
        const parsedSheets = await parseXlsxAll(file);
        sheets = (parsedSheets || []).map((s, idx) => ({
          name: s.name || `Sheet ${idx + 1}`,
          rows: Array.isArray(s.rows) ? s.rows : []
        }));
      } else if (lower.endsWith('.xls')) {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        if (isLegacyBinaryXls(bytes)) {
          throw Error('Legacy binary .xls (Excel 97–2003) cannot be parsed offline. Save as .xlsx or .csv and re-import.');
        }
        const encoding = detectTextEncoding(bytes);
        const text = new TextDecoder(encoding).decode(bytes);
        const rows = /<tr[\s>]/i.test(text)
          ? parseHtmlTableRows(text)
          : parseDelimited(text, text.split(/\r?\n/, 3)[0]?.includes('\t') ? '\t' : ',');
        sheets = [{ name: file.name.replace(/\.[^.]+$/, '') || 'Sheet 1', rows }];
      } else if (lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.txt')) {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        const encoding = detectTextEncoding(bytes);
        const text = new TextDecoder(encoding).decode(bytes);
        const firstLine = text.split(/\r?\n/, 3)[0] || '';
        const delim = lower.endsWith('.tsv') ? '\t' : (firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ',');
        sheets = [{ name: file.name.replace(/\.[^.]+$/, '') || 'Sheet 1', rows: parseDelimited(text, delim) }];
      } else {
        throw Error('Unsupported format. Use .xlsx, .xls (text/HTML), .csv, .tsv, .txt, or a photo.');
      }

      if (!sheets.length) throw Error('No worksheets or rows found in this file.');

      const analysis = detectCombinedSummarySheets(sheets);
      draft.sheets = sheets;
      draft.sheetAnalyses = analysis.sheetAnalyses;
      draft.combinedSheetNames = analysis.combinedSheetNames;
      draft.combinedWarnings = analysis.combinedWarnings;

      const combinedSet = new Set(analysis.combinedSheetNames);
      const nonCombinedValid = analysis.sheetAnalyses.filter(a => a.parsed.hasHeader && a.itemCount > 0 && !combinedSet.has(a.name));
      (nonCombinedValid.length ? nonCombinedValid : analysis.sheetAnalyses.filter(a => a.parsed.hasHeader && a.itemCount > 0))
        .forEach(a => draft.selectedSheets.add(a.name));

      draft.offerName = String(file.name || '').replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
      recomputeDraftItems();
      if (draft.parsedItems.length) {
        draft.statusMsg = `Loaded ${draft.parsedItems.length} item(s) — Compare Only (not saved yet).`;
        activeGroupId = 'draft_compare';
        activeResultTab = 'not_updated';
        belowCostOnly = false;
        expandedCmpKey = '';
        if (draft.sheetAnalyses.length <= 1 && !draft.combinedWarnings.length) {
          activeView = 'detail';
        }
      } else {
        draft.statusMsg = 'No valid offer rows detected in selected sheet(s).';
      }
      draft.errorMsg = '';
    } catch (err) {
      draft.errorMsg = err?.message || 'Could not parse offer file.';
      draft.statusMsg = '';
      notify(`Import failed: ${draft.errorMsg}`);
    }
    render();
  }

  async function handleSaveOffer() {
    if (!draft.parsedItems.length) {
      draft.errorMsg = 'Import an offer file or photo first.';
      render();
      return;
    }
    const name = String(draft.offerName || draft.sourceFile || 'Saved Offer').trim();
    if (draft.startDate || draft.endDate) {
      const dc = validateCampaignDates(draft.startDate, draft.endDate, { optional: true });
      if (!dc.ok) {
        draft.errorMsg = dc.error;
        render();
        return;
      }
    }
    if (draft.reminderEnabled) {
      const rDate = draft.reminderDate || draft.endDate || nextFutureDateForTime(draft.reminderTime);
      const ts = buildReminderTimestampMs(rDate, draft.reminderTime || DEFAULT_REMINDER_TIME);
      if (!ts || ts <= Date.now()) {
        draft.errorMsg = 'Choose a future reminder date & time, or turn off Reminder.';
        render();
        return;
      }
    }

    try {
      const nowIso = new Date().toISOString();
      const effectiveRemDate = draft.reminderEnabled
        ? (draft.reminderDate || draft.endDate || nextFutureDateForTime(draft.reminderTime))
        : '';
      const built = buildCampaignAndTasks({
        existingCampaign: null,
        existingTasks: tasks,
        mode: 'new',
        name,
        type: draft.offerType,
        startDate: draft.startDate,
        endDate: draft.endDate,
        optionalDates: true,
        reminderEnabled: draft.reminderEnabled,
        reminderDate: effectiveRemDate,
        reminderTime: draft.reminderTime || DEFAULT_REMINDER_TIME,
        sourceFile: draft.sourceFile || 'Imported Offer',
        sheets: draft.selectedSheets.size ? Array.from(draft.selectedSheets) : ['Offer List'],
        items: draft.parsedItems,
        nowIso
      });

      if (built.campaign.reminderEnabled && built.campaign.reminderDate) {
        const ts = buildReminderTimestampMs(built.campaign.reminderDate, built.campaign.reminderTime);
        if (ts && ts > Date.now()) {
          scheduleSharedReminder({
            id: built.campaign.reminderId,
            module: 'offers',
            refId: built.campaign.id,
            title: `Offer Reminder: ${built.campaign.name}`,
            body: `Review ${built.campaign.itemCount} item(s) against Stock Report.`,
            triggerAtMs: ts
          });
        }
      }

      const nextCampaigns = [built.campaign, ...campaigns];
      const nextTasks = replaceCampaignTasks(tasks, built.campaign.id, built.tasks);
      const nextImports = [built.importRecord, ...importHistory];
      await queueSave({ campaigns: nextCampaigns, tasks: nextTasks, imports: nextImports });
      campaigns = nextCampaigns;
      tasks = nextTasks;
      importHistory = nextImports;
      draft = createEmptyDraft();
      recomputeComparisons();
      activeGroupId = `camp:${built.campaign.id}`;
      activeView = 'detail';
      activeResultTab = 'not_updated';
      belowCostOnly = false;
      expandedCmpKey = '';
      notify(`Saved "${built.campaign.name}" (${built.campaign.itemCount} item(s)).`);
      render();
    } catch (err) {
      draft.errorMsg = err?.message || 'Could not save offer.';
      render();
    }
  }

  async function handleDeleteSavedOffer(campaignId) {
    const camp = campaigns.find(c => c.id === campaignId);
    if (!camp) return;
    if (!confirm(`Delete saved offer "${camp.name}"? Active FOCUS datasets will not be affected.`)) return;
    if (camp.reminderId) cancelSharedReminder(camp.reminderId);
    const nextCampaigns = campaigns.filter(c => c.id !== campaignId);
    const nextTasks = tasks.filter(t => t.campaignId !== campaignId);
    try {
      await queueSave({ campaigns: nextCampaigns, tasks: nextTasks });
      campaigns = nextCampaigns;
      tasks = nextTasks;
      if (activeGroupId === `camp:${campaignId}`) {
        activeGroupId = '';
        activeView = 'groups';
      }
      recomputeComparisons();
      notify(`Deleted "${camp.name}".`);
      render();
    } catch (err) {
      notify(`Could not delete offer: ${err?.message || 'Storage error'}`);
    }
  }

  async function readExcelSheetsReadOnly(file) {
    const lower = String(file?.name || '').toLowerCase();
    if (lower.endsWith('.xlsx')) {
      const parsed = await parseXlsxAll(file);
      return (parsed || []).map((s, idx) => ({ name: s.name || `Sheet ${idx + 1}`, rows: Array.isArray(s.rows) ? s.rows : [] }));
    }
    if (lower.endsWith('.xls')) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (isLegacyBinaryXls(bytes)) {
        throw Error('Legacy binary .xls cannot be parsed offline. Save as .xlsx or .csv.');
      }
      const text = new TextDecoder(detectTextEncoding(bytes)).decode(bytes);
      const rows = /<tr[\s>]/i.test(text)
        ? parseHtmlTableRows(text)
        : parseDelimited(text, text.split(/\r?\n/, 3)[0]?.includes('\t') ? '\t' : ',');
      return [{ name: file.name || 'Sheet 1', rows }];
    }
    if (lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.txt')) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const text = new TextDecoder(detectTextEncoding(bytes)).decode(bytes);
      const firstLine = text.split(/\r?\n/, 3)[0] || '';
      const delim = lower.endsWith('.tsv') ? '\t' : (firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ',');
      return [{ name: file.name || 'Sheet 1', rows: parseDelimited(text, delim) }];
    }
    throw Error('Unsupported format. Select .xlsx, .csv, .tsv, or .txt.');
  }

  async function handleManualTransitionCompare() {
    if (!manualPrevFile || !manualNextFile) {
      manualTransitionError = 'Select both Previous Excel and New Excel files to compare.';
      render();
      return;
    }
    manualComparing = true;
    manualTransitionError = '';
    render();
    try {
      const nowIso = new Date().toISOString();
      const prevSheets = await readExcelSheetsReadOnly(manualPrevFile);
      const nextSheets = await readExcelSheetsReadOnly(manualNextFile);
      const prevSnap = extractFocusOfferEntriesFromSheets(prevSheets, {
        fileName: manualPrevFile.name || 'Previous FOCUS',
        nowIso,
        sourceType: transitionKind
      });
      const nextSnap = extractFocusOfferEntriesFromSheets(nextSheets, {
        fileName: manualNextFile.name || 'New FOCUS',
        nowIso,
        sourceType: transitionKind
      });
      if (!prevSnap.items.length && !prevSnap.issues.length) {
        throw Error(`No readable FOCUS rows found in "${manualPrevFile.name}".`);
      }
      if (!nextSnap.items.length && !nextSnap.issues.length) {
        throw Error(`No readable FOCUS rows found in "${manualNextFile.name}".`);
      }
      const ctx = safeContext();
      // Strictly read-only: NEVER mutates active FOCUS snapshots or Stock Report!
      const tr = compareFocusTransitions(prevSnap, nextSnap, {
        kind: transitionKind,
        nowIso,
        stockMaster: transitionKind === 'CORE' ? (ctx?.master || null) : null
      });
      tr.isManual = true;
      manualTransition = tr;
      transitionTab = 'prepare';
      transitionSearch = '';
      transitionSelectionForId = '';
      ensureTransitionSelection(tr);
    } catch (err) {
      manualTransitionError = err?.message || 'Could not compare selected files.';
    } finally {
      manualComparing = false;
      render();
    }
  }

  async function handlePrepareTransitionBoards() {
    if (transitionInFlight) return notify('Board preparation already in progress…');
    const tr = activeTransitionObject();
    if (!tr?.hasPrevious) return;
    const kind = tr.kind || transitionKind;

    const selected = (tr.prepare || []).filter(it => transitionSelectedCodes.has(it.code));
    if (!selected.length) return notify('Select at least one board to prepare.');

    const sig = `${tr.id}:${selected.map(x => `${x.code}=${x.newSp}`).sort().join(',')}`;
    if (sig === transitionPrepareSig && (Date.now() - transitionPrepareAt) < 12000) {
      return notify('These selected boards were already prepared.');
    }

    const ctx = safeContext();
    const products = ctx?.master?.products || null;
    if (!products) return notify('Import REG-STAT Stock Report first to prepare boards.');

    transitionInFlight = true;
    try {
      let res = { added: 0, updated: 0 };
      let missingStock = 0;
      const inStock = selected.filter(it => {
        if (products[it.code]) return true;
        missingStock++;
        return false;
      });
      if (!inStock.length) {
        return notify(`Selected product(s) not found in Stock Report (${missingStock} skipped).`);
      }

      if (kind === 'CORE') {
        if (typeof window.auremAddBulkCoreBoards !== 'function') {
          throw Error('CORE board loader unavailable.');
        }
        const entries = inStock.map(it => ({
          code: it.code,
          name: it.name || products[it.code]?.name || it.code,
          size: '1/8',
          copies: 1,
          spOverride: it.newSp,
          ...(it.mrp ? { mrpOverride: it.mrp } : {})
        }));
        res = await window.auremAddBulkCoreBoards(entries, { mode: 'merge' });
      } else {
        if (typeof window.auremAddBulkNonCoreBoards !== 'function') {
          throw Error('NON-CORE board loader unavailable.');
        }
        const entries = inStock.map(it => {
          const stk = products[it.code];
          const mrpVal = it.mrp || stk?.mrp || '';
          const hasMrp = mrpVal && Number(String(mrpVal).replace(/,/g, '')) >= Number(String(it.newSp).replace(/,/g, ''));
          return {
            isManual: false,
            code: it.code,
            name: it.name || stk?.name || it.code,
            size: '1/8',
            copies: 1,
            kind: hasMrp ? 'save' : 'final',
            sp: it.newSp,
            ...(mrpVal ? { mrp: mrpVal } : {})
          };
        });
        res = await window.auremAddBulkNonCoreBoards(entries, { mode: 'merge', rememberSettings: false });
      }

      transitionPrepareSig = sig;
      transitionPrepareAt = Date.now();
      const skipNote = missingStock ? ` · ${missingStock} missing in Stock` : '';
      const totalDone = (res?.added || 0) + (res?.updated || 0);
      if (totalDone === 0) {
        notify(`0 boards added (verify items belong to ${kind === 'CORE' ? 'CORE' : 'NON-CORE'}${skipNote}).`);
      } else {
        notify(`Prepared ${totalDone} ${kind === 'CORE' ? 'CORE' : 'NON-CORE'} board(s): ${res.added || 0} added, ${res.updated || 0} updated${skipNote}.`);
      }
    } catch (err) {
      notify(`Could not prepare boards: ${err?.message || 'Try again.'}`);
    } finally {
      transitionInFlight = false;
    }
  }

  async function handleExportTransitionExcel() {
    const tr = activeTransitionObject();
    if (!tr?.hasPrevious) return notify('No FOCUS transition report available yet.');
    const kind = tr.kind || transitionKind;
    try {
      const sheets = buildFocusTransitionWorkbookSheets(tr);
      const bytes = buildXlsxBytes(sheets);
      const fileName = `${sanitizeFileSlug(`${kind}_FOCUS_${tr.prevPeriod || 'Prev'}_to_${tr.nextPeriod || 'New'}`)}.xlsx`;
      if (window.AUREMNative?.saveFile) {
        window.AUREMNative.saveFile(uint8ArrayToBase64(bytes), fileName, XLSX_MIME);
        notify(`Saved ${fileName}`);
      } else {
        triggerBrowserDownload(bytes, fileName, XLSX_MIME);
        notify(`Downloaded ${fileName}`);
      }
    } catch (err) {
      notify(`Export failed: ${err?.message || 'Could not build Excel file.'}`);
    }
  }

  async function handleShareTransitionReport() {
    const tr = activeTransitionObject();
    if (!tr?.hasPrevious) return notify('No FOCUS transition report available yet.');
    const kind = tr.kind || transitionKind;
    const text = buildFocusTransitionShareText(tr);
    const fileName = `${sanitizeFileSlug(`${kind}_FOCUS_${tr.prevPeriod || 'Prev'}_to_${tr.nextPeriod || 'New'}`)}.xlsx`;
    try {
      const sheets = buildFocusTransitionWorkbookSheets(tr);
      const bytes = buildXlsxBytes(sheets);
      if (window.AUREMNative?.shareMultipleFiles) {
        const res = await shareReportsBundle([{
          label: `${kind} FOCUS Transition`,
          fileName,
          mimeType: XLSX_MIME,
          bytes
        }], text);
        if (res?.method === 'android-native') {
          notify('Opening share options for transition report…');
          return;
        }
      }
      if (navigator.share) {
        try {
          const f = new File([bytes], fileName, { type: XLSX_MIME });
          if (navigator.canShare?.({ files: [f] })) {
            await navigator.share({ title: `${kind} FOCUS Transition`, text, files: [f] });
            return;
          }
        } catch {}
        await navigator.share({ title: `${kind} FOCUS Transition`, text });
        return;
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        notify('Transition summary copied to clipboard.');
      } else {
        triggerBrowserDownload(bytes, fileName, XLSX_MIME);
        notify(`Downloaded ${fileName}`);
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;
      notify(`Share failed: ${err?.message || 'Could not share report.'}`);
    }
  }

  function filteredRows(list) {
    const q = searchQuery.trim().toUpperCase();
    return list.filter(r => {
      if (belowCostOnly) {
        const bc = r.belowCost?.status;
        if (bc !== 'definite' && bc !== 'rounding_borderline') return false;
      }
      if (!q) return true;
      const hay = `${r.item?.name || ''} ${r.matchedCode || ''} ${r.item?.code || ''} ${r.ruleLabel || ''}`.toUpperCase();
      return hay.includes(q);
    });
  }

  function renderBelowCostPill(bc) {
    if (!bc) return '';
    if (bc.status === 'definite') {
      return `<span class="om-below-cost-pill is-definite">${escapeHtml(bc.label)}</span>`;
    }
    if (bc.status === 'rounding_borderline') {
      return `<span class="om-below-cost-pill is-borderline">${escapeHtml(bc.label)}</span>`;
    }
    return '';
  }

  function buildComparisonListHtml(group) {
    if (!group) return `<div class="om-empty">Select an offer group to compare prices.</div>`;
    if (!group.hasStock) {
      return `<div class="om-empty">No Stock Report loaded. Import REG-STAT in the <strong>Import</strong> tab to compare prices.</div>`;
    }
    if (group.total === 0) {
      return `<div class="om-empty">No items in this offer group.</div>`;
    }
    const sourceList = activeResultTab === 'updated' ? group.updated : group.notUpdated;
    const rows = filteredRows(sourceList);
    if (!rows.length) {
      return `<div class="om-empty">${searchQuery.trim() || belowCostOnly ? 'No matching products.' : (activeResultTab === 'updated' ? 'No matching prices yet.' : 'All matched offer prices match the Stock Report.')}</div>`;
    }
    const capped = rows.slice(0, 200);
    const stockStamp = group.stockTimestamp ? formatDateTimeShort(group.stockTimestamp) : '';
    const html = capped.map((r, idx) => {
      const rowKey = `${activeResultTab}:${r.matchedCode || r.item?.code || idx}`;
      const isExpanded = expandedCmpKey === rowKey;
      const nm = escapeHtml(r.item?.name || r.matchedCode || r.item?.code || 'Item');
      const code = escapeHtml(r.matchedCode || r.item?.code || '—');
      const ruleShort = r.ruleLabel ? `<span class="om-cmp-rule">${escapeHtml(r.ruleLabel)}</span>` : '';
      const reqVal = (r.recurring && r.requiredMinSp && r.requiredMaxSp && r.requiredMinSp !== r.requiredMaxSp)
        ? `₹${escapeHtml(r.requiredMinSp)}`
        : `₹${escapeHtml(r.offerSp)}`;
      const priceText = activeResultTab === 'updated'
        ? `₹${escapeHtml(r.currentSp)} = ${reqVal}`
        : `₹${escapeHtml(r.currentSp)} → ${reqVal}`;
      const bcHtml = renderBelowCostPill(r.belowCost);
      const costVal = r.belowCost?.costSp || '';
      const offerFull = r.item?.offer || r.ruleLabel || '';

      return `
        <div class="om-cmp-card ${activeResultTab === 'updated' ? 'is-updated' : 'is-pending'} ${isExpanded ? 'is-expanded' : ''}">
          <button type="button" class="om-cmp-row-btn" data-om-expand-row="${escapeHtml(rowKey)}" aria-expanded="${isExpanded}">
            <div class="om-cmp-row-top">
              <span class="om-cmp-title">${nm}</span>
              <span class="om-cmp-price-line">${priceText}</span>
            </div>
            <div class="om-cmp-row-sub">
              <span class="om-cmp-meta">${code}</span>
              ${ruleShort}
              ${bcHtml}
            </div>
          </button>
          ${isExpanded ? `
            <div class="om-cmp-detail">
              ${r.stockMrp ? `<div><span>Stock MRP</span><strong>₹${escapeHtml(r.stockMrp)}</strong></div>` : ''}
              ${costVal ? `<div><span>Stock Cost</span><strong>₹${escapeHtml(costVal)}</strong></div>` : ''}
              ${offerFull ? `<div><span>Offer</span><strong>${escapeHtml(offerFull)}</strong></div>` : ''}
              <div><span>Current / Required</span><strong>₹${escapeHtml(r.currentSp)} / ${reqVal}</strong></div>
              ${stockStamp ? `<div><span>Stock Report</span><strong>${escapeHtml(stockStamp)}</strong></div>` : ''}
            </div>` : ''}
        </div>`;
    }).join('');
    return rows.length > 200
      ? `${html}<div class="mini">Showing first 200 of ${rows.length} items. Search to narrow down.</div>`
      : html;
  }

  function bindExpandRows() {
    mount.querySelectorAll('[data-om-expand-row]').forEach(btn => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.omExpandRow;
        expandedCmpKey = expandedCmpKey === key ? '' : key;
        updateListDom();
      });
    });
  }

  function updateListDom() {
    const grp = activeGroup();
    const listEl = document.getElementById('omCompareRows');
    if (listEl) {
      listEl.innerHTML = buildComparisonListHtml(grp);
      bindExpandRows();
    }
    mount.querySelectorAll('[data-om-res-tab]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.omResTab === activeResultTab);
    });
    const bcBtn = document.getElementById('omBelowCostFilterBtn');
    if (bcBtn) bcBtn.classList.toggle('active', belowCostOnly);
  }

  function renderGroupRowHtml(g) {
    const metaParts = [`${g.total} item${g.total === 1 ? '' : 's'}`, `${g.updatedCount} upd`, `${g.notUpdatedCount} pend`];
    const sourceNote = g.periodLabel || g.sourceFile || '';
    const timeNote = g.importedAt ? formatDateTimeShort(g.importedAt) : '';
    const subParts = [sourceNote, timeNote].filter(Boolean);
    const badges = [];
    if (g.isDraft) badges.push('<span class="om-grp-badge is-draft">Compare Only</span>');
    if (g.isAutoFocus && g.transition?.hasPrevious) {
      badges.push(`<span class="om-grp-badge is-tr">Transition: ${g.transition.counts?.prepare ?? 0}</span>`);
    }
    if (g.belowCostCount > 0) badges.push(`<span class="om-grp-badge is-bc">Below Cost ${g.belowCostCount}</span>`);
    if (g.reviewCount > 0) badges.push(`<span class="om-grp-badge is-rev">Review ${g.reviewCount}</span>`);
    const dateNote = g.endDate ? `End ${formatDisplayDate(g.endDate)}` : '';

    return `
      <div class="om-group-row-wrap">
        <button type="button" class="om-group-card" data-om-open-group="${escapeHtml(g.id)}">
          <div class="om-group-card-top">
            <strong class="om-group-card-name">${escapeHtml(g.name)}</strong>
            <span class="om-group-chevron" aria-hidden="true">›</span>
          </div>
          <div class="om-group-card-counts">${escapeHtml(metaParts.join(' · '))}${dateNote ? ` · ${escapeHtml(dateNote)}` : ''}</div>
          ${subParts.length ? `<div class="om-group-card-source">${escapeHtml(subParts.join(' · '))}</div>` : ''}
          ${badges.length ? `<div class="om-group-badges">${badges.join('')}</div>` : ''}
        </button>
        ${g.deletable ? `<button type="button" class="om-group-del-btn" data-om-delete-offer="${escapeHtml(g.campaignId)}" aria-label="Delete ${escapeHtml(g.name)}" title="Delete offer">${TRASH_ICON_SVG}</button>` : ''}
      </div>`;
  }

  function renderGroupsViewHtml() {
    const ctx = safeContext();
    const hasStock = !!(ctx?.master?.products && Object.keys(ctx.master.products).length);
    const stockStamp = hasStock
      ? (ctx?.importedAt ? formatDateTimeShort(ctx.importedAt) : 'Imported')
      : 'Not loaded — import REG-STAT in Import tab';

    const focusGroups = offerGroups.filter(g => g.section === 'focus');
    const otherGroups = offerGroups.filter(g => g.section !== 'focus');

    const focusHtml = focusGroups.length
      ? focusGroups.map(renderGroupRowHtml).join('')
      : `<div class="om-empty om-empty-tight">Import CORE or NON-CORE FOCUS in the Import tab to appear here automatically.</div>`;

    const otherHtml = otherGroups.length
      ? otherGroups.map(renderGroupRowHtml).join('')
      : '';

    return `
      <section class="card om-compact-card">
        <div class="om-compare-meta">
          <div class="mini" id="omStockStamp">Stock Report: <strong>${escapeHtml(stockStamp)}</strong></div>
        </div>
        <div class="om-section-label">FOCUS — AUTOMATIC</div>
        <div class="om-groups-list" id="omFocusGroupsList">${focusHtml}</div>
        ${otherHtml ? `
          <div class="om-section-label">OTHER IMPORTED OFFERS</div>
          <div class="om-groups-list" id="omOtherGroupsList">${otherHtml}</div>` : ''}
      </section>`;
  }

  function renderDetailViewHtml() {
    const grp = activeGroup();
    if (!grp) return renderGroupsViewHtml();
    const stockStamp = grp.hasStock
      ? (grp.stockTimestamp ? formatDateTimeShort(grp.stockTimestamp) : 'Imported')
      : 'Not loaded — import REG-STAT in Import tab';
    const warnRows = grp.warnings;
    const dateLine = (grp.startDate || grp.endDate)
      ? `${grp.startDate ? formatDisplayDate(grp.startDate) : '—'} → ${grp.endDate ? formatDisplayDate(grp.endDate) : '—'}`
      : '';
    const sourceLine = grp.periodLabel || grp.sourceFile || '';

    return `
      <section class="card om-compact-card">
        <div class="om-detail-head">
          <button type="button" class="action ghost compact-action" id="omBackToGroupsBtn">← Groups</button>
          <div class="om-detail-title-wrap">
            <strong class="om-detail-title">${escapeHtml(grp.name)}</strong>
            <span class="mini">${grp.total} item${grp.total === 1 ? '' : 's'} · ${grp.updatedCount} upd · ${grp.notUpdatedCount} pend</span>
          </div>
          ${grp.isDraft ? '<button type="button" class="text-button" id="omClearDraftBtn">Clear</button>' : ''}
        </div>
        <div class="om-compare-meta">
          <div class="mini" id="omStockStamp">Stock Report: <strong>${escapeHtml(stockStamp)}</strong>${sourceLine ? ` · ${escapeHtml(sourceLine)}` : ''}${dateLine ? ` · ${escapeHtml(dateLine)}` : ''}</div>
        </div>

        <div class="om-subtabs om-two-tabs" role="tablist" aria-label="Price comparison results">
          <button type="button" role="tab" id="omTabNotUpdated" class="om-subtab-btn ${activeResultTab === 'not_updated' ? 'active' : ''}" aria-selected="${activeResultTab === 'not_updated'}" data-om-res-tab="not_updated">Not Updated (${grp.notUpdatedCount})</button>
          <button type="button" role="tab" id="omTabUpdated" class="om-subtab-btn ${activeResultTab === 'updated' ? 'active' : ''}" aria-selected="${activeResultTab === 'updated'}" data-om-res-tab="updated">Updated (${grp.updatedCount})</button>
        </div>

        <div class="om-search-filter-row">
          <input id="omSearchInput" class="om-compact-search" type="search" value="${escapeHtml(searchQuery)}" placeholder="Search product, code or offer" autocomplete="off">
          ${grp.belowCostCount > 0 ? `<button type="button" id="omBelowCostFilterBtn" class="om-bc-filter-pill ${belowCostOnly ? 'active' : ''}" aria-pressed="${belowCostOnly}">Below Cost (${grp.belowCostCount})</button>` : ''}
        </div>

        ${warnRows.length ? `
          <div class="om-warn-collapse">
            <button type="button" class="om-warn-toggle" id="omToggleWarningsBtn" aria-expanded="${warningsOpen}">
              <span>⚠ Stock match unavailable / Review (${warnRows.length})</span>
              <span>${warningsOpen ? '▴' : '▾'}</span>
            </button>
            ${warningsOpen ? `
              <div class="om-warn-list">
                ${warnRows.slice(0, 100).map(w => {
                  const reqText = w.requiredDisplay || w.detail || 'Price unavailable';
                  return `
                    <div class="om-warn-item">
                      <strong>${escapeHtml(w.item?.name || w.item?.code || 'Item')}</strong>
                      <span>${w.item?.code ? `${escapeHtml(w.item.code)} · ` : ''}${escapeHtml(reqText)}</span>
                    </div>`;
                }).join('')}
                ${warnRows.length > 100 ? `<div class="mini">+${warnRows.length - 100} more item(s).</div>` : ''}
              </div>` : ''}
          </div>` : ''}

        <div id="omCompareRows" class="om-compact-list">${buildComparisonListHtml(grp)}</div>
      </section>`;
  }

  function buildPermanentRowsHtml() {
    if (!permEval?.hasData) {
      return `<div class="om-empty">No PERMANENT offers loaded yet. Import the CORE FOCUS monthly workbook (containing a <strong>PERMANENT</strong> sheet) in the <strong>Import</strong> tab.</div>`;
    }
    if (!permEval.hasStock) {
      return `<div class="om-empty">Import REG-STAT Stock Report in the <strong>Import</strong> tab to check permanent discount rules.</div>`;
    }
    const source = permResultTab === 'updated' ? permEval.updated : permEval.notUpdated;
    const q = permSearch.trim().toUpperCase();
    const rows = source.filter(r => {
      if (permBelowCostOnly) {
        const bc = r.belowCost?.status;
        if (bc !== 'definite' && bc !== 'rounding_borderline') return false;
      }
      if (!q) return true;
      return `${r.name} ${r.code}`.toUpperCase().includes(q);
    });
    if (!rows.length) {
      return `<div class="om-empty">${q || permBelowCostOnly ? 'No matching products.' : (permResultTab === 'updated' ? 'No items meeting minimum discount yet.' : 'All PERMANENT items meet their minimum discount.')}</div>`;
    }
    const html = rows.slice(0, 200).map(r => `
      <div class="om-cmp-card ${r.passed ? 'is-updated' : 'is-pending'} om-perm-card">
        <div class="om-cmp-row-top">
          <span class="om-cmp-title">${escapeHtml(r.name)}</span>
          <span class="om-cmp-price-line">${r.passed ? `${escapeHtml(r.actualPctDisplay)}% ≥ ${escapeHtml(r.requiredPctText)}%` : `${escapeHtml(r.actualPctDisplay)}% < ${escapeHtml(r.requiredPctText)}%`}</span>
        </div>
        <div class="om-cmp-row-sub">
          <span class="om-cmp-meta">${escapeHtml(r.code)}</span>
          <span class="om-cmp-rule">Req ${escapeHtml(r.requiredPctText)}%</span>
          ${!r.passed ? `<span class="om-perm-short">-${escapeHtml(r.shortfallPtsDisplay)} pts</span>` : ''}
          <span class="om-cmp-meta">SP ₹${escapeHtml(r.currentSp)} · Max ₹${escapeHtml(r.maxAcceptableSp)}</span>
          ${renderBelowCostPill(r.belowCost)}
        </div>
      </div>`).join('');
    return rows.length > 200 ? `${html}<div class="mini">Showing first 200 of ${rows.length} rows. Search to narrow down.</div>` : html;
  }

  function updatePermanentListDom() {
    const el = document.getElementById('omPermList');
    if (el) el.innerHTML = buildPermanentRowsHtml();
    mount.querySelectorAll('[data-om-perm-tab]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.omPermTab === permResultTab);
    });
    const bcBtn = document.getElementById('omPermBcBtn');
    if (bcBtn) bcBtn.classList.toggle('active', permBelowCostOnly);
  }

  function renderPermanentViewHtml() {
    const ev = permEval || { hasData: false, hasStock: false, notUpdated: [], updated: [], warnings: [], belowCostCount: 0, stockTimestamp: '', fileName: '', importedAt: '' };
    const stockStamp = ev.hasStock ? (ev.stockTimestamp ? formatDateTimeShort(ev.stockTimestamp) : 'Imported') : 'Not loaded';
    const srcStamp = ev.fileName ? `${ev.fileName}${ev.importedAt ? ` · ${formatDateTimeShort(ev.importedAt)}` : ''}` : '';
    return `
      <section class="card om-compact-card" id="omPermanentSection">
        <div class="om-compare-meta">
          <div class="mini"><strong>PERMANENT OFFERS</strong> — Minimum discount % check (exact)</div>
          <div class="mini">Stock Report: <strong>${escapeHtml(stockStamp)}</strong>${srcStamp ? ` · ${escapeHtml(srcStamp)}` : ''}</div>
        </div>
        <div class="om-subtabs om-two-tabs" role="tablist" aria-label="Permanent offer results">
          <button type="button" role="tab" id="omPermTabNotUpdated" class="om-subtab-btn ${permResultTab === 'not_updated' ? 'active' : ''}" data-om-perm-tab="not_updated">Not Updated (${ev.notUpdated.length})</button>
          <button type="button" role="tab" id="omPermTabUpdated" class="om-subtab-btn ${permResultTab === 'updated' ? 'active' : ''}" data-om-perm-tab="updated">Updated (${ev.updated.length})</button>
        </div>
        <div class="om-search-filter-row">
          <input id="omPermSearch" class="om-compact-search" type="search" value="${escapeHtml(permSearch)}" placeholder="Search product or code" autocomplete="off">
          ${ev.belowCostCount > 0 ? `<button type="button" id="omPermBcBtn" class="om-bc-filter-pill ${permBelowCostOnly ? 'active' : ''}">Below Cost (${ev.belowCostCount})</button>` : ''}
        </div>
        ${ev.warnings.length ? `
          <div class="om-warn-collapse">
            <button type="button" class="om-warn-toggle" id="omPermWarnToggle" aria-expanded="${permWarningsOpen}">
              <span>⚠ Unmatched / Review (${ev.warnings.length})</span>
              <span>${permWarningsOpen ? '▴' : '▾'}</span>
            </button>
            ${permWarningsOpen ? `
              <div class="om-warn-list">
                ${ev.warnings.slice(0, 100).map(w => `
                  <div class="om-warn-item">
                    <strong>${escapeHtml(w.name || w.code || 'Row')}</strong>
                    <span>${w.code ? `${escapeHtml(w.code)} · ` : ''}${w.pctText ? `${escapeHtml(w.pctText)} · ` : ''}${escapeHtml(w.reason || 'Review')}</span>
                  </div>`).join('')}
              </div>` : ''}
          </div>` : ''}
        <div id="omPermList" class="om-compact-list">${buildPermanentRowsHtml()}</div>
      </section>`;
  }

  function buildTransitionRowsHtml(tr) {
    const listMap = {
      prepare: tr.prepare || [],
      keep: tr.keep || [],
      remove: tr.remove || [],
      price_changed: tr.priceChanged || []
    };
    const q = transitionSearch.trim().toUpperCase();
    const activeItems = (listMap[transitionTab] || []).filter(it =>
      !q || `${it.name || ''} ${it.code || ''}`.toUpperCase().includes(q)
    );
    if (!activeItems.length) return `<div class="om-empty">No items match this view.</div>`;
    const html = activeItems.slice(0, 250).map(it => {
      if (transitionTab === 'prepare') {
        const checked = transitionSelectedCodes.has(it.code);
        const isRep = it.action === 'REPLACE';
        const priceNote = isRep ? `₹${escapeHtml(it.prevSp)} → ₹${escapeHtml(it.newSp)}` : `₹${escapeHtml(it.newSp)}`;
        return `
          <label class="om-tr-row is-prepare">
            <input type="checkbox" class="om-tr-check" data-om-tr-check="${escapeHtml(it.code)}" ${checked ? 'checked' : ''}>
            <div class="om-tr-main">
              <div class="om-tr-top">
                <span class="om-tr-name">${escapeHtml(it.name || it.code)}</span>
                <span class="om-tr-price">${priceNote}</span>
              </div>
              <div class="om-tr-sub">
                <span class="om-cmp-meta">${escapeHtml(it.code)}</span>
                <span class="om-grp-badge ${isRep ? 'is-rev' : 'is-draft'}">${isRep ? 'REPLACE' : 'NEW'}</span>
              </div>
            </div>
          </label>`;
      }
      const priceNote = transitionTab === 'keep'
        ? `₹${escapeHtml(it.sp)}`
        : (transitionTab === 'remove' ? `Old ₹${escapeHtml(it.prevSp)}` : `₹${escapeHtml(it.prevSp)} → ₹${escapeHtml(it.newSp)}`);
      return `
        <div class="om-tr-row">
          <div class="om-tr-main">
            <div class="om-tr-top">
              <span class="om-tr-name">${escapeHtml(it.name || it.code)}</span>
              <span class="om-tr-price">${priceNote}</span>
            </div>
            <div class="om-tr-sub">
              <span class="om-cmp-meta">${escapeHtml(it.code)}</span>
            </div>
          </div>
        </div>`;
    }).join('');
    return activeItems.length > 250
      ? `${html}<div class="mini">Showing first 250 of ${activeItems.length} rows. Export Excel for the complete list.</div>`
      : html;
  }

  function updateTransitionListDom() {
    const tr = activeTransitionObject();
    const listEl = document.getElementById('omTransitionRows');
    if (listEl && tr?.hasPrevious) {
      listEl.innerHTML = buildTransitionRowsHtml(tr);
      mount.querySelectorAll('[data-om-tr-check]').forEach(chk => {
        chk.addEventListener('change', () => {
          const code = chk.dataset.omTrCheck;
          if (chk.checked) transitionSelectedCodes.add(code);
          else transitionSelectedCodes.delete(code);
          render();
        });
      });
    }
  }

  function renderTransitionViewHtml() {
    const tr = activeTransitionObject();
    const title = transitionKind === 'CORE' ? 'CORE FOCUS TRANSITION' : 'NON-CORE FOCUS TRANSITION';
    const pastList = (focusTransitions.history || []).filter(h => h && h.kind === transitionKind);
    const hasManual = !!(manualTransition && manualTransition.kind === transitionKind);

    const pickerHtml = `
      <div class="om-tr-picker-box">
        <div class="om-tr-kind-row" role="tablist" aria-label="FOCUS type">
          <button type="button" role="tab" id="omTrKindCore" class="om-opt-chip ${transitionKind === 'CORE' ? 'active' : ''}" data-om-tr-kind="CORE">CORE</button>
          <button type="button" role="tab" id="omTrKindNonCore" class="om-opt-chip ${transitionKind === 'NONCORE' ? 'active' : ''}" data-om-tr-kind="NONCORE">NON-CORE</button>
          ${hasManual ? `<button type="button" class="text-button" id="omTrClearManualBtn">Use Active</button>` : ''}
        </div>
        <div class="om-upload-row">
          <label class="action ghost om-upload-btn om-file-btn">
            <span>${manualPrevFile ? escapeHtml(manualPrevFile.name.slice(0, 18)) : 'Previous Excel'}</span>
            <input id="omTrPrevFile" type="file" accept=".xlsx,.xls,.csv,.tsv,.txt" hidden>
          </label>
          <label class="action ghost om-upload-btn om-file-btn">
            <span>${manualNextFile ? escapeHtml(manualNextFile.name.slice(0, 18)) : 'New Excel'}</span>
            <input id="omTrNextFile" type="file" accept=".xlsx,.xls,.csv,.tsv,.txt" hidden>
          </label>
        </div>
        <button type="button" class="action primary om-full-btn" id="omTrCompareBtn" ${manualComparing ? 'disabled' : ''}>${manualComparing ? 'Comparing…' : 'Compare Reports'}</button>
        <div class="mini">Read-only comparison (CODE + Offer SP only). Never modifies active FOCUS or Stock Report.</div>
        ${manualTransitionError ? `<div class="notice warn">${escapeHtml(manualTransitionError)}</div>` : ''}
      </div>`;

    if (!tr || !tr.hasPrevious) {
      return `
        <section class="card om-compact-card" id="omTransitionSection">
          ${pickerHtml}
          <div class="om-empty">Select Previous &amp; New ${transitionKind === 'CORE' ? 'CORE' : 'NON-CORE'} FOCUS files above, or import the next FOCUS report in the <strong>Import</strong> tab for automatic transitions.</div>
        </section>`;
    }

    ensureTransitionSelection(tr);
    const c = tr.counts || {};
    const selectedCount = (tr.prepare || []).filter(it => transitionSelectedCodes.has(it.code)).length;
    const periodLine = `${tr.prevPeriod || tr.prevFile || 'Previous'} → ${tr.nextPeriod || tr.nextFile || 'Incoming'}`;

    return `
      <section class="card om-compact-card" id="omTransitionSection">
        ${pickerHtml}
        <div class="om-compare-meta">
          <div class="mini"><strong>${title}</strong>${hasManual ? ' · Manual 2-File' : ' · Automatic'} · ${escapeHtml(periodLine)}</div>
        </div>

        <div class="om-tr-counts" role="tablist" aria-label="FOCUS transition counts">
          <button type="button" role="tab" class="om-tr-pill ${transitionTab === 'keep' ? 'active' : ''}" data-om-tr-tab="keep">
            <b>${c.keep ?? 0}</b><span>KEEP</span>
          </button>
          <button type="button" role="tab" class="om-tr-pill is-prep ${transitionTab === 'prepare' ? 'active' : ''}" data-om-tr-tab="prepare">
            <b>${c.prepare ?? 0}</b><span>PREPARE</span>
          </button>
          <button type="button" role="tab" class="om-tr-pill is-rem ${transitionTab === 'remove' ? 'active' : ''}" data-om-tr-tab="remove">
            <b>${c.remove ?? 0}</b><span>REMOVE</span>
          </button>
          <button type="button" role="tab" class="om-tr-pill is-chg ${transitionTab === 'price_changed' ? 'active' : ''}" data-om-tr-tab="price_changed">
            <b>${c.priceChanged ?? 0}</b><span>PRICE CHANGED</span>
          </button>
        </div>

        <input id="omTrSearchInput" class="om-compact-search" type="search" value="${escapeHtml(transitionSearch)}" placeholder="Search product or code" autocomplete="off">

        ${(tr.review || []).length ? `
          <div class="om-warn-collapse">
            <button type="button" class="om-warn-toggle" id="omToggleTrReviewBtn" aria-expanded="${transitionReviewOpen}">
              <span>⚠ Review (${tr.review.length})</span>
              <span>${transitionReviewOpen ? '▴' : '▾'}</span>
            </button>
            ${transitionReviewOpen ? `
              <div class="om-warn-list">
                ${tr.review.slice(0, 60).map(r => `
                  <div class="om-warn-item">
                    <strong>${escapeHtml(r.name || r.code || 'Row')}</strong>
                    <span>${r.code ? `${escapeHtml(r.code)} · ` : ''}${escapeHtml(r.reason || 'Check FOCUS row')}</span>
                  </div>`).join('')}
              </div>` : ''}
          </div>` : ''}

        ${transitionTab === 'prepare' && (tr.prepare || []).length ? `
          <div class="om-tr-selbar">
            <span class="mini">${selectedCount} of ${tr.prepare.length} selected (${c.newCount ?? 0} new, ${c.replace ?? 0} replace)</span>
            <div class="om-tr-selinks">
              <button type="button" class="text-button" id="omTrSelectAllBtn">All</button>
              <button type="button" class="text-button" id="omTrSelectNoneBtn">None</button>
            </div>
          </div>` : ''}

        <div class="om-tr-actions">
          ${transitionTab === 'prepare' ? `<button type="button" class="action primary compact-action" id="omPrepareBoardsBtn" ${selectedCount ? '' : 'disabled'}>Prepare ${selectedCount} Boards</button>` : ''}
          <button type="button" class="action ghost compact-action" id="omExportTransitionBtn">Export Excel</button>
          <button type="button" class="action ghost compact-action" id="omShareTransitionBtn">Share Report</button>
        </div>

        <div id="omTransitionRows" class="om-compact-list">${buildTransitionRowsHtml(tr)}</div>

        ${pastList.length ? `
          <div class="om-warn-collapse om-tr-hist-box">
            <button type="button" class="om-warn-toggle" id="omToggleTrHistoryBtn" aria-expanded="${transitionHistoryOpen}">
              <span>Past transitions (${pastList.length})</span>
              <span>${transitionHistoryOpen ? '▴' : '▾'}</span>
            </button>
            ${transitionHistoryOpen ? `
              <div class="om-warn-list">
                ${pastList.map(h => `
                  <div class="om-warn-item">
                    <strong>${escapeHtml(`${h.prevPeriod || 'Prev'} → ${h.nextPeriod || 'New'}`)}</strong>
                    <span>KEEP ${h.counts?.keep ?? 0} · PREPARE ${h.counts?.prepare ?? 0} · REMOVE ${h.counts?.remove ?? 0}</span>
                  </div>`).join('')}
              </div>` : ''}
          </div>` : ''}
      </section>`;
  }

  function renderImportViewHtml() {
    const sheetsHtml = draft.sheetAnalyses.length > 1
      ? draft.sheetAnalyses.map(a => {
        const isCombined = draft.combinedSheetNames.includes(a.name);
        const checked = draft.selectedSheets.has(a.name);
        return `
          <label class="om-sheet-item ${isCombined ? 'is-combined' : ''}">
            <input type="checkbox" data-om-sheet-check="${escapeHtml(a.name)}" ${checked ? 'checked' : ''} ${!a.parsed.hasHeader ? 'disabled' : ''}>
            <div class="om-sheet-meta">
              <strong>${escapeHtml(a.name)} ${isCombined ? '<span class="tag">Combined</span>' : ''}</strong>
              <span>${a.parsed.hasHeader ? `${a.itemCount} item(s)` : 'No header'}</span>
            </div>
          </label>`;
      }).join('')
      : '';

    return `
      <section class="card om-compact-card">
        <div class="section-title">
          <h2>Import Offer</h2>
          <button type="button" class="action ghost compact-action" id="omBackToCompareBtn">← Groups</button>
        </div>
        <div class="om-upload-row">
          <label class="action primary om-upload-btn">
            Choose File
            <input id="omOfferFile" type="file" accept=".xlsx,.xls,.csv,.tsv,.txt,image/*" hidden>
          </label>
          <label class="action ghost om-upload-btn">
            Photo / OCR
            <input id="omOfferCamera" type="file" accept="image/*" capture="environment" hidden>
          </label>
        </div>
        <div class="mini">Supports .xlsx, .xls (text/HTML), .csv, .tsv, .txt, and offer photos. Compare Only is default.</div>
        ${draft.sourceFile ? `<div class="mini">Loaded: <strong>${escapeHtml(draft.sourceFile)}</strong> · ${draft.parsedItems.length} item(s)</div>` : ''}
        ${draft.statusMsg ? `<div class="notice compact-pill">${escapeHtml(draft.statusMsg)}</div>` : ''}
        ${draft.errorMsg ? `<div class="notice warn">${escapeHtml(draft.errorMsg)}</div>` : ''}
        ${draft.parseWarnings.length ? `<div class="mini">${draft.parseWarnings.map(escapeHtml).join(' • ')}</div>` : ''}
        ${draft.combinedWarnings.map(w => `<div class="notice warn">${escapeHtml(w.message)}</div>`).join('')}
        ${sheetsHtml ? `<div class="om-sheet-list">${sheetsHtml}</div>` : ''}
        ${draft.parsedItems.length ? `
          <div class="om-btn-row">
            <button type="button" class="action primary" id="omViewResultsBtn">View Comparison</button>
            <button type="button" class="action ghost" id="omResetDraftBtn">Clear</button>
          </div>` : ''}
      </section>

      ${draft.parsedItems.length ? `
        <section class="card om-compact-card">
          <div class="section-title"><h2>Save Offer (Optional)</h2><span class="tag">Optional</span></div>
          <label class="field">Offer Name
            <input id="omOfferName" type="text" value="${escapeHtml(draft.offerName)}" placeholder="Offer name" autocomplete="off">
          </label>
          <label class="field">Type
            <select id="omOfferType">
              ${CAMPAIGN_TYPES.map(t => `<option value="${escapeHtml(t.id)}" ${draft.offerType === t.id ? 'selected' : ''}>${escapeHtml(t.label)}</option>`).join('')}
            </select>
          </label>
          <div class="om-opt-toggles">
            <button type="button" class="om-opt-chip ${draft.datesOpen ? 'active' : ''}" id="omToggleDatesBtn">+ Dates</button>
            <button type="button" class="om-opt-chip ${draft.reminderOpen || draft.reminderEnabled ? 'active' : ''}" id="omToggleReminderBtn">+ Reminder</button>
          </div>
          ${draft.datesOpen ? `
            <div class="om-optional-box">
              <div class="input-grid">
                <label class="field">Start Date<input id="omStartDate" type="date" value="${escapeHtml(draft.startDate)}"></label>
                <label class="field">End Date<input id="omEndDate" type="date" value="${escapeHtml(draft.endDate)}"></label>
              </div>
            </div>` : ''}
          ${draft.reminderOpen ? `
            <div class="om-optional-box">
              <label class="om-inline-check">
                <input type="checkbox" id="omReminderEnabled" ${draft.reminderEnabled ? 'checked' : ''}>
                <span>Optional closing reminder</span>
              </label>
              <div class="input-grid">
                <label class="field">Date<input id="omReminderDate" type="date" value="${escapeHtml(draft.reminderDate || draft.endDate || '')}"></label>
                <label class="field">Time (suggested 21:00)<input id="omReminderTime" type="time" value="${escapeHtml(draft.reminderTime || DEFAULT_REMINDER_TIME)}"></label>
              </div>
            </div>` : ''}
          <button type="button" class="action primary om-full-btn" id="omSaveCampaignBtn">Save Offer</button>
        </section>` : ''}

      ${campaigns.length ? `
        <section class="card om-compact-card">
          <button type="button" class="om-warn-toggle" id="omToggleSavedListsBtn" aria-expanded="${savedListsOpen}">
            <span>Saved Offer Lists (${campaigns.length})</span>
            <span>${savedListsOpen ? '▴' : '▾'}</span>
          </button>
          ${savedListsOpen ? `
            <div class="om-compact-list">
              ${campaigns.map(c => `
                <div class="om-compact-row">
                  <div class="om-row-main">
                    <span class="om-row-name">${escapeHtml(c.name || 'Saved Offer')}</span>
                    <span class="om-row-code">${Array.isArray(c.items) ? c.items.length : (c.itemCount || 0)} item(s)${c.endDate ? ` · End ${escapeHtml(formatDisplayDate(c.endDate))}` : ''}</span>
                  </div>
                  <button type="button" class="om-group-del-btn" data-om-delete-offer="${escapeHtml(c.id)}" aria-label="Delete ${escapeHtml(c.name || 'offer')}">${TRASH_ICON_SVG}</button>
                </div>`).join('')}
            </div>` : ''}
        </section>` : ''}
    `;
  }

  function bindEvents() {
    document.getElementById('omImportToggleBtn')?.addEventListener('click', () => {
      activeView = activeView === 'import' ? (activeGroupId ? 'detail' : 'groups') : 'import';
      render();
    });
    document.getElementById('omBackToCompareBtn')?.addEventListener('click', () => {
      activeView = activeGroupId ? 'detail' : 'groups';
      render();
    });
    document.getElementById('omBackToGroupsBtn')?.addEventListener('click', () => {
      activeView = 'groups';
      activeGroupId = '';
      searchQuery = '';
      belowCostOnly = false;
      warningsOpen = false;
      expandedCmpKey = '';
      render();
    });
    document.getElementById('omViewResultsBtn')?.addEventListener('click', () => {
      recomputeComparisons();
      activeGroupId = draft.parsedItems.length ? 'draft_compare' : activeGroupId;
      activeView = activeGroupId ? 'detail' : 'groups';
      activeResultTab = 'not_updated';
      belowCostOnly = false;
      expandedCmpKey = '';
      render();
    });
    document.getElementById('omClearDraftBtn')?.addEventListener('click', () => {
      draft = createEmptyDraft();
      recomputeComparisons();
      activeGroupId = '';
      activeView = 'groups';
      render();
    });
    document.getElementById('omResetDraftBtn')?.addEventListener('click', () => {
      draft = createEmptyDraft();
      recomputeComparisons();
      activeGroupId = '';
      render();
    });

    mount.querySelectorAll('[data-om-open-group]').forEach(btn => {
      btn.addEventListener('click', () => {
        activeGroupId = btn.dataset.omOpenGroup;
        activeResultTab = 'not_updated';
        belowCostOnly = false;
        searchQuery = '';
        warningsOpen = false;
        expandedCmpKey = '';
        activeView = 'detail';
        render();
      });
    });

    mount.querySelectorAll('[data-om-res-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        activeResultTab = btn.dataset.omResTab;
        expandedCmpKey = '';
        updateListDom();
      });
    });

    bindExpandRows();

    document.getElementById('omBelowCostFilterBtn')?.addEventListener('click', () => {
      belowCostOnly = !belowCostOnly;
      const bcBtn = document.getElementById('omBelowCostFilterBtn');
      if (bcBtn) bcBtn.setAttribute('aria-pressed', String(belowCostOnly));
      updateListDom();
    });

    // Update list in place so Android IME keyboard never closes while typing
    document.getElementById('omSearchInput')?.addEventListener('input', e => {
      searchQuery = e.target.value;
      updateListDom();
    });

    document.getElementById('omToggleWarningsBtn')?.addEventListener('click', () => {
      warningsOpen = !warningsOpen;
      render();
    });
    document.getElementById('omToggleSavedListsBtn')?.addEventListener('click', () => {
      savedListsOpen = !savedListsOpen;
      render();
    });

    // Top section tabs: FOCUS | PERMANENT | TRANSITION
    mount.querySelectorAll('[data-om-section]').forEach(btn => {
      btn.addEventListener('click', () => {
        const sec = btn.dataset.omSection;
        activeSection = sec;
        if (sec === 'focus') {
          activeView = activeGroupId ? 'detail' : 'groups';
        }
        render();
      });
    });

    // PERMANENT events
    mount.querySelectorAll('[data-om-perm-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        permResultTab = btn.dataset.omPermTab;
        updatePermanentListDom();
      });
    });
    document.getElementById('omPermSearch')?.addEventListener('input', e => {
      permSearch = e.target.value;
      updatePermanentListDom();
    });
    document.getElementById('omPermBcBtn')?.addEventListener('click', () => {
      permBelowCostOnly = !permBelowCostOnly;
      updatePermanentListDom();
    });
    document.getElementById('omPermWarnToggle')?.addEventListener('click', () => {
      permWarningsOpen = !permWarningsOpen;
      render();
    });

    // Standalone FOCUS Transition events
    mount.querySelectorAll('[data-om-tr-kind]').forEach(btn => {
      btn.addEventListener('click', () => {
        transitionKind = btn.dataset.omTrKind;
        transitionTab = 'prepare';
        transitionSearch = '';
        transitionSelectionForId = '';
        manualTransitionError = '';
        render();
      });
    });
    document.getElementById('omTrPrevFile')?.addEventListener('change', e => {
      manualPrevFile = e.target.files?.[0] || null;
      manualTransitionError = '';
      render();
    });
    document.getElementById('omTrNextFile')?.addEventListener('change', e => {
      manualNextFile = e.target.files?.[0] || null;
      manualTransitionError = '';
      render();
    });
    document.getElementById('omTrCompareBtn')?.addEventListener('click', handleManualTransitionCompare);
    document.getElementById('omTrClearManualBtn')?.addEventListener('click', () => {
      manualTransition = null;
      manualTransitionError = '';
      transitionSelectionForId = '';
      render();
    });
    document.getElementById('omTrSearchInput')?.addEventListener('input', e => {
      transitionSearch = e.target.value;
      updateTransitionListDom();
    });
    mount.querySelectorAll('[data-om-tr-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        transitionTab = btn.dataset.omTrTab;
        render();
      });
    });
    mount.querySelectorAll('[data-om-tr-check]').forEach(chk => {
      chk.addEventListener('change', () => {
        const code = chk.dataset.omTrCheck;
        if (chk.checked) transitionSelectedCodes.add(code);
        else transitionSelectedCodes.delete(code);
        render();
      });
    });
    document.getElementById('omTrSelectAllBtn')?.addEventListener('click', () => {
      const tr = activeTransitionObject();
      if (!tr) return;
      transitionSelectedCodes = new Set((tr.prepare || []).map(it => it.code).filter(Boolean));
      render();
    });
    document.getElementById('omTrSelectNoneBtn')?.addEventListener('click', () => {
      transitionSelectedCodes.clear();
      render();
    });
    document.getElementById('omToggleTrReviewBtn')?.addEventListener('click', () => {
      transitionReviewOpen = !transitionReviewOpen;
      render();
    });
    document.getElementById('omToggleTrHistoryBtn')?.addEventListener('click', () => {
      transitionHistoryOpen = !transitionHistoryOpen;
      render();
    });
    document.getElementById('omPrepareBoardsBtn')?.addEventListener('click', handlePrepareTransitionBoards);
    document.getElementById('omExportTransitionBtn')?.addEventListener('click', handleExportTransitionExcel);
    document.getElementById('omShareTransitionBtn')?.addEventListener('click', handleShareTransitionReport);

    document.getElementById('omOfferFile')?.addEventListener('change', e => handleFileSelected(e.target.files?.[0]));
    document.getElementById('omOfferCamera')?.addEventListener('change', e => handleFileSelected(e.target.files?.[0]));

    mount.querySelectorAll('[data-om-sheet-check]').forEach(chk => {
      chk.addEventListener('change', () => {
        const sName = chk.dataset.omSheetCheck;
        if (chk.checked) draft.selectedSheets.add(sName);
        else draft.selectedSheets.delete(sName);
        recomputeDraftItems();
        render();
      });
    });

    document.getElementById('omOfferName')?.addEventListener('input', e => { draft.offerName = e.target.value; });
    document.getElementById('omOfferType')?.addEventListener('change', e => { draft.offerType = e.target.value; });
    document.getElementById('omToggleDatesBtn')?.addEventListener('click', () => { draft.datesOpen = !draft.datesOpen; render(); });
    document.getElementById('omToggleReminderBtn')?.addEventListener('click', () => { draft.reminderOpen = !draft.reminderOpen; render(); });
    document.getElementById('omStartDate')?.addEventListener('change', e => { draft.startDate = e.target.value; });
    document.getElementById('omEndDate')?.addEventListener('change', e => { draft.endDate = e.target.value; });
    document.getElementById('omReminderEnabled')?.addEventListener('change', e => { draft.reminderEnabled = !!e.target.checked; });
    document.getElementById('omReminderDate')?.addEventListener('change', e => { draft.reminderDate = e.target.value; });
    document.getElementById('omReminderTime')?.addEventListener('change', e => { draft.reminderTime = e.target.value || DEFAULT_REMINDER_TIME; });
    document.getElementById('omSaveCampaignBtn')?.addEventListener('click', handleSaveOffer);

    mount.querySelectorAll('[data-om-delete-offer]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        handleDeleteSavedOffer(btn.dataset.omDeleteOffer);
      });
    });
  }

  function render() {
    let bodyHtml = '';
    if (loadError) {
      bodyHtml = `<div class="card"><div class="notice warn">Offline storage unavailable: ${escapeHtml(loadError)}</div></div>`;
    } else if (activeView === 'import' && activeSection === 'focus') {
      bodyHtml = renderImportViewHtml();
    } else if (activeSection === 'permanent') {
      bodyHtml = renderPermanentViewHtml();
    } else if (activeSection === 'transition') {
      bodyHtml = renderTransitionViewHtml();
    } else if (activeView === 'detail' && activeGroup()) {
      bodyHtml = renderDetailViewHtml();
    } else {
      bodyHtml = renderGroupsViewHtml();
    }

    const permBadge = permEval?.notUpdated?.length ? ` (${permEval.notUpdated.length})` : '';
    mount.innerHTML = `
      <div class="om-shell" id="offerManagerShell">
        <section class="card om-header-card">
          <h1>Offer Manager</h1>
          ${activeSection === 'focus' ? `<button type="button" class="action ${activeView === 'import' ? 'ghost' : 'primary'} compact-action" id="omImportToggleBtn">${activeView === 'import' ? '← Groups' : '+ Import'}</button>` : ''}
        </section>
        <nav class="om-subtabs" role="tablist" aria-label="Offer Manager sections">
          <button type="button" role="tab" id="omSecFocus" class="om-subtab-btn ${activeSection === 'focus' ? 'active' : ''}" data-om-section="focus" aria-selected="${activeSection === 'focus'}">FOCUS</button>
          <button type="button" role="tab" id="omSecPermanent" class="om-subtab-btn ${activeSection === 'permanent' ? 'active' : ''}" data-om-section="permanent" aria-selected="${activeSection === 'permanent'}">PERMANENT${permBadge}</button>
          <button type="button" role="tab" id="omSecTransition" class="om-subtab-btn ${activeSection === 'transition' ? 'active' : ''}" data-om-section="transition" aria-selected="${activeSection === 'transition'}">TRANSITION</button>
        </nav>
        ${bodyHtml}
      </div>
    `;
    bindEvents();
  }

  async function show() {
    await ensureLoaded(false);
    recomputeComparisons();
    render();
  }

  async function refresh() {
    await ensureLoaded(true);
    recomputeComparisons();
    render();
  }

  // Automatically recalculate comparisons and reload FOCUS/PERMANENT snapshots whenever reports change
  window.addEventListener('aurem-master-updated', () => {
    ensureLoaded(true).then(() => {
      if (!mount.classList.contains('hidden')) render();
    }).catch(() => {});
  });

  window.auremRenderOfferManager = show;
  window.auremOfferManagerRefresh = refresh;
  window.auremSetOfferSubTab = tab => {
    if (tab === 'permanent' || tab === 'transition') {
      activeSection = tab;
    } else if (tab === 'import') {
      activeSection = 'focus';
      activeView = 'import';
    } else {
      activeSection = 'focus';
      activeView = activeGroupId ? 'detail' : 'groups';
    }
    show();
  };

  window.auremGetOfferSummary = async () => {
    await ensureLoaded(false);
    recomputeComparisons();
    const ctx = safeContext();
    const masterProducts = ctx?.master?.products || {};
    const stockCount = Object.keys(masterProducts).length;
    const stockLoaded = stockCount > 0;
    const groups = buildOfferGroups(campaigns, ctx, {
      draftGroup: draft.parsedItems.length
        ? { name: draft.offerName || draft.sourceFile || 'Imported Offer', sourceFile: draft.sourceFile, items: draft.parsedItems }
        : null,
      focusSnapshots,
      focusTransitions
    });
    const pickFocus = kind => {
      const g = groups.find(x => x.isAutoFocus && x.focusKind === kind);
      const snap = kind === 'core' ? focusSnapshots?.core : focusSnapshots?.noncore;
      const rawCtxList = kind === 'core' ? (ctx?.focus || []) : (ctx?.nonCoreFocus || []);
      const hasData = !!(g || (snap?.items?.length) || (Array.isArray(rawCtxList) && rawCtxList.length));
      return {
        hasData,
        hasStock: Boolean(g?.hasStock ?? stockLoaded),
        total: Number(g?.total || 0),
        matched: Number(g?.updatedCount || 0),
        needUpdate: Number(g?.notUpdatedCount || 0),
        needsReview: Number(g?.reviewCount || 0),
        belowCost: Number(g?.belowCostCount || 0),
        sourceFile: g?.sourceFile || snap?.fileName || '',
        periodLabel: g?.periodLabel || ''
      };
    };
    const core = pickFocus('core');
    const noncore = pickFocus('noncore');
    const focus = {
      hasData: core.hasData || noncore.hasData,
      hasStock: stockLoaded,
      core,
      noncore,
      groups: groups.filter(g => g.isAutoFocus).length,
      total: core.total + noncore.total,
      matched: core.matched + noncore.matched,
      needUpdate: core.needUpdate + noncore.needUpdate,
      needsReview: core.needsReview + noncore.needsReview,
      belowCost: core.belowCost + noncore.belowCost
    };
    const permHasData = Boolean(permEval?.hasData || permSnapshot?.items?.length || (Array.isArray(ctx?.permanent) && ctx.permanent.length));
    const permanent = {
      hasData: permHasData,
      hasStock: Boolean(permEval?.hasStock ?? stockLoaded),
      status: permHasData ? 'ready' : 'empty',
      total: Number(permEval?.total || 0),
      updated: Number(permEval?.updated?.length || 0),
      notUpdated: Number(permEval?.notUpdated?.length || 0),
      warnings: Number(permEval?.warnings?.length || 0),
      belowCost: Number(permEval?.belowCostCount || 0),
      fileName: permEval?.fileName || permSnapshot?.fileName || ''
    };
    const tr = activeTransitionObject();
    const trCounts = tr?.counts || null;
    const trPrepareCodes = (tr?.prepare || []).map(it => it.code).filter(Boolean);
    const transition = tr ? {
      kind: transitionKind,
      period: tr.nextPeriod || '',
      prepare: Number(trCounts?.prepare ?? trPrepareCodes.length ?? 0),
      priceChanged: Number(trCounts?.priceChanged ?? (tr.priceChanged?.length || 0)),
      remove: Number(trCounts?.remove ?? (tr.remove?.length || 0)),
      keep: Number(trCounts?.keep ?? (tr.keep?.length || 0)),
      prepareCodes: trPrepareCodes.slice(0, 100)
    } : null;
    return {
      loaded,
      loadError,
      datasets: {
        stockLoaded,
        stockCount,
        coreFocusLoaded: core.hasData,
        coreFocusCount: core.total || (focusSnapshots?.core?.items?.length || 0),
        nonCoreFocusLoaded: noncore.hasData,
        nonCoreFocusCount: noncore.total || (focusSnapshots?.noncore?.items?.length || 0),
        permanentLoaded: permHasData,
        permanentCount: permanent.total || (permSnapshot?.items?.length || 0),
        transitionLoaded: Boolean(transition)
      },
      focus,
      permanent,
      transition
    };
  };

  return { show, refresh };
}
