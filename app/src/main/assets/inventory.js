/* CORE+NON-CORE read-only Stock/SP and permanent rack-by-rack Mall Audit. */

import {resolveCode,isNonCoreProduct,productMatches} from './core.js';
import {attachAutoUppercase} from './app.js';
import {parseXlsxAll,exportXlsxBlob} from './xlsx.js';
import {normalizePcsExpression} from './noncore_helpers.js';
import {findStockProductsByFilters} from './phase1_helpers.js';
import {AUREM_LOOSE_MASTER} from './loose_grocery.js';

import {verified,verifiedName,allVerified,saveVerified,restoreVerified,replaceProductLocations} from './verified.js';

const $=id=>document.getElementById(id);

const esc=s=>String(s??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));

function db(){return new Promise((ok,no)=>{const r=indexedDB.open('AUREM_Offline_Data',1);r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('data'))r.result.createObjectStore('data')};r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)})}

async function getMeta(){const d=await db();try{return await new Promise((ok,no)=>{const r=d.transaction('data').objectStore('data').get('auremAuditLocationsV7');r.onsuccess=()=>ok(r.result||{racks:[],categories:[]});r.onerror=()=>no(r.error)})}finally{d.close()}}

async function putMeta(value){if(typeof window!=='undefined'&&window.__auremTutorialPracticeActive)return;const d=await db();try{return await new Promise((ok,no)=>{const tx=d.transaction('data','readwrite');tx.objectStore('data').put(structuredClone(value),'auremAuditLocationsV7');tx.oncomplete=ok;tx.onerror=()=>no(tx.error)})}finally{d.close()}}

export function buildAuditWorkbookSheets(records,metaData,masterProducts=null){
 const sorted=[...(records||[])].filter(r=>r&&/^\d{9}$/.test(String(r.code||''))&&(r.locations?.length||r.name||r.qty||r.infoPcs||r.infoUnder||r.infoHome||r.infoWarranty)).sort((a,b)=>String(a.code).localeCompare(String(b.code)));
 const prodRows=[['BANSAL_CODE','PRODUCT_NAME','SECTION','QTY','UNIT','INFO_PCS','PCS','INFO_SIZE_STYLE','UNDER_SIZE','HOME_SIZE','INFO_WARRANTY','WARRANTY_DURATION','WARRANTY_UNIT','WARRANTY_TEXT','UPDATED_AT']];
 const locRows=[['BANSAL_CODE','PRODUCT_NAME','RACK','CATEGORY']];
 const rackSet=new Set((metaData?.racks||[]).map(x=>String(x||'').trim().toUpperCase()).filter(Boolean));
 const catSet=new Set((metaData?.categories||[]).map(x=>String(x||'').trim().toUpperCase()).filter(Boolean));
 for(const rec of sorted){
  const code=String(rec.code);
  const stockProd=masterProducts?.[code];
  const name=String(rec.name||stockProd?.name||code).trim().toUpperCase();
  const section=rec.kind==='noncore'||(stockProd&&isNonCoreProduct(stockProd))?'NON-CORE':'CORE';
  const sizeStyle=rec.infoUnder?'UNDER':rec.infoHome?'HOME':'NONE';
  prodRows.push([
   code,
   name,
   section,
   String(rec.qty??''),
   String(rec.unit??''),
   rec.infoPcs?'YES':'NO',
   String(rec.pcs??''),
   sizeStyle,
   String(rec.underSize??''),
   String(rec.homeSize??''),
   rec.infoWarranty?'YES':'NO',
   String(rec.warrantyDuration||'1'),
   String(rec.warrantyUnit||'YEAR'),
   String(rec.warrantyText||''),
   rec.updatedAt?new Date(rec.updatedAt).toISOString():''
  ]);
  for(const l of rec.locations||[]){
   const rack=String(l?.rack||'').trim().toUpperCase();
   const cat=String(l?.category||'').trim().toUpperCase();
   if(!rack||!cat)continue;
   rackSet.add(rack);catSet.add(cat);
   locRows.push([code,name,rack,cat]);
  }
 }
 const rcRows=[['TYPE','NAME']];
 for(const r of [...rackSet].sort())rcRows.push(['RACK',r]);
 for(const c of [...catSet].sort())rcRows.push(['CATEGORY',c]);
 return[
  {name:'AUDIT PRODUCTS',rows:prodRows},
  {name:'PRODUCT LOCATIONS',rows:locRows},
  {name:'RACKS AND CATEGORIES',rows:rcRows}
 ];
}

