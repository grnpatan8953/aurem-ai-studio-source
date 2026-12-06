/* Complete Offline AUREM Backup & Restore UI (ZIP V8 + legacy JSON V7 compatibility). */
import {
  formatBackupFilename,
  collectAllBusinessData,
  buildBackupZipBytes,
  parseAndVerifyBackupBytes,
  applyVerifiedRestore,
  uint8ArrayToBase64
} from './backup.js';

const M$ = id => document.getElementById(id);

function formatSummaryLines(counts = {}) {
  return [
    counts.regStatProducts ? `• REG-STAT Products: ${counts.regStatProducts}` : null,
    counts.eanAliases ? `• EAN Aliases: ${counts.eanAliases}` : null,
    counts.verifiedProducts ? `• Remembered / Verified Products: ${counts.verifiedProducts}` : null,
    counts.racks || counts.categories ? `• Audit Locations: ${counts.racks || 0} racks, ${counts.categories || 0} categories` : null,
    counts.coreWalkBoards ? `• CORE Walk Boards: ${counts.coreWalkBoards}` : null,
    counts.nonCoreWalkBoards ? `• NON-CORE Walk Boards: ${counts.nonCoreWalkBoards}` : null,
    counts.corePrintHistory || counts.nonCorePrintHistory || counts.floorWalkHistory
      ? `• History Records: ${(counts.corePrintHistory || 0) + (counts.nonCorePrintHistory || 0) + (counts.floorWalkHistory || 0)}`
      : null,
    counts.looseMappings || counts.loosePrices ? `• Loose Grocery: ${counts.looseMappings || 0} mappings, ${counts.loosePrices || 0} prices` : null,
    counts.notebookBoards ? `• Notebook Boards: ${counts.notebookBoards}` : null,
    counts.studioDesigns ? `• AI Board Studio Designs: ${counts.studioDesigns}` : null,
    counts.smartReplicas ? `• Smart Replica Designs: ${counts.smartReplicas}` : null
  ].filter(Boolean);
}

const pendingNativeSaves = new Map();
if (typeof window !== 'undefined') {
  window.onAuremDocumentSaveResult = (requestId, success, info) => {
    const entry = pendingNativeSaves.get(requestId);
    if (!entry) return;
    pendingNativeSaves.delete(requestId);
    if (success) entry.resolve(info || 'Saved');
    else entry.reject(Error(info || 'Save cancelled or failed.'));
  };
}

function saveZipViaNativePicker(base64, fileName) {
  return new Promise((resolve, reject) => {
    if (!window.AUREMNative?.saveDocumentWithPicker) {
      reject(Error('Document save picker unavailable'));
      return;
    }
    const reqId = 'save-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    pendingNativeSaves.set(reqId, { resolve, reject });
    try {
      window.AUREMNative.saveDocumentWithPicker(base64, fileName, 'application/zip', reqId);
    } catch (e) {
      pendingNativeSaves.delete(reqId);
      reject(e);
    }
  });
}

export function mountMigration() {
  const mount = M$('migrationMount');
  if (!mount) return;
  mount.innerHTML = `<section class="card">
    <div class="section-title"><h2>Data Safety &amp; Full Backup</h2><span class="tag">Offline .ZIP</span></div>
    <div class="action-grid">
      <button type="button" id="auremBackupAll" class="action primary">EXPORT ALL AUREM DATA</button>
      <label class="upload compact-upload">IMPORT / RESTORE ALL AUREM DATA<input id="auremRestoreAll" type="file" accept=".zip,.json,application/zip,application/json"></label>
    </div>
    <label class="field">Restore mode<select id="auremRestoreMode"><option value="replace">Replace All Data (Fresh Install)</option><option value="merge">Merge Safely (Keep Newer + Existing)</option></select></label>
    <div id="auremBackupNote" class="notice compact-pill">Offline backup includes all shop records &amp; designs (auth/security excluded).</div>
  </section>`;

  const note = (message, kind = '') => {
    const el = M$('auremBackupNote');
    if (!el) return;
    el.textContent = message;
    el.className = 'notice compact-pill' + (kind ? ' ' + kind : '');
  };

  M$('auremBackupAll')?.addEventListener('click', async () => {
    const btn = M$('auremBackupAll');
    if (btn) btn.disabled = true;
    try {
      note('Collecting business records and verifying checksums…');
      const data = await collectAllBusinessData();
      const { zipBytes, counts } = await buildBackupZipBytes(data);
      const fileName = formatBackupFilename(new Date());

      if (window.AUREMNative?.saveDocumentWithPicker) {
        note('Choose save folder for ' + fileName + '…');
        const b64 = uint8ArrayToBase64(zipBytes);
        const savedInfo = await saveZipViaNativePicker(b64, fileName);
        const lines = formatSummaryLines(counts);
        note(`Backup saved (${savedInfo}): ${lines.length ? `${counts.storageKeys} stores, ${counts.mediaAssets || 0} media assets` : 'clean snapshot'}.`, 'good');
      } else if (window.AUREMNative?.saveFile) {
        const b64 = uint8ArrayToBase64(zipBytes);
        window.AUREMNative.saveFile(b64, fileName, 'application/zip');
        note(`Exported ${fileName} to Downloads/AUREM (${counts.storageKeys} stores).`, 'good');
      } else {
        const blob = new Blob([zipBytes], { type: 'application/zip' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        note(`Downloaded ${fileName} (${counts.storageKeys} stores, ${counts.mediaAssets || 0} assets).`, 'good');
      }
    } catch (e) {
      note('Export did not complete: ' + e.message, 'warn');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  M$('auremRestoreAll')?.addEventListener('change', async ev => {
    try {
      const f = ev.target.files?.[0];
      if (!f) return;
      if (f.size > 120_000_000) throw Error('Backup file exceeds 120MB limit.');
      note('Verifying archive integrity (CRC-32 + SHA-256)…');
      const buf = new Uint8Array(await f.arrayBuffer());
      const parsed = await parseAndVerifyBackupBytes(buf, f.name || '');

      const mode = M$('auremRestoreMode')?.value === 'merge' ? 'merge' : 'replace';
      const lines = formatSummaryLines(parsed.counts);
      const msg = [
        `Verified ${parsed.format} (${parsed.createdAt ? new Date(parsed.createdAt).toLocaleString('en-IN') : 'legacy'})`,
        '',
        ...(lines.length ? lines : ['• Clean / empty business snapshot']),
        '',
        mode === 'replace'
          ? 'Mode: REPLACE ALL BUSINESS DATA (existing Google login & Owner Control security remain untouched). Continue?'
          : 'Mode: MERGE SAFELY with current records (auth & security remain untouched). Continue?'
      ].join('\n');

      if (!confirm(msg)) {
        note('Restore cancelled; existing data unchanged.');
        return;
      }

      const res = await applyVerifiedRestore(parsed, mode);
      note(`Restored ${res.restoredKeys} data stores safely. Reloading AUREM…`, 'good');
      setTimeout(() => location.reload(), 700);
    } catch (e) {
      note('Restore failed safely (no data altered): ' + e.message, 'error');
    } finally {
      ev.target.value = '';
    }
  });
}
