import {isNonCoreProduct,parseDelimited,detectTextEncoding,makeMaster,parseEanMappings,productMatches,resolveCode,boardFormat,normalizeManualCoreFormat,parseMembership,normalizeBansal,parseMoneyCents,money,inferPack,unitPrice,barcodeText,normalizeEanLibrary,mergeEanPairs,applyEanLibrary,applyPartialDatasets} from './core.js';

import {parseXlsxAll} from './xlsx.js';

import {boardSvg,pagePlan,a4Svg,makeTestPDF,coreBoardPdfDescriptors,planByPaper,boardPhysicalSize,filterCoreBoardItems} from './preview.js';

import {exportDescriptorPdf} from './turbo_export.js';

import {mountNonCore} from './noncore.js';

import {mountInventory} from './inventory.js';

import {mountMigration} from './migration.js';

import {mountBulkExcel} from './bulk_excel.js';

import {loadVerified,verifiedChoice,verified,verifiedName,saveVerified,allVerified,buildProductMemoryExport,validateProductMemoryImport,applyProductMemoryImport} from './verified.js';

import {applyBulkEditToMap,undoBulkEditOnMap} from './phase1_helpers.js';

import {initTutorials} from './tutorials.js';

import {isTurboExportBusy} from './turbo_export.js';

import {evaluateAutoUpdatePrompt,getUpdatePopupCopy} from './updater_popup.js';

import {deriveBoardPriceProvenance,formatLiveBarHtml,getLiveErrorMessage,parsePositiveDecimal} from './rsoft_live.js';
import {readLastBoardSize,saveLastBoardSize,readDefaultStyle20,saveDefaultStyle20,isCoreManualIncomplete,partitionWalkEntries,formatIncompleteManualWarning,removeBoardKeyPreservingGroup,computeGroupSizeSummary,findGroupVariants,findMatchingVariantForSize,shouldIgnoreDuplicateScan} from './floor_walk_helpers.js';
import {captureReportFileRecord,saveOriginalReportFiles,loadOriginalReportFiles,buildShareableReportsList,shareReportsBundle} from './report_share.js';
import {exportDataAsCsv,exportDataAsExcel,parsePortabilityBundle,PORTABILITY_FORMAT_CSV,PORTABILITY_FORMAT_XLSX,PORTABILITY_SCOPE_REMEMBERED} from './data_portability.js';
import {uint8ArrayToBase64} from './backup.js';
import {mountOfferManager} from './offer_manager.js';
import {mountVkf9Manager} from './vkf9_manager.js';
import {FOCUS_STORAGE_KEYS,extractFocusOfferEntriesFromSheets,compareFocusTransitions} from './focus_transition.js';
import {PERMANENT_STORAGE_KEY,extractPermanentEntriesFromSheets} from './permanent_offers.js';
import {mountAuremAi} from './aurem_ai.js';
import {mountAuremLogRecorder,logEvent} from './aurem_logger.js';

const $=id=>document.getElementById(id);

const clean=()=>({master:null,stockFile:'',eanFile:'',importedAt:null,selected:{},issues:{},overrides:{},totalScans:0,duplicates:0,permanent:[],focus:[],nonCoreFocus:[],nonCoreFocusFile:'',nonCoreFocusAt:null,monthlyFile:'',monthlyAt:null,nameOverrides:{},theme:'dark',walkId:'',walkStatus:'in-progress',pairedPc:null,printMode:'standard',saverMargin:3,paperSelection:'ALL',printHistory:[],walkHistory:[]});

let quickEditCode=null,historyReturnState=null,historyReturnMode='core',historyViewRecord=null,historyViewIndex=-1;
let expandedRecentCodes=new Set(),expandedCoreBoardCodes=new Set(),coreHistorySelectedCodes=new Set(),coreHistoryPriceMode='snapshot',historyDateFilterVal='';
let coreSelectedBoardCodes=new Set(),coreKnownBoardCodes=new Set();
let coreRecentExpanded=false,coreBoardsListOpen=false,coreBulkEditOpen=false,coreBulkUndoSnapshot=null,coreOfferDetailsOpen=false,historyDrawerOpen=false,coreManualSeq=0;
const CORE_ALL_SIZES=['1/8','1/4','1/2','1/1','1/3','1/9','1/20'];
const CORE_SELECTABLE_SIZES=['1/20','1/8','1/4','1/3','1/2','1/1'];
const CORE_FILTER_TYPES=['ONLY','₹ OFF','% OFF','B1G1','B1G2','B2G2'];
const coreSizeLabel=s=>s==='1/8'?'1/9':s;
const corePaperLabel=fmt=>['B1G1','B1G2','B2G2'].includes(String(fmt?.format||'').toUpperCase())?'PINK':(fmt?.focus?'★ YELLOW':'WHITE');
let corePrintFilterSizes=new Set(),corePrintFilterTypes=new Set(),corePrintFilterOpen=false;
const activeCoreSelectionSet=()=>historyReturnState?coreHistorySelectedCodes:coreSelectedBoardCodes;
function syncCoreBoardSelections(){
 const codes=Object.keys(state.selected||{});
 const live=new Set(codes);
 if(!historyReturnState){
  for(const code of codes){
   if(!coreKnownBoardCodes.has(code)){
    coreKnownBoardCodes.add(code);
    coreSelectedBoardCodes.add(code);
   }
  }
  for(const known of [...coreKnownBoardCodes]){if(!live.has(known))coreKnownBoardCodes.delete(known);}
  for(const sel of [...coreSelectedBoardCodes]){if(!live.has(sel))coreSelectedBoardCodes.delete(sel);}
 }else{
  for(const sel of [...coreHistorySelectedCodes]){if(!live.has(sel))coreHistorySelectedCodes.delete(sel);}
 }
}
const isCoreManualCode=(code,choice)=>!!(choice?.isManual||String(code||'').startsWith('MANUAL-CORE-'));
const baseKeyOf=(code,choice)=>String(choice?.baseCode||code||'').split('__V')[0];
const newCoreManualKey=()=>`MANUAL-CORE-${Date.now().toString(36)}-${(++coreManualSeq).toString(36)}`;
const newCoreVariantKey=base=>`${base}__V${Date.now().toString(36)}${Math.random().toString(36).slice(2,5)}`;
function coreGroupEntries(baseCode){
 const g=baseKeyOf(baseCode,state.selected?.[baseCode]);
 return Object.entries(state.selected||{}).filter(([k,c])=>baseKeyOf(k,c)===g).sort(([a,ca],[b,cb])=>{
  const va=a===g&&!ca?.isVariant?0:1,vb=b===g&&!cb?.isVariant?0:1;
  return va-vb;
 });
}
const getLastCoreSize=()=>{const saved=readLastBoardSize(typeof localStorage!=='undefined'?localStorage:null,'core',CORE_SELECTABLE_SIZES);return saved==='1/9'?'1/8':saved;};
const setLastCoreSize=size=>saveLastBoardSize(typeof localStorage!=='undefined'?localStorage:null,'core',size,CORE_SELECTABLE_SIZES);
const getDefaultStyle20=()=>readDefaultStyle20(typeof localStorage!=='undefined'?localStorage:null);
const setDefaultStyle20=style=>saveDefaultStyle20(typeof localStorage!=='undefined'?localStorage:null,style);
function partitionCoreWalk(onlyCodes=null){
 const src=onlyCodes?Object.fromEntries(Object.entries(state.selected||{}).filter(([k])=>onlyCodes.has(k))):(state.selected||{});
 return partitionWalkEntries(src,(code,choice)=>isCoreManualIncomplete(code,choice));
}
function updateCoreUnfinishedUi(incompleteCodes){
 const list=Array.isArray(incompleteCodes)?incompleteCodes:[];
 const count=list.length;
 const msg=formatIncompleteManualWarning(count);
 for(const [barId,textId] of [['coreScanUnfinishedBar','coreScanUnfinishedText'],['coreBoardsUnfinishedBar','coreBoardsUnfinishedText']]){
  const bar=$(barId),txt=$(textId);
  if(bar)bar.classList.toggle('hidden',!count);
  if(txt)txt.textContent=msg;
 }
}
function openFirstCoreUnfinishedManual(){
 const {incompleteManualCodes}=partitionCoreWalk();
 if(!incompleteManualCodes.length)return toast('No unfinished manual entries left.');
 const target=incompleteManualCodes[0];
 const ch=state.selected?.[target];
 editorCode=target;
 selectTab('scan');
 editorControls(true);
 $('scanEditor')?.scrollIntoView({behavior:'smooth',block:'start'});
 setTimeout(()=>{
  if(!String(ch?.name||'').trim())$('editName')?.focus();
  else{
   if($('coreAdditionalInfo'))$('coreAdditionalInfo').open=true;
   if($('corePriceDetails'))$('corePriceDetails').open=true;
   $('editSp')?.focus();
  }
 },60);
 toast('Opened unfinished manual board.');
}
function updateCoreExtraSizesSummary(){
 const el=$('coreExtraSizesSummary');
 if(!el)return;
 if(!editorCode||!state.selected?.[editorCode]){el.textContent='Additional sizes for this product';return;}
 const baseCode=baseKeyOf(editorCode,state.selected[editorCode]);
 const summary=computeGroupSizeSummary(coreGroupEntries(baseCode));
 el.textContent=summary.label?`Sizes for this product (${summary.label})`:'Additional sizes for this product';
}
let coreExtraSaveTimer=null;
function syncCoreExtraSizesToState(persist=true){
 if(!editorCode||!state.selected?.[editorCode])return;
 if(state.walkStatus==='finished'&&!historyReturnState)return;
 const primaryKey=editorCode;
 const c=state.selected[primaryKey];
 const baseCode=baseKeyOf(primaryKey,c);
 const manual=isCoreManualCode(primaryKey,c);
 const host=$('coreExtraSizes');
 if(!host)return;
 const variantMeta={
  baseCode,
  isManual:manual,
  manualFormat:c.manualFormat||'',
  name:c.name||'',
  qty:c.qty||'',
  unit:c.unit||'',
  mrpOverride:c.mrpOverride||'',
  spOverride:c.spOverride||'',
  ...(c.liveOnly?{liveOnly:true}:{}),
  ...(c.liveSnapshot?{liveSnapshot:structuredClone(c.liveSnapshot)}:{})
 };
 const existingExtras=coreGroupEntries(baseCode).filter(([k])=>k!==primaryKey).map(([k])=>k);
 const keepKeys=new Set();
 const rowEls=[...host.querySelectorAll('.extra-size-row')];
 for(const el of rowEls){
  const sizeVal=el.querySelector('.extra-size-select')?.value||'1/4';
  const rawCopies=Number(el.querySelector('.extra-copies-input')?.value);
  const copiesVal=(Number.isInteger(rawCopies)&&rawCopies>=1&&rawCopies<=300)?rawCopies:Math.max(1,Math.min(300,Number(state.selected[el.dataset.variantKey]?.copies)||1));
  const styleVal=el.querySelector('.extra-style20-select')?.value==='standard'?'standard':'mahir';
  let vKey=el.dataset.variantKey||'';
  if(!vKey||vKey===primaryKey||!state.selected[vKey]){
   vKey=newCoreVariantKey(baseCode);
   el.dataset.variantKey=vKey;
  }
  keepKeys.add(vKey);
  state.selected[vKey]={...variantMeta,isVariant:true,size:CORE_ALL_SIZES.includes(sizeVal)?sizeVal:'1/4',copies:copiesVal,style20:styleVal};
  if(historyReturnState)coreHistorySelectedCodes.add(vKey);
 }
 for(const oldKey of existingExtras){
  if(!keepKeys.has(oldKey)){
   delete state.selected[oldKey];
   coreSelectedBoardCodes.delete(oldKey);
   coreHistorySelectedCodes.delete(oldKey);
   coreKnownBoardCodes.delete(oldKey);
  }
 }
 updateCoreExtraSizesSummary();
 renderRecent();
 renderBoards();
 if(persist&&!historyReturnState){
  clearTimeout(coreExtraSaveTimer);
  coreExtraSaveTimer=setTimeout(()=>save().catch(e=>toast('Autosave failed: '+e.message)),120);
 }
}

let state=clean(),eanLibrary={version:1,aliases:{},sourceFile:'',importedAt:null},pcService=false,localPc=false,editorCode=null,lastEditorRenderedCode=null,previewPage=0,previewCode=null,stream=null,cameraActive=false,cameraLast='',cameraLastAt=0,cameraHold=false,scanCameraNext=false,dbWrite=Promise.resolve(),saveOK=true,editorDirty=false;
const coreLiveReqTokens=new Map();
let coreLiveSeq=0,coreLiveLoadingCode='';

function renderCoreLivePriceBar(codeOverride=null){
 const bar=$('coreLivePriceBar');
 if(!bar)return;
 const code=codeOverride||editorCode;
 const c=code?state.selected?.[code]:null;
 if(!c){bar.classList.add('hidden');bar.innerHTML='';return;}
 const baseCode=baseKeyOf(code,c);
 const base=isCoreManualCode(code,c)?null:(state.master?.products?.[baseCode]||null);
 const liveActive=!historyReturnState&&!!window.auremLivePrice?.isLiveActive?.();
 const html=formatLiveBarHtml({
  loading:coreLiveLoadingCode===code,
  choice:c,
  baseProduct:base,
  isHistory:!!historyReturnState,
  liveActive
 });
 bar.innerHTML=html;
 bar.classList.toggle('hidden',!html);
}

function buildLiveSnapshotFromProduct(prod){
 return {
  barcode:prod.barcode,
  originalBarcode:prod.originalBarcode||prod.barcode,
  bansalCode9:prod.bansalCode9,
  itemCode:prod.itemCode||'',
  productName:prod.productName,
  itemQty:prod.itemQty||'',
  itemUom:prod.itemUom||'',
  mrp:prod.mrp||'',
  masterRetailPrice:prod.masterRetailPrice||'',
  scannedItemRate:prod.scannedItemRate||'',
  effectiveSellingPrice:prod.effectiveSellingPrice||prod.sellingPrice||'',
  sellingPrice:prod.sellingPrice||prod.effectiveSellingPrice||'',
  wholesalePrice:prod.wholesalePrice||'',
  closingStock:prod.closingStock||'',
  specialDiscountRaw:prod.specialDiscountRaw||'',
  discountOnMrpRaw:prod.discountOnMrpRaw||'',
  discountPeriodRaw:prod.discountPeriodRaw||'',
  applicableWeekdaysRaw:prod.applicableWeekdaysRaw||'',
  priceBasis:prod.priceBasis||'UNKNOWN',
  mrpBasis:prod.mrpBasis||'UNKNOWN',
  mrpUom:prod.mrpUom||'',
  spUom:prod.spUom||'',
  priceComparisonStatus:prod.priceComparisonStatus||'EQUIVALENT_OK',
  discountVerified:!!prod.discountVerified,
  mrpCents:prod.mrpCents??0,
  sellingPriceCents:prod.sellingPriceCents??0,
  masterRetailPriceCents:prod.masterRetailPriceCents??0,
  scannedItemRateCents:prod.scannedItemRateCents??0,
  lookupTimestampMs:prod.lookupTimestampMs,
  sourceTimestampMs:prod.sourceTimestampMs,
  provenance:'RSOFT_LIVE',
  verified:true,
  edited:false
 };
}

function isLiveFieldEdited(snap,rawMrp,rawSp){
 if(!snap?.verified)return false;
 const curMrp=String(rawMrp??'').trim();
 const curSp=String(rawSp??'').trim();
 const snapMrp=String(snap.mrp??'').trim();
 const snapSp=String(snap.effectiveSellingPrice||snap.sellingPrice||'').trim();
 const curMrpD=curMrp?parsePositiveDecimal(curMrp,4):null;
 const snapMrpD=snapMrp?parsePositiveDecimal(snapMrp,4):null;
 const curSpD=curSp?parsePositiveDecimal(curSp,4):null;
 const snapSpD=snapSp?parsePositiveDecimal(snapSp,4):null;
 const mrpChanged=snapMrpD?(!curMrpD||curMrpD.scaled!==snapMrpD.scaled):(curMrp!=='');
 const spChanged=snapSpD?(!curSpD||curSpD.scaled!==snapSpD.scaled):(curSp!=='');
 return mrpChanged||spChanged;
}

function requestCoreLiveLookupByBarcode(barcode,fromCamera=false){
 if(historyReturnState||!barcode)return;
 const ctrl=window.auremLivePrice;
 if(!ctrl?.isLiveActive?.())return;
 const token=++coreLiveSeq;
 coreLiveReqTokens.set('__barcode__',token);
 coreLiveLoadingCode='__barcode__';
 setMessage('scanResult','Checking live price from R-SOFT PC…','');
 ctrl.lookupProduct(barcode,'').then(res=>{
  if(coreLiveReqTokens.get('__barcode__')!==token)return;
  if(coreLiveLoadingCode==='__barcode__')coreLiveLoadingCode='';
  if(historyReturnState)return;
  if(!res||res.status==='DUPLICATE_IGNORED'||res.status==='STALE_REJECTED'||res.status==='CANCELLED'||res.status==='DISABLED')return;
  if(res.ok&&res.status==='FOUND'&&res.product){
   const prod=res.product;
   const code=prod.bansalCode9;
   const excelProd=state.master?.products?.[code]||null;
   if(excelProd&&isNonCoreProduct(excelProd)){
    setMessage('scanResult','WRONG SECTION — NON-CORE PRODUCT. Scan in NON-CORE: '+excelProd.name,'error');
    renderScan();
    return;
   }
   const effSp=prod.effectiveSellingPrice||prod.sellingPrice;
   const existed=!!state.selected[code];
   if(!existed){
    state.selected[code]={
     baseCode:code,
     isVariant:false,
     isManual:false,
     liveOnly:!excelProd,
     manualFormat:'',
     size:getLastCoreSize()||'1/8',
     style20:'standard',
     copies:1,
     name:prod.productName||code,
     qty:prod.itemQty||'',
     unit:['KG','G','LTR','ML','NOS'].includes(prod.itemUom)?prod.itemUom:'',
     mrpOverride:prod.mrp||'',
     spOverride:effSp
    };
   }
   const ch=state.selected[code];
   ch.liveOnly=!excelProd;
   ch.liveSnapshot=buildLiveSnapshotFromProduct(prod);
   ch.liveError=null;
   ch.mrpOverride=prod.mrp||'';
   ch.spOverride=effSp;
   if(prod.productName)ch.name=prod.productName;
   editorCode=code;editorDirty=false;
   if(fromCamera){stopCamera();window.auremPlayScanSuccessSound?.();}
   setMessage('scanResult',`LIVE${ch.liveOnly?' (LIVE-only)':''} — ${ch.name}${prod.mrp?' · MRP ₹'+prod.mrp:''} · SP ₹${effSp}`,'good');
   save().catch(()=>{});
   renderScan();
   renderCoreLivePriceBar(code);
   $('scanEditor')?.scrollIntoView({behavior:'smooth',block:'start'});
  }else{
   const errObj={status:res.status,errorCode:res.errorCode||res.status,message:res.message||'',connectionState:res.connectionState||'',atMs:Date.now()};
   setMessage('scanResult',getLiveErrorMessage(errObj),'warn');
   renderScan();
  }
 });
}

function requestCoreLiveLookup(code,barcode){
 if(historyReturnState||!code||!state.selected?.[code]||isCoreManualCode(code,state.selected[code]))return;
 const ctrl=window.auremLivePrice;
 if(!ctrl?.isLiveActive?.())return;
 const token=++coreLiveSeq;
 coreLiveReqTokens.set(code,token);
 coreLiveLoadingCode=code;
 state.selected[code].liveError=null;
 renderCoreLivePriceBar(code);
 ctrl.lookupProduct(barcode||code,code).then(res=>{
  if(coreLiveReqTokens.get(code)!==token)return;
  if(coreLiveLoadingCode===code)coreLiveLoadingCode='';
  if(historyReturnState||!state.selected?.[code])return;
  if(!res||res.status==='DUPLICATE_IGNORED'||res.status==='STALE_REJECTED'||res.status==='CANCELLED'||res.status==='DISABLED'){
   renderCoreLivePriceBar(code);
   return;
  }
  const ch=state.selected[code];
  if(res.ok&&res.status==='FOUND'&&res.product){
   const prod=res.product;
   const effSp=prod.effectiveSellingPrice||prod.sellingPrice;
   ch.liveSnapshot=buildLiveSnapshotFromProduct(prod);
   ch.liveError=null;
   ch.mrpOverride=prod.mrp||'';
   ch.spOverride=effSp;
   if(prod.productName)ch.name=prod.productName;
   if(editorCode===code){
    if($('editMrp'))$('editMrp').value=prod.mrp||'';
    if($('editSp'))$('editSp').value=effSp;
    if($('editName')&&document.activeElement!==$('editName'))$('editName').value=ch.name;
    refreshEditorOffer();
   }
   setMessage('scanResult',`LIVE — ${ch.name}${prod.mrp?' · MRP ₹'+prod.mrp:''} · SP ₹${effSp}`,'good');
   save().catch(()=>{});
  }else{
   ch.liveSnapshot=null;
   ch.liveError={status:res.status,errorCode:res.errorCode||res.status,message:res.message||'',connectionState:res.connectionState||'',atMs:Date.now()};
   setMessage('scanResult',getLiveErrorMessage(ch.liveError),'warn');
  }
  renderCoreLivePriceBar(code);
  renderRecent();
 });
}

function localIsoDate(tsOrIso){
 if(!tsOrIso)return '';
 const d=new Date(tsOrIso);
 if(Number.isNaN(d.getTime()))return '';
 return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}
function syncCoreHistoryUi(){
 document.querySelectorAll('input[name=coreHistPriceMode]').forEach(x=>x.checked=x.value===coreHistoryPriceMode);
 const note=$('coreHistPriceNote');
 if(note){
  if(coreHistoryPriceMode==='latest'){
   const latestMaster=historyReturnState?.master?.products;
   const codes=Object.keys(state.selected||{});
   const missing=codes.filter(c=>!latestMaster?.[c]).length;
   note.textContent=latestMaster
    ?(missing?`Refreshed from latest REG-STAT (${missing} missing product(s) kept on snapshot prices; archive unchanged).`:'Refreshed with latest REG-STAT prices (saved archive unchanged).')
    :'Latest REG-STAT not loaded on device — showing saved snapshot prices.';
  }else{
   note.textContent='Showing exact saved snapshot prices (saved archive unchanged).';
  }
 }
}
async function walkHistoryList(){const db=await openDb();try{return await new Promise((res,rej)=>{const r=db.transaction('data').objectStore('data').get('floorWalkHistory');r.onsuccess=()=>res(Array.isArray(r.result)?r.result:[]);r.onerror=()=>rej(r.error)})}finally{db.close()}}
async function persistWalkArchive(record){if(typeof window!=='undefined'&&window.__auremTutorialPracticeActive)return structuredClone(record);const db=await openDb();try{return await new Promise((res,rej)=>{const tx=db.transaction('data','readwrite'),store=tx.objectStore('data'),req=store.get('floorWalkHistory');let result;req.onsuccess=()=>{const all=Array.isArray(req.result)?req.result:[],ix=all.findIndex(x=>x.kind===record.kind&&x.sessionId===record.sessionId);if(ix>=0){if(all[ix].status==='saved'&&record.status==='completed'){all[ix]=record;store.put(all,'floorWalkHistory')}result=all[ix]}else{all.unshift(record);store.put(all,'floorWalkHistory');result=record}};req.onerror=()=>rej(req.error||Error('History archive read failed'));tx.oncomplete=()=>res(result);tx.onerror=()=>rej(tx.error||Error('History archive write failed'));tx.onabort=()=>rej(tx.error||Error('History archive was aborted'))})}finally{db.close()}}
function makeCoreArchive(status='completed'){const allEntries=Object.entries(state.selected||{});const scopedEntries=status==='completed'?partitionCoreWalk().completedEntries:allEntries;const codes=scopedEntries.map(([code])=>code);const products=Object.fromEntries(codes.map(code=>[code,selectedProduct(code)]).filter(([,p])=>!!p));const selected=Object.fromEntries(scopedEntries.map(([code,ch])=>[code,structuredClone(ch)]));const totalCopies=Object.values(selected).reduce((n,x)=>n+(Number(x.copies)||1),0);const at=new Date();return{kind:'CORE',status,sessionId:state.walkId||'CORE-'+at.getTime().toString(36),completedAt:status==='completed'?at.toISOString():null,localDateTime:at.toLocaleString('en-IN'),productCount:codes.length,totalCopies,selected,master:{products,lookups:{},productCount:codes.length},permanent:[...(state.permanent||[])],focus:[...(state.focus||[])],nonCoreFocus:[...(state.nonCoreFocus||[])],paperSelection:state.paperSelection||'ALL',printMode:state.paperSelection?state.printMode||'standard':'standard',saverMargin:state.saverMargin||0,stockFile:state.stockFile,eanFile:state.eanFile,importedAt:state.importedAt,totalScans:state.totalScans||0,duplicates:state.duplicates||0}}
async function archiveCoreWalk(status='completed'){const count=status==='completed'?partitionCoreWalk().completedCodes.size:Object.keys(state.selected||{}).length;if(!count)throw Error('There are no completed products to archive.');return persistWalkArchive(makeCoreArchive(status))}
function buildUpdatedCoreHistoryRecord(){
 const baseRec=historyViewRecord||{};
 const codes=Object.keys(state.selected||{});
 const products=Object.fromEntries(codes.map(code=>[code,selectedProduct(code)]).filter(([,p])=>!!p));
 const selected=structuredClone(state.selected||{});
 const totalCopies=Object.values(selected).reduce((n,x)=>n+(Number(x.copies)||1),0);
 return {
  ...structuredClone(baseRec),
  kind:'CORE',
  status:baseRec.status||'completed',
  sessionId:baseRec.sessionId||state.walkId||'CORE-'+Date.now().toString(36),
  productCount:codes.length,
  totalCopies,
  selected,
  master:{...(baseRec.master||{}),products,lookups:{},productCount:codes.length},
  permanent:[...(state.permanent||[])],
  focus:[...(state.focus||[])],
  nonCoreFocus:[...(state.nonCoreFocus||[])],
  paperSelection:state.paperSelection||'ALL',
  printMode:state.printMode||'standard',
  saverMargin:Number(state.saverMargin)||0,
  _historyIdx:historyViewIndex
 };
}
window.auremSaveHistoryWalkEdits=async(mode,updatedRecord)=>{
 if(!updatedRecord||!updatedRecord.kind)throw Error('No saved walk record to update.');
 const db=await openDb();
 try{
  const targetIdx=Number.isInteger(updatedRecord._historyIdx)?updatedRecord._historyIdx:-1;
  const cleanRec=structuredClone(updatedRecord);
  delete cleanRec._historyIdx;
  const now=new Date();
  return await new Promise((res,rej)=>{
   const tx=db.transaction('data','readwrite'),store=tx.objectStore('data'),req=store.get('floorWalkHistory');
   let savedOut=null;
   req.onsuccess=()=>{
    const all=Array.isArray(req.result)?req.result:[];
    if(mode==='copy'){
     const copy={
      ...cleanRec,
      sessionId:`${cleanRec.kind}-COPY-${now.getTime().toString(36)}`,
      completedAt:now.toISOString(),
      localDateTime:now.toLocaleString('en-IN'),
      editedAt:now.toISOString()
     };
     all.unshift(copy);
     store.put(all,'floorWalkHistory');
     savedOut={mode:'copy',record:copy,index:0};
    }else{
     let ix=all.findIndex(x=>x.kind===cleanRec.kind&&x.sessionId===cleanRec.sessionId);
     if(ix<0&&targetIdx>=0&&targetIdx<all.length&&all[targetIdx]?.kind===cleanRec.kind)ix=targetIdx;
     const next={...cleanRec,editedAt:now.toISOString()};
     if(ix>=0){all[ix]=next;}else{all.unshift(next);ix=0;}
     store.put(all,'floorWalkHistory');
     savedOut={mode:'update',record:next,index:ix};
    }
   };
   req.onerror=()=>rej(req.error||Error('History read failed'));
   tx.oncomplete=()=>res(savedOut);
   tx.onerror=()=>rej(tx.error||Error('History save failed'));
   tx.onabort=()=>rej(tx.error||Error('History save aborted'));
  });
 }finally{db.close()}
};
let historyCurrentFilter='all';
async function updateHistoryCountsBanner(){
 try{
  const walks=await walkHistoryList();
  const total=(walks?.length||0)+(state.printHistory?.length||0)+(window.auremNonCorePrintHistoryCount?.()||0);
  if($('historyTotalBadge'))$('historyTotalBadge').textContent=String(total);
  if($('historyTotalSummary'))$('historyTotalSummary').textContent=`${walks.length} walks · ${(state.printHistory?.length||0)+(window.auremNonCorePrintHistoryCount?.()||0)} print jobs`;
 }catch(_){}
}
function setHistoryDrawerOpen(open){
 historyDrawerOpen=!!open;
 $('historyDrawer')?.classList.toggle('hidden',!historyDrawerOpen);
 const btn=$('toggleHistoryViewBtn');
 if(btn){
  btn.setAttribute('aria-expanded',historyDrawerOpen?'true':'false');
  btn.innerHTML=historyDrawerOpen?'Hide History':`View History (<span id="historyTotalBadge">${escape($('historyTotalBadge')?.textContent||'0')}</span>)`;
 }
 if(historyDrawerOpen){renderWalkHistory();}
 else{updateHistoryCountsBanner();}
}
function syncHistorySections(filter){
 const walksCard=$('historyWalksCard'),corePrintCard=$('historyCorePrintCard'),ncPrintCard=$('historyNonCorePrintCard');
 if(walksCard)walksCard.classList.toggle('hidden',filter==='CORE_PRINT'||filter==='NONCORE_PRINT');
 if(corePrintCard)corePrintCard.classList.toggle('hidden',filter==='CORE'||filter==='NONCORE'||filter==='NONCORE_PRINT');
 if(ncPrintCard)ncPrintCard.classList.toggle('hidden',filter==='CORE'||filter==='NONCORE'||filter==='CORE_PRINT');
}
async function renderWalkHistory(filter=historyCurrentFilter){historyCurrentFilter=filter;updateHistoryCountsBanner();if(!historyDrawerOpen)return;syncHistorySections(filter);renderPrintHistory();window.auremRenderNonCoreHistory?.();const root=$('floorWalkHistoryList');if(!root)return;if(filter==='CORE_PRINT'||filter==='NONCORE_PRINT'){document.querySelectorAll('[data-history-filter]').forEach(b=>b.classList.toggle('active',b.dataset.historyFilter===filter));return;}root.innerHTML='<p class="quiet">Loading saved floor walks…</p>';try{const allItems=await walkHistoryList();const filtered=allItems.filter(x=>{const catOk=filter==='all'||String(x.kind).toUpperCase()===filter.toUpperCase();const dateOk=!historyDateFilterVal||localIsoDate(x.completedAt||x.importedAt)===historyDateFilterVal;return catOk&&dateOk;});$('floorHistoryCount').textContent=`${filtered.length} of ${allItems.length} saved`;document.querySelectorAll('[data-history-filter]').forEach(b=>b.classList.toggle('active',b.dataset.historyFilter===filter));root.innerHTML=filtered.length?filtered.map((x)=>{const origIdx=allItems.indexOf(x);const when=x.localDateTime||(x.completedAt?new Date(x.completedAt).toLocaleString('en-IN'):'Saved walk'),label=x.status==='completed'?'Completed':'Saved',kind=x.kind==='NONCORE'?'NON-CORE':'CORE';return`<article class="history-session"><div class="section-title"><strong>${kind} · ${label}</strong><span class="tag">${escape(when)}</span></div><div class="subline">${Number(x.productCount)||Object.keys(x.selected||{}).length||0} products · ${Number(x.totalCopies)||0} copies</div><div class="action-grid"><button class="action ghost compact-action" data-open-floor-history="${origIdx}">Open Saved Walk</button><button class="action ghost compact-action danger-text" data-delete-floor-history="${origIdx}">Delete</button></div></article>`}).join(''):`<p class="quiet">No ${filter==='all'?'':filter+' '}floor walks match.</p>`}catch(e){root.innerHTML='<p class="notice error">History could not be read: '+escape(e.message)+'</p>'}}
async function deleteFloorHistory(index){if(!confirm('Delete this saved floor walk from HISTORY? Saved product names, EAN aliases, and stock datasets will remain.'))return;const db=await openDb();try{const all=await walkHistoryList();if(index>=0&&index<all.length){all.splice(index,1);await new Promise((res,rej)=>{const tx=db.transaction('data','readwrite');tx.objectStore('data').put(all,'floorWalkHistory');tx.oncomplete=res;tx.onerror=()=>rej(tx.error)});toast('Floor walk removed from history.');renderWalkHistory();}}catch(e){toast('Could not delete history: '+e.message)}finally{db.close()}}
async function openFloorHistory(index){const items=await walkHistoryList(),record=items[index];if(!record)return toast('Saved floor walk not found.');if(historyReturnState)return toast('Close the current saved walk first.');historyReturnState=structuredClone(state);historyReturnMode=record.kind==='NONCORE'?'noncore':'core';historyViewRecord=record;historyViewIndex=index;if(record.kind==='NONCORE'){state={...clean(),master:record.master,selected:{},walkId:record.sessionId,walkStatus:'finished',nonCoreFocus:record.nonCoreFocus||[],focus:record.focus||[],permanent:record.permanent||[],paperSelection:record.paperSelection||'ALL',printMode:record.printMode||'standard'};window.auremOpenNonCoreHistory?.(record,index);setAppMode('noncore');return;}const normalizedSelected={};for(const [code,rawChoice]of Object.entries(record.selected||{})){const snapProd=record.master?.products?.[code];normalizedSelected[code]={size:'1/8',style20:getDefaultStyle20(),copies:1,qty:'',unit:'',mrpOverride:'',spOverride:'',manualFormat:'',...rawChoice,name:String(rawChoice?.name||snapProd?.name||code).trim(),copies:Math.max(1,Math.min(300,Number(rawChoice?.copies)||1))};}coreHistoryPriceMode='snapshot';coreHistorySelectedCodes=new Set(Object.keys(normalizedSelected));coreBoardsListOpen=false;state={...clean(),...record,selected:normalizedSelected,walkStatus:'finished'};setAppMode('core');selectTab('boards');$('historyViewBanner')?.classList.remove('hidden');$('historyViewLabel').textContent=record.localDateTime?`Saved CORE walk · ${record.localDateTime}`:'Saved CORE walk';syncCoreHistoryUi();renderBoards()}
function closeFloorHistory(){if(!historyReturnState)return;state=historyReturnState;historyReturnState=null;historyViewRecord=null;historyViewIndex=-1;coreHistorySelectedCodes.clear();coreHistoryPriceMode='snapshot';coreBoardsListOpen=false;if(historyReturnMode==='noncore')window.auremRestoreNonCoreHistory?.();$('historyViewBanner')?.classList.add('hidden');setAppMode('core');selectTab('scan');render()}
window.auremClearHistoryReturnStateOnly=()=>{historyReturnState=null;historyReturnMode='core';historyViewRecord=null;historyViewIndex=-1;$('historyViewBanner')?.classList.add('hidden');};
window.auremPersistWalkArchive=persistWalkArchive;window.auremRefreshWalkHistory=renderWalkHistory;window.auremCloseFloorHistory=closeFloorHistory;window.auremDeleteFloorHistory=deleteFloorHistory;window.auremUpdateHistoryCounts=updateHistoryCountsBanner;
export function attachAutoUppercase(el){
 if(!el||el.dataset.autoUpperBound==='1')return;
 el.dataset.autoUpperBound='1';
 el.style.textTransform='uppercase';
 el.setAttribute('autocapitalize','characters');
 let isComposing=false,deferTimer=0;
 const syncUpper=(force=false)=>{
  if(isComposing&&!force)return;
  const val=String(el.value??'');
  const upper=val.toUpperCase();
  if(val===upper)return;
  const start=el.selectionStart,end=el.selectionEnd;
  el.value=upper;
  if(start!==null&&end!==null&&document.activeElement===el){
   const s=Math.max(0,Math.min(start,upper.length));
   const n=Math.max(s,Math.min(end,upper.length));
   try{el.setSelectionRange(s,n)}catch(_){}
  }
 };
 const scheduleUpper=()=>{clearTimeout(deferTimer);deferTimer=setTimeout(()=>syncUpper(false),0);};
 el.addEventListener('compositionstart',()=>{isComposing=true;clearTimeout(deferTimer);});
 el.addEventListener('compositionend',()=>{isComposing=false;scheduleUpper();});
 el.addEventListener('input',e=>{
  if(isComposing||e?.isComposing||String(e?.inputType||'').includes('Composition'))return;
  if(typeof navigator!=='undefined'&&/Android/i.test(navigator.userAgent)){scheduleUpper();return;}
  syncUpper(false);
 });
 el.addEventListener('blur',()=>{isComposing=false;clearTimeout(deferTimer);syncUpper(true);});
 el.addEventListener('change',()=>{isComposing=false;clearTimeout(deferTimer);syncUpper(true);});
 el.addEventListener('paste',scheduleUpper);
}

