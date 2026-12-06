/* Workbook reader for modern .xlsx: parses every worksheet; no CDN or network access. */
const decoder=new TextDecoder('utf-8');
export async function unzip(buffer){
 const bytes=new Uint8Array(buffer),view=new DataView(buffer);let end=-1;
 for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--)if(view.getUint32(i,true)===0x06054b50){end=i;break}
 if(end<0)throw Error('Not a valid XLSX file.');
 const total=view.getUint16(end+10,true),start=view.getUint32(end+16,true),files={};let cur=start;
 for(let i=0;i<total;i++){
  if(view.getUint32(cur,true)!==0x02014b50)throw Error('Invalid XLSX archive index.');
  const method=view.getUint16(cur+10,true),size=view.getUint32(cur+20,true),nl=view.getUint16(cur+28,true),xl=view.getUint16(cur+30,true),cl=view.getUint16(cur+32,true),offset=view.getUint32(cur+42,true),name=decoder.decode(bytes.subarray(cur+46,cur+46+nl));cur+=46+nl+xl+cl;
  if(!(/^(xl\/worksheets\/sheet\d+\.xml|xl\/sharedStrings\.xml|xl\/styles\.xml|xl\/workbook\.xml|xl\/_rels\/workbook\.xml\.rels)$/.test(name)))continue;
  if(view.getUint32(offset,true)!==0x04034b50)throw Error('Corrupt XLSX entry.');
  const lf=view.getUint16(offset+26,true),le=view.getUint16(offset+28,true),data=bytes.slice(offset+30+lf+le,offset+30+lf+le+size);
  if(method===0)files[name]=decoder.decode(data);
  else if(method===8){if(!globalThis.DecompressionStream)throw Error('This browser cannot open compressed Excel files. Use modern Chrome or Edge.');
   const raw=await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();files[name]=decoder.decode(new Uint8Array(raw));}
  else throw Error('Unsupported XLSX compression method: '+method);
 }
 return files;
}
function dom(s){const doc=new DOMParser().parseFromString(s,'application/xml');if(doc.getElementsByTagName('parsererror').length)throw Error('Excel XML cannot be parsed.');return doc}
const tag=(root,local)=>Array.from(root.childNodes).find(x=>x.nodeType===1&&x.localName===local);
const tags=(root,local)=>Array.from(root.childNodes).filter(x=>x.nodeType===1&&x.localName===local);
function expandNumericText(raw){const m=/^([+-]?)(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(String(raw));if(!m)return String(raw);const sign=m[1],whole=m[2],frac=m[3]||'',exp=Number(m[4]||0);if(!Number.isInteger(exp)||Math.abs(exp)>100)return String(raw);const digits=whole+frac,point=whole.length+exp;if(point<=0)return sign+'0.'+'0'.repeat(-point)+digits;if(point>=digits.length)return sign+digits+'0'.repeat(point-digits.length);return sign+digits.slice(0,point)+'.'+digits.slice(point);}
function value(c,shared,formats){const t=c.getAttribute('t');if(t==='inlineStr')return tag(c,'is')?.textContent||'';let raw=tag(c,'v')?.textContent||'';if(t==='s')return String(shared[Number(raw)]??'').trim();if(t==='str')return String(raw).trim();raw=expandNumericText(raw);const style=Number(c.getAttribute('s')||0),format=(formats[style]||'').split(';')[0];if(/^-?\d+$/.test(raw)&&/^0{6,}$/.test(format)){const negative=raw.startsWith('-'),digits=negative?raw.slice(1):raw;raw=(negative?'-':'')+digits.padStart(format.length,'0');}return String(raw).trim();}
function readNumberFormats(source){if(!source)return[];const doc=dom(source),custom=new Map();const fmts=doc.getElementsByTagName('numFmt');for(const f of fmts)custom.set(Number(f.getAttribute('numFmtId')),f.getAttribute('formatCode')||'');const xfs=doc.getElementsByTagName('cellXfs')[0];return xfs?Array.from(xfs.getElementsByTagName('xf')).map(x=>custom.get(Number(x.getAttribute('numFmtId')))||''):[];}function readSheet(source,shared,formats){
 const doc=dom(source),rows=[];for(const r of doc.getElementsByTagName('row')){
  const cells=[];let next=0;
  for(const c of tags(r,'c')){
   const ref=c.getAttribute('r')||'',letters=/^[A-Z]+/i.exec(ref)?.[0]||'';let n=0;
   if(letters){for(const l of letters.toUpperCase())n=n*26+l.charCodeAt(0)-64;n--;}else n=next;
   next=n+1;if(n>250)continue;cells[n]=value(c,shared,formats);
  }
  if(cells.some(x=>x!==undefined&&x!==''))rows.push(Array.from({length:cells.length},(_,i)=>cells[i]??''));
 }
 return rows;
}
export async function parseXlsxAll(file){
 const files=await unzip(await file.arrayBuffer());const names=[];
 if(files['xl/workbook.xml']){
  const wb=dom(files['xl/workbook.xml']);for(const n of wb.getElementsByTagName('sheet'))names.push(n.getAttribute('name')||'');
 }
 const formats=readNumberFormats(files['xl/styles.xml']);const shared=[];
 if(files['xl/sharedStrings.xml']){
  const ss=dom(files['xl/sharedStrings.xml']);for(const si of ss.getElementsByTagName('si'))shared.push(Array.from(si.getElementsByTagName('t')).map(t=>t.textContent||'').join(''));
 }
 const entries=Object.keys(files).filter(x=>/^xl\/worksheets\/sheet\d+\.xml$/.test(x)).sort((a,b)=>Number(a.match(/sheet(\d+)\.xml/)[1])-Number(b.match(/sheet(\d+)\.xml/)[1]));
 if(!entries.length)throw Error('Workbook contains no readable worksheets.');
 return entries.map((path,i)=>({name:names[i]||`Sheet ${i+1}`,rows:readSheet(files[path],shared,formats)}));
}
export async function parseXlsx(file){return(await parseXlsxAll(file))[0].rows}

const utf8Encoder=new TextEncoder();
const CRC_TABLE=(()=>{const t=new Uint32Array(256);for(let i=0;i<256;i++){let c=i;for(let j=0;j<8;j++)c=(c&1)?(0xedb88320^(c>>>1)):(c>>>1);t[i]=c>>>0;}return t;})();
function crc32(bytes){let c=0xffffffff;for(let i=0;i<bytes.length;i++)c=CRC_TABLE[(c^bytes[i])&0xff]^(c>>>8);return(c^0xffffffff)>>>0;}
function xmlEsc(s){return String(s??'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');}
function colLetters(idx){let n=idx+1,s='';while(n>0){const rem=(n-1)%26;s=String.fromCharCode(65+rem)+s;n=Math.floor((n-1)/26);}return s;}
function sanitizeSheetName(name,fallback){const cleaned=String(name||fallback||'Sheet').replace(/[:\\/?*\[\]]/g,' ').trim().slice(0,31);return cleaned||fallback||'Sheet';}

function sheetXml(rows){
 let maxCols=1;
 for(const row of rows||[])if(Array.isArray(row)&&row.length>maxCols)maxCols=row.length;
 maxCols=Math.min(maxCols,100);
 const cols=`<cols><col min="1" max="${maxCols}" width="22" style="1"/></cols>`;
 const body=[];
 for(let r=0;r<(rows||[]).length;r++){
  const row=rows[r]||[];
  const cells=[];
  for(let c=0;c<row.length;c++){
   const raw=row[c];
   if(raw===undefined||raw===null)continue;
   const val=String(raw);
   const ref=colLetters(c)+String(r+1);
   cells.push(`<c r="${ref}" t="inlineStr" s="1"><is><t xml:space="preserve">${xmlEsc(val)}</t></is></c>`);
  }
  body.push(`<row r="${r+1}">${cells.join('')}</row>`);
 }
 return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${cols}<sheetData>${body.join('')}</sheetData></worksheet>`;
}

function zipStore(entries){
 const files=entries.map(e=>{
  const nameBytes=utf8Encoder.encode(e.name);
  const dataBytes=typeof e.data==='string'?utf8Encoder.encode(e.data):new Uint8Array(e.data);
  return{nameBytes,dataBytes,crc:crc32(dataBytes),offset:0};
 });
 let offset=0;
 const localParts=[];
 for(const f of files){
  f.offset=offset;
  const h=new Uint8Array(30+f.nameBytes.length);
  const v=new DataView(h.buffer);
  v.setUint32(0,0x04034b50,true);
  v.setUint16(4,20,true);
  v.setUint16(6,0x0800,true);
  v.setUint16(8,0,true);
  v.setUint16(10,0,true);
  v.setUint16(12,0,true);
  v.setUint32(14,f.crc,true);
  v.setUint32(18,f.dataBytes.length,true);
  v.setUint32(22,f.dataBytes.length,true);
  v.setUint16(26,f.nameBytes.length,true);
  v.setUint16(28,0,true);
  h.set(f.nameBytes,30);
  localParts.push(h,f.dataBytes);
  offset+=h.length+f.dataBytes.length;
 }
 const cdOffset=offset;
 const cdParts=[];
 let cdSize=0;
 for(const f of files){
  const c=new Uint8Array(46+f.nameBytes.length);
  const v=new DataView(c.buffer);
  v.setUint32(0,0x02014b50,true);
  v.setUint16(4,20,true);
  v.setUint16(6,20,true);
  v.setUint16(8,0x0800,true);
  v.setUint16(10,0,true);
  v.setUint16(12,0,true);
  v.setUint16(14,0,true);
  v.setUint32(16,f.crc,true);
  v.setUint32(20,f.dataBytes.length,true);
  v.setUint32(24,f.dataBytes.length,true);
  v.setUint16(28,f.nameBytes.length,true);
  v.setUint16(30,0,true);
  v.setUint16(32,0,true);
  v.setUint16(34,0,true);
  v.setUint16(36,0,true);
  v.setUint32(38,0,true);
  v.setUint32(42,f.offset,true);
  c.set(f.nameBytes,46);
  cdParts.push(c);
  cdSize+=c.length;
 }
 const eocd=new Uint8Array(22);
 const ev=new DataView(eocd.buffer);
 ev.setUint32(0,0x06054b50,true);
 ev.setUint16(4,0,true);
 ev.setUint16(6,0,true);
 ev.setUint16(8,files.length,true);
 ev.setUint16(10,files.length,true);
 ev.setUint32(12,cdSize,true);
 ev.setUint32(16,cdOffset,true);
 ev.setUint16(20,0,true);
 const totalSize=offset+cdSize+eocd.length;
 const out=new Uint8Array(totalSize);
 let pos=0;
 for(const part of localParts){out.set(part,pos);pos+=part.length;}
 for(const part of cdParts){out.set(part,pos);pos+=part.length;}
 out.set(eocd,pos);
 return out;
}

export function buildXlsxBytes(sheets){
 if(!Array.isArray(sheets)||!sheets.length)throw Error('At least one worksheet is required.');
 const cleanSheets=sheets.map((s,i)=>({
  name:sanitizeSheetName(s?.name,`Sheet ${i+1}`),
  rows:Array.isArray(s?.rows)?s.rows:[]
 }));
 const contentTypes=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${cleanSheets.map((_,i)=>`<Override PartName="/xl/worksheets/sheet${i+1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`;
 const rootRels=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
 const workbook=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${cleanSheets.map((s,i)=>`<sheet name="${xmlEsc(s.name)}" sheetId="${i+1}" r:id="rId${i+1}"/>`).join('')}</sheets></workbook>`;
 const wbRels=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${cleanSheets.map((_,i)=>`<Relationship Id="rId${i+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i+1}.xml"/>`).join('')}<Relationship Id="rId${cleanSheets.length+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
 const styles=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`;
 const entries=[
  {name:'[Content_Types].xml',data:contentTypes},
  {name:'_rels/.rels',data:rootRels},
  {name:'xl/workbook.xml',data:workbook},
  {name:'xl/_rels/workbook.xml.rels',data:wbRels},
  {name:'xl/styles.xml',data:styles},
  ...cleanSheets.map((s,i)=>({name:`xl/worksheets/sheet${i+1}.xml`,data:sheetXml(s.rows)}))
 ];
 return zipStore(entries);
}

export function exportXlsxBlob(sheets){
 return new Blob([buildXlsxBytes(sheets)],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
}

