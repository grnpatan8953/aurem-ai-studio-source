/* One durable AUREM product register: never modifies REG-STAT or daily prices. */
const KEY='auremVerifiedProductsV7';
const ALL_VALID_SIZES=new Set(['1/20','1/9','1/8','1/4','1/3','1/2','1/1','1/5','1/6']);
const CORE_VALID_SIZES=new Set(['1/20','1/9','1/8','1/4','1/3','1/2','1/1']);
const PRODUCT_MEMORY_FORMAT='AUREM_PRODUCT_MEMORY_V1';
const PRODUCT_MEMORY_VERSION=1;

let data=Object.create(null);
let loadState='unloaded';
let queue=Promise.resolve();

function database(){
 return new Promise((ok,bad)=>{
  const r=indexedDB.open('AUREM_Offline_Data',1);
  r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('data'))r.result.createObjectStore('data')};
  r.onsuccess=()=>ok(r.result);
  r.onerror=()=>bad(r.error);
 });
}

function readExistingFromDb(db){
 return new Promise((ok,bad)=>{
  const t=db.transaction('data');
  const r=t.objectStore('data').get(KEY);
  r.onsuccess=()=>ok(r.result&&typeof r.result==='object'?r.result:Object.create(null));
  r.onerror=()=>bad(r.error);
 });
}

export async function loadVerified(){
 const db=await database();
 try{
  const v=await readExistingFromDb(db);
  const next=Object.create(null);
  for(const [k,rec]of Object.entries(v)){
   if(/^\d{9}$/.test(k)&&rec&&typeof rec==='object')next[k]=rec;
  }
  data=next;
  loadState='loaded';
  return data;
 }catch(e){
  loadState='failed';
  throw e;
 }finally{
  db.close();
 }
}

export function isVerifiedLoaded(){return loadState==='loaded'}
export function verified(code){return data[String(code)]||null}
export function allVerified(){return Object.values(data)}
export function verifiedName(code,stockName){const v=verified(code);return v?.name||stockName}

export function verifiedChoice(code){
 const v=verified(code)||{};
 const coreSize=CORE_VALID_SIZES.has(v.coreSize)?v.coreSize:(v.kind==='core'&&CORE_VALID_SIZES.has(v.size)?v.size:'');
 const noncoreSize=ALL_VALID_SIZES.has(v.noncoreSize)?v.noncoreSize:(ALL_VALID_SIZES.has(v.size)?v.size:'');
 const noncoreKind=v.noncoreKind==='save'||v.noncoreKind==='final'?v.noncoreKind:'';
 return {
  name:v.name||'',
  qty:v.qty||'',
  unit:v.unit||'',
  size:noncoreSize||'1/8',
  coreSize,
  noncoreSize,
  noncoreKind,
  copies:1,
   pcs:v.pcs||'',
   underSize:v.underSize||'',
   homeSize:v.homeSize||'',
   homeDims:v.homeDims||'',
   homeUnit:v.homeUnit||'',
   infoPcs:!!v.infoPcs,
   infoUnder:!!v.infoUnder,
   infoHome:!!v.infoHome,
   infoWarranty:!!v.infoWarranty,
   warrantyDuration:v.warrantyDuration||'1',
   warrantyUnit:v.warrantyUnit||'YEAR',
   warrantyText:v.warrantyText||'',
   infoVolume:!!v.infoVolume,
   volumeAmount:String(v.volumeAmount||''),
   volumeUnit:String(v.volumeUnit||'ML'),
   useGujarati:!!v.useGujarati,
   gujaratiName:String(v.gujaratiName||'')
  };
 }