const escape=s=>String(s??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));

async function blobToBase64(blob){
 if(typeof FileReader!=='undefined'){
  try{
   return await new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>{
     const res=String(reader.result||'');
     const comma=res.indexOf(',');
     resolve(comma>=0?res.slice(comma+1):res);
    };
    reader.onerror=()=>reject(reader.error||Error('FileReader failed'));
    reader.readAsDataURL(blob);
   });
  }catch(_){}
 }
 const buf=await blob.arrayBuffer(),bytes=new Uint8Array(buf),chunk=0x8000;
 let bin='';
 for(let i=0;i<bytes.length;i+=chunk)bin+=String.fromCharCode.apply(null,bytes.subarray(i,Math.min(i+chunk,bytes.length)));
 return btoa(bin);
}

let sharedScannerStream=null,sharedBarcodeActive=false,sharedOcrBusy=false,scannerMode='barcode',scannerCallback=null,scannerLoopTimer=0,ocrSamples=[],manualEntryAvailableAt=0,scannerCandidateFromManual=false,lastConfirmedScanWasManual=false;
window.onAuremOcrResult=(id,text)=>{const pending=window._auremOcrPending;if(!pending||pending.id!==id)return;pending.resolve(String(text||''));window._auremOcrPending=null};
function scannerStatus(text){const el=$('sharedScannerStatus');if(el)el.textContent=text}
function showScannerCandidate(number='',uncertain=false,note=''){const panel=$('scannerCandidate');panel?.classList.remove('hidden');$('scannerCandidateInput').value=number;$('scannerCandidateUncertainty').textContent=uncertain?'Review carefully: recognition is uncertain. Edit or retake before lookup.':note;$('scannerCandidateInput').readOnly=true;$('scannerEditNumber').textContent='Edit Number';$('scannerCandidateInput').focus({preventScroll:true})}
function hideScannerCandidate(){ $('scannerCandidate')?.classList.add('hidden');$('scannerCandidateInput').value='';$('scannerCandidateInput').readOnly=true;$('scannerEditNumber').textContent='Edit Number';scannerCandidateFromManual=false}
function ean13Valid(s){if(!/^\d{13}$/.test(s))return false;let sum=0;for(let i=0;i<12;i++)sum+=Number(s[i])*(i%2?3:1);return(10-sum%10)%10===Number(s[12])}
function closeSharedScanner(){sharedBarcodeActive=false;sharedOcrBusy=false;clearTimeout(scannerLoopTimer);scannerLoopTimer=0;if(sharedScannerStream){sharedScannerStream.getTracks().forEach(t=>t.stop());sharedScannerStream=null}const v=$('sharedScannerVideo');if(v){v.pause();v.srcObject=null}const d=$('sharedScannerDialog');if(d?.open)d.close();hideScannerCandidate();cameraActive=false;if($('cameraBtn'))$('cameraBtn').textContent='Scan';if($('nScanCamera'))$('nScanCamera').textContent='Scan';if(typeof maybeAutoPresentUpdateModal==='function')maybeAutoPresentUpdateModal();}
async function openSharedCamera(defaultMode='barcode',callback=()=>{}){if(sharedScannerStream){closeSharedScanner();return}if(!navigator.mediaDevices?.getUserMedia)throw Error('Camera permission or secure camera access is unavailable.');const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}}});sharedScannerStream=stream;scannerCallback=callback;scannerMode=defaultMode;ocrSamples=[];scannerCandidateFromManual=false;lastConfirmedScanWasManual=false;const d=$('sharedScannerDialog'),v=$('sharedScannerVideo');if(d&&!d.open)d.showModal();v.srcObject=stream;await v.play();$('scannerModeBarcode').classList.toggle('active',scannerMode==='barcode');$('scannerModeNumbers').classList.toggle('active',scannerMode==='numbers');$('scannerModeHint').textContent=scannerMode==='barcode'?'Scan (Barcode)':'Scan (Numbers)';$('scannerManual').classList.add('hidden');hideScannerCandidate();runScannerMode();return v}
window.auremStopScanner=closeSharedScanner;window.auremScannerActive=()=>!!sharedScannerStream;
function runScannerMode(){$('scannerModeBarcode').classList.toggle('active',scannerMode==='barcode');$('scannerModeNumbers').classList.toggle('active',scannerMode==='numbers');$('scannerModeHint').textContent=scannerMode==='barcode'?'Scan (Barcode)':'Scan (Numbers) · Experimental, on-device recognition';clearTimeout(scannerLoopTimer);sharedBarcodeActive=scannerMode==='barcode';scannerCandidateFromManual=false;lastConfirmedScanWasManual=false;if(scannerMode==='barcode'){hideScannerCandidate();scannerStatus('Looking for barcode…');runBarcodeLoop()}else{sharedBarcodeActive=false;scannerStatus('Looking for barcode…');ocrSamples=[];manualEntryAvailableAt=Date.now()+9000;runNumbersLoop()}}
async function runBarcodeLoop(){if(!sharedScannerStream||scannerMode!=='barcode')return;if(!('BarcodeDetector'in window)){scannerStatus('Barcode decoder is unavailable. Choose Scan (Numbers) or enter the code manually.');$('scannerManual').classList.remove('hidden');return}try{const formats=(await BarcodeDetector.getSupportedFormats()).filter(x=>['ean_13','ean_8','upc_a','upc_e','code_128','code_39','itf'].includes(x));if(!formats.length)throw Error('No supported linear barcode types.');const detector=new BarcodeDetector({formats}),v=$('sharedScannerVideo');let busy=false;const tick=async()=>{if(!sharedScannerStream||scannerMode!=='barcode'||busy)return;try{if(v.readyState>=2){busy=true;const hits=await detector.detect(v);if(hits.length){const value=String(hits[0].rawValue||'');lastConfirmedScanWasManual=false;closeSharedScanner();scannerCallback?.(value);return}}}catch(e){scannerStatus('Looking for barcode… '+e.message)}finally{busy=false}if(sharedScannerStream&&scannerMode==='barcode')scannerLoopTimer=setTimeout(tick,220)};tick()}catch(e){scannerStatus('Barcode scanning unavailable: '+e.message);$('scannerManual').classList.remove('hidden')}}
async function readLocalizedOcrFrame(video){if(!window.AUREMNative?.recognizeDigits)throw Error('On-device OCR is unavailable in this Android build.');const c=document.createElement('canvas');c.width=video.videoWidth;c.height=video.videoHeight;if(!c.width||!c.height)return'';c.getContext('2d').drawImage(video,0,0);const b64=c.toDataURL('image/jpeg',.88).split(',')[1],id='ocr-'+Date.now()+'-'+Math.random().toString(36).slice(2,7);return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{if(window._auremOcrPending?.id===id)window._auremOcrPending=null;reject(Error('OCR took too long.'))},12000);window._auremOcrPending={id,resolve:t=>{clearTimeout(timer);resolve(t)}};window.AUREMNative.recognizeDigits(b64,id)})}
async function runNumbersLoop(){if(!sharedScannerStream||scannerMode!=='numbers'||sharedOcrBusy)return;sharedOcrBusy=true;try{const raw=await readLocalizedOcrFrame($('sharedScannerVideo')),uncertain=raw.includes('UNSURE'),digits=[...new Set((raw.replace(/UNSURE/g,'').match(/\d{5,18}/g)||[]))];ocrSamples.push({digits,uncertain});if(ocrSamples.length>4)ocrSamples.shift();const all=ocrSamples.flatMap(x=>x.digits),stable=[...new Set(all)].map(n=>({n,count:all.filter(x=>x===n).length,good:ocrSamples.filter(x=>!x.uncertain&&x.digits.includes(n)).length})).sort((a,b)=>b.good-a.good||b.count-a.count||b.n.length-a.n.length)[0];if(stable&&stable.count>=2&&stable.good>=2){const bad13=stable.n.length===13&&!ean13Valid(stable.n),uncertainRead=bad13||ocrSamples.slice(-2).some(x=>x.uncertain);scannerCandidateFromManual=false;showScannerCandidate(stable.n,uncertainRead,bad13?'EAN-13 checksum does not match; no digit was changed. Retake or edit the complete printed number.':stable.n.length===12?'12 digits detected. If the label is EAN-13, check for a separately printed leading digit.':'Digits detected near a linear barcode.');scannerStatus('Digits are stable. Confirm or edit the printed number.');return}scannerStatus(uncertain?'Looking for barcode… hold the barcode in view.':'Looking for barcode…');if(Date.now()>manualEntryAvailableAt)$('scannerManual').classList.remove('hidden')}catch(e){scannerStatus('Looking for barcode… '+e.message);if(Date.now()>manualEntryAvailableAt)$('scannerManual').classList.remove('hidden')}finally{sharedOcrBusy=false}if(sharedScannerStream&&scannerMode==='numbers'&&$('scannerCandidate').classList.contains('hidden'))scannerLoopTimer=setTimeout(runNumbersLoop,850)}
window.auremOpenScanner=async(callback,mode='barcode')=>{try{await openSharedCamera(mode,callback)}catch(e){closeSharedScanner();throw e}};window.auremStartBarcodeScan=callback=>window.auremOpenScanner(callback,'barcode');window.auremScanNumbers=callback=>window.auremOpenScanner(callback,'numbers');
function confirmScannerCandidate(){const value=$('scannerCandidateInput').value.trim();if(!/^\d{5,18}$/.test(value)){scannerStatus('Enter 5–18 digits, or retake the scan.');return}const wasManual=!!scannerCandidateFromManual;lastConfirmedScanWasManual=wasManual;const cb=scannerCallback;closeSharedScanner();try{cb?.(value)}finally{lastConfirmedScanWasManual=false}}
function chooseScannerManual(){showScannerCandidate('',true,'Manual entry. Type the complete printed barcode or Bansal CODE; nothing is guessed.');scannerCandidateFromManual=true;$('scannerCandidateInput').readOnly=false;$('scannerCandidateInput').focus()}
function resetScannerNumbers(){hideScannerCandidate();ocrSamples=[];$('scannerManual').classList.remove('hidden');scannerStatus('Looking for barcode…')}
$('scannerModeBarcode')?.addEventListener('click',()=>{scannerMode='barcode';runScannerMode()});$('scannerModeNumbers')?.addEventListener('click',()=>{scannerMode='numbers';runScannerMode()});$('sharedScannerClose')?.addEventListener('click',closeSharedScanner);$('scannerCandidateConfirm')?.addEventListener('click',confirmScannerCandidate);$('scannerCandidateRetake')?.addEventListener('click',resetScannerNumbers);$('scannerEditNumber')?.addEventListener('click',()=>{const input=$('scannerCandidateInput');input.readOnly=false;input.focus();$('scannerEditNumber').textContent='Editing number'});$('scannerManual')?.addEventListener('click',chooseScannerManual);$('sharedScannerDialog')?.addEventListener('cancel',closeSharedScanner);
async function startCoreOcr(){if(!ready())return toast('Import stock first.');window.auremOpenScanner(value=>findScan(value,true),'numbers')}
const ready=()=>Boolean(state.master?.productCount)||Object.keys(state.master?.products||{}).length>0;

const humanDate=v=>v?new Date(v).toLocaleString('en-IN'):'not loaded';

function setMessage(id,msg,type=''){const e=$(id);e.textContent=msg;e.className='notice '+type;}

function toast(msg){const el=$('toast');el.textContent=msg;el.classList.add('show');clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.classList.remove('show'),3700)}

function openDb(){return new Promise((res,rej)=>{const req=indexedDB.open('AUREM_Offline_Data',1);req.onupgradeneeded=()=>req.result.createObjectStore('data');req.onerror=()=>rej(req.error);req.onsuccess=()=>res(req.result)})}

async function loadStored(){
 const db=await openDb();
 try{return await new Promise((res,rej)=>{let session=null,master=null,history=null,library=null;const tx=db.transaction('data'),store=tx.objectStore('data');
  store.get('session').onsuccess=e=>session=e.target.result;store.get('master').onsuccess=e=>master=e.target.result;store.get('printHistory').onsuccess=e=>history=e.target.result;store.get('eanLibrary').onsuccess=e=>library=e.target.result;
  tx.oncomplete=()=>res(session?{...session,master:master||session.master,printHistory:history||session.printHistory||[],eanLibrary:library}:master||library?{master,eanLibrary:library,printHistory:history||[]}:null);tx.onerror=()=>rej(tx.error);tx.onabort=()=>rej(tx.error||Error('Offline storage read was aborted'))
 })}finally{db.close()}
}
async function persistImportedState({writeMaster=true,writeLibrary=true}={}){if(!saveOK)throw Error('Offline browser storage is unavailable.');const session=structuredClone({...state,master:null,printHistory:[]}),master=writeMaster&&state.master?structuredClone(state.master):null,library=writeLibrary?structuredClone(eanLibrary):null;dbWrite=dbWrite.catch(()=>{}).then(async()=>{const db=await openDb();try{await new Promise((res,rej)=>{const tx=db.transaction('data','readwrite'),store=tx.objectStore('data');store.put(session,'session');if(master)store.put(master,'master');if(library)store.put(library,'eanLibrary');tx.oncomplete=res;tx.onerror=()=>rej(tx.error||Error('Imported data transaction failed'));tx.onabort=()=>rej(tx.error||Error('Imported data transaction aborted'))})}finally{db.close()}});return dbWrite}
function save(withMaster=false){if(typeof window!=='undefined'&&window.__auremTutorialPracticeActive)return Promise.resolve();if(!saveOK)return Promise.reject(Error('Offline browser storage is unavailable'));

 const session=structuredClone({...state,master:null,printHistory:[]}),master=withMaster?structuredClone(state.master):null;

 dbWrite=dbWrite.catch(()=>{}).then(async()=>{const db=await openDb();try{await new Promise((res,rej)=>{const tx=db.transaction('data','readwrite');tx.objectStore('data').put(session,'session');if(withMaster)tx.objectStore('data').put(master,'master');tx.oncomplete=res;tx.onerror=()=>rej(tx.error)})}finally{db.close()}});

 return dbWrite;

}

async function persistLibraryAndMaster(){const master=structuredClone(state.master),library=structuredClone(eanLibrary),session=structuredClone({...state,master:null,printHistory:[]});dbWrite=dbWrite.catch(()=>{}).then(async()=>{const db=await openDb();try{await new Promise((res,rej)=>{const tx=db.transaction('data','readwrite'),store=tx.objectStore('data');store.put(master,'master');store.put(library,'eanLibrary');store.put(session,'session');tx.oncomplete=res;tx.onerror=()=>rej(tx.error);tx.onabort=()=>rej(tx.error||Error('EAN Library save aborted'))})}finally{db.close()}});return dbWrite}
async function persistRegRemoval(){const session=structuredClone({...state,master:null,printHistory:[]});dbWrite=dbWrite.catch(()=>{}).then(async()=>{const db=await openDb();try{await new Promise((res,rej)=>{const tx=db.transaction('data','readwrite'),store=tx.objectStore('data');store.put(session,'session');store.delete('master');tx.oncomplete=res;tx.onerror=()=>rej(tx.error);tx.onabort=()=>rej(tx.error||Error('REG-STAT removal was aborted'))})}finally{db.close()}});return dbWrite}


// Store history under its own IndexedDB key so daily scan autosaves stay fast.

function saveHistory(){if(typeof window!=='undefined'&&window.__auremTutorialPracticeActive)return Promise.resolve();if(!saveOK)return Promise.reject(Error('Offline browser storage is unavailable'));

 const history=structuredClone(state.printHistory||[]);

 dbWrite=dbWrite.catch(()=>{}).then(async()=>{const db=await openDb();try{await new Promise((res,rej)=>{const tx=db.transaction('data','readwrite');tx.objectStore('data').put(history,'printHistory');tx.oncomplete=res;tx.onerror=()=>rej(tx.error)})}finally{db.close()}});

 return dbWrite;

}
async function readFocusTransitionStore(){
 if(!saveOK)return{snapshots:{core:null,noncore:null},transitions:{core:null,noncore:null,history:[]}};
 const db=await openDb();
 try{
  return await new Promise((resolve,reject)=>{
   const tx=db.transaction('data','readonly'),store=tx.objectStore('data');
   const out={snapshots:{core:null,noncore:null},transitions:{core:null,noncore:null,history:[]}};
   const r1=store.get(FOCUS_STORAGE_KEYS.snapshots),r2=store.get(FOCUS_STORAGE_KEYS.transitions);
   r1.onsuccess=()=>{if(r1.result&&typeof r1.result==='object')out.snapshots={core:r1.result.core||null,noncore:r1.result.noncore||null};};
   r2.onsuccess=()=>{if(r2.result&&typeof r2.result==='object')out.transitions={core:r2.result.core||null,noncore:r2.result.noncore||null,history:Array.isArray(r2.result.history)?r2.result.history:[]};};
   tx.oncomplete=()=>resolve(out);
   tx.onerror=()=>reject(tx.error||Error('Could not read FOCUS snapshots'));
  });
 }finally{db.close();}
}
async function writeFocusTransitionStore({snapshots,transitions,permanent=undefined}){
 if(!saveOK)return;
 const sClone=structuredClone(snapshots),tClone=structuredClone(transitions),pClone=permanent!==undefined?structuredClone(permanent):undefined;
 dbWrite=dbWrite.catch(()=>{}).then(async()=>{const db=await openDb();try{await new Promise((res,rej)=>{const tx=db.transaction('data','readwrite'),store=tx.objectStore('data');store.put(sClone,FOCUS_STORAGE_KEYS.snapshots);store.put(tClone,FOCUS_STORAGE_KEYS.transitions);if(pClone!==undefined)store.put(pClone,PERMANENT_STORAGE_KEY);tx.oncomplete=res;tx.onerror=()=>rej(tx.error||Error('Could not save FOCUS transitions'));})}finally{db.close()}});
 return dbWrite;
}

function importYield(){return new Promise(resolve=>setTimeout(resolve,0))}
function setImportProgress(value,label,kind=''){$('importProgress').value=Math.max(0,Math.min(100,value));$('importProgressText').textContent=label;$('importProgressText').className='mini'+(kind?' '+kind:'')}
function textDelimiter(text,fileName){if(/\.tsv$/i.test(fileName))return'\t';if(/\.csv$/i.test(fileName))return',';let bestTab=0,bestComma=0;for(const line of text.slice(0,2000000).split(/\r?\n/).slice(0,3000)){let tabs=0,commas=0;for(const ch of line){if(ch==='\t')tabs++;else if(ch===',')commas++;}bestTab=Math.max(bestTab,tabs);bestComma=Math.max(bestComma,commas);}return bestTab>bestComma?'\t':','}
function readImportBytes(blob,fileName){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error(`Android could not read ${fileName} (${reader.error?.name||'FileReader error'}). Check the file is available in Downloads and try again.`));reader.onabort=()=>reject(Error(`Reading ${fileName} was cancelled.`));try{reader.readAsArrayBuffer(blob)}catch(e){reject(Error(`Android could not open ${fileName}: ${e?.message||'file access failed'}`))}})}
async function decodeImportText(f,fileName,encoding,onProgress){const decoder=new TextDecoder(encoding,{fatal:true}),chunkSize=1024*1024;let content='';for(let offset=0;offset<f.size;offset+=chunkSize){const end=Math.min(f.size,offset+chunkSize),chunk=new Uint8Array(await readImportBytes(f.slice(offset,end),fileName));content+=decoder.decode(chunk,{stream:end<f.size});onProgress(end/f.size);await importYield();}return content+decoder.decode()}
async function fileSheets(f,onProgress=()=>{}){if(!f)throw Error('Choose a file.');const fileName=f.name||'selected file',nameExt=(fileName.match(/\.[^.]+$/)||[''])[0].toLowerCase(),mime=String(f.type||'').split(';')[0].trim().toLowerCase();if(nameExt==='.xlsx'||mime==='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'){onProgress(0);const workbookFile={name:fileName,arrayBuffer:()=>readImportBytes(f,fileName)};const sheets=await parseXlsxAll(workbookFile);onProgress(1);return sheets.map(sheet=>({...sheet,format:'XLSX'}));}if(nameExt==='.xls')throw Error(`Legacy .xls workbook ${fileName} cannot be read offline. Save it as CSV or XLSX and select the converted file.`);const textMimes=['text/csv','application/csv','text/plain','application/vnd.ms-excel','application/octet-stream'];if(!['.csv','.tsv','.txt'].includes(nameExt)&&!textMimes.includes(mime))throw Error(`Unsupported file ${fileName} (type ${mime||'unknown'}). Select a CSV, TSV, TXT, or XLSX file.`);if(!f.size)throw Error(`${fileName} is empty.`);const effectiveExt=['.csv','.tsv','.txt'].includes(nameExt)?nameExt:(mime==='text/csv'||mime==='application/csv'?'.csv':'.txt');const sample=new Uint8Array(await readImportBytes(f.slice(0,Math.min(65536,f.size)),fileName));let encoding=detectTextEncoding(sample),content='';try{content=await decodeImportText(f,fileName,encoding,onProgress)}catch(e){if(e?.message?.startsWith('Android could not')||e?.message?.startsWith('Reading '))throw e;if(encoding!=='utf-8')throw Error(`${fileName} could not be decoded as ${encoding}. Check that the file is complete and try again.`);try{encoding='windows-1252';content=await decodeImportText(f,fileName,encoding,onProgress)}catch(fallbackError){if(fallbackError?.message?.startsWith('Android could not')||fallbackError?.message?.startsWith('Reading '))throw fallbackError;throw Error(`${fileName} could not be decoded as UTF-8 or Windows-1252. Check the file encoding and try again.`)}}if(!content.trim())throw Error(`${fileName} contains no readable text.`);const delimiter=textDelimiter(content,effectiveExt),rows=parseDelimited(content,delimiter);if(!rows.length)throw Error(`${fileName} contains no readable rows.`);return[{name:fileName,rows,encoding,delimiter,format:effectiveExt.slice(1).toUpperCase()}];}

const IMPORT_INPUT_IDS=['regFile','eanFile','monthlyFile','focusFile','permanentFile','nonCoreFocusFile'];
const rejectedImportNames={};
function loadedFileNameForInput(id){
 if(id==='regFile')return ready()?(state.stockFile||''):'';
 if(id==='eanFile')return eanLibrary?.sourceFile||state.eanFile||'';
 if(id==='monthlyFile')return state.monthlyFile||'';
 if(id==='nonCoreFocusFile')return state.nonCoreFocusFile||'';
 return '';
}
function updateSelectedFileName(id){
 const input=$(id),label=$(id+'Name');if(!label)return;
 const picked=input?.files?.[0]?.name||'';
 if(picked){delete rejectedImportNames[id];label.textContent=picked;label.className='file-name is-selected';return;}
 const failed=rejectedImportNames[id]||'';
 const loaded=loadedFileNameForInput(id);
 if(failed){label.textContent=loaded?`Rejected: ${failed}`:`Rejected: ${failed}`;label.className='file-name is-error';return;}
 if(loaded){label.textContent=loaded;label.className='file-name is-loaded';return;}
 label.textContent='Not loaded';label.className='file-name';
}
function syncImportFileLabels(){for(const id of IMPORT_INPUT_IDS)updateSelectedFileName(id);}
function clearSelectedImportInputs(){for(const id of IMPORT_INPUT_IDS){delete rejectedImportNames[id];const el=$(id);if(el)el.value='';updateSelectedFileName(id);}}
async function importReports(){
 const reg=$('regFile').files[0],ean=$('eanFile').files[0],month=$('monthlyFile').files[0],f=$('focusFile').files[0],p=$('permanentFile').files[0],ncFocus=$('nonCoreFocusFile').files[0];
 if(!reg&&!ean&&!month&&!f&&!p&&!ncFocus)return setMessage('importInfo','Choose at least one dataset file to import or update.','warn');
 if(month&&(f||p))return setMessage('importInfo','Choose either one combined monthly workbook OR two separate lists.','error');
 if((f&&!p)||(p&&!f))return setMessage('importInfo','Please select BOTH separate Focus and Permanent files.','error');
 if(reg&&(Object.keys(state.selected||{}).length||Object.keys(state.issues||{}).length)&&!confirm('Replacing REG-STAT starts a fresh floor walk. Corrected names, EAN aliases, audit records and completed History are preserved. Continue?'))return;
 const pickedById={};if(reg)pickedById.regFile=reg.name;if(ean)pickedById.eanFile=ean.name;if(month)pickedById.monthlyFile=month.name;if(f)pickedById.focusFile=f.name;if(p)pickedById.permanentFile=p.name;if(ncFocus)pickedById.nonCoreFocusFile=ncFocus.name;
 const button=$('importBoth'),tasks=[...(reg?[['REG-STAT',reg]]:[]),...(ean?[['ITEM_EANS',ean]]:[]),...(month?[['Monthly workbook',month]]:[]),...(f?[['Focus list',f],['Permanent list',p]]:[]),...(ncFocus?[['NON-CORE Focus list',ncFocus]]:[])],totalBytes=tasks.reduce((n,[,file])=>n+Math.max(1,file.size||0),0);let completedBytes=0;button.disabled=true;button.textContent='Reading files…';$('importProgress').value=0;setImportProgress(0,'Reading selected file(s)…');
 const read=async(label,file)=>{setImportProgress(totalBytes?70*completedBytes/totalBytes:0,'Reading '+label+': '+file.name);await importYield();const result=await fileSheets(file,fraction=>setImportProgress(totalBytes?70*(completedBytes+Math.max(1,file.size||0)*fraction)/totalBytes:0,'Reading '+label+': '+file.name));completedBytes+=Math.max(1,file.size||0);return result};
 const before=structuredClone(state),oldLibrary=structuredClone(eanLibrary);
 try{
  let stockSheets=null,eanSheets=null,monthlySheets=null,focusSheets=null,permanentSheets=null,nonCoreSheets=null;
  for(const [label,file]of tasks){const result=await read(label,file);if(file===reg)stockSheets=result;else if(file===ean)eanSheets=result;else if(file===month)monthlySheets=result;else if(file===f)focusSheets=result;else if(file===p)permanentSheets=result;else if(file===ncFocus)nonCoreSheets=result}
  setImportProgress(76,'Validating dataset(s)…');await importYield();
  const applied=applyPartialDatasets(before,oldLibrary,{
   reg:stockSheets?{sheets:stockSheets,fileName:reg.name}:null,
   ean:eanSheets?{sheets:eanSheets,fileName:ean.name}:null,
   monthly:(monthlySheets||(focusSheets&&permanentSheets))?{workbookSheets:monthlySheets,focusSheets,permanentSheets,fileName:month?.name||((f?.name||'Focus')+' + '+(p?.name||'Permanent'))}:null,
   nonCoreFocus:nonCoreSheets?{sheets:nonCoreSheets,fileName:ncFocus.name}:null
  });
  state=applied.state;
  eanLibrary=applied.eanLibrary;
  setImportProgress(92,'Saving locally…');await importYield();
  await persistImportedState({writeMaster:!!(reg||(ean&&state.master)),writeLibrary:!!(reg||ean)});
  logEvent('INFO','import','datasets_persisted',{result:'ok',detail:`stock=${Object.keys(state.master?.products||{}).length} ean=${Object.keys(eanLibrary||{}).length} focus=${(state.focus||[]).length} ncFocus=${(state.nonCoreFocus||[]).length} perm=${(state.permanent||[]).length}`});
  if(month||(f&&p)||ncFocus){
   try{
    const nowIso=new Date(Date.now()).toISOString();
    const storeData=await readFocusTransitionStore();
    const nextSnapshots={...storeData.snapshots};
    const nextTransitions={...storeData.transitions,history:[...(storeData.transitions.history||[])]};
    const pushHistory=prevTr=>{if(prevTr&&prevTr.hasPrevious)nextTransitions.history.unshift({...prevTr,savedAt:nowIso});if(nextTransitions.history.length>12)nextTransitions.history=nextTransitions.history.slice(0,12);};
    let nextPermanent=undefined;
    if(month||(f&&p)){
     const coreSheets=monthlySheets||focusSheets||[];
     const coreName=month?.name||f?.name||'CORE FOCUS';
     const nextCoreSnap=extractFocusOfferEntriesFromSheets(coreSheets,{fileName:coreName,nowIso,sourceType:'CORE'});
     if(nextCoreSnap.items.length||nextCoreSnap.issues.length){
      const tr=compareFocusTransitions(nextSnapshots.core,nextCoreSnap,{kind:'CORE',nowIso,stockMaster:state.master});
      if(!tr.isIdenticalRepeat||!nextTransitions.core){
       pushHistory(nextTransitions.core);
       nextTransitions.core=tr;
      }
      nextSnapshots.core=nextCoreSnap;
     }
     const permSheets=monthlySheets||permanentSheets||[];
     const permName=month?.name||p?.name||'PERMANENT';
     const permSnap=extractPermanentEntriesFromSheets(permSheets,{fileName:permName,nowIso});
     if(permSnap&&permSnap.hasDiscountRule&&(permSnap.items.length||permSnap.issues.length)){
      nextPermanent=permSnap;
     }
    }
    if(ncFocus){
     const nextNcSnap=extractFocusOfferEntriesFromSheets(nonCoreSheets||[],{fileName:ncFocus.name||'NON-CORE FOCUS',nowIso,sourceType:'NONCORE'});
     if(nextNcSnap.items.length||nextNcSnap.issues.length){
      const tr=compareFocusTransitions(nextSnapshots.noncore,nextNcSnap,{kind:'NONCORE',nowIso});
      if(!tr.isIdenticalRepeat||!nextTransitions.noncore){
       pushHistory(nextTransitions.noncore);
       nextTransitions.noncore=tr;
      }
      nextSnapshots.noncore=nextNcSnap;
     }
    }
    await writeFocusTransitionStore({snapshots:nextSnapshots,transitions:nextTransitions,permanent:nextPermanent});
   }catch(trErr){console.warn('FOCUS snapshot update skipped:',trErr);}
  }
  try{
   const cachePatch={};
   if(reg)cachePatch.reg=await captureReportFileRecord('reg',reg);
   if(ean)cachePatch.ean=await captureReportFileRecord('ean',ean);
   if(month){cachePatch.monthly=await captureReportFileRecord('monthly',month);cachePatch.focus={remove:true};cachePatch.permanent={remove:true};}
   else if(f&&p){cachePatch.focus=await captureReportFileRecord('focus',f);cachePatch.permanent=await captureReportFileRecord('permanent',p);cachePatch.monthly={remove:true};}
   if(ncFocus)cachePatch.nonCoreFocus=await captureReportFileRecord('nonCoreFocus',ncFocus);
   if(Object.keys(cachePatch).length)await saveOriginalReportFiles(cachePatch);
  }catch(cacheErr){console.warn('Report file cache skipped:',cacheErr);}
  clearSelectedImportInputs();
  editorCode=null;editorDirty=false;previewPage=0;
  render();renderEanLibrary();refreshShareReportsUi().catch(()=>{});
  window.dispatchEvent(new CustomEvent('aurem-master-updated'));
  await window.auremOfferManagerRefresh?.();
  await window.auremVkf9ManagerRefresh?.();
  const doneStamp=humanDate(Date.now());
  const fileNames=tasks.map(([,file])=>file?.name).filter(Boolean).join(', ');
  setImportProgress(100,fileNames?`Loaded ${fileNames} · Updated ${doneStamp}`:`Updated ${doneStamp}`,'good');
  toast(`Updated ${doneStamp}`);
 }catch(e){state=before;eanLibrary=oldLibrary;for(const [id,name]of Object.entries(pickedById)){rejectedImportNames[id]=name;const el=$(id);if(el)el.value='';}render();renderEanLibrary();setMessage('importInfo','Import failed (saved datasets kept): '+(e?.message||'Check the selected files.'),'error');setImportProgress(0,'Import failed: '+(e?.message||''),'error');toast('Import failed: '+(e?.message||'Could not validate files.'))}
 finally{button.disabled=false;button.innerHTML='Import / update selected files <span>→</span>'}
}
async function refreshShareReportsUi(){
 const btn=$('shareImportedReportsBtn'),sum=$('shareReportsSummary'),listEl=$('shareReportsList');
 if(!btn&&!sum&&!listEl)return [];
 try{
  const stored=await loadOriginalReportFiles();
  const items=buildShareableReportsList({state,eanLibrary,storedReports:stored});
  if(btn)btn.disabled=items.length===0;
  if(sum)sum.textContent=items.length?`${items.length} report(s) ready to share`:'No reports ready to share yet.';
  if(listEl)listEl.textContent=items.length?items.map(r=>`${r.label}: ${r.fileName}${r.source==='reconstructed'?' (rebuilt)':''}`).join(' · '):'Import REG-STAT, ITEM_EANS, Focus/Permanent, or NON-CORE Focus to share them with another AUREM user.';
  return items;
 }catch{return [];}
}
async function handleShareImportedReports(){
 const btn=$('shareImportedReportsBtn');
 if(btn)btn.disabled=true;
 try{
  const stored=await loadOriginalReportFiles();
  const items=buildShareableReportsList({state,eanLibrary,storedReports:stored});
  if(!items.length)return toast('No imported reports are currently available to share.');
  const res=await shareReportsBundle(items,'AUREM Imported Reports');
  if(res.method==='android-native')toast(`Opening share options for ${res.count} report(s)…`);
  else if(res.method==='web-share')toast(`Shared ${res.count} report(s).`);
  else if(res.method==='browser-download')toast(`Downloaded ${res.count} report file(s) for sharing.`);
 }catch(e){
  toast('Could not share reports: '+(e?.message||'Try again.'));
 }finally{
  await refreshShareReportsUi();
 }
}
function selectTab(key){if(ownerAccessState?.enforcementActive&&ownerAccessState?.blocked){renderOwnerAccessLock();return;}document.querySelectorAll('[data-tab]').forEach(b=>b.classList.toggle('active',b.dataset.tab===key));document.querySelectorAll('.page').forEach(p=>p.classList.toggle('hidden',p.id!=='page-'+key));if(key!=='scan')stopCamera();if(key==='boards')renderBoards();if(key==='scan')renderScan();}