export function validateAuditWorkbook(sheets){
 if(!Array.isArray(sheets)||!sheets.length)throw Error('Excel workbook has no worksheets.');
 const findSheet=target=>sheets.find(s=>String(s?.name||'').trim().toUpperCase()===target);
 const prodSheet=findSheet('AUDIT PRODUCTS');
 const locSheet=findSheet('PRODUCT LOCATIONS');
 const rcSheet=findSheet('RACKS AND CATEGORIES');
 const missing=[];
 if(!prodSheet)missing.push('AUDIT PRODUCTS');
 if(!locSheet)missing.push('PRODUCT LOCATIONS');
 if(!rcSheet)missing.push('RACKS AND CATEGORIES');
 if(missing.length)throw Error('Missing required worksheet(s): '+missing.join(', '));
 const headerMap=(row,sheetName,required)=>{
  if(!Array.isArray(row)||!row.length)throw Error(`${sheetName} is missing its header row.`);
  const map=new Map();
  row.forEach((h,i)=>map.set(String(h||'').trim().toUpperCase(),i));
  for(const reqCol of required)if(!map.has(reqCol))throw Error(`${sheetName} is missing required column "${reqCol}".`);
  return map;
 };
 const isEmptyRow=row=>!Array.isArray(row)||row.every(c=>String(c??'').trim()==='');
 const pHdr=headerMap(prodSheet.rows[0],'AUDIT PRODUCTS',['BANSAL_CODE','PRODUCT_NAME','SECTION']);
 const lHdr=headerMap(locSheet.rows[0],'PRODUCT LOCATIONS',['BANSAL_CODE','PRODUCT_NAME','RACK','CATEGORY']);
 const rHdr=headerMap(rcSheet.rows[0],'RACKS AND CATEGORIES',['TYPE','NAME']);
 const getCell=(row,hdr,col)=>hdr.has(col)?String(row[hdr.get(col)]??'').trim():'';
 const products=new Map();
 for(let r=1;r<prodSheet.rows.length;r++){
  const row=prodSheet.rows[r];
  if(isEmptyRow(row))continue;
  const code=getCell(row,pHdr,'BANSAL_CODE');
  if(!/^\d{9}$/.test(code))throw Error(`AUDIT PRODUCTS row ${r+1}: invalid Bansal CODE "${code}". Codes must be exact 9-digit text with leading zeros.`);
  if(products.has(code))throw Error(`AUDIT PRODUCTS row ${r+1}: duplicate Bansal CODE ${code}.`);
  const name=getCell(row,pHdr,'PRODUCT_NAME').replace(/\s+/g,' ').toUpperCase();
  if(!name)throw Error(`AUDIT PRODUCTS row ${r+1}: PRODUCT_NAME is empty for ${code}.`);
  const secRaw=getCell(row,pHdr,'SECTION').toUpperCase();
  if(secRaw!=='CORE'&&secRaw!=='NON-CORE'&&secRaw!=='NONCORE')throw Error(`AUDIT PRODUCTS row ${r+1}: invalid SECTION "${secRaw}" for ${code}. Use CORE or NON-CORE.`);
  const kind=secRaw==='CORE'?'core':'noncore';
  const qty=getCell(row,pHdr,'QTY');
  if(qty&&(!/^\d+(?:\.\d+)?$/.test(qty)||Number(qty)<=0))throw Error(`AUDIT PRODUCTS row ${r+1}: invalid QTY "${qty}" for ${code}.`);
  const unit=getCell(row,pHdr,'UNIT').toUpperCase();
  if(unit&&!['KG','G','LTR','ML','NOS'].includes(unit))throw Error(`AUDIT PRODUCTS row ${r+1}: invalid UNIT "${unit}" for ${code}.`);
  const infoPcs=getCell(row,pHdr,'INFO_PCS').toUpperCase()==='YES';
  const rawPcs=getCell(row,pHdr,'PCS');
  const pcs=rawPcs?(normalizePcsExpression(rawPcs)||rawPcs):'';
  if(infoPcs&&!normalizePcsExpression(rawPcs))throw Error(`AUDIT PRODUCTS row ${r+1}: invalid PCS "${rawPcs}" for ${code}. Use e.g. 3 or 5+1.`);
  const style=getCell(row,pHdr,'INFO_SIZE_STYLE').toUpperCase();
  const underSize=getCell(row,pHdr,'UNDER_SIZE').toUpperCase();
  const homeSize=getCell(row,pHdr,'HOME_SIZE').toUpperCase();
  const infoUnder=style==='UNDER'||(style===''&&!!underSize&&!homeSize);
  const infoHome=style==='HOME'||(style===''&&!!homeSize&&!underSize);
  if(infoUnder&&!underSize)throw Error(`AUDIT PRODUCTS row ${r+1}: missing UNDER_SIZE for ${code}.`);
  if(infoHome&&!homeSize)throw Error(`AUDIT PRODUCTS row ${r+1}: missing HOME_SIZE for ${code}.`);
  if(infoUnder&&infoHome)throw Error(`AUDIT PRODUCTS row ${r+1}: cannot enable both UNDER and HOME size for ${code}.`);
  const infoWarranty=getCell(row,pHdr,'INFO_WARRANTY').toUpperCase()==='YES';
  const warrantyDuration=getCell(row,pHdr,'WARRANTY_DURATION')||'1';
  const warrantyUnit=(getCell(row,pHdr,'WARRANTY_UNIT')||'YEAR').toUpperCase();
  const warrantyText=getCell(row,pHdr,'WARRANTY_TEXT').toUpperCase();
  products.set(code,{code,name,kind,qty,unit,infoPcs,pcs,infoUnder,underSize,infoHome,homeSize,infoWarranty,warrantyDuration,warrantyUnit,warrantyText});
 }
 const locations=new Map();
 const rackSet=new Set(),catSet=new Set();
 for(let r=1;r<locSheet.rows.length;r++){
  const row=locSheet.rows[r];
  if(isEmptyRow(row))continue;
  const code=getCell(row,lHdr,'BANSAL_CODE');
  if(!/^\d{9}$/.test(code))throw Error(`PRODUCT LOCATIONS row ${r+1}: invalid Bansal CODE "${code}". Must be exact 9-digit text with leading zeros.`);
  if(!products.has(code))throw Error(`PRODUCT LOCATIONS row ${r+1}: Bansal CODE ${code} is not listed in AUDIT PRODUCTS.`);
  const rack=getCell(row,lHdr,'RACK').replace(/\s+/g,' ').toUpperCase();
  const category=getCell(row,lHdr,'CATEGORY').replace(/\s+/g,' ').toUpperCase();
  if(!rack||rack.length>70)throw Error(`PRODUCT LOCATIONS row ${r+1}: invalid RACK for ${code}.`);
  if(!category||category.length>70)throw Error(`PRODUCT LOCATIONS row ${r+1}: invalid CATEGORY for ${code}.`);
  rackSet.add(rack);catSet.add(category);
  const arr=locations.get(code)||[];
  if(!arr.some(x=>x.rack===rack&&x.category===category))arr.push({rack,category});
  locations.set(code,arr);
 }
 for(let r=1;r<rcSheet.rows.length;r++){
  const row=rcSheet.rows[r];
  if(isEmptyRow(row))continue;
  const type=getCell(row,rHdr,'TYPE').toUpperCase();
  const name=getCell(row,rHdr,'NAME').replace(/\s+/g,' ').toUpperCase();
  if(type!=='RACK'&&type!=='CATEGORY')throw Error(`RACKS AND CATEGORIES row ${r+1}: TYPE must be RACK or CATEGORY.`);
  if(!name||name.length>70)throw Error(`RACKS AND CATEGORIES row ${r+1}: NAME must be 1 to 70 characters.`);
  if(type==='RACK')rackSet.add(name);else catSet.add(name);
 }
 return{
  products:[...products.values()],
  locations,
  racks:[...rackSet].sort(),
  categories:[...catSet].sort()
 };
}