function applyRecordPatch(old,code,patch){
 const base=old||{code,locations:[]};
 const cleanPatch={...patch};
 delete cleanPatch.copies;
 delete cleanPatch.mrp;
 delete cleanPatch.retail;
 delete cleanPatch.sp;
 delete cleanPatch.mrpOverride;
 delete cleanPatch.spOverride;
 const record={...base,...cleanPatch,code,locations:Array.isArray(base.locations)?base.locations:[],updatedAt:Date.now()};
 delete record.copies;
 delete record.mrp;
 delete record.retail;
 delete record.sp;
 delete record.mrpOverride;
 delete record.spOverride;
 if(cleanPatch.location){
  const {rack,category}=cleanPatch.location;
  const loc={rack:String(rack||'').trim().toUpperCase(),category:String(category||'').trim().toUpperCase()};
  if(!loc.rack||!loc.category)throw Error('Rack and category are required');
  record.locations=[...record.locations.filter(x=>x.rack!==loc.rack),loc];
 }
 delete record.location;
 return record;
}

export function saveVerified(code,patch){
 code=String(code);
 if(!/^\d{9}$/.test(code))throw Error('Invalid permanent Bansal CODE');
 const tentative=applyRecordPatch(verified(code),code,patch);
 if(typeof window!=='undefined'&&window.__auremTutorialPracticeActive){
  return Promise.resolve(tentative);
 }
 data[code]=tentative;
 const op=queue.catch(()=>{}).then(async()=>{
  const db=await database();
  try{
   if(loadState!=='loaded'){
    const disk=await readExistingFromDb(db);
    const merged=Object.create(null);
    for(const [k,v]of Object.entries(disk)){
     if(/^\d{9}$/.test(k)&&v&&typeof v==='object')merged[k]=v;
    }
    for(const [k,v]of Object.entries(data)){
     merged[k]=v;
    }
    merged[code]=applyRecordPatch(disk[code],code,patch);
    data=merged;
    loadState='loaded';
   }
   const snapshot=structuredClone(data);
   await new Promise((ok,bad)=>{
    const t=db.transaction('data','readwrite');
    t.objectStore('data').put(snapshot,KEY);
    t.oncomplete=ok;
    t.onerror=()=>bad(t.error);
    t.onabort=()=>bad(t.error||Error('Verified data transaction aborted'));
   });
  }finally{
   db.close();
  }
 });
 queue=op;
 return op.then(()=>{
  if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent('aurem-verified-updated',{detail:{code}}));
  return data[code];
 });
}

export async function restoreVerified(records){
 if(!Array.isArray(records)||records.length>100000)throw Error('Invalid or oversized Audit backup');
 for(const entry of records){
  if(!entry||!/^\d{9}$/.test(String(entry.code||'')))throw Error('Invalid Bansal CODE in backup');
  const {location,locations,updatedAt,...fields}=entry;
  if(Array.isArray(locations)&&locations.length>250)throw Error('Too many rack locations for '+entry.code);
  await saveVerified(entry.code,{...fields});
  for(const l of locations||[]){
   if(!l||!l.rack||!l.category)throw Error('Invalid rack entry in backup');
   await saveVerified(entry.code,{location:l});
  }
 }
 return records.length;
}

export async function replaceProductLocations(code,locations){
 code=String(code);
 if(!/^\d{9}$/.test(code))throw Error('Invalid permanent Bansal CODE');
 const normalized=[];
 for(const l of locations||[]){
  const rack=String(l?.rack||'').trim().toUpperCase();
  const category=String(l?.category||'').trim().toUpperCase();
  if(!rack||!category)throw Error('Rack and category are required for '+code);
  if(!normalized.some(x=>x.rack===rack&&x.category===category))normalized.push({rack,category});
 }
 if(typeof window!=='undefined'&&window.__auremTutorialPracticeActive){
  const old=data[code]||{code,locations:[]};
  return {...old,code,locations:normalized,updatedAt:Date.now()};
 }
 const op=queue.catch(()=>{}).then(async()=>{
  const db=await database();
  try{
   if(loadState!=='loaded'){
    const disk=await readExistingFromDb(db);
    data={...disk,...data};
    loadState='loaded';
   }
   const old=data[code]||{code,locations:[]};
   data[code]={...old,code,locations:normalized,updatedAt:Date.now()};
   const snapshot=structuredClone(data);
   await new Promise((ok,bad)=>{
    const t=db.transaction('data','readwrite');
    t.objectStore('data').put(snapshot,KEY);
    t.oncomplete=ok;
    t.onerror=()=>bad(t.error);
   });
  }finally{
   db.close();
  }
 });
 queue=op;
 await op;
 if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent('aurem-verified-updated',{detail:{code}}));
 return data[code];
}