function selectedProduct(code){
 const choice=state.selected[code];
 const baseCode=baseKeyOf(code,choice);
 const manual=isCoreManualCode(code,choice)||isCoreManualCode(baseCode,choice);
 if(manual){
  return{code,baseCode,isManual:true,name:choice?.name||'MANUAL BOARD',mrp:choice?.mrpOverride||'',retail:choice?.spOverride||'',main:'CORE'};
 }
 const snap=state.master?.products?.[baseCode]||state.master?.products?.[code];
 if(!snap&&choice?.liveOnly&&choice?.liveSnapshot?.verified){
  return{
   code,
   baseCode,
   liveOnly:true,
   name:choice.name||choice.liveSnapshot.productName||baseCode,
   mrp:choice.mrpOverride??choice.liveSnapshot.mrp??'',
   retail:choice.spOverride??choice.liveSnapshot.effectiveSellingPrice??choice.liveSnapshot.sellingPrice??'',
   main:'CORE'
  };
 }
 const live=(historyReturnState&&coreHistoryPriceMode==='latest')?(historyReturnState.master?.products?.[baseCode]||snap):snap;
 const useLiveOverrideClear=historyReturnState&&coreHistoryPriceMode==='latest';
 const base=live||{code,baseCode,name:choice?.name||baseCode,mrp:'',retail:''};
 return{...base,code,baseCode,name:choice?.name||state.nameOverrides[baseCode]||state.nameOverrides[code]||base.name,mrp:useLiveOverrideClear?base.mrp:(choice?.mrpOverride||base.mrp),retail:useLiveOverrideClear?base.retail:(choice?.spOverride||base.retail)};
}

function selections(onlyCodes=null){
 const srcPerms=(historyReturnState&&coreHistoryPriceMode==='latest')?historyReturnState.permanent:state.permanent;
 const srcFocus=(historyReturnState&&coreHistoryPriceMode==='latest')?historyReturnState.focus:state.focus;
 const perms=new Set(srcPerms||[]),focus=new Set(srcFocus||[]);
 const keys=onlyCodes?Object.keys(state.selected||{}).filter(c=>onlyCodes.has(c)):Object.keys(state.selected||{});
 return keys.map(code=>{
  const prod=selectedProduct(code);
  const choice=state.selected[code];
  return{product:prod,format:boardFormat(prod,perms,focus,choice?.manualFormat||''),choice};
 });
}

function initialChoice(code){const p=state.master.products[code],fmt=boardFormat(p,new Set(state.permanent),new Set(state.focus)),inf=inferPack(p),vc=verifiedChoice(code);return{baseCode:code,isVariant:false,isManual:false,manualFormat:'',size:getLastCoreSize()||vc.coreSize||(fmt.format==='B1G1'||fmt.format==='B1G2'?'1/4':'1/8'),style20:getDefaultStyle20(),copies:1,name:verified(code)?.name||state.nameOverrides[code]||p.name,qty:vc.qty||inf.qty,unit:vc.unit||(inf.unit==='KGS'?'KG':inf.unit==='GRAM'?'G':inf.unit==='LITRE'?'LTR':inf.unit),mrpOverride:'',spOverride:''}}

let coreLastScanKey='',coreLastScanAt=0;
function showRepeatScanDialog({mode='core',baseCode='',productName='',existingEntries=[],defaultSize='1/8',validSizes=[],candidateSettings=null,onAddBoard,onAddCopies,onEditExisting,onReplaceExisting,onSkip}){
 document.getElementById('auremRepeatScanModal')?.remove();
 const modal=document.createElement('div');
 modal.id='auremRepeatScanModal';
 modal.className='inv-finder-modal';
 modal.setAttribute('role','dialog');
 modal.setAttribute('aria-modal','true');
 modal.setAttribute('aria-labelledby','repeatScanTitle');
 const entries=Array.isArray(existingEntries)?existingEntries:[];
 const sizeOpts=(validSizes.length?validSizes:CORE_SELECTABLE_SIZES).map(sz=>`<option value="${escape(sz)}"${sz===defaultSize?' selected':''}>${escape(mode==='core'?coreSizeLabel(sz):sz)}</option>`).join('');
 const rowsHtml=entries.map(([k,ch])=>{
  const copies=Math.max(1,Number(ch?.copies)||1);
  const tagTxt=mode==='noncore'?(ch?.kind==='dual'?'DUAL':(ch?.kind==='save'?'SAVE':'ONLY')):(ch?.manualFormat||'AUTO');
  const styleTxt=mode==='core'&&ch?.size==='1/20'?(ch?.style20==='mahir'?' · Mahir':' · Std'):'';
  const szLabel=mode==='core'?(ch?.size==='1/9'?'1/9 (Legacy)':coreSizeLabel(ch?.size||'1/8')):(ch?.size||'1/8');
  return `<div class="repeat-scan-variant"><strong>${escape(szLabel)}</strong><span>× ${copies} ${copies===1?'copy':'copies'}</span><span class="tag">${escape(tagTxt)}${escape(styleTxt)}</span></div>`;
 }).join('');
 const replaceOpts=entries.map(([k,ch],idx)=>`<option value="${escape(k)}">#${idx+1} · ${escape(mode==='core'?(ch?.size==='1/9'?'1/9 (Legacy)':coreSizeLabel(ch?.size||'1/8')):(ch?.size||'1/8'))} × ${Math.max(1,Number(ch?.copies)||1)}</option>`).join('');
 modal.innerHTML=`<div class="inv-finder-backdrop" data-repeat-close></div>
  <section class="card inv-finder-sheet repeat-scan-sheet">
   <div class="inv-finder-sheet-head"><h2 id="repeatScanTitle">Product Already Added</h2><button type="button" class="action ghost compact-action" data-repeat-skip>Skip</button></div>
   <div class="repeat-scan-ident"><strong>${escape(productName||baseCode)}</strong><div class="mini">Code: ${escape(baseCode)} · ${entries.length} existing ${entries.length===1?'board':'variants'}</div></div>
   <div class="repeat-scan-list">${rowsHtml}</div>
   <div class="input-grid">
    <label class="field">Board size<select id="repeatScanSize">${sizeOpts}</select></label>
    <label class="field">Add copies<input id="repeatScanCopies" type="number" min="1" max="300" step="1" value="1"></label>
   </div>
   <div class="repeat-scan-actions">
    <button type="button" id="repeatScanAddBtn" class="action primary">Add Board</button>
    <button type="button" id="repeatScanEditBtn" class="action ghost">Edit Existing</button>
    <button type="button" id="repeatScanReplaceToggle" class="action ghost">Replace Existing</button>
   </div>
   <div id="repeatScanReplaceBox" class="repeat-scan-replace-box hidden">
    <label class="field">Replace which board?<select id="repeatScanReplaceKey">${replaceOpts}</select></label>
    <div class="action-grid"><button type="button" id="repeatScanReplaceConfirm" class="action primary">Confirm Replace</button><button type="button" id="repeatScanReplaceCancel" class="action ghost">Cancel</button></div>
   </div>
  </section>`;
 document.body.appendChild(modal);
 const close=()=>{modal.remove();};
 const getMatch=()=>{
  const sz=modal.querySelector('#repeatScanSize')?.value||defaultSize;
  const match=findMatchingVariantForSize(entries,sz,candidateSettings,mode);
  return {sz,match};
 };
 const syncAddBtn=()=>{
  const {sz,match}=getMatch();
  const btn=modal.querySelector('#repeatScanAddBtn');
  if(!btn)return;
  btn.textContent=match?`Add More Copies (${mode==='core'?coreSizeLabel(sz):sz})`:`Add Board (${mode==='core'?coreSizeLabel(sz):sz})`;
 };
 syncAddBtn();
 modal.querySelector('#repeatScanSize')?.addEventListener('change',syncAddBtn);
 modal.querySelector('[data-repeat-close]')?.addEventListener('click',()=>{close();onSkip?.();});
 modal.querySelector('[data-repeat-skip]')?.addEventListener('click',()=>{close();onSkip?.();});
 modal.querySelector('#repeatScanAddBtn')?.addEventListener('click',()=>{
  const {sz,match}=getMatch();
  const cp=Math.max(1,Math.min(300,Math.floor(Number(modal.querySelector('#repeatScanCopies')?.value)||1)));
  close();
  if(match)onAddCopies?.(match[0],cp,sz);
  else onAddBoard?.(sz,cp);
 });
 modal.querySelector('#repeatScanEditBtn')?.addEventListener('click',()=>{
  const {match}=getMatch();
  const target=match?.[0]||entries[0]?.[0]||baseCode;
  close();
  onEditExisting?.(target);
 });
 modal.querySelector('#repeatScanReplaceToggle')?.addEventListener('click',()=>{
  modal.querySelector('#repeatScanReplaceBox')?.classList.toggle('hidden');
 });
 modal.querySelector('#repeatScanReplaceCancel')?.addEventListener('click',()=>{
  modal.querySelector('#repeatScanReplaceBox')?.classList.add('hidden');
 });
 modal.querySelector('#repeatScanReplaceConfirm')?.addEventListener('click',()=>{
  const targetKey=modal.querySelector('#repeatScanReplaceKey')?.value||entries[0]?.[0]||baseCode;
  const sz=modal.querySelector('#repeatScanSize')?.value||defaultSize;
  const cp=Math.max(1,Math.min(300,Math.floor(Number(modal.querySelector('#repeatScanCopies')?.value)||1)));
  close();
  onReplaceExisting?.(targetKey,sz,cp);
 });
}
window.auremShowRepeatScanDialog=showRepeatScanDialog;

function findScan(raw,fromCamera=false){
 const liveActive=!historyReturnState&&!!window.auremLivePrice?.isLiveActive?.();
 if(!ready()&&!liveActive){selectTab('import');toast('Import your files first.');return}
 if(state.walkStatus==='finished'){toast('Floor walk finished. Reopen scanning by selecting Save Floor Walk.');return}
 const barcode=barcodeText(raw);if(!barcode)return;
 if(fromCamera&&shouldIgnoreDuplicateScan(coreLastScanKey,coreLastScanAt,barcode,Date.now(),1200)){
  $('barcodeInput').value='';return;
 }
 if(fromCamera){cameraLast=barcode;cameraLastAt=Date.now();coreLastScanKey=barcode;coreLastScanAt=Date.now();}
 const result=ready()?resolveCode(barcode,state.master,state.overrides):{status:'NO_EXCEL'};
 state.totalScans++;scanCameraNext=result.status==='MATCH'&&fromCamera;
 if(result.status==='MATCH' && isNonCoreProduct(result.product)){
  $('barcodeInput').value='';setMessage('scanResult','WRONG SECTION — NON-CORE PRODUCT. Scan in NON-CORE: '+result.product.name,'error');renderScan();return;
 }
 if(result.status==='MATCH'){
  if(fromCamera){stopCamera();window.auremPlayScanSuccessSound?.();}
  const existingGroup=findGroupVariants(state.selected,result.code,baseKeyOf);
  if(existingGroup.length>0){
   state.duplicates++;
   logEvent('INFO','core_scan','repeat_detected',{result:'dialog',detail:`code=${result.code} variants=${existingGroup.length}`});
   const baseChoice=initialChoice(result.code);
   const prodName=state.selected[existingGroup[0][0]]?.name||result.product.name||result.code;
   $('barcodeInput').value='';
   setMessage('scanResult',`ALREADY ON LIST — ${prodName} • Choose an action`,'warn');
   showRepeatScanDialog({
    mode:'core',
    baseCode:result.code,
    productName:prodName,
    existingEntries:existingGroup,
    defaultSize:baseChoice.size||'1/8',
    validSizes:CORE_SELECTABLE_SIZES,
    candidateSettings:baseChoice,
    onAddBoard:(sz,cp)=>{
     const vk=newCoreVariantKey(result.code);
     state.selected[vk]={...baseChoice,baseCode:result.code,isVariant:true,size:sz,copies:cp};
     setLastCoreSize(sz);editorCode=vk;editorDirty=false;
     save().catch(e=>toast('Autosave failed: '+e.message));renderScan();renderBoards();
     setMessage('scanResult',`Added ${coreSizeLabel(sz)} × ${cp} — ${prodName}`,'good');
     $('scanEditor')?.scrollIntoView({behavior:'smooth',block:'start'});
    },
    onAddCopies:(targetKey,cp)=>{
     const cur=state.selected[targetKey];if(!cur)return;
     cur.copies=Math.min(300,(Number(cur.copies)||1)+cp);
     editorCode=targetKey;editorDirty=false;
     save().catch(e=>toast('Autosave failed: '+e.message));renderScan();renderBoards();
     setMessage('scanResult',`Updated copies to ${cur.copies} (${coreSizeLabel(cur.size)}) — ${prodName}`,'good');
    },
    onEditExisting:targetKey=>{
     editorCode=targetKey;editorDirty=false;renderScan();
     requestCoreLiveLookup(result.code,barcode);
     $('scanEditor')?.scrollIntoView({behavior:'smooth',block:'start'});
    },
    onReplaceExisting:(targetKey,sz,cp)=>{
     const cur=state.selected[targetKey];if(!cur)return;
     state.selected[targetKey]={...baseChoice,baseCode:result.code,isVariant:!!cur.isVariant,size:sz,copies:cp};
     setLastCoreSize(sz);editorCode=targetKey;editorDirty=false;
     save().catch(e=>toast('Autosave failed: '+e.message));renderScan();renderBoards();
     setMessage('scanResult',`Replaced with ${sz} × ${cp} — ${prodName}`,'good');
     $('scanEditor')?.scrollIntoView({behavior:'smooth',block:'start'});
    },
    onSkip:()=>{setMessage('scanResult',`Skipped repeat scan — ${prodName}`,'');renderScan();}
   });
   return;
  }
  state.selected[result.code]=initialChoice(result.code);
  editorCode=result.code;editorDirty=false;
  setMessage('scanResult',`PRODUCT FOUND — ${state.selected[result.code].name} • ${result.code}`,'good');
 }else if(liveActive){
  $('barcodeInput').value='';save().catch(e=>toast('Autosave failed: '+e.message));renderScan();requestCoreLiveLookupByBarcode(barcode,fromCamera);return;
 }else{
  const issue=state.issues[barcode]||{barcode,count:0,status:result.status,candidates:[]};issue.count++;issue.status=result.status;issue.candidates=result.candidates||[];state.issues[barcode]=issue;
  setMessage('scanResult',`${result.status} — ${barcode}. Not recognized; skipped. Continue scanning.`,'warn');
 }
 $('barcodeInput').value='';save().catch(e=>toast('Autosave failed: '+e.message));renderScan();if(result.status==='MATCH'){requestCoreLiveLookup(result.code,barcode);$('scanEditor').scrollIntoView({behavior:'smooth',block:'start'});}
}

function renderCoreProductMatches(){const q=$('coreProductSearch').value.trim().toLocaleLowerCase();const root=$('coreProductResults');if(!q){root.innerHTML='';return;}if(!ready()){root.innerHTML='<p class="quiet">Import stock data first.</p>';return;}const matches=Object.keys(state.master.products).filter(code=>{const p=state.master.products[code];return !isNonCoreProduct(p)&&productMatches(state.master,code,q,[verifiedName(code,p.name)]);}).slice(0,30);root.innerHTML=matches.length?matches.map(code=>{const p=state.master.products[code];return `<button type="button" class="product-search-result" role="option" data-core-product="${escape(code)}"><strong>${escape(verifiedName(code,p.name))}</strong><span>Bansal CODE ${escape(code)} · CORE${state.selected[code]?' · already added':''}</span></button>`;}).join(''):'<p class="quiet">No CORE products match that name.</p>';}
function renderCoreEditorQuickMatches(){
 const q=($('coreEditorSearch')?.value||'').trim().toLocaleLowerCase(),root=$('coreEditorSearchResults');
 if(!root)return;
 if(!q){root.innerHTML='';return;}
 const queued=[];const seenGroups=new Set();
 for(const [k,c] of Object.entries(state.selected||{})){
  const g=baseKeyOf(k,c);if(seenGroups.has(g))continue;
  const prod=selectedProduct(k);
  const hay=[g,k,c.name,prod?.name].filter(Boolean).join(' ').toLocaleLowerCase();
  if(hay.includes(q)){seenGroups.add(g);queued.push({key:k,group:g,name:c.name||prod?.name||g,isManual:isCoreManualCode(k,c)});}
 }
 const stockMatches=ready()?Object.keys(state.master.products).filter(code=>{
  if(seenGroups.has(code))return false;
  const p=state.master.products[code];
  return !isNonCoreProduct(p)&&productMatches(state.master,code,q,[verifiedName(code,p.name)]);
 }).slice(0,15):[];
 const parts=[
  ...queued.slice(0,15).map(it=>`<button type="button" class="product-search-result" role="option" data-core-eq="${escape(it.key)}"><strong>${escape(it.name)}</strong><span>${it.isManual?'Manual CORE':'Bansal CODE '+escape(it.group)} · Already added (Open editor)</span></button>`),
  ...stockMatches.map(code=>{const p=state.master.products[code];return `<button type="button" class="product-search-result" role="option" data-core-es="${escape(code)}"><strong>${escape(verifiedName(code,p.name))}</strong><span>Bansal CODE ${escape(code)} · Add from stock</span></button>`;})
 ];
 root.innerHTML=parts.length?parts.join(''):'<p class="quiet">No matching CORE boards or stock items.</p>';
}
function startCoreManualBoard(){
 if(historyReturnState)return toast('Archived walks are read-only.');
 if(state.walkStatus==='finished')return toast('Select Save Floor Walk to reopen editing.');
 const key=newCoreManualKey();
 state.selected[key]={baseCode:key,isVariant:false,isManual:true,manualFormat:'',size:getLastCoreSize()||'1/8',style20:getDefaultStyle20(),copies:1,name:'',qty:'',unit:'',mrpOverride:'',spOverride:''};
 editorCode=key;editorDirty=false;scanCameraNext=false;
 save().catch(e=>toast('Autosave failed: '+e.message));
 renderScan();
 $('scanEditor')?.scrollIntoView({behavior:'smooth',block:'start'});
 setTimeout(()=>$('editName')?.focus(),50);
 toast('Manual CORE board opened (no CODE required).');
}
function createCoreExtraSizeRow(variantKey='',size='1/4',copies=1,style20=getDefaultStyle20()){
 const row=document.createElement('div');
 row.className='extra-size-row';
 row.dataset.variantKey=variantKey;
 const list=size==='1/9'?CORE_ALL_SIZES:CORE_SELECTABLE_SIZES;
 const sizeOpts=list.map(s=>`<option value="${s}"${s===size?' selected':''}>${s==='1/9'?'1/9 (Legacy)':coreSizeLabel(s)}</option>`).join('');
 const styleOpts=`<option value="mahir"${style20==='mahir'?' selected':''}>Mahir</option><option value="standard"${style20==='standard'?' selected':''}>Standard</option>`;
 row.innerHTML=`<select class="extra-size-select" aria-label="Additional board size">${sizeOpts}</select><input type="number" class="extra-copies-input" min="1" max="300" step="1" value="${escape(String(copies||1))}" aria-label="Copies"><select class="extra-style20-select${size==='1/20'?'':' hidden'}" aria-label="1/20 style">${styleOpts}</select><button type="button" class="action ghost compact-action extra-remove-btn" aria-label="Remove size">✕</button>`;
 return row;
}
function renderCoreExtraSizes(groupEntries){
 const host=$('coreExtraSizes');if(!host)return;
 host.innerHTML='';
 const extras=groupEntries.slice(1);
 for(const [vKey,vc] of extras){
  host.appendChild(createCoreExtraSizeRow(vKey,vc.size||'1/4',vc.copies||1,vc.style20==='standard'?'standard':(vc.style20==='mahir'?'mahir':getDefaultStyle20())));
 }
 updateCoreExtraSizesSummary();
}
function collectCoreSizeRows(){
 const rows=[{key:editorCode,size:$('editSize').value,copies:Number($('editCopies').value),style20:$('editStyle20').value==='standard'?'standard':'mahir',primary:true}];
 const host=$('coreExtraSizes');
 if(host){
  for(const el of host.querySelectorAll('.extra-size-row')){
   rows.push({
    key:el.dataset.variantKey||'',
    size:el.querySelector('.extra-size-select')?.value||'1/4',
    copies:Number(el.querySelector('.extra-copies-input')?.value||1),
    style20:el.querySelector('.extra-style20-select')?.value==='standard'?'standard':'mahir',
    primary:false
   });
  }
 }
 return rows;
}
function selectCoreProductByName(code){if(!ready()||!state.master.products[code]||isNonCoreProduct(state.master.products[code]))return;if(state.walkStatus==='finished')return toast('Floor walk finished. Reopen scanning by selecting Save Floor Walk.');const existed=!!state.selected[code];state.selected[code]??=initialChoice(code);editorCode=code;editorDirty=false;$('coreProductSearch').value='';$('coreProductResults').innerHTML='';if($('coreEditorSearch'))$('coreEditorSearch').value='';if($('coreEditorSearchResults'))$('coreEditorSearchResults').innerHTML='';setMessage('scanResult',`${existed?'ALREADY ON LIST':'PRODUCT SELECTED'} — ${state.selected[code].name} • ${code}`,'good');save().catch(e=>toast('Autosave failed: '+e.message));renderScan();requestCoreLiveLookup(code,code);if(window.innerWidth<730)$('scanEditor').scrollIntoView({behavior:'smooth',block:'start'});}
async function resolveIssue(barcode,input){const code=normalizeBansal(input);if(!state.master.products[code])return toast('That Bansal CODE is not in the current stock report');if(isNonCoreProduct(state.master.products[code]))return toast('WRONG SECTION — NON-CORE product: use NON-CORE floor walk.');if(!confirm(`Confirm ${barcode} is ${code} (${state.master.products[code].name})?`))return;

 state.overrides[barcode]=code;delete state.issues[barcode];state.selected[code]??=initialChoice(code);editorCode=code;await save();renderScan();toast('Barcode resolved to '+code);

}

function editorControls(force=false){
 const c=editorCode?state.selected?.[editorCode]:null;
 const baseCode=c?baseKeyOf(editorCode,c):'';
 const manual=!!(c&&isCoreManualCode(editorCode,c));
 const liveOnlyVerified=!!(c&&c.liveOnly&&c.liveSnapshot?.verified);
 const base=manual?null:(baseCode?state.master?.products?.[baseCode]:null);
 const valid=!!c&&(manual||liveOnlyVerified||(ready()&&!!base));
 $('editEmpty').classList.toggle('hidden',valid);$('editForm').classList.toggle('hidden',!valid);
 if(!valid){lastEditorRenderedCode=null;return;}
 if(editorCode!==baseCode&&state.selected[baseCode]&&c.isVariant){editorCode=baseCode;}
 const groupEntries=coreGroupEntries(baseCode);
 const activeChoice=state.selected[editorCode]||c;
 $('editItem').innerHTML=manual
  ?`${escape(activeChoice.name||'NEW MANUAL CORE BOARD')}<small>Manual CORE Board (No CODE)</small>`
  :(base
   ?`${escape(activeChoice.name||verifiedName(baseCode,base.name))}<small>Bansal CODE ${escape(baseCode)} · MRP ₹${escape(base.mrp)} · RETAIL ₹${escape(base.retail)}</small>`
   :`${escape(activeChoice.name||activeChoice.liveSnapshot?.productName||baseCode)}<small>Bansal CODE ${escape(baseCode)} · LIVE-only (not in Excel)</small>`);

 if(force||lastEditorRenderedCode!==editorCode||document.activeElement!==$('editName'))$('editName').value=activeChoice.name||'';
 const switched=force||lastEditorRenderedCode!==editorCode;
 lastEditorRenderedCode=editorCode;
 $('editManualFormat').value=normalizeManualCoreFormat(activeChoice.manualFormat||'');
 $('restoreAutoFormatBtn')?.classList.toggle('hidden',!normalizeManualCoreFormat(activeChoice.manualFormat||''));
 const editSizeEl=$('editSize');
 if(editSizeEl){
  const legacyOpt=editSizeEl.querySelector('option[value="1/9"]');
  if(activeChoice.size==='1/9'&&!legacyOpt){const o=document.createElement('option');o.value='1/9';o.textContent='1/9 (Legacy)';editSizeEl.insertBefore(o,editSizeEl.querySelector('option[value="1/8"]')||null);}
  else if(activeChoice.size!=='1/9'&&legacyOpt)legacyOpt.remove();
  editSizeEl.value=activeChoice.size||'1/8';
 }
 $('editStyle20').value=activeChoice.style20==='standard'?'standard':(activeChoice.style20==='mahir'?'mahir':getDefaultStyle20());$('editCopies').value=activeChoice.copies||1;$('editQty').value=activeChoice.qty??'';$('editUnit').value=['KG','G','LTR','ML','NOS'].includes(activeChoice.unit)?activeChoice.unit:'';
 if(switched)renderCoreExtraSizes(groupEntries);
 else updateCoreExtraSizesSummary();

 $('editMrp').value=activeChoice.mrpOverride||'';$('editSp').value=activeChoice.spOverride||'';
 const addDet=$('coreAdditionalInfo'),priceDet=$('corePriceDetails'),priceSum=$('corePriceSummary');
 if(addDet&&switched)addDet.open=false;
 if(priceDet&&switched)priceDet.open=manual;
 if(switched)coreOfferDetailsOpen=false;
 if(priceSum)priceSum.textContent=manual?'Manual Prices (MRP / Selling Price)':'Override MRP / SP for this walk';
 $('resetBoardName')?.classList.toggle('hidden',manual);

 const locked=state.walkStatus==='finished'&&!historyReturnState;
 for(const id of ['editName','editManualFormat','restoreAutoFormatBtn','editSize','editStyle20','editCopies','editQty','editUnit','editMrp','editSp','saveEdit','resetBoardName','coreAddSizeBtn'])if($(id))$(id).disabled=locked;

 refreshEditorOffer();
 renderCoreLivePriceBar(editorCode);
}

function refreshEditorOffer(){if(!editorCode||!state.selected[editorCode])return;const ch=state.selected[editorCode],p=selectedProduct(editorCode),manualFmt=normalizeManualCoreFormat($('editManualFormat')?.value ?? ch.manualFormat ?? '');const fmt=boardFormat(p,new Set(state.permanent),new Set(state.focus),manualFmt),u=unitPrice(p,fmt,ch);
 const compact=$('editSize').value==='1/20';$('style20Section').classList.toggle('hidden',!compact);const buyget=['B1G1','B1G2','B2G2'].includes(fmt.format);$('editStyle20').disabled=(state.walkStatus==='finished'&&!historyReturnState)||!buyget;
 $('restoreAutoFormatBtn')?.classList.toggle('hidden',!manualFmt);
 const autoBadge=manualFmt?'Manual type · ':'Auto · ';
 const offerEl=$('editOffer');
 const prevOfferDetails=offerEl?.querySelector('.offer-explain-details');
 if(prevOfferDetails)coreOfferDetailsOpen=!!prevOfferDetails.open;
 if(fmt.error){
  offerEl.innerHTML=`<strong style="color:var(--bad)">PRICE REVIEW REQUIRED</strong><div>${escape(fmt.detail)}</div>`;
 }else{
  const primaryLine=`<strong>${escape(fmt.format)} · SP ₹${escape(money(fmt.spCents))}</strong>`;
  const detailText=`${escape(fmt.detail||fmt.format)} · ${autoBadge}${fmt.focus?'★ Focus · ':''}${!compact&&u&&u.unit!=='PCS'?`₹${money(u.amount)} PER ${escape(u.unit)} · `:''}${fmt.mrpCents?`MRP ₹${escape(money(fmt.mrpCents))} · `:''}SP ₹${escape(money(fmt.spCents))}`;
  offerEl.innerHTML=`${primaryLine}<details class="offer-explain-details"${coreOfferDetailsOpen?' open':''}><summary>Calculation details</summary><div class="subline">${detailText}</div></details>`;
 }
}

function draftEditor(){if(state.walkStatus==='finished'&&!historyReturnState)return;if(!editorCode||!state.selected[editorCode])return;const c=state.selected[editorCode];c.name=$('editName').value;c.manualFormat=normalizeManualCoreFormat($('editManualFormat')?.value||'');c.size=$('editSize').value;c.style20=$('editStyle20').value==='standard'?'standard':'mahir';c.copies=Number($('editCopies').value);c.qty=$('editQty').value.trim();c.unit=$('editUnit').value;c.mrpOverride=$('editMrp').value.trim();c.spOverride=$('editSp').value.trim();if(c.liveSnapshot?.verified){if(isLiveFieldEdited(c.liveSnapshot,c.mrpOverride,c.spOverride))c.liveSnapshot.edited=true;renderCoreLivePriceBar(editorCode);}editorDirty=true;refreshEditorOffer();if(!historyReturnState)save().catch(e=>toast('Autosave failed: '+e.message));}

