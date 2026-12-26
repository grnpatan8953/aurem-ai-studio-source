/* Complete Offline AUREM Backup, Restore & Data Portability UI
 * Supports:
 *   - Full Offline Backup (.zip V8) & legacy JSON V7
 *   - Excel (.xlsx) multi-sheet workbook (leading zeros & Gujarati preserved)
 *   - CSV (.csv for Remembered Data, structured .zip CSV bundle for All/Both)
 *   - Scope selector: All AUREM Data / Remembered Data / Both
 */
import {
  formatBackupFilename,
  collectAllBusinessData,
  buildBackupZipBytes,
  parseAndVerifyBackupBytes,
  applyVerifiedRestore,
  uint8ArrayToBase64
} from './backup.js';
import {
  PORTABILITY_FORMAT_CSV,
  PORTABILITY_FORMAT_XLSX,
  PORTABILITY_SCOPE_ALL,
  PORTABILITY_SCOPE_REMEMBERED,
  PORTABILITY_SCOPE_BOTH,
  exportDataAsCsv,
  exportDataAsExcel,
  parsePortabilityBundle
} from './data_portability.js';
import { applyProductMemoryImport } from './verified.js';

const M$ = id => document.getElementById(id);

function formatSummaryLines(counts = {}) {
  return [
    counts.regStatProducts ? `• REG-STAT Products: ${counts.regStatProducts}` : null,
    counts.eanAliases ? `• EAN Aliases: ${counts.eanAliases}` : null,
    counts.verifiedProducts || counts.rememberedCount
      ? `• Remembered / Verified Products: ${counts.verifiedProducts || counts.rememberedCount}`
      : null,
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

function saveBytesViaNativePicker(base64, fileName, mimeType = 'application/zip') {
  return new Promise((resolve, reject) => {
    if (!window.AUREMNative?.saveDocumentWithPicker) {
      reject(Error('Document save picker unavailable'));
      return;
    }
    const reqId = 'save-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    pendingNativeSaves.set(reqId, { resolve, reject });
    try {
      window.AUREMNative.saveDocumentWithPicker(base64, fileName, mimeType, reqId);
    } catch (e) {
      pendingNativeSaves.delete(reqId);
      reject(e);
    }
  });
}

async function deliverExportFile(bytes, fileName, mimeType, note, successSummary) {
  if (window.AUREMNative?.saveDocumentWithPicker) {
    note('Choose save folder for ' + fileName + '…');
    const b64 = uint8ArrayToBase64(bytes);
    const savedInfo = await saveBytesViaNativePicker(b64, fileName, mimeType);
    note(`Saved (${savedInfo}): ${successSummary}`, 'good');
  } else if (window.AUREMNative?.saveFile) {
    const b64 = uint8ArrayToBase64(bytes);
    window.AUREMNative.saveFile(b64, fileName, mimeType);
    note(`Exported ${fileName} to Downloads/AUREM (${successSummary}).`, 'good');
  } else {
    const blob = new Blob([bytes], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    note(`Downloaded ${fileName} (${successSummary}).`, 'good');
  }
}

export function mountMigration() {
  const mount = M$('migrationMount');
  if (!mount) return;
  mount.innerHTML = `<section class="card">
    <div class="section-title"><h2>Data Safety &amp; Full Backup</h2><span class="tag">ZIP / XLSX / CSV</span></div>
    <div class="input-grid">
      <label class="field">Export format<select id="auremExportFormat">
        <option value="zip">Full Backup (.zip)</option>
        <option value="xlsx">Excel Workbook (.xlsx)</option>
        <option value="csv">CSV (.csv / .zip bundle)</option>
      </select></label>
      <label class="field">Export scope<select id="auremExportScope">
        <option value="all">All AUREM Data</option>
        <option value="remembered">Remembered Data</option>
        <option value="both">Both (All + Remembered)</option>
      </select></label>
    </div>
    <div class="action-grid">
      <button type="button" id="auremBackupAll" class="action primary">EXPORT ALL AUREM DATA</button>
      <label class="upload compact-upload">IMPORT / RESTORE AUREM DATA<input id="auremRestoreAll" type="file" accept=".zip,.xlsx,.csv,.json,application/zip,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv,application/json"></label>
    </div>
    <label class="field">Restore mode<select id="auremRestoreMode"><option value="replace">Replace All Data (Fresh Install)</option><option value="merge">Merge Safely (Keep Newer + Existing)</option></select></label>
    <div id="auremBackupNote" class="notice compact-pill">Exports preserve leading zeros &amp; Gujarati text (auth/security excluded).</div>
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
      const format = M$('auremExportFormat')?.value || 'zip';
      const scope = M$('auremExportScope')?.value || PORTABILITY_SCOPE_ALL;
      note('Collecting business records…');
      const data = await collectAllBusinessData();

      if (format === PORTABILITY_FORMAT_CSV) {
        const result = await exportDataAsCsv({
          idbRecords: data.idbRecords,
          localPrefs: data.localPrefs,
          scope
        });
        await deliverExportFile(
          result.bytes,
          result.fileName,
          result.mimeType,
          note,
          scope === PORTABILITY_SCOPE_REMEMBERED
            ? `${result.counts.rememberedCount} remembered products`
            : `${result.counts.storageKeys} stores, ${result.counts.rememberedCount} remembered`
        );
      } else if (format === PORTABILITY_FORMAT_XLSX) {
        const result = exportDataAsExcel({
          idbRecords: data.idbRecords,
          localPrefs: data.localPrefs,
          scope
        });
        await deliverExportFile(
          result.bytes,
          result.fileName,
          result.mimeType,
          note,
          scope === PORTABILITY_SCOPE_REMEMBERED
            ? `${result.counts.rememberedCount} remembered products`
            : `${result.counts.storageKeys} stores, ${result.counts.rememberedCount} remembered`
        );
      } else {
        const { zipBytes, counts } = await buildBackupZipBytes(data);
        const fileName = formatBackupFilename(new Date());
        const lines = formatSummaryLines(counts);
        await deliverExportFile(
          zipBytes,
          fileName,
          'application/zip',
          note,
          lines.length ? `${counts.storageKeys} stores, ${counts.mediaAssets || 0} media assets` : 'clean snapshot'
        );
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
      if (f.size > 120_000_000) throw Error('Import file exceeds 120MB limit.');
      note('Reading and validating import file…');
      const buf = new Uint8Array(await f.arrayBuffer());
      const name = f.name || '';
      const lower = name.toLowerCase();
      const mode = M$('auremRestoreMode')?.value === 'merge' ? 'merge' : 'replace';

      // CSV / Excel (.xlsx) / CSV-Bundle ZIP path
      if (lower.endsWith('.csv') || lower.endsWith('.xlsx') || lower.endsWith('.zip')) {
        const portability = await parsePortabilityBundle(buf, name);
        if (portability) {
          if (portability.kind === 'remembered') {
            const count = Object.keys(portability.remembered || {}).length;
            if (!count) throw Error('File contains 0 remembered product records.');
            if (!confirm(`Import ${count} Remembered Product record(s) from ${portability.format}?\n\nAudit locations and other data stay untouched.`)) {
              note('Import cancelled; existing data unchanged.');
              return;
            }
            await applyProductMemoryImport(portability.remembered);
            note(`Imported ${count} remembered product(s) from ${portability.format}. Reloading…`, 'good');
            setTimeout(() => location.reload(), 650);
            return;
          }
          if (portability.kind === 'full') {
            const msg = [
              `Verified ${portability.format} (${Object.keys(portability.idbRecords || {}).length} data stores)`,
              '',
              mode === 'replace'
                ? 'Mode: REPLACE ALL BUSINESS DATA (existing Google login & Owner Control security remain untouched). Continue?'
                : 'Mode: MERGE SAFELY with current records (auth & security remain untouched). Continue?'
            ].join('\n');
            if (!confirm(msg)) {
              note('Restore cancelled; existing data unchanged.');
              return;
            }
            const res = await applyVerifiedRestore({
              idbRecords: portability.idbRecords,
              localPrefs: portability.localPrefs
            }, mode);
            note(`Restored ${res.restoredKeys} data stores safely from ${portability.format}. Reloading…`, 'good');
            setTimeout(() => location.reload(), 700);
            return;
          }
        }
      }

      // Standard AUREM V8 Backup ZIP or legacy V7 JSON path
      note('Verifying archive integrity (CRC-32 + SHA-256)…');
      const parsed = await parseAndVerifyBackupBytes(buf, name);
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