export function buildProductMemoryExport(){
 const products=Object.create(null);
 for(const entry of allVerified()){
  const code=String(entry?.code||'');
  if(!/^\d{9}$/.test(code))continue;
  const hasPrefs=!!(entry.name||entry.coreSize||entry.noncoreSize||entry.size||entry.noncoreKind||entry.qty||entry.unit||entry.infoPcs||entry.infoUnder||entry.infoHome||entry.infoWarranty||entry.infoVolume||entry.useGujarati||entry.gujaratiName);
  if(!hasPrefs)continue;
  const item={code};
  if(entry.name)item.name=String(entry.name).trim().toUpperCase();
  if(entry.kind==='core'||entry.kind==='noncore')item.kind=entry.kind;
  if(CORE_VALID_SIZES.has(entry.coreSize))item.coreSize=entry.coreSize;
  if(ALL_VALID_SIZES.has(entry.noncoreSize))item.noncoreSize=entry.noncoreSize;
  if(ALL_VALID_SIZES.has(entry.size))item.size=entry.size;
  if(entry.noncoreKind==='final'||entry.noncoreKind==='save')item.noncoreKind=entry.noncoreKind;
  if(entry.qty!==undefined&&entry.qty!=='')item.qty=String(entry.qty);
  if(entry.unit!==undefined&&entry.unit!=='')item.unit=String(entry.unit).toUpperCase();
   if(entry.infoPcs!==undefined)item.infoPcs=!!entry.infoPcs;
   if(entry.pcs!==undefined&&entry.pcs!=='')item.pcs=String(entry.pcs).trim().replace(/\s+/g,'');
   if(entry.infoUnder!==undefined)item.infoUnder=!!entry.infoUnder;
   if(entry.underSize!==undefined&&entry.underSize!=='')item.underSize=String(entry.underSize).trim().toUpperCase();
   if(entry.infoHome!==undefined)item.infoHome=!!entry.infoHome;
   if(entry.homeSize!==undefined&&entry.homeSize!=='')item.homeSize=String(entry.homeSize).trim().toUpperCase();
   if(entry.homeDims!==undefined&&entry.homeDims!=='')item.homeDims=String(entry.homeDims).trim().toUpperCase();
   if(entry.homeUnit!==undefined&&entry.homeUnit!=='')item.homeUnit=String(entry.homeUnit).trim().toUpperCase();
   if(entry.infoVolume!==undefined)item.infoVolume=!!entry.infoVolume;
   if(entry.volumeAmount!==undefined&&entry.volumeAmount!=='')item.volumeAmount=String(entry.volumeAmount).trim();
   if(entry.volumeUnit!==undefined&&entry.volumeUnit!=='')item.volumeUnit=String(entry.volumeUnit).trim().toUpperCase();
   if(entry.infoWarranty!==undefined)item.infoWarranty=!!entry.infoWarranty;
  if(entry.warrantyDuration!==undefined&&entry.warrantyDuration!=='')item.warrantyDuration=String(entry.warrantyDuration);
  if(entry.warrantyUnit!==undefined&&entry.warrantyUnit!=='')item.warrantyUnit=String(entry.warrantyUnit).toUpperCase();
  if(entry.warrantyText!==undefined&&entry.warrantyText!=='')item.warrantyText=String(entry.warrantyText).trim().toUpperCase();
  if(entry.useGujarati!==undefined)item.useGujarati=!!entry.useGujarati;
  if(entry.gujaratiName!==undefined&&entry.gujaratiName!=='')item.gujaratiName=String(entry.gujaratiName).trim();
  if(entry.updatedAt)item.updatedAt=Number(entry.updatedAt)||Date.now();
  products[code]=item;
 }
 return {
  format:PRODUCT_MEMORY_FORMAT,
  version:PRODUCT_MEMORY_VERSION,
  exportedAt:new Date().toISOString(),
  count:Object.keys(products).length,
  products
 };
}