async function saveEdit(){if(state.walkStatus==='finished'&&!historyReturnState)return toast('Select Save Floor Walk to reopen editing.');if(!editorCode||!state.selected[editorCode])return;draftEditor();
 const primaryKey=editorCode;
 const c=state.selected[primaryKey];
 const baseCode=baseKeyOf(primaryKey,c);
 const manual=isCoreManualCode(primaryKey,c);
 const liveOnlyVerified=!!(c.liveOnly&&c.liveSnapshot?.verified);
 const p=manual?null:(state.master?.products?.[baseCode]||historyReturnState?.master?.products?.[baseCode]);
 if(!manual&&!liveOnlyVerified&&!p)return toast('Product record not found in REG-STAT.');
 if(!c.name.trim())return toast('Please enter a board name.');
 const sizeRows=collectCoreSizeRows();
 for(let rIdx=0;rIdx<sizeRows.length;rIdx++){
  const r=sizeRows[rIdx];
  const existingRowSize=r.key&&state.selected?.[r.key]?state.selected[r.key].size:(r.primary?c.size:'');
  if(!CORE_SELECTABLE_SIZES.includes(r.size)&&!(r.size==='1/9'&&existingRowSize==='1/9')){if(rIdx>0&&$('coreAdditionalInfo'))$('coreAdditionalInfo').open=true;return toast('Select a valid board size.');}
  if(!Number.isInteger(r.copies)||r.copies<1||r.copies>300){if(rIdx>0&&$('coreAdditionalInfo'))$('coreAdditionalInfo').open=true;return toast('Copies must be a whole number between 1 and 300.');}
  if(!['standard','mahir'].includes(r.style20)){if(rIdx>0&&$('coreAdditionalInfo'))$('coreAdditionalInfo').open=true;return toast('Select a valid 1/20 style.');}
 }
 if(c.mrpOverride&&parseMoneyCents(c.mrpOverride)===null){if($('coreAdditionalInfo'))$('coreAdditionalInfo').open=true;if($('corePriceDetails'))$('corePriceDetails').open=true;setTimeout(()=>$('editMrp')?.focus(),20);return toast('Correct MRP must be a valid price.');}
 if(c.spOverride&&parseMoneyCents(c.spOverride)===null){if($('coreAdditionalInfo'))$('coreAdditionalInfo').open=true;if($('corePriceDetails'))$('corePriceDetails').open=true;setTimeout(()=>$('editSp')?.focus(),20);return toast('Correct selling price must be valid.');}
 if(manual&&!c.spOverride){if($('coreAdditionalInfo'))$('coreAdditionalInfo').open=true;if($('corePriceDetails'))$('corePriceDetails').open=true;setTimeout(()=>$('editSp')?.focus(),20);return toast('Enter a valid Selling Price for this manual CORE board.');}
 if(c.qty&&(!/^\d+(?:\.\d+)?$/.test(c.qty)||Number(c.qty)<=0)){if($('coreAdditionalInfo'))$('coreAdditionalInfo').open=true;setTimeout(()=>$('editQty')?.focus(),20);return toast('Quantity must be a positive number.');}

 const name=c.name.trim().replace(/\s+/g,' ').toUpperCase();
 c.name=name;c.baseCode=baseCode;c.isVariant=false;c.isManual=manual;
 const testProd=selectedProduct(primaryKey);
 const testFmt=boardFormat(testProd,new Set(state.permanent),new Set(state.focus),c.manualFormat||'');
 if(testFmt.error)return toast(testFmt.detail||'Check MRP / Selling Price and Board Type.');
 for(const r of sizeRows){
  const checkArt=boardSvg(testProd,testFmt,{...c,size:r.size,copies:r.copies,style20:r.style20});
  if(checkArt.overflow)return toast(`Board name does not fit ${coreSizeLabel(r.size)} board. Shorten the name.`);
 }

  if(!manual&&p){
   if(name!==p.name)state.nameOverrides[baseCode]=name;else delete state.nameOverrides[baseCode];
  }
  const existingExtras=coreGroupEntries(baseCode).filter(([k])=>k!==primaryKey).map(([k])=>k);
  const keepExtraKeys=new Set();
  const savedVariants=[];
  const perms=new Set(state.permanent),focus=new Set(state.focus);
  const common={baseCode,isManual:manual,manualFormat:c.manualFormat||'',name,qty:c.qty,unit:c.unit,mrpOverride:c.mrpOverride,spOverride:c.spOverride};
  try{
   if(!historyReturnState&&!manual&&/^\d{9}$/.test(baseCode)){
    await saveVerified(baseCode,{name,qty:c.qty,unit:c.unit,size:sizeRows[0].size,coreSize:sizeRows[0].size,kind:'core'});
   }
   setLastCoreSize(sizeRows[0].size);
   state.selected[primaryKey]={...c,...common,isVariant:false,size:sizeRows[0].size,copies:sizeRows[0].copies,style20:sizeRows[0].style20};
   if(historyReturnState)coreHistorySelectedCodes.add(primaryKey);
   const prod0=selectedProduct(primaryKey);
   const fmt0=boardFormat(prod0,perms,focus,common.manualFormat);
   savedVariants.push({kind:'core',code:primaryKey,title:name,meta:`${fmt0.detail||fmt0.format} · SP ₹${money(fmt0.spCents)} · ${coreSizeLabel(sizeRows[0].size)} · ${sizeRows[0].copies} copy/copies`,svg:boardSvg(prod0,fmt0,state.selected[primaryKey]).svg});

   const variantLiveFields={...(c.liveOnly?{liveOnly:true}:{}),...(c.liveSnapshot?{liveSnapshot:structuredClone(c.liveSnapshot)}:{}),...(c.liveError?{liveError:structuredClone(c.liveError)}:{})};
   for(const extra of sizeRows.slice(1)){
    const vKey=extra.key&&state.selected[extra.key]&&extra.key!==primaryKey?extra.key:newCoreVariantKey(baseCode);
    keepExtraKeys.add(vKey);
    state.selected[vKey]={...common,...variantLiveFields,isVariant:true,size:extra.size,copies:extra.copies,style20:extra.style20};
    if(historyReturnState)coreHistorySelectedCodes.add(vKey);
    const vProd=selectedProduct(vKey);
    const vFmt=boardFormat(vProd,perms,focus,common.manualFormat);
    savedVariants.push({kind:'core',code:vKey,title:name,meta:`${vFmt.detail||vFmt.format} · SP ₹${money(vFmt.spCents)} · ${coreSizeLabel(extra.size)} · ${extra.copies} copy/copies`,svg:boardSvg(vProd,vFmt,state.selected[vKey]).svg});
   }
   for(const oldExtra of existingExtras){
    if(!keepExtraKeys.has(oldExtra)){delete state.selected[oldExtra];coreHistorySelectedCodes.delete(oldExtra);coreSelectedBoardCodes.delete(oldExtra);}
   }
   if(!historyReturnState)await save();
   editorDirty=false;cameraHold=false;editorControls(true);renderBoards();toast(historyReturnState?'Board updated in saved walk view. Tap Save Changes to keep.':'Board saved'+(savedVariants.length>1?` (${savedVariants.length} sizes)`:''));
   const resumeCamera=!historyReturnState&&scanCameraNext&&!manual;scanCameraNext=false;
   showMiniPreview({
    variants:savedVariants,
    onEdit:cur=>{
     const targetCode=cur?.code||primaryKey;
     const row=[...($('coreExtraSizes')?.querySelectorAll('.extra-size-row')||[])].find(el=>el.dataset.variantKey===targetCode);
     if(row){row.scrollIntoView({behavior:'smooth',block:'center'});row.querySelector('.extra-size-select')?.focus();}
     else{$('scanEditor')?.scrollIntoView({behavior:'smooth',block:'start'});$('editSize')?.focus();}
    },
    onFullPreview:cur=>{previewCode=cur?.code||primaryKey;selectTab('boards');},
    onClose:()=>{if(resumeCamera)camera();else if(!historyReturnState)$('barcodeInput')?.focus();}
   });
  }catch(e){toast('Save failed: '+e.message)}renderRecent();
 }

 async function resetName(){if(state.walkStatus==='finished'&&!historyReturnState)return toast('Select Save Floor Walk to reopen editing.');if(!editorCode)return;const c=state.selected[editorCode];if(isCoreManualCode(editorCode,c))return;const baseCode=baseKeyOf(editorCode,c);const p=state.master?.products?.[baseCode]||historyReturnState?.master?.products?.[baseCode];if(!p)return toast('Stock-report name unavailable.');delete state.nameOverrides[baseCode];c.name=p.name;if(!historyReturnState){await saveVerified(baseCode,{name:''});await save();}editorControls(true);renderRecent();renderBoards();toast('Stock-report name restored');}

function renderEanLibrary(){const status=$('eanLibraryStatus');if(!status)return;const aliases=eanLibrary.aliases||{},hasAliases=Object.keys(aliases).length>0||!!eanLibrary.sourceFile;status.textContent=hasAliases?('ITEM_EANS: '+(eanLibrary.sourceFile||'Loaded')+(eanLibrary.importedAt?' · Updated '+humanDate(eanLibrary.importedAt):'')):'ITEM_EANS: Not loaded';const list=$('eanAliases');if(!list)return;const code=normalizeBansal($('eanProductCode')?.value||''),items=code?Object.entries(aliases).filter(([alias,mapped])=>mapped.includes(code)&&alias!==code).map(([alias])=>alias):[];list.innerHTML=items.length?items.map(alias=>'<span class="tag ean-alias">'+escape(alias)+'</span>').join(' '):'<p class="quiet">Enter or select a Bansal CODE to view its saved EAN aliases.</p>';const product=state.master?.products?.[code];if($('eanProductSummary'))$('eanProductSummary').textContent=code?(product?verifiedName(code,product.name)+' · Bansal CODE '+code:'Pending mapping · Bansal CODE '+code):'Select a product or enter its permanent Bansal CODE.'}
function renderEanProductMatches(){const searchEl=$('eanProductSearch'),root=$('eanProductResults');if(!searchEl||!root)return;const q=searchEl.value.trim().toLocaleLowerCase();if(!q||!ready()){root.innerHTML='';return}const master=state.master,matches=Object.keys(master.products).filter(code=>productMatches(master,code,q,[verifiedName(code,master.products[code].name)])).slice(0,12);root.innerHTML=matches.length?matches.map(code=>'<button type="button" class="product-search-result" data-ean-code="'+escape(code)+'"><strong>'+escape(verifiedName(code,master.products[code].name))+'</strong><span>Bansal CODE '+escape(code)+'</span></button>').join(''):'<p class="quiet">No matching product. You can enter a pending Bansal CODE below.</p>'}
function selectEanProduct(code){if($('eanProductCode'))$('eanProductCode').value=normalizeBansal(code);if($('eanProductSearch'))$('eanProductSearch').value='';if($('eanProductResults'))$('eanProductResults').innerHTML='';renderEanLibrary()}
function eanNotice(text,kind=''){const el=$('eanMappingNotice');if(el){el.textContent=text;el.className='notice '+kind}}
async function addEanAlias(){const rawCode=$('eanProductCode')?.value.trim()||'',code=normalizeBansal(rawCode),alias=barcodeText($('eanAliasInput')?.value.trim()||'');if(!/^\d{9}$/.test(code))return eanNotice('Enter a valid permanent Bansal CODE.','error');if(!/^\d{5,18}$/.test(alias))return eanNotice('Enter a numeric barcode between 5 and 18 digits.','error');const linked=eanLibrary.aliases?.[alias]||[];if(linked.length&&(!linked.includes(code)||linked.some(x=>x!==code)))return eanNotice('Conflict: barcode '+alias+' is already mapped to '+linked.join(', ')+'. No change was made.','error');if(linked.includes(code))return eanNotice('This barcode is already linked to Bansal CODE '+code+'.','warn');const oldLib=structuredClone(eanLibrary),oldMaster=state.master?structuredClone(state.master):null;try{eanLibrary=normalizeEanLibrary(eanLibrary);eanLibrary.aliases[alias]=[code];if(state.master)applyEanLibrary(state.master,eanLibrary);await persistLibraryAndMaster();if($('eanAliasInput'))$('eanAliasInput').value='';renderEanLibrary();eanNotice((state.master?.products?.[code]?verifiedName(code,state.master.products[code].name):'Pending product')+' · barcode '+alias+' saved to Bansal CODE '+code+'.','good')}catch(e){eanLibrary=oldLib;if(state.master)state.master=oldMaster;eanNotice('Alias was not saved: '+e.message,'error')}}
async function removeEanAliases(){if(!confirm('Remove imported and manually added EAN aliases from this device? REG-STAT, corrected names, audit records and History will remain.'))return;const old=structuredClone(eanLibrary),oldMaster=state.master?structuredClone(state.master):null,oldFile=state.eanFile;try{eanLibrary={version:1,aliases:{},sourceFile:'',importedAt:null};state.eanFile='';if(state.master)applyEanLibrary(state.master,eanLibrary);await persistLibraryAndMaster();await saveOriginalReportFiles({ean:{remove:true}}).catch(()=>{});renderImport();renderEanLibrary();refreshShareReportsUi().catch(()=>{});eanNotice('Saved EAN aliases were removed. Bansal CODE and current REG-STAT BAR CODE lookups remain.','good')}catch(e){eanLibrary=old;state.eanFile=oldFile;if(state.master)state.master=oldMaster;eanNotice('EAN Library was not removed: '+e.message,'error')}}
async function removeRegDataset(){if(!state.master)return toast('No REG-STAT dataset is loaded.');if(Object.keys(state.selected||{}).length)return toast('Finish, save or clear the active floor walk before removing REG-STAT. Your active work is preserved.');if(!confirm('Remove the saved REG-STAT product dataset? EAN aliases, corrected names, Mall Audit records, saved walks and completed History will remain.'))return;const old=state;try{state={...state,master:null,stockFile:'',importedAt:null};await persistRegRemoval();await saveOriginalReportFiles({reg:{remove:true}}).catch(()=>{});render();renderEanLibrary();refreshShareReportsUi().catch(()=>{});toast('REG-STAT dataset removed; other saved data remains.')}catch(e){state=old;toast('REG-STAT was not removed: '+e.message)}}
async function exportEanLibrary(){const payload={format:'AUREM_EAN_LIBRARY_V1',exportedAt:new Date().toISOString(),sourceFile:eanLibrary.sourceFile||'',importedAt:eanLibrary.importedAt||null,aliases:structuredClone(eanLibrary.aliases||{}),conflicts:structuredClone(eanLibrary.conflicts||[])},blob=new Blob([JSON.stringify(payload,null,2)],{type:'application/json'}),name='AUREM_EAN_LIBRARY_'+new Date().toISOString().slice(0,10)+'.json';if(window.AUREMNative?.saveFile){try{window.AUREMNative.saveFile(await blobToBase64(blob),name,'application/json');toast('Saving EAN Library backup…')}catch(e){eanNotice('Backup export failed: '+e.message,'error')}return}const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),10000)}
async function restoreEanLibrary(file){if(!file)return;try{if(file.size>25_000_000)throw Error('EAN backup is too large (limit 25 MB).');const text=await file.text(),data=JSON.parse(text);if(data?.format!=='AUREM_EAN_LIBRARY_V1'||!data.aliases||typeof data.aliases!=='object')throw Error('This is not a valid AUREM EAN Library backup.');const pairs=Object.entries(data.aliases).flatMap(([ean,codes])=>(Array.isArray(codes)?codes:[codes]).map(code=>({ean,code}))),merged=mergeEanPairs(eanLibrary,pairs);const old=eanLibrary,oldMaster=state.master?structuredClone(state.master):null;eanLibrary=merged.library;if(data.conflicts&&Array.isArray(data.conflicts))eanLibrary.conflicts=[...(eanLibrary.conflicts||[]),...data.conflicts];if(state.master)applyEanLibrary(state.master,eanLibrary);try{await persistLibraryAndMaster()}catch(e){eanLibrary=old;if(state.master)state.master=oldMaster;throw e}renderEanLibrary();eanNotice('Merged '+merged.added.toLocaleString('en-IN')+' new alias(es); existing mappings were retained.'+(merged.conflicts.length?' ('+merged.conflicts.length+' conflict(s) saved for review)':''),'good')}catch(e){eanNotice('EAN backup was not restored: '+e.message,'error')}finally{if($('eanRestoreFile'))$('eanRestoreFile').value=''}}
function productMemoryNotice(text,kind=''){const el=$('productMemoryNotice');if(el){el.textContent=text;el.className='notice '+kind}}
function renderProductMemoryStatus(){const status=$('productMemoryStatus');if(!status)return;const exp=buildProductMemoryExport();status.textContent=`${exp.count.toLocaleString('en-IN')} remembered product(s) stored on this device (${allVerified().length.toLocaleString('en-IN')} total verified records including audit locations).`;}
async function exportProductMemory(){try{const fmt=($('productMemoryExportFormat')?.value||'xlsx').toLowerCase();const verifiedMap=Object.fromEntries(allVerified().map(r=>[r.code,r]));if(fmt===PORTABILITY_FORMAT_XLSX){const out=exportDataAsExcel({verifiedRecords:verifiedMap,scope:PORTABILITY_SCOPE_REMEMBERED});if(window.AUREMNative?.saveFile){window.AUREMNative.saveFile(uint8ArrayToBase64(out.bytes),out.fileName,out.mimeType);productMemoryNotice(`Exported ${out.counts.rememberedCount.toLocaleString('en-IN')} remembered product(s) to Downloads/AUREM/${out.fileName}.`,'good');toast('Exported Excel remembered data');return;}const blob=new Blob([out.bytes],{type:out.mimeType}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=out.fileName;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);productMemoryNotice(`Downloaded ${out.counts.rememberedCount.toLocaleString('en-IN')} remembered product(s) (${out.fileName}).`,'good');toast('Remembered Excel data downloaded');return;}if(fmt===PORTABILITY_FORMAT_CSV){const out=await exportDataAsCsv({verifiedRecords:verifiedMap,scope:PORTABILITY_SCOPE_REMEMBERED});if(window.AUREMNative?.saveFile){window.AUREMNative.saveFile(uint8ArrayToBase64(out.bytes),out.fileName,out.mimeType);productMemoryNotice(`Exported ${out.counts.rememberedCount.toLocaleString('en-IN')} remembered product(s) to Downloads/AUREM/${out.fileName}.`,'good');toast('Exported CSV remembered data');return;}const blob=new Blob([out.bytes],{type:out.mimeType}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=out.fileName;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);productMemoryNotice(`Downloaded ${out.counts.rememberedCount.toLocaleString('en-IN')} remembered product(s) (${out.fileName}).`,'good');toast('Remembered CSV data downloaded');return;}const payload=buildProductMemoryExport(),blob=new Blob([JSON.stringify(payload,null,2)],{type:'application/json'}),fileName='AUREM_PRODUCT_MEMORY_BACKUP_'+new Date().toISOString().slice(0,10)+'.json';if(window.AUREMNative?.saveFile){window.AUREMNative.saveFile(await blobToBase64(blob),fileName,'application/json');productMemoryNotice(`Exported ${payload.count.toLocaleString('en-IN')} remembered product(s) to Downloads/AUREM/${fileName}.`,'good');toast('Exported remembered product data');return;}const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=fileName;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);productMemoryNotice(`Downloaded ${payload.count.toLocaleString('en-IN')} remembered product(s) (${fileName}).`,'good');toast('Remembered product data downloaded');}catch(e){productMemoryNotice('Export failed: '+e.message,'error');toast('Export failed: '+e.message);}}
async function importProductMemory(file){if(!file)return;try{if(file.size>25_000_000)throw Error('Product memory backup exceeds 25 MB.');const lower=String(file.name||'').toLowerCase();let doc=null;if(lower.endsWith('.csv')||lower.endsWith('.xlsx')||lower.endsWith('.zip')){const raw=new Uint8Array(await file.arrayBuffer());const parsed=await parsePortabilityBundle(raw,file.name||'');if(!parsed||!parsed.remembered)throw Error('No remembered product records found in this file.');doc={format:'AUREM_PRODUCT_MEMORY_V1',records:parsed.remembered};}else{const text=await file.text();doc=JSON.parse(text);}const check=validateProductMemoryImport(doc);if(!check.total)return productMemoryNotice('File is valid but contains 0 product records. No changes made.','warn');const msg=[
 'Import Remembered Product Data?',
 `• Total records in file: ${check.total}`,
 `• Matching Bansal CODEs to update: ${check.overwriting}`,
 `• New product preference records to add: ${check.added}`,
 'Audit rack locations and unrelated items will stay untouched.'
].join('\n');
if(!confirm(msg))return;
if(allVerified().length>0&&check.overwriting>0&&confirm('Download a safety backup of your current remembered product data first?')){await exportProductMemory();}
await applyProductMemoryImport(check.validated);
for(const [code,patch]of Object.entries(check.validated)){
 if(state.selected?.[code]){
  if(patch.name)state.selected[code].name=patch.name;
  if(patch.coreSize)state.selected[code].size=patch.coreSize;
  if(patch.qty!==undefined)state.selected[code].qty=patch.qty;
  if(patch.unit!==undefined)state.selected[code].unit=patch.unit;
 }
}
renderProductMemoryStatus();render();renderEanLibrary();
productMemoryNotice(`Imported ${check.total.toLocaleString('en-IN')} remembered product(s): ${check.overwriting} updated, ${check.added} added. Audit locations preserved.`,'good');
toast('Remembered product data imported');
}catch(e){productMemoryNotice('Import rejected: '+(e?.message||'Invalid file.'),'error');toast('Import failed: '+(e?.message||'Invalid file.'))}finally{if($('importProductMemoryFile'))$('importProductMemoryFile').value='';}}
let miniPreviewHandlers={onEdit:null,onFullPreview:null,onClose:null,variants:[],index:0};
function renderMiniPreviewVariant(idx){
 const list=miniPreviewHandlers.variants||[];
 if(!list.length)return;
 const safeIdx=Math.max(0,Math.min(idx,list.length-1));
 miniPreviewHandlers.index=safeIdx;
 const cur=list[safeIdx];
 $('miniPreviewTitle').textContent=cur.title||'Board Preview';
 $('miniPreviewMeta').textContent=cur.meta||'';
 $('miniPreviewStage').innerHTML=cur.svg||'';
 const pager=$('miniPreviewPager');
 if(pager){
  pager.classList.toggle('hidden',list.length<=1);
  if($('miniPreviewCount'))$('miniPreviewCount').textContent=`Board ${safeIdx+1} of ${list.length}`;
  if($('miniPreviewPrev'))$('miniPreviewPrev').disabled=safeIdx===0;
  if($('miniPreviewNext'))$('miniPreviewNext').disabled=safeIdx===list.length-1;
 }
}
function hideMiniPreview(triggerOnClose=false){
 $('auremMiniPreview')?.classList.add('hidden');
 const onCloseCb=triggerOnClose?miniPreviewHandlers.onClose:null;
 miniPreviewHandlers={onEdit:null,onFullPreview:null,onClose:null,variants:[],index:0};
 if(typeof onCloseCb==='function')onCloseCb();
 if(typeof maybeAutoPresentUpdateModal==='function')maybeAutoPresentUpdateModal();
}
function showMiniPreview({title='',meta='',svg='',variants=null,onEdit=null,onFullPreview=null,onClose=null}={}){
 const box=$('auremMiniPreview');
 const normalized=Array.isArray(variants)&&variants.length?variants:(svg?[{title,meta,svg}]:[]);
 if(!box||!normalized.length)return;
 miniPreviewHandlers={onEdit,onFullPreview,onClose,variants:normalized,index:0};
 renderMiniPreviewVariant(0);
 if($('miniPreviewEdit'))$('miniPreviewEdit').classList.toggle('hidden',typeof onEdit!=='function');
 if($('miniPreviewFull'))$('miniPreviewFull').classList.toggle('hidden',typeof onFullPreview!=='function');
 box.classList.remove('hidden');
}
window.auremShowMiniPreview=showMiniPreview;
window.auremHideMiniPreview=()=>hideMiniPreview(false);

function updateImportDatasetBadges(){
 const setBadge=(id,loaded,loadedText='Loaded')=>{
  const el=$(id);if(!el)return;
  el.textContent=loaded?loadedText:'Not Loaded';
  el.classList.toggle('is-loaded',!!loaded);
 };
 setBadge('badgeRegStatus',ready(),'Loaded');
 setBadge('badgeEanStatus',Object.keys(eanLibrary?.aliases||{}).length>0,'Loaded');
 setBadge('badgeMonthlyStatus',(state.focus?.length||0)+(state.permanent?.length||0)>0,'Loaded');
 setBadge('badgeNcFocusStatus',(state.nonCoreFocus?.length||0)>0,'Loaded');
}

function renderImport(){
 syncImportFileLabels();
 updateImportDatasetBadges();
 if(ready()){
  const chip=state.stockFile?`✓ REG-STAT Loaded · ${state.stockFile}`:'✓ REG-STAT Loaded';
  setMessage('importInfo',chip,'good');
  $('importInfo')?.classList.add('compact-import-chip','compact-pill');
 }else{
  setMessage('importInfo','No REG-STAT loaded','warn');
  $('importInfo')?.classList.add('compact-import-chip','compact-pill');
 }
 $('regDataStatus').textContent=ready()?(`REG-STAT: ${state.stockFile||'Loaded'}`+(state.importedAt?' · Updated '+humanDate(state.importedAt):'')):'REG-STAT: Not loaded';
 $('eanLibraryStatus')&&renderEanLibrary();
 renderProductMemoryStatus();
 const coreMemLoaded=(state.focus?.length||0)+(state.permanent?.length||0)>0||!!state.monthlyFile;
 const ncMemLoaded=(state.nonCoreFocus?.length||0)>0||!!state.nonCoreFocusFile;
 const memParts=[];
 memParts.push(coreMemLoaded?`CORE Focus/Perm: ${state.monthlyFile||'Loaded'}${state.monthlyAt?' · '+humanDate(state.monthlyAt):''}`:'CORE Focus/Perm: Not loaded');
 memParts.push(ncMemLoaded?`NON-CORE Focus: ${state.nonCoreFocusFile||'Loaded'}${state.nonCoreFocusAt?' · '+humanDate(state.nonCoreFocusAt):''}`:'NON-CORE Focus: Not loaded');
 $('membershipInfo').textContent=memParts.join(' · ');
}
function renderRecent(){
 const codes=Object.keys(state.selected);
 $('recentCount').textContent=String(codes.length);
 if($('coreRecentRemoveAll'))$('coreRecentRemoveAll').disabled=!codes.length;
 $('recentChevron')&&($('recentChevron').textContent=coreRecentExpanded?'▴':'▾');
 $('recentListToggle')?.setAttribute('aria-expanded',coreRecentExpanded?'true':'false');
 $('recentItems')?.classList.toggle('hidden',!coreRecentExpanded);
 $('recentItems').innerHTML=codes.length?codes.map(code=>{const c=state.selected[code],baseCode=baseKeyOf(code,c),p=state.master?.products?.[baseCode];const isExp=expandedRecentCodes.has(code);const manual=isCoreManualCode(code,c);const incomplete=manual&&isCoreManualIncomplete(code,c).incomplete;const mrp=c.mrpOverride||p?.mrp||'',sp=c.spOverride||p?.retail||'';const fmtLabel=p?boardFormat({...p,mrp,retail:sp},new Set(state.permanent||[]),new Set(state.focus||[]),c.manualFormat||'').format:'';const prov=(c.liveSnapshot?.verified||historyReturnState)?deriveBoardPriceProvenance(c,p,{isHistory:!!historyReturnState}):null;const provTag=prov&&prov.provenance!=='EXCEL_REG_STAT'&&prov.provenance!=='MANUAL'&&prov.provenance!=='UNKNOWN'?` <span class="live-prov-pill ${prov.tone==='live'?'is-live':(prov.tone==='edited'?'is-edited':'is-snap')}">${escape(prov.label)}</span>`:'';const grpCount=coreGroupEntries(baseCode).length;const sizeTag=`<span class="tag compact-size-tag">${escape(c.size)}×${escape(String(c.copies))}${grpCount>1&&!c.isVariant?` · ${grpCount} sizes`:''}</span>`;return `<div class="recent-item compact-item${isExp?' is-expanded':''}"><div class="compact-row-head"><button type="button" class="compact-row-toggle" data-rtoggle="${escape(code)}" aria-expanded="${isExp?'true':'false'}"><span class="compact-row-title">${escape(c.name||p?.name||(manual?'UNFINISHED MANUAL':code))}${provTag}</span>${incomplete?'<span class="manual-badge">INCOMPLETE</span>':(manual?'<span class="manual-badge">MANUAL</span>':'')}${sizeTag}<span class="compact-row-chevron">${isExp?'▴':'▾'}</span></button></div>${isExp?`<div class="compact-row-details"><div class="subline">${manual?'MANUAL (NO CODE)':escape(baseCode)} · MRP ₹${escape(mrp)} · SP ₹${escape(sp)}${fmtLabel?' · '+escape(fmtLabel):''} · ${escape(c.size)} · ${escape(String(c.copies))} copies</div><div class="board-actions"><button data-edit="${escape(code)}">Edit</button><button data-cpreview="${escape(code)}">Preview</button><button data-rdelete="${escape(code)}">Remove</button></div></div>`:''}</div>`;}).join(''):'<p class="quiet">Nothing scanned yet.</p>';
}

function renderScan(){const liveActive=!historyReturnState&&!!window.auremLivePrice?.isLiveActive?.();const yes=ready();const canScan=yes||liveActive;$('scanGuard').classList.toggle('hidden',canScan&&saveOK);if(!saveOK)setMessage('scanGuard','Offline storage is unavailable; do not use for a real floor walk. Open via localhost or HTTPS.','error');

 $('cameraBtn').disabled=!canScan||state.walkStatus==='finished';$('barcodeInput').disabled=!canScan;$('addBarcode').disabled=!canScan||state.walkStatus==='finished';

 const issues=Object.values(state.issues),codes=Object.keys(state.selected);$('statScans').textContent=String(state.totalScans);$('statBoards').textContent=String(codes.length);$('statPending').textContent=String(issues.length);$('pendingBadge').textContent=String(issues.length);

 // Unknown barcodes are counted only; no Pending Review list or resolution requirement.

 $('pendingList').textContent='';

 renderRecent();editorControls();renderWalkInfo();updateCoreUnfinishedUi(partitionCoreWalk().incompleteManualCodes);

}

function allBoardChecks(){
 syncCoreBoardSelections();
 const selSet=activeCoreSelectionSet();
 const codes=Object.keys(state.selected||{});
 if(!codes.length)return'Scan products first.';
 if(!selSet.size)return'Select at least one board in Boards to prepare.';
 const {completedCodes,incompleteManualCodes}=partitionCoreWalk(selSet);
 if(!completedCodes.size){
  return incompleteManualCodes.length
   ?'Complete or remove the unfinished manual entry before printing.'
   :'Select at least one board in Boards to prepare.';
 }
 const srcMap=selections(completedCodes);
 const hasExcelItems=srcMap.some(it=>!isCoreManualCode(it.product.code,it.choice)&&!(it.choice?.liveOnly&&it.choice?.liveSnapshot?.verified));
 if(hasExcelItems&&!ready())return'Import fresh stock and EAN reports first.';
 if(srcMap.some(it=>state.master?.products?.[it.product.baseCode||it.product.code]&&isNonCoreProduct(state.master.products[it.product.baseCode||it.product.code])))return'NON-CORE product found in CORE board list. Remove it before printing.';
 const srcPerms=(historyReturnState&&coreHistoryPriceMode==='latest')?historyReturnState.permanent:state.permanent;
 const srcFocus=(historyReturnState&&coreHistoryPriceMode==='latest')?historyReturnState.focus:state.focus;
 // Focus & Permanent lists are optional — missing reports must never block PDF, print, or WhatsApp sharing.
 for(const it of srcMap){
  if(!String(it.choice.name||'').trim())return`Empty name: ${it.product.code}`;
  if(!Number.isInteger(Number(it.choice.copies))||Number(it.choice.copies)<1||Number(it.choice.copies)>300)return`Invalid copies: ${it.product.code}`;
  if(it.format.error)return`Check MRP/SP for ${it.product.code}`;
  if(boardSvg(it.product,it.format,it.choice).overflow)return`Text cannot fit into two lines: ${it.product.code}`;
 }
 return null;
}
function missingOptionalReportsWarning(){
 if(historyReturnState)return'';
 const missing=[];
 if(!state.focus?.length)missing.push('Focus');
 if(!state.permanent?.length)missing.push('Permanent');
 if(!missing.length)return'';
 return `${missing.join(' & ')} report not imported (optional) — B1G1/B1G2/B2G2 print on PINK, others on WHITE.`;
}

function selectedPrintableCodes(){
 syncCoreBoardSelections();
 return partitionCoreWalk(activeCoreSelectionSet()).completedCodes;
}

function corePrintItems(){
 const base=selections(selectedPrintableCodes());
 return filterCoreBoardItems(base,{sizes:corePrintFilterSizes,types:corePrintFilterTypes});
}

function renderCorePrintFilters(){
 const panel=$('corePrintFilterPanel'),btn=$('corePrintFilterBtn'),badge=$('corePrintFilterBadge'),countEl=$('corePrintFilterCount');
 const activeCount=corePrintFilterSizes.size+corePrintFilterTypes.size;
 if(btn){
  btn.classList.toggle('is-active',activeCount>0||corePrintFilterOpen);
  btn.setAttribute('aria-expanded',corePrintFilterOpen?'true':'false');
 }
 if(badge){
  badge.textContent=String(activeCount);
  badge.classList.toggle('hidden',activeCount===0);
 }
 panel?.classList.toggle('hidden',!corePrintFilterOpen);
 const sizeHost=$('corePrintFilterSizes'),typeHost=$('corePrintFilterTypes');
 const hasLegacy19=Object.values(state.selected||{}).some(ch=>ch?.size==='1/9')||corePrintFilterSizes.has('1/9');
 const filterSizes=hasLegacy19?[...CORE_SELECTABLE_SIZES,'1/9']:CORE_SELECTABLE_SIZES;
 if(sizeHost){
  sizeHost.innerHTML=filterSizes.map(sz=>{
   const on=corePrintFilterSizes.has(sz);
   const lbl=sz==='1/9'?'1/9 (Legacy)':coreSizeLabel(sz);
   return `<label class="print-filter-chip${on?' is-checked':''}"><input type="checkbox" data-pf-size="${escape(sz)}"${on?' checked':''}><span>${escape(lbl)}</span></label>`;
  }).join('');
 }
 if(typeHost){
  typeHost.innerHTML=CORE_FILTER_TYPES.map(tp=>{
   const on=corePrintFilterTypes.has(tp);
   return `<label class="print-filter-chip${on?' is-checked':''}"><input type="checkbox" data-pf-type="${escape(tp)}"${on?' checked':''}><span>${escape(tp)}</span></label>`;
  }).join('');
 }
 if(countEl){
  const allItems=selections(selectedPrintableCodes());
  const matched=filterCoreBoardItems(allItems,{sizes:corePrintFilterSizes,types:corePrintFilterTypes});
  countEl.textContent=activeCount?`${matched.length} of ${allItems.length} board(s) match`:`All ${allItems.length} board(s) included`;
 }
}

