/* AUREM Smart Replica 3.0 — AI-First Faithful Reconstruction, Safe-Spacing & Correction Editor */
import { exportDescriptorPdf } from './turbo_export.js';
import { attachAutoUppercase } from './app.js';
import { enhancePixelsSafe, detectPosterQuadFromPixels, processReplicaBrowserFallback } from './smart_replica_fallback.js';
import {
  REPLICA_SCHEMA_VERSION,
  REPLICA_ELEMENT_ROLES,
  addElementToBlueprint,
  deleteElementFromBlueprint,
  migrateReplicaRecordV2ToV3
} from './smart_replica_blueprint.js';
import { applySafeSpacing } from './smart_replica_spacing.js';
import { REPLICA_BOARD_GRID_SIZES, renderBlueprintSvg, buildReplicaSheetPlanV3 } from './smart_replica_renderer.js';
import { analyzeSmartReplicaWithAi, extractArtworkCropsFromMaster } from './smart_replica_ai.js';

export { enhancePixelsSafe, detectPosterQuadFromPixels, REPLICA_BOARD_GRID_SIZES };

export function buildReplicaSvg({ blueprint, enhancedMasterDataUrl = '', orientation = 'portrait', layers = [], selectedLayerId = '', cropDataUrls = {}, interactive = false }) {
  const bp = blueprint
    ? blueprint
    : migrateReplicaRecordV2ToV3({ orientation, enhancedMasterDataUrl, layers });
  return renderBlueprintSvg(bp, { interactive, selectedElementId: selectedLayerId, cropDataUrls });
}

export function buildReplicaSheetPlan({ svg, boardSize = '1/1', orientation = 'portrait', copies = 1 }) {
  return buildReplicaSheetPlanV3({ svg, boardSize, orientation, copies });
}

const R$ = id => document.getElementById(id);
const rEsc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));
const DB_KEY = 'auremSmartReplicas';

function getDb() {
  return new Promise((yes, no) => {
    const r = indexedDB.open('AUREM_Offline_Data', 1);
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains('data')) r.result.createObjectStore('data');
    };
    r.onsuccess = () => yes(r.result);
    r.onerror = () => no(r.error);
  });
}

async function loadReplicas() {
  let db = null;
  try {
    db = await getDb();
    return await new Promise((yes, no) => {
      const tx = db.transaction('data', 'readonly');
      const r = tx.objectStore('data').get(DB_KEY);
      r.onsuccess = () => yes(Array.isArray(r.result) ? r.result : []);
      r.onerror = () => no(r.error);
    });
  } catch (_) {
    return [];
  } finally {
    db?.close();
  }
}

async function saveReplicas(list) {
  let db = null;
  try {
    db = await getDb();
    await new Promise((yes, no) => {
      const tx = db.transaction('data', 'readwrite');
      tx.objectStore('data').put(list, DB_KEY);
      tx.oncomplete = yes;
      tx.onerror = () => no(tx.error);
    });
  } finally {
    db?.close();
  }
}