export function mountInventory({getContext}){

 const root=$('inventoryMount');if(!root)return;

 let current=null,mode='',meta={racks:[],categories:[]},selectedRack='',selectedCategory='',stockSubtab='lookup',barcodeDataUrl='',barcodeCode9='',barcodeBusy=false,activeBcReqId='',activeBcActionId='',activeBcPermId='';

 root.innerHTML=`<div class="intro"><div class="eyebrow" id="invEyebrow">AUREM / STOCK</div><h1 id="invTitle">Stock &amp; Retail (SP)</h1><p id="invSubtitle">REG-STAT stock &amp; selling price</p></div>
<nav class="inv-subtabs hidden" id="invSubtabs" aria-label="Stock tools">
 <button type="button" id="invSubtabLookup" class="inv-subtab active" data-inv-sub="lookup">Stock / Retail (SP)</button>
 <button type="button" id="invSubtabBarcode" class="inv-subtab" data-inv-sub="barcode">Generate Barcode</button>
</nav>
<div class="inv-workspace" id="invStockLookupWrap">
<div class="inv-workspace-left" id="invWorkspaceLeft">
 <section class="card" id="invLocationCard"><h2>Choose rack &amp; section</h2><div class="input-grid"><label class="field">Rack<select id="invRack"><option value="">Choose a rack</option></select></label><label class="field">Category / section<select id="invCategory"><option value="">Choose a category</option></select></label></div><div class="input-grid"><label class="field">New rack name<input id="invRackNew" placeholder="RACK-1"></label><label class="field">New category<input id="invCategoryNew" placeholder="TEA SECTION"></label></div><div class="action-grid"><button class="action ghost" id="invAddRack"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>Create Rack</button><button class="action ghost" id="invAddCategory"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>Create Category</button></div></section>
 <section class="card inv-scan-card"><div class="section-title"><h2>Scan / find product</h2><button type="button" class="action ghost compact-action inv-finder-open-btn hidden" id="invOpenFinderBtn" aria-haspopup="dialog" aria-expanded="false">Finder<span id="invFinderBadge" class="inv-finder-badge hidden">0</span></button></div><div class="scan-row"><input id="invSearch" type="search" autocomplete="off" placeholder="Barcode, EAN, Bansal CODE or product name"><button class="action primary" id="invFind"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>Find</button><button class="action ghost" id="invScan"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><line x1="7" y1="8" x2="7" y2="16"/><line x1="11" y1="8" x2="11" y2="16"/><line x1="15" y1="8" x2="15" y2="16"/></svg>Scan</button></div><div id="invNote" class="notice">Ready</div><div id="invCandidates" class="inv-list"></div></section>
 <div id="invFinderModal" class="inv-finder-modal hidden" role="dialog" aria-modal="true" aria-labelledby="invFinderTitle">
  <div class="inv-finder-backdrop" id="invFinderBackdrop"></div>
  <section class="card inv-finder-card inv-finder-sheet" id="invCodeFinderCard">
   <div class="inv-finder-sheet-head"><h2 id="invFinderTitle">Product Finder</h2><button type="button" id="invFinderCloseBtn" class="action ghost compact-action" aria-label="Close finder">Close</button></div>
   <div class="input-grid inv-finder-name-row">
    <label class="field">Item Name<input id="invFindName" type="search" autocomplete="off" placeholder="e.g. SUGAR or COLGATE"></label>
    <label class="field">Name Match<select id="invFindMatchMode"><option value="startsWith">Starts With</option><option value="contains" selected>Anywhere</option><option value="exact">Exact</option></select></label>
   </div>
   <div class="inv-finder-triple">
    <label class="field">MRP ₹<input id="invFindMrp" type="text" inputmode="decimal" autocomplete="off" placeholder="e.g. 199"></label>
    <label class="field">Selling Price<input id="invFindSp" type="text" inputmode="decimal" autocomplete="off" placeholder="e.g. 149"></label>
    <label class="field">UOM / Pack<input id="invFindUom" type="text" autocomplete="off" placeholder="KG / 500G"></label>
   </div>
   <details id="invFinderMore" class="correction inv-finder-more">
    <summary>More Filters (Machine / Bansal CODE)</summary>
    <div class="input-grid">
     <label class="field">Machine Code<input id="invFindMachine" type="text" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="e.g. 01 or 05"></label>
     <label class="field">Bansal CODE<input id="invFindCode" type="text" inputmode="numeric" maxlength="9" autocomplete="off" placeholder="e.g. 002019980"></label>
    </div>
   </details>
   <div class="action-grid">
    <button type="button" id="invFindRunBtn" class="action primary">Find Products</button>
    <button type="button" id="invFindClearBtn" class="action ghost">Clear</button>
   </div>
   <div id="invFindStatus" class="notice compact-pill">Enter one or more filters to find products.</div>
   <div id="invFindResults" class="inv-finder-results"></div>
  </section>
 </div>
</div>
<div class="inv-workspace-right" id="invWorkspaceRight">
 <section class="card hidden" id="invProductCard">
  <div class="inv-product-header">
   <div class="inv-product-ident">
    <h2 id="invProductName">Product</h2>
    <div class="inv-meta-row"><span class="inv-code" id="invCode">Bansal CODE</span><span id="invType" class="tag">CORE</span><span id="invBarcodeChip" class="inv-barcode-chip">BAR CODE: <strong id="invBarcodeHeader">—</strong><strong id="invBarcodeValue" style="display:none">—</strong></span></div>
   </div>
  </div>
  <div id="invStockSection" class="inv-stock-details">
   <div class="inv-price-row-hero">
    <div class="inv-hero-cost"><span class="inv-label">COST</span><strong id="invCostValue">Not Available</strong></div>
    <div class="inv-hero-sp"><span class="inv-label">SELLING PRICE (SP)</span><strong id="invPriceValue">Not Available</strong></div>
    <div class="inv-hero-mrp"><span class="inv-label">MRP</span><strong id="invMrpValue">Not Available</strong></div>
   </div>
   <div class="inv-stock-row-hero">
    <div class="inv-hero-opening"><span class="inv-label">OPENING QTY</span><strong id="invOpeningValue">Not Available</strong></div>
    <div class="inv-hero-closing"><span class="inv-label">CLOSING QTY</span><strong id="invStockValue">Not Available</strong><small id="invStockSource"></small></div>
   </div>
   <div class="inv-details-row-hero">
    <div class="inv-detail-card"><span class="inv-label">LAST PURCHASE DATE</span><strong id="invLastDateValue">Not Available</strong></div>
    <div class="inv-detail-card"><span class="inv-label">SUPPLIER</span><strong id="invSupplierValue">Not Available</strong></div>
   </div>
  </div>
  <div id="invAuditSection" class="hidden">
   <label class="field">Correct product name<input id="invName" autocomplete="off"></label>
   <div id="invCoreFields" class="input-grid"><label class="field">Quantity / grammage<input id="invQty" placeholder="500" inputmode="decimal"></label><label class="field">Unit<select id="invUnit"><option value="">None</option><option value="G">G</option><option value="KG">KG</option><option value="ML">ML</option><option value="LTR">LTR</option><option value="NOS">NOS</option></select></label></div>
   <div id="invNonCoreFields" class="hidden"><h3 class="inv-audit-subhead">NON-CORE information</h3><div class="input-grid"><label class="field"><span class="n-check-head"><input type="checkbox" id="invPcsOn"> PCS SET</span><input type="text" id="invPcs" inputmode="text" placeholder="3 or 5+1"></label><label class="field"><span class="n-check-head"><input type="checkbox" id="invUnderOn"> SIZE (UNDERGARMENT STYLE)</span><input id="invUnder" placeholder="90 CM"></label><label class="field"><span class="n-check-head"><input type="checkbox" id="invHomeOn"> SIZE (DOORMAT STYLE)</span><input id="invHome" placeholder="225 X 250 CM APPROX"></label></div></div>
   <div class="notice" id="invLocations">No saved locations yet.</div>
   <button id="invSave" class="action primary"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>Save Product &amp; Scan Next</button>
  </div>
 </section>
</div>
</div>
<section id="invAuditProgress" class="card hidden"><div class="action-grid"><button id="invBackup" class="action ghost" type="button"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>Download Audit Backup</button><label class="upload compact-upload">Restore Audit Backup<input id="invRestore" type="file" accept=".json,application/json"></label></div><div class="action-grid inv-excel-actions"><button id="invExportExcel" class="action primary" type="button"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="12" y1="18" x2="12" y2="12"/><polyline points="9 15 12 12 15 15"/></svg>EXPORT AUDIT TO EXCEL</button><label class="upload compact-upload">IMPORT AUDIT FROM EXCEL<input id="invImportExcel" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></label></div><p id="invExcelStatus" class="mini">Excel export preserves 9-digit Bansal CODEs.</p><div class="section-title"><h2>Audit progress</h2><span id="invTotal" class="tag">0 verified products</span></div><div id="invProgress" class="inv-list"></div></section>
<section id="invBarcodeSection" class="inv-barcode-section hidden" aria-label="Generate Bansal Barcode">
 <section class="card inv-bc-perm-card" id="invBcPermCard">
  <div class="section-title"><h2>Barcode Generator Access</h2><span id="invBcPermTag" class="tag">Checking</span></div>
  <p id="invBcPermReason" class="mini inv-bc-perm-reason">Verifying Owner Control barcode permission…</p>
  <div id="invBcRequestBox" class="inv-bc-req-box hidden">
   <label class="field">Request note (optional)<input id="invBcReqNote" type="text" maxlength="120" autocomplete="off" placeholder="e.g. Shelf price tag printing"></label>
   <button type="button" id="invBcReqBtn" class="action primary">Request Permission</button>
  </div>
  <div id="invBcOfflineActions" class="inv-bc-offline-box hidden">
   <button type="button" id="invBcRecheckBtn" class="action primary">Re-check Online Access</button>
  </div>
 </section>
 <section class="card inv-bc-card" id="invBcFormCard">
  <div class="section-title"><h2>Generate Bansal Barcode</h2><div class="inv-bc-title-tags"><button type="button" id="invLivePriceToggle" class="inv-live-toggle-btn hidden" aria-pressed="false" title="R-SOFT Live Price Mode">LIVE OFF</button><span class="tag">Code 128</span></div></div>
  <div id="invLivePriceStatus" class="notice compact-pill inv-live-status hidden" role="status" aria-live="polite"></div>
  <div class="field"><label for="invBcCode">Bansal CODE (9 digits)</label>
   <div class="inv-bc-scan-row">
    <input id="invBcCode" type="text" inputmode="numeric" maxlength="9" autocomplete="off" spellcheck="false" placeholder="e.g. 013005586">
    <button type="button" id="invBcScan" class="action ghost"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><line x1="7" y1="8" x2="7" y2="16"/><line x1="11" y1="8" x2="11" y2="16"/><line x1="15" y1="8" x2="15" y2="16"/></svg>Scan</button>
   </div>
  </div>
  <label class="field">Selling Price (SP ₹) — enter manually
   <input id="invBcSp" type="text" inputmode="decimal" maxlength="10" autocomplete="off" spellcheck="false" placeholder="e.g. 143 or 55.50">
  </label>
  <button type="button" id="invBcGenerate" class="action primary">Generate Barcode</button>
  <div id="invBcNotice" class="notice compact-pill hidden"></div>
 </section>
 <section class="card inv-bc-preview-card hidden" id="invBcPreviewCard">
  <div class="section-title"><h2>Barcode Preview</h2><span class="tag" id="invBcPreviewCodeTag"></span></div>
  <div class="inv-bc-preview-box"><img id="invBcImg" alt="Generated Bansal Code 128 barcode"></div>
  <div class="inv-bc-actions">
   <button type="button" id="invBcShareWa" class="action primary"><svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M12.04 2c-5.46 0-9.91 4.45-9.91 9.91 0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.816 9.816 0 0 0 12.04 2zm0 18.12c-1.48 0-2.93-.4-4.2-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.106 8.106 0 0 1-1.25-4.35c0-4.48 3.65-8.13 8.14-8.13 2.17 0 4.22.85 5.75 2.39a8.09 8.09 0 0 1 2.38 5.75c0 4.49-3.65 8.14-8.13 8.14zm4.46-6.1c-.24-.12-1.45-.71-1.67-.79-.23-.08-.39-.12-.56.12-.17.24-.64.79-.79.95-.14.16-.29.18-.53.06-.24-.12-1.03-.38-1.96-1.21-.72-.65-1.21-1.45-1.35-1.69-.14-.24-.02-.37.1-.49.11-.11.24-.29.37-.43.12-.14.16-.24.24-.4.08-.16.04-.3-.02-.42-.06-.12-.56-1.35-.77-1.85-.2-.49-.41-.42-.56-.43h-.48c-.16 0-.43.06-.66.31-.23.24-.87.85-.87 2.08s.89 2.42 1.01 2.58c.12.16 1.75 2.67 4.24 3.74.59.26 1.06.41 1.42.52.6.19 1.14.16 1.57.1.48-.07 1.45-.59 1.66-1.16.2-.57.2-1.06.14-1.16-.06-.1-.22-.16-.46-.28z"/></svg>Share on WhatsApp</button>
   <button type="button" id="invBcDownload" class="action ghost"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>Download</button>
  </div>
  <div id="invBcActionNotice" class="notice compact-pill hidden"></div>
 </section>
</section>`;

 const product=c=>getContext().master?.products?.[c];

 const status=(msg,cls='')=>{const el=$('invNote');if(!el)return;el.textContent=msg;el.className='notice '+cls;el.classList.toggle('hidden',!msg&&cls==='hidden');};

 const bcNotice=(msg,cls='')=>{const el=$('invBcNotice');if(!el)return;el.textContent=msg;el.className='notice compact-pill '+cls;el.classList.toggle('hidden',!msg);};
 const bcActionNotice=(msg,cls='')=>{const el=$('invBcActionNotice');if(!el)return;el.textContent=msg;el.className='notice compact-pill '+cls;el.classList.toggle('hidden',!msg);};

 function readOwnerState(){
  if(typeof window.auremGetOwnerAccessState==='function')return window.auremGetOwnerAccessState();
  try{if(window.AUREMNative?.getOwnerAccessState)return JSON.parse(window.AUREMNative.getOwnerAccessState());}catch(_){}
  return{enforcementActive:false,blocked:false,isOfflineError:false,barcodeAllowed:true,barcodeStatus:'ROLLOUT_DISABLED',barcodeCanRequest:false,barcodeReason:''};
 }

 function syncBarcodePermissionUi(overrideState=null){
  const st=overrideState||readOwnerState();
  const enforced=!!st.enforcementActive;
  const offline=!!st.isOfflineError||String(st.status||'').toUpperCase()==='OFFLINE';
  const appBlocked=enforced&&!!st.blocked;
  const bp=st.barcodePermission||{};
  const bStatus=String(st.barcodeStatus||bp.status||(enforced?'NONE':'ROLLOUT_DISABLED')).toUpperCase();
  const bAllowed=enforced?(!appBlocked&&(!!st.barcodeAllowed||!!bp.allowed)):true;
  const canReq=enforced&&!appBlocked&&!bAllowed&&(!!st.barcodeCanRequest||!!bp.canRequest);
  const autoOwner=!!st.barcodeAutoOwner||!!bp.autoOwner;
  const reason=st.barcodeReason||bp.reason||'';

  const tag=$('invBcPermTag'),reasonEl=$('invBcPermReason'),reqBox=$('invBcRequestBox'),offBox=$('invBcOfflineActions'),formCard=$('invBcFormCard'),prevCard=$('invBcPreviewCard');
  let pill='Checking',desc=reason||'Verifying authorization…';
  if(!enforced){pill='Enabled';desc='Barcode Generator ready.';}
  else if(offline){pill='Internet Required';desc='Connect to the internet to verify Barcode Generator access.';}
  else if(appBlocked){pill='Locked';desc=st.message||'AUREM authorization required.';}
  else if(bAllowed){
   pill=autoOwner?'Owner Auto-Approved':(bStatus==='PERMANENT'?'Permanent Access':'Approved');
   desc=reason||(autoOwner?'Authorized for verified owner account.':'Approved by Owner Control.');
  }else if(bStatus==='PENDING'){
   pill='Pending Request';
   desc=reason||'Your Barcode Generator request is pending owner approval.';
  }else if(bStatus==='REVOKED'){
   pill='Access Revoked';
   desc=reason||'Barcode Generator permission was revoked by the owner.';
  }else{
   pill='Owner Approval Needed';
   desc=reason||'Barcode Generator is disabled for employee accounts until owner approval.';
  }
  if(tag){
   tag.textContent=pill;
   tag.className='tag '+(bAllowed?'bc-tag-allow':(bStatus==='PENDING'?'bc-tag-pending':'bc-tag-deny'));
  }
  if(reasonEl)reasonEl.textContent=desc;
  if(reqBox)reqBox.classList.toggle('hidden',!canReq);
  if(offBox)offBox.classList.toggle('hidden',!(enforced&&(offline||appBlocked)));
  if(formCard)formCard.classList.toggle('hidden',!bAllowed);
  if(!bAllowed){
   barcodeDataUrl='';barcodeCode9='';
   if($('invBcImg'))$('invBcImg').removeAttribute('src');
   if(prevCard)prevCard.classList.add('hidden');
  }
  syncLivePriceToggleUi(bAllowed);
 }

 function syncLivePriceToggleUi(bAllowedOverride=null){
  const btn=$('invLivePriceToggle'),stEl=$('invLivePriceStatus');
  if(!btn)return;
  const ctrl=window.auremLivePrice;
  const st=ctrl?ctrl.getState():{liveEnabled:false,busy:false,authorized:false,connectionState:'DISABLED',lastMessage:''};
  const ownerSt=readOwnerState();
  const enforced=!!ownerSt.enforcementActive;
  const bAllowed=bAllowedOverride!==null?!!bAllowedOverride:(enforced?(!ownerSt.blocked&&!ownerSt.isOfflineError&&(!!ownerSt.barcodeAllowed||!!ownerSt.barcodePermission?.allowed)):true);
  const canShow=bAllowed&&!!ctrl;
  btn.classList.toggle('hidden',!canShow);
  if(!canShow){
   btn.classList.remove('is-on');
   btn.setAttribute('aria-pressed','false');
   btn.textContent='LIVE OFF';
   if(stEl)stEl.classList.add('hidden');
   return;
  }
  const on=!!st.liveEnabled&&!!st.authorized;
  btn.disabled=!!st.busy;
  btn.classList.toggle('is-on',on);
  btn.setAttribute('aria-pressed',on?'true':'false');
  btn.textContent=st.busy?'LIVE…':(on?'LIVE ON':'LIVE OFF');
  if(stEl){
   let msg='',cls='notice compact-pill inv-live-status';
   if(on){
    if(st.connectionState==='NOT_CONFIGURED'){
     msg='R-SOFT PC bridge not configured yet. Prices will NOT be labeled LIVE.';
     cls+=' warn';
    }else if(st.connectionState==='CONNECTED'){
     msg='R-SOFT LIVE active for CORE / NON-CORE / Loose Grocery scans.';
     cls+=' good';
    }else if(st.connectionState==='DISCONNECTED'||st.connectionState==='TIMEOUT'){
     msg=st.lastMessage||'Store PC unavailable. Prices are NOT verified live.';
     cls+=' warn';
    }else if(st.lastMessage){
     msg=st.lastMessage;
     cls+=' warn';
    }
   }else if(st.connectionState==='UNAUTHORIZED'&&st.lastMessage){
    msg=st.lastMessage;
    cls+=' error';
   }
   stEl.textContent=msg;
   stEl.className=cls;
   stEl.classList.toggle('hidden',!msg);
  }
 }

 function setStockSubtab(sub){
  const audit=mode==='audit';
  stockSubtab=(!audit&&sub==='barcode')?'barcode':'lookup';
  $('invSubtabs')?.classList.toggle('hidden',audit);
  $('invSubtabLookup')?.classList.toggle('active',stockSubtab==='lookup');
  $('invSubtabBarcode')?.classList.toggle('active',stockSubtab==='barcode');
  $('invStockLookupWrap')?.classList.toggle('hidden',stockSubtab==='barcode');
  $('invOpenFinderBtn')?.classList.toggle('hidden',audit||stockSubtab!=='lookup');
 if(audit||stockSubtab!=='lookup')$('invFinderModal')?.classList.add('hidden');
  $('invAuditProgress')?.classList.toggle('hidden',!audit||stockSubtab==='barcode');
  $('invBarcodeSection')?.classList.toggle('hidden',audit||stockSubtab!=='barcode');
  if(stockSubtab!=='barcode')window.auremStopScanner?.();
  if(!audit&&stockSubtab==='barcode'){
   syncBarcodePermissionUi();
   setTimeout(()=>$('invBcCode')?.focus(),40);
  }
 }

 const lists=()=>{

  const racks=[...new Set([...meta.racks,...allVerified().flatMap(p=>(p.locations||[]).map(l=>l.rack))])].sort();

  const cats=[...new Set([...meta.categories,...allVerified().flatMap(p=>(p.locations||[]).map(l=>l.category))])].sort();

  $('invRack').innerHTML='<option value="">Choose a rack</option>'+racks.map(x=>`<option value="${esc(x)}">${esc(x)}</option>`).join('');

  $('invCategory').innerHTML='<option value="">Choose a category</option>'+cats.map(x=>`<option value="${esc(x)}">${esc(x)}</option>`).join('');

  $('invRack').value=selectedRack;$('invCategory').value=selectedCategory;

 };

 function setInventoryMode(m){

  mode=m;current=null;

  const audit=m==='audit';

  $('invEyebrow').textContent=audit?'AUREM / MALL AUDIT':'AUREM / STOCK';

  $('invTitle').textContent=audit?'Mall Audit':'Stock & Retail (SP)';

  $('invSubtitle').textContent=audit?'Rack & category verification':'REG-STAT stock & selling price';

  $('invLocationCard').classList.toggle('hidden',!audit);

  $('invAuditProgress').classList.toggle('hidden',!audit);

  $('invProductCard').classList.add('hidden');

  $('invSearch').value='';$('invCandidates').textContent='';

  status(getContext().master?.products?'Ready':'Import REG-STAT and ITEM_EANS first.',getContext().master?.products?'good':'warn');

  setStockSubtab(audit?'lookup':stockSubtab);

  lists();

  renderProgress();

  if(stockSubtab==='lookup')setTimeout(()=>$('invSearch')?.focus(),50);

 }

 window.auremSetInventoryMode=setInventoryMode;

 function renderProgress(){const arr=allVerified().filter(x=>x.locations?.length);$('invTotal').textContent=arr.length+' products with rack locations';$('invProgress').innerHTML=arr.length?arr.slice().sort((a,b)=>b.updatedAt-a.updatedAt).slice(0,80).map(x=>`<div class="inv-result"><strong>${esc(x.name||product(x.code)?.name||x.code)}</strong> <span class="inv-help">${esc(x.code)}</span><br>${x.locations.map(l=>`<span class="inv-chip">${esc(l.rack)} / ${esc(l.category)}</span>`).join('')}</div>`).join(''):'<p class="quiet">No audited products yet. Choose rack/category and save your first scanned product.</p>'}

 function select(code,searchedBarcode=''){const p=product(code);if(!p)return status('This product is not in the latest imported REG-STAT.','warn');current=code;
 const nc=isNonCoreProduct(p),v=verified(code)||{};if($('invProductCard'))$('invProductCard').classList.remove('hidden');if($('invProductName'))$('invProductName').textContent=verifiedName(code,p.name);if($('invCode'))$('invCode').textContent=`Bansal CODE ${code}`;if($('invType'))$('invType').textContent=nc?'NON-CORE':'CORE';
 if($('invStockSection'))$('invStockSection').classList.toggle('hidden',mode!=='stock');if($('invAuditSection'))$('invAuditSection').classList.toggle('hidden',mode!=='audit');if($('invCoreFields'))$('invCoreFields').classList.toggle('hidden',nc);if($('invNonCoreFields'))$('invNonCoreFields').classList.toggle('hidden',!nc);
 const available=val=>{if(val===0||val==='0'||val==='0.0'||val==='0.00')return'0';if(val===null||val===undefined||String(val).trim()==='')return'Not Available';return String(val).trim();};
 const moneyDisplay=val=>{if(val===0||val==='0'||val==='0.0'||val==='0.00'||val==='0.000')return'₹ 0';const s=available(val);if(s==='Not Available')return'Not Available';if(s==='0')return'₹ 0';return s.startsWith('₹')?s:'₹ '+s;};
 const master=getContext().master;
 const lookupBarcode=(master?.lookups?Object.keys(master.lookups).find(k=>k!==code&&master.lookups[k]?.includes(code)):'')||'';
 const barcodeToShow=(p.barcode&&String(p.barcode).trim())?String(p.barcode).trim():(searchedBarcode||lookupBarcode||'—');
 if($('invBarcodeHeader'))$('invBarcodeHeader').textContent=barcodeToShow;
 if($('invBarcodeValue'))$('invBarcodeValue').textContent=barcodeToShow;
 if($('invCostValue'))$('invCostValue').textContent=moneyDisplay(p.cost);
 if($('invPriceValue'))$('invPriceValue').textContent=moneyDisplay(p.retail);
 if($('invMrpValue'))$('invMrpValue').textContent=moneyDisplay(p.mrp);
 const opStr=available(p.openingStock);if($('invOpeningValue'))$('invOpeningValue').textContent=opStr==='Not Available'?'0':(opStr+(p.stockUnit?' '+p.stockUnit:''));
 const clStr=available(p.stock);if($('invStockValue'))$('invStockValue').textContent=clStr==='Not Available'?'0':(clStr+(p.stockUnit?' '+p.stockUnit:''));
 if($('invStockSource'))$('invStockSource').textContent=p.stockColumn?'REG-STAT source: '+p.stockColumn:'';
 if($('invLastDateValue'))$('invLastDateValue').textContent=available(p.lastPurDate);
 if($('invSupplierValue'))$('invSupplierValue').textContent=available(p.supplier);
 if($('invName'))$('invName').value=v.name||p.name;if($('invQty'))$('invQty').value=v.qty||'';if($('invUnit'))$('invUnit').value=v.unit||'';
 if($('invPcsOn'))$('invPcsOn').checked=!!v.infoPcs;if($('invUnderOn'))$('invUnderOn').checked=!!v.infoUnder;if($('invHomeOn'))$('invHomeOn').checked=!!v.infoHome;if($('invPcs'))$('invPcs').value=v.pcs||'';if($('invUnder'))$('invUnder').value=v.underSize||'';if($('invHome'))$('invHome').value=v.homeSize||'';
 if($('invLocations'))$('invLocations').textContent=(v.locations||[]).length?'Saved locations: '+v.locations.map(l=>l.rack+' / '+l.category).join(' · '):'Not yet audited in any rack';if($('invCandidates'))$('invCandidates').textContent='';if(mode==='stock')status('','hidden');else status('Ready: '+code,'good')}
 function find(fromCamera=false){const ctx=getContext();if(!ctx.master?.products)return status('Import REG-STAT and ITEM_EANS first.','warn');const q=$('invSearch').value.trim();if(!q)return status('Scan or type a barcode, Bansal CODE, or product name.','warn');
 const exact=resolveCode(q,ctx.master,{});if(exact.status==='MATCH'){if(fromCamera)window.auremPlayScanSuccessSound?.();select(exact.code,exact.barcode);return}

 if(exact.status==='AMBIGUOUS'){status('Barcode matches multiple Bansal CODEs. Select the correct product manually; never guess.','warn');showCandidates(exact.candidates);return}

 const terms=q.toLowerCase();const codes=Object.keys(ctx.master.products).filter(c=>productMatches(ctx.master,c,terms,[verifiedName(c,ctx.master.products[c].name)])).slice(0,45);

 if(!codes.length){status('UNKNOWN BARCODE / no matching product. Nothing added.','warn');$('invCandidates').textContent='';return}if(codes.length===1){if(fromCamera)window.auremPlayScanSuccessSound?.();select(codes[0]);return}status(`${codes.length} matching products — select the correct one.`);showCandidates(codes)}

 function liveNameSearch(){const ctx=getContext(),q=$('invSearch').value.trim().toLocaleLowerCase();if(!q){$('invCandidates').innerHTML='';return;}if(!ctx.master?.products){$('invCandidates').innerHTML='';return;}const codes=Object.keys(ctx.master.products).filter(code=>{const p=ctx.master.products[code];return productMatches(ctx.master,code,q,[verifiedName(code,p.name)]);}).slice(0,45);if(!codes.length){$('invCandidates').innerHTML='<p class="quiet">No matching product name. Nothing selected.</p>';return;}status(`${codes.length} matches`);showCandidates(codes);} function showCandidates(codes){$('invCandidates').innerHTML=codes.map(code=>`<button type="button" class="inv-result inv-result-btn" data-inv-code="${esc(code)}"><strong>${esc(verifiedName(code,product(code)?.name))}</strong><span class="inv-help">${esc(code)} · ${isNonCoreProduct(product(code))?'NON-CORE':'CORE'}</span></button>`).join('')}

 async function create(kind){const id=kind==='racks'?'invRackNew':'invCategoryNew',selectId=kind==='racks'?'invRack':'invCategory';const name=$(id).value.trim().toUpperCase().replace(/\s+/g,' ');if(!name||name.length>70)return status('Enter a rack or category name (up to 70 characters).','warn');if(!meta[kind].includes(name))meta[kind].push(name);await putMeta(meta);if(kind==='racks')selectedRack=name;else selectedCategory=name;lists();$(selectId).value=name;$(id).value='';status('Created '+name,'good')}

 async function auditSave(){if(mode!=='audit'||!current)return status('Scan an item before saving.','warn');selectedRack=$('invRack').value;selectedCategory=$('invCategory').value;if(!selectedRack||!selectedCategory)return status('Select both Rack and Category before saving.','warn');const p=product(current),nc=isNonCoreProduct(p),name=$('invName').value.trim().replace(/\s+/g,' ');if(!name)return status('Enter a corrected product name.','warn');

 let attrs={name,kind:nc?'noncore':'core',location:{rack:selectedRack,category:selectedCategory}};

 if(nc){const rawPcs=$('invPcs').value.trim(),normPcs=rawPcs?normalizePcsExpression(rawPcs):'';attrs={...attrs,infoPcs:$('invPcsOn').checked,pcs:normPcs||rawPcs,infoUnder:$('invUnderOn').checked,underSize:$('invUnder').value.trim().toUpperCase(),infoHome:$('invHomeOn').checked,homeSize:$('invHome').value.trim().toUpperCase()};if(attrs.infoPcs&&!normPcs)return status('Enter a valid Number of PCS (e.g. 3, 6, 5+1).','warn');if(attrs.infoUnder&&!attrs.underSize)return status('Enter undergarment size.','warn');if(attrs.infoHome&&!attrs.homeSize)return status('Enter doormat-style size.','warn');if(attrs.infoUnder&&attrs.infoHome)return status('Choose one of the two size styles, not both.','warn')}

 else{attrs.qty=$('invQty').value.trim();attrs.unit=$('invUnit').value;if(attrs.qty&&(!/^\d+(?:\.\d+)?$/.test(attrs.qty)||Number(attrs.qty)<=0))return status('Enter a positive grammage/quantity.','warn')}

 try{await saveVerified(current,attrs);const code=current;current=null;$('invProductCard').classList.add('hidden');$('invSearch').value='';renderProgress();lists();status(`Saved ${code} with ${selectedRack} / ${selectedCategory}. Scan the next product.`, 'good');$('invSearch').focus()}catch(e){status('Save failed: '+e.message,'error')}

 }

 $('invRack').addEventListener('change',e=>selectedRack=e.target.value);$('invCategory').addEventListener('change',e=>selectedCategory=e.target.value);

 $('invAddRack').addEventListener('click',()=>create('racks').catch(e=>status(e.message,'error')));$('invAddCategory').addEventListener('click',()=>create('categories').catch(e=>status(e.message,'error')));

 $('invScan').addEventListener('click',()=>{if(window.auremScannerActive?.())return window.auremStopScanner?.();window.auremOpenScanner?.(raw=>{$('invSearch').value=raw;find(true);$('invProductCard').scrollIntoView({behavior:'smooth',block:'start'})},'barcode').catch(e=>status('Camera scan failed: '+e.message,'error'))});let invSearchTimer;$("invSearch").addEventListener("input",()=>{clearTimeout(invSearchTimer);invSearchTimer=setTimeout(liveNameSearch,100)});$('invFind').addEventListener('click',()=>find(false));$('invSearch').addEventListener('keydown',e=>{if(e.key==='Enter')find(false)});$('invCandidates').addEventListener('click',e=>{const b=e.target.closest('[data-inv-code]');if(b)select(b.dataset.invCode)});

 $('invUnderOn').addEventListener('change',()=>{if($('invUnderOn').checked)$('invHomeOn').checked=false});$('invHomeOn').addEventListener('change',()=>{if($('invHomeOn').checked)$('invUnderOn').checked=false});
 attachAutoUppercase($('invName'));

 $('invSave').addEventListener('click',auditSave);

 $('invBackup').addEventListener('click',()=>{const d={format:'AUREM-AUDIT-V7',savedAt:new Date().toISOString(),records:allVerified(),racks:meta.racks,categories:meta.categories};const blob=new Blob([JSON.stringify(d,null,2)],{type:'application/json'});const fileName='AUREM_AUDIT_BACKUP_'+new Date().toISOString().slice(0,10)+'.json';if(window.AUREMNative?.saveFile){const reader=new FileReader();reader.onloadend=()=>window.AUREMNative.saveFile(reader.result.split(',')[1],fileName,'application/json');reader.readAsDataURL(blob);status('Saving audit backup to Downloads/AUREM…','good');return;}const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=fileName;a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);status('Audit backup downloaded. Keep a secure copy.','good')});

 $('invRestore').addEventListener('change',async e=>{try{const file=e.target.files[0];if(!file)return;if(file.size>15000000)throw Error('Backup file too large');const data=JSON.parse(await file.text());if(data.format!=='AUREM-AUDIT-V7'||!Array.isArray(data.records))throw Error('Not a supported Audit backup');if(!confirm(`Merge ${data.records.length} saved products into this device? This can update verified product names.`))return;const n=await restoreVerified(data.records);meta.racks=[...new Set([...meta.racks,...(data.racks||[])])];meta.categories=[...new Set([...meta.categories,...(data.categories||[])])];await putMeta(meta);lists();renderProgress();status(`${n} Audit records restored/merged.`, 'good')}catch(err){status('Restore failed: '+err.message,'error')}finally{e.target.value=''}});

 $('invExportExcel')?.addEventListener('click',async()=>{
  try{
   const sheets=buildAuditWorkbookSheets(allVerified(),meta,getContext().master?.products||null);
   const blob=exportXlsxBlob(sheets);
   const fileName='AUREM_MALL_AUDIT_'+new Date().toISOString().slice(0,10)+'.xlsx';
   if(window.AUREMNative?.saveFile){
    const reader=new FileReader();
    reader.onloadend=()=>window.AUREMNative.saveFile(reader.result.split(',')[1],fileName,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    reader.readAsDataURL(blob);
    $('invExcelStatus').textContent=`Exported ${sheets[0].rows.length-1} products and ${sheets[1].rows.length-1} location rows to Downloads/AUREM/${fileName}.`;
    status('Saving Mall Audit Excel to Downloads/AUREM…','good');
    return;
   }
   const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=fileName;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);
   $('invExcelStatus').textContent=`Downloaded ${fileName} (${sheets[0].rows.length-1} products, ${sheets[1].rows.length-1} locations, ${sheets[2].rows.length-1} racks/categories).`;
   status('Mall Audit Excel workbook exported.','good');
  }catch(err){$('invExcelStatus').textContent='Excel export failed: '+err.message;status('Excel export failed: '+err.message,'error');}
 });

 $('invImportExcel')?.addEventListener('change',async e=>{
  try{
   const file=e.target.files?.[0];if(!file)return;
   if(file.size>25_000_000)throw Error('Excel workbook exceeds 25 MB limit.');
   const sheets=await parseXlsxAll(file);
   const parsed=validateAuditWorkbook(sheets);
   const locCount=[...parsed.locations.values()].reduce((n,arr)=>n+arr.length,0);
   const msg=[
    'Import Mall Audit Excel Workbook?',
    `• Products in AUDIT PRODUCTS: ${parsed.products.length}`,
    `• Rack/category assignments in PRODUCT LOCATIONS: ${locCount}`,
    `• Racks: ${parsed.racks.length} · Categories: ${parsed.categories.length}`,
    'Unrelated products and non-audit board preferences will remain intact.'
   ].join('\n');
   if(!confirm(msg))return;
   for(const rec of parsed.products){
    const{code,...fields}=rec;
    await saveVerified(code,fields);
    await replaceProductLocations(code,parsed.locations.get(code)||[]);
   }
   meta.racks=[...new Set([...(meta.racks||[]),...parsed.racks])].sort();
   meta.categories=[...new Set([...(meta.categories||[]),...parsed.categories])].sort();
   await putMeta(meta);
   lists();renderProgress();
   const doneMsg=`Imported ${parsed.products.length} products, ${locCount} location rows, ${parsed.racks.length} racks and ${parsed.categories.length} categories from Excel.`;
   $('invExcelStatus').textContent=doneMsg;
   status(doneMsg,'good');
  }catch(err){
   $('invExcelStatus').textContent='Excel import rejected: '+err.message;
   status('Excel import failed: '+err.message,'error');
  }finally{
   e.target.value='';
  }
 });

 getMeta().then(x=>{meta=x;lists()}).catch(e=>status('Audit rack list could not load: '+e.message,'error'));

 $('invSubtabLookup')?.addEventListener('click',()=>setStockSubtab('lookup'));
 $('invSubtabBarcode')?.addEventListener('click',()=>setStockSubtab('barcode'));
 $('invBcRecheckBtn')?.addEventListener('click',()=>{window.AUREMNative?.recheckOwnerAccessNow?.();});

 function applyBarcodeScanResult(raw){
  const digits=String(raw||'').trim().replace(/\s+/g,'');
  let extracted='';
  if(/^\d{16}$/.test(digits))extracted=digits.slice(0,9);
  else if(/^\d{9}$/.test(digits))extracted=digits;
  else{
   bcNotice(`Scanned value "${digits||'empty'}" is not a valid 9-digit or 16-digit Bansal barcode.`,'warn');
   return;
  }
  if($('invBcCode'))$('invBcCode').value=extracted;
  window.auremPlayScanSuccessSound?.();
  // Never copy SP from scanned barcode or REG-STAT; keep SP manual.
  bcNotice(`Bansal CODE ${extracted} ready. Enter Selling Price (SP) manually.`,'good');
  setTimeout(()=>$('invBcSp')?.focus(),40);
 }

 $('invBcScan')?.addEventListener('click',()=>{
  if(window.auremScannerActive?.())return window.auremStopScanner?.();
  bcNotice('');
  window.auremOpenScanner?.(applyBarcodeScanResult,'barcode').catch(e=>bcNotice('Camera scan failed: '+e.message,'error'));
 });

 $('invBcReqBtn')?.addEventListener('click',()=>{
  if(barcodeBusy)return;
  if(!window.AUREMNative?.requestBarcodePermission){
   syncBarcodePermissionUi();
   return;
  }
  barcodeBusy=true;
  if($('invBcReqBtn'))$('invBcReqBtn').disabled=true;
  activeBcPermId='bcperm-'+Date.now()+'-'+Math.random().toString(36).slice(2,7);
  const note=($('invBcReqNote')?.value||'').trim();
  window.AUREMNative.requestBarcodePermission(note,activeBcPermId);
 });

 window.onAuremBarcodePermissionResult=(callbackId,ok,msg,decisionObj)=>{
  if(callbackId&&activeBcPermId&&callbackId!==activeBcPermId)return;
  activeBcPermId='';barcodeBusy=false;
  if($('invBcReqBtn'))$('invBcReqBtn').disabled=false;
  if(decisionObj&&typeof decisionObj==='object'&&window.onAuremOwnerAccessChanged){
   window.onAuremOwnerAccessChanged(decisionObj);
  }else{
   syncBarcodePermissionUi();
  }
  bcNotice(msg||(ok?'Barcode Generator permission requested.':'Unable to request permission.'),ok?'good':'warn');
 };

 $('invBcGenerate')?.addEventListener('click',()=>{
  if(barcodeBusy)return;
  const code9=($('invBcCode')?.value||'').trim();
  const manualSp=($('invBcSp')?.value||'').trim();
  if(!/^\d{9}$/.test(code9)){
   bcNotice('Enter an exact 9-digit Bansal CODE (preserving leading zeroes).','warn');
   $('invBcCode')?.focus();
   return;
  }
  if(!/^\d+(?:\.\d{1,2})?$/.test(manualSp)||Number(manualSp)<=0||Number(manualSp)>99999.99){
   bcNotice('Enter a valid manual Selling Price (greater than ₹0 up to ₹99,999.99).','warn');
   $('invBcSp')?.focus();
   return;
  }
  if(!window.AUREMNative?.generateBansalBarcode){
   bcNotice('Native Android Code 128 barcode engine is required.','error');
   return;
  }
  barcodeBusy=true;
  if($('invBcGenerate'))$('invBcGenerate').disabled=true;
  bcNotice('Verifying permission & generating barcode…');
  bcActionNotice('');
  activeBcReqId='bcgen-'+Date.now()+'-'+Math.random().toString(36).slice(2,7);
  window.AUREMNative.generateBansalBarcode(code9,manualSp,activeBcReqId);
 });

 window.onAuremBarcodeGenerated=(requestId,ok,dataUrl,cleanCode9,errMsg,decisionObj)=>{
  if(requestId&&activeBcReqId&&requestId!==activeBcReqId)return;
  activeBcReqId='';barcodeBusy=false;
  if($('invBcGenerate'))$('invBcGenerate').disabled=false;
  if(decisionObj&&typeof decisionObj==='object'&&window.onAuremOwnerAccessChanged){
   window.onAuremOwnerAccessChanged(decisionObj);
  }
  if(ok&&dataUrl){
   barcodeDataUrl=dataUrl;
   barcodeCode9=cleanCode9||($('invBcCode')?.value||'').trim();
   if($('invBcImg'))$('invBcImg').src=dataUrl;
   if($('invBcPreviewCodeTag'))$('invBcPreviewCodeTag').textContent=barcodeCode9;
   $('invBcPreviewCard')?.classList.remove('hidden');
   bcNotice('Barcode generated. Review preview below or share/download.','good');
   $('invBcPreviewCard')?.scrollIntoView({behavior:'smooth',block:'nearest'});
  }else{
   barcodeDataUrl='';barcodeCode9='';
   $('invBcPreviewCard')?.classList.add('hidden');
   bcNotice(errMsg||'Unable to generate barcode.','error');
  }
 };

 function triggerBarcodeAction(actionName){
  if(barcodeBusy||!barcodeCode9||!barcodeDataUrl){
   if(!barcodeDataUrl)bcActionNotice('Generate a barcode first.','warn');
   return;
  }
  const fn=actionName==='whatsapp'?window.AUREMNative?.shareBansalBarcodeWhatsApp:window.AUREMNative?.downloadBansalBarcodePng;
  if(typeof fn!=='function'){
   bcActionNotice('Native Android bridge unavailable.','error');
   return;
  }
  barcodeBusy=true;
  if($('invBcShareWa'))$('invBcShareWa').disabled=true;
  if($('invBcDownload'))$('invBcDownload').disabled=true;
  bcActionNotice(actionName==='whatsapp'?'Opening WhatsApp share…':'Saving PNG to Download/AUREM…');
  activeBcActionId='bcact-'+Date.now()+'-'+Math.random().toString(36).slice(2,7);
  fn.call(window.AUREMNative,barcodeCode9,activeBcActionId);
 }

 $('invBcShareWa')?.addEventListener('click',()=>triggerBarcodeAction('whatsapp'));
 $('invBcDownload')?.addEventListener('click',()=>triggerBarcodeAction('download'));

 window.onAuremBarcodeActionResult=(requestId,ok,msg,decisionObj)=>{
  if(requestId&&activeBcActionId&&requestId!==activeBcActionId)return;
  activeBcActionId='';barcodeBusy=false;
  if($('invBcShareWa'))$('invBcShareWa').disabled=false;
  if($('invBcDownload'))$('invBcDownload').disabled=false;
  if(decisionObj&&typeof decisionObj==='object'&&window.onAuremOwnerAccessChanged){
   window.onAuremOwnerAccessChanged(decisionObj);
  }
  bcActionNotice(ok?(msg&&msg.endsWith('.png')?`Saved ${msg} in Download/AUREM`:'Shared barcode PNG'):(msg||'Action failed'),ok?'good':'error');
 };

 window.addEventListener('aurem-owner-access-changed',e=>{
  if(mode==='stock'&&stockSubtab==='barcode')syncBarcodePermissionUi(e?.detail||null);
  else syncLivePriceToggleUi();
 });

 $('invLivePriceToggle')?.addEventListener('click',async()=>{
  const ctrl=window.auremLivePrice;
  if(!ctrl)return;
  const cur=!!ctrl.getState().liveEnabled;
  const btn=$('invLivePriceToggle');
  if(btn)btn.disabled=true;
  try{
   const res=await ctrl.setLiveEnabled(!cur);
   if(!res?.ok&&res?.message)bcNotice(res.message,'error');
  }finally{
   syncLivePriceToggleUi();
  }
 });

 window.addEventListener('aurem-live-price-state-changed',()=>{
  syncLivePriceToggleUi();
 });

 $('invBcCode')?.addEventListener('input',e=>{
  const raw=String(e.target.value||'');
  const clean=raw.replace(/\D+/g,'').slice(0,9);
  if(clean!==raw)e.target.value=clean;
 });

 function findStatus(msg,cls=''){
  const el=$('invFindStatus');
  if(!el)return;
  el.textContent=msg;
  el.className='notice compact-pill'+(cls?' '+cls:'');
 }

 async function copyBansalCode(code){
  try{
   if(navigator.clipboard?.writeText){
    await navigator.clipboard.writeText(code);
   }else{
    const ta=document.createElement('textarea');
    ta.value=code;ta.setAttribute('readonly','');
    ta.style.position='fixed';ta.style.opacity='0';
    document.body.appendChild(ta);ta.select();document.execCommand('copy');ta.remove();
   }
   window.auremToast?.(`Copied Bansal CODE ${code}`);
   findStatus(`Copied Bansal CODE ${code} to clipboard.`,'good');
  }catch(_){
   findStatus(`Bansal CODE: ${code} (long-press to copy).`,'good');
  }
 }

 function updateFinderBadge(){
  const ids=['invFindName','invFindMrp','invFindSp','invFindUom','invFindMachine','invFindCode'];
  const count=ids.filter(id=>String($(id)?.value||'').trim().length>0).length;
  const badge=$('invFinderBadge');
  if(badge){
   badge.textContent=String(count);
   badge.classList.toggle('hidden',count===0);
  }
  return count;
 }

 function setFinderOpen(open){
  const modal=$('invFinderModal');
  if(!modal)return;
  modal.classList.toggle('hidden',!open);
  $('invOpenFinderBtn')?.setAttribute('aria-expanded',open?'true':'false');
  if(open){
   if($('invFinderMore')&&!String($('invFindMachine')?.value||'').trim()&&!String($('invFindCode')?.value||'').trim()){
    $('invFinderMore').open=false;
   }
   setTimeout(()=>$('invFindName')?.focus(),30);
  }
 }

 function runCodeFinder(){
  updateFinderBadge();
  const ctx=getContext();
  if(!ctx.master?.products){
   if($('invFindResults'))$('invFindResults').innerHTML='';
   return findStatus('Import REG-STAT first.','warn');
  }
  const filters={
   mrp:$('invFindMrp')?.value||'',
   sp:$('invFindSp')?.value||'',
   name:$('invFindName')?.value||'',
   uom:$('invFindUom')?.value||'',
   matchMode:$('invFindMatchMode')?.value||'contains',
   machineCode:$('invFindMachine')?.value||'',
   bansalCode:$('invFindCode')?.value||''
  };
  const res=findStockProductsByFilters(ctx.master,filters,AUREM_LOOSE_MASTER,verifiedName);
  if(res.error){
   if($('invFindResults'))$('invFindResults').innerHTML='';
   return findStatus(res.error,'warn');
  }
  if(!res.hasCriteria){
   if($('invFindResults'))$('invFindResults').innerHTML='';
   return findStatus('Enter one or more filters to find products.');
  }
  if(!res.totalCount){
   if($('invFindResults'))$('invFindResults').innerHTML='';
   return findStatus('No matching products found in REG-STAT.','warn');
  }
  const shown=res.matches.slice(0,60);
  findStatus(res.totalCount>60?`Showing first 60 of ${res.totalCount} matches. Refine filters to narrow down.`:`${res.totalCount} matching product(s) found.`,'good');
  if($('invFindResults')){
   $('invFindResults').innerHTML=shown.map(m=>{
    const stockTxt=(m.stock!==''&&m.stock!==undefined&&m.stock!==null)?`${m.stock}${m.stockUnit?' '+m.stockUnit:''}`:'—';
    const priceBits=[m.mrp!==''&&m.mrp!==undefined?`MRP ₹${m.mrp}`:'',m.retail!==''&&m.retail!==undefined?`SP ₹${m.retail}`:`Stock ${stockTxt}`].filter(Boolean);
    if(m.retail!==''&&m.retail!==undefined)priceBits.push(`Stock ${stockTxt}`);
    return `<div class="inv-finder-item">
     <div class="inv-finder-item-main">
      <div class="inv-finder-item-head"><span class="inv-code">${esc(m.code)}</span>${m.machineCode?`<span class="inv-chip">M:${esc(m.machineCode)}</span>`:''}<span class="tag">${m.isNonCore?'NON-CORE':'CORE'}</span></div>
      <strong>${esc(m.name)}</strong>
      <div class="inv-help">${esc(priceBits.join(' · '))}</div>
     </div>
     <div class="inv-finder-item-actions">
      <button type="button" class="action ghost compact-action" data-find-copy="${esc(m.code)}">Copy Code</button>
      <button type="button" class="action primary compact-action" data-find-open="${esc(m.code)}">Open in Stock</button>
     </div>
    </div>`;
   }).join('');
  }
 }

 $('invOpenFinderBtn')?.addEventListener('click',()=>setFinderOpen(true));
 $('invFinderCloseBtn')?.addEventListener('click',()=>setFinderOpen(false));
 $('invFinderBackdrop')?.addEventListener('click',()=>setFinderOpen(false));
 $('invFindRunBtn')?.addEventListener('click',runCodeFinder);
 $('invFindClearBtn')?.addEventListener('click',()=>{
  for(const id of ['invFindMrp','invFindSp','invFindName','invFindUom','invFindMachine','invFindCode'])if($(id))$(id).value='';
  if($('invFindMatchMode'))$('invFindMatchMode').value='contains';
  if($('invFindResults'))$('invFindResults').innerHTML='';
  updateFinderBadge();
  findStatus('Enter one or more filters to find products.');
 });
 ['invFindMrp','invFindSp','invFindName','invFindUom','invFindMachine','invFindCode'].forEach(id=>{
  $(id)?.addEventListener('input',updateFinderBadge);
  $(id)?.addEventListener('keydown',e=>{
   if(e.key==='Enter'){e.preventDefault();runCodeFinder();}
   else if(e.key==='Escape'){setFinderOpen(false);}
  });
 });
 $('invFindMatchMode')?.addEventListener('change',()=>{if(($('invFindName')?.value||'').trim())runCodeFinder();});
 $('invFindResults')?.addEventListener('click',e=>{
  const copyBtn=e.target.closest('[data-find-copy]');
  if(copyBtn){copyBansalCode(copyBtn.dataset.findCopy);return;}
  const openBtn=e.target.closest('[data-find-open]');
  if(openBtn){
   setFinderOpen(false);
   select(openBtn.dataset.findOpen);
   $('invProductCard')?.scrollIntoView({behavior:'smooth',block:'start'});
  }
 });

}