function selectedPages(){
 const items=corePrintItems();
 const all=planByPaper(items,state.printMode||'standard',Number(state.saverMargin)||0);
 return state.paperSelection&&state.paperSelection!=='ALL'?all.filter(p=>p.paper===state.paperSelection):all;
}

function renderWalkInfo(){

 $('floorWalkStatus').textContent=state.walkStatus==='finished'?'Finished — reopen with Save Walk.':'Autosaved locally.';

 const hasManual=Object.entries(state.selected||{}).some(([k,c])=>isCoreManualCode(k,c));

 $('finishWalk').disabled=!(ready()||hasManual)||state.walkStatus==='finished';

 $('saveWalk').disabled=!(ready()||hasManual);

}

async function saveWalk(){

 if(!ready()&&!Object.keys(state.selected||{}).length)return toast('Import your reports or tap + Quick Manual.');

 if(state.walkStatus==='finished')state.walkId='FW-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10);

 state.walkStatus='in-progress';

 try{await save();renderScan();toast('Floor walk saved locally. You can resume scanning.');}catch(e){toast('Save failed: '+e.message)}

}

async function chooseUnfinishedWalk(){const d=$('walkDecisionDialog');if(!d)return confirm('Save current unfinished walk before starting a new one? OK=Save, Cancel=Discard')?'save':'discard';return new Promise(resolve=>{const done=v=>{d.close();resolve(v)};d.querySelector('[data-walk-choice="save"]').onclick=()=>done('save');d.querySelector('[data-walk-choice="discard"]').onclick=()=>done('discard');d.querySelector('[data-walk-choice="cancel"]').onclick=()=>done('cancel');d.showModal()})}

async function clearCoreWalk(){if(!confirm('Clear products from this CORE floor walk? Imported stock, corrected names, audit records, custom boards, settings, and history will remain.'))return;state.selected={};state.issues={};state.overrides={};state.totalScans=0;state.duplicates=0;state.walkId='CORE-'+Date.now().toString(36);state.walkStatus='in-progress';editorCode=null;coreBulkUndoSnapshot=null;coreBulkEditOpen=false;await save();renderScan();toast('Current CORE floor walk cleared.')}
async function startCoreWalk(){const has=Object.keys(state.selected||{}).length>0;if(has){const choice=await chooseUnfinishedWalk();if(choice==='cancel')return;if(choice==='save'){try{await archiveCoreWalk('saved')}catch(e){return toast('Could not save this unfinished walk: '+e.message)}}}else if(!confirm('Start a new CORE floor walk?'))return;state.selected={};state.issues={};state.overrides={};state.totalScans=0;state.duplicates=0;state.walkId='CORE-'+Date.now().toString(36);state.walkStatus='in-progress';editorCode=null;coreBulkUndoSnapshot=null;coreBulkEditOpen=false;await save();renderScan();toast('New CORE floor walk started.')}
async function finishWalk(){const part=partitionCoreWalk();if(!part.completedCodes.size){const msg=part.incompleteManualCodes.length?'No completed boards to archive yet. Complete or remove the unfinished manual entry.':'Scan products first.';setMessage('finishNotice',msg,'error');return toast(msg);}const problem=allBoardChecks();if(problem){setMessage('finishNotice',problem,'error');return toast(problem)}const prev=structuredClone(state);try{await archiveCoreWalk('completed');const kept=structuredClone(part.incompleteManualMap);const keptCount=part.incompleteManualCodes.length;state.selected=kept;state.issues={};state.overrides={};state.totalScans=0;state.duplicates=0;state.walkId='CORE-'+Date.now().toString(36);state.walkStatus='in-progress';editorCode=keptCount?part.incompleteManualCodes[0]:null;coreBulkUndoSnapshot=null;coreBulkEditOpen=false;coreSelectedBoardCodes=new Set(part.incompleteManualCodes);coreKnownBoardCodes=new Set(part.incompleteManualCodes);await save();renderScan();renderBoards();const doneMsg=keptCount?`Completed boards archived (${part.completedCodes.size}). ${formatIncompleteManualWarning(keptCount)}`:'Floor walk archived to HISTORY. A new empty walk is ready.';setMessage('finishNotice',doneMsg,keptCount?'warn':'good');toast(doneMsg)}catch(e){state=prev;renderScan();renderBoards();toast('History save failed; the active floor walk is still available. '+e.message)}}

function transferPayload(){

 const prices={},sourcePrices={};for(const code of Object.keys(state.selected)){const ch=state.selected[code],baseCode=baseKeyOf(code,ch),p=selectedProduct(code),f=boardFormat(p,new Set(state.permanent),new Set(state.focus),ch.manualFormat||'');prices[code]={mrp:p.mrp,retail:p.retail,focus:f.focus,permanent:f.permanent};const raw=state.master?.products?.[baseCode];if(raw)sourcePrices[code]={mrp:raw.mrp,retail:raw.retail};}

 return{sessionId:state.walkId,deviceId:getMobileId(),sentAt:new Date().toISOString(),stockFile:state.stockFile,eanFile:state.eanFile,importedAt:state.importedAt,monthlyFile:state.monthlyFile,monthlyAt:state.monthlyAt,pendingCount:Object.keys(state.issues).length,selected:structuredClone(state.selected),prices,sourcePrices};

}

function getMobileId(){let id=localStorage.getItem('aurem-mobile-id');if(!id){id='MOB-'+Math.random().toString(36).slice(2,13).toUpperCase();localStorage.setItem('aurem-mobile-id',id)}return id}

function pairingFromUrl(text){

 try{const u=new URL(text);if(!/^https?:$/.test(u.protocol)||!u.searchParams.get('pair')||!u.searchParams.get('pc'))throw Error('Not a valid AUREM pairing URL');

 return{base:u.origin,token:u.searchParams.get('pair'),id:u.searchParams.get('pc')};}catch{throw Error('Scan the PC QR code using your phone camera, or paste the full pairing link.');}

}

async function applyPair(text){

 const p=pairingFromUrl(text);

 const r=await fetch(p.base+'/api/status',{cache:'no-store'});

 if(!r.ok)throw Error('PC service could not be reached. Confirm both devices use the same Wi-Fi.');

 const st=await r.json();if(st.server!=='AUREM_PC_V3'||st.pcId!==p.id)throw Error('Pairing QR does not match the receiving PC.');

 state.pairedPc=p;await save();renderLink();toast('Paired to '+p.id);return p;

}

function renderLink(){if(!$('linkStatus'))return;

 $('linkStatus').textContent=state.pairedPc?`Connected to ${state.pairedPc.id} — ready when this walk is finished`:location.protocol==='file:'?'QR pairing is not available in the standalone file. Open AUREM PC using START_AUREM_PC_WINDOWS.bat first.':'Not paired yet — scan the QR on AUREM PC with your phone Camera app.';

 $('linkStatus').className='notice '+(state.pairedPc?'good':'warn');

 $('sendPc').disabled=state.walkStatus!=='finished'||!state.pairedPc;

 $('pcSide').classList.toggle('hidden',!localPc);

}

async function sendPc(){

 const problem=allBoardChecks();if(problem)return toast(problem);

 if(state.walkStatus!=='finished')return toast('Finish Floor Walk first.');

 if(!state.pairedPc)return toast('Pair your mobile with AUREM PC first.');

 const btn=$('sendPc');btn.disabled=true;btn.textContent='Sending over Wi-Fi…';

 try{

  const payload={...transferPayload(),pairToken:state.pairedPc.token};

  const res=await fetch(state.pairedPc.base+'/api/receive',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});

  const out=await res.json();if(!res.ok)throw Error(out.error||'PC refused transfer');

  setMessage('transferNotice',out.status==='duplicate'?`PC already has floor walk ${out.sessionId}. No duplicate created.`:`PC ${out.pcId} acknowledged floor walk ${out.sessionId}. Open AUREM PC inbox.`, 'good');

  toast('PC received your floor walk.');

 }catch(e){setMessage('transferNotice','Transfer failed; floor walk stays saved on mobile. '+e.message,'error');toast('Send failed: '+e.message)}

 finally{btn.textContent='Send to PC →';renderLink()}

}

async function setupPcReceiver(){

 try{const r=await fetch('/api/status',{cache:'no-store'});if(!r.ok)return;const ob=await r.json();if(ob.server!=='AUREM_PC_V3')return;

  pcService=true;localPc=!!ob.local;

  if(localPc){

   const pair=await(await fetch('/api/pairing',{cache:'no-store'})).json();

   $('pcIdText').textContent=`PC device ID: ${pair.pcId} · Scan QR with phone camera to connect automatically`;window.auremPairLink=pair.pairUrl;

   $('pairQr').innerHTML=pair.qr?`<img src="${pair.qr}" alt="Scan this QR with your phone camera to pair AUREM" width="225" height="225">`:'<p class="quiet">QR could not be generated; use the manual pairing link below.</p>';

   refreshInbox();

  }

  if(location.search.includes('pair=')){

   try{const here=new URL(location.href);await applyPair(here.href);history.replaceState(null,'',here.pathname);}catch(e){setMessage('transferNotice',e.message,'error')}

  }

  renderLink();

 }catch(e){renderLink()}

}

async function refreshInbox(){

 if(!localPc)return;

 try{const r=await fetch('/api/inbox',{cache:'no-store'});const data=await r.json();$('pcInbox').innerHTML=data.sessions.length?data.sessions.map(x=>`<div class="board-item"><div><strong>${escape(x.id)}</strong><div class="subline">${escape(x.deviceId)} · ${x.products} products · ${escape(x.receivedAt||'')}</div></div><button data-inbox="${escape(x.id)}">Load for review</button></div>`).join(''):'<p class="quiet">No received floor walks yet.</p>'}catch(e){toast('PC inbox unavailable: '+e.message)}

}

async function loadReceivedSession(incoming){

  if(incoming.kind==='noncore'){if(typeof window.auremLoadNonCoreSession!=='function')throw Error('Non-Core receiver unavailable');await window.auremLoadNonCoreSession(incoming);return;}

  if(!ready())throw Error('Import fresh REG-STAT and ITEM_EANS on the PC before loading the received walk.');

  if(state.stockFile!==incoming.stockFile||state.eanFile!==incoming.eanFile)throw Error('PC report file names differ from mobile snapshot; import matching fresh files.');

  if(!incoming.sourcePrices)throw Error('Received session lacks its unmodified stock-price snapshot.');

  if(!Array.isArray(state.focus)||!state.focus.length||!state.permanent.length)throw Error('Load valid Focus/Permanent lists on PC first.');

  const changes=[];

  for(const[code,snap]of Object.entries(incoming.prices||{})){

   const base=state.master.products[code];if(!base){changes.push(`${code} missing`);continue;}

   const raw=incoming.sourcePrices[code];if(!raw||parseMoneyCents(base.mrp)!==parseMoneyCents(raw.mrp)||parseMoneyCents(base.retail)!==parseMoneyCents(raw.retail))changes.push(`${code} fresh-stock price mismatch`);

   const ch=incoming.selected[code];const mrp=ch.mrpOverride||base.mrp,retail=ch.spOverride||base.retail;

   if(parseMoneyCents(mrp)!==parseMoneyCents(snap.mrp)||parseMoneyCents(retail)!==parseMoneyCents(snap.retail))changes.push(`${code} price mismatch`);

   if(state.focus.includes(code)!==snap.focus||state.permanent.includes(code)!==snap.permanent)changes.push(`${code} Focus/Permanent mismatch`);

  }

  if(changes.length)throw Error('PC validation blocked: '+changes.slice(0,4).join('; ')+(changes.length>4?` +${changes.length-4} more`:''));

  if(Object.keys(incoming.selected||{}).length!==Object.keys(incoming.prices||{}).length)throw Error('Incomplete transferred price snapshot.');

  if(Object.keys(incoming.selected||{}).some(code=>isNonCoreProduct(state.master.products[code])))throw Error('Received CORE session contains NON-CORE product(s); transfer blocked.');

  if(!confirm(`Load received floor walk ${incoming.sessionId} (${Object.keys(incoming.selected).length} products)? Current active PC scan selections will be replaced.`))return;

  state.selected=incoming.selected;state.walkId=incoming.sessionId;state.walkStatus='finished';state.issues={};state.totalScans=Object.keys(state.selected).length;

  await save();previewPage=0;selectTab('boards');render();setMessage('transferNotice',`Received floor walk ${incoming.sessionId} loaded and prices cross-checked. Check A4 previews before printing.`,'good');



}

async function loadInbox(id){

 if(!localPc)return toast('Open on PC to load received sessions.');

 try{const res=await fetch('/api/inbox/'+encodeURIComponent(id),{cache:'no-store'});const incoming=await res.json();await loadReceivedSession(incoming);

 }catch(e){setMessage('transferNotice','Unable to load: '+e.message,'error');toast(e.message)}

}

async function exportWalk(){

 if(!ready()||!Object.keys(state.selected).length)return toast('Scan products before exporting a floor walk.');

 if(state.walkStatus!=='finished')return toast('Finish Floor Walk before exporting.');

 const ob=transferPayload(),blob=new Blob([JSON.stringify(ob,null,2)],{type:'application/json'}),fileName=`AUREM_${ob.sessionId}.json`;

 if(window.AUREMNative?.saveFile){

  try{const base64=await blobToBase64(blob);window.AUREMNative.saveFile(base64,fileName,'application/json');toast('Saving session to Downloads/AUREM…');}catch(e){toast('Export failed: '+e.message)}

  return;

 }

 const u=URL.createObjectURL(blob),link=document.createElement('a');

 link.href=u;link.download=fileName;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(u),8000);toast('Floor-walk backup exported.');

}

async function importWalkFile(file){

 if(!file)return;

 try{if(file.size>2000000)throw Error('Session file is too large.');

 const incoming=JSON.parse(await file.text());

 if(!/^FW-[a-zA-Z0-9-]{6,70}$/.test(incoming.sessionId||''))throw Error('Not an AUREM session');

 if(!incoming.prices||!incoming.sourcePrices||!incoming.selected)throw Error('Incomplete session or unresolved unknown scans.');

 await loadReceivedSession(incoming);

 }catch(e){setMessage('transferNotice','Offline import failed: '+e.message,'error');toast(e.message)}

}



// Added Core helpers: never overwrite the user-approved SVG or price algorithms.

function focusCounts(){

 const list=[...new Set((state.focus||[]).map(normalizeBansal))];

 const found=list.filter(code=>!!state.master?.products?.[code]);

 return{total:list.length,found,missing:list.filter(code=>!state.master?.products?.[code]),newCodes:found.filter(code=>!state.selected[code])};

}

async function addAllFocus(){

 if(!ready()||!state.focus.length||!state.permanent.length)return toast('Import fresh stock/EAN and Focus/Permanent lists first.');

 if(state.walkStatus==='finished')return toast('Click Save Floor Walk in Scan to reopen editing.');

 const c=focusCounts();if(!c.newCodes.length)return toast(c.missing.length?'No Focus products found in current stock; nothing added.':'All available Focus products are already on Boards.');

 const eligible=c.newCodes.filter(code=>!isNonCoreProduct(state.master.products[code]));if(!eligible.length)return toast('No CORE Focus products remain after REG-STAT MAIN CODE classification.');for(const code of eligible)state.selected[code]=initialChoice(code);

 try{await save();previewPage=0;renderScan();renderBoards();setMessage('focusBulkNotice','B1G1/B1G2/B2G2 = PINK · Focus = YELLOW · Others = WHITE','good');toast('CORE Focus boards added. Review before printing.')}

 catch(e){toast('Could not save Focus list: '+e.message)}

}