export function mountSmartReplica({ containerId, nToast, printPdf }) {
  const mount = R$(containerId);
  if (!mount) return;

  let activeId = null;
  let sourceImageDataUrl = '';
  let enhancedMasterDataUrl = '';
  let blueprint = null;
  let cropDataUrls = {};
  let boardWidth = 0;
  let boardHeight = 0;
  let cropApplied = false;
  let cropWarning = '';
  let lowResWarning = false;
  let qualityNote = '';
  let orientation = 'portrait';
  let boardSize = '1/1';
  let copies = 1;
  let designTitle = 'SMART REPLICA';
  let viewMode = 'reconstructed'; // 'reconstructed' | 'original' | 'compare'
  let undoStack = [];
  let redoStack = [];
  let selectedElementId = '';
  let savedProjects = [];
  let busy = false;
  let previewZoom = 1;

  const pushUndo = () => {
    if (!blueprint) return;
    undoStack.push(JSON.stringify(blueprint));
    if (undoStack.length > 25) undoStack.shift();
    redoStack = [];
  };

  mount.innerHTML = `
    <section class="card smart-replica-card">
      <div class="section-title">
        <h2>Smart Replica 3.0</h2>
        <span class="tag">AI Vector Reconstruction</span>
      </div>

      <div class="action-grid">
        <button type="button" id="repTakePhotoBtn" class="action primary">Take Photo</button>
        <label class="upload compact-upload">Choose Image<input type="file" id="repFileInput" accept="image/png,image/jpeg,image/webp"></label>
      </div>
      <input type="file" id="repCameraFallbackInput" class="hidden" accept="image/*" capture="environment">
      <div id="repStatusNotice" class="notice compact-pill">Take photo or choose image for faithful AI board reconstruction.</div>

      <div class="input-grid">
        <label class="field">Design Name<input type="text" id="repDesignTitle" value="SMART REPLICA"></label>
        <label class="field">Board Size<select id="repBoardSize">
          <option value="1/1" selected>1/1 (Full A4)</option>
          <option value="1/2">1/2</option>
          <option value="1/3">1/3</option>
          <option value="1/4">1/4</option>
          <option value="1/8">1/8</option>
          <option value="1/9">1/9</option>
          <option value="1/20">1/20</option>
        </select></label>
        <label class="field">Orientation<select id="repOrientation">
          <option value="portrait">Portrait</option>
          <option value="landscape">Landscape</option>
        </select></label>
        <label class="field">Copies<input type="number" id="repCopies" min="1" max="100" value="1"></label>
      </div>

      <div class="action-grid-3">
        <button type="button" id="repCreateBtn" class="action primary">Reconstruct</button>
        <button type="button" id="repUndoBtn" class="action ghost" disabled>Undo</button>
        <button type="button" id="repRedoBtn" class="action ghost" disabled>Redo</button>
      </div>

      <div class="rep-view-bar" role="group" aria-label="Preview mode">
        <div class="rep-view-pills">
          <button type="button" class="action ghost compact-action active" data-rep-view="reconstructed">Reconstructed</button>
          <button type="button" class="action ghost compact-action" data-rep-view="original">Original</button>
          <button type="button" class="action ghost compact-action" data-rep-view="compare">Compare</button>
        </div>
        <div class="rep-zoom-row">
          <button type="button" id="repZoomOut" class="action ghost compact-action" aria-label="Zoom out">−</button>
          <span id="repZoomLabel" class="tag">100%</span>
          <button type="button" id="repZoomIn" class="action ghost compact-action" aria-label="Zoom in">+</button>
        </div>
      </div>

      <div id="repPreviewStage" class="sheet-stage rep-interactive-stage">
        <p class="quiet">Upload or take a photo of any retail board to reconstruct a clean editable version.</p>
      </div>

      <details id="repLayerEditorBox" class="bulk-mapping-box">
        <summary>Correction &amp; Layout Editor · <span id="repLayerCountBadge">0</span> elements <span id="repUncertainBadge" class="rep-uncertain-count hidden"></span></summary>
        <div class="action-grid" style="margin-top:8px">
          <button type="button" id="repAddTextBtn" class="action ghost compact-action">+ Add Element</button>
          <button type="button" id="repDeleteElBtn" class="action ghost compact-action danger-text" disabled>Delete Selected</button>
        </div>
        <div class="input-grid" style="margin-top:6px">
          <label class="field">Board Background<input type="color" id="repBoardBgColor" value="#FFFFFF"></label>
          <label class="field">Border Color<input type="color" id="repBoardBorderColor" value="#111111"></label>
        </div>
        <div id="repLayerChips" class="rep-layer-chips"></div>
        <div id="repLayerControls" class="hidden">
          <label class="field">Text Content<input type="text" id="repLayerText"></label>
          <div class="input-grid">
            <label class="field">Role<select id="repLayerRole">
              ${REPLICA_ELEMENT_ROLES.map(r => `<option value="${r}">${r.toUpperCase()}</option>`).join('')}
            </select></label>
            <label class="field">Font Size %<input type="number" id="repLayerFontSize" min="1.5" max="32" step="0.5"></label>
            <label class="field">Align<select id="repLayerAlign"><option value="center">Center</option><option value="left">Left</option><option value="right">Right</option></select></label>
            <label class="field">Weight<select id="repLayerWeight"><option value="700">Bold</option><option value="800">ExtraBold</option><option value="900">Black</option></select></label>
            <label class="field">Text Color<input type="color" id="repLayerColor" value="#111111"></label>
            <label class="field">Box Fill<input type="color" id="repLayerBgColor" value="#FFFFFF"></label>
          </div>
          <div class="action-grid">
            <label class="field checkbox-label"><span><input type="checkbox" id="repLayerHasBg"> Use Box Fill</span></label>
            <label class="field checkbox-label"><span><input type="checkbox" id="repLayerUppercase"> ALL CAPS</span></label>
          </div>
          <div id="repLayerWarn" class="notice warn hidden"></div>
          <button type="button" id="repConfirmCertainBtn" class="action ghost compact-action hidden">Mark Verified ✓</button>
        </div>
      </details>

      <div class="custom-cta-stack">
        <button type="button" id="repSaveProjectBtn" class="action primary cta-full">Save to My Saved Designs</button>
        <button type="button" id="repSaveCopyBtn" class="action ghost">Save Copy</button>
        <button type="button" id="repShareWhatsAppBtn" class="action primary">Share WhatsApp</button>
        <button type="button" id="repSavePdfBtn" class="action ghost">Save A4 PDF</button>
        <button type="button" id="repPrintBtn" class="action ghost">Print Board</button>
      </div>

      <div class="section-title n-stage-heading">
        <h3>My Saved Designs</h3>
        <span id="repSavedCount" class="tag">0 saved</span>
      </div>
      <div id="repSavedList" class="saved-replicas-list">
        <p class="quiet">No saved designs yet.</p>
      </div>
    </section>
  `;

  attachAutoUppercase(R$('repDesignTitle'));

  const setStatus = (msg, kind = '') => {
    const el = R$('repStatusNotice');
    if (!el) return;
    el.textContent = msg;
    el.className = 'notice compact-pill' + (kind ? ' ' + kind : '');
  };

  const currentEl = () => blueprint?.elements?.find(e => e.id === selectedElementId) || null;

  function syncControls() {
    const els = blueprint?.elements || [];
    R$('repLayerCountBadge').textContent = String(els.length);
    const uncertainCount = els.filter(e => e.uncertain).length;
    const uBadge = R$('repUncertainBadge');
    if (uBadge) {
      uBadge.classList.toggle('hidden', uncertainCount === 0);
      uBadge.textContent = `${uncertainCount} review`;
    }
    R$('repUndoBtn').disabled = undoStack.length === 0;
    R$('repRedoBtn').disabled = redoStack.length === 0;
    R$('repDeleteElBtn').disabled = !currentEl();
    if (blueprint) {
      R$('repBoardBgColor').value = blueprint.background?.color || '#FFFFFF';
      R$('repBoardBorderColor').value = blueprint.borders?.[0]?.strokeColor || '#111111';
    }

    const chipsEl = R$('repLayerChips');
    if (chipsEl) {
      chipsEl.innerHTML = els.length
        ? els.map(el => `<button type="button" class="action ghost compact-action ${el.id === selectedElementId ? 'active' : ''} ${el.uncertain ? 'rep-chip-uncertain' : ''}" data-select-layer="${rEsc(el.id)}">${el.uncertain ? '? ' : ''}${rEsc((el.text || el.role || 'Text').slice(0, 18))}</button>`).join('')
        : '<span class="mini">Reconstruct a board or tap + Add Element.</span>';
    }

    const sel = currentEl();
    const box = R$('repLayerControls');
    if (!sel || !box) {
      box?.classList.add('hidden');
      return;
    }
    box.classList.remove('hidden');
    R$('repLayerText').value = sel.text || '';
    R$('repLayerRole').value = sel.role || 'label';
    R$('repLayerFontSize').value = String(sel.fontSizePct || 5);
    R$('repLayerAlign').value = sel.align || 'center';
    R$('repLayerWeight').value = sel.fontWeight || '800';
    R$('repLayerColor').value = sel.textColor || '#111111';
    R$('repLayerHasBg').checked = !!sel.bgFillColor;
    R$('repLayerBgColor').value = sel.bgFillColor || '#FFFFFF';
    R$('repLayerUppercase').checked = !!sel.uppercase;

    const warnEl = R$('repLayerWarn');
    const confirmBtn = R$('repConfirmCertainBtn');
    if (warnEl && confirmBtn) {
      warnEl.classList.toggle('hidden', !sel.uncertain);
      confirmBtn.classList.toggle('hidden', !sel.uncertain);
      if (sel.uncertain) {
        warnEl.textContent = sel.uncertainReason || 'Low confidence token detected; verify text carefully.';
      }
    }
  }

  function renderPreview() {
    const stage = R$('repPreviewStage');
    if (!stage) return;
    mount.querySelectorAll('[data-rep-view]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.repView === viewMode);
    });

    if (!blueprint && !enhancedMasterDataUrl) {
      stage.innerHTML = '<p class="quiet">Take a photo or choose an image to reconstruct an editable board.</p>';
      syncControls();
      return;
    }

    const reconSvg = blueprint
      ? renderBlueprintSvg(blueprint, { interactive: viewMode === 'reconstructed', selectedElementId, cropDataUrls })
      : '';
    const origHtml = (enhancedMasterDataUrl || sourceImageDataUrl)
      ? `<img src="${enhancedMasterDataUrl || sourceImageDataUrl}" alt="Original captured board" class="rep-orig-img"/>`
      : '<p class="quiet">Original photo unavailable.</p>';

    if (viewMode === 'original') {
      stage.innerHTML = `<div class="rep-zoom-wrap" style="transform:scale(${previewZoom});transform-origin:top center;">${origHtml}</div>`;
    } else if (viewMode === 'compare') {
      stage.innerHTML = `<div class="rep-compare-grid">
        <div class="rep-compare-pane"><span class="rep-pane-tag">ORIGINAL</span>${origHtml}</div>
        <div class="rep-compare-pane"><span class="rep-pane-tag">RECONSTRUCTED</span>${reconSvg}</div>
      </div>`;
    } else {
      stage.innerHTML = `<div class="rep-zoom-wrap" style="transform:scale(${previewZoom});transform-origin:top center;">${reconSvg}</div>`;
    }
    syncControls();
  }

  let dragState = null;
  function setupStageDrag() {
    const stage = R$('repPreviewStage');
    if (!stage) return;
    const getCoords = ev => {
      const svgEl = stage.querySelector('svg');
      if (!svgEl) return null;
      const rect = svgEl.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      return {
        nx: Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)),
        ny: Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height))
      };
    };

    stage.addEventListener('pointerdown', ev => {
      if (viewMode !== 'reconstructed' || !blueprint) return;
      const resizeTarget = ev.target.closest('[data-resize-handle]');
      const layerTarget = ev.target.closest('[data-layer-id]');
      if (!resizeTarget && !layerTarget) return;
      const id = resizeTarget?.dataset.resizeHandle || layerTarget?.dataset.layerId;
      const el = blueprint.elements.find(x => x.id === id);
      const pt = getCoords(ev);
      if (!el || !pt) return;
      ev.preventDefault();
      try { stage.setPointerCapture(ev.pointerId); } catch (_) {}
      selectedElementId = id;
      pushUndo();
      dragState = {
        mode: resizeTarget ? 'resize' : 'move',
        id,
        startNx: pt.nx, startNy: pt.ny,
        origX: el.x, origY: el.y, origW: el.w, origH: el.h,
        origFont: el.fontSizePct || 5
      };
      renderPreview();
    });

    stage.addEventListener('pointermove', ev => {
      if (!dragState || !blueprint) return;
      const el = blueprint.elements.find(x => x.id === dragState.id);
      const pt = getCoords(ev);
      if (!el || !pt) return;
      ev.preventDefault();
      const dx = pt.nx - dragState.startNx;
      const dy = pt.ny - dragState.startNy;
      if (dragState.mode === 'move') {
        el.x = Math.max(0.02, Math.min(0.96 - el.w, dragState.origX + dx));
        el.y = Math.max(0.02, Math.min(0.96 - el.h, dragState.origY + dy));
      } else {
        el.w = Math.max(0.06, Math.min(0.95 - el.x, dragState.origW + dx));
        el.h = Math.max(0.03, Math.min(0.95 - el.y, dragState.origH + dy));
        const ratio = el.h / Math.max(0.02, dragState.origH);
        el.fontSizePct = Math.max(1.8, Math.min(30, Number((dragState.origFont * ratio).toFixed(1))));
      }
      el.edited = true;
      renderPreview();
    });

    const endDrag = ev => {
      if (!dragState) return;
      try { stage.releasePointerCapture(ev.pointerId); } catch (_) {}
      dragState = null;
      if (blueprint) blueprint = applySafeSpacing(blueprint);
      renderPreview();
    };
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);
  }
  setupStageDrag();

  const pendingNativeProcess = new Map();
  if (typeof window !== 'undefined') {
    window.onAuremSmartReplicaProcessed = (requestId, result) => {
      const entry = pendingNativeProcess.get(requestId);
      if (!entry) return;
      pendingNativeProcess.delete(requestId);
      if (result && result.ok) entry.resolve(result);
      else entry.reject(Error(result?.error || 'Smart Replica image preparation failed'));
    };
  }

  async function runCreateReplica() {
    if (!sourceImageDataUrl) return nToast('Take a photo or choose an image first.');
    if (busy) return;
    busy = true;
    R$('repCreateBtn').disabled = true;
    setStatus('Cropping, enhancing & running Smart Replica 3.0 layout reconstruction…');
    try {
      let prep;
      if (window.AUREMNative?.processSmartReplica) {
        const reqId = 'rep-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
        prep = await new Promise((resolve, reject) => {
          pendingNativeProcess.set(reqId, { resolve, reject });
          setTimeout(() => {
            if (pendingNativeProcess.has(reqId)) {
              pendingNativeProcess.delete(reqId);
              reject(Error('Image preprocessing timed out'));
            }
          }, 30000);
          window.AUREMNative.processSmartReplica(sourceImageDataUrl, reqId);
        });
      } else {
        prep = await processReplicaBrowserFallback(sourceImageDataUrl);
      }

      enhancedMasterDataUrl = prep.enhancedMasterDataUrl || sourceImageDataUrl;
      boardWidth = prep.width || 0;
      boardHeight = prep.height || 0;
      cropApplied = !!prep.cropApplied;
      cropWarning = prep.cropWarning || '';
      lowResWarning = !!prep.lowResWarning;
      qualityNote = prep.qualityNote || '';
      orientation = prep.naturalOrientation === 'landscape' ? 'landscape' : 'portrait';
      if (R$('repOrientation')) R$('repOrientation').value = orientation;

      const idToken = window.AUREMNative?.getGoogleIdToken?.() || '';
      const aiRes = await analyzeSmartReplicaWithAi({
        enhancedMasterDataUrl,
        orientation,
        ocrLayers: prep.ocrLayers || [],
        cropApplied,
        idToken
      });

      blueprint = aiRes.blueprint;
      cropDataUrls = aiRes.cropDataUrls || {};
      orientation = blueprint.orientation === 'landscape' ? 'landscape' : 'portrait';
      if (R$('repOrientation')) R$('repOrientation').value = orientation;
      undoStack = [];
      redoStack = [];
      selectedElementId = blueprint.elements[0]?.id || '';
      viewMode = 'reconstructed';

      const firstTitle = blueprint.elements.find(e => e.role === 'heading' || e.role === 'product')?.text;
      if (firstTitle && (!R$('repDesignTitle').value || R$('repDesignTitle').value === 'SMART REPLICA')) {
        designTitle = firstTitle.toUpperCase().slice(0, 40);
        R$('repDesignTitle').value = designTitle;
      }

      renderPreview();
      const notes = [];
      notes.push(aiRes.usedAi ? `AI reconstructed (${blueprint.elements.length} elements)` : `Local reconstructed (${blueprint.elements.length} elements)`);
      if (aiRes.note) notes.push(aiRes.note);
      if (cropWarning) notes.push(cropWarning);
      if (lowResWarning) notes.push(qualityNote);
      const uncCount = blueprint.elements.filter(e => e.uncertain).length;
      if (uncCount) notes.push(`${uncCount} item(s) marked ? for review`);
      setStatus(notes.join(' · '), (uncCount || cropWarning || lowResWarning) ? 'warn' : 'good');
    } catch (e) {
      setStatus('Replica failed: ' + e.message, 'error');
    } finally {
      busy = false;
      R$('repCreateBtn').disabled = false;
    }
  }

  async function ingestSourceDataUrl(dataUrl) {
    sourceImageDataUrl = dataUrl;
    activeId = null;
    await runCreateReplica();
  }

  async function handleFileInput(file) {
    if (!file) return;
    try {
      const reader = new FileReader();
      const dataUrl = await new Promise((resolve, reject) => {
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error || Error('Could not read image file.'));
        reader.readAsDataURL(file);
      });
      await ingestSourceDataUrl(dataUrl);
    } catch (e) {
      setStatus('Could not load photo: ' + e.message, 'warn');
    }
  }

  if (typeof window !== 'undefined') {
    window.onAuremReplicaPhotoCaptured = dataUrl => { ingestSourceDataUrl(dataUrl); };
    window.onAuremReplicaPhotoError = msg => { setStatus(msg || 'Camera failed', 'warn'); };
    window.onAuremReplicaPhotoCancelled = () => { setStatus('Camera capture cancelled.'); };
  }

  R$('repTakePhotoBtn')?.addEventListener('click', () => {
    if (window.AUREMNative?.launchSmartReplicaCamera) window.AUREMNative.launchSmartReplicaCamera();
    else R$('repCameraFallbackInput')?.click();
  });
  R$('repCameraFallbackInput')?.addEventListener('change', e => { const f = e.target.files?.[0]; e.target.value = ''; handleFileInput(f); });
  R$('repFileInput')?.addEventListener('change', e => { const f = e.target.files?.[0]; e.target.value = ''; handleFileInput(f); });
  R$('repCreateBtn')?.addEventListener('click', runCreateReplica);
  R$('repDesignTitle')?.addEventListener('input', e => { designTitle = (e.target.value || 'SMART REPLICA').trim().toUpperCase(); });

  R$('repBoardSize')?.addEventListener('change', e => {
    boardSize = REPLICA_BOARD_GRID_SIZES[e.target.value] ? e.target.value : '1/1';
    renderPreview();
  });
  R$('repOrientation')?.addEventListener('change', e => {
    orientation = e.target.value === 'landscape' ? 'landscape' : 'portrait';
    if (blueprint) {
      pushUndo();
      blueprint = applySafeSpacing({ ...blueprint, orientation });
    }
    renderPreview();
  });
  R$('repCopies')?.addEventListener('change', e => {
    copies = Math.max(1, Math.min(100, parseInt(e.target.value, 10) || 1));
    e.target.value = String(copies);
  });

  mount.querySelectorAll('[data-rep-view]').forEach(btn => {
    btn.addEventListener('click', () => { viewMode = btn.dataset.repView; renderPreview(); });
  });
  R$('repZoomIn')?.addEventListener('click', () => {
    previewZoom = Math.min(2.0, Number((previewZoom + 0.2).toFixed(1)));
    R$('repZoomLabel').textContent = Math.round(previewZoom * 100) + '%';
    renderPreview();
  });
  R$('repZoomOut')?.addEventListener('click', () => {
    previewZoom = Math.max(0.6, Number((previewZoom - 0.2).toFixed(1)));
    R$('repZoomLabel').textContent = Math.round(previewZoom * 100) + '%';
    renderPreview();
  });

  R$('repUndoBtn')?.addEventListener('click', () => {
    if (!undoStack.length || !blueprint) return;
    redoStack.push(JSON.stringify(blueprint));
    blueprint = JSON.parse(undoStack.pop());
    if (selectedElementId && !blueprint.elements.some(e => e.id === selectedElementId)) {
      selectedElementId = blueprint.elements[0]?.id || '';
    }
    renderPreview();
  });
  R$('repRedoBtn')?.addEventListener('click', () => {
    if (!redoStack.length || !blueprint) return;
    undoStack.push(JSON.stringify(blueprint));
    blueprint = JSON.parse(redoStack.pop());
    renderPreview();
  });

  R$('repAddTextBtn')?.addEventListener('click', () => {
    if (!blueprint) return nToast('Reconstruct a board first.');
    pushUndo();
    const res = addElementToBlueprint(blueprint, { text: 'NEW LABEL' });
    blueprint = applySafeSpacing(res.blueprint);
    selectedElementId = res.addedId;
    renderPreview();
  });
  R$('repDeleteElBtn')?.addEventListener('click', () => {
    if (!blueprint || !selectedElementId) return;
    pushUndo();
    blueprint = deleteElementFromBlueprint(blueprint, selectedElementId);
    selectedElementId = blueprint.elements[0]?.id || '';
    renderPreview();
  });
  R$('repConfirmCertainBtn')?.addEventListener('click', () => {
    const sel = currentEl();
    if (!sel) return;
    pushUndo();
    sel.uncertain = false;
    sel.uncertainReason = '';
    renderPreview();
  });

  R$('repBoardBgColor')?.addEventListener('input', e => {
    if (!blueprint) return;
    blueprint.background = { ...(blueprint.background || {}), type: 'solid', color: e.target.value };
    renderPreview();
  });
  R$('repBoardBorderColor')?.addEventListener('input', e => {
    if (!blueprint) return;
    if (!blueprint.borders?.length) blueprint.borders = [{ x: 0.02, y: 0.02, w: 0.96, h: 0.96, strokeColor: e.target.value, strokeWidth: 8, rx: 0 }];
    else blueprint.borders[0].strokeColor = e.target.value;
    renderPreview();
  });

  R$('repLayerChips')?.addEventListener('click', e => {
    const btn = e.target.closest('[data-select-layer]');
    if (!btn) return;
    selectedElementId = btn.dataset.selectLayer;
    renderPreview();
  });

  const bindElEdit = (elId, prop, xform = v => v) => {
    R$(elId)?.addEventListener('input', e => {
      const sel = currentEl();
      if (!sel || !blueprint) return;
      sel[prop] = xform(e.target.type === 'checkbox' ? e.target.checked : e.target.value);
      sel.edited = true;
      if (prop === 'text') sel.uncertain = false;
      blueprint = applySafeSpacing(blueprint);
      renderPreview();
    });
  };
  bindElEdit('repLayerText', 'text', v => String(v || ''));
  bindElEdit('repLayerRole', 'role', v => String(v || 'label'));
  bindElEdit('repLayerFontSize', 'fontSizePct', v => Math.max(1.5, Math.min(32, Number(v) || 5)));
  bindElEdit('repLayerAlign', 'align', v => String(v || 'center'));
  bindElEdit('repLayerWeight', 'fontWeight', v => String(v || '800'));
  bindElEdit('repLayerColor', 'textColor', v => String(v || '#111111'));
  bindElEdit('repLayerUppercase', 'uppercase', Boolean);
  R$('repLayerHasBg')?.addEventListener('change', e => {
    const sel = currentEl();
    if (!sel) return;
    pushUndo();
    sel.bgFillColor = e.target.checked ? (R$('repLayerBgColor')?.value || '#FFFFFF') : '';
    renderPreview();
  });
  R$('repLayerBgColor')?.addEventListener('input', e => {
    const sel = currentEl();
    if (!sel) return;
    if (R$('repLayerHasBg')) R$('repLayerHasBg').checked = true;
    sel.bgFillColor = e.target.value;
    renderPreview();
  });

  function renderSavedProjectsList() {
    const listEl = R$('repSavedList');
    if (!listEl) return;
    R$('repSavedCount').textContent = `${savedProjects.length} saved`;
    if (!savedProjects.length) {
      listEl.innerHTML = '<p class="quiet">No saved designs yet.</p>';
      return;
    }
    listEl.innerHTML = savedProjects.slice().reverse().map((p, revIdx) => {
      const idx = savedProjects.length - 1 - revIdx;
      const title = p.title || 'SMART REPLICA';
      const orient = (p.orientation || 'portrait').toUpperCase();
      const sz = p.boardSize || '1/1';
      return `<div class="board-item">
        <div>
          <strong>${rEsc(title)}</strong>
          <div class="subline">${rEsc(sz)} · ${rEsc(orient)} · ${p.blueprint ? 'v3' : 'v2'} · ${new Date(p.updatedAt || p.savedAt || Date.now()).toLocaleDateString('en-IN')}</div>
        </div>
        <div class="board-actions">
          <button type="button" data-open-rep="${idx}">Open</button>
          <button type="button" data-dup-rep="${idx}">Copy</button>
          <button type="button" data-del-rep="${idx}" class="danger-text">Delete</button>
        </div>
      </div>`;
    }).join('');
  }

  async function persistDesign(asNewCopy = false) {
    if (!blueprint) return nToast('Reconstruct a board first before saving.');
    const now = Date.now();
    const record = {
      id: (!asNewCopy && activeId) ? activeId : ('rep-' + now.toString(36) + '-' + Math.random().toString(36).slice(2, 5)),
      schemaVersion: REPLICA_SCHEMA_VERSION,
      title: (R$('repDesignTitle')?.value || designTitle || 'SMART REPLICA').trim().toUpperCase(),
      orientation,
      boardSize,
      copies,
      width: boardWidth,
      height: boardHeight,
      cropApplied,
      cropWarning,
      lowResWarning,
      qualityNote,
      sourceImageDataUrl,
      enhancedMasterDataUrl,
      blueprint: structuredClone(blueprint),
      cropDataUrls: structuredClone(cropDataUrls),
      savedAt: now,
      updatedAt: now
    };
    if (!asNewCopy && activeId) {
      const idx = savedProjects.findIndex(p => p.id === activeId);
      if (idx >= 0) {
        record.savedAt = savedProjects[idx].savedAt || now;
        savedProjects[idx] = record;
      } else savedProjects.push(record);
    } else {
      if (asNewCopy && !record.title.endsWith('COPY')) record.title = `${record.title} COPY`.slice(0, 48);
      activeId = record.id;
      savedProjects.push(record);
    }
    await saveReplicas(savedProjects);
    renderSavedProjectsList();
    nToast(asNewCopy ? 'Saved a duplicate copy.' : 'Saved to My Saved Designs.');
  }

  R$('repSaveProjectBtn')?.addEventListener('click', () => persistDesign(false).catch(e => nToast(e.message)));
  R$('repSaveCopyBtn')?.addEventListener('click', () => persistDesign(true).catch(e => nToast(e.message)));

  async function openProjectRecord(proj, cloneCopy = false) {
    activeId = cloneCopy ? null : proj.id;
    designTitle = (proj.title || 'SMART REPLICA') + (cloneCopy ? ' COPY' : '');
    orientation = proj.orientation === 'landscape' ? 'landscape' : 'portrait';
    boardSize = REPLICA_BOARD_GRID_SIZES[proj.boardSize] ? proj.boardSize : '1/1';
    copies = Math.max(1, Math.min(100, Number(proj.copies) || 1));
    enhancedMasterDataUrl = proj.enhancedMasterDataUrl || proj.restoredDataUrl || '';
    sourceImageDataUrl = proj.sourceImageDataUrl || enhancedMasterDataUrl;
    boardWidth = proj.width || 0;
    boardHeight = proj.height || 0;
    cropApplied = !!proj.cropApplied;
    cropWarning = proj.cropWarning || '';
    lowResWarning = !!proj.lowResWarning;
    qualityNote = proj.qualityNote || '';

    blueprint = applySafeSpacing(migrateReplicaRecordV2ToV3(proj));
    cropDataUrls = proj.cropDataUrls && typeof proj.cropDataUrls === 'object'
      ? structuredClone(proj.cropDataUrls)
      : await extractArtworkCropsFromMaster(enhancedMasterDataUrl, blueprint.artworkCrops);

    undoStack = [];
    redoStack = [];
    selectedElementId = blueprint.elements[0]?.id || '';
    viewMode = 'reconstructed';
    if (R$('repDesignTitle')) R$('repDesignTitle').value = designTitle;
    if (R$('repOrientation')) R$('repOrientation').value = orientation;
    if (R$('repBoardSize')) R$('repBoardSize').value = boardSize;
    if (R$('repCopies')) R$('repCopies').value = String(copies);
    renderPreview();
    setStatus(cloneCopy ? 'Opened editable copy.' : `Opened saved design: ${designTitle}`, 'good');
  }

  R$('repSavedList')?.addEventListener('click', async e => {
    const openBtn = e.target.closest('[data-open-rep]');
    if (openBtn) {
      const proj = savedProjects[parseInt(openBtn.dataset.openRep, 10)];
      if (proj) await openProjectRecord(proj, false);
      return;
    }
    const dupBtn = e.target.closest('[data-dup-rep]');
    if (dupBtn) {
      const proj = savedProjects[parseInt(dupBtn.dataset.dupRep, 10)];
      if (proj) await openProjectRecord(proj, true);
      return;
    }
    const delBtn = e.target.closest('[data-del-rep]');
    if (delBtn) {
      const idx = parseInt(delBtn.dataset.delRep, 10);
      if (!confirm('Delete this saved Smart Replica design?')) return;
      savedProjects.splice(idx, 1);
      await saveReplicas(savedProjects);
      renderSavedProjectsList();
      nToast('Saved design deleted.');
    }
  });

  function currentPrintPlan() {
    const exportSvg = renderBlueprintSvg(blueprint, { interactive: false, selectedElementId: '', cropDataUrls });
    return buildReplicaSheetPlanV3({ svg: exportSvg, boardSize, orientation, copies });
  }

  async function runReplicaExport(action, btn) {
    if (btn?.disabled) return;
    if (btn) btn.disabled = true;
    try {
      if (!blueprint) throw Error('Reconstruct or open a board first.');
      if (typeof window !== 'undefined' && typeof window.auremEnsureOwnerAccess === 'function') {
        const ok = await window.auremEnsureOwnerAccess();
        if (!ok) return;
      }
      const t0 = performance.now();
      const { descriptors, svgs } = currentPrintPlan();
      const fileName = `AUREM_REPLICA_${boardSize.replace('/', '-')}_${orientation.toUpperCase()}.pdf`;
      const jobTitle = `AUREM SMART REPLICA (${boardSize} ${orientation.toUpperCase()} × ${copies})`;
      if (action === 'print' && !window.AUREMNative?.buildAndExecuteVectorPdf && !window.AUREMNative?.printPdf) {
        await printPdf(svgs, jobTitle, { button: btn });
        return;
      }
      await exportDescriptorPdf({
        keyPrefix: 'smartrep',
        descriptors,
        planningMs: performance.now() - t0,
        action,
        fileName,
        jobTitle,
        targetPackage: 'whatsapp'
      });
      if (action === 'save') nToast('Smart Replica A4 PDF saved.');
    } catch (e) {
      nToast((action === 'print' ? 'Print error: ' : 'PDF error: ') + e.message);
    } finally {
      if (btn) btn.disabled = false;
      if (typeof window !== 'undefined') window.auremMaybePresentUpdateModal?.();
    }
  }

  R$('repSavePdfBtn')?.addEventListener('click', () => runReplicaExport('save', R$('repSavePdfBtn')));
  R$('repShareWhatsAppBtn')?.addEventListener('click', () => runReplicaExport('share', R$('repShareWhatsAppBtn')));
  R$('repPrintBtn')?.addEventListener('click', () => runReplicaExport('print', R$('repPrintBtn')));

  loadReplicas().then(list => {
    savedProjects = list;
    renderSavedProjectsList();
  });
}