export function validateProductMemoryImport(doc){
 if(!doc||typeof doc!=='object'||Array.isArray(doc))throw Error('Invalid product memory JSON structure.');
 if(doc.format!==PRODUCT_MEMORY_FORMAT)throw Error('Unsupported file format. Expected AUREM_PRODUCT_MEMORY_V1.');
 if(doc.version!==PRODUCT_MEMORY_VERSION)throw Error('Unsupported product memory version: '+doc.version);
 if(!doc.products||typeof doc.products!=='object'||Array.isArray(doc.products))throw Error('Product memory file is missing a valid products map.');
 const entries=Object.entries(doc.products);
 if(entries.length>100000)throw Error('Product memory file exceeds 100,000 products.');
 const validated=Object.create(null);
 let overwriting=0,added=0;
 for(const [rawCode,item]of entries){
  const code=String(rawCode||'').trim();
  if(!/^\d{9}$/.test(code))throw Error('Invalid Bansal CODE in backup: '+rawCode);
  if(!item||typeof item!=='object'||Array.isArray(item))throw Error('Invalid product record for CODE '+code);
  if(item.code!==undefined&&String(item.code)!==code)throw Error('Mismatched Bansal CODE inside record '+code);
  const patch={};
  if(item.name!==undefined){
   const nm=String(item.name).trim().replace(/\s+/g,' ').toUpperCase();
   if(!nm)throw Error('Empty product name for CODE '+code);
   patch.name=nm;
  }
  if(item.kind!==undefined&&item.kind!==''){
   if(item.kind!=='core'&&item.kind!=='noncore')throw Error('Invalid section kind for CODE '+code);
   patch.kind=item.kind;
  }
  if(item.coreSize!==undefined&&item.coreSize!==''){
   if(!CORE_VALID_SIZES.has(item.coreSize))throw Error('Invalid CORE board size for CODE '+code);
   patch.coreSize=item.coreSize;
  }
  if(item.noncoreSize!==undefined&&item.noncoreSize!==''){
   if(!ALL_VALID_SIZES.has(item.noncoreSize))throw Error('Invalid NON-CORE board size for CODE '+code);
   patch.noncoreSize=item.noncoreSize;
  }
  if(item.size!==undefined&&item.size!==''){
   if(!ALL_VALID_SIZES.has(item.size))throw Error('Invalid board size for CODE '+code);
   patch.size=item.size;
  }
  if(item.noncoreKind!==undefined&&item.noncoreKind!==''){
   if(item.noncoreKind!=='final'&&item.noncoreKind!=='save')throw Error('Invalid NON-CORE board header for CODE '+code);
   patch.noncoreKind=item.noncoreKind;
  }
  if(item.qty!==undefined&&item.qty!==''){
   const q=String(item.qty).trim();
   if(!/^\d+(?:\.\d+)?$/.test(q)||Number(q)<=0)throw Error('Invalid quantity for CODE '+code);
   patch.qty=q;
  }
  if(item.unit!==undefined){
   patch.unit=String(item.unit).trim().toUpperCase();
  }
   if(item.infoPcs!==undefined)patch.infoPcs=!!item.infoPcs;
   if(item.pcs!==undefined&&item.pcs!==''){
    const pcs=String(item.pcs).trim().replace(/\s+/g,'');
    const validPcs=/^\d{1,4}(?:\+\d{1,4})*$/.test(pcs)&&pcs.split('+').every(n=>Number(n)>=1);
    if(patch.infoPcs&&!validPcs)throw Error('Invalid PCS value for CODE '+code);
    patch.pcs=pcs;
   }
   if(item.infoUnder!==undefined)patch.infoUnder=!!item.infoUnder;
   if(item.underSize!==undefined)patch.underSize=String(item.underSize).trim().toUpperCase();
   if(item.infoHome!==undefined)patch.infoHome=!!item.infoHome;
   if(item.homeSize!==undefined)patch.homeSize=String(item.homeSize).trim().toUpperCase();
   if(item.homeDims!==undefined)patch.homeDims=String(item.homeDims).trim().toUpperCase();
   if(item.homeUnit!==undefined)patch.homeUnit=String(item.homeUnit).trim().toUpperCase();
   if(patch.infoUnder&&patch.infoHome)throw Error('Both garment and doormat sizes enabled for CODE '+code);
   if(item.infoVolume!==undefined)patch.infoVolume=!!item.infoVolume;
   if(item.volumeAmount!==undefined&&item.volumeAmount!==''){
    const va=String(item.volumeAmount).trim();
    if(!/^\d+(?:\.\d+)?$/.test(va)||Number(va)<=0)throw Error('Invalid volume amount for CODE '+code);
    patch.volumeAmount=va;
   }
   if(item.volumeUnit!==undefined)patch.volumeUnit=String(item.volumeUnit).trim().toUpperCase();
   if(patch.infoVolume&&!patch.volumeAmount)throw Error('Missing volume amount for CODE '+code);
  if(item.infoWarranty!==undefined)patch.infoWarranty=!!item.infoWarranty;
  if(item.warrantyDuration!==undefined&&item.warrantyDuration!=='')patch.warrantyDuration=String(item.warrantyDuration);
  if(item.warrantyUnit!==undefined&&item.warrantyUnit!=='')patch.warrantyUnit=String(item.warrantyUnit).toUpperCase();
  if(item.warrantyText!==undefined)patch.warrantyText=String(item.warrantyText).trim().toUpperCase();
  if(item.useGujarati!==undefined)patch.useGujarati=!!item.useGujarati;
  if(item.gujaratiName!==undefined){
   if(typeof item.gujaratiName!=='string')throw Error('Invalid Gujarati product name for CODE '+code);
   patch.gujaratiName=item.gujaratiName.trim().replace(/\s+/g,' ').slice(0,120);
  }
  validated[code]=patch;
  if(verified(code))overwriting++;else added++;
 }
 return {validated,total:entries.length,overwriting,added};
}

export async function applyProductMemoryImport(validated){
 const op=queue.catch(()=>{}).then(async()=>{
  const db=await database();
  try{
   if(loadState!=='loaded'){
    const disk=await readExistingFromDb(db);
    data={...disk,...data};
    loadState='loaded';
   }
   const next=Object.assign(Object.create(null),data);
   for(const [code,patch]of Object.entries(validated)){
    const existing=next[code]||{code,locations:[]};
    const merged=applyRecordPatch(existing,code,patch);
    merged.locations=Array.isArray(existing.locations)?existing.locations:[];
    next[code]=merged;
   }
   const snapshot=structuredClone(next);
   await new Promise((ok,bad)=>{
    const t=db.transaction('data','readwrite');
    t.objectStore('data').put(snapshot,KEY);
    t.oncomplete=ok;
    t.onerror=()=>bad(t.error);
    t.onabort=()=>bad(t.error||Error('Product memory import transaction aborted'));
   });
   data=next;
  }finally{
   db.close();
  }
 });
 queue=op;
 await op;
 if(typeof window!=='undefined'){
  for(const code of Object.keys(validated)){
   window.dispatchEvent(new CustomEvent('aurem-verified-updated',{detail:{code}}));
  }
 }
 return Object.keys(validated).length;
}