function renderCoreBoardMatches(){/* Consolidated into #coreBoardSearch */}
function openBoardQuickEdit(code){const c=state.selected[code];if(!c)return;if(!isCoreManualCode(code,c)&&!ready())return;if(state.walkStatus==='finished'&&!historyReturnState)return toast('Reopen the floor walk before editing.');quickEditCode=code;$('quickEditTitle').textContent='Quick edit · '+(isCoreManualCode(code,c)?'MANUAL CORE':baseKeyOf(code,c))+(c.isVariant?` (${coreSizeLabel(c.size)})`:'');$('quickName').value=c.name;if($('quickManualFormat'))$('quickManualFormat').value=normalizeManualCoreFormat(c.manualFormat||'');const qSizeEl=$('quickSize');if(qSizeEl){const leg=qSizeEl.querySelector('option[value="1/9"]');if(c.size==='1/9'&&!leg){const o=document.createElement('option');o.value='1/9';o.textContent='1/9 (Legacy)';qSizeEl.insertBefore(o,qSizeEl.querySelector('option[value="1/8"]')||null);}else if(c.size!=='1/9'&&leg)leg.remove();qSizeEl.value=c.size;}$('quickCopies').value=c.copies;$('quickQty').value=c.qty||'';$('quickUnit').value=['KG','G','LTR','ML','NOS'].includes(c.unit)?c.unit:'';if($('quickMrp'))$('quickMrp').value=c.mrpOverride??'';if($('quickSp'))$('quickSp').value=c.spOverride??'';if($('quickStyle20'))$('quickStyle20').value=c.style20==='standard'?'standard':'mahir';$('quickStyle20Wrap')?.classList.toggle('hidden',c.size!=='1/20');$('boardQuickEdit')?.classList.remove('hidden');$('quickBoardForm')?.classList.remove('hidden');$('boardQuickEdit')?.scrollIntoView({behavior:'smooth',block:'nearest'});}
async function deleteQuickEditBoard(){const code=quickEditCode;if(!code||!state.selected[code])return;const c=state.selected[code],name=c.name||baseKeyOf(code,c);const promptMsg=historyReturnState?`Delete this board variant from this saved walk view?\n\n${name}\nSize: ${coreSizeLabel(c.size)} · Copies: ${c.copies}`:`Delete this board variant?\n\n${name}\nSize: ${coreSizeLabel(c.size)} · Copies: ${c.copies}`;if(!confirm(promptMsg))return;const rem=removeBoardKeyPreservingGroup(state.selected,code,baseKeyOf);state.selected=rem.nextMap;coreSelectedBoardCodes.delete(code);coreHistorySelectedCodes.delete(code);coreKnownBoardCodes.delete(code);if(editorCode===code)editorCode=rem.promotedKey||null;quickEditCode=null;$('boardQuickEdit')?.classList.add('hidden');if(!historyReturnState){try{await save();}catch(e){return toast('Delete failed: '+e.message);}}previewPage=0;renderScan();renderBoards();toast('Board variant deleted.');}
async function saveBoardQuickEdit(){const code=quickEditCode;if(!code||!state.selected[code])return;const c=state.selected[code],baseCode=baseKeyOf(code,c),manual=isCoreManualCode(code,c);if(!manual&&!ready())return;if(state.walkStatus==='finished'&&!historyReturnState)return toast('Reopen the floor walk before editing.');const name=$('quickName').value.trim().replace(/\s+/g,' ').toUpperCase(),qty=$('quickQty').value.trim(),unit=$('quickUnit').value,size=$('quickSize').value,copies=Number($('quickCopies').value),manualFormat=normalizeManualCoreFormat($('quickManualFormat')?.value ?? c.manualFormat ?? ''),mrpOverride=$('quickMrp')?$('quickMrp').value.trim():(c.mrpOverride??''),spOverride=$('quickSp')?$('quickSp').value.trim():(c.spOverride??''),style20=$('quickStyle20')?$('quickStyle20').value:(c.style20||'mahir');if(!name)return toast('Board name cannot be empty.');if(qty&&(!/^\d+(?:\.\d+)?$/.test(qty)||Number(qty)<=0))return toast('Enter a positive total quantity.');if(!CORE_SELECTABLE_SIZES.includes(size)&&!(size==='1/9'&&c.size==='1/9'))return toast('Select a valid board size.');if(!Number.isInteger(copies)||copies<1||copies>300)return toast('Copies must be a whole number between 1 and 300.');if(mrpOverride&&parseMoneyCents(mrpOverride)===null)return toast('Enter a valid MRP override.');if(spOverride&&(parseMoneyCents(spOverride)===null||parseMoneyCents(spOverride)<=0))return toast('Enter a valid Selling Price override.');const choice={...c,name,qty,unit,size,copies,manualFormat,mrpOverride,spOverride,style20},baseProd=selectedProduct(code),product={...baseProd,name,mrp:mrpOverride||baseProd.mrp,retail:spOverride||baseProd.retail};const fmt=boardFormat(product,new Set(state.permanent),new Set(state.focus),manualFormat);if(fmt.error)return toast(fmt.detail||'Check board pricing and type.');const rendered=boardSvg(product,fmt,choice);if(rendered?.overflow)return toast('Name does not fit the original board. Shorten the name; nothing changed.');state.selected[code]=choice;setLastCoreSize(size);if(!manual&&state.master?.products?.[baseCode]){if(name!==state.master.products[baseCode].name)state.nameOverrides[baseCode]=name;else delete state.nameOverrides[baseCode];}try{if(!historyReturnState&&!manual&&!choice.isVariant&&/^\d{9}$/.test(baseCode))await saveVerified(baseCode,{name,qty,unit,size,coreSize:size,kind:'core'});if(!historyReturnState)await save();quickEditCode=null;$('boardQuickEdit')?.classList.add('hidden');renderScan();renderBoards();if(rendered){showMiniPreview({kind:'core',code,title:name,meta:`${fmt.detail||fmt.format} · SP ₹${money(fmt.spCents)} · ${coreSizeLabel(size)} · ${copies} copy/copies`,variants:[{kind:'core',code,title:name,meta:`${fmt.detail||fmt.format} · SP ₹${money(fmt.spCents)} · ${coreSizeLabel(size)} · ${copies} copy/copies`,svg:rendered.svg}],svg:rendered.svg,onEdit:cur=>openBoardQuickEdit(cur?.code||code),onFullPreview:cur=>{previewCode=cur?.code||code;renderBoards();$('boardPreview')?.scrollIntoView({behavior:'smooth',block:'nearest'});}});}toast(historyReturnState?'Board updated in saved walk view. Tap Save Changes to keep.':'Board saved.')}catch(e){toast('Save failed: '+e.message)}}
function printHistoryJob(pages){

 const ids=new Set();for(const page of pages)for(const it of page.items)ids.add(it.product.code);

 const items=selections().filter(it=>ids.has(it.product.code));

 return{id:'PRINT-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,8),createdAt:Date.now(),paper:state.paperSelection||'ALL',mode:state.printMode||'standard',margin:Number(state.saverMargin)||0,pages:pages.length,boards:items.map(it=>({code:it.product.code,baseCode:it.product.baseCode||it.product.code,isManual:!!it.choice?.isManual,name:it.choice.name,choice:structuredClone(it.choice),mrp:it.product.mrp,retail:it.product.retail,focus:it.format.focus,permanent:it.format.permanent}))};

}

async function recordPrintJob(pages){
 if(historyReturnState)return;
 const record=printHistoryJob(pages);if(!record.boards.length)return;

 state.printHistory=[record,...(state.printHistory||[])].slice(0,200);

 try{await saveHistory();renderPrintHistory();updateHistoryCountsBanner();}catch(e){setMessage('historyNotice','Print dialog opened, but local print-history save FAILED: '+e.message,'error')}

}

function renderPrintHistory(){
 const all=state.printHistory||[];
 const list=all.filter(x=>!historyDateFilterVal||localIsoDate(x.createdAt)===historyDateFilterVal);
 if($('historyCount'))$('historyCount').textContent=(historyDateFilterVal?`${list.length}/${all.length}`:all.length)+' jobs';
 if($('historyList'))$('historyList').innerHTML=list.length?list.map(x=>`<div class="history-item"><div class="compact-history-job"><div><strong>${escape(humanDate(x.createdAt))}</strong><div class="subline">${escape(x.paper)} · ${escape(x.mode)} · ${escape(String(x.pages))} A4 · ${escape(String(x.boards?.length||0))} boards</div></div><button data-reuse-history="${escape(x.id)}">Load All</button></div><details class="correction"><summary>Single board from this job</summary><label class="field">Choose board<select data-history-product="${escape(x.id)}">${(x.boards||[]).map(it=>`<option value="${escape(it.code)}">${escape(it.name)} · ${it.isManual?'MANUAL':escape(it.baseCode||it.code)} · ${escape(it.choice.size==='1/9'?'1/9 (Legacy)':coreSizeLabel(it.choice.size))}</option>`).join('')}</select></label><button data-reuse-one="${escape(x.id)}">Load selected board</button></details></div>`).join(''):'<p class="quiet">No CORE print history matches.</p>';
}

async function reusePrintJob(id,onlyCode=null){

 const job=(state.printHistory||[]).find(x=>x.id===id);if(!job)return toast('History record not found.');

 const existing=(job.boards||[]).filter(x=>!onlyCode||x.code===onlyCode);
 const hasCoded=existing.some(x=>!(x.isManual||x.choice?.isManual||String(x.code||'').startsWith('MANUAL-CORE-')));
 if(hasCoded&&(!ready()||!state.focus.length||!state.permanent.length))return toast('Import fresh stock, EAN and Focus/Permanent lists to validate coded historic boards.');

 const available=existing.filter(x=>(x.isManual||x.choice?.isManual||String(x.code||'').startsWith('MANUAL-CORE-'))||!!state.master?.products?.[baseKeyOf(x.code,x.choice)]);
 const missing=existing.filter(x=>!available.includes(x));

 if(!available.length)return toast('None of these historic products exists in the current stock file.');

 const changed=available.filter(x=>{if(x.isManual||x.choice?.isManual)return false;const bc=baseKeyOf(x.code,x.choice),p=state.master.products[bc];return parseMoneyCents(p.mrp)!==parseMoneyCents(x.mrp)||parseMoneyCents(p.retail)!==parseMoneyCents(x.retail)||state.focus.includes(bc)!==x.focus||state.permanent.includes(bc)!==x.permanent;});

 const msg=`Load ${available.length} historic boards and REPLACE the ${Object.keys(state.selected).length} boards currently selected?${changed.length?' '+changed.length+' item(s) have price or Focus/Permanent changes and will be recalculated.':''}${missing.length?' '+missing.length+' CODE(s) missing from the latest stock report: '+missing.slice(0,15).map(x=>x.code).join(', ')+(missing.length>15?' …':''):''} Continue?`;

 if(!confirm(msg))return;

 const next={};for(const item of available){const manual=!!(item.isManual||item.choice?.isManual||String(item.code||'').startsWith('MANUAL-CORE-'));if(manual){next[item.code]={...structuredClone(item.choice),isManual:true,name:String(item.choice?.name||item.name||'MANUAL BOARD').trim(),mrpOverride:item.choice?.mrpOverride??item.mrp??'',spOverride:item.choice?.spOverride??item.retail??''};}else{const bc=baseKeyOf(item.code,item.choice),p=state.master.products[bc];const c={...initialChoice(bc),...structuredClone(item.choice),baseCode:bc,mrpOverride:'',spOverride:''};if(!c.name?.trim())c.name=p.name;next[item.code]=c;}}

 state.selected=next;state.issues={};state.totalScans=available.length;state.duplicates=0;state.walkStatus='in-progress';state.walkId='FW-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10);

 state.printMode=job.mode==='saver'?'saver':'standard';state.saverMargin=[0,1,2,3].includes(job.margin)?(job.margin||3):3;state.paperSelection=['WHITE','YELLOW','PINK','ALL'].includes(job.paper)?job.paper:'ALL';

 for(const item of available){const manual=!!(item.isManual||item.choice?.isManual);if(manual)continue;const bc=baseKeyOf(item.code,item.choice),name=next[item.code].name;if(name!==state.master.products[bc].name)state.nameOverrides[bc]=name;else delete state.nameOverrides[bc]}

 try{await save();previewPage=0;quickEditCode=null;$('boardQuickEdit')?.classList.add('hidden');document.querySelectorAll('input[name=printMode]').forEach(x=>x.checked=x.value===state.printMode);document.querySelectorAll('input[name=paperSelection]').forEach(x=>x.checked=x.value===state.paperSelection);$('marginGroup').classList.toggle('hidden',state.printMode!=='saver');$('saverMargin').value=String(state.saverMargin);setAppMode('core');selectTab('boards');render();toast('Historic boards restored.');}

 catch(e){toast('Could not save restored boards: '+e.message)}

}

function renderBoards(){
 syncCoreBoardSelections();
 const selSet=activeCoreSelectionSet();
 const codes=Object.keys(state.selected),valid=ready(),hasManual=codes.some(c=>isCoreManualCode(c,state.selected[c]));const f=focusCounts();$('focusBulkCount').textContent=`${f.found.length} available`; $('addAllFocus').disabled=!valid||!state.focus.length||!state.permanent.length||state.walkStatus==='finished'||!!historyReturnState;$('historyViewBanner')?.classList.toggle('hidden',!historyReturnState);if(historyReturnState)syncCoreHistoryUi();if(!quickEditCode)$('boardQuickEdit')?.classList.add('hidden');renderPrintHistory();$('selectedCount').textContent=String(codes.length);$('boardGuard').classList.toggle('hidden',codes.length>0&&(valid||hasManual));
 const selectedCount=codes.filter(c=>selSet.has(c)).length;
 if($('coreBoardsSelSummary'))$('coreBoardsSelSummary').textContent=`${selectedCount} / ${codes.length} selected`;
 if($('coreBoardsSelectToggle')){
  $('coreBoardsSelectToggle').disabled=!codes.length;
  $('coreBoardsSelectToggle').textContent=(codes.length&&selectedCount===codes.length)?'Deselect All':'Select All';
 }
 if($('coreBoardsRemoveAll'))$('coreBoardsRemoveAll').disabled=!codes.length||(state.walkStatus==='finished'&&!historyReturnState);
 if($('coreBulkEditToggle')){
  const bulkDisabled=!codes.length||(state.walkStatus==='finished'&&!historyReturnState);
  $('coreBulkEditToggle').disabled=bulkDisabled;
  if(bulkDisabled)coreBulkEditOpen=false;
  $('coreBulkEditToggle').setAttribute('aria-expanded',coreBulkEditOpen?'true':'false');
 }
 $('coreBulkEditPanel')?.classList.toggle('hidden',!coreBulkEditOpen||!codes.length);
 if($('coreBulkUndoBtn')){
  const hasUndo=Array.isArray(coreBulkUndoSnapshot)&&coreBulkUndoSnapshot.length>0;
  $('coreBulkUndoBtn').disabled=!hasUndo;
  $('coreBulkUndoBtn').classList.toggle('hidden',!hasUndo);
 }
 const q=($('coreBoardSearch')?.value||'').trim().toLowerCase();
 const shouldShowDrawer=coreBoardsListOpen||Boolean(q);
 $('coreBoardsDrawer')?.classList.toggle('hidden',!shouldShowDrawer);
 if($('coreBoardsToggleBtn')){
  $('coreBoardsToggleBtn').textContent=shouldShowDrawer?`Hide All (${codes.length})`:`View All (${codes.length})`;
  $('coreBoardsToggleBtn').setAttribute('aria-expanded',shouldShowDrawer?'true':'false');
 }

 const visibleList=selections().filter(it=>!q||it.product.code.toLowerCase().includes(q)||(it.product.baseCode||'').toLowerCase().includes(q)||it.choice.name.toLowerCase().includes(q));
 $('boardList').innerHTML=!codes.length?'<p class="quiet">No boards yet. Scan a product or tap + Quick Manual first.</p>':(visibleList.length?visibleList.map(it=>{const code=it.product.code,baseCode=it.product.baseCode||code,manual=isCoreManualCode(code,it.choice),incomplete=manual&&isCoreManualIncomplete(code,it.choice).incomplete,isExp=expandedCoreBoardCodes.has(code),paperTag=corePaperLabel(it.format),szText=it.choice.size==='1/9'?'1/9 (Legacy)':coreSizeLabel(it.choice.size),styleStr=it.choice.size==='1/20'?' '+(it.choice.style20==='mahir'&&['B1G1','B1G2','B2G2'].includes(it.format.format)?'Mahir’s Style':'Standard'):'';const checked=selSet.has(code);const histControls=`<div class="hist-row-inline"><label class="hist-check-label"><input type="checkbox" data-cboard-check="${escape(code)}" ${checked?'checked':''} aria-label="Include ${escape(it.choice.name)}"></label>${historyReturnState?`<input type="number" class="hist-copies-input" min="1" max="300" step="1" data-cboard-copies="${escape(code)}" value="${escape(String(it.choice.copies||1))}" aria-label="Copies">`:''}</div>`;return `<div class="board-item compact-item${isExp?' is-expanded':''}"><div class="compact-row-head">${histControls}<button type="button" class="compact-row-toggle" data-btoggle="${escape(code)}" aria-expanded="${isExp?'true':'false'}"><span class="compact-row-title">${escape(it.choice.name||(manual?'UNFINISHED MANUAL':baseCode))}</span>${incomplete?'<span class="manual-badge">INCOMPLETE</span>':(manual?'<span class="manual-badge">MANUAL</span>':'')}<span class="tag compact-size-tag">${escape(szText)}×${escape(String(it.choice.copies))}</span><span class="compact-row-chevron">${isExp?'▴':'▾'}</span></button></div>${isExp?`<div class="compact-row-details"><div class="subline">${manual?'MANUAL (NO CODE)':escape(baseCode)}${it.product.mrp?` · MRP ₹${escape(it.product.mrp)}`:''} · SP ₹${escape(it.product.retail)} · ${escape(it.format.format)}${it.choice.manualFormat?' (Manual)':''} · ${escape(szText)}${styleStr} · ${escape(String(it.choice.copies))} copies · ${paperTag}</div><div class="board-actions"><button data-quick="${escape(code)}">Edit</button><button data-cpreview="${escape(code)}">Preview</button><button data-delete="${escape(code)}">Remove</button></div></div>`:''}</div>`;}).join(''):'<p class="quiet">No boards match that search.</p>');

 renderCorePrintFilters();
 const {incompleteManualCodes}=partitionCoreWalk();
 updateCoreUnfinishedUi(incompleteManualCodes);
 const skippedMsg=formatIncompleteManualWarning(incompleteManualCodes.length);
 const optMissingMsg=missingOptionalReportsWarning();
 const softWarn=[skippedMsg,optMissingMsg].filter(Boolean).join(' · ');
 const problem=allBoardChecks();
 let filteredPages=[];
 let layoutErr='';
 if(codes.length&&(valid||hasManual)){try{filteredPages=selectedPages();}catch(e){layoutErr=e.message;}}
 const hasActiveFilter=corePrintFilterSizes.size>0||corePrintFilterTypes.size>0;
 const noMatchMsg=(!problem&&!layoutErr&&codes.length&&filteredPages.length===0)?(hasActiveFilter?'No boards match the selected Size / Type print filters.':'No completed boards in this paper group.'):'';
 const exportBlocked=!!problem||!!layoutErr||filteredPages.length===0;
 $('downloadTestPdf').disabled=exportBlocked;$('printReview').disabled=exportBlocked;if($('shareWhatsAppBtn'))$('shareWhatsAppBtn').disabled=exportBlocked;setMessage('pdfWarning',problem||layoutErr||noMatchMsg||(softWarn?`Ready · ${softWarn}`:'Ready · verify paper & preview'),(problem||layoutErr)?'error':((noMatchMsg||softWarn)?'warn':'good'));
 $('pdfWarning')?.classList.add('compact-pill');

 if(!codes.length||(!valid&&!hasManual)){$('boardPreview').innerHTML='<p class="quiet">A4 preview will appear here.</p>';$('previewPosition').textContent='0 / 0';$('previewProduct').textContent='';$('previousBoard').disabled=true;$('nextBoard').disabled=true;return;}

 if(layoutErr){setMessage('previewWarning','Layout cannot be generated: '+layoutErr,'error');return;}
 const pages=filteredPages;if(!pages.length){$('boardPreview').innerHTML=`<p class="quiet">${escape(noMatchMsg||'No completed boards in this paper group.')}</p>`;$('previewPosition').textContent='0 / 0';$('previewProduct').textContent=noMatchMsg||'No completed products in the chosen paper group.';$('previousBoard').disabled=true;$('nextBoard').disabled=true;setMessage('previewWarning',noMatchMsg||'No matching boards.','warn');return;}if(previewCode){const idx=pages.findIndex(p=>p.items.some(i=>i.product.code===previewCode));if(idx>=0)previewPage=idx;previewCode=null;}previewPage=Math.max(0,Math.min(previewPage,pages.length-1));const page=pages[previewPage];$('boardPreview').innerHTML=a4Svg(page,{watermark:false,showSafeGuide:true,interactive:true});$('previewPosition').textContent=`${previewPage+1} / ${pages.length}`;

 $('previewProduct').textContent=`${page.paper} paper · ${page.mode==='saver'?'Page Saver':(coreSizeLabel(page.size)+' Standard')} · ${page.items.length} boards on this sheet`;

 $('previousBoard').disabled=previewPage===0;$('nextBoard').disabled=previewPage===pages.length-1;

 setMessage('previewWarning',problem?`REVIEW: ${problem}`:(softWarn?softWarn:'Preview is ready. Confirm lettering and physical print size before printing.'),problem?'warn':(softWarn?'warn':'good'));

}

async function shareWhatsApp(){if(!(await window.auremEnsureOwnerAccess()))return;const problem=allBoardChecks();if(problem)return toast(problem);const b=$('shareWhatsAppBtn');if(b)b.disabled=true;
 try{
  const pages=selectedPages();if(!pages.length)throw Error("No boards in this paper group");
  toast("Generating PDF for WhatsApp…");
  const srcs=corePrintItems();
  const {descriptors,planningMs}=coreBoardPdfDescriptors(srcs,pages);
  const fileName="AUREM_"+(state.paperSelection||"ALL")+"_BOARDS.pdf";
  const res=await exportDescriptorPdf({
   keyPrefix:'core',
   descriptors,
   planningMs,
   action:'share',
   fileName,
   targetPackage:'whatsapp'
  });
  if(window.AUREMNative){toast(res.cached?"Opening WhatsApp with cached PDF…":"Opening WhatsApp with PDF…");}
  else{toast("WhatsApp sharing is active in the installed Android app.");}
  logEvent('INFO','export','share_whatsapp',{result:'ok',detail:`pages=${pages.length} paper=${state.paperSelection||'ALL'} cached=${Boolean(res.cached)}`});
 }catch(e){logEvent('ERROR','export','share_whatsapp',{result:'failed',detail:e?.message||String(e)});toast("WhatsApp share failed: "+e.message)}finally{if(b)b.disabled=false}
}

async function downloadPdf(){if(!(await window.auremEnsureOwnerAccess()))return;const problem=allBoardChecks();if(problem)return toast(problem);const b=$('downloadTestPdf');b.disabled=true;b.textContent='Generating PDF…';
 try{
  const pages=selectedPages();if(!pages.length)throw Error('No boards in this paper group');
  const pdfStarted=performance.now();
  const srcs=corePrintItems();
  const {descriptors,planningMs}=coreBoardPdfDescriptors(srcs,pages);
  const fileName='AUREM_'+(state.paperSelection||'ALL')+'_BOARDS.pdf';
  let pipeline=null;
  const res=await exportDescriptorPdf({
   keyPrefix:'core',
   descriptors,
   planningMs,
   action:'save',
   fileName,
   onProgress:(cur,n,metrics)=>{
    pipeline=metrics||pipeline;
    b.textContent=metrics?.stage==='complete'?`Ready · ${((metrics.bytes||0)/1024).toFixed(0)} KB`:`Page ${cur} of ${n}…`;
   }
  });
  const totalSec=((performance.now()-pdfStarted)/1000).toFixed(2);
  b.textContent=`PDF ready · ${totalSec}s`;
  if(pipeline||res.diagnostics)console.info('AUREM PDF stage timings',res.diagnostics||pipeline);
  logEvent('INFO','export','save_pdf',{durationMs:Math.round(Number(totalSec)*1000),result:'ok',detail:`pages=${pages.length} paper=${state.paperSelection||'ALL'} cached=${Boolean(res.cached)}`});
  toast(res.cached?'Saved cached PDF to Downloads/AUREM…':(window.AUREMNative?'Saving PDF to Downloads/AUREM…':'AUREM PDF saved.'));
 }catch(e){logEvent('ERROR','export','save_pdf',{result:'failed',detail:e?.message||String(e)});toast('PDF failed: '+e.message)}finally{b.disabled=false;b.textContent='Save PDF'}
}

let corePrintInFlight=false;
async function printPreview(){

 if(!(await window.auremEnsureOwnerAccess()))return;

 if(corePrintInFlight)return toast('Print job already being prepared…');

 const problem=allBoardChecks();if(problem)return toast(problem);

 const pages=selectedPages();if(!pages.length)return toast('No boards selected for this paper group.');

 const distinctPapers=new Set(pages.map(p=>p.paper));
 if(state.paperSelection==='ALL'&&distinctPapers.size>1)return toast('Select WHITE, YELLOW, or PINK paper before printing. Do not mix paper colors.');

 const btn=$('printReview');corePrintInFlight=true;if(btn)btn.disabled=true;

 try{

  if(window.AUREMNative?.buildAndExecuteVectorPdf||window.AUREMNative?.printPdf){

   toast('Preparing print layout…');

   const srcs=corePrintItems();
   const {descriptors,planningMs}=coreBoardPdfDescriptors(srcs,pages);
   await exportDescriptorPdf({
    keyPrefix:'core',
    descriptors,
    planningMs,
    action:'print',
    jobTitle:'AUREM BOARDS ('+(state.paperSelection||'ALL')+')'
   });
   logEvent('INFO','print','core_print',{result:'ok',detail:`pages=${pages.length} paper=${state.paperSelection||'ALL'} mode=${state.printMode||'standard'}`});

   await recordPrintJob(pages);

   return;

  }

  const w=window.open('','_blank');if(!w)return toast('Allow popups for the Windows print dialog.');

  try{

   const css=`@page auremPortrait { size: A4 portrait; margin:0; } @page auremLandscape { size: A4 landscape; margin:0; } body{margin:0;} .sheet{break-after:page;page-break-after:always;} .sheet.portrait{page:auremPortrait;width:210mm;height:297mm;} .sheet.landscape{page:auremLandscape;width:297mm;height:210mm;} .sheet svg{width:100%;height:100%;display:block;} .sheet:last-child{break-after:auto;}`;

   w.document.open();w.document.write(`<html><head><title>AUREM — PRINT BOARDS</title><style>${css}</style></head><body>${pages.map(p=>`<div class="sheet ${p.portrait?'portrait':'landscape'}">${a4Svg(p,{watermark:false})}</div>`).join('')}</body></html>`);w.document.close();w.focus();setTimeout(()=>w.print(),650);await recordPrintJob(pages);

  }catch(e){w.close();toast('Print setup failed: '+e.message)}

 }catch(e){toast('Print setup failed: '+e.message)}finally{corePrintInFlight=false;if(btn)btn.disabled=!!allBoardChecks()}

}



function stopCamera(){cameraActive=false;cameraHold=false;if(stream){for(const t of stream.getTracks())t.stop();stream=null}closeSharedScanner();$('cameraBtn').textContent='Scan'}async function camera(){if(sharedScannerStream){closeSharedScanner();$('cameraBtn').textContent='Scan';return}if(!ready())return toast('Import files first');cameraActive=true;$('cameraBtn').textContent='Close Scan';scannerStatus('Looking for barcode…');try{await window.auremStartBarcodeScan(raw=>{cameraActive=false;$('cameraBtn').textContent='Scan';findScan(raw,true)})}catch(e){stopCamera();toast(e.message)}}
function setTheme(t){state.theme=t==='light'?'light':'dark';document.body.dataset.theme=state.theme;$('themeText').textContent=state.theme==='dark'?'Light':'Dark';$('themeIcon').textContent=state.theme==='dark'?'☼':'☾';save().catch(()=>{})}

function render(){renderImport();renderScan();renderBoards();updateHistoryCountsBanner();if($('historyPage')&&!$('historyPage').classList.contains('hidden')&&historyDrawerOpen)renderWalkHistory()}



function setAppMode(targetMode){
 if(ownerAccessState?.enforcementActive&&ownerAccessState?.blocked){
  renderOwnerAccessLock();
  return;
 }
 logEvent('INFO','nav','mode_switch',{detail:`mode=${targetMode}`});

 const modeButtons={

  core:$('switchCore'),

  noncore:$('switchNonCore'),

  import:$('switchImport'),

  stock:$('switchStock'),

  audit:$('switchAudit'),
  offers:$('switchOffers'),
  vkf9:$('switchVkf9'),
  history:$('switchHistory'),

 };
 for(const [k,btn] of Object.entries(modeButtons)){

  if(btn)btn.classList.toggle('active',k===targetMode);

 }

 const corePages=document.querySelectorAll('.page');

 const coreNav=$('coreNav');

 const ncMount=$('noncoreMount');

 const invMount=$('inventoryMount');

 const offerMount=$('offerManagerMount');

 const vkf9Mount=$('vkf9ManagerMount');



 if(targetMode==='history'){corePages.forEach(p=>p.classList.add('hidden'));if(coreNav)coreNav.classList.add('hidden');if(ncMount)ncMount.classList.add('hidden');if(invMount)invMount.classList.add('hidden');if(offerMount)offerMount.classList.add('hidden');if(vkf9Mount)vkf9Mount.classList.add('hidden');stopCamera();window.auremStopNCamera?.();$('historyPage').classList.remove('hidden');document.querySelectorAll('.mode-tabs button').forEach(b=>b.classList.toggle('active',b.id==='switchHistory'));setHistoryDrawerOpen(false);return;}else{$('historyPage')?.classList.add('hidden')}
 if(targetMode==='core'){

  if(ncMount)ncMount.classList.add('hidden');

  if(invMount)invMount.classList.add('hidden');

  if(offerMount)offerMount.classList.add('hidden');

  if(vkf9Mount)vkf9Mount.classList.add('hidden');

  if(coreNav)coreNav.classList.remove('hidden');

  window.auremStopNCamera?.();

  const curActive=document.querySelector('#coreNav [data-tab].active')?.dataset.tab;

  const tabToOpen=(curActive&&curActive!=='import'&&curActive!=='history')?curActive:'scan';

  selectTab(tabToOpen);

 }else if(targetMode==='import'){

  if(ncMount)ncMount.classList.add('hidden');

  if(invMount)invMount.classList.add('hidden');

  if(offerMount)offerMount.classList.add('hidden');

  if(vkf9Mount)vkf9Mount.classList.add('hidden');

  if(coreNav)coreNav.classList.add('hidden');

  window.auremStopNCamera?.();

  selectTab('import');

 }else if(targetMode==='noncore'){

  corePages.forEach(p=>p.classList.add('hidden'));

  if(coreNav)coreNav.classList.add('hidden');

  if(invMount)invMount.classList.add('hidden');

  if(offerMount)offerMount.classList.add('hidden');

  if(vkf9Mount)vkf9Mount.classList.add('hidden');

  stopCamera();

  if(ncMount){

   ncMount.classList.remove('hidden');

   window.auremRenderNonCore?.();

  }

 }else if(targetMode==='stock'||targetMode==='audit'){

  corePages.forEach(p=>p.classList.add('hidden'));

  if(coreNav)coreNav.classList.add('hidden');

  if(ncMount)ncMount.classList.add('hidden');

  if(offerMount)offerMount.classList.add('hidden');

  if(vkf9Mount)vkf9Mount.classList.add('hidden');

  stopCamera();

  window.auremStopNCamera?.();

  if(invMount){

   invMount.classList.remove('hidden');

   window.auremSetInventoryMode?.(targetMode);

  }

 }else if(targetMode==='offers'){

  corePages.forEach(p=>p.classList.add('hidden'));

  if(coreNav)coreNav.classList.add('hidden');

  if(ncMount)ncMount.classList.add('hidden');

  if(invMount)invMount.classList.add('hidden');

  if(vkf9Mount)vkf9Mount.classList.add('hidden');

  stopCamera();

  window.auremStopNCamera?.();

  if(offerMount){

   offerMount.classList.remove('hidden');

   window.auremRenderOfferManager?.();

  }

 }else if(targetMode==='vkf9'){

  corePages.forEach(p=>p.classList.add('hidden'));

  if(coreNav)coreNav.classList.add('hidden');

  if(ncMount)ncMount.classList.add('hidden');

  if(invMount)invMount.classList.add('hidden');

  if(offerMount)offerMount.classList.add('hidden');

  stopCamera();

  window.auremStopNCamera?.();

  if(vkf9Mount){

   vkf9Mount.classList.remove('hidden');

   window.auremRenderVkf9Manager?.();

  }

 }

}

window.auremSetAppMode=setAppMode;
window.auremSelectCoreTab=selectTab;

let tutorialPracticeSnapshot=null;
window.auremEnterTutorialPractice=()=>{
 if(window.__auremTutorialPracticeActive)return true;
 tutorialPracticeSnapshot={
  state:structuredClone(state),
  editorCode,
  quickEditCode,
  previewPage,
  nonCore:window.__auremNonCorePracticeHooks?.snapshot?.()||null
 };
 window.__auremTutorialPracticeActive=true;
 if(!ready()){
  state.master={
   productCount:2,
   products:{
    '900000101':{code:'900000101',name:'AMUL BUTTER 100G',main:'CORE',mrp:60,retail:55,cost:48,openingStock:24,stock:18,stockUnit:'NOS',supplier:'SAMPLE DAIRY',lastPurDate:'TODAY',barcode:'8901262010016'},
    '900000202':{code:'900000202',name:'STEEL THERMOS FLASK 1L',main:'NON CORE',mrp:499,retail:349,cost:260,openingStock:12,stock:9,stockUnit:'NOS',supplier:'SAMPLE HOME',lastPurDate:'TODAY',barcode:'8909999002024'}
   },
   lookups:{
    '900000101':['900000101'],
    '8901262010016':['900000101'],
    '900000202':['900000202'],
    '8909999002024':['900000202']
   }
  };
  state.stockFile='PRACTICE-SAMPLE-REG-STAT';
  state.focus=['900000101'];
  state.permanent=[];
  state.nonCoreFocus=['900000202'];
 }
 render();
 window.dispatchEvent(new CustomEvent('aurem-master-updated'));
 return true;
};

window.auremExitTutorialPractice=()=>{
 window.__auremTutorialPracticeActive=false;
 if(tutorialPracticeSnapshot){
  state=tutorialPracticeSnapshot.state;
  editorCode=tutorialPracticeSnapshot.editorCode;
  quickEditCode=tutorialPracticeSnapshot.quickEditCode;
  previewPage=tutorialPracticeSnapshot.previewPage;
  window.__auremNonCorePracticeHooks?.restore?.(tutorialPracticeSnapshot.nonCore);
  tutorialPracticeSnapshot=null;
 }
 render();
 window.dispatchEvent(new CustomEvent('aurem-master-updated'));
};



function connect(){document.querySelectorAll('[data-tab]').forEach(b=>b.addEventListener('click',()=>selectTab(b.dataset.tab)));

 $('switchCore')?.addEventListener('click',()=>setAppMode('core'));$('switchNonCore')?.addEventListener('click',()=>setAppMode('noncore'));$('switchImport')?.addEventListener('click',()=>setAppMode('import'));$('switchStock')?.addEventListener('click',()=>setAppMode('stock'));$('switchAudit')?.addEventListener('click',()=>setAppMode('audit'));$('switchOffers')?.addEventListener('click',()=>setAppMode('offers'));$('switchVkf9')?.addEventListener('click',()=>setAppMode('vkf9'));$('switchHistory')?.addEventListener('click',()=>{if(historyReturnState)closeFloorHistory();setAppMode('history');});
 $('toggleHistoryViewBtn')?.addEventListener('click',()=>setHistoryDrawerOpen(!historyDrawerOpen));
 $('hideHistoryViewBtn')?.addEventListener('click',()=>setHistoryDrawerOpen(false));
 $('recentListToggle')?.addEventListener('click',()=>{coreRecentExpanded=!coreRecentExpanded;renderRecent();});
 $('coreRecentRemoveAll')?.addEventListener('click',async()=>{
  const count=Object.keys(state.selected||{}).length;
  if(!count)return;
  if(!confirm('Remove all products from the active scanned queue? Remembered product names, stock reports, and History stay untouched.'))return;
  state.selected={};
  editorCode=null;quickEditCode=null;previewPage=0;
  expandedRecentCodes.clear();expandedCoreBoardCodes.clear();
  coreSelectedBoardCodes.clear();coreKnownBoardCodes.clear();coreHistorySelectedCodes.clear();
  if(!historyReturnState)await save().catch(e=>toast('Autosave failed: '+e.message));
  render();toast('Active scanned queue cleared.');
 });
 $('clearEditName')?.addEventListener('click',()=>{if($('editName')){$('editName').value='';$('editName').focus();}});
 $('clearQuickName')?.addEventListener('click',()=>{if($('quickName')){$('quickName').value='';$('quickName').focus();}});
 $('coreBoardsToggleBtn')?.addEventListener('click',()=>{coreBoardsListOpen=!coreBoardsListOpen;renderBoards();});
 $('coreBoardsSelectToggle')?.addEventListener('click',()=>{
  const codes=Object.keys(state.selected||{});
  if(!codes.length)return;
  const selSet=activeCoreSelectionSet();
  const allSel=codes.every(c=>selSet.has(c));
  if(allSel)selSet.clear();else codes.forEach(c=>selSet.add(c));
  previewPage=0;renderBoards();
 });
 $('coreBulkEditToggle')?.addEventListener('click',()=>{
  coreBulkEditOpen=!coreBulkEditOpen;
  renderBoards();
 });
 $('coreBulkApplyBtn')?.addEventListener('click',async()=>{
  if(state.walkStatus==='finished'&&!historyReturnState)return toast('Reopen the floor walk before editing.');
  const codes=Object.keys(state.selected||{});
  if(!codes.length)return toast('No prepared boards to edit.');
  const scope=$('coreBulkScope')?.value==='all'?'all':'selected';
  const selSet=activeCoreSelectionSet();
  const targetCodes=scope==='all'?codes:codes.filter(c=>selSet.has(c));
  if(!targetCodes.length)return toast('Select at least one board first, or switch target to All Prepared Boards.');
  const sizeVal=$('coreBulkSize')?.value||'';
  const copiesVal=$('coreBulkCopies')?.value??'';
  const res=applyBulkEditToMap(state.selected,targetCodes,{size:sizeVal,copies:copiesVal,validSizes:CORE_ALL_SIZES});
  if(!res.ok)return toast(res.error||'Unable to apply bulk edit.');
  state.selected=res.nextMap;
  coreBulkUndoSnapshot=res.snapshot;
  previewPage=0;
  if(!historyReturnState)await save().catch(e=>toast('Autosave failed: '+e.message));
  renderScan();renderBoards();
  toast(`Updated ${res.touchedCount} board(s). Undo is available if needed.`);
 });
 $('coreBulkUndoBtn')?.addEventListener('click',async()=>{
  if(!Array.isArray(coreBulkUndoSnapshot)||!coreBulkUndoSnapshot.length)return toast('Nothing to undo.');
  const res=undoBulkEditOnMap(state.selected,coreBulkUndoSnapshot);
  if(!res.ok)return toast(res.error||'Nothing to undo.');
  state.selected=res.nextMap;
  coreBulkUndoSnapshot=null;
  previewPage=0;
  if(!historyReturnState)await save().catch(e=>toast('Autosave failed: '+e.message));
  renderScan();renderBoards();
  toast(`Restored ${res.restoredCount} board(s) to previous size and copies.`);
 });
 $('coreBoardsRemoveAll')?.addEventListener('click',async()=>{
  const count=Object.keys(state.selected||{}).length;
  if(!count)return;
  if(state.walkStatus==='finished'&&!historyReturnState)return toast('Reopen the floor walk before removing boards.');
  if(!confirm(`Remove all ${count} prepared CORE board(s) from the active queue? Remembered product names, stock reports, and History remain untouched.`))return;
  state.selected={};
  editorCode=null;quickEditCode=null;previewPage=0;
  coreBulkUndoSnapshot=null;coreBulkEditOpen=false;
  expandedRecentCodes.clear();expandedCoreBoardCodes.clear();
  coreSelectedBoardCodes.clear();coreKnownBoardCodes.clear();coreHistorySelectedCodes.clear();
  if(!historyReturnState)await save().catch(e=>toast('Autosave failed: '+e.message));
  render();toast('Prepared CORE boards cleared.');
 });
 $('coreBoardsScanBtn')?.addEventListener('click',()=>{
  if(!ready())return toast('Import stock data first.');
  window.auremStartBarcodeScan?.(raw=>{
   const cleanBarcode=barcodeText(raw);
   const res=resolveCode(cleanBarcode,state.master,state.overrides);
   const resolved=res.status==='MATCH'?res.code:cleanBarcode;
   const matchEntry=Object.entries(state.selected||{}).find(([k,c])=>k===resolved||baseKeyOf(k,c)===resolved);
   if(!matchEntry)return toast(`Scanned product (${resolved}) is not in Boards to prepare.`);
    window.auremPlayScanSuccessSound?.();
   const [matchKey,matchChoice]=matchEntry;
   coreBoardsListOpen=true;
   if($('coreBoardSearch'))$('coreBoardSearch').value=baseKeyOf(matchKey,matchChoice);
   expandedCoreBoardCodes.add(matchKey);
   renderBoards();
   openBoardQuickEdit(matchKey);
  }).catch(e=>toast('Camera unavailable: '+e.message));
 });
 $('coreNewManualBtn')?.addEventListener('click',startCoreManualBoard);
 $('coreEditorManualBtn')?.addEventListener('click',startCoreManualBoard);
 $('coreEditorScanBtn')?.addEventListener('click',camera);
 let coreEditorSearchTimer;
 $('coreEditorSearch')?.addEventListener('input',()=>{clearTimeout(coreEditorSearchTimer);coreEditorSearchTimer=setTimeout(renderCoreEditorQuickMatches,80);});
 $('coreEditorSearch')?.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();const first=$('coreEditorSearchResults')?.querySelector('button');if(first)first.click();else if(ready()&&/^\d{5,18}$/.test(e.currentTarget.value.trim())){findScan(e.currentTarget.value.trim(),false);e.currentTarget.value='';renderCoreEditorQuickMatches();}}});
 $('coreEditorSearchResults')?.addEventListener('click',e=>{
  const eq=e.target.closest('[data-core-eq]');
  if(eq){editorCode=eq.dataset.coreEq;editorDirty=false;$('coreEditorSearch').value='';$('coreEditorSearchResults').innerHTML='';editorControls(true);$('editName')?.focus();return;}
  const es=e.target.closest('[data-core-es]');
  if(es){selectCoreProductByName(es.dataset.coreEs);return;}
 });
 $('coreAddSizeBtn')?.addEventListener('click',()=>{
  if(!editorCode||(state.walkStatus==='finished'&&!historyReturnState))return;
  const host=$('coreExtraSizes');if(!host)return;
  const usedSizes=new Set([$('editSize').value,...[...host.querySelectorAll('.extra-size-select')].map(s=>s.value)]);
  const nextSize=CORE_SELECTABLE_SIZES.find(s=>!usedSizes.has(s))||'1/4';
  host.appendChild(createCoreExtraSizeRow('',nextSize,1,getDefaultStyle20()));
  syncCoreExtraSizesToState(true);
 });
 $('coreExtraSizes')?.addEventListener('click',e=>{
  const rm=e.target.closest('.extra-remove-btn');
  if(rm){rm.closest('.extra-size-row')?.remove();syncCoreExtraSizesToState(true);}
 });
 $('coreExtraSizes')?.addEventListener('change',e=>{
  const sel=e.target.closest('.extra-size-select');
  if(sel){sel.closest('.extra-size-row')?.querySelector('.extra-style20-select')?.classList.toggle('hidden',sel.value!=='1/20');}
  syncCoreExtraSizesToState(true);
 });
 $('coreExtraSizes')?.addEventListener('input',e=>{
  if(e.target.closest('.extra-copies-input'))syncCoreExtraSizesToState(true);
 });
 $('coreScanResumeUnfinishedBtn')?.addEventListener('click',openFirstCoreUnfinishedManual);
 $('coreBoardsResumeUnfinishedBtn')?.addEventListener('click',openFirstCoreUnfinishedManual);
 $('restoreAutoFormatBtn')?.addEventListener('click',()=>{
  if(!editorCode||!state.selected[editorCode])return;
  if($('editManualFormat'))$('editManualFormat').value='';
  draftEditor();
  toast('Automatic board type restored.');
 });

 window.auremChooseUnfinishedWalk=chooseUnfinishedWalk;
 $('floorWalkHistoryList')?.addEventListener('click',e=>{const b=e.target.closest('[data-open-floor-history]');if(b)openFloorHistory(Number(b.dataset.openFloorHistory)).catch(x=>toast('History open failed: '+x.message))});$('historyViewClose')?.addEventListener('click',closeFloorHistory);
 $('historyDateFilter')?.addEventListener('change',e=>{historyDateFilterVal=e.target.value||'';renderWalkHistory();});
 $('historyDateClear')?.addEventListener('click',()=>{historyDateFilterVal='';if($('historyDateFilter'))$('historyDateFilter').value='';renderWalkHistory();});
 document.querySelectorAll('input[name=coreHistPriceMode]').forEach(x=>x.addEventListener('change',()=>{coreHistoryPriceMode=x.value==='latest'?'latest':'snapshot';previewPage=0;syncCoreHistoryUi();renderBoards();}));
 $('coreHistSelectAll')?.addEventListener('click',()=>{for(const code of Object.keys(state.selected||{}))coreHistorySelectedCodes.add(code);previewPage=0;renderBoards();});
 $('coreHistSelectNone')?.addEventListener('click',()=>{coreHistorySelectedCodes.clear();previewPage=0;renderBoards();});
 $('coreHistSaveChanges')?.addEventListener('click',async()=>{
  if(!historyReturnState)return;
  try{
   const res=await window.auremSaveHistoryWalkEdits('update',buildUpdatedCoreHistoryRecord());
   if(res?.record){historyViewRecord=res.record;historyViewIndex=res.index;}
   toast('Saved changes to History walk.');
  }catch(e){toast('Could not save changes: '+e.message)}
 });
 $('coreHistSaveCopy')?.addEventListener('click',async()=>{
  if(!historyReturnState)return;
  try{
   await window.auremSaveHistoryWalkEdits('copy',buildUpdatedCoreHistoryRecord());
   toast('Saved as a new copy in History (original unchanged).');
  }catch(e){toast('Could not save copy: '+e.message)}
 });
 $('coreHistPrintSelected')?.addEventListener('click',()=>printPreview());
 $('coreHistRestoreSelected')?.addEventListener('click',async()=>{
  if(!historyReturnState)return;
  const selCodes=[...coreHistorySelectedCodes].filter(c=>!!state.selected[c]);
  if(!selCodes.length)return toast('Select at least one board to restore.');
  for(const code of selCodes){
   const prod=selectedProduct(code);
   const nextChoice=structuredClone(state.selected[code]);
   nextChoice.copies=Math.max(1,Math.min(300,Number(state.selected[code].copies)||1));
   if(coreHistoryPriceMode==='latest'){
    nextChoice.mrpOverride='';
    nextChoice.spOverride='';
   }else{
    if(prod?.mrp!==undefined)nextChoice.mrpOverride=String(prod.mrp);
    if(prod?.retail!==undefined)nextChoice.spOverride=String(prod.retail);
   }
   historyReturnState.selected[code]=nextChoice;
  }
  const restoredCount=selCodes.length;
  state=historyReturnState;
  historyReturnState=null;
  historyReturnMode='core';
  historyViewRecord=null;
  coreHistorySelectedCodes.clear();
  coreHistoryPriceMode='snapshot';
  state.walkStatus='in-progress';
  $('historyViewBanner')?.classList.add('hidden');
  previewPage=0;
  await save();
  setAppMode('core');
  selectTab('boards');
  render();
  toast(`Restored ${restoredCount} selected CORE board(s) to active queue.`);
 });
 $('sharedScannerClose')?.addEventListener('click',closeSharedScanner);$('sharedScannerDialog')?.addEventListener('cancel',e=>{e.preventDefault();closeSharedScanner()});$('themeToggle').addEventListener('click',()=>setTheme(state.theme==='dark'?'light':'dark'));

 $('infoRegBtn')?.addEventListener('click',()=>toast(ready()?`REG-STAT: ${state.stockFile||'Loaded'} · ${state.master.productCount.toLocaleString('en-IN')} products (${humanDate(state.importedAt)})`:'REG-STAT not loaded. Required for stock/MRP/SP lookups.'));
 $('infoEanBtn')?.addEventListener('click',()=>toast(eanLibrary?.sourceFile?`ITEM_EANS: ${eanLibrary.sourceFile} · ${Object.keys(eanLibrary.aliases||{}).length.toLocaleString('en-IN')} aliases`:'ITEM_EANS optional barcode alias file.'));
 $('infoMonthlyBtn')?.addEventListener('click',()=>toast(`CORE Membership: ${state.focus.length} Focus · ${state.permanent.length} Permanent${state.monthlyFile?' · '+state.monthlyFile:''}`));
 $('infoNcFocusBtn')?.addEventListener('click',()=>toast(`NON-CORE Focus: ${(state.nonCoreFocus||[]).length} products${state.nonCoreFocusFile?' · '+state.nonCoreFocusFile:''}`));
 $('datasetStatusInfoBtn')?.addEventListener('click',()=>toast(`Datasets stored offline. REG: ${state.stockFile||'none'} · EAN: ${eanLibrary?.sourceFile||'none'}`));
 $('coreFocusInfoBtn')?.addEventListener('click',()=>toast('B1G1, B1G2, and B2G2 always print on PINK paper (overrides Focus). Other Focus products print on YELLOW paper. Others print on WHITE paper. Never mix paper colors.'));
 $('miniPreviewClose')?.addEventListener('click',()=>hideMiniPreview(true));
 $('miniPreviewCloseBtn')?.addEventListener('click',()=>hideMiniPreview(true));
 $('miniPreviewPrev')?.addEventListener('click',()=>renderMiniPreviewVariant((miniPreviewHandlers.index||0)-1));
 $('miniPreviewNext')?.addEventListener('click',()=>renderMiniPreviewVariant((miniPreviewHandlers.index||0)+1));
 $('miniPreviewEdit')?.addEventListener('click',()=>{const cur=(miniPreviewHandlers.variants||[])[miniPreviewHandlers.index||0]||null;const fn=miniPreviewHandlers.onEdit;hideMiniPreview(false);fn?.(cur);});
 $('miniPreviewFull')?.addEventListener('click',()=>{const cur=(miniPreviewHandlers.variants||[])[miniPreviewHandlers.index||0]||null;const fn=miniPreviewHandlers.onFullPreview;hideMiniPreview(false);fn?.(cur);});

 $('importBoth').addEventListener('click',importReports);for(const id of ['regFile','eanFile','monthlyFile','focusFile','permanentFile','nonCoreFocusFile'])$(id)?.addEventListener('change',()=>updateSelectedFileName(id));$('addBarcode').addEventListener('click',()=>findScan($('barcodeInput').value));$('barcodeInput').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();findScan(e.currentTarget.value)}});$('cameraBtn').addEventListener('click',camera);$('removeRegDataset').addEventListener('click',removeRegDataset);$('removeEanDataset')?.addEventListener('click',removeEanAliases);$('eanProductSearch')?.addEventListener('input',()=>renderEanProductMatches());$('eanProductCode')?.addEventListener('input',renderEanLibrary);$('eanProductResults')?.addEventListener('click',e=>{const b=e.target.closest('[data-ean-code]');if(b)selectEanProduct(b.dataset.eanCode)});$('eanAddMapping')?.addEventListener('click',()=>addEanAlias());$('eanAliasInput')?.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();addEanAlias()}});$('eanScanButton')?.addEventListener('click',()=>window.auremOpenScanner?.(raw=>{if(raw){if($('eanAliasInput'))$('eanAliasInput').value=raw;window.auremPlayScanSuccessSound?.();eanNotice('Scanned barcode '+raw+'. Confirm the Bansal CODE before saving.','good')}},'barcode').catch(e=>eanNotice('Scanner could not open: '+e.message,'error')));$('eanExport')?.addEventListener('click',exportEanLibrary);$('eanRestoreFile')?.addEventListener('change',e=>restoreEanLibrary(e.target.files?.[0]));$('exportProductMemoryBtn')?.addEventListener('click',exportProductMemory);$('importProductMemoryFile')?.addEventListener('change',e=>importProductMemory(e.target.files?.[0]));

 $('pendingList').addEventListener('click',e=>{const b=e.target.closest('[data-resolve]');if(!b)return;const inp=[...$('pendingList').querySelectorAll('[data-code-for]')].find(x=>x.dataset.codeFor===b.dataset.resolve);resolveIssue(b.dataset.resolve,inp?.value||'')});

 $('recentItems').addEventListener('click',e=>{const tog=e.target.closest('[data-rtoggle]');if(tog){const code=tog.dataset.rtoggle;if(expandedRecentCodes.has(code))expandedRecentCodes.delete(code);else expandedRecentCodes.add(code);renderRecent();return;}const pv=e.target.closest('[data-cpreview]');if(pv){const code=pv.dataset.cpreview,c=state.selected[code],prod=selectedProduct(code),fmt=boardFormat(prod,new Set(state.permanent),new Set(state.focus),c?.manualFormat||'');if(c&&prod&&!fmt.error){const sv=boardSvg(prod,fmt,c).svg;showMiniPreview({kind:'core',code,title:c.name,meta:`SP ₹${prod.retail} · ${coreSizeLabel(c.size)} · ${c.copies} copy/copies`,variants:[{kind:'core',code,title:c.name,meta:`SP ₹${prod.retail} · ${coreSizeLabel(c.size)} · ${c.copies} copy/copies`,svg:sv}],svg:sv,onEdit:cur=>{editorCode=cur?.code||code;editorControls(true);$('scanEditor').scrollIntoView({behavior:'smooth',block:'start'});},onFullPreview:cur=>{previewCode=cur?.code||code;selectTab('boards');}});}return;}const rdel=e.target.closest('[data-rdelete]');if(rdel){const code=rdel.dataset.rdelete,name=state.selected[code]?.name||code;if(confirm('Remove this board from walk?\n\n'+name)){const rem=removeBoardKeyPreservingGroup(state.selected,code,baseKeyOf);state.selected=rem.nextMap;coreSelectedBoardCodes.delete(code);coreHistorySelectedCodes.delete(code);coreKnownBoardCodes.delete(code);if(editorCode===code)editorCode=rem.promotedKey||null;if(!historyReturnState)save().then(()=>{renderScan();renderBoards()}).catch(x=>toast('Delete failed: '+x.message));else{renderScan();renderBoards();}}return;}const b=e.target.closest('[data-edit]');if(!b)return;editorCode=b.dataset.edit;editorControls(true);$('scanEditor').scrollIntoView({behavior:'smooth',block:'start'})});

 for(const id of ['editName','editManualFormat','editSize','editStyle20','editCopies','editQty','editUnit','editMrp','editSp'])$(id)?.addEventListener('input',draftEditor);
 $('editSize')?.addEventListener('change',()=>{if($('editSize')?.value)setLastCoreSize($('editSize').value);});
 $('editStyle20')?.addEventListener('change',()=>{if($('editStyle20')?.value)setDefaultStyle20($('editStyle20').value);});
 $('shareImportedReportsBtn')?.addEventListener('click',handleShareImportedReports);
 attachAutoUppercase($('editName'));
 attachAutoUppercase($('coreProductSearch'));
 attachAutoUppercase($('coreEditorSearch'));
 attachAutoUppercase($('quickName'));
 attachAutoUppercase($('eanProductSearch'));

 $('saveEdit').addEventListener('click',saveEdit);$('resetBoardName').addEventListener('click',resetName);

 $('coreBoardSearch')?.addEventListener('input',renderBoards);let coreNameSearchTimer;$('coreProductSearch').addEventListener('input',()=>{clearTimeout(coreNameSearchTimer);coreNameSearchTimer=setTimeout(renderCoreProductMatches,90)});$('coreProductResults').addEventListener('click',e=>{const b=e.target.closest('[data-core-product]');if(b)selectCoreProductByName(b.dataset.coreProduct)});
 $('boardList').addEventListener('click',e=>{const tog=e.target.closest('[data-btoggle]');if(tog){const code=tog.dataset.btoggle;if(expandedCoreBoardCodes.has(code))expandedCoreBoardCodes.delete(code);else expandedCoreBoardCodes.add(code);renderBoards();return;}const pv=e.target.closest('[data-cpreview]');if(pv){const code=pv.dataset.cpreview,c=state.selected[code],prod=selectedProduct(code),srcP=(historyReturnState&&coreHistoryPriceMode==='latest')?historyReturnState.permanent:state.permanent,srcF=(historyReturnState&&coreHistoryPriceMode==='latest')?historyReturnState.focus:state.focus,fmt=boardFormat(prod,new Set(srcP||[]),new Set(srcF||[]),c?.manualFormat||'');if(c&&prod&&!fmt.error){const sv=boardSvg(prod,fmt,c).svg;showMiniPreview({kind:'core',code,title:c.name,meta:`${fmt.detail||fmt.format} · SP ₹${money(fmt.spCents)} · ${coreSizeLabel(c.size)} · ${c.copies} copy/copies`,variants:[{kind:'core',code,title:c.name,meta:`${fmt.detail||fmt.format} · SP ₹${money(fmt.spCents)} · ${coreSizeLabel(c.size)} · ${c.copies} copy/copies`,svg:sv}],svg:sv,onEdit:cur=>openBoardQuickEdit(cur?.code||code),onFullPreview:cur=>{previewCode=cur?.code||code;renderBoards();$('boardPreview')?.scrollIntoView({behavior:'smooth',block:'nearest'});}});}return;}const del=e.target.closest('[data-delete]');if(del){const code=del.dataset.delete,name=state.selected[code]?.name||state.master?.products?.[code]?.name||code;const promptMsg=historyReturnState?`Remove this board from this saved walk view?\n\n${name}`:`Remove this board from the current floor walk?\n\n${name}`;if(confirm(promptMsg)){const rem=removeBoardKeyPreservingGroup(state.selected,code,baseKeyOf);state.selected=rem.nextMap;coreSelectedBoardCodes.delete(code);coreHistorySelectedCodes.delete(code);coreKnownBoardCodes.delete(code);if(editorCode===code)editorCode=rem.promotedKey||null;if(quickEditCode===code)quickEditCode=null;if(!historyReturnState)save().then(()=>{renderScan();renderBoards()}).catch(x=>toast('Delete failed: '+x.message));else{renderScan();renderBoards();}}return;}const q=e.target.closest('[data-quick]');if(q)return openBoardQuickEdit(q.dataset.quick);const b=e.target.closest('[data-jump]');if(!b)return;editorCode=b.dataset.jump;selectTab('scan');$('scanEditor').scrollIntoView({behavior:'smooth',block:'start'})});
 $('boardList').addEventListener('change',e=>{const chk=e.target.closest('[data-cboard-check],[data-chist-check]');if(chk){const code=chk.dataset.cboardCheck||chk.dataset.chistCheck;const selSet=activeCoreSelectionSet();if(chk.checked)selSet.add(code);else selSet.delete(code);previewPage=0;renderBoards();return;}const cp=e.target.closest('[data-cboard-copies],[data-chist-copies]');if(cp){const code=cp.dataset.cboardCopies||cp.dataset.chistCopies,n=Number(cp.value);if(state.selected[code]&&Number.isInteger(n)&&n>=1&&n<=300){state.selected[code].copies=n;previewPage=0;if(!historyReturnState)save().catch(()=>{});renderBoards();}else if(state.selected[code]){cp.value=String(state.selected[code].copies||1);toast('Copies must be 1 to 300');}}});

 $('addAllFocus').addEventListener('click',addAllFocus);$('saveQuickEdit').addEventListener('click',saveBoardQuickEdit);$('quickDeleteBoardBtn')?.addEventListener('click',()=>deleteQuickEditBoard());$('cancelQuickEdit').addEventListener('click',()=>{quickEditCode=null;$('boardQuickEdit')?.classList.add('hidden');maybeAutoPresentUpdateModal();});$('quickSize')?.addEventListener('change',e=>{$('quickStyle20Wrap')?.classList.toggle('hidden',e.target.value!=='1/20');});$('boardPreview')?.addEventListener('click',e=>{const hit=e.target.closest('[data-preview-edit-key]');if(!hit)return;const key=hit.getAttribute('data-preview-edit-key');if(key&&state.selected[key])openBoardQuickEdit(key);});$('historyList')?.addEventListener('click',e=>{const b=e.target.closest('[data-reuse-history]');if(b)return reusePrintJob(b.dataset.reuseHistory);const one=e.target.closest('[data-reuse-one]');if(one){const picker=[...$('historyList').querySelectorAll('[data-history-product]')].find(x=>x.dataset.historyProduct===one.dataset.reuseOne);if(picker?.value)reusePrintJob(one.dataset.reuseOne,picker.value)}});

 $('saveWalk').addEventListener('click',saveWalk);$('finishWalk').addEventListener('click',finishWalk);$('clearCoreWalk').addEventListener('click',clearCoreWalk);$('startCoreWalk').addEventListener('click',startCoreWalk);

 $('exportWalk')?.addEventListener('click',exportWalk);$('importWalkFile')?.addEventListener('change',e=>importWalkFile(e.target.files[0]));

 $('connectPc')?.addEventListener('click',async()=>{try{await applyPair($('pairInput').value.trim())}catch(e){toast(e.message)}});$('copyPhoneLink')?.addEventListener('click',async()=>{if(!window.auremPairLink)return toast('Start the PC receiver to create the QR first.');try{await navigator.clipboard.writeText(window.auremPairLink);toast('Phone pairing link copied. Share it only with your own phone.')}catch{toast('Clipboard unavailable; scan the QR with your phone instead.')}});$('sendPc')?.addEventListener('click',sendPc);$('refreshInbox')?.addEventListener('click',refreshInbox);$('pcInbox')?.addEventListener('click',e=>{const b=e.target.closest('[data-inbox]');if(b)loadInbox(b.dataset.inbox)});

 document.querySelectorAll('input[name=printMode]').forEach(x=>x.addEventListener('change',()=>{state.printMode=x.value;$('marginGroup').classList.toggle('hidden',state.printMode!=='saver');previewPage=0;if(!historyReturnState)save().catch(()=>{});renderBoards()}));

 document.querySelectorAll('input[name=paperSelection]').forEach(x=>x.addEventListener('change',()=>{state.paperSelection=x.value;previewPage=0;if(!historyReturnState)save().catch(()=>{});renderBoards()}));
 $('corePrintFilterBtn')?.addEventListener('click',()=>{corePrintFilterOpen=!corePrintFilterOpen;renderCorePrintFilters();});
 $('corePrintFilterReset')?.addEventListener('click',()=>{corePrintFilterSizes.clear();corePrintFilterTypes.clear();previewPage=0;renderBoards();});
 $('corePrintFilterPanel')?.addEventListener('change',e=>{
  const sz=e.target.closest('[data-pf-size]');
  if(sz){if(sz.checked)corePrintFilterSizes.add(sz.dataset.pfSize);else corePrintFilterSizes.delete(sz.dataset.pfSize);previewPage=0;renderBoards();return;}
  const tp=e.target.closest('[data-pf-type]');
  if(tp){if(tp.checked)corePrintFilterTypes.add(tp.dataset.pfType);else corePrintFilterTypes.delete(tp.dataset.pfType);previewPage=0;renderBoards();return;}
 });

 $('saverMargin').addEventListener('change',e=>{state.saverMargin=Number(e.target.value);previewPage=0;if(!historyReturnState)save().catch(()=>{});renderBoards()});

 $('previousBoard').addEventListener('click',()=>{previewPage--;renderBoards()});$('nextBoard').addEventListener('click',()=>{previewPage++;renderBoards()});$('downloadTestPdf').addEventListener('click',downloadPdf);$('shareWhatsAppBtn')?.addEventListener('click',shareWhatsApp);document.querySelectorAll('[data-history-filter]').forEach(btn=>btn.addEventListener('click',()=>renderWalkHistory(btn.dataset.historyFilter)));$('floorWalkHistoryList')?.addEventListener('click',e=>{const d=e.target.closest('[data-delete-floor-history]');if(d)deleteFloorHistory(Number(d.dataset.deleteFloorHistory));});$('printReview').addEventListener('click',printPreview);

 window.addEventListener('pagehide',stopCamera);
 window.addEventListener('aurem-live-price-state-changed',()=>{renderCoreLivePriceBar();renderScan();});

}

async function init(){connect();let verifiedLoadErr=null;await loadVerified().catch(e=>{verifiedLoadErr=e;console.warn('Verified register unavailable:',e)});if(location.protocol==='file:'){const notice=document.createElement('div');notice.setAttribute('role','alert');notice.style.cssText='background:#402c1b;color:#ffe0a5;border:2px solid #d8af64;border-radius:10px;padding:14px;margin:12px auto;max-width:970px;font-weight:700;line-height:1.5';notice.innerHTML='⚠ AUREM is open as a local HTML file. CORE offline preview remains available, but Loose Grocery, Smart Crop and AI NEED THE PC SERVER. Open the installed AUREM desktop application; file:// cannot access the internal services.';document.querySelector('.app-shell')?.prepend(notice);}try{const stored=await loadStored(),hasLibrary=!!stored?.eanLibrary?.aliases;if(stored){if(stored.eanLibrary)eanLibrary=normalizeEanLibrary(stored.eanLibrary);else eanLibrary=normalizeEanLibrary({aliases:stored.master?.lookups||{},sourceFile:stored.eanFile||'',importedAt:stored.importedAt});if(stored.master)state.master=stored.master;const {eanLibrary:ignored,master:savedMaster,...session}=stored;if(session&&Object.keys(session).length){state={...clean(),...session,master:savedMaster||state.master};}else if(savedMaster){state.master=savedMaster;}if(state.master&&eanLibrary)applyEanLibrary(state.master,eanLibrary);if(!hasLibrary&&state.master)await persistLibraryAndMaster();}for(const [code,name] of Object.entries(state.nameOverrides||{})){if(!verified(code)&&/^\d{9}$/.test(code)&&name)await saveVerified(code,{name,kind:'core'});}if(navigator.storage?.persist)navigator.storage.persist().catch(()=>{})}catch(e){saveOK=false;setMessage('scanGuard','WARNING: IndexedDB unavailable. Do not use for floor walking until local storage works.','error')}if(verifiedLoadErr){productMemoryNotice('Saved product register could not preload: '+verifiedLoadErr.message,'warn');}

 document.body.dataset.theme=state.theme||'dark';

 document.querySelectorAll('input[name=printMode]').forEach(x=>x.checked=x.value===(state.printMode||'standard'));

 document.querySelectorAll('input[name=paperSelection]').forEach(x=>x.checked=x.value===(state.paperSelection||'ALL'));

 $('saverMargin').value=String(state.saverMargin??3);$('marginGroup').classList.toggle('hidden',state.printMode!=='saver');

window.auremAddBulkCoreBoards=async(entries,{mode='merge'}={})=>{
 if(!Array.isArray(entries)||!entries.length)return{added:0,updated:0};
 if(!ready())throw Error('Import REG-STAT first.');
 if(historyReturnState)throw Error('Close saved floor walk first.');
 if(mode==='replace')state.selected={};
 let added=0,updated=0;
 const allowed=new Set(['1/20','1/9','1/8','1/4','1/3','1/2','1/1']);
 for(const entry of entries){
  const code=normalizeBansal(entry.code);
  const p=state.master?.products?.[code];
  if(!p||isNonCoreProduct(p))continue;
  if(!allowed.has(entry.size))throw Error(`Unsupported CORE board size "${entry.size}" for ${code}`);
  const size=entry.size;
  const rawCopies=Number(entry.copies);
  if(!Number.isInteger(rawCopies)||rawCopies<1||rawCopies>300)throw Error(`Invalid copies "${entry.copies}" for ${code}`);
  const copies=rawCopies;
  const existed=!!state.selected[code];
  const baseChoice=existed?state.selected[code]:initialChoice(code);
  state.selected[code]={
   ...baseChoice,
   name:String(entry.name||baseChoice.name||p.name).trim().replace(/\s+/g,' ').toUpperCase(),
   size,
   copies,
   ...(entry.qty!==undefined?{qty:String(entry.qty)}:{}) ,
   ...(entry.unit!==undefined?{unit:String(entry.unit)}:{}) ,
   ...(entry.mrpOverride!==undefined?{mrpOverride:String(entry.mrpOverride)}:{}) ,
   ...(entry.spOverride!==undefined?{spOverride:String(entry.spOverride)}:{})
  };
  if(existed)updated++;else added++;
 }
 state.walkStatus='in-progress';
 previewPage=0;
 await save();
 renderScan();
 renderBoards();
 return{added,updated};
};

mountNonCore({getContext:()=>state,coreSelectTab:selectTab,coreToast:toast});mountInventory({getContext:()=>state});mountOfferManager({getContext:()=>state,toast});mountVkf9Manager({getContext:()=>state,getOperator:()=>currentAuth?.signedIn?(currentAuth.displayName||currentAuth.email||''):'',toast});window.auremOpenReminderTarget=(mod,refId)=>{if(mod==='vkf9'){setAppMode('vkf9');window.auremSetVkf9View?.('history');}else{setAppMode('offers');window.auremSetOfferSubTab?.('summary');}};mountMigration();refreshShareReportsUi().catch(()=>{});mountBulkExcel({getContext:()=>state,toast,setAppMode,selectTab,addBulkCoreBoards:window.auremAddBulkCoreBoards,addBulkNonCoreBoards:window.auremAddBulkNonCoreBoards});window.addEventListener('aurem-verified-updated',renderProductMemoryStatus);window.addEventListener('aurem-data-cleared',e=>{const groups=e.detail.selected||[];if(groups.includes('core')){state.selected={};state.issues={};state.overrides={};state.totalScans=0;state.duplicates=0;editorCode=null;quickEditCode=null;}if(groups.includes('history'))state.printHistory=[];window.auremOfferManagerRefresh?.();render();});
const navigateAiSection=sec=>{
 switch(sec){
  case 'core':case 'core_scan':setAppMode('core');selectTab('scan');break;
  case 'core_boards':setAppMode('core');selectTab('boards');break;
  case 'noncore':case 'noncore_scan':setAppMode('noncore');window.auremSetNonCoreSubTab?.('scan');break;
  case 'noncore_boards':setAppMode('noncore');window.auremSetNonCoreSubTab?.('boards');break;
  case 'notebook':setAppMode('noncore');window.auremSetNonCoreSubTab?.('custom');setTimeout(()=>document.getElementById('notebookMount')?.scrollIntoView({behavior:'smooth',block:'start'}),120);break;
  case 'loose':setAppMode('noncore');window.auremSetNonCoreSubTab?.('custom');setTimeout(()=>document.getElementById('looseGroceryMount')?.scrollIntoView({behavior:'smooth',block:'start'}),120);break;
  case 'import':setAppMode('import');break;
  case 'stock':setAppMode('stock');break;
  case 'audit':setAppMode('audit');break;
  case 'offers':case 'focus':setAppMode('offers');window.auremSetOfferSubTab?.('focus');break;
  case 'permanent':setAppMode('offers');window.auremSetOfferSubTab?.('permanent');break;
  case 'transition':setAppMode('offers');window.auremSetOfferSubTab?.('transition');break;
  case 'vkf9':setAppMode('vkf9');window.auremSetVkf9View?.('history');break;
  case 'below_cost':setAppMode('vkf9');window.auremSetVkf9View?.('below_cost');break;
  case 'history':setAppMode('history');break;
  default:return false;
 }
 return true;
};
const searchStockForAi=rawQuery=>{
 const products=state.master?.products||{};
 const all=Object.entries(products);
 if(!all.length)return{ok:false,message:'Import REG-STAT Stock Report first.'};
 const q=String(rawQuery||'').trim();
 const qUpper=q.toUpperCase();
 const qDigits=q.replace(/\s+/g,'');
 const isDigits=/^\d+$/.test(qDigits);
 const normQ=isDigits?normalizeBansal(qDigits):'';
 const tokens=qUpper.split(/\s+/).filter(Boolean);
 const hits=[];
 for(const [code,p] of all){
  const name=String(p?.name||'').toUpperCase();
  if(isDigits&&(code===qDigits||code===normQ)){hits.unshift({code,p,exact:true});continue;}
  if(isDigits&&(code.includes(qDigits)||(normQ&&code.includes(normQ)))){hits.push({code,p,exact:false});continue;}
  if(tokens.length&&tokens.every(t=>name.includes(t)||code.includes(t))){hits.push({code,p,exact:false});}
 }
 if(!hits.length)return{ok:false,message:`No product found for "${q}" in current Stock Report.`};
 if(hits.length===1){
  const {code,p}=hits[0];
  return{ok:true,message:`Found ${p.name} (CODE ${code}): MRP ₹${p.mrp||'—'}, SP ₹${p.retail||'—'}.`,contextPatch:{lastQuery:q,lastProductCodes:[code],lastCandidates:[]},card:{title:p.name,body:`CODE ${code} · MRP ₹${p.mrp||'—'} · SP ₹${p.retail||'—'}`,actions:[{label:'Prepare Board',type:'prepare_core',code},{label:'Open in Stock',type:'open_section',section:'stock'}]}};
 }
 const exact=hits.find(h=>h.exact);
 if(exact){
  const {code,p}=exact;
  return{ok:true,message:`Found exact CODE ${code}: ${p.name}, MRP ₹${p.mrp||'—'}, SP ₹${p.retail||'—'}.`,contextPatch:{lastQuery:q,lastProductCodes:[code],lastCandidates:[]},card:{title:p.name,body:`CODE ${code} · MRP ₹${p.mrp||'—'} · SP ₹${p.retail||'—'}`,actions:[{label:'Prepare Board',type:'prepare_core',code},{label:'Open in Stock',type:'open_section',section:'stock'}]}};
 }
 const top=hits.slice(0,5);
 return{ok:true,message:`Found ${hits.length} matches for "${q}". Specify a pack size (like 500g) or tap an option below.`,pendingClarification:{kind:'stock_disambiguation',query:q},contextPatch:{lastQuery:q,lastProductCodes:[],lastCandidates:top.map(h=>h.code)},card:{title:`${hits.length} matching products`,body:top.map(h=>`• ${h.p.name} (${h.code}) · SP ₹${h.p.retail||'—'}`).join('\n'),actions:top.slice(0,3).map(h=>({label:h.p.name.slice(0,22),type:'prepare_core',code:h.code}))}};
};
window.auremGetDatasetStatus=()=>({
 stockLoaded:ready(),
 stockCount:Object.keys(state.master?.products||{}).length,
 eanCount:Object.keys(eanLibrary||{}).length,
 coreFocusLoaded:Array.isArray(state.focus)&&state.focus.length>0,
 coreFocusCount:(state.focus||[]).length,
 nonCoreFocusLoaded:Array.isArray(state.nonCoreFocus)&&state.nonCoreFocus.length>0,
 nonCoreFocusCount:(state.nonCoreFocus||[]).length,
 permanentLoaded:Array.isArray(state.permanent)&&state.permanent.length>0,
 permanentCount:(state.permanent||[]).length,
 selectedCoreCount:Object.keys(state.selected||{}).length,
 theme:state.theme||'dark',
 walkStatus:state.walkStatus||'in-progress'
});
mountAuremLogRecorder({getSnapshot:()=>window.auremGetDatasetStatus(),toast});
logEvent('INFO','startup','app_mounted',{detail:`stock=${Object.keys(state.master?.products||{}).length} focus=${(state.focus||[]).length}`});
mountAuremAi({
 toast,
 handlers:{
  search_stock:async args=>searchStockForAi(args.query),
  check_focus:async args=>{
   const sum=await window.auremGetOfferSummary?.();
   if(!sum)return{ok:false,errorCode:'OFFER_UNAVAILABLE',message:'Offer Manager is still loading. Open Offer Manager once and retry.'};
   if(sum.loadError)return{ok:false,errorCode:'OFFER_LOAD_ERROR',message:`Offer Manager could not load saved data: ${sum.loadError}`};
   const f=sum.focus;
   const scope=String(args?.scope||'all').toLowerCase();
   if(scope==='core'){
    if(!f?.core?.hasData)return{ok:false,errorCode:'FOCUS_CORE_MISSING',message:'No CORE FOCUS list or snapshot is imported yet.',card:{title:'CORE FOCUS',body:'Import CORE Focus/Perm file in IMPORT or Offer Manager.',actions:[{label:'Open Offer Manager',type:'open_section',section:'focus'}]}};
    const c=f.core;
    return{ok:true,message:`CORE FOCUS (${c.sourceFile||'loaded'}): ${c.needUpdate} not updated, ${c.matched} updated, ${c.needsReview} review.`,contextPatch:{lastSection:'focus'},card:{title:'CORE FOCUS Summary',body:`Total: ${c.total} · Updated: ${c.matched} · Not Updated: ${c.needUpdate} · Review: ${c.needsReview} · Below Cost: ${c.belowCost}`,actions:[{label:'View Results',type:'open_section',section:'focus'},{label:'Open Transition',type:'open_section',section:'transition'}]}};
   }
   if(scope==='noncore'){
    if(!f?.noncore?.hasData)return{ok:false,errorCode:'FOCUS_NC_MISSING',message:'No NON-CORE FOCUS list or snapshot is imported yet.',card:{title:'NON-CORE FOCUS',body:'Import NON-CORE Focus file in IMPORT or Offer Manager.',actions:[{label:'Open Offer Manager',type:'open_section',section:'focus'}]}};
    const n=f.noncore;
    return{ok:true,message:`NON-CORE FOCUS (${n.sourceFile||'loaded'}): ${n.needUpdate} not updated, ${n.matched} updated, ${n.needsReview} review.`,contextPatch:{lastSection:'focus'},card:{title:'NON-CORE FOCUS Summary',body:`Total: ${n.total} · Updated: ${n.matched} · Not Updated: ${n.needUpdate} · Review: ${n.needsReview} · Below Cost: ${n.belowCost}`,actions:[{label:'View Results',type:'open_section',section:'focus'}]}};
   }
   if(!f?.hasData){
    return{ok:false,errorCode:'FOCUS_MISSING',message:'No FOCUS offer file or snapshot is imported yet.',card:{title:'FOCUS Summary',body:'Import CORE or NON-CORE Focus file first.',actions:[{label:'Open Import',type:'open_section',section:'import'},{label:'Open Offer Manager',type:'open_section',section:'focus'}]}};
   }
   const extra=!f.hasStock?' (Stock Report not loaded — import REG-STAT to compare current SP.)':'';
   return{ok:true,message:`FOCUS: ${f.needUpdate} not updated, ${f.matched} updated, ${f.needsReview} review.${extra}`,contextPatch:{lastSection:'focus'},card:{title:'FOCUS Summary',body:`Total: ${f.total} · Updated: ${f.matched} · Not Updated: ${f.needUpdate} · Review: ${f.needsReview} · Below Cost: ${f.belowCost}${f.core?.hasData?`\nCORE: ${f.core.needUpdate} pending`:''}${f.noncore?.hasData?`\nNON-CORE: ${f.noncore.needUpdate} pending`:''}`,actions:[{label:'View Results',type:'open_section',section:'focus'},{label:'Open Transition',type:'open_section',section:'transition'}]}};
  },
  check_permanent:async()=>{
   const sum=await window.auremGetOfferSummary?.();
   if(!sum)return{ok:false,errorCode:'OFFER_UNAVAILABLE',message:'Offer Manager is still loading.'};
   if(sum.loadError)return{ok:false,errorCode:'OFFER_LOAD_ERROR',message:`Offer Manager load error: ${sum.loadError}`};
   const pm=sum.permanent;
   if(!pm||!pm.hasData)return{ok:false,errorCode:'PERM_MISSING',message:'No PERMANENT offers sheet imported yet.',card:{title:'PERMANENT Offers',body:'Import the CORE Focus/Perm file or Permanent sheet first.',actions:[{label:'Open Permanent',type:'open_section',section:'permanent'}]}};
   return{ok:true,message:`PERMANENT: ${pm.notUpdated} below minimum discount, ${pm.updated} updated, ${pm.belowCost} below cost.`,contextPatch:{lastSection:'permanent'},card:{title:'PERMANENT Offers',body:`Total: ${pm.total} · Updated: ${pm.updated} · Below Min Disc: ${pm.notUpdated} · Below Cost: ${pm.belowCost} · Warnings: ${pm.warnings}`,actions:[{label:'View Results',type:'open_section',section:'permanent'}]}};
  },
  check_below_cost:async()=>{
   const sum=await window.auremGetVkf9Summary?.();
   const bc=sum?.belowCost;
   if(!sum||!sum.itemMasterLoaded||!bc||bc.status==='not_loaded')return{ok:false,errorCode:'BCC_NOT_LOADED',message:'Open VKF9 → Below Cost Checker and import ITEM_MASTER_EXPORT first.',card:{title:'Below Cost Checker',body:'Import ITEM_MASTER_EXPORT to evaluate below-cost permissions.',actions:[{label:'Open Section',type:'open_section',section:'below_cost'}]}};
   return{ok:true,message:`Below Cost Checker: ${bc.exceeded} exceeded item(s), ${bc.review} needing review.`,contextPatch:{lastSection:'below_cost'},card:{title:'Below Cost Checker',body:`Item Master: ${sum.itemMasterCount} items · Exceeded: ${bc.exceeded} · Review: ${bc.review}`,actions:[{label:'View Results',type:'open_section',section:'below_cost'},{label:'Export Excel',type:'click_id',id:'vkf9BccExportBtn'}]}};
  },
  compare_transition:async()=>{
   const sum=await window.auremGetOfferSummary?.();
   if(!sum)return{ok:false,errorCode:'OFFER_UNAVAILABLE',message:'Offer Manager is still loading.'};
   const tr=sum.transition;
   if(!tr)return{ok:false,errorCode:'TRANSITION_MISSING',message:'No active FOCUS transition comparison yet. Open Transition to compare two files.',card:{title:'FOCUS Transition',body:'Select two FOCUS files to compare CODE + Offer SP.',actions:[{label:'Open Section',type:'open_section',section:'transition'}]}};
   return{ok:true,message:`Transition (${tr.kind}): ${tr.prepare} to prepare, ${tr.priceChanged} price changed, ${tr.remove} to remove.`,contextPatch:{lastSection:'transition',lastProductCodes:tr.prepareCodes||[]},card:{title:`Transition · ${tr.kind}`,body:`Prepare: ${tr.prepare} · Changed: ${tr.priceChanged} · Remove: ${tr.remove} · Keep: ${tr.keep}`,actions:[{label:'View Results',type:'open_section',section:'transition'},{label:'Prepare Boards',type:'prepare_codes',codes:tr.prepareCodes||[]}]}};
  },
  prepare_boards:async(args,ctx)=>{
   if(args.selectAll){
    setAppMode('core');selectTab('boards');
    const tog=$('coreBoardsSelectToggle');if(tog&&/Select All/i.test(tog.textContent||''))tog.click();
    return{ok:true,message:'Opened CORE Boards and selected all queued boards.',contextPatch:{hasSelection:true,selectedCount:Object.keys(state.selected||{}).length}};
   }
   let codes=Array.isArray(args.codes)&&args.codes.length?args.codes:(args.source==='focus_changed'||args.source==='from_last'?ctx.lastProductCodes||[]:[]);
   if(!codes.length){
    setAppMode('core');selectTab('boards');
    return{ok:true,message:'Opened CORE Boards ready for editing.',contextPatch:{lastSection:'core_boards'}};
   }
   if(!ready())return{ok:false,errorCode:'STOCK_MISSING',message:'Import REG-STAT Stock Report first before preparing boards.'};
   const rawSize=args.size||ctx.lastBoardSize||'1/8';
   const mappedSize=rawSize==='1/9'?'1/8':rawSize;
   const entries=[];
   for(const code of codes){
    const canon=normalizeBansal(code);
    const p=state.master?.products?.[canon];
    if(!p||isNonCoreProduct(p))continue;
    const prev=state.selected?.[canon];
    const nextCopies=args.deltaCopies?(Math.min(300,(Number(prev?.copies)||1)+Number(args.deltaCopies))):(Number(args.copies)||Number(prev?.copies)||1);
    entries.push({code:canon,size:mappedSize,copies:nextCopies});
   }
   if(!entries.length)return{ok:false,errorCode:'NO_MATCHING_CORE',message:'No matching CORE products found to prepare boards.'};
   const res=await window.auremAddBulkCoreBoards(entries,{mode:args.mode||'merge'});
   const labelSize=mappedSize==='1/8'?'1/9':mappedSize;
   return{ok:true,message:`Prepared ${res.added+res.updated} CORE board(s) (${labelSize}).`,contextPatch:{lastProductCodes:entries.map(e=>e.code),lastBoardSize:labelSize,hasSelection:true,selectedCount:Object.keys(state.selected||{}).length},card:{title:'Boards Prepared',body:`Added ${res.added}, updated ${res.updated} at size ${labelSize}.`,actions:[{label:'Print Preview',type:'open_section',section:'core_boards'}]}};
  },
  open_notebook:async()=>{navigateAiSection('notebook');return{ok:true,message:'Opened Notebook Boards.',contextPatch:{lastSection:'notebook'}};},
  prepare_print:async args=>{
   const sec=args.target==='noncore'?'noncore_boards':'core_boards';
   navigateAiSection(sec);
   if(args.target==='spooler'||args.target==='core'){setTimeout(()=>$('printReview')?.click(),180);return{ok:true,message:'Opened CORE print dialog.'};}
   if(args.target==='noncore'){setTimeout(()=>document.getElementById('nPrint')?.click(),180);return{ok:true,message:'Opened NON-CORE print dialog.'};}
   return{ok:true,message:'Opened A4 Print Preview.'};
  },
  export_report:async args=>{
   if(args.report==='below_cost'){navigateAiSection('below_cost');setTimeout(()=>document.getElementById('vkf9BccExportBtn')?.click(),250);return{ok:true,message:'Opening Below Cost Excel export.'};}
   if(args.report==='product_memory'){navigateAiSection('import');setTimeout(()=>$('exportProductMemoryBtn')?.click(),200);return{ok:true,message:'Exporting Product Memory.'};}
   navigateAiSection(args.report==='permanent'?'permanent':args.report==='transition'?'transition':'offers');
   return{ok:true,message:`Opened ${args.report.replace('_',' ')} report view — tap Export inside to save Excel.`};
  },
  open_section:async args=>{
   const ok=navigateAiSection(args.section);
   return ok?{ok:true,message:`Opened ${args.section.replace('_',' ')}.`,contextPatch:{lastSection:args.section}}:{ok:false,errorCode:'UNKNOWN_SECTION',message:`Unknown section "${args.section}".`};
  },
  clarify:async args=>({ok:true,pendingClarification:{kind:'clarify'},message:args.question||'Could you clarify what you want to do?'})
 },
 onCardAction:act=>{
  if(act.type==='open_section')navigateAiSection(act.section);
  else if(act.type==='click_id'){if(act.id==='vkf9BccExportBtn')navigateAiSection('below_cost');setTimeout(()=>document.getElementById(act.id)?.click(),220);}
  else if(act.type==='prepare_core'&&act.code){window.auremAddBulkCoreBoards?.([{code:act.code,size:'1/8',copies:1}],{mode:'merge'}).then(()=>{navigateAiSection('core_boards');toast('Added board for '+act.code);}).catch(e=>toast(e.message));}
  else if(act.type==='prepare_codes'&&act.codes?.length){const entries=act.codes.map(c=>({code:c,size:'1/8',copies:1}));window.auremAddBulkCoreBoards?.(entries,{mode:'merge'}).then(()=>{navigateAiSection('core_boards');toast(`Prepared ${entries.length} board(s)`);}).catch(e=>toast(e.message));}
 },
 openAttachment:kind=>{
  if(kind==='file_to_boards'){navigateAiSection('import');setTimeout(()=>document.getElementById('bulkExcelMount')?.scrollIntoView({behavior:'smooth',block:'start'}),150);}
  else if(kind==='offer_import'){navigateAiSection('offers');window.auremSetOfferSubTab?.('import');}
  else if(kind==='photo_ocr'){navigateAiSection('import');setTimeout(()=>document.getElementById('bulkExcelMount')?.scrollIntoView({behavior:'smooth',block:'start'}),150);}
 }
});

 $('themeIcon').textContent=state.theme==='light'?'☾':'☼';$('themeText').textContent=state.theme==='light'?'Dark':'Light';render();if('serviceWorker' in navigator&&location.protocol!=='file:')navigator.serviceWorker.register('./sw.js').catch(()=>{})}

let currentAuth = { signedIn: false, email: '', displayName: '', photoUrl: '' };
let expiredToastShown = false;

function renderAuth() {
  const mount = $('authAccountMount');
  if (!mount) return;
  if (!currentAuth.signedIn) {
    mount.innerHTML = `
      <button id="googleSignInBtn" class="auth-signin-btn" type="button" title="Sign in with Google (Optional)">
        <svg class="google-g" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.8-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"/><path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.1-6.72-4.93H1.24v3.15C3.26 21.36 7.33 24 12 24z"/><path fill="#FBBC05" d="M5.28 14.27c-.25-.72-.38-1.49-.38-2.27s.13-1.55.38-2.27V6.58H1.24C.45 8.15 0 9.99 0 12s.45 3.85 1.24 5.42l4.04-3.15z"/><path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.33 0 3.26 2.64 1.24 6.58l4.04 3.15c.95-2.83 3.6-4.98 6.72-4.98z"/></svg>
        <span>Sign in</span>
      </button>
    `;
    $('googleSignInBtn')?.addEventListener('click', () => {
      if (window.AUREMNative?.requestGoogleSignIn) {
        window.AUREMNative.requestGoogleSignIn();
      } else {
        toast('Google Sign-In is active in the installed Android app.');
      }
    });
  } else {
    const initials = (currentAuth.displayName || currentAuth.email || 'U').charAt(0).toUpperCase();
    const avatarContent = currentAuth.photoUrl
      ? `<img src="${currentAuth.photoUrl}" alt="${currentAuth.displayName}" onerror="this.parentNode.textContent='${initials}'">`
      : initials;
    mount.innerHTML = `
      <div id="authUserPill" class="auth-user-pill" title="Signed in as ${currentAuth.displayName || currentAuth.email}">
        <div class="auth-user-avatar">${avatarContent}</div>
        <span class="auth-user-name">${currentAuth.displayName || currentAuth.email}</span>
      </div>
      <div id="authPopover" class="auth-popover hidden">
        <div class="auth-popover-header">
          <div class="auth-user-avatar" style="width:36px;height:36px;font-size:16px">${avatarContent}</div>
          <div class="auth-popover-info">
            <div class="auth-popover-name">${currentAuth.displayName || 'Google User'}</div>
            <div class="auth-popover-email">${currentAuth.email}</div>
          </div>
        </div>
        <div class="auth-popover-actions">
          <button type="button" id="authSwitchBtn" class="action ghost">Switch Account</button>
          <button type="button" id="authSignOutBtn" class="action ghost">Sign Out</button>
        </div>
        <div class="auth-popover-note">Google Sign-In is optional. All floor walks, scans, stock data, and PDF printing work completely offline without signing in.</div>
      </div>
    `;
    $('authUserPill')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const pop = $('authPopover');
      if (!pop) return;
      pop.classList.toggle('hidden');
      if (!pop.classList.contains('hidden')) {
        requestAnimationFrame(positionAuthPopover);
      }
    });
    $('authSwitchBtn')?.addEventListener('click', () => {
      $('authPopover')?.classList.add('hidden');
      window.AUREMNative?.requestGoogleSignIn?.();
    });
    $('authSignOutBtn')?.addEventListener('click', () => {
      $('authPopover')?.classList.add('hidden');
      if (window.AUREMNative?.requestSignOut) {
        window.AUREMNative.requestSignOut();
      } else {
        currentAuth = { signedIn: false, email: '', displayName: '', photoUrl: '' };
        renderAuth();
      }
    });
  }
}

export function positionAuthPopover() {
  const popover = $('authPopover');
  const mount = $('authAccountMount');
  if (!popover || popover.classList.contains('hidden')) return;
  const vw = window.innerWidth || document.documentElement.clientWidth || 360;
  const margin = 12;
  popover.style.right = '0px';
  popover.style.left = 'auto';
  const anchor = mount || popover.parentElement;
  if (!anchor || vw <= 0) return;
  const anchorRect = anchor.getBoundingClientRect();
  const popRect = popover.getBoundingClientRect();
  const popW = Math.min(popRect.width || 260, Math.max(120, vw - margin * 2));
  let desiredLeft = anchorRect.right - popW;
  if (desiredLeft < margin) desiredLeft = margin;
  if (desiredLeft + popW > vw - margin) desiredLeft = Math.max(margin, vw - margin - popW);
  popover.style.left = `${Math.round(desiredLeft - anchorRect.left)}px`;
  popover.style.right = 'auto';
}

window.addEventListener('resize', () => {
  if (!$('authPopover')?.classList.contains('hidden')) {
    positionAuthPopover();
  }
});

document.addEventListener('click', (e) => {
  const popover = $('authPopover');
  if (popover && !popover.classList.contains('hidden')) {
    if (!popover.contains(e.target) && !$('authUserPill')?.contains(e.target)) {
      popover.classList.add('hidden');
    }
  }
});

window.onAuremAuthChanged = (user) => {
  if (user && typeof user === 'object') {
    currentAuth = {
      signedIn: !!user.signedIn,
      email: user.email || '',
      displayName: user.displayName || '',
      photoUrl: user.photoUrl || ''
    };
    if (currentAuth.signedIn) {
      expiredToastShown = false;
    } else if (user.sessionExpired && !expiredToastShown) {
      expiredToastShown = true;
      toast('Google Sign-In session expired. Sign in again if using AI Studio or Gujarati auto-suggest.');
    }
  } else {
    currentAuth = { signedIn: false, email: '', displayName: '', photoUrl: '' };
  }
  renderAuth();
  window.dispatchEvent(new CustomEvent('aurem-auth-changed', { detail: currentAuth }));
};

window.onAuremPrintError = (msg) => {
  if (msg) toast('Print: ' + msg);
};

window.onAuremAuthError = (msg) => {
  if (msg) toast('Google Sign-In: ' + msg);
};

window.onAuremAuthCancelled = () => {
  // Silent dismissal on user cancel
};

let ownerAccessState = {
  enforcementActive: false,
  status: 'ROLLOUT_DISABLED',
  blocked: false,
  isOfflineError: false,
  authRequired: false,
  title: 'AUREM ACCESS DISABLED',
  message: 'This installation is no longer authorized to use AUREM. Please contact the application administrator.',
  reason: '',
  deviceIdShort: '',
  accountEmail: '',
  policyRevision: 0,
  trustLevel: 'STANDARD',
  barcodeAllowed: false,
  barcodeStatus: 'NONE',
  barcodeCanRequest: false,
  barcodeReason: '',
  barcodeAutoOwner: false,
  lastVerifiedAt: '',
  checkedAt: 0
};

window.auremGetOwnerAccessState = () => ({ ...ownerAccessState });

const pendingOwnerChecks = new Map();

function renderOwnerAccessLock() {
  const overlay = $('ownerAccessLockScreen');
  if (!overlay) return;
  const shouldLock = !!ownerAccessState.enforcementActive && !!ownerAccessState.blocked;
  overlay.classList.toggle('hidden', !shouldLock);
  if (!shouldLock) return;

  const status = String(ownerAccessState.status || '').toUpperCase();
  const isConfigError = status === 'CONFIGURATION_ERROR';
  const isOffline = !!ownerAccessState.isOfflineError || status === 'OFFLINE' || status === 'NETWORK_UNAVAILABLE';
  const isRejected = status === 'REJECTED';
  const isAuthRequired = !!ownerAccessState.authRequired || status === 'GOOGLE_SIGN_IN_REQUIRED' || status === 'AUTH_REQUIRED';
  const isChecking = status === 'CHECKING';
  const isPending = status === 'PENDING';
  const isAccountRestricted = status === 'ACCOUNT_RESTRICTED';

  const card = overlay.querySelector('.owner-lock-card');
  if (card) {
    card.classList.remove('state-auth', 'state-pending', 'state-checking', 'state-offline');
    if (isOffline) card.classList.add('state-offline');
    else if (isAuthRequired) card.classList.add('state-auth');
    else if (isChecking) card.classList.add('state-checking');
    else if (isPending) card.classList.add('state-pending');
  }

  let badge = 'SECURITY LOCK';
  let title = ownerAccessState.title || 'AUREM ACCESS DISABLED';
  let message = ownerAccessState.message || 'This installation is no longer authorized to use AUREM. Please contact the application administrator.';
  let noticeTone = 'error';

  if (isConfigError) {
    badge = 'CONFIGURATION ERROR';
    title = ownerAccessState.title || 'OWNER CONTROL MISCONFIGURED';
    message = ownerAccessState.message || 'Owner Control enforcement is enabled, but the backend endpoint is missing or invalid.';
  } else if (isOffline) {
    badge = 'OFFLINE / INTERNET REQUIRED';
    title = ownerAccessState.title || 'Internet Required';
    message = ownerAccessState.message || 'AUREM requires an active internet connection to verify device authorization. Connect to the internet and tap Re-check Authorization.';
    noticeTone = 'warn';
  } else if (isChecking) {
    badge = 'VERIFYING ACCESS';
    title = ownerAccessState.title || 'CHECKING AUTHORIZATION';
    message = ownerAccessState.message || 'Verifying device and Google account authorization…';
    noticeTone = 'warn';
  } else if (isAuthRequired) {
    badge = 'GOOGLE SIGN-IN REQUIRED';
    title = ownerAccessState.title || 'SIGN IN WITH GOOGLE TO CONTINUE';
    message = ownerAccessState.message || 'AUREM requires a verified Google account on this device. Sign in with Google to continue.';
    noticeTone = 'warn';
  } else if (isPending) {
    badge = 'APPROVAL PENDING';
    title = ownerAccessState.title || 'DEVICE PENDING APPROVAL';
    message = ownerAccessState.message || 'This installation is awaiting approval in AUREM Owner Control.';
    noticeTone = 'warn';
  } else if (isRejected) {
    badge = 'DEVICE REJECTED';
    title = ownerAccessState.title || 'DEVICE ACCESS REJECTED';
    message = ownerAccessState.message || 'This device registration was rejected by the owner. Contact the administrator if you believe this is a mistake.';
  } else if (isAccountRestricted) {
    badge = 'ACCOUNT RESTRICTED';
    title = ownerAccessState.title || 'AUREM ACCESS DISABLED';
    message = ownerAccessState.message || 'This installation is no longer authorized to use AUREM. Please contact the application administrator.';
  }

  $('ownerLockBadge').textContent = badge;
  $('ownerLockTitle').textContent = title;
  $('ownerLockMessage').textContent = message;

  const metaParts = [];
  if (ownerAccessState.deviceIdShort) metaParts.push('Device: ' + ownerAccessState.deviceIdShort);
  if (ownerAccessState.accountEmail) metaParts.push('Account: ' + ownerAccessState.accountEmail);
  if (ownerAccessState.status) metaParts.push('Status: ' + ownerAccessState.status);
  if (ownerAccessState.reason) metaParts.push(ownerAccessState.reason);
  $('ownerLockMeta').textContent = metaParts.join(' · ') || 'Authorization check required.';
  $('ownerLockMeta').className = 'notice ' + noticeTone + ' owner-lock-meta';

  const retryBtn = $('ownerLockRetryBtn');
  const signInBtn = $('ownerLockSignInBtn');
  const canNativeSignIn = !!window.AUREMNative?.requestGoogleSignIn;
  if (signInBtn) {
    signInBtn.classList.toggle('hidden', isConfigError || isOffline || isChecking || !canNativeSignIn);
    signInBtn.textContent = isAuthRequired ? 'Sign in with Google' : 'Switch / Sign in Google Account';
    signInBtn.className = 'action ' + (isAuthRequired ? 'primary' : 'ghost');
  }
  if (retryBtn) {
    retryBtn.className = 'action ' + (isAuthRequired && canNativeSignIn ? 'ghost' : 'primary');
    retryBtn.textContent = isChecking ? 'Checking…' : 'Re-check Authorization';
    retryBtn.disabled = isChecking;
  }
}

window.onAuremOwnerAccessChanged = (nextState) => {
  const wasApproved = !ownerAccessState.blocked && String(ownerAccessState.status || '').toUpperCase() === 'APPROVED';
  if (nextState && typeof nextState === 'object') {
    const incomingStatus = String(nextState.status || '').toUpperCase();
    if (wasApproved && incomingStatus === 'CHECKING') {
      return;
    }
    ownerAccessState = { ...ownerAccessState, ...nextState };
  }
  renderOwnerAccessLock();
  try {
    window.dispatchEvent(new CustomEvent('aurem-owner-access-changed', { detail: ownerAccessState }));
  } catch (_) {}
};

const OWNER_ACTION_AUTH_TIMEOUT_MS = 20000;

window.onAuremOwnerActionResult = (callbackId, allowed, message, stateObj) => {
  if (stateObj && typeof stateObj === 'object') {
    window.onAuremOwnerAccessChanged(stateObj);
  }
  const entry = pendingOwnerChecks.get(callbackId);
  if (!entry || entry.settled) return;
  entry.settled = true;
  clearTimeout(entry.timer);
  pendingOwnerChecks.delete(callbackId);
  const blockedNow = (stateObj && typeof stateObj === 'object')
    ? !!stateObj.blocked
    : !!ownerAccessState.blocked;
  const permitted = allowed === true && !blockedNow;
  if (!permitted) {
    toast(message || 'Authorization check failed. Please verify your internet connection and try again.');
  }
  entry.resolve(permitted);
};

window.auremEnsureOwnerAccess = async (timeoutMsOverride) => {
  if (typeof window.AUREMNative?.getOwnerAccessState === 'function') {
    try {
      const latest = JSON.parse(window.AUREMNative.getOwnerAccessState());
      if (latest && typeof latest === 'object') {
        ownerAccessState = { ...ownerAccessState, ...latest };
      }
    } catch (_) {
      if (ownerAccessState.enforcementActive) {
        toast('Unable to read Owner Control state. Action blocked for security.');
        return false;
      }
    }
  }
  if (!ownerAccessState.enforcementActive) {
    return true;
  }
  if (ownerAccessState.blocked) {
    renderOwnerAccessLock();
    const isCfg = String(ownerAccessState.status || '').toUpperCase() === 'CONFIGURATION_ERROR';
    toast(isCfg
      ? (ownerAccessState.message || 'Owner Control endpoint is missing or invalid.')
      : (ownerAccessState.isOfflineError
        ? 'Owner Control server unreachable. Reconnect to verify authorization.'
        : (ownerAccessState.authRequired
          ? 'Sign in with Google to verify authorization.'
          : 'This installation is no longer authorized to use AUREM.')));
    return false;
  }
  if (typeof window.AUREMNative?.checkOwnerAccessBeforeAction !== 'function') {
    toast('Owner authorization verification is unavailable on this device. Action blocked for security.');
    return false;
  }
  if (typeof window.onAuremOwnerActionResult !== 'function') {
    toast('Owner authorization callback is unavailable. Action blocked for security.');
    return false;
  }
  const timeoutMs = Number(timeoutMsOverride) > 0 ? Number(timeoutMsOverride) : OWNER_ACTION_AUTH_TIMEOUT_MS;
  const callbackId = 'own-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
  return new Promise((resolve) => {
    const settleDenied = (errMsg) => {
      const entry = pendingOwnerChecks.get(callbackId);
      if (!entry || entry.settled) return;
      entry.settled = true;
      clearTimeout(entry.timer);
      pendingOwnerChecks.delete(callbackId);
      if (errMsg) toast(errMsg);
      resolve(false);
    };
    const timer = setTimeout(() => {
      settleDenied('Authorization verification timed out. Check your internet connection and try again.');
    }, timeoutMs);
    pendingOwnerChecks.set(callbackId, { resolve, timer, settled: false });
    try {
      window.AUREMNative.checkOwnerAccessBeforeAction(callbackId);
    } catch (_) {
      settleDenied('Owner authorization verification failed. Check your connection and try again.');
    }
  });
};

$('ownerLockRetryBtn')?.addEventListener('click', () => {
  if (window.AUREMNative?.recheckOwnerAccessNow) {
    toast('Checking AUREM authorization…');
    window.AUREMNative.recheckOwnerAccessNow();
  } else {
    renderOwnerAccessLock();
  }
});

$('ownerLockSignInBtn')?.addEventListener('click', () => {
  window.AUREMNative?.requestGoogleSignIn?.();
});

function initAuth() {
  if (window.AUREMNative?.getSignedInUser) {
    try {
      const raw = window.AUREMNative.getSignedInUser();
      const parsed = JSON.parse(raw);
      window.onAuremAuthChanged(parsed);
    } catch (e) {
      renderAuth();
    }
  } else {
    renderAuth();
  }
  if (window.AUREMNative?.getOwnerAccessState) {
    try {
      const parsed = JSON.parse(window.AUREMNative.getOwnerAccessState());
      window.onAuremOwnerAccessChanged(parsed);
    } catch (_) {}
  }
}

/* Built-In GitHub Releases Auto-Updater UI (Zero-Interruption) */
let appUpdateState = {
  status: 'IDLE',
  installedPackageId: 'com.aurem.app.zvgsxn',
  installedVersionName: '1.2.0',
  installedVersionCode: 3,
  latestVersionName: '',
  latestVersionCode: 0,
  tagName: '',
  releaseNotes: '',
  apkSizeBytes: 0,
  downloadedBytes: 0,
  totalBytes: 0,
  downloadPercent: 0,
  message: 'Tap Check for Updates to check GitHub Releases.',
  isAutoCheck: false,
  dismissedLater: false,
  canRetry: false,
  canCancel: false,
  hasVerifiedApk: false
};
let updateDialogOpen = false;
let autoPromptShownVersion = 0;

function formatBytesMb(bytes) {
  const num = Number(bytes || 0);
  if (!Number.isFinite(num) || num <= 0) return '0 MB';
  return (num / (1024 * 1024)).toFixed(1) + ' MB';
}

function readUpdatePromptBlockers() {
  const lockOverlay = $('ownerAccessLockScreen');
  const miniPrev = $('auremMiniPreview');
  const tutRoot = $('tutorialOverlayRoot');
  const activeTag = String(document.activeElement?.tagName || '').toUpperCase();
  const isVisible = id => {
    const el = $(id);
    return !!(el && !el.classList.contains('hidden'));
  };
  const anyDialogOpen = !!($('sharedScannerDialog')?.open || $('walkDecisionDialog')?.open || document.querySelector('dialog[open]'));
  const exportInProgress = isTurboExportBusy() || (typeof corePrintInFlight !== 'undefined' && !!corePrintInFlight);
  return {
    ownerBlocked: !!(ownerAccessState?.enforcementActive && ownerAccessState?.blocked) || isVisible('ownerAccessLockScreen'),
    scannerOpen: !!($('sharedScannerDialog')?.open || (typeof sharedScannerStream !== 'undefined' && sharedScannerStream)),
    dialogOpen: anyDialogOpen || !!(lockOverlay && !lockOverlay.classList.contains('hidden')),
    miniPreviewVisible: !!(miniPrev && !miniPrev.classList.contains('hidden')),
    tutorialVisible: !!(tutRoot && !tutRoot.classList.contains('hidden')),
    editorVisible: isVisible('editForm') || isVisible('boardQuickEdit') || isVisible('nEditor') || isVisible('repLayerControls'),
    inputFocused: activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT',
    exportBusy: exportInProgress
  };
}

function isSafeToPresentAutoUpdatePrompt() {
  const b = readUpdatePromptBlockers();
  return !Object.values(b).some(Boolean);
}

function setAppUpdateDialogVisible(visible) {
  updateDialogOpen = !!visible;
  const dlg = $('appUpdateDialog');
  if (dlg) dlg.classList.toggle('hidden', !updateDialogOpen);
}

function renderAppUpdateUi() {
  const s = appUpdateState || {};
  const status = String(s.status || 'IDLE').toUpperCase();
  const copy = getUpdatePopupCopy(s);
  const hasNewUpdate = copy.hasNewUpdate;

  const headerBtn = $('checkUpdatesBtn');
  const dot = $('updateAvailDot');
  if (headerBtn) headerBtn.classList.toggle('has-update', hasNewUpdate);
  if (dot) dot.classList.toggle('hidden', !hasNewUpdate);

  const curVerStr = `${s.installedVersionName || '1.2.0'} (Build ${s.installedVersionCode || 3})`;
  const latestVerStr = s.latestVersionName
    ? `${s.latestVersionName}${s.latestVersionCode ? ` (Build ${s.latestVersionCode})` : ''}`
    : (status === 'UP_TO_DATE' ? curVerStr : '—');

  if ($('updateCurrentVer')) $('updateCurrentVer').textContent = curVerStr;
  if ($('updateLatestVer')) $('updateLatestVer').textContent = latestVerStr;

  const titleEl = $('appUpdateTitle');
  const badgeEl = $('appUpdateBadge');
  if (titleEl) titleEl.textContent = copy.heading;
  if (badgeEl) badgeEl.textContent = copy.badge;

  const notesText = String(s.releaseNotes || '').trim();
  const showNotes = !!notesText && hasNewUpdate;
  $('updateNotesSection')?.classList.toggle('hidden', !showNotes);
  if ($('updateNotesBody')) $('updateNotesBody').textContent = notesText;

  const showProgress = status === 'DOWNLOADING' || status === 'VERIFYING';
  $('updateProgressSection')?.classList.toggle('hidden', !showProgress);
  if (showProgress) {
    const pct = Math.max(0, Math.min(100, Number(s.downloadPercent || 0)));
    if ($('updateProgressPct')) $('updateProgressPct').textContent = `${pct}%`;
    const total = Number(s.totalBytes || s.apkSizeBytes || 0);
    const done = Number(s.downloadedBytes || 0);
    if ($('updateProgressBytes')) {
      $('updateProgressBytes').textContent = total > 0 ? `${formatBytesMb(done)} / ${formatBytesMb(total)}` : formatBytesMb(done);
    }
    if ($('updateProgressFill')) $('updateProgressFill').style.width = `${pct}%`;
    $('updateProgressBar')?.setAttribute('aria-valuenow', String(pct));
  }

  const noticeEl = $('updateStatusNotice');
  if (noticeEl) {
    noticeEl.textContent = s.message || (status === 'UP_TO_DATE' ? 'You are using the latest version' : 'Ready to check GitHub Releases.');
    noticeEl.className = 'notice compact-pill ' + (
      status === 'ERROR' ? 'bad' : (status === 'UP_TO_DATE' || status === 'READY_TO_INSTALL' ? 'good' : (hasNewUpdate ? 'warn' : ''))
    );
  }

  const canDownloadOrInstall = status === 'UPDATE_AVAILABLE' || status === 'READY_TO_INSTALL';
  const isChecking = status === 'CHECKING';
  const isDownloading = status === 'DOWNLOADING';
  const isVerifying = status === 'VERIFYING';
  const needsPerm = status === 'PERMISSION_REQUIRED';
  const isErrorRetry = status === 'ERROR' && !!s.canRetry;

  const dlBtn = $('updateDownloadInstallBtn');
  if (dlBtn) {
    dlBtn.classList.toggle('hidden', !canDownloadOrInstall);
    dlBtn.textContent = copy.primaryLabel;
    dlBtn.disabled = isDownloading || isVerifying;
  }
  $('updateSettingsBtn')?.classList.toggle('hidden', !needsPerm);
  $('updateRetryBtn')?.classList.toggle('hidden', !isErrorRetry);
  $('updateCancelBtn')?.classList.toggle('hidden', !(isDownloading && s.canCancel));
  const laterBtn = $('updateLaterBtn');
  if (laterBtn) {
    laterBtn.textContent = copy.secondaryLabel;
    laterBtn.classList.toggle('hidden', !canDownloadOrInstall);
  }

  const recheckBtn = $('updateRecheckBtn');
  if (recheckBtn) {
    recheckBtn.classList.toggle('hidden', isDownloading || isVerifying || needsPerm);
    recheckBtn.disabled = isChecking;
    recheckBtn.textContent = isChecking ? 'Checking…' : 'Check for Updates';
  }
}

function maybeAutoPresentUpdateModal() {
  const decision = evaluateAutoUpdatePrompt({
    updateState: appUpdateState,
    autoPromptShownVersion,
    blockers: readUpdatePromptBlockers()
  });
  if (decision.shouldShow) {
    autoPromptShownVersion = decision.nextShownVersion;
    setAppUpdateDialogVisible(true);
  }
}
window.auremMaybePresentUpdateModal = maybeAutoPresentUpdateModal;

window.onAuremUpdateStateChanged = (nextState) => {
  if (nextState && typeof nextState === 'object') {
    appUpdateState = { ...appUpdateState, ...nextState };
  }
  renderAppUpdateUi();
  maybeAutoPresentUpdateModal();
};

window.addEventListener('aurem-owner-access-changed', () => {
  maybeAutoPresentUpdateModal();
});

$('checkUpdatesBtn')?.addEventListener('click', () => {
  setAppUpdateDialogVisible(true);
  renderAppUpdateUi();
  if (window.AUREMNative?.checkForUpdates) {
    window.AUREMNative.checkForUpdates(true);
  } else {
    appUpdateState = {
      ...appUpdateState,
      status: 'UP_TO_DATE',
      message: 'Built-in APK updater runs inside the installed AUREM Android app.'
    };
    renderAppUpdateUi();
  }
});

$('updateRecheckBtn')?.addEventListener('click', () => {
  if (window.AUREMNative?.checkForUpdates) {
    window.AUREMNative.checkForUpdates(true);
  }
});

$('updateDownloadInstallBtn')?.addEventListener('click', () => {
  window.AUREMNative?.downloadAndInstallUpdate?.();
});

$('updateRetryBtn')?.addEventListener('click', () => {
  if (appUpdateState?.latestVersionCode > 0 && appUpdateState?.latestVersionName) {
    window.AUREMNative?.downloadAndInstallUpdate?.();
  } else {
    window.AUREMNative?.checkForUpdates?.(true);
  }
});

$('updateCancelBtn')?.addEventListener('click', () => {
  window.AUREMNative?.cancelUpdateDownload?.();
});

$('updateSettingsBtn')?.addEventListener('click', () => {
  window.AUREMNative?.openInstallPermissionSettings?.();
});

$('updateLaterBtn')?.addEventListener('click', () => {
  appUpdateState = { ...appUpdateState, dismissedLater: true };
  autoPromptShownVersion = Number(appUpdateState.latestVersionCode || autoPromptShownVersion || 0);
  window.AUREMNative?.dismissUpdateLater?.();
  setAppUpdateDialogVisible(false);
});

$('updateCloseBtn')?.addEventListener('click', () => {
  setAppUpdateDialogVisible(false);
});

$('updateCloseXBtn')?.addEventListener('click', () => {
  setAppUpdateDialogVisible(false);
});

function initUpdater() {
  if (window.AUREMNative?.getAppUpdateState) {
    try {
      const parsed = JSON.parse(window.AUREMNative.getAppUpdateState());
      window.onAuremUpdateStateChanged(parsed);
    } catch (_) {
      renderAppUpdateUi();
    }
  } else {
    renderAppUpdateUi();
  }
}

/* Scanner Sound Feedback Setting (ON/OFF, persisted locally in SharedPreferences) */
let scannerSoundEnabled = true;
let lastJsBeepAtMs = 0;

function readInitialScannerSoundPref() {
  if (typeof window.AUREMNative?.isScannerSoundEnabled === 'function') {
    try {
      return !!window.AUREMNative.isScannerSoundEnabled();
    } catch (_) {}
  }
  try {
    const saved = localStorage.getItem('aurem-scanner-sound');
    if (saved === '0' || saved === 'false') return false;
    if (saved === '1' || saved === 'true') return true;
  } catch (_) {}
  return true;
}

function syncScannerSoundUi() {
  const on = !!scannerSoundEnabled;
  const label = on ? 'Scanner Sound: ON' : 'Scanner Sound: OFF';
  const btn = $('scannerSoundToggle');
  if (btn) {
    btn.classList.toggle('active', on);
    btn.classList.toggle('is-muted', !on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
  }
  if ($('scannerSoundState')) $('scannerSoundState').textContent = on ? 'ON' : 'OFF';
  const modalBtn = $('scannerSoundModalToggle');
  if (modalBtn) {
    modalBtn.textContent = on ? 'Sound: ON' : 'Sound: OFF';
    modalBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    modalBtn.setAttribute('aria-label', label);
  }
}

function setScannerSoundPreference(nextEnabled) {
  const desired = !!nextEnabled;
  let persisted = desired;
  if (typeof window.AUREMNative?.setScannerSoundEnabled === 'function') {
    try {
      persisted = !!window.AUREMNative.setScannerSoundEnabled(desired);
    } catch (_) {}
  }
  try {
    localStorage.setItem('aurem-scanner-sound', persisted ? '1' : '0');
  } catch (_) {}
  scannerSoundEnabled = persisted;
  syncScannerSoundUi();
  toast(persisted ? 'Scanner Sound: ON' : 'Scanner Sound: OFF');
  return persisted;
}

window.onAuremScannerSoundChanged = (enabled) => {
  scannerSoundEnabled = !!enabled;
  try {
    localStorage.setItem('aurem-scanner-sound', scannerSoundEnabled ? '1' : '0');
  } catch (_) {}
  syncScannerSoundUi();
};

window.auremPlayScanSuccessSound = () => {
  if (!scannerSoundEnabled) return false;
  if (lastConfirmedScanWasManual) return false;
  const now = Date.now();
  if (now - lastJsBeepAtMs < 260) return false;
  lastJsBeepAtMs = now;
  if (typeof window.AUREMNative?.playScanSuccessSound === 'function') {
    try {
      return !!window.AUREMNative.playScanSuccessSound();
    } catch (_) {
      return false;
    }
  }
  return false;
};

$('scannerSoundToggle')?.addEventListener('click', () => {
  setScannerSoundPreference(!scannerSoundEnabled);
});

$('scannerSoundModalToggle')?.addEventListener('click', () => {
  setScannerSoundPreference(!scannerSoundEnabled);
});

function initScannerSound() {
  scannerSoundEnabled = readInitialScannerSoundPref();
  syncScannerSoundUi();
}

init();
initAuth();
initUpdater();
initScannerSound();
initTutorials();
