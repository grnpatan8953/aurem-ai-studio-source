/* AUREM NON-CORE. Own scan/board/history state. No Core pricing rules are imported or called. */
import {resolveCode,productMatches,normalizeBansal,barcodeText,parseMoneyCents,money,isNonCoreProduct} from './core.js';
import {jpegPdf,svgImage,renderSvgPagesPdf,renderBoardPagesPdf,packMixedBoardsA4,SAFE_PAGE_INSET_MM,boardPhysicalSize,computePageBoardPlacements,safeAreaGuideSvg,sheetDimensionsMm} from './preview.js';
import {exportDescriptorPdf} from './turbo_export.js';
import {mountStudio} from './studio.js';
import {mountNotebookBoards} from './notebook_boards.js';
import {mountLooseGrocery} from './loose_grocery.js';
import {mountSmartReplica} from './smart_replica.js';
import {looseCandidates} from './loose_matching.js';
import {verifiedChoice,verifiedName,saveVerified} from './verified.js';
import {attachAutoUppercase} from './app.js';
import {
 DOORMAT_DEFAULT_UNITS,
 VOLUME_DEFAULT_UNITS,
 isExplicitOffValue,
 normalizeVolumeUnit,
 normalizeVolumeAmount,
 loadCustomVolumeUnitsSync,
 loadCustomVolumeUnitsFromDb,
 saveCustomVolumeUnit,
 formatVolumeTag,
 parseVolumeInput,
 normalizePcsExpression,
 formatPcsSetTag,
 normalizeDoormatUnit,
 loadCustomDoormatUnitsSync,
 loadCustomDoormatUnitsFromDb,
 saveCustomDoormatUnit,
 formatDoormatSize,
 parseDoormatSize,
 computeGujaratiLayout
} from './noncore_helpers.js';
import {applyBulkEditToMap,undoBulkEditOnMap,computeDualPriceMetrics} from './phase1_helpers.js';
import {formatLiveBarHtml,getLiveErrorMessage,parsePositiveDecimal} from './rsoft_live.js';
import {readLastBoardSize,saveLastBoardSize,isNonCoreManualIncomplete,partitionWalkEntries,formatIncompleteManualWarning,removeBoardKeyPreservingGroup,computeGroupSizeSummary,findGroupVariants,shouldIgnoreDuplicateScan} from './floor_walk_helpers.js';
const N$=id=>document.getElementById(id);
const ne=s=>String(s??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const nums=s=>Number(String(s??'').replace(/[^0-9.]/g,''));
const cleanNumVal=v=>Number(String(v??'').replace(/,/g,'').trim());
let nToastHandler=null;
function nToast(msg){
 if(typeof nToastHandler==='function'){nToastHandler(msg);return;}
 if(typeof window!=='undefined'&&typeof window.auremToast==='function'){window.auremToast(msg);return;}
 if(typeof document!=='undefined'){
  const el=document.getElementById('toast');
  if(el){el.textContent=msg;el.classList.add('show');return;}
 }
}
const nSizes={'1/1':{cols:1,rows:1,portrait:false},'1/2':{cols:1,rows:2,portrait:true},'1/3':{cols:1,rows:3,portrait:true},'1/4':{cols:2,rows:2,portrait:false},'1/5':{cols:1,rows:5,portrait:true},'1/6':{cols:2,rows:3,portrait:true},'1/8':{cols:2,rows:4,portrait:true},'1/9':{cols:3,rows:3,portrait:false},'1/20':{cols:4,rows:5,portrait:true}};

function formatWarrantyText(duration, unit) {
  const d = Math.max(1, parseInt(duration, 10) || 1);
  let u = String(unit || 'YEAR').toUpperCase();
  if (d === 1 && (u === 'YEARS' || u === 'YEAR')) u = 'YEAR';
  else if (d > 1 && (u === 'YEARS' || u === 'YEAR')) u = 'YEARS';
  else if (d === 1 && (u === 'MONTHS' || u === 'MONTH')) u = 'MONTH';
  else if (d > 1 && (u === 'MONTHS' || u === 'MONTH')) u = 'MONTHS';
  return `${d} ${u} WARRANTY`;
}

const emptyN=()=>({selected:{},pending:{},sessionId:'NC-'+Date.now().toString(36),walkStatus:'in-progress',floorWalkHistory:[],importedAt:null,paper:'ALL',layout:'standard',page:0,roundCommand:'',roundRows:[],roundPrices:[],roundPage:0,roundCount:15,replica:null,replicaW:297,replicaH:105,replicaOverlay:'',bannerText:'NEW ARRIVAL\nBUY 1 GET 1 FREE\nMEN\'S FORMAL BOOTCUT\n(ON MRP)',bannerImage:'',bannerFormat:'1/3'});
const PAGE_CSS='@page {size:A4 landscape;margin:0;} body{margin:0}.sheet{break-after:page;page-break-after:always}.sheet:last-child{break-after:auto}.sheet svg{width:100%;height:100%;display:block}.portrait{width:210mm;height:297mm;page:portrait}.landscape{width:297mm;height:210mm;page:landscape}@page portrait{size:A4 portrait;margin:0}@page landscape{size:A4 landscape;margin:0}';
const maxImage=1_600_000;
function nv(svg){return svg.replace(/^<svg[^>]*>/,'').replace(/<\/svg>\s*$/,'');}
function nStar(x,y,r){let pts='';for(let i=0;i<10;i++){let t=-Math.PI/2+i*Math.PI/5,d=i%2?r*.44:r;pts+=(x+Math.cos(t)*d).toFixed(2)+','+(y+Math.sin(t)*d).toFixed(2)+' ';}return `<polygon points="${pts}" fill="black" stroke="white" stroke-width="4"/>`;}
function nmoney(n){const cents=Math.round(Number(n)*100);if(!Number.isFinite(cents))return '0';return money(cents)}
const safeImg=u=>/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(String(u||''))&&String(u).length<2_200_000?String(u):'';
let gujMeasureCtx=null;
function measureGujText(text,fontSize){
 try{
  if(typeof document==='undefined')return 0;
  gujMeasureCtx??=document.createElement('canvas').getContext('2d');
  if(!gujMeasureCtx)return 0;
  gujMeasureCtx.font=`900 ${fontSize}px 'AuremGujarati','Noto Sans Gujarati','Nirmala UI','Shruti',sans-serif`;
  const w=gujMeasureCtx.measureText(String(text)).width;
  return Number.isFinite(w)&&w>0?w:0;
 }catch{return 0;}
}
export function nBoard(item,focus){
 const W=1000,H=705,c=item.choice,p=item.product;const sp=(c.sp===null||c.sp===undefined||c.sp==='')?cleanNumVal(p.retail):cleanNumVal(c.sp);const mrp=(c.mrp===null||c.mrp===undefined||c.mrp==='')?cleanNumVal(p.mrp):cleanNumVal(c.mrp);
 const name=c.name||p.name;const escaped=ne(name.trim());const price=nmoney(sp),footer=c.kind==='save'?`(MRP:- ₹${nmoney(mrp)}/-  SAVE:- ₹${nmoney(mrp-sp)}/-)`:'(FINAL PRICE ON THE PRODUCT)';
 const ratio=Math.min(1,15/Math.max(1,price.length));const prW=Math.max(370,Math.min(540,650*ratio));
 const bg=safeImg(c.image)?`<image href="${safeImg(c.image)}" x="9" y="9" width="982" height="687" preserveAspectRatio="${c.fit==='contain'?'xMidYMid meet':'xMidYMid slice'}" opacity="${Math.max(0,Math.min(100,Number(c.opacity)||0))/100}"/>`:'';
 const safeName=escaped.length>55?escaped.slice(0,55):escaped;
 const infoParts=[];
 if(c.infoPcs){const pcsTag=formatPcsSetTag(c.pcs);if(pcsTag)infoParts.push(pcsTag);}
 if(c.infoUnder&&c.underSize)infoParts.push(`(${ne(String(c.underSize).trim().toUpperCase())})`);
 if(c.infoHome){
  const formattedHome=(c.homeDims&&c.homeUnit)?formatDoormatSize(c.homeDims,c.homeUnit):(c.homeSize?parseDoormatSize(c.homeSize).formatted:'');
  if(formattedHome)infoParts.push(`(SIZE:-${ne(formattedHome)})`);
 }
 if(c.infoVolume){
  const volTag=formatVolumeTag(c.volumeAmount,c.volumeUnit);
  if(volTag)infoParts.push(`(${ne(volTag)})`);
 }
 const info=infoParts.join(' '),second=!!info;
 const hasWarranty=!!(c.infoWarranty&&c.warrantyText);
 const rawWarrantyText=hasWarranty?`(${ne(String(c.warrantyText).trim().toUpperCase())})`:'';
 const warrantyTextLen=hasWarranty?Math.min(885,Math.max(460,rawWarrantyText.length*40)):0;

 const gujRaw=String(c.gujaratiName||'').trim().replace(/\s+/g,' ').slice(0,80);
 const hasGujarati=!!((c.useGujarati||c.infoGujarati)&&gujRaw);

 if(c.kind==='dual'){
  const rawSp=(c.sp===null||c.sp===undefined||c.sp==='')?cleanNumVal(p?.retail):cleanNumVal(c.sp);
  const p1=(Number.isFinite(rawSp)&&rawSp>0)?rawSp:cleanNumVal(c.price1);
  const p2=cleanNumVal(c.price2);
  const mrpVal=(c.mrp===null||c.mrp===undefined||c.mrp==='')?cleanNumVal(p?.mrp):cleanNumVal(c.mrp);
  const pr1=nmoney(Number.isFinite(p1)&&p1>0?p1:0),pr2=nmoney(Number.isFinite(p2)&&p2>0?p2:0);
  const w1=Math.min(315,Math.max(165,pr1.length*82)),w2=Math.min(255,Math.max(145,pr2.length*72));
  const f1=hasGujarati?(pr1.length>=6?155:pr1.length>=5?180:pr1.length===4?200:220):(hasWarranty?(pr1.length>=6?175:pr1.length>=5?205:pr1.length===4?230:255):(pr1.length>=6?190:pr1.length>=5?220:pr1.length===4?245:270));
  const f2=hasGujarati?(pr2.length>=6?140:pr2.length>=5?165:pr2.length===4?185:205):(hasWarranty?(pr2.length>=6?160:pr2.length>=5?185:pr2.length===4?210:235):(pr2.length>=6?175:pr2.length>=5?200:pr2.length===4?225:250));
  const useSaveFooter=c.footerKind==='save'&&Number.isFinite(mrpVal)&&Number.isFinite(p1)&&mrpVal>=p1;
  const dualFooter=useSaveFooter?`(MRP:- ₹${nmoney(mrpVal)}/-  SAVE:- ₹${nmoney(mrpVal-p1)}/-)`:'(FINAL PRICE ON THE PRODUCT)';
  if(!hasGujarati){
   const warrantySvg=hasWarranty?`<text x="500" y="74" text-anchor="middle" font-family="AuremCondensed,AuremSans,Arial Black,Impact,sans-serif" font-size="60" font-weight="900" stroke="black" stroke-width="2" paint-order="stroke" fill="black" textLength="${warrantyTextLen}" lengthAdjust="spacingAndGlyphs">${rawWarrantyText}</text><line x1="8" y1="94" x2="992" y2="94" stroke="black" stroke-width="7"/>`:'';
   const py=hasWarranty?356:342,ry=hasWarranty?324:310,rf=hasWarranty?98:112,divT=hasWarranty?116:48,divB=hasWarranty?398:380;
   const nameY=hasWarranty?(second?518:572):(second?516:582),nameFont=hasWarranty?(second?116:154):(second?124:170);
   const footerY=hasWarranty?(second?678:668):(second?679:666),footerFont=hasWarranty?(second?54:64):(second?58:69);
   const targetLen=Math.min(945,Math.max(380,info.length*38));
   const additional=second?`<text x="500" y="${hasWarranty?608:614}" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,DejaVu Sans,Arial,sans-serif" font-size="${hasWarranty?84:92}" font-weight="900" stroke="black" stroke-width="1" paint-order="stroke" fill="black" textLength="${targetLen}" lengthAdjust="spacingAndGlyphs">${info}</text>`:'';
   const focusGlyph=focus?nStar(922,hasWarranty?154:84,42):'';
   return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="white"/>${bg}<rect x="8" y="8" width="984" height="689" fill="none" stroke="black" stroke-width="13"/>${warrantySvg}<line x1="486" y1="${divT}" x2="486" y2="${divB}" stroke="black" stroke-width="8"/><text x="34" y="${ry}" font-size="${rf}" font-weight="900" font-family="AuremSans,AuremCondensed,Arial Black,DejaVu Sans,Arial,sans-serif" fill="black">₹</text><text x="292" y="${py}" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,Arial,DejaVu Sans,sans-serif" font-size="${f1}" font-weight="900" stroke="black" stroke-width="3.5" paint-order="stroke" fill="black" textLength="${w1.toFixed(0)}" lengthAdjust="spacingAndGlyphs">${ne(pr1)}</text><text x="508" y="${ry}" font-size="${rf}" font-weight="900" font-family="AuremSans,AuremCondensed,Arial Black,DejaVu Sans,Arial,sans-serif" fill="black">₹</text><text x="720" y="${py}" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,Arial,DejaVu Sans,sans-serif" font-size="${f2}" font-weight="900" stroke="black" stroke-width="3.5" paint-order="stroke" fill="black" textLength="${w2.toFixed(0)}" lengthAdjust="spacingAndGlyphs">${ne(pr2)}</text><text x="970" y="${py-4}" text-anchor="end" font-size="${hasWarranty?74:82}" font-family="AuremCondensed,AuremSans,Impact,Arial Narrow,Arial Black,sans-serif" font-weight="900" stroke="black" stroke-width="2.5" paint-order="stroke" fill="black" textLength="${hasWarranty?120:132}" lengthAdjust="spacingAndGlyphs">ONLY</text><text x="500" y="${nameY}" text-anchor="middle" font-family="AuremCondensed,AuremSans,Arial Narrow,DejaVu Sans Condensed,Arial,sans-serif" font-size="${nameFont}" font-weight="900" stroke="black" stroke-width="2.5" paint-order="stroke" fill="black" textLength="950" lengthAdjust="spacingAndGlyphs">${safeName}</text>${additional}<text x="500" y="${footerY}" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,DejaVu Sans,Arial,sans-serif" font-size="${footerFont}" font-weight="900" stroke="black" stroke-width="1" paint-order="stroke" fill="black" textLength="948" lengthAdjust="spacingAndGlyphs">${ne(dualFooter)}</text>${focusGlyph}</svg>`;
  }
  const warrantySvg=hasWarranty?`<text x="500" y="64" text-anchor="middle" font-family="AuremCondensed,AuremSans,Arial Black,Impact,sans-serif" font-size="50" font-weight="900" stroke="black" stroke-width="2" paint-order="stroke" fill="black" textLength="${warrantyTextLen}" lengthAdjust="spacingAndGlyphs">${rawWarrantyText}</text><line x1="8" y1="84" x2="992" y2="84" stroke="black" stroke-width="7"/>`:'';
  const py=hasWarranty?(second?262:278):(second?250:262),ry=hasWarranty?(second?240:254):(second?228:240),rf=hasWarranty?84:94,divT=hasWarranty?102:36,divB=hasWarranty?292:276;
  const gujLayout=computeGujaratiLayout(gujRaw,hasWarranty,second,measureGujText);
  const gujaratiSvg=gujLayout.lines.map((lineText,idx)=>{const gEsc=ne(lineText),gFont=gujLayout.fontSize,gY=gujLayout.yPositions[idx],sx=gujLayout.lineScales?.[idx]??gujLayout.scaleX??1;return `<text data-zone="gujarati-name" data-line-count="${gujLayout.lines.length}" data-scale-x="${sx}" x="0" y="0" transform="translate(500 ${gY}) scale(${sx} 1)" text-anchor="middle" font-family="'AuremGujarati','Noto Sans Gujarati','Nirmala UI','Shruti',sans-serif" font-size="${gFont}" font-weight="900" stroke="black" stroke-width="${gujLayout.strokeWidth}" paint-order="stroke" fill="black">${gEsc}</text>`;}).join('');
  const nameY=hasWarranty?(second?538:586):(second?534:582),nameFont=hasWarranty?(second?82:104):(second?88:116),nameWidth=Math.min(946,Math.max(460,escaped.length*nameFont*0.48));
  const footerY=hasWarranty?(second?676:670):(second?676:668),footerFont=hasWarranty?(second?50:58):(second?52:60),targetLen=Math.min(940,Math.max(360,info.length*36));
  const additional=second?`<text x="500" y="${hasWarranty?616:614}" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,DejaVu Sans,Arial,sans-serif" font-size="${hasWarranty?68:72}" font-weight="900" stroke="black" stroke-width="1" paint-order="stroke" fill="black" textLength="${targetLen}" lengthAdjust="spacingAndGlyphs">${info}</text>`:'';
  const focusGlyph=focus?nStar(924,hasWarranty?136:72,36):'';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="white"/>${bg}<rect x="8" y="8" width="984" height="689" fill="none" stroke="black" stroke-width="13"/>${warrantySvg}<line x1="486" y1="${divT}" x2="486" y2="${divB}" stroke="black" stroke-width="7"/><text x="34" y="${ry}" font-size="${rf}" font-weight="900" font-family="AuremSans,AuremCondensed,Arial Black,DejaVu Sans,Arial,sans-serif" fill="black">₹</text><text x="288" y="${py}" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,Arial,DejaVu Sans,sans-serif" font-size="${f1}" font-weight="900" stroke="black" stroke-width="3" paint-order="stroke" fill="black" textLength="${Math.min(300,w1).toFixed(0)}" lengthAdjust="spacingAndGlyphs">${ne(pr1)}</text><text x="506" y="${ry}" font-size="${rf}" font-weight="900" font-family="AuremSans,AuremCondensed,Arial Black,DejaVu Sans,Arial,sans-serif" fill="black">₹</text><text x="716" y="${py}" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,Arial,DejaVu Sans,sans-serif" font-size="${f2}" font-weight="900" stroke="black" stroke-width="3" paint-order="stroke" fill="black" textLength="${Math.min(240,w2).toFixed(0)}" lengthAdjust="spacingAndGlyphs">${ne(pr2)}</text><text x="970" y="${py-3}" text-anchor="end" font-size="${hasWarranty?66:72}" font-family="AuremCondensed,AuremSans,Impact,Arial Narrow,Arial Black,sans-serif" font-weight="900" stroke="black" stroke-width="2.2" paint-order="stroke" fill="black" textLength="${hasWarranty?112:122}" lengthAdjust="spacingAndGlyphs">ONLY</text>${gujaratiSvg}<text x="500" y="${nameY}" text-anchor="middle" font-family="AuremCondensed,AuremSans,Arial Narrow,DejaVu Sans Condensed,Arial,sans-serif" font-size="${nameFont}" font-weight="900" stroke="black" stroke-width="2.2" paint-order="stroke" fill="black" textLength="${nameWidth.toFixed(0)}" lengthAdjust="spacingAndGlyphs">${safeName}</text>${additional}<text x="500" y="${footerY}" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,DejaVu Sans,Arial,sans-serif" font-size="${footerFont}" font-weight="900" stroke="black" stroke-width="1" paint-order="stroke" fill="black" textLength="944" lengthAdjust="spacingAndGlyphs">${ne(dualFooter)}</text>${focusGlyph}</svg>`;
 }

 if(!hasGujarati){
  const warrantySvg=hasWarranty?`<text x="500" y="74" text-anchor="middle" font-family="AuremCondensed,AuremSans,Arial Black,Impact,sans-serif" font-size="60" font-weight="900" stroke="black" stroke-width="2" paint-order="stroke" fill="black" textLength="${warrantyTextLen}" lengthAdjust="spacingAndGlyphs">${rawWarrantyText}</text><line x1="8" y1="94" x2="992" y2="94" stroke="black" stroke-width="7"/>`:'';
  const rupeeY=hasWarranty?366:338;
  const rupeeFont=hasWarranty?154:166;
  const rupeeX=hasWarranty?48:53;
  const priceY=hasWarranty?406:375;
  const priceFont=hasWarranty?(price.length>=6?275:price.length>=5?315:price.length===4?345:375):445;
  const priceCenterX=hasWarranty?465:478;
  const priceWidth=hasWarranty?Math.max(320,Math.min(500,560*ratio)):prW;
  const onlyY=hasWarranty?400:377;
  const onlyFont=hasWarranty?96:107;
  const onlyX=hasWarranty?968:971;
  const onlyLen=hasWarranty?188:195;
  const nameY=hasWarranty?(second?518:572):(second?516:582);
  const nameFont=hasWarranty?(second?116:154):(second?124:170);
  const footerY=hasWarranty?(second?678:668):(second?679:666);
  const footerFont=hasWarranty?(second?54:64):(second?58:69);
  const infoLen=info.length;
  const targetLen=Math.min(945,Math.max(380,infoLen*38));
  const additional=second?`<text x="500" y="${hasWarranty?608:614}" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,DejaVu Sans,Arial,sans-serif" font-size="${hasWarranty?84:92}" font-weight="900" stroke="black" stroke-width="1" paint-order="stroke" fill="black" textLength="${targetLen}" lengthAdjust="spacingAndGlyphs">${info}</text>`:'';
  const focusGlyph=focus?nStar(904,hasWarranty?198:108,hasWarranty?56:69):'';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="white"/>${bg}<rect x="8" y="8" width="984" height="689" fill="none" stroke="black" stroke-width="13"/>${warrantySvg}<text x="${rupeeX}" y="${rupeeY}" font-size="${rupeeFont}" font-weight="900" font-family="AuremSans,AuremCondensed,Arial Black,DejaVu Sans,Arial,sans-serif" fill="black">₹</text><text x="${priceCenterX}" y="${priceY}" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,Arial,DejaVu Sans,sans-serif" font-size="${priceFont}" font-weight="900" stroke="black" stroke-width="4" paint-order="stroke" fill="black" textLength="${priceWidth.toFixed(2)}" lengthAdjust="spacingAndGlyphs">${ne(price)}</text><text x="${onlyX}" y="${onlyY}" text-anchor="end" font-size="${onlyFont}" font-family="AuremCondensed,AuremSans,Impact,Arial Narrow,Arial Black,sans-serif" font-weight="900" stroke="black" stroke-width="3" paint-order="stroke" fill="black" textLength="${onlyLen}" lengthAdjust="spacingAndGlyphs">ONLY</text><text x="500" y="${nameY}" text-anchor="middle" font-family="AuremCondensed,AuremSans,Arial Narrow,DejaVu Sans Condensed,Arial,sans-serif" font-size="${nameFont}" font-weight="900" stroke="black" stroke-width="2.5" paint-order="stroke" fill="black" textLength="950" lengthAdjust="spacingAndGlyphs">${safeName}</text>${additional}<text x="500" y="${footerY}" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,DejaVu Sans,Arial,sans-serif" font-size="${footerFont}" font-weight="900" stroke="black" stroke-width="1" paint-order="stroke" fill="black" textLength="948" lengthAdjust="spacingAndGlyphs">${ne(footer)}</text>${focusGlyph}</svg>`;
 }

 // Bilingual layout: Price + enlarged dynamic 1/2-line Gujarati name + English name + optional PCS/Size + Footer, zero overlap
 const warrantySvg=hasWarranty?`<text x="500" y="64" text-anchor="middle" font-family="AuremCondensed,AuremSans,Arial Black,Impact,sans-serif" font-size="50" font-weight="900" stroke="black" stroke-width="2" paint-order="stroke" fill="black" textLength="${warrantyTextLen}" lengthAdjust="spacingAndGlyphs">${rawWarrantyText}</text><line x1="8" y1="84" x2="992" y2="84" stroke="black" stroke-width="7"/>`:'';
 const rupeeY=hasWarranty?(second?266:282):(second?250:262);
 const rupeeFont=hasWarranty?(second?124:134):(second?134:144);
 const rupeeX=hasWarranty?48:52;
 const priceY=hasWarranty?(second?292:308):(second?278:290);
 const priceFont=hasWarranty?(second?(price.length>=6?200:price.length>=5?230:price.length===4?255:275):(price.length>=6?215:price.length>=5?245:price.length===4?270:290)):(second?(price.length>=6?245:price.length>=5?280:price.length===4?310:335):(price.length>=6?260:price.length>=5?295:price.length===4?325:350));
 const priceCenterX=hasWarranty?465:478;
 const priceWidth=hasWarranty?Math.max(295,Math.min(475,520*ratio)):Math.max(325,Math.min(510,600*ratio));
 const onlyY=hasWarranty?(second?290:305):(second?276:288);
 const onlyFont=hasWarranty?(second?82:86):(second?90:94);
 const onlyX=hasWarranty?968:970;
 const onlyLen=hasWarranty?172:182;

 const gujLayout=computeGujaratiLayout(gujRaw,hasWarranty,second,measureGujText);
 const gujaratiSvg=gujLayout.lines.map((lineText,idx)=>{
  const gEsc=ne(lineText);
  const gFont=gujLayout.fontSize;
  const gY=gujLayout.yPositions[idx];
  const sx=gujLayout.lineScales?.[idx]??gujLayout.scaleX??1;
  const txAttr=`x="0" y="0" transform="translate(500 ${gY}) scale(${sx} 1)"`;
  return `<text data-zone="gujarati-name" data-line-count="${gujLayout.lines.length}" data-scale-x="${sx}" ${txAttr} text-anchor="middle" font-family="'AuremGujarati','Noto Sans Gujarati','Nirmala UI','Shruti',sans-serif" font-size="${gFont}" font-weight="900" stroke="black" stroke-width="${gujLayout.strokeWidth}" paint-order="stroke" fill="black">${gEsc}</text>`;
 }).join('');

 const nameY=hasWarranty?(second?538:586):(second?534:582);
 const nameFont=hasWarranty?(second?82:104):(second?88:116);
 const nameWidth=Math.min(946,Math.max(460,escaped.length*nameFont*0.48));
 const footerY=hasWarranty?(second?676:670):(second?676:668);
 const footerFont=hasWarranty?(second?50:58):(second?52:60);
 const infoLen=info.length;
 const targetLen=Math.min(940,Math.max(360,infoLen*36));
 const additional=second?`<text x="500" y="${hasWarranty?616:614}" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,DejaVu Sans,Arial,sans-serif" font-size="${hasWarranty?68:72}" font-weight="900" stroke="black" stroke-width="1" paint-order="stroke" fill="black" textLength="${targetLen}" lengthAdjust="spacingAndGlyphs">${info}</text>`:'';
 const focusGlyph=focus?nStar(904,hasWarranty?168:96,hasWarranty?50:62):'';
 return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="white"/>${bg}<rect x="8" y="8" width="984" height="689" fill="none" stroke="black" stroke-width="13"/>${warrantySvg}<text x="${rupeeX}" y="${rupeeY}" font-size="${rupeeFont}" font-weight="900" font-family="AuremSans,AuremCondensed,Arial Black,DejaVu Sans,Arial,sans-serif" fill="black">₹</text><text x="${priceCenterX}" y="${priceY}" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,Arial,DejaVu Sans,sans-serif" font-size="${priceFont}" font-weight="900" stroke="black" stroke-width="4" paint-order="stroke" fill="black" textLength="${priceWidth.toFixed(2)}" lengthAdjust="spacingAndGlyphs">${ne(price)}</text><text x="${onlyX}" y="${onlyY}" text-anchor="end" font-size="${onlyFont}" font-family="AuremCondensed,AuremSans,Impact,Arial Narrow,Arial Black,sans-serif" font-weight="900" stroke="black" stroke-width="3" paint-order="stroke" fill="black" textLength="${onlyLen}" lengthAdjust="spacingAndGlyphs">ONLY</text>${gujaratiSvg}<text x="500" y="${nameY}" text-anchor="middle" font-family="AuremCondensed,AuremSans,Arial Narrow,DejaVu Sans Condensed,Arial,sans-serif" font-size="${nameFont}" font-weight="900" stroke="black" stroke-width="2.2" paint-order="stroke" fill="black" textLength="${nameWidth.toFixed(0)}" lengthAdjust="spacingAndGlyphs">${safeName}</text>${additional}<text x="500" y="${footerY}" text-anchor="middle" font-family="AuremSans,AuremCondensed,Arial Black,DejaVu Sans,Arial,sans-serif" font-size="${footerFont}" font-weight="900" stroke="black" stroke-width="1" paint-order="stroke" fill="black" textLength="944" lengthAdjust="spacingAndGlyphs">${ne(footer)}</text>${focusGlyph}</svg>`;
}
function nPageSvg(page,focus,{showSafeGuide=false,interactive=false}={}){const {w:W,h:H}=sheetDimensionsMm(!!page.portrait),rects=computePageBoardPlacements(page);const fSet=new Set(focus);let s=`<svg xmlns="http://www.w3.org/2000/svg" width="${W}mm" height="${H}mm" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="white"/>`;
 for(let i=0;i<page.items.length;i++){const it=page.items[i],sz=rects[i]||{x:0,y:0,w:W,h:H};const fk=it.choice?.baseCode||it.product.code;const editAttr=interactive&&it.product?.code?` data-npreview-edit-key="${ne(it.product.code)}" style="cursor:pointer"`:'';s+=nBoard(it,!it.choice?.isManual&&fSet.has(fk)).replace(/^<svg[^>]*>/,`<svg x="${sz.x.toFixed(4)}" y="${sz.y.toFixed(4)}" width="${sz.w.toFixed(4)}" height="${sz.h.toFixed(4)}" viewBox="0 0 1000 705" preserveAspectRatio="none"${editAttr}>`)}if(showSafeGuide)s+=safeAreaGuideSvg(W,H);return s+'</svg>';
}
function nPages(items,layout){const groups=new Map();for(const it of items){const size=it.choice.size||'1/8';if(!nSizes[size])throw Error('Unsupported board size '+size);if(!groups.has(size))groups.set(size,[]);for(let k=0;k<Number(it.choice.copies||1);k++)groups.get(size).push(it)}
 if(layout==='saver'){
   const standard=nPages(items,'standard');
   const packed=[];for(const [size,arr] of groups){const phys=boardPhysicalSize(size,nSizes[size]);for(const item of arr)packed.push({item,phys,choice:{size}})}
   const packedPages=packMixedBoardsA4(packed,SAFE_PAGE_INSET_MM).map(pg=>({
    portrait:pg.portrait,
    saver:true,
    items:pg.items.map(pi=>({...pi.item,rect:{x:pi.x,y:pi.y,w:pi.w,h:pi.h}}))
   }));
   return packedPages.length<=standard.length?packedPages:standard;
 }
 const pages=[];for(const [size,group] of groups){const spec=nSizes[size],cap=spec.cols*spec.rows;for(let i=0;i<group.length;i+=cap)pages.push({...spec,size,items:group.slice(i,i+cap)})}return pages;
}
export function parseRoundCommand(str){
 const txt=String(str).toLowerCase().replace(/₹|rs\.?|rupees?/g,' ').replaceAll('×','x').replace(/\bboards?\b|\bcopies\b/g,' ').trim();
 const remaining=txt.match(/\b(?:remaining|rest|others?|balance)\s*(?:boards?\s*)?(?:at|of|price)?\s*₹?\s*(\d+(?:\.\d{1,2})?)/);
 const groups=remaining?txt.slice(0,remaining.index):txt;
 const values=[];const parts=groups.split(/[,;\n]+/).flatMap(x=>x.match(/\d+(?:\.\d{1,2})?\s*(?:x|of|at|for|\s)\s*\d+(?:\.\d{1,2})?/g)||[]);
 if(!parts.length)throw Error('Try: 149x4 349x2 359x4 125x4, or 4 x 149, 2 x 349, remaining 449');
 for(const item of parts){const m=item.match(/(\d+(?:\.\d{1,2})?)\s*(?:x|of|at|for|\s)\s*(\d+(?:\.\d{1,2})?)/);if(!m)continue;let a=+m[1],b=+m[2];
  let count,price;if(a>150&&b<=150){price=a;count=b}else if(a>=100&&b<=99){price=a;count=b}else{count=a;price=b}
  if(!Number.isInteger(count)||count<1||count>150||price<=0||!Number.isFinite(price))throw Error('Each entry needs a positive price and count');
  if(values.length+count>150)throw Error('Maximum 150 boards in one batch');
  for(let i=0;i<count;i++)values.push(price);
 }
 if(!values.length)throw Error('No quantities recognized. Try 149x4 349x2');
 if(remaining){const price=Number(remaining[1]),target=15*Math.max(1,Math.ceil(values.length/15));if(!(price>0))throw Error('Invalid remaining price');for(let i=values.length;i<target;i++)values.push(price)}
 return values;
}

export function roundArt(prices,start=0){const W=210,H=297,cw=W/3,ch=H/5;let s=`<svg xmlns="http://www.w3.org/2000/svg" width="210mm" height="297mm" viewBox="0 0 210 297"><rect width="210" height="297" fill="white"/>`;
 for(let i=0;i<15;i++){const n=prices[start+i];if(n==null)continue;const x=(i%3)*cw,y=Math.floor(i/3)*ch,price=nmoney(n),length=price.length;
 const fit=length<=3?40:length===4?36:Math.max(25,36-(length-4)*3.5);
 const numW=length<=2?32:length===3?37:length===4?38.5:39;
 s+=`<g transform="translate(${x} ${y})"><ellipse cx="35" cy="29.7" rx="33.2" ry="27.8" fill="white" stroke="black" stroke-width="1.65"/><text x="5.0" y="36.2" font-size="13.8" font-weight="900" font-family="AuremSans,AuremCondensed,Arial Black,Arial,sans-serif" fill="black">₹</text>${price==='75'?`<text x="26.5" y="42.4" text-anchor="middle" font-size="${fit}" font-weight="900" stroke="black" stroke-width=".85" paint-order="stroke" font-family="AuremCondensed,AuremSans,Impact,Arial Narrow,Arial Black,DejaVu Sans,sans-serif" textLength="15.5" lengthAdjust="spacingAndGlyphs">7</text><text x="43.0" y="42.4" text-anchor="middle" font-size="${fit}" font-weight="900" stroke="black" stroke-width=".85" paint-order="stroke" font-family="AuremCondensed,AuremSans,Impact,Arial Narrow,Arial Black,DejaVu Sans,sans-serif" textLength="15.5" lengthAdjust="spacingAndGlyphs">5</text>`:`<text x="34.8" y="42.4" text-anchor="middle" font-size="${fit}" font-weight="900" font-stretch="condensed" stroke="black" stroke-width=".85" paint-order="stroke" font-family="AuremCondensed,AuremSans,Impact,Arial Narrow,Arial Black,DejaVu Sans,sans-serif" textLength="${numW}" lengthAdjust="spacingAndGlyphs">${ne(price)}</text>`}<text x="65.2" y="33.8" text-anchor="end" font-size="5.8" font-weight="900" stroke="black" stroke-width=".08" font-family="AuremCondensed,AuremSans,Impact,Arial Black,sans-serif" textLength="8.8" lengthAdjust="spacingAndGlyphs">ONLY</text></g>`;
 }
 return s+'</svg>';
}
function replicaArt(replica){const raw=String(replica?.output||'');const im=/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(raw)&&raw.length<12_000_000?raw:'';const portrait=replica?.orientation==='portrait';const W=portrait?210:297,H=portrait?297:210;return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}mm" height="${H}mm" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="white"/>${im?`<image href="${im}" x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="xMidYMid meet"/>`:''}</svg>`}

function bannerArt(lines,bg=''){const W=297,H=105;const entries=lines.map(x=>x.trim()).filter(Boolean).slice(0,6);let s=`<svg xmlns="http://www.w3.org/2000/svg" width="297mm" height="105mm" viewBox="0 0 297 105"><defs><linearGradient id="gold" x1="0" x2="0" y1="0" y2="1"><stop stop-color="#fff5a6"/><stop offset="1" stop-color="#f0b91e"/></linearGradient></defs><rect width="297" height="105" fill="url(#gold)"/>${safeImg(bg)?`<image href="${safeImg(bg)}" x="0" y="0" width="297" height="105" preserveAspectRatio="xMidYMid slice" opacity=".28"/>`:''}<rect x="2.4" y="2.4" width="292.2" height="100.2" fill="none" stroke="#daa41a" stroke-width="5"/><rect x="6.2" y="6.2" width="284.6" height="92.6" fill="none" stroke="black" stroke-width="1.4"/>`;
 let sizes=[16,25,26,12,10,9],ys=[23,48,72,88,97,102];entries.forEach((l,i)=>{s+=`<text x="148.5" y="${ys[i]}" text-anchor="middle" font-family="AuremSerif,AuremSans,Georgia,DejaVu Serif,serif" font-weight="900" stroke="#000" stroke-width=".4" paint-order="stroke" font-size="${sizes[i]}" fill="black" textLength="${Math.min(258,Math.max(95,l.length*9))}" lengthAdjust="spacingAndGlyphs">${ne(l)}</text>`});return s+'</svg>';
}
async function nImageFile(file){if(!file)return'';if(!/^image\/(png|jpeg|webp)$/i.test(file.type))throw Error('Use JPG, PNG or WebP images');if(file.size>maxImage)throw Error('Image must be under 1.6 MB so offline history and PDF stay reliable');return await new Promise((resolve,reject)=>{const rd=new FileReader();rd.onload=()=>resolve(String(rd.result));rd.onerror=()=>reject(Error('Image read failed'));rd.readAsDataURL(file)})}
async function nReplicaFileData(file){
 if(!file)return '';if(!/^image\/(png|jpeg|webp)$/i.test(file.type)||file.size>20_000_000)throw Error('Choose JPG, PNG or WebP under 20 MB.');
 const bitmap=await createImageBitmap(file),factor=Math.min(1,1600/Math.max(bitmap.width,bitmap.height)),cv=document.createElement('canvas');cv.width=Math.max(1,Math.round(bitmap.width*factor));cv.height=Math.max(1,Math.round(bitmap.height*factor));cv.getContext('2d').drawImage(bitmap,0,0,cv.width,cv.height);bitmap.close();return cv.toDataURL('image/jpeg',.89);
}

async function nPdf(svgs,onProgress=()=>{}){
 return renderSvgPagesPdf(svgs,onProgress);
}

function roundOvalSvg(n){
 const price=nmoney(n),length=price.length;
 const fit=length<=3?40:length===4?36:Math.max(25,36-(length-4)*3.5);
 const numW=length<=2?32:length===3?37:length===4?38.5:39;
 return `<svg xmlns="http://www.w3.org/2000/svg" width="70" height="59.4" viewBox="0 0 70 59.4"><rect width="70" height="59.4" fill="white"/><ellipse cx="35" cy="29.7" rx="33.2" ry="27.8" fill="white" stroke="black" stroke-width="1.65"/><text x="5.0" y="36.2" font-size="13.8" font-weight="900" font-family="AuremSans,AuremCondensed,Arial Black,Arial,sans-serif" fill="black">₹</text>${price==='75'?`<text x="26.5" y="42.4" text-anchor="middle" font-size="${fit}" font-weight="900" stroke="black" stroke-width=".85" paint-order="stroke" font-family="AuremCondensed,AuremSans,Impact,Arial Narrow,Arial Black,DejaVu Sans,sans-serif" textLength="15.5" lengthAdjust="spacingAndGlyphs">7</text><text x="43.0" y="42.4" text-anchor="middle" font-size="${fit}" font-weight="900" stroke="black" stroke-width=".85" paint-order="stroke" font-family="AuremCondensed,AuremSans,Impact,Arial Narrow,Arial Black,DejaVu Sans,sans-serif" textLength="15.5" lengthAdjust="spacingAndGlyphs">5</text>`:`<text x="34.8" y="42.4" text-anchor="middle" font-size="${fit}" font-weight="900" font-stretch="condensed" stroke="black" stroke-width=".85" paint-order="stroke" font-family="AuremCondensed,AuremSans,Impact,Arial Narrow,Arial Black,DejaVu Sans,sans-serif" textLength="${numW}" lengthAdjust="spacingAndGlyphs">${ne(price)}</text>`}<text x="65.2" y="33.8" text-anchor="end" font-size="5.8" font-weight="900" stroke="black" stroke-width=".08" font-family="AuremCondensed,AuremSans,Impact,Arial Black,sans-serif" textLength="8.8" lengthAdjust="spacingAndGlyphs">ONLY</text></svg>`;
}

export function roundBoardPdfDescriptors(prices){
 const W=210,H=297,cw=W/3,ch=H/5;
 const ovalCache=new Map();
 const pageCount=Math.ceil((prices?.length||0)/15);
 return Array.from({length:pageCount},(_,pIdx)=>{
  const boards=[];
  for(let i=0;i<15;i++){
   const val=prices[pIdx*15+i];
   if(val==null)continue;
   const key=nmoney(val);
   let svg=ovalCache.get(key);
   if(!svg){svg=roundOvalSvg(val);ovalCache.set(key,svg);}
   boards.push({x:(i%3)*cw,y:Math.floor(i/3)*ch,w:cw,h:ch,svg});
  }
  return {prefix:'round',pwmm:W,phmm:H,boards};
 });
}

async function nRoundPdf(prices,onProgress=()=>{}){
 if(!prices?.length)throw Error('Add at least one round price board first.');
 return renderBoardPagesPdf(roundBoardPdfDescriptors(prices),onProgress,0);
}

function nBuildBoardDescriptors(pages,focusCodes){
 const focusSet=new Set(focusCodes||[]);
 const boardSvgCache=new Map();
 return pages.map(page=>{
  const {w:W,h:H}=sheetDimensionsMm(!!page.portrait);
  const rects=computePageBoardPlacements(page);
  return {
   prefix:'noncore',pwmm:W,phmm:H,
   boards:page.items.map((it,i)=>{
    const sz=rects[i]||{x:0,y:0,w:W,h:H};
    const fk=it.choice?.baseCode||it.product.code;
    const isFocus=!it.choice?.isManual&&focusSet.has(fk);
    let bSvg=boardSvgCache.get(it);
    if(bSvg===undefined){
     bSvg=nBoard(it,isFocus);
     boardSvgCache.set(it,bSvg);
    }
    return {x:sz.x,y:sz.y,w:sz.w,h:sz.h,svg:bSvg};
   })
  };
 });
}

async function nBoardsPdf(pages,focusCodes,onProgress=()=>{}){
 const planStarted=performance.now();
 const descriptors=nBuildBoardDescriptors(pages,focusCodes);
 const planningMs=performance.now()-planStarted;
 return renderBoardPagesPdf(descriptors,onProgress,planningMs);
}

async function nBlobToBase64(blob){
 if(typeof FileReader!=='undefined'){
  try{
   return await new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result||'').split(',')[1]||'');
    reader.onerror=()=>reject(reader.error||Error('Base64 encode failed'));
    reader.readAsDataURL(blob);
   });
  }catch(_){}
 }
 const buf=await blob.arrayBuffer(),bytes=new Uint8Array(buf),chunk=0x8000;
 let bin='';
 for(let i=0;i<bytes.length;i+=chunk)bin+=String.fromCharCode.apply(null,bytes.subarray(i,Math.min(i+chunk,bytes.length)));
 return btoa(bin);
}
async function nDownload(blob,name){
 if(typeof window!=='undefined'&&typeof window.auremEnsureOwnerAccess==='function'){
  const ok=await window.auremEnsureOwnerAccess();
  if(!ok)return;
 }
 if(window.AUREMNative?.saveFile){
  try{
   const transferStarted=performance.now(),base64=await nBlobToBase64(blob);console.info('AUREM native file base64 stage', {ms:performance.now()-transferStarted,bytes:blob.size,name});
   const mime=blob.type||(name.endsWith('.pdf')?'application/pdf':'application/json');
   window.AUREMNative.saveFile(base64,name,mime);
  }catch(e){nToast('Download failed: '+e.message)}
  return;
 }
 const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000)
}
let nPrintInFlight=false;
async function nPrint(svgs,title,opts={}){
 if(!svgs.length&&!opts.blobPromise)throw Error('No sheets available.');
 if(typeof window!=='undefined'&&typeof window.auremEnsureOwnerAccess==='function'){
  const ok=await window.auremEnsureOwnerAccess();
  if(!ok)return false;
 }
 if(nPrintInFlight){nToast('Print job already being prepared…');return false;}
 nPrintInFlight=true;
 const btn=opts.button||null;
 if(btn)btn.disabled=true;
 try{
  if(window.AUREMNative?.printPdf){
   nToast('Preparing print layout…');
   const progress=(done,total)=>{if(done===1||done===total||done%5===0)nToast(`Preparing print · page ${done} of ${total}`)};
   const blob=await(opts.blobPromise||nPdf(svgs,progress));
   const transferStarted=performance.now(),base64=await nBlobToBase64(blob);
   console.info('AUREM NON-CORE print base64 stage',{ms:performance.now()-transferStarted,bytes:blob.size});
   window.AUREMNative.printPdf(base64,title);
   return true;
  }
  const win=window.open('','_blank');if(!win)throw Error('Allow popups for AUREM printing');
  const escTitle=ne(title),sheets=svgs.map(svg=>{const portrait=/width="210mm" height="297mm"/.test(svg);return `<div class="sheet ${portrait?'portrait':'landscape'}">${svg}</div>`}).join('');
  win.document.open();win.document.write(`<html><head><meta charset="UTF-8"><title>${escTitle}</title><style>${PAGE_CSS}</style></head><body>${sheets}</body></html>`);
  win.document.close();win.focus();setTimeout(()=>win.print(),700);
  return true;
 }catch(e){
  nToast(e.message);
  return false;
 }finally{
  nPrintInFlight=false;
  if(btn)btn.disabled=false;
 }
}
export function mountNonCore({getContext,coreSelectTab,coreToast}){
 const h=N$('noncoreMount');if(!h)return;
 nToastHandler=coreToast;
 let ns=emptyN(),wasCameraScan=false,history=[],looseMemory={},looseMappings={},looseSelection=null,selCode=null,quickEditVariantKey=null,editorRenderedCode=null,view='scan',cameraStream=null,roundPages=[],bannerBg='',currentPages=[],openMode='core',coreLast='import',readyDone=false;
 let customDoormatUnits=loadCustomDoormatUnitsSync();
 let customVolumeUnits=loadCustomVolumeUnitsSync();
 let manualSeq=0,varSeq=0,nScanListOpen=false,nBoardsListOpen=false,nBulkEditOpen=false,nBulkUndoSnapshot=null;
 const NSIZE_KEYS=Object.keys(nSizes);
 const expandedScanCodes=new Set(),expandedBoardCodes=new Set();
 const nSelectedBoardCodes=new Set(),nKnownBoardCodes=new Set();
 const nBaseKeyOf=(code,c)=>String(c?.baseCode||(String(code||'').includes('__V')?String(code).split('__V')[0]:code)||'');
 const isManualCode=(code,c)=>!!(c?.isManual||String(code||'').startsWith('MANUAL-'));
 const newManualKey=()=>`MANUAL-${Date.now().toString(36)}-${(++manualSeq).toString(36)}`;
 const newNVariantKey=baseCode=>`${baseCode}__V${Date.now().toString(36)}${(++varSeq).toString(36)}`;
 const nGroupEntries=baseCode=>{const all=Object.entries(ns.selected||{}).filter(([k,c])=>nBaseKeyOf(k,c)===baseCode);all.sort(([ka,a],[kb,b])=>Number(!!a.isVariant)-Number(!!b.isVariant)||(ka===baseCode?-1:kb===baseCode?1:ka.localeCompare(kb)));return all;};
 const getLastNonCoreSize=()=>readLastBoardSize(typeof localStorage!=='undefined'?localStorage:null,'noncore',NSIZE_KEYS);
 const setLastNonCoreSize=size=>saveLastBoardSize(typeof localStorage!=='undefined'?localStorage:null,'noncore',size,NSIZE_KEYS);
 function partitionNonCoreWalk(onlyCodes=null){
  const src=onlyCodes?Object.fromEntries(Object.entries(ns.selected||{}).filter(([k])=>onlyCodes.has(k))):(ns.selected||{});
  return partitionWalkEntries(src,(code,choice)=>isNonCoreManualIncomplete(code,choice));
 }
 function updateNonCoreUnfinishedUi(incompleteCodes){
  const list=Array.isArray(incompleteCodes)?incompleteCodes:[];
  const count=list.length;
  const msg=formatIncompleteManualWarning(count);
  for(const [barId,textId] of [['nScanUnfinishedBar','nScanUnfinishedText'],['nBoardsUnfinishedBar','nBoardsUnfinishedText']]){
   const bar=N$(barId),txt=N$(textId);
   if(bar)bar.classList.toggle('hidden',!count);
   if(txt)txt.textContent=msg;
  }
 }
 function openFirstNonCoreUnfinishedManual(){
  const {incompleteManualCodes}=partitionNonCoreWalk();
  if(!incompleteManualCodes.length)return nToast('No unfinished manual entries left.');
  const target=incompleteManualCodes[0];
  const ch=ns.selected?.[target];
  selCode=target;
  showSub('scan');
  updateEditor(true);
  N$('nWalkEditCard')?.scrollIntoView({behavior:'smooth',block:'start'});
  setTimeout(()=>{
   if(!String(ch?.name||'').trim())N$('nName')?.focus();
   else{
    if(N$('nAdditionalInfo'))N$('nAdditionalInfo').open=true;
    N$('nSP')?.focus();
   }
  },60);
  nToast('Opened unfinished manual board.');
 }
 function updateNExtraSizesSummary(){
  const el=N$('nExtraSizesSummary');
  if(!el)return;
  if(!selCode||!ns.selected?.[selCode]){el.textContent='Additional board sizes (optional)';return;}
  const baseCode=nBaseKeyOf(selCode,ns.selected[selCode]);
  const summary=computeGroupSizeSummary(nGroupEntries(baseCode));
  el.textContent=summary.label?`Sizes for this product (${summary.label})`:'Additional board sizes (optional)';
 }
 let nExtraSaveTimer=null;
 function syncNonCoreExtraSizesToState(persist=true){
  if(!selCode||!ns.selected?.[selCode])return;
  if(ns.walkStatus==='finished'&&!historyReadonly)return;
  const primaryKey=selCode;
  const c=ns.selected[primaryKey];
  const baseCode=nBaseKeyOf(primaryKey,c);
  const box=N$('nExtraSizes');
  if(!box)return;
  const rowEls=[...box.querySelectorAll('.extra-size-row')];
  const keepKeys=new Set();
  for(const row of rowEls){
   const sizeVal=row.querySelector('[data-nextra-size]')?.value||'1/4';
   const rawCopies=Number(row.querySelector('[data-nextra-copies]')?.value);
   const copiesVal=(Number.isInteger(rawCopies)&&rawCopies>=1&&rawCopies<=300)?rawCopies:Math.max(1,Math.min(300,Number(ns.selected[row.dataset.nvarKey]?.copies)||1));
   let vk=row.dataset.nvarKey||'';
   if(!vk||vk===primaryKey||!ns.selected[vk]){
    vk=newNVariantKey(baseCode);
    row.dataset.nvarKey=vk;
   }
   keepKeys.add(vk);
   ns.selected[vk]={...structuredClone(c),baseCode,isVariant:true,size:nSizes[sizeVal]?sizeVal:'1/4',copies:copiesVal};
   if(historyReadonly)historySelectedCodes.add(vk);
  }
  for(const [k,v] of Object.entries(ns.selected||{})){
   if(k!==primaryKey&&nBaseKeyOf(k,v)===baseCode&&v?.isVariant&&!keepKeys.has(k)){
    delete ns.selected[k];
    nSelectedBoardCodes.delete(k);
    historySelectedCodes.delete(k);
    nKnownBoardCodes.delete(k);
   }
  }
  updateNExtraSizesSummary();
  if(persist&&!historyReadonly){
   clearTimeout(nExtraSaveTimer);
   nExtraSaveTimer=setTimeout(()=>saveN().then(()=>renderN()).catch(e=>nToast('Autosave failed: '+e.message)),120);
  }else{
   renderN();
  }
 }
 const nBoardMeta=(c,p)=>{if(c.kind==='dual'){const rawSp=(c.sp===null||c.sp===undefined||c.sp==='')?cleanNumVal(p?.retail):cleanNumVal(c.sp);const p1=(Number.isFinite(rawSp)&&rawSp>0)?rawSp:cleanNumVal(c.price1);const p2=cleanNumVal(c.price2);return `₹${nmoney(p1>0?p1:0)} / ₹${nmoney(p2>0?p2:0)} · DUAL · ${c.size} · ${c.copies} copy/copies`;}const spNum=c.sp!==''?cleanNumVal(c.sp):cleanNumVal(p?.retail);return `₹${nmoney(spNum)} · ${c.size} · ${c.copies} copy/copies`;};
 let savedNsForHistory=null,historyReadonly=false,historySnapshotRecord=null,historyRecordIndex=-1,historyPriceMode='snapshot';
 const historySelectedCodes=new Set();
 const activeNSelectionSet=()=>historyReadonly?historySelectedCodes:nSelectedBoardCodes;
 function syncNBoardSelections(){
  const codes=Object.keys(ns.selected||{});
  const live=new Set(codes);
  if(!historyReadonly){
   for(const code of codes){
    if(!nKnownBoardCodes.has(code)){
     nKnownBoardCodes.add(code);
     nSelectedBoardCodes.add(code);
    }
   }
   for(const known of [...nKnownBoardCodes]){if(!live.has(known))nKnownBoardCodes.delete(known);}
   for(const sel of [...nSelectedBoardCodes]){if(!live.has(sel))nSelectedBoardCodes.delete(sel);}
  }else{
   for(const sel of [...historySelectedCodes]){if(!live.has(sel))historySelectedCodes.delete(sel);}
  }
 }
 const nNotice=(msg,kind='')=>{const el=N$('nNotice');if(!el)return;el.textContent=msg;el.className='notice '+kind};
 const context=()=>getContext();const isReady=()=>!!context().master?.products;const focus=()=>new Set(context().nonCoreFocus||[]);
 function choice(code){return ns.selected[code]}
 function product(code,opts={}){
  const c=ns.selected?.[code];
  const lookup=nBaseKeyOf(code,c);
  if(isManualCode(lookup,c)){
   return {code:lookup,name:c?.name||'MANUAL BOARD',mrp:c?.mrp??'',retail:c?.sp??'',main:'NON CORE',isManual:true};
  }
  if(historyReadonly){
   const useLatest=(opts.priceMode||historyPriceMode)==='latest';
   const live=context().master?.products?.[lookup]||null;
   const snap=historySnapshotRecord?.master?.products?.[lookup]||historySnapshotRecord?.master?.products?.[code]||null;
   if(useLatest&&live)return live;
   if(snap)return snap;
   if(live)return live;
   if(c)return {code:lookup,name:c.name||'SAVED BOARD',mrp:c.mrp??'',retail:c.sp??'',main:'NON CORE',_legacyMissing:true};
   return null;
  }
  const masterProd=context().master?.products?.[lookup]||null;
  if(!masterProd&&c?.liveOnly&&c?.liveSnapshot?.verified){
   return {code:lookup,name:c.name||c.liveSnapshot.productName||lookup,mrp:(c.mrp!==''&&c.mrp!==undefined)?c.mrp:(c.liveSnapshot.mrp||''),retail:(c.sp!==''&&c.sp!==undefined)?c.sp:(c.liveSnapshot.effectiveSellingPrice||c.liveSnapshot.sellingPrice||''),main:'NON CORE',liveOnly:true};
  }
  return masterProd;
 }
 function effectiveHistoryChoice(code,c){
  if(!historyReadonly||isManualCode(code,c)||historyPriceMode!=='latest')return c;
  const lookup=nBaseKeyOf(code,c);
  const live=context().master?.products?.[lookup];
  if(!live)return c;
  return {...c,sp:'',mrp:''};
 }
 function latestItems(onlyCompleted=false){
  syncNBoardSelections();
  const selSet=activeNSelectionSet();
  const completedSet=onlyCompleted?partitionNonCoreWalk(selSet).completedCodes:null;
  const out=[];
  for(const [code,c]of Object.entries(ns.selected||{})){
   if(!selSet.has(code))continue;
   if(completedSet&&!completedSet.has(code))continue;
   const effChoice=historyReadonly?effectiveHistoryChoice(code,c):c;
   const p=product(code);
   if(p)out.push({product:{...p,code},choice:effChoice});
  }
  return out;
 }
 const nDefault=(code,manualInit=null)=>{
  if(manualInit?.isManual||String(code||'').startsWith('MANUAL-')){
   const m=manualInit||{};
   const parsedHome=parseDoormatSize(m.homeSize||'',customDoormatUnits,m.homeDims||'',m.homeUnit||'');
   const parsedVol=parseVolumeInput(m.volumeAmount?`${m.volumeAmount} ${m.volumeUnit||'ML'}`:'',customVolumeUnits,'ML');
   const mrpStr=m.mrp!==undefined&&m.mrp!==null?String(m.mrp).trim():'';
   const kind=m.kind==='dual'?'dual':((m.kind==='save'&&mrpStr)?'save':'final');
   const footerKind=m.footerKind==='save'&&mrpStr?'save':(kind==='save'?'save':'final');
   return {
    baseCode:code,
    isVariant:false,
    isManual:true,
    name:String(m.name||'').trim().replace(/\s+/g,' ').toUpperCase(),
    size:nSizes[m.size]?m.size:(getLastNonCoreSize()||'1/8'),
    copies:Math.max(1,Math.min(300,Number(m.copies)||1)),
    kind,
    footerKind,
    image:m.image||'',
    fit:m.fit||'cover',
    opacity:m.opacity??15,
    sp:m.sp!==undefined&&m.sp!==null?String(m.sp).trim():'',
    mrp:mrpStr,
    price1:m.price1!==undefined&&m.price1!==null?String(m.price1).trim():'',
    price2:m.price2!==undefined&&m.price2!==null?String(m.price2).trim():'',
    infoPcs:!!m.infoPcs,
    pcs:m.pcs||'',
    infoUnder:!!m.infoUnder,
    underSize:m.underSize||'',
    infoHome:!!m.infoHome,
    homeDims:m.homeDims||parsedHome.dims||'',
    homeUnit:m.homeUnit||parsedHome.unit||'CM',
    homeSize:parsedHome.formatted||m.homeSize||'',
    infoVolume:!!m.infoVolume,
    volumeAmount:m.volumeAmount||parsedVol.amount||'',
    volumeUnit:m.volumeUnit||parsedVol.unit||'ML',
    infoWarranty:!!m.infoWarranty,
    warrantyDuration:String(m.warrantyDuration||'1'),
    warrantyUnit:m.warrantyUnit||'YEAR',
    warrantyText:m.warrantyText||(m.infoWarranty?formatWarrantyText(m.warrantyDuration||'1',m.warrantyUnit||'YEAR'):''),
    useGujarati:!!m.useGujarati,
    gujaratiName:m.gujaratiName||''
   };
  }
  const p=product(code);const v=verifiedChoice(code);const savedKind=(v.noncoreKind==='final'||v.noncoreKind==='save'||v.noncoreKind==='dual')?v.noncoreKind:'';const initKind=savedKind||(N$('nDefaultType')?.value||'final');const parsedHome=parseDoormatSize(v.homeSize||'',customDoormatUnits,v.homeDims||'',v.homeUnit||'');const defaultSize=getLastNonCoreSize()||v.noncoreSize||v.size||'1/8';return {...v,baseCode:code,isVariant:false,name:verifiedName(code,p.name),size:nSizes[defaultSize]?defaultSize:'1/8',copies:1,kind:initKind,footerKind:initKind==='save'?'save':'final',image:'',fit:'cover',opacity:15,sp:'',mrp:'',price1:'',price2:'',homeDims:v.homeDims||parsedHome.dims||'',homeUnit:v.homeUnit||parsedHome.unit||'CM',homeSize:parsedHome.formatted||v.homeSize||'',infoVolume:!!v.infoVolume,volumeAmount:v.volumeAmount||'',volumeUnit:v.volumeUnit||'ML',infoWarranty:!!v.infoWarranty,warrantyDuration:v.warrantyDuration||'1',warrantyUnit:v.warrantyUnit||'YEAR',warrantyText:v.warrantyText||'',useGujarati:!!v.useGujarati,gujaratiName:v.gujaratiName||''};
 };
 function requiredValidation(){
  syncNBoardSelections();
  const entries=Object.entries(ns.selected||{});
  if(!entries.length)return 'No Non-Core products selected';
  const checkChoicePrices=(p,c,labelCode)=>{
   if(c.kind==='dual'){
    const rawSp=c.sp===''?cleanNumVal(p.retail):cleanNumVal(c.sp);
    const p1=(Number.isFinite(rawSp)&&rawSp>0)?rawSp:cleanNumVal(c.price1);
    const p2=cleanNumVal(c.price2);
    const mrp=c.mrp===''?cleanNumVal(p.mrp):cleanNumVal(c.mrp);
    if(!(Number.isFinite(p1)&&p1>0)||!(Number.isFinite(p2)&&p2>0))return `${labelCode}: enter both Primary SP and Second SP for Dual Price Board`;
    if(c.footerKind==='save'&&!(Number.isFinite(mrp)&&mrp>=p1))return `${labelCode}: MRP must be >= Primary SP for MRP/SAVE board`;
   }else{
    const sp=c.sp===''?cleanNumVal(p.retail):cleanNumVal(c.sp),mrp=c.mrp===''?cleanNumVal(p.mrp):cleanNumVal(c.mrp);
    if(!(Number.isFinite(sp)&&sp>0))return `${labelCode}: missing or invalid selling price`;
    if(c.kind==='save'&&!(Number.isFinite(mrp)&&mrp>=sp))return `${labelCode}: MRP must be >= selling price for MRP/SAVE board`;
   }
   if(!(Number.isInteger(Number(c.copies))&&Number(c.copies)>=1&&Number(c.copies)<=300))return `${labelCode}: copies must be 1 to 300`;
   return '';
  };
  const selSet=activeNSelectionSet();
  const part=partitionNonCoreWalk(selSet);
  const chosen=latestItems(true);
  if(!chosen.length)return part.incompleteManualCodes.length?'Complete or remove the unfinished manual entry before printing.':'Select at least one board in Boards to prepare.';
  if(historyReadonly){
   for(const it of chosen){
    const c=it.choice,p=it.product,label=nBaseKeyOf(p.code,c);
    if(!String(c.name||p.name||'').trim())return `${label}: missing product name`;
    const err=checkChoicePrices(p,c,label);if(err)return err;
   }
   return '';
  }
  const isLiveOnlyItem=it=>!!(it.choice?.liveOnly&&it.choice?.liveSnapshot?.verified);
  const hasCoded=chosen.some(it=>!isManualCode(it.product.code,it.choice)&&!isLiveOnlyItem(it));
  if(hasCoded&&!isReady())return 'Import fresh REG-STAT and ITEM_EANS under CORE → Import first.';
  if(chosen.some(it=>!isManualCode(it.product.code,it.choice)&&!isLiveOnlyItem(it)&&product(it.product.code)&&!isNonCoreProduct(product(it.product.code))))return 'CORE product found in NON-CORE boards. Remove it before printing.';
  const unavailable=chosen.filter(it=>!isManualCode(it.product.code,it.choice)&&!isLiveOnlyItem(it)&&!product(it.product.code)).map(it=>nBaseKeyOf(it.product.code,it.choice));
  if(unavailable.length)return 'Selected codes absent from the latest imported stock report: '+[...new Set(unavailable)].slice(0,5).join(', ');
  for(const it of chosen){
   const c=it.choice,p=it.product,label=nBaseKeyOf(p.code,c);
   if(!String(c.name||p.name||'').trim())return `${label}: enter product name`;
   const err=checkChoicePrices(p,c,label);if(err)return err;
  }
  return '';
 }
 function openNonCoreDb(){return new Promise((res,rej)=>{const req=indexedDB.open('AUREM_Offline_Data',1);req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains('data'))req.result.createObjectStore('data')};req.onsuccess=()=>res(req.result);req.onerror=()=>rej(req.error)})}
 async function loadN(){try{const db=await openNonCoreDb();try{const vals=await new Promise((res,rej)=>{const tx=db.transaction('data');const a=tx.objectStore('data').get('noncore'),b=tx.objectStore('data').get('noncoreHistory'),c=tx.objectStore('data').get('auremLoosePriceMemory'),d=tx.objectStore('data').get('auremLooseConfirmedMappings');let st=null,hi=[],lm={},mapped={};a.onsuccess=()=>st=a.result;b.onsuccess=()=>hi=b.result||[];c.onsuccess=()=>lm=c.result||{};d.onsuccess=()=>mapped=d.result||{};tx.oncomplete=()=>res([st,hi,lm,mapped]);tx.onerror=()=>rej(tx.error)});if(vals[0])ns={...emptyN(),...vals[0]};history=vals[1]||[];looseMemory=vals[2]||{};looseMappings=vals[3]||{};}finally{db.close()}}catch(e){nNotice('Non-Core offline storage unavailable: '+e.message,'error')}customDoormatUnits=await loadCustomDoormatUnitsFromDb(openNonCoreDb);customVolumeUnits=await loadCustomVolumeUnitsFromDb(openNonCoreDb);if(!Array.isArray(ns.roundRows)){ns.roundRows=[];ns.roundPrices=[];}if(!Array.isArray(ns.roundPrices))ns.roundPrices=[];window.auremNonCorePrintHistoryCount=()=>history.length;window.auremUpdateHistoryCounts?.();}
 let writing=Promise.resolve();function store(k,v){if(typeof window!=='undefined'&&window.__auremTutorialPracticeActive)return Promise.resolve();writing=writing.catch(()=>{}).then(async()=>{const db=await openNonCoreDb();try{await new Promise((res,rej)=>{const tx=db.transaction('data','readwrite');tx.objectStore('data').put(structuredClone(v),k);tx.oncomplete=res;tx.onerror=()=>rej(tx.error)})}finally{db.close()}});return writing;}
 const saveN=()=>store('noncore',ns);const saveHist=()=>{const p=store('noncoreHistory',history);window.auremNonCorePrintHistoryCount=()=>history.length;window.auremUpdateHistoryCounts?.();return p;};const saveLoose=()=>store('auremLoosePriceMemory',looseMemory);const saveLooseMappings=()=>store('auremLooseConfirmedMappings',looseMappings);
 h.innerHTML=`<div class="intro"><div class="eyebrow">AUREM / NON-CORE</div><h1>Non-Core Boards</h1></div>
 <nav class="nsub"><button data-nsub="scan" class="active">Floor Walk</button><button data-nsub="boards">NON-CORE Boards</button><button data-nsub="custom">CUSTOM BOARD</button></nav><div class="compact-status-row"><span id="nNotice" class="notice compact-pill">Ready</span><button type="button" class="info-chip-btn" id="nWalkInfoBtn" title="NON-CORE details" aria-label="NON-CORE details">ⓘ</button></div>
 <div class="nsection" id="n-scan">
 <section class="card hidden" id="nHistoryToolbar"><div class="section-title"><div class="notice good compact-pill" id="nHistoryLabel">Saved NON-CORE walk</div><button id="nHistoryClose" class="action ghost compact-action">Back to active walk</button></div><div class="history-replay-bar"><div class="control-row" role="radiogroup" aria-label="History price source"><span class="control-label">Prices</span><div class="segmented-pills"><label class="seg-pill"><input type="radio" name="nHistPriceMode" value="snapshot" checked/><span>Saved Snapshot</span></label><label class="seg-pill"><input type="radio" name="nHistPriceMode" value="latest"/><span>Latest REG-STAT</span></label></div></div><div id="nHistPriceNote" class="mini history-price-note">Showing exact saved snapshot prices (REG-STAT unchanged).</div><div class="action-grid"><button type="button" id="nHistSelectAll" class="action ghost compact-action">Select All</button><button type="button" id="nHistSelectNone" class="action ghost compact-action">Select None</button></div><div class="action-grid"><button type="button" id="nHistSaveChanges" class="action primary">Save Changes</button><button type="button" id="nHistSaveCopy" class="action ghost">Save as Copy</button></div><div class="action-grid"><button type="button" id="nHistPrintSelected" class="action primary">Print Selected</button><button type="button" id="nHistRestoreSelected" class="action ghost">Restore Selected to Queue</button></div></div></section>
 <div class="scan-columns">
  <section class="card"><div class="section-title"><h2>Non-Core floor walk</h2><button type="button" class="action ghost compact-action" id="nNewManualScan">+ Quick Manual</button></div><label class="field">Default ONLY type<select id="nDefaultType"><option value="final">Final Price on the Product</option><option value="save">MRP / SAVE</option></select></label><div class="scan-row"><input type="text" id="nBarcode" placeholder="Barcode or Bansal CODE" autocomplete="off"/><button class="action primary" id="nScan"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>Find</button><button class="action ghost" id="nScanCamera">Scan</button></div><label class="field">Search product name<input id="nProductSearch" type="search" autocomplete="off" placeholder="Type NON-CORE product name"></label><div id="nProductResults" class="product-search-results" role="listbox" aria-label="Matching NON-CORE products"></div><div id="nScanResult" class="notice compact-pill">Ready</div><div id="nScanUnfinishedBar" class="compact-status-row hidden"><span id="nScanUnfinishedText" class="notice warn compact-pill"></span><button type="button" id="nScanResumeUnfinishedBtn" class="action ghost compact-action">Resume</button></div><div class="counters"><div><b id="nScannedCount">0</b><span>Products</span></div><div><b id="nUnknownCount">0</b><span>Unrecognized</span></div><div><b id="nFocusCount">0</b><span>Focus</span></div></div><div class="n-walk-actions"><div class="action-grid-3"><button class="action ghost" id="nClearWalk">Clear Walk</button><button class="action ghost" id="nFreshWalk">Start New Walk</button><button class="action ghost" id="nSaveWalk">Save Walk</button></div><button class="action primary n-walk-finish" id="nFinishWalk"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><polyline points="12 5 19 12 12 19"/></svg>Finish Floor Walk</button></div></section>
 <section class="card" id="nWalkEditCard"><div class="section-title"><h2>Board editor</h2></div><div class="editor-search-scan-row"><input id="nEditorQuickSearch" type="search" autocomplete="off" placeholder="Search Name or CODE…"><button type="button" id="nEditorQuickScan" class="action primary compact-action">Scan</button></div><div id="nEditorQuickResults" class="product-search-results" role="listbox"></div><div id="nWalkChosen" class="notice compact-pill">Scan a product or tap + Quick Manual</div><div id="nWalkEditorSlot"></div></section>
 </div>
 <section class="card"><div class="collapse-head-row"><button type="button" class="collapse-list-head" id="nScanListToggle" aria-expanded="false"><span>Scanned Non-Core products (<span id="nScanListCount">0</span>)</span><span class="collapse-chevron" id="nScanListChevron">▾</span></button><button type="button" id="nRecentRemoveAll" class="action ghost compact-action danger-text" disabled>Remove All</button></div><div id="nScanList" class="hidden"></div></section>
 <div hidden aria-hidden="true"><div id="nPending"></div></div>
 </div>
 <div class="nsection hidden" id="n-boards">
 <section class="card"><div class="section-title"><h2>ALL Focus boards</h2><button type="button" class="info-chip-btn" id="nFocusInfoBtn" title="Paper rule details" aria-label="Paper rule details">ⓘ</button></div><button class="action primary" id="nAllFocus"><svg class="btn-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>Add ALL Focus boards</button><div id="nFocusInfo" class="notice compact-pill">Focus = YELLOW · Others = WHITE</div></section>
 <section class="card"><div class="section-title"><h2>Board editor</h2><button type="button" class="action ghost compact-action" id="nNewManualBoards">+ Quick Manual</button></div><div class="editor-search-scan-row"><input id="nBoardSearch" type="search" autocomplete="off" placeholder="Search Name or Bansal CODE…"><button type="button" id="nBoardsQuickScan" class="action primary compact-action">Scan</button></div><div id="nBoardQuickResults" class="product-search-results" role="listbox"></div><label class="field">Select product<select id="nChoose"><option value="">Select a scanned product</option></select></label><div id="nBoardsEditorSlot"><div id="nEditor" class="hidden"><div class="board-quick-head"><div id="nProductTitle" class="item-ident"></div><button type="button" id="nQuickDeleteBtn" class="quick-del-btn" aria-label="Delete this board variant" title="Delete this board"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg></button></div><div id="nStockPriceSummary" class="stock-price-summary"></div><div id="nLivePriceBar" class="live-price-bar hidden" role="status" aria-live="polite"></div><label class="field">Board name<div class="clearable-input-wrap"><input id="nName" type="text"/><button type="button" id="clearNName" class="input-clear-btn" aria-label="Clear board name" title="Clear board name">×</button></div></label><div class="input-grid"><label class="field">ONLY-board type<select id="nKind"><option value="final">Final Price on the Product</option><option value="save">MRP / SAVE</option></select></label><label class="field">Board size<select id="nSize">${Object.keys(nSizes).map(k=>`<option value="${k}">${k}</option>`).join('')}</select></label><label class="field">Physical copies<input id="nCopies" type="number" min="1" max="300" value="1"/></label></div><details id="nAdditionalInfo" class="correction"><summary>Additional Product Information</summary><div class="additional-info-body"><div class="gujarati-field-group"><label class="field checkbox-label"><span><input id="nUseGujarati" type="checkbox"> ENABLE GUJARATI PRODUCT NAME</span></label><div id="nGujaratiRow" class="hidden"><label class="field">Gujarati product name (Unicode)<div class="gujarati-input-row"><input id="nGujaratiName" type="text" lang="gu" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="e.g. શાકભાજી કટર"/><button type="button" id="nGenerateGujarati" class="action ghost gujarati-gen-btn">GENERATE GUJARATI NAME</button><button type="button" id="nPasteGujarati" class="action ghost gujarati-paste-btn">Paste</button></div></label><p id="nGujaratiStatus" class="mini gujarati-note">Generate online or type/paste Gujarati.</p></div></div><label class="checkbox-inline n-dual-toggle"><input id="nDualPrice" type="checkbox"/> Dual Price Board</label><div id="nDualSecondWrap" class="input-grid hidden"><label class="field">Second SP ₹<input id="nPrice2" type="number" min="0.01" step="0.01" placeholder="e.g. 149"/></label></div><div id="nStandardPriceBox" class="input-grid"><label class="field">Primary SP ₹ (blank = latest)<input id="nSP" type="number" min="0" step="0.01" placeholder="Latest REG-STAT"/></label><label class="field">MRP ₹ (blank = latest)<input id="nMRP" type="number" min="0" step="0.01" placeholder="Optional / REG-STAT"/></label></div><div id="nExtraSizesBox" class="extra-sizes-box"><div class="extra-sizes-head"><span id="nExtraSizesSummary">Additional board sizes (optional)</span><button type="button" id="nAddSizeBtn" class="action ghost compact-action">+ Add Board Size</button></div><div id="nExtraSizes" class="extra-sizes-list"></div></div><div class="nbg n-product-info-box"><h3>Product information</h3><div class="input-grid"><label class="field"><span class="n-check-head"><input id="nInfoPcs" type="checkbox"> PCS SET</span><input id="nPcs" type="text" inputmode="text" placeholder="3 or 5+1"></label><label class="field"><span class="n-check-head"><input id="nInfoUnder" type="checkbox"> SIZE (UNDERGARMENT)</span><input id="nUnderSize" placeholder="90 CM"></label><div class="field doormat-field-group"><label class="checkbox-inline"><input id="nInfoHome" type="checkbox"> SIZE (DOORMAT)</label><div class="doormat-controls"><input id="nHomeDims" type="text" placeholder="225 X 250" aria-label="Doormat Dimensions"><select id="nHomeUnit" aria-label="Doormat Unit"><option value="CM">CM</option><option value="INCH">INCH</option><option value="FEET">FEET</option><option value="__ADD_NEW__">Add New Unit</option></select></div><div id="nHomeNewUnitRow" class="doormat-new-unit hidden"><input id="nHomeCustomUnit" type="text" placeholder="e.g. MM or MTR" aria-label="New custom unit"><button type="button" id="nHomeAddUnitBtn" class="action ghost">Add Unit</button><button type="button" id="nHomeCancelUnitBtn" class="action ghost">Cancel</button></div><div id="nHomePreview" class="mini doormat-preview"></div><input id="nHomeSize" type="hidden"></div><div class="field volume-field-group"><label class="checkbox-inline"><input id="nInfoVolume" type="checkbox"> VOLUME / CAPACITY</label><div class="volume-controls"><input id="nVolumeAmount" type="text" inputmode="decimal" placeholder="250" aria-label="Volume amount"><select id="nVolumeUnit" aria-label="Volume unit"><option value="ML">ML</option><option value="LTR">LTR</option><option value="GM">GM</option><option value="KG">KG</option><option value="__ADD_NEW__">Add New Unit</option></select></div><div id="nVolumeNewUnitRow" class="volume-new-unit hidden"><input id="nVolumeCustomUnit" type="text" placeholder="e.g. MG or PACK" aria-label="New custom volume unit"><button type="button" id="nVolumeAddUnitBtn" class="action ghost">Add Unit</button><button type="button" id="nVolumeCancelUnitBtn" class="action ghost">Cancel</button></div><div id="nVolumePreview" class="mini volume-preview"></div></div></div></div><div class="warranty-field-group"><label class="field checkbox-label"><span><input id="nInfoWarranty" type="checkbox"> WARRANTY</span></label><div class="warranty-input-row" id="nWarrantyRow"><label class="field">Duration<select id="nWarrantyDuration"><option value="1">1</option><option value="2">2</option><option value="3">3</option><option value="4">4</option><option value="5">5</option><option value="6">6</option><option value="7">7</option><option value="8">8</option><option value="9">9</option><option value="10">10</option></select></label><label class="field">Unit<select id="nWarrantyUnit"><option value="YEAR">YEAR</option><option value="YEARS">YEARS</option><option value="MONTH">MONTH</option><option value="MONTHS">MONTHS</option></select></label></div></div></div></details><details id="nBgDetails" class="nbg nbg-details"><summary class="nbg-summary"><span>Background image</span><span id="nBgAddedBadge" class="tag hidden">Image Added</span></summary><div class="nbg-body"><label class="upload">Choose image<input id="nImage" type="file" accept="image/png,image/jpeg,image/webp"/></label><div class="input-grid"><label class="field">Placement<select id="nFit"><option value="cover">Fill entire board</option><option value="contain">Fit inside board</option></select></label><label class="field">Opacity <strong id="nOpacityLabel">15%</strong><input id="nOpacity" class="n-range-input" type="range" min="0" max="100" step="1" value="15"/></label></div><button class="text-button" id="nRemoveImage">Remove background image</button></div></details><div class="action-grid"><button id="nSaveEdit" class="action primary">Save Non-Core board</button><button id="nRemove" class="action ghost">Remove from walk</button></div><div id="nEditMsg" class="notice hidden"></div></div></div></section>
 <section class="card"><h2>A4 print preview</h2>
 <div class="preview-controls-bar">
   <div class="control-row" role="radiogroup" aria-label="Paper filter">
     <span class="control-label">Paper</span>
     <div class="segmented-pills">
       <label class="seg-pill"><input type="radio" name="nPaper" value="ALL" checked/><span>All</span></label>
       <label class="seg-pill"><input type="radio" name="nPaper" value="WHITE"/><span>White</span></label>
       <label class="seg-pill"><input type="radio" name="nPaper" value="YELLOW"/><span>Yellow</span></label>
     </div>
   </div>
   <div class="control-row" role="radiogroup" aria-label="Sheet arrangement">
     <span class="control-label">Layout</span>
     <div class="segmented-pills">
       <label class="seg-pill"><input type="radio" name="nLayout" value="standard" checked/><span>Standard</span></label>
       <label class="seg-pill"><input type="radio" name="nLayout" value="saver"/><span>Page Saver</span></label>
     </div>
   </div>
 </div>
 <div id="nPreview" class="sheet-stage"><p class="quiet">No Non-Core boards yet.</p></div><p class="quiet" id="nPageCaption"></p><div class="pager"><button class="action ghost" id="nPrev">← Previous</button><span id="nPageStatus" class="tag">0 / 0</span><button class="action ghost" id="nNext">Next →</button></div><div class="pdf-actions"><button class="action primary" id="nShareWhatsApp"><span style="display:inline-flex;align-items:center;gap:6px"><svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M12.04 2c-5.46 0-9.91 4.45-9.91 9.91 0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.816 9.816 0 0 0 12.04 2zm0 18.12c-1.48 0-2.93-.4-4.2-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.106 8.106 0 0 1-1.25-4.35c0-4.48 3.65-8.13 8.14-8.13 2.17 0 4.22.85 5.75 2.39a8.09 8.09 0 0 1 2.38 5.75c0 4.49-3.65 8.14-8.13 8.14zm4.46-6.1c-.24-.12-1.45-.71-1.67-.79-.23-.08-.39-.12-.56.12-.17.24-.64.79-.79.95-.14.16-.29.18-.53.06-.24-.12-1.03-.38-1.96-1.21-.72-.65-1.21-1.45-1.35-1.69-.14-.24-.02-.37.1-.49.11-.11.24-.29.37-.43.12-.14.16-.24.24-.4.08-.16.04-.3-.02-.42-.06-.12-.56-1.35-.77-1.85-.2-.49-.41-.42-.56-.43h-.48c-.16 0-.43.06-.66.31-.23.24-.87.85-.87 2.08s.89 2.42 1.01 2.58c.12.16 1.75 2.67 4.24 3.74.59.26 1.06.41 1.42.52.6.19 1.14.16 1.57.1.48-.07 1.45-.59 1.66-1.16.2-.57.2-1.06.14-1.16-.06-.1-.22-.16-.46-.28z"/></svg>Share on WhatsApp</span> <span>→</span></button><button class="action ghost" id="nPDF"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>Save PDF</button><button class="action ghost print-secondary" id="nPrint"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>Android Print Spooler / Print Dialog</button></div><div id="nPrintGuard" class="notice compact-pill">Select WHITE or YELLOW paper before printing.</div><div id="nBoardsUnfinishedBar" class="compact-status-row hidden"><span id="nBoardsUnfinishedText" class="notice warn compact-pill"></span><button type="button" id="nBoardsResumeUnfinishedBtn" class="action ghost compact-action">Resume</button></div></section>
 <section class="card"><div class="section-title prep-section-head"><div><h2>Boards to prepare</h2><span class="mini" id="nBoardsSelSummary">0 / 0 selected</span></div><div class="prep-head-actions"><span class="tag" id="nBoardsCountTag">0</span><button type="button" id="nBoardsSelectToggle" class="action ghost compact-action">Deselect All</button><button type="button" id="nBulkEditToggle" class="action ghost compact-action" aria-expanded="false">Bulk Edit</button><button type="button" id="nBoardsRemoveAll" class="action ghost compact-action danger-text" disabled>Remove All</button><button type="button" id="nBoardsToggleBtn" class="action ghost compact-action" aria-expanded="false">View All (0)</button></div></div><div id="nBulkEditPanel" class="bulk-edit-panel hidden"><div class="input-grid"><label class="field">Target boards<select id="nBulkScope"><option value="selected">Selected Boards</option><option value="all">All Prepared Boards</option></select></label><label class="field">Board Size<select id="nBulkSize"><option value="">Keep existing</option>${NSIZE_KEYS.map(k=>`<option value="${k}">${k}</option>`).join('')}</select></label><label class="field">Copies (1–300)<input id="nBulkCopies" type="number" min="1" max="300" step="1" placeholder="Keep existing"></label></div><div class="action-grid"><button type="button" id="nBulkApplyBtn" class="action primary compact-action">Apply Bulk Edit</button><button type="button" id="nBulkUndoBtn" class="action ghost compact-action hidden" disabled>Undo Last Bulk Edit</button></div></div><div class="editor-search-scan-row prep-search-row"><input id="nPrepBoardSearch" type="search" autocomplete="off" placeholder="Search added boards (Name or CODE)…" aria-label="Search added NON-CORE boards"><button type="button" id="nPrepBoardsScanBtn" class="action primary compact-action">Scan</button></div><div id="nBoardsDrawer" class="hidden"><div id="nBoardList"></div></div></section>
 </div>
 <div class="nsection hidden" id="n-custom"><div class="custom-grid">
 <div id="notebookMount"></div>
 <section class="card"><h2>ROUND BOARDS — 15 per A4</h2><div class="input-grid"><label class="field">Price (₹)<input id="nRoundPrice" type="number" min="0.01" step="0.01" placeholder="99"></label><label class="field">Number of boards<input id="nRoundQty" type="number" min="1" max="150" step="1" placeholder="2"></label></div><button id="nRoundBuild" class="action primary"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>Add Boards</button><div id="nRoundRows"></div><button id="nRoundClear" class="text-button">Clear round board list</button><div class="notice" id="nRoundMsg">Ready</div><div id="nRoundPreview" class="sheet-stage"></div><div class="pager"><button id="nRoundPrev" class="action ghost">← Previous</button><span id="nRoundPos" class="tag">1 / 1</span><button id="nRoundNext" class="action ghost">Next →</button></div><div class="pdf-actions"><button id="nRoundShareWa" class="action primary"><span style="display:inline-flex;align-items:center;gap:6px"><svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M12.04 2c-5.46 0-9.91 4.45-9.91 9.91 0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.816 9.816 0 0 0 12.04 2zm0 18.12c-1.48 0-2.93-.4-4.2-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.106 8.106 0 0 1-1.25-4.35c0-4.48 3.65-8.13 8.14-8.13 2.17 0 4.22.85 5.75 2.39a8.09 8.09 0 0 1 2.38 5.75c0 4.49-3.65 8.14-8.13 8.14zm4.46-6.1c-.24-.12-1.45-.71-1.67-.79-.23-.08-.39-.12-.56.12-.17.24-.64.79-.79.95-.14.16-.29.18-.53.06-.24-.12-1.03-.38-1.96-1.21-.72-.65-1.21-1.45-1.35-1.69-.14-.24-.02-.37.1-.49.11-.11.24-.29.37-.43.12-.14.16-.24.24-.4.08-.16.04-.3-.02-.42-.06-.12-.56-1.35-.77-1.85-.2-.49-.41-.42-.56-.43h-.48c-.16 0-.43.06-.66.31-.23.24-.87.85-.87 2.08s.89 2.42 1.01 2.58c.12.16 1.75 2.67 4.24 3.74.59.26 1.06.41 1.42.52.6.19 1.14.16 1.57.1.48-.07 1.45-.59 1.66-1.16.2-.57.2-1.06.14-1.16-.06-.1-.22-.16-.46-.28z"/></svg>Share on WhatsApp</span></button><button id="nRoundPdf" class="action ghost"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>Save round PDF</button><button id="nRoundPrint" class="action ghost print-secondary"><svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>Print round boards</button></div></section>
  <div id="looseGroceryMount"></div>
  <div id="smartReplicaMount"></div>
 <section class="card"><div id="studioMount"></div></section>
 </div></div>`;
 function showMode(mode){if(window.auremSetAppMode){window.auremSetAppMode(mode);return;}openMode=mode;const core=mode==='core',isImport=mode==='import';N$('switchCore').classList.toggle('active',core);N$('switchNonCore').classList.toggle('active',!core&&!isImport);N$('switchImport').classList.toggle('active',isImport);N$('coreNav').classList.toggle('hidden',!core);h.classList.toggle('hidden',core||isImport);
  if(core){coreSelectTab(coreLast==='import'?'scan':coreLast);stopNCamera();}
  else if(isImport){coreSelectTab('import');stopNCamera();}
  else{const cur=document.querySelector('#coreNav [data-tab].active');if(cur)coreLast=cur.dataset.tab;document.querySelectorAll('.page').forEach(p=>p.classList.add('hidden'));renderN();}
 }
 function placeEditor(){const ed=N$('nEditor');if(!ed)return;const slot=view==='scan'?N$('nWalkEditorSlot'):view==='boards'?N$('nBoardsEditorSlot'):null;if(slot&&ed.parentElement!==slot)slot.appendChild(ed);const btn=N$('nSaveEdit');if(btn)btn.textContent=view==='scan'?'Save Product & Scan Next ✓':'Save Non-Core board';}
 function showSub(key){view=key;h.querySelectorAll('[data-nsub]').forEach(b=>b.classList.toggle('active',b.dataset.nsub===key));h.querySelectorAll('.nsection').forEach(s=>s.classList.toggle('hidden',s.id!=='n-'+key));if(key!=='scan')stopNCamera();placeEditor();renderN()}
 function renderNonCoreProductMatches(){const q=N$('nProductSearch').value.trim().toLocaleLowerCase(),root=N$('nProductResults');if(!q){root.innerHTML='';return;}if(!isReady()){root.innerHTML='<p class="quiet">Import stock data first.</p>';return;}const master=context().master;const matches=Object.keys(master.products).filter(code=>{const p=product(code);return isNonCoreProduct(p)&&productMatches(master,code,q,[verifiedName(code,p.name)]);}).slice(0,30);root.innerHTML=matches.length?matches.map(code=>{const p=product(code);return `<button type="button" class="product-search-result" role="option" data-n-product="${ne(code)}"><strong>${ne(verifiedName(code,p.name))}</strong><span>Bansal CODE ${ne(code)} · NON-CORE${ns.selected[code]?' · already added':''}</span></button>`;}).join(''):'<p class="quiet">No NON-CORE products match that name.</p>';}
const nLiveReqTokens=new Map();
let nLiveSeq=0,nLiveLoadingCode='';
function renderNonCoreLivePriceBar(codeOverride=null){
 const bar=N$('nLivePriceBar');if(!bar)return;
 const code=codeOverride||selCode,c=code?ns.selected?.[code]:null;
 if(!c){bar.classList.add('hidden');bar.innerHTML='';return;}
 const base=isManualCode(code,c)?null:product(code);
 const liveActive=!historyReadonly&&!!window.auremLivePrice?.isLiveActive?.();
 const html=formatLiveBarHtml({loading:nLiveLoadingCode===code,choice:c,baseProduct:base,isHistory:!!historyReadonly,liveActive});
 bar.innerHTML=html;
 bar.classList.toggle('hidden',!html);
}
function buildNonCoreLiveSnapshot(prod){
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
function isNonCoreLiveEdited(snap,rawMrp,rawSp){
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
function requestNonCoreLiveLookupByBarcode(barcode,camera=false){
 if(historyReadonly||!barcode)return;
 const ctrl=window.auremLivePrice;
 if(!ctrl?.isLiveActive?.())return;
 const token=++nLiveSeq;
 nLiveReqTokens.set('__barcode__',token);
 nLiveLoadingCode='__barcode__';
 if(N$('nScanResult')){N$('nScanResult').textContent='Checking live price from R-SOFT PC…';N$('nScanResult').className='notice';}
 ctrl.lookupProduct(barcode,'').then(res=>{
  if(nLiveReqTokens.get('__barcode__')!==token)return;
  if(nLiveLoadingCode==='__barcode__')nLiveLoadingCode='';
  if(historyReadonly)return;
  if(!res||res.status==='DUPLICATE_IGNORED'||res.status==='STALE_REJECTED'||res.status==='CANCELLED'||res.status==='DISABLED')return;
  if(res.ok&&res.status==='FOUND'&&res.product){
   const prod=res.product;
   const code=prod.bansalCode9;
   const excelProd=context().master?.products?.[code]||null;
   if(excelProd&&!isNonCoreProduct(excelProd)){
    if(N$('nScanResult')){N$('nScanResult').textContent='WRONG SECTION — CORE PRODUCT. Scan in CORE: '+excelProd.name;N$('nScanResult').className='notice error';}
    return;
   }
   const effSp=prod.effectiveSellingPrice||prod.sellingPrice;
   const initKind=(N$('nDefaultType')?.value==='save'&&prod.mrp)?'save':'final';
   if(!ns.selected[code]){
    ns.selected[code]={
     baseCode:code,
     isVariant:false,
     isManual:false,
     liveOnly:!excelProd,
     name:prod.productName||code,
     size:getLastNonCoreSize()||'1/8',
     copies:1,
     kind:initKind,
     footerKind:initKind,
     image:'',
     fit:'cover',
     opacity:15,
     sp:effSp,
     mrp:prod.mrp||'',
     price1:'',
     price2:'',
     infoPcs:false,pcs:'',infoUnder:false,underSize:'',infoHome:false,homeDims:'',homeUnit:'CM',homeSize:'',infoVolume:false,volumeAmount:'',volumeUnit:'ML',infoWarranty:false,warrantyDuration:'1',warrantyUnit:'YEAR',warrantyText:'',useGujarati:false,gujaratiName:''
    };
   }
   const ch=ns.selected[code];
   ch.liveOnly=!excelProd;
   ch.liveSnapshot=buildNonCoreLiveSnapshot(prod);
   ch.liveError=null;
   ch.mrp=prod.mrp||'';
   ch.sp=effSp;
   if(prod.productName)ch.name=prod.productName;
   selCode=code;
   if(camera){stopNCamera();window.auremPlayScanSuccessSound?.();}
   if(N$('nScanResult')){N$('nScanResult').textContent=`LIVE${ch.liveOnly?' (LIVE-only)':''} — ${ch.name}${prod.mrp?' · MRP ₹'+prod.mrp:''} · SP ₹${effSp}`;N$('nScanResult').className='notice good';}
   saveN().catch(()=>{});
   showSub('scan');
   updateEditor(true);
   renderNonCoreLivePriceBar(code);
   if(camera)setTimeout(()=>N$('nWalkEditCard')?.scrollIntoView({behavior:'smooth',block:'start'}),80);
  }else{
   const errObj={status:res.status,errorCode:res.errorCode||res.status,message:res.message||'',connectionState:res.connectionState||'',atMs:Date.now()};
   if(N$('nScanResult')){N$('nScanResult').textContent=getLiveErrorMessage(errObj);N$('nScanResult').className='notice warn';}
   renderN();
  }
 });
}
function requestNonCoreLiveLookup(code,barcode){
 if(historyReadonly||!code||!ns.selected?.[code]||isManualCode(code,ns.selected[code]))return;
 const ctrl=window.auremLivePrice;
 if(!ctrl?.isLiveActive?.())return;
 const token=++nLiveSeq;
 nLiveReqTokens.set(code,token);
 nLiveLoadingCode=code;
 ns.selected[code].liveError=null;
 renderNonCoreLivePriceBar(code);
 ctrl.lookupProduct(barcode||code,code).then(res=>{
  if(nLiveReqTokens.get(code)!==token)return;
  if(nLiveLoadingCode===code)nLiveLoadingCode='';
  if(historyReadonly||!ns.selected?.[code])return;
  if(!res||res.status==='DUPLICATE_IGNORED'||res.status==='STALE_REJECTED'||res.status==='CANCELLED'||res.status==='DISABLED'){
   renderNonCoreLivePriceBar(code);return;
  }
  const ch=ns.selected[code];
  if(res.ok&&res.status==='FOUND'&&res.product){
   const prod=res.product;
   const effSp=prod.effectiveSellingPrice||prod.sellingPrice;
   ch.liveSnapshot=buildNonCoreLiveSnapshot(prod);
   ch.liveError=null;
   ch.mrp=prod.mrp||'';
   ch.sp=effSp;
   if(prod.productName)ch.name=prod.productName;
   if(selCode===code){
    if(N$('nMRP'))N$('nMRP').value=prod.mrp||'';
    if(N$('nSP'))N$('nSP').value=effSp;
    if(N$('nName')&&document.activeElement!==N$('nName'))N$('nName').value=ch.name;
   }
   if(N$('nScanResult')){N$('nScanResult').textContent=`LIVE — ${ch.name}${prod.mrp?' · MRP ₹'+prod.mrp:''} · SP ₹${effSp}`;N$('nScanResult').className='notice good';}
   saveN().catch(()=>{});
  }else{
   ch.liveSnapshot=null;
   ch.liveError={status:res.status,errorCode:res.errorCode||res.status,message:res.message||'',connectionState:res.connectionState||'',atMs:Date.now()};
   if(N$('nScanResult')){N$('nScanResult').textContent=getLiveErrorMessage(ch.liveError);N$('nScanResult').className='notice warn';}
  }
  renderNonCoreLivePriceBar(code);
 });
}
function selectNonCoreProductByName(code){if(!isReady()||!isNonCoreProduct(product(code)))return;if(ns.walkStatus==='finished')return nNotice('This Non-Core floor walk is finished. Start a new walk to scan again.','warn');if(!ns.selected[code])ns.selected[code]=nDefault(code);selCode=code;N$('nProductSearch').value='';N$('nProductResults').innerHTML='';N$('nScanResult').textContent=`${code} — ${ns.selected[code].name}`;N$('nScanResult').className='notice good';ns.importedAt=context().importedAt;saveN().catch(e=>nToast('Autosave FAILED: '+e.message));showSub('scan');updateEditor(true);requestNonCoreLiveLookup(code,code);}
let nLastScanKey='',nLastScanAt=0;
function scanN(raw,camera=false){
 if(camera)stopNCamera();
 wasCameraScan=!!camera;
 const liveActive=!historyReadonly&&!!window.auremLivePrice?.isLiveActive?.();
 if(!isReady()&&!liveActive)return nNotice('Import current stock data in CORE → Import first.','warn');
 if(ns.walkStatus==='finished')return nNotice('This Non-Core floor walk is finished. Start a new walk to scan again.','warn');
 const text=barcodeText(raw);if(!text)return nToast('Scan a barcode or Bansal CODE.');
 if(camera&&shouldIgnoreDuplicateScan(nLastScanKey,nLastScanAt,text,Date.now(),1200)){N$('nBarcode').value='';return;}
 if(camera){nLastScanKey=text;nLastScanAt=Date.now();}
 const result=isReady()?resolveCode(text,context().master,{}):{status:'NO_EXCEL'};
 N$('nBarcode').value='';
 if(result.status==='MATCH'&&!isNonCoreProduct(result.product)){N$('nScanResult').textContent='WRONG SECTION — CORE PRODUCT. Scan in CORE: '+result.product.name;N$('nScanResult').className='notice error';return;}
 if(result.status==='MATCH'){
  if(camera){stopNCamera();window.auremPlayScanSuccessSound?.();}
  const code=result.code;
  const existingGroup=findGroupVariants(ns.selected,code,nBaseKeyOf);
  if(existingGroup.length>0&&typeof window.auremShowRepeatScanDialog==='function'){
   const baseChoice=nDefault(code);
   const prodName=ns.selected[existingGroup[0][0]]?.name||result.product?.name||code;
   N$('nScanResult').textContent=`ALREADY ADDED — ${prodName}. Choose an action.`;
   N$('nScanResult').className='notice warn';
   window.auremShowRepeatScanDialog({
    mode:'noncore',
    baseCode:code,
    productName:prodName,
    existingEntries:existingGroup,
    defaultSize:baseChoice.size||'1/8',
    validSizes:NSIZE_KEYS,
    candidateSettings:baseChoice,
    onAddBoard:(sz,cp)=>{
     const vk=`${code}__V${Date.now().toString(36)}${Math.random().toString(36).slice(2,5)}`;
     ns.selected[vk]={...baseChoice,baseCode:code,isVariant:true,size:sz,copies:cp};
     saveLastBoardSize(typeof localStorage!=='undefined'?localStorage:null,'noncore',sz,NSIZE_KEYS);
     selCode=existingGroup[0][0];ns.importedAt=context().importedAt;
     saveN().catch(e=>nToast('Autosave FAILED: '+e.message));
     N$('nScanResult').textContent=`Added ${sz} × ${cp} — ${prodName}`;N$('nScanResult').className='notice good';
     showSub('scan');updateEditor(true);
    },
    onAddCopies:(targetKey,cp)=>{
     const cur=ns.selected[targetKey];if(!cur)return;
     cur.copies=Math.min(300,(Number(cur.copies)||1)+cp);
     selCode=existingGroup[0][0];ns.importedAt=context().importedAt;
     saveN().catch(e=>nToast('Autosave FAILED: '+e.message));
     N$('nScanResult').textContent=`Updated copies to ${cur.copies} (${cur.size}) — ${prodName}`;N$('nScanResult').className='notice good';
     showSub('scan');updateEditor(true);
    },
    onEditExisting:targetKey=>{
     selCode=existingGroup[0][0];
     N$('nScanResult').textContent=`${code} — ${prodName}`;N$('nScanResult').className='notice good';
     showSub('scan');updateEditor(true);requestNonCoreLiveLookup(code,text);
     const er=[...(N$('nExtraSizes')?.querySelectorAll('.extra-size-row')||[])].find(el=>el.dataset.nvarKey===targetKey);
     if(er)er.scrollIntoView({behavior:'smooth',block:'center'});else N$('nWalkEditCard')?.scrollIntoView({behavior:'smooth',block:'start'});
    },
    onReplaceExisting:(targetKey,sz,cp)=>{
     const cur=ns.selected[targetKey];if(!cur)return;
     ns.selected[targetKey]={...baseChoice,baseCode:code,isVariant:!!cur.isVariant,size:sz,copies:cp};
     saveLastBoardSize(typeof localStorage!=='undefined'?localStorage:null,'noncore',sz,NSIZE_KEYS);
     selCode=existingGroup[0][0];ns.importedAt=context().importedAt;
     saveN().catch(e=>nToast('Autosave FAILED: '+e.message));
     N$('nScanResult').textContent=`Replaced with ${sz} × ${cp} — ${prodName}`;N$('nScanResult').className='notice good';
     showSub('scan');updateEditor(true);
    },
    onSkip:()=>{N$('nScanResult').textContent=`Skipped repeat scan — ${prodName}`;N$('nScanResult').className='notice';}
   });
   return;
  }
  if(!ns.selected[code])ns.selected[code]=nDefault(code);selCode=code;N$('nScanResult').textContent=`${code} — ${ns.selected[code].name}`;N$('nScanResult').className='notice good';
 }else if(liveActive){
  saveN().catch(e=>nToast('Autosave FAILED: '+e.message));
  requestNonCoreLiveLookupByBarcode(text,camera);
  return;
 }else{
  const a=ns.pending[text]||{count:0,reason:result.status,candidates:result.candidates||[]};a.count++;ns.pending[text]=a;N$('nScanResult').textContent=`${result.status}: ${text}. Not recognized; skipped. Keep scanning.`;N$('nScanResult').className='notice warn';
 }
 ns.importedAt=context().importedAt;saveN().catch(e=>nToast('Autosave FAILED: '+e.message));
 if(result.status==='MATCH'){showSub('scan');updateEditor(true);requestNonCoreLiveLookup(result.code,text);if(camera)setTimeout(()=>N$('nWalkEditCard').scrollIntoView({behavior:'smooth',block:'start'}),80)}else{renderN();}
}
 async function startNOcr(){if(!isReady())return nToast('Import stock first');window.auremScanNumbers?.(digits=>scanN(digits,true))}
 async function startNCamera(){if(!isReady())return nToast('Import reports first');if(window.auremScannerActive?.()){stopNCamera();return}try{await window.auremOpenScanner?.(raw=>scanN(raw,true),'barcode')}catch(e){nToast('Camera unavailable: '+e.message)}}
 function stopNCamera(){window.auremStopScanner?.();if(N$('nScanCamera'))N$('nScanCamera').textContent='Scan'}
 let activeGujaratiReq=null;
 function getGujaratiAuth(){try{const raw=window.AUREMNative?.getSignedInUser?.();if(raw)return JSON.parse(raw);}catch(_){}return {signedIn:false,idToken:''};}
 function refreshGujaratiUi(customMsg=null,tone=''){
  const inp=N$('nGujaratiName'),btn=N$('nGenerateGujarati'),st=N$('nGujaratiStatus');
  const hasVal=!!(inp?.value||'').trim();
  const inFlight=!!(activeGujaratiReq&&activeGujaratiReq.code===selCode);
  if(btn){
   btn.disabled=inFlight;
   btn.textContent=inFlight?'GENERATING…':(hasVal?'REGENERATE SUGGESTION':'GENERATE GUJARATI NAME');
  }
  if(st){
   if(customMsg!==null){
    st.textContent=customMsg;
    st.className='mini gujarati-note'+(tone?' '+tone:'');
   }else if(!inFlight){
    st.textContent=hasVal?'Saved/typed Gujarati name ready.':'Generate online or type/paste Gujarati.';
    st.className='mini gujarati-note';
   }
  }
 }
 async function requestGujaratiSuggestion(force=false){
  const code=selCode,c=ns.selected[code];
  if(!code||!c)return;
  const inp=N$('nGujaratiName');
  const currentTyped=(inp?.value||'').trim();
  if(!force&&currentTyped){
   refreshGujaratiUi('Saved Gujarati name kept. Edit manually or tap Regenerate Suggestion.','good');
   return;
  }
  const englishName=(N$('nName')?.value||c.name||product(code)?.name||'').trim();
  if(!englishName){
   refreshGujaratiUi('Enter an English product name first, then generate Gujarati.','warn');
   return;
  }
  if(typeof navigator!=='undefined'&&navigator.onLine===false){
   refreshGujaratiUi('Auto-suggestion is unavailable offline. Type in Gujarati or copy-paste manually — saved permanently by Bansal CODE.','warn');
   if(force)nToast('Connect to the internet for Gujarati auto-suggestion, or type/paste manually.');
   return;
  }
  const auth=getGujaratiAuth();
  const idToken=auth.idToken||window.AUREMNative?.getGoogleIdToken?.()||'';
  if(!auth.signedIn){
   refreshGujaratiUi('Sign in with Google to generate everyday Gujarati suggestions, or type/paste Gujarati manually.','warn');
   if(force){
    nToast('Sign in with Google to use AI Gujarati suggestions.');
    window.AUREMNative?.requestGoogleSignIn?.();
   }
   return;
  }
  if(!idToken&&!window.AUREMNative?.generateGujaratiName){
   refreshGujaratiUi('Google Sign-In token unavailable in browser fallback. Type or paste Gujarati manually.','warn');
   return;
  }
  const reqId='guj-'+Date.now()+'-'+Math.random().toString(36).slice(2,7);
  if(activeGujaratiReq?.timer)clearTimeout(activeGujaratiReq.timer);
  activeGujaratiReq={id:reqId,code,initialTyped:currentTyped,force,timer:null};
  refreshGujaratiUi('Generating everyday Gujarati suggestion…');
  try{
   let gujaratiName='';
   if(window.AUREMNative?.generateGujaratiName){
    gujaratiName=await new Promise((resolve,reject)=>{
     activeGujaratiReq.resolve=resolve;
     activeGujaratiReq.reject=reject;
     activeGujaratiReq.timer=setTimeout(()=>{
      if(activeGujaratiReq?.id===reqId){
       activeGujaratiReq=null;
       reject(Error('Gujarati suggestion timed out. Tap Generate to retry or type manually.'));
      }
     },30000);
     window.AUREMNative.generateGujaratiName(englishName,idToken,reqId);
    });
   }else{
    const res=await fetch('https://aurem-ai-test.grnpatan8953.workers.dev/translate',{
     method:'POST',
     headers:{'Content-Type':'application/json','Authorization':'Bearer '+idToken},
     body:JSON.stringify({productName:englishName})
    });
    const data=await res.json().catch(()=>({}));
    if(res.status===401)window.AUREMNative?.clearExpiredSession?.();
    if(!res.ok){
     if(res.status===404||String(data.error||'').toLowerCase().includes('prompt')){
      throw Error('Cloudflare Worker /translate endpoint is not deployed yet. Type or paste Gujarati manually.');
     }
     throw Error(data.error||`Translation failed (HTTP ${res.status})`);
    }
    gujaratiName=String(data.gujaratiName||'').trim();
   }
   if(selCode!==code)return;
   if(!gujaratiName)throw Error('No Gujarati suggestion returned. Type or paste manually.');
   const liveVal=(N$('nGujaratiName')?.value||'').trim();
   if(!force&&liveVal){
    refreshGujaratiUi('Existing Gujarati name preserved. Tap Regenerate Suggestion to replace it.','good');
    return;
   }
   if(N$('nGujaratiName'))N$('nGujaratiName').value=gujaratiName;
   if(N$('nUseGujarati'))N$('nUseGujarati').checked=true;
   N$('nGujaratiRow')?.classList.remove('hidden');
   refreshGujaratiUi('Everyday Gujarati suggestion added. Edit if needed, then tap Save.','good');
  }catch(err){
   if(selCode!==code)return;
   refreshGujaratiUi(err.message||'Auto-suggestion unavailable. Type or paste Gujarati manually.','warn');
  }finally{
   if(activeGujaratiReq?.id===reqId){
    if(activeGujaratiReq.timer)clearTimeout(activeGujaratiReq.timer);
    activeGujaratiReq=null;
    if(selCode===code)refreshGujaratiUi(N$('nGujaratiStatus')?.textContent||null,N$('nGujaratiStatus')?.classList.contains('warn')?'warn':N$('nGujaratiStatus')?.classList.contains('good')?'good':'');
   }
  }
 }
 window.onAuremGujaratiGenerated=(requestId,success,gujaratiName,errorMsg)=>{
  const req=activeGujaratiReq;
  if(!req||req.id!==requestId)return;
  if(req.timer)clearTimeout(req.timer);
  activeGujaratiReq=null;
  if(success&&gujaratiName)req.resolve?.(gujaratiName);
  else req.reject?.(Error(errorMsg||'Gujarati suggestion failed. Type or paste manually.'));
 };
 function renderDoormatUnitDropdown(selectedUnit='CM'){
 const sel=N$('nHomeUnit');if(!sel)return;
 const all=[...DOORMAT_DEFAULT_UNITS,...customDoormatUnits];
 const target=normalizeDoormatUnit(selectedUnit)||'CM';
 const list=all.includes(target)?all:[...all,target];
 sel.innerHTML=list.map(u=>`<option value="${ne(u)}">${ne(u)}</option>`).join('')+'<option value="__ADD_NEW__">Add New Unit</option>';
 sel.value=target;
 }
 function syncDoormatPreview(){
 const dims=(N$('nHomeDims')?.value||'').trim(),unitSel=N$('nHomeUnit')?.value||'CM';
 const unit=unitSel==='__ADD_NEW__'?'':unitSel;
 const formatted=dims?formatDoormatSize(dims,unit):'';
 if(N$('nHomeSize'))N$('nHomeSize').value=formatted;
 if(N$('nHomePreview'))N$('nHomePreview').textContent=formatted?`Preview: (SIZE:-${formatted})`:'';
 }
 function renderVolumeUnitDropdown(selectedUnit='ML'){
 const sel=N$('nVolumeUnit');if(!sel)return;
 const all=[...VOLUME_DEFAULT_UNITS,...customVolumeUnits];
 const target=normalizeVolumeUnit(selectedUnit)||'ML';
 const list=all.includes(target)?all:[...all,target];
 sel.innerHTML=list.map(u=>`<option value="${ne(u)}">${ne(u)}</option>`).join('')+'<option value="__ADD_NEW__">Add New Unit</option>';
 sel.value=target;
 }
 function syncVolumePreview(){
 const amtRaw=(N$('nVolumeAmount')?.value||'').trim(),unitSel=N$('nVolumeUnit')?.value||'ML';
 const unit=unitSel==='__ADD_NEW__'?'':unitSel;
 const formatted=amtRaw&&unit?formatVolumeTag(amtRaw,unit):'';
 if(N$('nVolumePreview'))N$('nVolumePreview').textContent=formatted?`Preview: (${formatted})`:'';
 }
 function startNewManualBoard(targetSub=null){
  if(historyReadonly)return nToast('Archived walks are read-only.');
  if(ns.walkStatus==='finished')return nNotice('This Non-Core floor walk is finished. Start a new walk to add boards.','warn');
  const key=newManualKey();
  ns.selected[key]=nDefault(key,{isManual:true,kind:N$('nDefaultType')?.value||'final'});
  selCode=key;
  if(targetSub)showSub(targetSub);
  updateEditor(true);
  renderN();
  N$('nEditor')?.scrollIntoView({behavior:'smooth',block:'start'});
  setTimeout(()=>N$('nName')?.focus(),50);
  nToast('New manual board opened (no barcode needed). Enter name & selling price.');
 }
 function syncDualPriceUi(){
  const isDual=!!N$('nDualPrice')?.checked;
  N$('nDualSecondWrap')?.classList.toggle('hidden',!isDual);
 }
 function nExtraSizeRowHtml(k,v){
  const sizeVal=nSizes[v?.size]?v.size:'1/4';
  const copiesVal=Math.max(1,Math.min(300,Number(v?.copies)||1));
  return `<div class="extra-size-row" data-nvar-key="${ne(k||'')}"><select data-nextra-size aria-label="Additional board size">${NSIZE_KEYS.map(s=>`<option value="${s}"${s===sizeVal?' selected':''}>${s}</option>`).join('')}</select><input type="number" min="1" max="300" step="1" data-nextra-copies value="${copiesVal}" aria-label="Copies"><button type="button" class="action ghost compact-action" data-nextra-remove aria-label="Remove extra size">✕</button></div>`;
 }
 function renderNExtraSizes(groupEntries){
  const box=N$('nExtraSizes');if(!box)return;
  box.innerHTML=groupEntries.slice(1).map(([k,v])=>nExtraSizeRowHtml(k,v)).join('');
  updateNExtraSizesSummary();
 }
 function renderNEditorQuickSearch(inputId,resultsId){
  const q=(N$(inputId)?.value||'').trim().toLocaleLowerCase(),root=N$(resultsId);
  if(!root)return;
  if(!q){root.innerHTML='';return;}
  const queued=[];const seenGroups=new Set();
  for(const [k,c] of Object.entries(ns.selected||{})){
   const g=nBaseKeyOf(k,c);if(seenGroups.has(g))continue;
   const p=product(k);
   const hay=[g,k,c.name,p?.name].filter(Boolean).join(' ').toLocaleLowerCase();
   if(hay.includes(q)){seenGroups.add(g);queued.push({key:k,group:g,name:c.name||p?.name||g,manual:isManualCode(k,c)});}
  }
  const stockMatches=isReady()?Object.keys(context().master.products).filter(code=>{
   if(seenGroups.has(code))return false;
   const p=context().master.products[code];
   return isNonCoreProduct(p)&&productMatches(context().master,code,q,[verifiedName(code,p.name)]);
  }).slice(0,15):[];
  const parts=[
   ...queued.slice(0,15).map(it=>`<button type="button" class="product-search-result" role="option" data-n-eq="${ne(it.key)}"><strong>${ne(it.name)}</strong><span>${it.manual?'Manual NON-CORE':'Bansal CODE '+ne(it.group)} · Already added (Open editor)</span></button>`),
   ...stockMatches.map(code=>{const p=context().master.products[code];return `<button type="button" class="product-search-result" role="option" data-n-product="${ne(code)}"><strong>${ne(verifiedName(code,p.name))}</strong><span>Bansal CODE ${ne(code)} · Add from stock</span></button>`;})
  ];
  root.innerHTML=parts.length?parts.join(''):'<p class="quiet">No matching NON-CORE boards or stock items.</p>';
 }
 function updateEditor(force=false){const rawCode=selCode,rawC=ns.selected[rawCode],ed=N$('nEditor');if(!ed)return;ed.classList.toggle('hidden',!rawC);if(!rawC){editorRenderedCode=null;if(N$('nWalkChosen'))N$('nWalkChosen').textContent='Scan a product or tap + Quick Manual';return}const baseCode=nBaseKeyOf(rawCode,rawC);if(rawCode!==baseCode&&ns.selected[baseCode]&&rawC.isVariant){selCode=baseCode;}const code=selCode,c=ns.selected[code];const manual=isManualCode(code,c);const liveOnlyItem=!!(c?.liveOnly&&c?.liveSnapshot?.verified);const groupEntries=nGroupEntries(baseCode);const switchedProduct=editorRenderedCode!==code;if(switchedProduct&&activeGujaratiReq){if(activeGujaratiReq.timer)clearTimeout(activeGujaratiReq.timer);activeGujaratiReq=null;}if(N$('nWalkChosen'))N$('nWalkChosen').textContent=manual?`Manual Board — ${c.name||'NEW ITEM'}`:'Bansal CODE '+baseCode+' — '+c.name;N$('nProductTitle').textContent=manual?`Manual NON-CORE Board (No Barcode)${c.name?' · '+c.name:''}`:`${product(code)?.name||c.name} · Bansal CODE ${baseCode}${liveOnlyItem?' (LIVE-only)':''}`;const stockProd=manual?null:product(code);if(N$('nStockPriceSummary')){if(manual){N$('nStockPriceSummary').innerHTML='<span>Manual Board</span><strong>Enter price in Additional Product Information</strong>';}else if(liveOnlyItem&&!context().master?.products?.[baseCode]){const mrpTxt=c.liveSnapshot?.mrp?`₹${ne(c.liveSnapshot.mrp)}`:'—';const spTxt=(c.liveSnapshot?.effectiveSellingPrice||c.liveSnapshot?.sellingPrice)?`₹${ne(c.liveSnapshot.effectiveSellingPrice||c.liveSnapshot.sellingPrice)}`:'—';N$('nStockPriceSummary').innerHTML=`<span>LIVE-only (not in Excel) MRP: <strong>${mrpTxt}</strong></span><span>LIVE SP: <strong>${spTxt}</strong></span>`;}else{const mrpTxt=stockProd?.mrp!==''&&stockProd?.mrp!==undefined?`₹${ne(stockProd.mrp)}`:'—';const spTxt=stockProd?.retail!==''&&stockProd?.retail!==undefined?`₹${ne(stockProd.retail)}`:'—';N$('nStockPriceSummary').innerHTML=`<span>Stock Report MRP: <strong>${mrpTxt}</strong></span><span>Stock Report SP: <strong>${spTxt}</strong></span>`;}}if(force||switchedProduct||document.activeElement!==N$('nName'))N$('nName').value=c.name;if(force||switchedProduct||document.activeElement!==N$('nGujaratiName')){if(N$('nGujaratiName'))N$('nGujaratiName').value=c.gujaratiName||'';}editorRenderedCode=code;if(N$('nUseGujarati'))N$('nUseGujarati').checked=!!c.useGujarati;N$('nGujaratiRow')?.classList.toggle('hidden',!c.useGujarati);refreshGujaratiUi();const isDual=(c.kind==='dual');if(N$('nDualPrice'))N$('nDualPrice').checked=isDual;N$('nKind').value=(isDual?(c.footerKind==='save'?'save':'final'):(c.kind==='save'?'save':'final'));N$('nSize').value=c.size;N$('nCopies').value=c.copies;N$('nSP').value=(c.sp!==''&&c.sp!==undefined)?c.sp:(isDual&&(c.price1||'')?c.price1:'');N$('nMRP').value=c.mrp??'';if(N$('nPrice2'))N$('nPrice2').value=c.price2??'';syncDualPriceUi();if(force||switchedProduct)renderNExtraSizes(groupEntries);else updateNExtraSizesSummary();if(switchedProduct&&N$('nAdditionalInfo'))N$('nAdditionalInfo').open=false;if(N$('nSP'))N$('nSP').placeholder=manual?'Required Selling Price ₹':'Latest REG-STAT';if(N$('nMRP'))N$('nMRP').placeholder=manual?'Optional MRP (blank = Final)':'Latest REG-STAT';N$('nFit').value=c.fit||'cover';N$('nOpacity').value=c.opacity??15;N$('nOpacityLabel').textContent=(c.opacity??15)+'%';N$('nInfoPcs').checked=!!c.infoPcs;N$('nInfoUnder').checked=!!c.infoUnder;N$('nInfoHome').checked=!!c.infoHome;N$('nPcs').value=c.pcs||'';N$('nUnderSize').value=c.underSize||'';
 const parsedHome=parseDoormatSize(c.homeSize||'',customDoormatUnits,c.homeDims||'',c.homeUnit||'');
 if(parsedHome.discoveredUnit&&!customDoormatUnits.includes(parsedHome.discoveredUnit)){customDoormatUnits=[...customDoormatUnits,parsedHome.discoveredUnit];saveCustomDoormatUnit(parsedHome.discoveredUnit,openNonCoreDb).catch(()=>{});}
 renderDoormatUnitDropdown(parsedHome.unit||'CM');
 if(force||switchedProduct||document.activeElement!==N$('nHomeDims')){if(N$('nHomeDims'))N$('nHomeDims').value=parsedHome.dims||'';}
 N$('nHomeNewUnitRow')?.classList.add('hidden');
 syncDoormatPreview();
 if(parsedHome.unparsed&&parsedHome.legacyRaw&&N$('nHomePreview')){N$('nHomePreview').textContent=`Legacy: (SIZE:-${formatDoormatSize(parsedHome.legacyRaw,'')}) · Pick unit`;}
 if(N$('nInfoVolume'))N$('nInfoVolume').checked=!!c.infoVolume;
 const volUnitNorm=normalizeVolumeUnit(c.volumeUnit||'ML')||'ML';
 if(c.volumeUnit&&!VOLUME_DEFAULT_UNITS.includes(volUnitNorm)&&!customVolumeUnits.includes(volUnitNorm)){customVolumeUnits=[...customVolumeUnits,volUnitNorm];saveCustomVolumeUnit(volUnitNorm,openNonCoreDb).catch(()=>{});}
 renderVolumeUnitDropdown(volUnitNorm);
 if(force||switchedProduct||document.activeElement!==N$('nVolumeAmount')){if(N$('nVolumeAmount'))N$('nVolumeAmount').value=c.volumeAmount||'';}
 N$('nVolumeNewUnitRow')?.classList.add('hidden');
 syncVolumePreview();
 N$('nInfoWarranty').checked=!!c.infoWarranty;N$('nWarrantyDuration').value=c.warrantyDuration||'1';N$('nWarrantyUnit').value=c.warrantyUnit||'YEAR';N$('nImage').value='';if(switchedProduct&&N$('nBgDetails'))N$('nBgDetails').open=false;N$('nBgAddedBadge')?.classList.toggle('hidden',!c.image);if(N$('nEditMsg')){N$('nEditMsg').classList.toggle('hidden',!c.image);N$('nEditMsg').textContent=c.image?'Background image saved.':'';}renderNonCoreLivePriceBar(code);}
 function buildCurrentPages(){const out=[];for(const color of ['WHITE','YELLOW']){if(ns.paper!=='ALL'&&ns.paper!==color)continue;const items=latestItems(true).filter(it=>{const fk=nBaseKeyOf(it.product.code,it.choice);return (!it.choice?.isManual&&focus().has(fk)?'YELLOW':'WHITE')===color;});if(items.length)for(const page of nPages(items,ns.layout))out.push({...page,paper:color});}return out;}
 function showPreview(){const guard=requiredValidation();const {incompleteManualCodes}=partitionNonCoreWalk();updateNonCoreUnfinishedUi(incompleteManualCodes);const skippedMsg=formatIncompleteManualWarning(incompleteManualCodes.length);try{currentPages=buildCurrentPages()}catch(e){currentPages=[];N$('nPrintGuard').textContent=e.message;N$('nPrintGuard').className='notice error'}
 const n=currentPages.length;ns.page=Math.max(0,Math.min(ns.page,n-1));N$('nPageStatus').textContent=n?`${ns.page+1} / ${n}`:'0 / 0';N$('nPrev').disabled=ns.page===0;N$('nNext').disabled=ns.page>=n-1;N$('nPreview').innerHTML=n?nPageSvg(currentPages[ns.page],context().nonCoreFocus||[],{showSafeGuide:true,interactive:true}):'<p class="quiet">No completed boards in this paper group.</p>';N$('nPageCaption').textContent=n?`${currentPages[ns.page].paper} paper · ${currentPages[ns.page].items.length} boards · ${currentPages[ns.page].size||'mixed sizes'} · sheet ${ns.page+1} · Tap a board to edit`:'Choose WHITE/YELLOW paper filter.';
 N$('nPrintGuard').className='notice compact-pill '+(guard?'warn':(skippedMsg?'warn':'good'));N$('nPrintGuard').textContent=guard||(skippedMsg?`Ready · ${skippedMsg}`:'Ready · check WHITE / YELLOW');N$('nPrint').disabled=N$('nPDF').disabled=!!guard||!n;if(N$('nShareWhatsApp'))N$('nShareWhatsApp').disabled=!!guard||!n;
 }
 function showRound(){N$('nRoundRows').innerHTML=(ns.roundRows||[]).map((x,i)=>`<div class="recent-item"><strong>₹${ne(nmoney(x.price))} × ${x.count} board(s)</strong><button data-round-remove="${i}" type="button">Remove</button></div>`).join('');const count=ns.roundPrices.length,total=Math.max(1,Math.ceil(count/15));ns.roundPage=Math.max(0,Math.min(ns.roundPage,total-1));N$('nRoundPreview').innerHTML=roundArt(ns.roundPrices,ns.roundPage*15);N$('nRoundPos').textContent=`${ns.roundPage+1} / ${total}`;N$('nRoundPrev').disabled=ns.roundPage===0;N$('nRoundNext').disabled=ns.roundPage>=total-1;N$('nRoundMsg').textContent=count?`${count} round boards · ${total} A4 page(s)`:'Ready';}
 async function archiveNWalk(status='completed'){const allEntries=Object.entries(ns.selected||{});const scopedEntries=status==='completed'?partitionNonCoreWalk().completedEntries:allEntries;const codes=scopedEntries.map(([k])=>k);if(!codes.length)throw Error('There are no completed products to archive.');const products=Object.fromEntries(codes.map(code=>[code,product(code)]).filter(([,p])=>!!p)),selected=Object.fromEntries(scopedEntries.map(([k,ch])=>[k,structuredClone(ch)])),at=new Date(),totalCopies=Object.values(selected).reduce((n,x)=>n+(Number(x.copies)||1),0);return window.auremPersistWalkArchive({kind:'NONCORE',status,sessionId:ns.sessionId,completedAt:status==='completed'?at.toISOString():null,localDateTime:at.toLocaleString('en-IN'),productCount:codes.length,totalCopies,selected,master:{products,lookups:{},productCount:codes.length},nonCoreFocus:[...(context().nonCoreFocus||[])],focus:[...(context().focus||[])],permanent:[...(context().permanent||[])],paperSelection:ns.paper||'ALL',printMode:ns.layout||'standard',pending:structuredClone(ns.pending||{}),roundRows:structuredClone(ns.roundRows||[]),roundPrices:structuredClone(ns.roundPrices||[]),roundCount:ns.roundCount,replica:ns.replica,bannerText:ns.bannerText,bannerImage:ns.bannerImage})}
 function syncHistoryControlsUi(){
  h.querySelectorAll('input[name=nHistPriceMode]').forEach(x=>x.checked=x.value===historyPriceMode);
  const note=N$('nHistPriceNote');
  if(note){
   if(historyPriceMode==='latest'){
    const entries=Object.entries(ns.selected||{});
    const missingCount=entries.filter(([code,c])=>!isManualCode(code,c)&&!context().master?.products?.[code]).length;
    const manualCount=entries.filter(([code,c])=>isManualCode(code,c)).length;
    note.textContent=missingCount||manualCount?`Refreshed from latest REG-STAT (${missingCount} missing / ${manualCount} manual kept on snapshot prices; archive unchanged).`:'Refreshed with latest REG-STAT prices (saved walk snapshot unchanged).';
   }else{
    note.textContent='Showing exact saved snapshot prices (REG-STAT unchanged).';
   }
  }
 }
 function buildUpdatedNonCoreHistoryRecord(){
  const baseRec=historySnapshotRecord||{};
  const codes=Object.keys(ns.selected||{});
  const products=Object.fromEntries(codes.map(code=>[code,product(code)]).filter(([,p])=>!!p));
  const selected=structuredClone(ns.selected||{});
  const totalCopies=Object.values(selected).reduce((n,x)=>n+(Number(x.copies)||1),0);
  return {
   ...structuredClone(baseRec),
   kind:'NONCORE',
   status:baseRec.status||'completed',
   sessionId:baseRec.sessionId||ns.sessionId,
   productCount:codes.length,
   totalCopies,
   selected,
   master:{...(baseRec.master||{}),products,lookups:{},productCount:codes.length},
   nonCoreFocus:[...(context().nonCoreFocus||baseRec.nonCoreFocus||[])],
   focus:[...(context().focus||baseRec.focus||[])],
   permanent:[...(context().permanent||baseRec.permanent||[])],
   paperSelection:ns.paper||'ALL',
   printMode:ns.layout||'standard',
   pending:structuredClone(ns.pending||{}),
   roundRows:structuredClone(ns.roundRows||[]),
   roundPrices:structuredClone(ns.roundPrices||[]),
   roundCount:ns.roundCount,
   replica:ns.replica,
   bannerText:ns.bannerText,
   bannerImage:ns.bannerImage,
   _historyIdx:historyRecordIndex
  };
 }
 window.auremOpenNonCoreHistory=(record,index=-1)=>{
  savedNsForHistory=structuredClone(ns);
  historyReadonly=true;
  historySnapshotRecord=record;
  historyRecordIndex=Number.isInteger(index)?index:-1;
  historyPriceMode='snapshot';
  nBoardsListOpen=false;
  nBulkEditOpen=false;
  nBulkUndoSnapshot=null;
  const normalizedSelected={};
  for(const [code,rawChoice]of Object.entries(record?.selected||{})){
   const baseCode=nBaseKeyOf(code,rawChoice);
   const snapProd=record?.master?.products?.[baseCode]||record?.master?.products?.[code];
   const manual=isManualCode(baseCode,rawChoice);
   const kind=rawChoice?.kind==='dual'?'dual':(rawChoice?.kind==='save'?'save':'final');
   const footerKind=rawChoice?.footerKind==='save'?'save':(kind==='save'?'save':'final');
   normalizedSelected[code]={
    ...rawChoice,
    baseCode,
    isVariant:!!rawChoice?.isVariant,
    isManual:manual,
    name:String(rawChoice?.name||snapProd?.name||'SAVED BOARD').trim(),
    size:nSizes[rawChoice?.size]?rawChoice.size:'1/8',
    copies:Math.max(1,Math.min(300,Number(rawChoice?.copies)||1)),
    kind,
    footerKind,
    sp:rawChoice?.sp??(snapProd?.retail??''),
    mrp:rawChoice?.mrp??(snapProd?.mrp??''),
    price1:rawChoice?.price1??'',
    price2:rawChoice?.price2??''
   };
  }
  ns={...emptyN(),selected:normalizedSelected,sessionId:record.sessionId,walkStatus:'finished',paper:record.paperSelection||'ALL',layout:record.printMode||'standard',roundRows:record.roundRows||[],roundPrices:record.roundPrices||[],roundCount:record.roundCount||15,replica:record.replica||null,bannerText:record.bannerText||'',bannerImage:record.bannerImage||''};
  historySelectedCodes.clear();
  for(const code of Object.keys(ns.selected))historySelectedCodes.add(code);
  selCode=null;
  showSub('boards');
  N$('nHistoryToolbar')?.classList.remove('hidden');
  if(N$('nHistoryLabel'))N$('nHistoryLabel').textContent=`Saved walk${record.localDateTime?' · '+record.localDateTime:''}`;
  syncHistoryControlsUi();
  renderN();
 };
 window.auremRestoreNonCoreHistory=()=>{
  if(savedNsForHistory)ns=savedNsForHistory;
  savedNsForHistory=null;
  historyReadonly=false;
  historySnapshotRecord=null;
  historyRecordIndex=-1;
  historyPriceMode='snapshot';
  nBoardsListOpen=false;
  nBulkEditOpen=false;
  nBulkUndoSnapshot=null;
  historySelectedCodes.clear();
  N$('nHistoryToolbar')?.classList.add('hidden');
  renderN();
 };
 function renderNonCorePrintHistory(){const dateVal=document.getElementById('historyDateFilter')?.value||'';const toLocalIso=ts=>{if(!ts)return'';const d=new Date(ts);if(Number.isNaN(d.getTime()))return'';return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};const rows=history.map((job,i)=>({job,i})).filter(({job})=>!dateVal||toLocalIso(job.at)===dateVal);if(N$('nHistoryCount'))N$('nHistoryCount').textContent=(dateVal?`${rows.length}/${history.length}`:history.length)+' jobs';if(N$('nHistory'))N$('nHistory').innerHTML=rows.length?rows.map(({job,i})=>`<div class="history-item compact-history-job"><div><strong>${ne(new Date(job.at).toLocaleString('en-IN'))}</strong><div class="subline">${ne(job.paper)} · ${job.boards.length} unique products · ${job.pages} page(s)</div></div><button data-nhistory="${i}">Restore</button></div>`).join(''):'<p class="quiet">No Non-Core print history matches.</p>';}
 function renderCompactBoardRow(code,c,isScanList){
  const baseCode=nBaseKeyOf(code,c);
  const manual=isManualCode(baseCode,c);
  const incomplete=manual&&isNonCoreManualIncomplete(code,c).incomplete;
  const p=product(code);
  const effChoice=historyReadonly?effectiveHistoryChoice(code,c):c;
  const spVal=effChoice.sp===''?(p?.retail??''):effChoice.sp;
  const mrpVal=effChoice.mrp===''?(p?.mrp??''):effChoice.mrp;
  const isExp=(isScanList?expandedScanCodes:expandedBoardCodes).has(code);
  const paperTag=!manual&&focus().has(baseCode)?'★ YELLOW':'WHITE';
  const codeTag=manual?'MANUAL (NO CODE)':ne(baseCode);
  const grpCount=nGroupEntries(baseCode).length;
  const grpTag=grpCount>1&&!c.isVariant?` · ${grpCount} sizes`:'';
  const dualP1=(effChoice.sp!==''&&effChoice.sp!==undefined)?effChoice.sp:(p?.retail||effChoice.price1||'');
  const priceBits=effChoice.kind==='dual'
   ?[dualP1?`SP ₹${ne(dualP1)}`:'',effChoice.price2?`SP2 ₹${ne(effChoice.price2)}`:'','DUAL',effChoice.footerKind==='save'?'MRP/SAVE':'FINAL ONLY']
   :[mrpVal!==''&&mrpVal!==undefined?`MRP ₹${ne(mrpVal)}`:'',spVal!==''&&spVal!==undefined?`SP ₹${ne(spVal)}`:'',effChoice.kind==='save'?'MRP/SAVE':'FINAL ONLY'];
  const metaBits=[codeTag,...priceBits,`${ne(effChoice.size)} × ${effChoice.copies}`,paperTag].filter(Boolean).join(' · ');
  const badgeHtml=incomplete?'<span class="manual-badge">INCOMPLETE</span>':(manual?'<span class="manual-badge">MANUAL</span>':'');
  if(isScanList){
   return `<div class="board-item compact-item${isExp?' is-expanded':''}"><div class="compact-row-head"><button type="button" class="compact-row-toggle" data-ntoggle-scan="${ne(code)}" aria-expanded="${isExp?'true':'false'}"><span class="compact-row-title">${ne(c.name||(manual?'UNFINISHED MANUAL':'UNTITLED BOARD'))}</span><span class="compact-row-size">${ne(effChoice.size)}×${effChoice.copies}${grpTag}</span>${badgeHtml}<span class="compact-row-chevron">${isExp?'▴':'▾'}</span></button></div>${isExp?`<div class="compact-row-details"><div class="subline">${metaBits}</div><div class="board-actions"><button data-nedit="${ne(code)}">Edit</button><button data-npreview="${ne(code)}">Preview</button><button data-ndelete="${ne(code)}">Remove</button></div></div>`:''}</div>`;
  }
  const checked=activeNSelectionSet().has(code);
  const histControls=`<div class="hist-row-inline"><label class="hist-check-label"><input type="checkbox" data-nboard-check="${ne(code)}" ${checked?'checked':''} aria-label="Include ${ne(c.name||'board')}"></label>${historyReadonly?`<input type="number" class="hist-copies-input" min="1" max="300" step="1" data-nboard-copies="${ne(code)}" value="${ne(String(c.copies||1))}" aria-label="Copies">`:''}</div>`;
  return `<div class="board-item compact-item${isExp?' is-expanded':''}"><div class="compact-row-head">${histControls}<button type="button" class="compact-row-toggle" data-ntoggle-board="${ne(code)}" aria-expanded="${isExp?'true':'false'}"><span class="compact-row-title">${ne(c.name||(manual?'UNFINISHED MANUAL':'UNTITLED BOARD'))}</span><span class="compact-row-size">${ne(effChoice.size)}×${effChoice.copies}${grpTag}</span>${badgeHtml}<span class="compact-row-chevron">${isExp?'▴':'▾'}</span></button></div>${isExp?`<div class="compact-row-details"><div class="subline">${metaBits}</div><div class="board-actions"><button data-nedit="${ne(code)}">Edit</button><button data-npreview="${ne(code)}">Preview</button><button data-ndelete="${ne(code)}">Remove</button></div></div>`:''}</div>`;
 }
 function renderN(){if(!readyDone)return;syncNBoardSelections();const selSet=activeNSelectionSet();placeEditor();h.querySelectorAll('input[name=nPaper]').forEach(x=>x.checked=x.value===ns.paper);h.querySelectorAll('input[name=nLayout]').forEach(x=>x.checked=x.value===ns.layout);N$('nHistoryToolbar')?.classList.toggle('hidden',!historyReadonly);if(historyReadonly)syncHistoryControlsUi();for(const id of ['nClearWalk','nFreshWalk','nSaveWalk','nFinishWalk','nNewManualScan','nNewManualBoards'])if(N$(id))N$(id).hidden=historyReadonly;N$('nWalkEditCard')?.classList.toggle('hidden',historyReadonly);const contextReady=isReady();const c=Object.keys(ns.selected),pend=Object.keys(ns.pending);const hasManual=c.some(code=>isManualCode(code,ns.selected[code]));if(N$('nNotice')){N$('nNotice').textContent=historyReadonly?'Saved Walk View':(contextReady?'REG-STAT Ready':(hasManual?'Manual Mode (No REG-STAT)':'Offline · Quick Manual Ready'));N$('nNotice').className='notice compact-pill '+(contextReady||hasManual?'good':'warn');}N$('nScannedCount').textContent=c.length;N$('nUnknownCount').textContent=pend.length;N$('nFocusCount').textContent=c.filter(code=>!isManualCode(code,ns.selected[code])&&focus().has(nBaseKeyOf(code,ns.selected[code]))).length;
 if(N$('nScanListCount'))N$('nScanListCount').textContent=String(c.length);
 if(N$('nRecentRemoveAll'))N$('nRecentRemoveAll').disabled=!c.length;
 if(N$('nScanListChevron'))N$('nScanListChevron').textContent=nScanListOpen?'▴':'▾';
 N$('nScanListToggle')?.setAttribute('aria-expanded',nScanListOpen?'true':'false');
 N$('nScanList')?.classList.toggle('hidden',!nScanListOpen);
 N$('nScanList').innerHTML=c.length?c.map(code=>renderCompactBoardRow(code,ns.selected[code],true)).join(''):'<p class="quiet">No Non-Core boards yet.</p>';
 N$('nPending').innerHTML=pend.length?pend.map(code=>`<div class="pending-item"><strong>${ne(code)}</strong><div class="subline">${ne(ns.pending[code].reason||'Unknown')} · ${ns.pending[code].count} scan(s)</div><div class="resolve-row"><input data-nresolve="${ne(code)}" placeholder="Correct permanent Bansal CODE"/><button data-napply="${ne(code)}">Resolve</button></div></div>`).join(''):'<p class="quiet">No pending unknowns.</p>';
 const nq=(N$('nPrepBoardSearch')?.value||'').trim().toLowerCase();
 const filteredBoardCodes=c.filter(code=>{
  if(!nq)return true;
  const ch=ns.selected[code],baseCode=nBaseKeyOf(code,ch);
  if(isManualCode(baseCode,ch)){
   return (ch.name||'').toLowerCase().includes(nq)||'manual'.includes(nq);
  }
  return productMatches(context().master||{products:{},lookups:{}},baseCode,nq,[ch.name,verifiedName(baseCode,product(code)?.name)]);
 });
 const selectedCount=c.filter(code=>selSet.has(code)).length;
 if(N$('nBoardsSelSummary'))N$('nBoardsSelSummary').textContent=`${selectedCount} / ${c.length} selected`;
 if(N$('nBoardsCountTag'))N$('nBoardsCountTag').textContent=String(c.length);
 if(N$('nBoardsSelectToggle')){
  N$('nBoardsSelectToggle').disabled=!c.length;
  N$('nBoardsSelectToggle').textContent=(c.length&&selectedCount===c.length)?'Deselect All':'Select All';
 }
 const shouldShowDrawer=nBoardsListOpen||Boolean(nq);
 N$('nBoardsDrawer')?.classList.toggle('hidden',!shouldShowDrawer);
 if(N$('nBoardsToggleBtn')){
  N$('nBoardsToggleBtn').textContent=shouldShowDrawer?`Hide All (${c.length})`:`View All (${c.length})`;
  N$('nBoardsToggleBtn').setAttribute('aria-expanded',shouldShowDrawer?'true':'false');
 }
 if(N$('nBoardsRemoveAll'))N$('nBoardsRemoveAll').disabled=!c.length;
 if(N$('nBulkEditToggle')){
  N$('nBulkEditToggle').disabled=!c.length;
  N$('nBulkEditToggle').setAttribute('aria-expanded',(nBulkEditOpen&&c.length>0)?'true':'false');
 }
 if(N$('nBulkEditPanel'))N$('nBulkEditPanel').classList.toggle('hidden',!(nBulkEditOpen&&c.length>0));
 if(N$('nBulkUndoBtn')){
  const canUndo=Array.isArray(nBulkUndoSnapshot)&&nBulkUndoSnapshot.length>0&&c.length>0;
  N$('nBulkUndoBtn').classList.toggle('hidden',!canUndo);
  N$('nBulkUndoBtn').disabled=!canUndo;
 }
 N$('nChoose').innerHTML='<option value="">Select a product</option>'+c.filter((code,idx,arr)=>{const bc=nBaseKeyOf(code,ns.selected[code]);return arr.findIndex(x=>nBaseKeyOf(x,ns.selected[x])===bc)===idx;}).map(code=>{const ch=ns.selected[code],bc=nBaseKeyOf(code,ch),prim=nGroupEntries(bc)[0]?.[0]||code;return `<option value="${ne(prim)}">${ne(ch.name||'NEW MANUAL')} — ${isManualCode(bc,ch)?'MANUAL':ne(bc)}</option>`;}).join('');if(selCode&&!ns.selected[selCode])selCode=null;N$('nChoose').value=selCode?(nGroupEntries(nBaseKeyOf(selCode,ns.selected[selCode]))[0]?.[0]||selCode):'';updateEditor();
 N$('nBoardList').innerHTML=filteredBoardCodes.length?filteredBoardCodes.map(code=>renderCompactBoardRow(code,ns.selected[code],false)).join(''):'<p class="quiet">No Non-Core boards match.</p>';
 renderNonCorePrintHistory();
 N$('nAllFocus').disabled=!contextReady||!context().nonCoreFocus?.length||historyReadonly;N$('nSaveWalk').disabled=(!contextReady&&!c.length)||historyReadonly;
 showPreview();}
 async function applyAllFocus(){if(!isReady())return nToast('Import reports first');for(const code of context().nonCoreFocus||[]){if(!product(code)||!isNonCoreProduct(product(code)))continue;if(!ns.selected[code])ns.selected[code]=nDefault(code);}ns.importedAt=context().importedAt;await saveN();renderN();if(N$('nFocusInfo')){N$('nFocusInfo').textContent='Focus = YELLOW · Others = WHITE';N$('nFocusInfo').className='notice compact-pill good';}nToast('NON-CORE Focus boards added. Review before printing.');showSub('boards')}
 async function nSaveEditor(){const c=ns.selected[selCode];if(!c)return;const baseCode=nBaseKeyOf(selCode,c);const manual=isManualCode(baseCode,c);const name=N$('nName').value.trim().replace(/\s+/g,' ').toUpperCase();if(!name)return nToast('Enter a product name');const failAdditional=(elId,msg)=>{if(N$('nAdditionalInfo'))N$('nAdditionalInfo').open=true;if(elId&&N$(elId))setTimeout(()=>N$(elId)?.focus(),20);return nToast(msg);};const useGujarati=!!N$('nUseGujarati')?.checked;const typedGuj=(N$('nGujaratiName')?.value||'').trim().replace(/\s+/g,' ').slice(0,120);if(useGujarati&&!typedGuj)return failAdditional('nGujaratiName','Enter or paste the Gujarati product name, or turn off the toggle.');const gujaratiName=typedGuj||String(c.gujaratiName||'');const copies=Number(N$('nCopies').value);if(!Number.isInteger(copies)||copies<1||copies>300)return nToast('Copies must be from 1 to 300');
 const dualChecked=!!N$('nDualPrice')?.checked;
 const rawKind=N$('nKind').value==='save'?'save':'final';
 let footerKind=rawKind;
 let nextKind=dualChecked?'dual':rawKind;
 let sp=N$('nSP').value.trim(),mrp=N$('nMRP').value.trim(),price2=N$('nPrice2')?.value.trim()||'';
 const stockSp=cleanNumVal(product(selCode)?.retail);
 const effSp=sp!==''?cleanNumVal(sp):((Number.isFinite(stockSp)&&stockSp>0)?stockSp:cleanNumVal(c.price1));
 const effMrp=mrp!==''?cleanNumVal(mrp):cleanNumVal(product(selCode)?.mrp);
 if(sp&&(!Number.isFinite(cleanNumVal(sp))||cleanNumVal(sp)<=0))return failAdditional('nSP','Enter a valid selling price');
 if(mrp&&(!Number.isFinite(cleanNumVal(mrp))||cleanNumVal(mrp)<=0))return failAdditional('nMRP','Enter a valid MRP');
 if(manual&&(!sp||!(cleanNumVal(sp)>0)))return failAdditional('nSP','Enter a Primary SP for this manual board.');
 if(dualChecked){
  const p2=cleanNumVal(price2);
  if(!(Number.isFinite(effSp)&&effSp>0))return failAdditional('nSP','Enter a valid Primary SP for Dual Price Board.');
  if(!(Number.isFinite(p2)&&p2>0))return failAdditional('nPrice2','Enter a valid Second SP (> 0) for Dual Price Board.');
  if(manual&&!mrp&&footerKind==='save')footerKind='final';
  if(footerKind==='save'&&(!Number.isFinite(effMrp)||effMrp<effSp))return failAdditional('nMRP','MRP must be >= Primary SP for MRP / SAVE footer.');
 }else{
  if(manual&&!mrp&&nextKind==='save'){nextKind='final';footerKind='final';}
  if(nextKind==='save'&&(!Number.isFinite(effMrp)||effMrp<effSp))return failAdditional('nMRP','MRP must be >= Selling Price for MRP / SAVE board.');
 }
 const price1=dualChecked?String(sp!==''?sp:effSp):'';
 const extraRows=[...(N$('nExtraSizes')?.querySelectorAll('.extra-size-row')||[])].map(row=>({
  key:row.dataset.nvarKey||'',
  size:row.querySelector('[data-nextra-size]')?.value||'1/4',
  copies:Number(row.querySelector('[data-nextra-copies]')?.value||1)
 }));
 for(const er of extraRows){
  if(!nSizes[er.size])return failAdditional(null,'Invalid extra board size.');
  if(!Number.isInteger(er.copies)||er.copies<1||er.copies>300)return failAdditional(null,'Additional size copies must be from 1 to 300');
 }
 const infoWarranty=N$('nInfoWarranty').checked;const warrantyDuration=N$('nWarrantyDuration').value;const warrantyUnit=N$('nWarrantyUnit').value;const warrantyText=infoWarranty?formatWarrantyText(warrantyDuration,warrantyUnit):'';const nextSize=N$('nSize').value;
 const rawPcs=N$('nPcs').value.trim(),nextPcs=rawPcs?normalizePcsExpression(rawPcs):'';
 if(N$('nInfoPcs').checked&&!nextPcs)return failAdditional('nPcs','Enter a valid Number of PCS (e.g. 3, 6, 5+1, 6+2)');
 const nextUnder=N$('nUnderSize').value.trim().toUpperCase();
 const homeUnitRaw=N$('nHomeUnit')?.value||'CM';
 if(N$('nInfoHome').checked&&homeUnitRaw==='__ADD_NEW__')return failAdditional('nHomeUnit','Complete or cancel adding your new unit first.');
 const homeDims=(N$('nHomeDims')?.value||'').trim().toUpperCase().replace(/\s+/g,' ');
 const homeUnit=normalizeDoormatUnit(homeUnitRaw)||'CM';
 const nextHome=homeDims?formatDoormatSize(homeDims,homeUnit):'';
 const infoVolume=!!N$('nInfoVolume')?.checked;
 const volUnitRaw=N$('nVolumeUnit')?.value||'ML';
 if(infoVolume&&volUnitRaw==='__ADD_NEW__')return failAdditional('nVolumeUnit','Complete or cancel adding your volume unit first.');
 const volumeAmount=normalizeVolumeAmount(N$('nVolumeAmount')?.value||'');
 const volumeUnit=normalizeVolumeUnit(volUnitRaw)||'ML';
 if(infoVolume&&!volumeAmount)return failAdditional('nVolumeAmount','Enter a valid positive volume / capacity amount (e.g. 250).');
 if(N$('nInfoUnder').checked&&!nextUnder)return failAdditional('nUnderSize','Enter garment size');if(N$('nInfoHome').checked&&!homeDims)return failAdditional('nHomeDims','Enter doormat-style dimensions');if(N$('nInfoUnder').checked&&N$('nInfoHome').checked)return failAdditional('nInfoUnder','Choose one size style, not both');
 const sharedFields={baseCode,isManual:manual,name,useGujarati,gujaratiName,kind:nextKind,footerKind,sp,mrp,price1,price2,fit:N$('nFit').value,opacity:Number(N$('nOpacity').value),image:c.image||'',infoPcs:N$('nInfoPcs').checked,pcs:nextPcs||rawPcs,infoUnder:N$('nInfoUnder').checked,underSize:nextUnder,infoHome:N$('nInfoHome').checked,homeDims,homeUnit,homeSize:nextHome,infoVolume,volumeAmount,volumeUnit,infoWarranty,warrantyDuration,warrantyUnit,warrantyText};
 if(c.liveSnapshot?.verified&&isNonCoreLiveEdited(c.liveSnapshot,mrp,sp))c.liveSnapshot.edited=true;
 Object.assign(c,{...sharedFields,isVariant:false,size:nextSize,copies});
 setLastNonCoreSize(nextSize);
 if(historyReadonly)historySelectedCodes.add(selCode);
 const keepVariantKeys=new Set();
 for(const er of extraRows){
  const vk=(er.key&&ns.selected[er.key]&&er.key!==selCode)?er.key:newNVariantKey(baseCode);
  keepVariantKeys.add(vk);
  ns.selected[vk]={...structuredClone(c),...sharedFields,isVariant:true,size:er.size,copies:er.copies};
  if(historyReadonly)historySelectedCodes.add(vk);
 }
 for(const [k,v] of Object.entries(ns.selected)){
  if(k!==selCode&&nBaseKeyOf(k,v)===baseCode&&v?.isVariant&&!keepVariantKeys.has(k)){delete ns.selected[k];historySelectedCodes.delete(k);nSelectedBoardCodes.delete(k);}
 }
 if(!historyReadonly&&!manual&&!c.liveOnly&&/^\d{9}$/.test(baseCode)){
  await saveVerified(baseCode,{name:c.name,useGujarati,gujaratiName,kind:'noncore',noncoreKind:c.kind,size:c.size,noncoreSize:c.size,pcs:c.pcs,underSize:c.underSize,homeDims:c.homeDims,homeUnit:c.homeUnit,homeSize:c.homeSize,infoPcs:c.infoPcs,infoUnder:c.infoUnder,infoHome:c.infoHome,infoVolume,volumeAmount,volumeUnit,infoWarranty,warrantyDuration,warrantyUnit,warrantyText});
 }
 if(!historyReadonly)await saveN();
 updateEditor(true);renderN();
 const savedGroup=nGroupEntries(baseCode);
 const savedProduct=product(selCode);
 const resumeCamera=(!historyReadonly&&view==='scan'&&wasCameraScan&&!manual);
 wasCameraScan=false;
 if(savedProduct&&window.auremShowMiniPreview){
  const isFocus=!manual&&focus().has(baseCode);
  const variants=savedGroup.map(([k,ch])=>({
   code:k,
   title:ch.name,
   meta:nBoardMeta(ch,product(k)||savedProduct),
   svg:nBoard({product:product(k)||savedProduct,choice:ch},isFocus)
  }));
  window.auremShowMiniPreview({
   kind:'noncore',
   code:baseCode,
   title:c.name,
   meta:variants[0]?.meta||nBoardMeta(c,savedProduct),
   variants,
   svg:variants[0]?.svg,
   onEdit:cur=>{
    const tc=cur?.code||baseCode;
    const extraRow=[...(N$('nExtraSizes')?.querySelectorAll('.extra-size-row')||[])].find(el=>el.dataset.nvarKey===tc);
    if(extraRow){extraRow.scrollIntoView({behavior:'smooth',block:'center'});extraRow.querySelector('[data-nextra-size]')?.focus();}
    else{N$('nEditor')?.scrollIntoView({behavior:'smooth',block:'start'});N$('nSize')?.focus();}
   },
   onFullPreview:()=>{showSub('boards');},
   onClose:()=>{if(resumeCamera)startNCamera();else if(!historyReadonly&&view==='scan'&&!manual)N$('nBarcode')?.focus();}
  });
 }else if(!historyReadonly&&view==='scan'){
  if(resumeCamera)startNCamera();else if(!manual)N$('nBarcode')?.focus();
 }
 nToast(historyReadonly?'Updated in saved walk view. Tap Save Changes to keep.':(view==='scan'?(manual?'Manual Non-Core board saved':'Product details saved permanently.'):'Non-Core board saved'))}
 async function nJob(mode='print'){
  const warn=requiredValidation();if(warn)throw Error(warn);if(!currentPages.length)throw Error('No boards in selected paper group.');
  const isYellowIt=x=>!x.choice?.isManual&&focus().has(nBaseKeyOf(x.product.code,x.choice));
  if(ns.paper==='ALL'&&currentPages.some(p=>p.items.some(isYellowIt))&&currentPages.some(p=>p.items.some(x=>!isYellowIt(x)))&&mode==='print')throw Error('Choose WHITE or YELLOW before printing: paper colours must not mix.');
  if(typeof window!=='undefined'&&typeof window.auremEnsureOwnerAccess==='function'){const ok=await window.auremEnsureOwnerAccess();if(!ok)return;}
  const focusCodes=context().nonCoreFocus||[];
  const progress=(done,total)=>{if(done===1||done===total||done%5===0)nToast(`Preparing ${mode==='print'?'print':'PDF'} · page ${done} of ${total}`);};
  if(mode==='print'){
   const btn=N$('nPrint');
   if(btn?.disabled)return;
   if(window.AUREMNative?.printPdf){
    if(btn)btn.disabled=true;
    try{
     const t0=performance.now();
     const descriptors=nBuildBoardDescriptors(currentPages,focusCodes);
     await exportDescriptorPdf({keyPrefix:'noncore',descriptors,planningMs:performance.now()-t0,onProgress:progress,action:'print',jobTitle:'AUREM NON-CORE'});
     if(!historyReadonly){
      const codes=new Set(currentPages.flatMap(p=>p.items.map(x=>x.product.code)));
      history.unshift({at:Date.now(),paper:ns.paper,pages:currentPages.length,boards:[...codes].map(code=>({code,choice:structuredClone(ns.selected[code])}))});
      history=history.slice(0,100);await saveHist();renderN();
     }
    }finally{if(btn)btn.disabled=false;}
    return;
   }
   const arts=currentPages.map(p=>nPageSvg(p,focusCodes));
   const printed=await nPrint(arts,'AUREM NON-CORE',{button:btn});
   if(printed&&!historyReadonly){
    const codes=new Set(currentPages.flatMap(p=>p.items.map(x=>x.product.code)));
    history.unshift({at:Date.now(),paper:ns.paper,pages:currentPages.length,boards:[...codes].map(code=>({code,choice:structuredClone(ns.selected[code])}))});
    history=history.slice(0,100);await saveHist();renderN();
   }
   return;
  }
  const actionBtn=mode==='whatsapp'?N$('nShareWhatsApp'):N$('nPDF');
  if(actionBtn?.disabled)return;
  if(actionBtn)actionBtn.disabled=true;
  try{
   const t0=performance.now();
   const descriptors=nBuildBoardDescriptors(currentPages,focusCodes);
   const fileName='AUREM_NON_CORE_'+ns.paper+'.pdf';
   const action=mode==='whatsapp'?'share':'save';
   await exportDescriptorPdf({keyPrefix:'noncore',descriptors,planningMs:performance.now()-t0,onProgress:progress,action,fileName,targetPackage:'whatsapp'});
   if(mode==='whatsapp'){
    nToast(window.AUREMNative?.sharePdf?'Opening WhatsApp with PDF…':'WhatsApp sharing is active in installed app');
   }
  }finally{
   if(actionBtn)actionBtn.disabled=false;
  }
 }
 async function nReceive(incoming){if(!isReady())throw Error('Import fresh stock/EAN reports on PC before loading Non-Core walk');const core=context();if(core.stockFile!==incoming.stockFile||core.eanFile!==incoming.eanFile)throw Error('PC report filenames differ from mobile snapshot');const entries=Object.entries(incoming.selected||{});if(!entries.length||!incoming.sourcePrices||!incoming.prices)throw Error('Incomplete Non-Core transfer');for(const [code,c] of entries){const base=product(code),raw=incoming.sourcePrices[code],pr=incoming.prices[code];if(!base||!raw||!pr)throw Error('Unknown or incomplete product '+code);if(!isNonCoreProduct(base))throw Error('CORE product in NON-CORE transfer: '+code);if(parseMoneyCents(base.mrp)!==parseMoneyCents(raw.mrp)||parseMoneyCents(base.retail)!==parseMoneyCents(raw.retail))throw Error(`Latest PC stock prices differ for ${code}; review before transferring`);if(focus().has(code)!==pr.focus)throw Error('PC monthly Focus membership differs for '+code);}
 if(!confirm(`Load received Non-Core floor walk ${incoming.sessionId} (${entries.length} products)? This replaces current PC Non-Core selections.`))return;ns.selected=incoming.selected;ns.sessionId=incoming.sessionId;ns.walkStatus='finished';ns.pending={};ns.importedAt=core.importedAt;ns.page=0;await saveN();showMode('noncore');showSub('boards');nToast('Non-Core session loaded and source prices verified. Inspect latest board preview.')}
 window.auremLoadNonCoreSession=nReceive;
 window.auremAddBulkNonCoreBoards=async(entries,{mode='merge',rememberSettings=false}={})=>{
  if(!Array.isArray(entries)||!entries.length)return{added:0,updated:0};
  if(historyReadonly)throw Error('Close archived floor walk first.');
  if(mode==='replace')ns.selected={};
  let added=0,updated=0;
  for(const entry of entries){
   const isManualEntry=!!entry.isManual;
   if(!nSizes[entry.size])throw Error(`Unsupported NON-CORE board size "${entry.size}"`);
   const size=entry.size;
   const rawCopies=Number(entry.copies);
   if(!Number.isInteger(rawCopies)||rawCopies<1||rawCopies>300)throw Error(`Invalid copies "${entry.copies}"`);
   const copies=rawCopies;
   let code='';
   let baseChoice=null;
   let existed=false;
   if(isManualEntry){
    code=newManualKey();
    baseChoice=nDefault(code,{isManual:true,name:entry.name,size,copies,kind:entry.kind||'final',sp:entry.sp??'',mrp:entry.mrp??'',price1:entry.price1??'',price2:entry.price2??''});
   }else{
    code=normalizeBansal(entry.code);
    const p=context().master?.products?.[code];
    if(!p||!isNonCoreProduct(p))continue;
    existed=!!ns.selected[code];
    baseChoice=existed?ns.selected[code]:nDefault(code);
   }
   const next={...baseChoice,baseCode:code,isVariant:false};
   next.name=String(entry.name||baseChoice.name||'').trim().replace(/\s+/g,' ').toUpperCase();
   next.size=size;
   next.copies=copies;
   if(entry.sp!==undefined)next.sp=String(entry.sp??'').trim();
   if(entry.mrp!==undefined)next.mrp=String(entry.mrp??'').trim();
   if(entry.price1!==undefined)next.price1=String(entry.price1??'').trim();
   if(entry.price2!==undefined)next.price2=String(entry.price2??'').trim();
   if(entry.kind==='dual'||entry.kind==='save'||entry.kind==='final'){
    next.kind=(isManualEntry&&entry.kind==='save'&&!next.mrp)?'final':entry.kind;
   }
   if(entry.infoPcs!==undefined){
    next.infoPcs=!!entry.infoPcs;
    next.pcs=entry.infoPcs?(entry.pcs||''):'';
   }
   if(entry.infoUnder!==undefined){
    next.infoUnder=!!entry.infoUnder;
    next.underSize=entry.infoUnder?String(entry.underSize||'').trim().toUpperCase():'';
    if(next.infoUnder){next.infoHome=false;next.homeDims='';next.homeSize='';}
   }
   if(entry.infoHome!==undefined){
    next.infoHome=!!entry.infoHome;
    if(next.infoHome){
     next.homeDims=entry.homeDims||'';
     next.homeUnit=normalizeDoormatUnit(entry.homeUnit||'CM')||'CM';
     next.homeSize=entry.homeSize||formatDoormatSize(next.homeDims,next.homeUnit);
     next.infoUnder=false;next.underSize='';
     if(next.homeUnit&&!DOORMAT_DEFAULT_UNITS.includes(next.homeUnit)&&!customDoormatUnits.includes(next.homeUnit)){
      customDoormatUnits=[...customDoormatUnits,next.homeUnit];
      saveCustomDoormatUnit(next.homeUnit,openNonCoreDb).catch(()=>{});
     }
    }else{
     next.homeDims='';next.homeSize='';
    }
   }
   if(entry.infoVolume!==undefined){
    next.infoVolume=!!entry.infoVolume;
    if(next.infoVolume){
     next.volumeAmount=normalizeVolumeAmount(entry.volumeAmount||'');
     next.volumeUnit=normalizeVolumeUnit(entry.volumeUnit||'ML')||'ML';
     if(next.volumeUnit&&!VOLUME_DEFAULT_UNITS.includes(next.volumeUnit)&&!customVolumeUnits.includes(next.volumeUnit)){
      customVolumeUnits=[...customVolumeUnits,next.volumeUnit];
      saveCustomVolumeUnit(next.volumeUnit,openNonCoreDb).catch(()=>{});
     }
    }else{
     next.volumeAmount='';
    }
   }
   if(entry.infoWarranty!==undefined){
    next.infoWarranty=!!entry.infoWarranty;
    if(next.infoWarranty){
     next.warrantyDuration=String(entry.warrantyDuration||'1');
     next.warrantyUnit=String(entry.warrantyUnit||'YEAR').toUpperCase();
     next.warrantyText=entry.warrantyText||formatWarrantyText(next.warrantyDuration,next.warrantyUnit);
    }else{
     next.warrantyText='';
    }
   }
   ns.selected[code]=next;
   if(rememberSettings&&!isManualEntry&&/^\d{9}$/.test(code)){
    await saveVerified(code,{
     name:next.name,
     kind:'noncore',
     noncoreKind:next.kind,
     size:next.size,
     noncoreSize:next.size,
     pcs:next.pcs,
     underSize:next.underSize,
     homeDims:next.homeDims,
     homeUnit:next.homeUnit,
     homeSize:next.homeSize,
     infoPcs:!!next.infoPcs,
     infoUnder:!!next.infoUnder,
     infoHome:!!next.infoHome,
     infoVolume:!!next.infoVolume,
     volumeAmount:next.volumeAmount||'',
     volumeUnit:next.volumeUnit||'ML',
     infoWarranty:!!next.infoWarranty,
     warrantyDuration:next.warrantyDuration||'1',
     warrantyUnit:next.warrantyUnit||'YEAR',
     warrantyText:next.warrantyText||''
    });
   }
   if(!selCode)selCode=code;
   if(existed)updated++;else added++;
  }
  ns.walkStatus='in-progress';
  ns.importedAt=context().importedAt;
  ns.page=0;
  await saveN();
  renderN();
  return{added,updated};
 };
 function mountEvents(){window.auremRenderNonCore=renderN;window.auremSetNonCoreSubTab=showSub;window.auremStopNCamera=stopNCamera;h.querySelectorAll('[data-nsub]').forEach(btn=>btn.addEventListener('click',()=>showSub(btn.dataset.nsub)));
 attachAutoUppercase(N$('nName'));attachAutoUppercase(N$('nProductSearch'));attachAutoUppercase(N$('nUnderSize'));attachAutoUppercase(N$('nHomeDims'));attachAutoUppercase(N$('nHomeCustomUnit'));attachAutoUppercase(N$('nVolumeCustomUnit'));
 let lastDoormatUnit='CM';
 N$('nHomeDims')?.addEventListener('input',syncDoormatPreview);
 N$('nHomeUnit')?.addEventListener('change',()=>{
  const val=N$('nHomeUnit')?.value||'CM';
  if(val==='__ADD_NEW__'){
   N$('nHomeNewUnitRow')?.classList.remove('hidden');
   if(N$('nHomeCustomUnit')){N$('nHomeCustomUnit').value='';N$('nHomeCustomUnit').focus();}
  }else{
   lastDoormatUnit=val;
   N$('nHomeNewUnitRow')?.classList.add('hidden');
   syncDoormatPreview();
  }
 });
 N$('nHomeAddUnitBtn')?.addEventListener('click',async()=>{
  try{
   const res=await saveCustomDoormatUnit(N$('nHomeCustomUnit')?.value||'',openNonCoreDb);
   customDoormatUnits=res.customUnits;
   lastDoormatUnit=res.unit;
   renderDoormatUnitDropdown(res.unit);
   N$('nHomeNewUnitRow')?.classList.add('hidden');
   syncDoormatPreview();
   nToast(`Unit ${res.unit} saved`);
  }catch(err){nToast(err.message);}
 });
 N$('nHomeCancelUnitBtn')?.addEventListener('click',()=>{
  N$('nHomeNewUnitRow')?.classList.add('hidden');
  renderDoormatUnitDropdown(lastDoormatUnit||'CM');
  syncDoormatPreview();
 });
 let lastVolumeUnit='ML';
 N$('nVolumeAmount')?.addEventListener('input',()=>{if((N$('nVolumeAmount').value||'').trim()&&N$('nInfoVolume'))N$('nInfoVolume').checked=true;syncVolumePreview();});
 N$('nVolumeUnit')?.addEventListener('change',()=>{
  const val=N$('nVolumeUnit')?.value||'ML';
  if(val==='__ADD_NEW__'){
   N$('nVolumeNewUnitRow')?.classList.remove('hidden');
   if(N$('nVolumeCustomUnit')){N$('nVolumeCustomUnit').value='';N$('nVolumeCustomUnit').focus();}
  }else{
   lastVolumeUnit=val;
   N$('nVolumeNewUnitRow')?.classList.add('hidden');
   syncVolumePreview();
  }
 });
 N$('nVolumeAddUnitBtn')?.addEventListener('click',async()=>{
  try{
   const res=await saveCustomVolumeUnit(N$('nVolumeCustomUnit')?.value||'',openNonCoreDb);
   customVolumeUnits=res.customUnits;
   lastVolumeUnit=res.unit;
   renderVolumeUnitDropdown(res.unit);
   N$('nVolumeNewUnitRow')?.classList.add('hidden');
   syncVolumePreview();
   nToast(`Unit ${res.unit} saved`);
  }catch(err){nToast(err.message);}
 });
 N$('nVolumeCancelUnitBtn')?.addEventListener('click',()=>{
  N$('nVolumeNewUnitRow')?.classList.add('hidden');
  renderVolumeUnitDropdown(lastVolumeUnit||'ML');
  syncVolumePreview();
 });
 N$('nWalkInfoBtn')?.addEventListener('click',()=>nToast('NON-CORE supports both scanned products (with REG-STAT) and code-free + Quick Manual boards offline.'));
 N$('nFocusInfoBtn')?.addEventListener('click',()=>nToast('Focus NON-CORE products print on YELLOW paper. All other & Manual boards print on WHITE paper. Never mix paper colors.'));
 N$('nNewManualScan')?.addEventListener('click',()=>startNewManualBoard('scan'));
 N$('nNewManualBoards')?.addEventListener('click',()=>startNewManualBoard('boards'));
 N$('clearNName')?.addEventListener('click',()=>{if(N$('nName')){N$('nName').value='';N$('nName').focus();}});
 N$('nDualPrice')?.addEventListener('change',syncDualPriceUi);
 N$('nUseGujarati')?.addEventListener('change',()=>{const on=!!N$('nUseGujarati').checked;N$('nGujaratiRow')?.classList.toggle('hidden',!on);if(on){const cur=(N$('nGujaratiName')?.value||'').trim();if(!cur){requestGujaratiSuggestion(false);}else{refreshGujaratiUi('Saved Gujarati name kept. Edit manually or tap Regenerate Suggestion.','good');}}});
 N$('nGujaratiName')?.addEventListener('input',()=>refreshGujaratiUi());
 N$('nGenerateGujarati')?.addEventListener('click',()=>requestGujaratiSuggestion(true));
 N$('nPasteGujarati')?.addEventListener('click',async()=>{try{if(!navigator.clipboard?.readText)throw Error('Tap and hold inside the Gujarati field, then choose Paste.');const txt=(await navigator.clipboard.readText()||'').trim().replace(/\s+/g,' ');if(!txt)return nToast('Clipboard is empty.');if(N$('nGujaratiName'))N$('nGujaratiName').value=txt;if(N$('nUseGujarati'))N$('nUseGujarati').checked=true;N$('nGujaratiRow')?.classList.remove('hidden');refreshGujaratiUi('Pasted Gujarati text. Tap Save to apply.','good');nToast('Pasted Gujarati text. Tap Save to apply.');}catch(e){nToast(e.message);N$('nGujaratiName')?.focus();}});
 window.addEventListener('aurem-auth-changed',()=>{if(selCode&&N$('nUseGujarati')?.checked)refreshGujaratiUi();});
 window.addEventListener('aurem-live-price-state-changed',()=>{renderNonCoreLivePriceBar();});
 N$('nInfoUnder')?.addEventListener('change',()=>{if(N$('nInfoUnder').checked)N$('nInfoHome').checked=false});
 N$('nInfoHome')?.addEventListener('change',()=>{if(N$('nInfoHome').checked)N$('nInfoUnder').checked=false});
 let nonCoreNameSearchTimer;N$('nProductSearch').addEventListener('input',()=>{clearTimeout(nonCoreNameSearchTimer);nonCoreNameSearchTimer=setTimeout(renderNonCoreProductMatches,90)});N$('nProductResults').addEventListener('click',e=>{const b=e.target.closest('[data-n-product]');if(b)selectNonCoreProductByName(b.dataset.nProduct)});N$('nScan').addEventListener('click',()=>scanN(N$('nBarcode').value));N$('nBarcode').addEventListener('keydown',e=>{if(e.key==='Enter')scanN(N$('nBarcode').value)});N$('nScanCamera').addEventListener('click',startNCamera);N$('nHistoryClose')?.addEventListener('click',()=>window.auremCloseFloorHistory?.());
 h.querySelectorAll('input[name=nHistPriceMode]').forEach(inp=>inp.addEventListener('change',()=>{historyPriceMode=inp.value==='latest'?'latest':'snapshot';ns.page=0;syncHistoryControlsUi();renderN();}));
 N$('nHistSelectAll')?.addEventListener('click',()=>{for(const code of Object.keys(ns.selected||{}))historySelectedCodes.add(code);ns.page=0;renderN();});
 N$('nHistSelectNone')?.addEventListener('click',()=>{historySelectedCodes.clear();ns.page=0;renderN();});
 N$('nHistSaveChanges')?.addEventListener('click',async()=>{
  if(!historyReadonly||!window.auremSaveHistoryWalkEdits)return;
  try{
   const res=await window.auremSaveHistoryWalkEdits('update',buildUpdatedNonCoreHistoryRecord());
   if(res?.record){historySnapshotRecord=res.record;historyRecordIndex=res.index;}
   nToast('Saved changes to History walk.');
  }catch(e){nToast('Could not save changes: '+e.message);}
 });
 N$('nHistSaveCopy')?.addEventListener('click',async()=>{
  if(!historyReadonly||!window.auremSaveHistoryWalkEdits)return;
  try{
   await window.auremSaveHistoryWalkEdits('copy',buildUpdatedNonCoreHistoryRecord());
   nToast('Saved as a new copy in History (original unchanged).');
  }catch(e){nToast('Could not save copy: '+e.message);}
 });
 N$('nHistPrintSelected')?.addEventListener('click',()=>nJob('print').catch(e=>nToast(e.message)));
 N$('nHistRestoreSelected')?.addEventListener('click',async()=>{
  if(!historyReadonly||!savedNsForHistory)return;
  const selCodes=[...historySelectedCodes].filter(code=>!!ns.selected[code]);
  if(!selCodes.length)return nToast('Select at least one board to restore.');
  for(const code of selCodes){
   const eff=structuredClone(effectiveHistoryChoice(code,ns.selected[code]));
   eff.copies=Math.max(1,Math.min(300,Number(ns.selected[code].copies)||1));
   const targetKey=(isManualCode(code,eff)&&savedNsForHistory.selected[code])?newManualKey():code;
   savedNsForHistory.selected[targetKey]=eff;
  }
  const restoredCount=selCodes.length;
  ns=savedNsForHistory;
  savedNsForHistory=null;
  historyReadonly=false;
  historySnapshotRecord=null;
  historyRecordIndex=-1;
  historyPriceMode='snapshot';
  nBoardsListOpen=false;
  historySelectedCodes.clear();
  N$('nHistoryToolbar')?.classList.add('hidden');
  ns.walkStatus='in-progress';
  ns.page=0;
  await saveN();
  window.auremClearHistoryReturnStateOnly?.();
  renderN();
  nToast(`Restored ${restoredCount} selected NON-CORE board(s) to active queue.`);
 });
  N$('nSaveWalk').addEventListener('click',async()=>{await saveN();nToast('Non-Core floor walk saved locally')});N$('nFinishWalk').addEventListener('click',async()=>{const part=partitionNonCoreWalk();if(!part.completedCodes.size)return nToast(part.incompleteManualCodes.length?'No completed boards to archive yet. Complete or remove the unfinished manual entry.':'No Non-Core products selected');const err=requiredValidation();if(err)return nToast(err);const prev=structuredClone(ns);try{await archiveNWalk('completed');const kept=structuredClone(part.incompleteManualMap);const keptCount=part.incompleteManualCodes.length;ns={...emptyN(),selected:kept,floorWalkHistory:prev.floorWalkHistory||[],roundCommand:prev.roundCommand,roundRows:prev.roundRows,roundPrices:prev.roundPrices,roundCount:prev.roundCount,replica:prev.replica,bannerText:prev.bannerText,bannerImage:prev.bannerImage};selCode=keptCount?part.incompleteManualCodes[0]:null;nSelectedBoardCodes.clear();nKnownBoardCodes.clear();for(const k of part.incompleteManualCodes){nSelectedBoardCodes.add(k);nKnownBoardCodes.add(k);}nBulkEditOpen=false;nBulkUndoSnapshot=null;await saveN();renderN();showSub('scan');nToast(keptCount?`Completed boards archived (${part.completedCodes.size}). ${formatIncompleteManualWarning(keptCount)}`:'Non-Core floor walk saved to HISTORY. A new empty walk is ready.')}catch(e){ns=prev;nToast('History could not be saved; active walk retained. '+e.message)}});N$('nClearWalk').addEventListener('click',async()=>{if(!confirm('Clear products from this NON-CORE floor walk? Custom boards, imported stock, corrections, audit records, and history will remain.'))return;ns.selected={};ns.pending={};ns.sessionId='NC-'+Date.now().toString(36);ns.walkStatus='in-progress';selCode=null;nBulkEditOpen=false;nBulkUndoSnapshot=null;await saveN();renderN();nToast('Current NON-CORE floor walk cleared.')});N$('nFreshWalk').addEventListener('click',async()=>{const has=Object.keys(ns.selected).length||Object.keys(ns.pending||{}).length;if(has){const choice=await window.auremChooseUnfinishedWalk?.();if(!choice||choice==='cancel')return;if(choice==='save'){try{await archiveNWalk('saved')}catch(e){return nToast('Could not save unfinished walk: '+e.message)}}}else if(!confirm('Start a new NON-CORE floor walk?'))return;const prev=ns;ns={...emptyN(),floorWalkHistory:prev.floorWalkHistory||[],roundCommand:prev.roundCommand,roundRows:prev.roundRows,roundPrices:prev.roundPrices,roundCount:prev.roundCount,replica:prev.replica,bannerText:prev.bannerText,bannerImage:prev.bannerImage};selCode=null;nBulkEditOpen=false;nBulkUndoSnapshot=null;await saveN();renderN();nToast('New NON-Core floor walk started.')});
 N$('nScanListToggle')?.addEventListener('click',()=>{nScanListOpen=!nScanListOpen;renderN();});
 N$('nRecentRemoveAll')?.addEventListener('click',async()=>{
  const count=Object.keys(ns.selected||{}).length;
  if(!count)return;
  if(!confirm('Remove all products from the active scanned queue? Remembered product names, stock reports, and History stay untouched.'))return;
  ns.selected={};selCode=null;ns.page=0;
  nBulkEditOpen=false;nBulkUndoSnapshot=null;
  expandedScanCodes.clear();expandedBoardCodes.clear();
  nSelectedBoardCodes.clear();nKnownBoardCodes.clear();historySelectedCodes.clear();
  if(!historyReadonly)await saveN().catch(e=>nToast('Autosave failed: '+e.message));
  renderN();nToast('Active scanned queue cleared.');
 });
 N$('nBoardsToggleBtn')?.addEventListener('click',()=>{nBoardsListOpen=!nBoardsListOpen;renderN();});
 N$('nBoardsSelectToggle')?.addEventListener('click',()=>{
  const codes=Object.keys(ns.selected||{});
  if(!codes.length)return;
  const selSet=activeNSelectionSet();
  const allSel=codes.every(c=>selSet.has(c));
  if(allSel)selSet.clear();else codes.forEach(c=>selSet.add(c));
  ns.page=0;renderN();
 });
 N$('nBulkEditToggle')?.addEventListener('click',()=>{
  nBulkEditOpen=!nBulkEditOpen;
  renderN();
 });
 N$('nBulkApplyBtn')?.addEventListener('click',async()=>{
  if(ns.walkStatus==='finished'&&!historyReadonly)return nToast('Reopen the floor walk before editing.');
  const codes=Object.keys(ns.selected||{});
  if(!codes.length)return nToast('No prepared boards to edit.');
  const scope=N$('nBulkScope')?.value==='all'?'all':'selected';
  const selSet=activeNSelectionSet();
  const targetCodes=scope==='all'?codes:codes.filter(c=>selSet.has(c));
  if(!targetCodes.length)return nToast('Select at least one board first, or switch target to All Prepared Boards.');
  const sizeVal=N$('nBulkSize')?.value||'';
  const copiesVal=N$('nBulkCopies')?.value??'';
  const res=applyBulkEditToMap(ns.selected,targetCodes,{size:sizeVal,copies:copiesVal,validSizes:NSIZE_KEYS});
  if(!res.ok)return nToast(res.error||'Unable to apply bulk edit.');
  ns.selected=res.nextMap;
  nBulkUndoSnapshot=res.snapshot;
  ns.page=0;
  if(!historyReadonly)await saveN().catch(e=>nToast('Autosave failed: '+e.message));
  renderN();
  nToast(`Updated ${res.touchedCount} board(s). Undo is available if needed.`);
 });
 N$('nBulkUndoBtn')?.addEventListener('click',async()=>{
  if(!Array.isArray(nBulkUndoSnapshot)||!nBulkUndoSnapshot.length)return nToast('Nothing to undo.');
  const res=undoBulkEditOnMap(ns.selected,nBulkUndoSnapshot);
  if(!res.ok)return nToast(res.error||'Nothing to undo.');
  ns.selected=res.nextMap;
  nBulkUndoSnapshot=null;
  ns.page=0;
  if(!historyReadonly)await saveN().catch(e=>nToast('Autosave failed: '+e.message));
  renderN();
  nToast(`Restored ${res.restoredCount} board(s) to previous size and copies.`);
 });
 N$('nBoardsRemoveAll')?.addEventListener('click',async()=>{
  const count=Object.keys(ns.selected||{}).length;
  if(!count)return;
  if(ns.walkStatus==='finished'&&!historyReadonly)return nToast('Reopen the floor walk before removing boards.');
  if(!confirm(`Remove all ${count} prepared NON-CORE board(s) from the active queue? Remembered product names, stock reports, and History remain untouched.`))return;
  ns.selected={};selCode=null;ns.page=0;
  nBulkEditOpen=false;nBulkUndoSnapshot=null;
  expandedScanCodes.clear();expandedBoardCodes.clear();
  nSelectedBoardCodes.clear();nKnownBoardCodes.clear();historySelectedCodes.clear();
  if(!historyReadonly)await saveN().catch(e=>nToast('Autosave failed: '+e.message));
  renderN();nToast('Prepared NON-CORE boards cleared.');
 });
 N$('nPrepBoardSearch')?.addEventListener('input',()=>renderN());
 N$('nPrepBoardsScanBtn')?.addEventListener('click',()=>{
  if(!isReady())return nToast('Import stock data first.');
  window.auremStartBarcodeScan?.(raw=>{
   const cleanBarcode=barcodeText(raw);
   const res=resolveCode(cleanBarcode,context().master,{});
   const resolved=res.status==='MATCH'?res.code:cleanBarcode;
   const matchEntry=Object.entries(ns.selected||{}).find(([k,c])=>k===resolved||nBaseKeyOf(k,c)===resolved);
   if(!matchEntry)return nToast(`Scanned product (${resolved}) is not in Boards to prepare.`);
    window.auremPlayScanSuccessSound?.();
   const [matchKey,matchChoice]=matchEntry;
   nBoardsListOpen=true;
   if(N$('nPrepBoardSearch'))N$('nPrepBoardSearch').value=nBaseKeyOf(matchKey,matchChoice);
   expandedBoardCodes.add(matchKey);
   selCode=nBaseKeyOf(matchKey,matchChoice);
   showSub('boards');
   updateEditor(true);
   N$('nEditor')?.scrollIntoView({behavior:'smooth',block:'start'});
  }).catch(e=>nToast('Camera unavailable: '+e.message));
 });
 N$('nScanList').addEventListener('click',e=>{const t=e.target.closest('[data-ntoggle-scan]');if(t){const code=t.dataset.ntoggleScan;if(expandedScanCodes.has(code))expandedScanCodes.delete(code);else expandedScanCodes.add(code);renderN();return;}const pv=e.target.closest('[data-npreview]');if(pv){const code=pv.dataset.npreview,c=ns.selected[code],p=product(code);if(c&&p){const baseCode=nBaseKeyOf(code,c),manual=isManualCode(baseCode,c),isFocus=!manual&&focus().has(baseCode),variants=nGroupEntries(baseCode).map(([k,ch])=>({code:k,title:ch.name,meta:nBoardMeta(ch,product(k)||p),svg:nBoard({product:product(k)||p,choice:ch},isFocus)}));const startIdx=Math.max(0,variants.findIndex(v=>v.code===code));window.auremShowMiniPreview?.({kind:'noncore',code:baseCode,title:c.name,meta:variants[startIdx]?.meta||nBoardMeta(c,p),variants,svg:variants[startIdx]?.svg||nBoard({product:p,choice:c},isFocus),onEdit:cur=>{const tc=cur?.code||baseCode;quickEditVariantKey=tc;selCode=nGroupEntries(baseCode)[0]?.[0]||baseCode;showSub('scan');updateEditor(true);const er=[...(N$('nExtraSizes')?.querySelectorAll('.extra-size-row')||[])].find(el=>el.dataset.nvarKey===tc);if(er)er.scrollIntoView({behavior:'smooth',block:'center'});else N$('nWalkEditCard')?.scrollIntoView({behavior:'smooth',block:'start'});},onFullPreview:()=>{selCode=nGroupEntries(baseCode)[0]?.[0]||baseCode;showSub('boards');}});}return;}const d=e.target.closest('[data-ndelete]');if(d){const code=d.dataset.ndelete,name=ns.selected[code]?.name||code;if(confirm('Remove this board from the walk?\n\n'+name)){const rem=removeBoardKeyPreservingGroup(ns.selected,code,nBaseKeyOf);ns.selected=rem.nextMap;nSelectedBoardCodes.delete(code);historySelectedCodes.delete(code);nKnownBoardCodes.delete(code);if(selCode===code)selCode=rem.promotedKey||null;if(quickEditVariantKey===code)quickEditVariantKey=rem.promotedKey||null;if(!historyReadonly)saveN().then(()=>renderN()).catch(x=>nToast('Delete failed: '+x.message));else renderN();}return;}const b=e.target.closest('[data-nedit]');if(b){const code=b.dataset.nedit,c=ns.selected[code],bc=c?nBaseKeyOf(code,c):code;quickEditVariantKey=code;selCode=nGroupEntries(bc)[0]?.[0]||code;showSub('scan');updateEditor(true);N$('nWalkEditCard')?.scrollIntoView({behavior:'smooth',block:'start'});}});
 N$('nPreview')?.addEventListener('click',e=>{const hit=e.target.closest('[data-npreview-edit-key]');if(!hit)return;const tc=hit.getAttribute('data-npreview-edit-key');if(!tc||!ns.selected[tc])return;const baseCode=nBaseKeyOf(tc,ns.selected[tc]);quickEditVariantKey=tc;selCode=nGroupEntries(baseCode)[0]?.[0]||tc;showSub('boards');updateEditor(true);const er=[...(N$('nExtraSizes')?.querySelectorAll('.extra-size-row')||[])].find(el=>el.dataset.nvarKey===tc);if(er){if(N$('nAdditionalInfo'))N$('nAdditionalInfo').open=true;er.scrollIntoView({behavior:'smooth',block:'center'});}else{N$('nEditor')?.scrollIntoView({behavior:'smooth',block:'start'});}});
 N$('nBoardList').addEventListener('click',e=>{const t=e.target.closest('[data-ntoggle-board]');if(t){const code=t.dataset.ntoggleBoard;if(expandedBoardCodes.has(code))expandedBoardCodes.delete(code);else expandedBoardCodes.add(code);renderN();return;}const pv=e.target.closest('[data-npreview]');if(pv){const code=pv.dataset.npreview,c=ns.selected[code],p=product(code);if(c&&p){const baseCode=nBaseKeyOf(code,c),manual=isManualCode(baseCode,c),isFocus=!manual&&focus().has(baseCode),variants=nGroupEntries(baseCode).map(([k,ch])=>{const eff=historyReadonly?effectiveHistoryChoice(k,ch):ch;const pr=product(k)||p;return {code:k,title:eff.name,meta:nBoardMeta(eff,pr),svg:nBoard({product:pr,choice:eff},isFocus)};});const startIdx=Math.max(0,variants.findIndex(v=>v.code===code));const effCur=historyReadonly?effectiveHistoryChoice(code,c):c;window.auremShowMiniPreview?.({kind:'noncore',code:baseCode,title:effCur.name,meta:variants[startIdx]?.meta||nBoardMeta(effCur,p),variants,svg:variants[startIdx]?.svg||nBoard({product:p,choice:effCur},isFocus),onEdit:cur=>{const tc=cur?.code||baseCode;quickEditVariantKey=tc;selCode=nGroupEntries(baseCode)[0]?.[0]||baseCode;showSub('boards');updateEditor(true);const er=[...(N$('nExtraSizes')?.querySelectorAll('.extra-size-row')||[])].find(el=>el.dataset.nvarKey===tc);if(er)er.scrollIntoView({behavior:'smooth',block:'center'});else N$('nEditor')?.scrollIntoView({behavior:'smooth',block:'start'});},onFullPreview:()=>{N$('nPreview')?.scrollIntoView({behavior:'smooth',block:'nearest'});}});}return;}const d=e.target.closest('[data-ndelete]');if(d){const code=d.dataset.ndelete,name=ns.selected[code]?.name||code;const promptMsg=historyReadonly?`Remove this board from this saved walk view?\n\n${name}`:`Delete this board from the current floor walk?\n\n${name}`;if(confirm(promptMsg)){const rem=removeBoardKeyPreservingGroup(ns.selected,code,nBaseKeyOf);ns.selected=rem.nextMap;nSelectedBoardCodes.delete(code);historySelectedCodes.delete(code);nKnownBoardCodes.delete(code);if(selCode===code)selCode=rem.promotedKey||null;if(quickEditVariantKey===code)quickEditVariantKey=rem.promotedKey||null;if(!historyReadonly)saveN().then(()=>{renderN();showPreview()}).catch(x=>nToast('Delete failed: '+x.message));else{renderN();showPreview();}}return}const b=e.target.closest('[data-nedit]');if(b){const code=b.dataset.nedit,c=ns.selected[code],bc=c?nBaseKeyOf(code,c):code;quickEditVariantKey=code;selCode=nGroupEntries(bc)[0]?.[0]||code;showSub('boards');updateEditor(true);N$('nEditor')?.scrollIntoView({behavior:'smooth',block:'start'});}});
 N$('nBoardList').addEventListener('change',e=>{const chk=e.target.closest('[data-nboard-check],[data-nhist-check]');if(chk){const code=chk.dataset.nboardCheck||chk.dataset.nhistCheck;const selSet=activeNSelectionSet();if(chk.checked)selSet.add(code);else selSet.delete(code);ns.page=0;renderN();return;}const cp=e.target.closest('[data-nboard-copies],[data-nhist-copies]');if(cp){const code=cp.dataset.nboardCopies||cp.dataset.nhistCopies,n=Number(cp.value);if(ns.selected[code]&&Number.isInteger(n)&&n>=1&&n<=300){ns.selected[code].copies=n;ns.page=0;if(!historyReadonly)saveN().catch(()=>{});renderN();}else if(ns.selected[code]){cp.value=String(ns.selected[code].copies||1);nToast('Copies must be 1 to 300');}}});
 N$('nPending').addEventListener('click',async e=>{const btn=e.target.closest('[data-napply]');if(!btn)return;const code=btn.dataset.napply,value=N$('nPending').querySelector(`[data-nresolve="${CSS.escape(code)}"]`)?.value||'';const resolved=normalizeBansal(value);if(!product(resolved))return nToast('Bansal CODE not in current stock report');if(!isNonCoreProduct(product(resolved)))return nToast('WRONG SECTION — CORE product. Use CORE floor walk.');if(!confirm(`Map ${code} to ${resolved}?`))return;ns.selected[resolved]??=nDefault(resolved);delete ns.pending[code];selCode=resolved;await saveN();renderN()});
 N$('nAddSizeBtn')?.addEventListener('click',()=>{if(!selCode)return;const used=new Set([N$('nSize')?.value,...[...(N$('nExtraSizes')?.querySelectorAll('[data-nextra-size]')||[])].map(el=>el.value)].filter(Boolean));const nextSize=NSIZE_KEYS.find(s=>!used.has(s))||'1/4';N$('nExtraSizes')?.insertAdjacentHTML('beforeend',nExtraSizeRowHtml('',{size:nextSize,copies:1}));syncNonCoreExtraSizesToState(true);});
 N$('nExtraSizes')?.addEventListener('click',e=>{const rm=e.target.closest('[data-nextra-remove]');if(rm){rm.closest('.extra-size-row')?.remove();syncNonCoreExtraSizesToState(true);}});
 N$('nExtraSizes')?.addEventListener('change',()=>syncNonCoreExtraSizesToState(true));
 N$('nExtraSizes')?.addEventListener('input',e=>{if(e.target.closest('[data-nextra-copies]'))syncNonCoreExtraSizesToState(true);});
 N$('nSize')?.addEventListener('change',()=>{if(N$('nSize')?.value)setLastNonCoreSize(N$('nSize').value);});
 N$('nScanResumeUnfinishedBtn')?.addEventListener('click',openFirstNonCoreUnfinishedManual);
 N$('nBoardsResumeUnfinishedBtn')?.addEventListener('click',openFirstNonCoreUnfinishedManual);
 const nBindQuickSearch=(inputId,resultsId)=>{let tmr;N$(inputId)?.addEventListener('input',()=>{clearTimeout(tmr);tmr=setTimeout(()=>renderNEditorQuickSearch(inputId,resultsId),80);});N$(inputId)?.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();const first=N$(resultsId)?.querySelector('button');if(first)first.click();else if(isReady()&&/^\d{5,18}$/.test(e.currentTarget.value.trim())){scanN(e.currentTarget.value.trim(),false);e.currentTarget.value='';renderNEditorQuickSearch(inputId,resultsId);}}});N$(resultsId)?.addEventListener('click',e=>{const eq=e.target.closest('[data-n-eq]');if(eq){const c=ns.selected[eq.dataset.nEq];selCode=c?nBaseKeyOf(eq.dataset.nEq,c):eq.dataset.nEq;if(N$(inputId))N$(inputId).value='';N$(resultsId).innerHTML='';updateEditor(true);return;}const pr=e.target.closest('[data-n-product]');if(pr){selectNonCoreProductByName(pr.dataset.nProduct);if(N$(inputId))N$(inputId).value='';N$(resultsId).innerHTML='';}});};
 nBindQuickSearch('nEditorQuickSearch','nEditorQuickResults');
 nBindQuickSearch('nBoardSearch','nBoardQuickResults');
 N$('nEditorQuickScan')?.addEventListener('click',startNCamera);
 N$('nBoardsQuickScan')?.addEventListener('click',startNCamera);
 N$('nAllFocus').addEventListener('click',()=>applyAllFocus().catch(e=>nToast(e.message)));N$('nChoose').addEventListener('change',e=>{quickEditVariantKey=e.target.value||null;selCode=e.target.value||null;updateEditor(true)});N$('nOpacity').addEventListener('input',e=>N$('nOpacityLabel').textContent=e.target.value+'%');N$('nImage').addEventListener('change',async e=>{if(!selCode)return;try{const data=await nImageFile(e.target.files[0]);if(data){const bc=nBaseKeyOf(selCode,ns.selected[selCode]);for(const [k]of nGroupEntries(bc))ns.selected[k].image=data;if(!historyReadonly)await saveN();N$('nBgAddedBadge')?.classList.remove('hidden');N$('nEditMsg').classList.remove('hidden');N$('nEditMsg').textContent='Background saved for this board. Adjust opacity, then Save.';}}catch(err){nToast(err.message)} });N$('nRemoveImage').addEventListener('click',async()=>{if(!selCode)return;const bc=nBaseKeyOf(selCode,ns.selected[selCode]);for(const [k]of nGroupEntries(bc))ns.selected[k].image='';N$('nImage').value='';if(!historyReadonly)await saveN();N$('nBgAddedBadge')?.classList.add('hidden');N$('nEditMsg').classList.add('hidden');N$('nEditMsg').textContent='Background image removed.'});N$('nSaveEdit').addEventListener('click',()=>nSaveEditor().catch(e=>nToast(e.message)));N$('nQuickDeleteBtn')?.addEventListener('click',async()=>{const targetKey=(quickEditVariantKey&&ns.selected[quickEditVariantKey])?quickEditVariantKey:selCode;if(!targetKey||!ns.selected[targetKey])return;const tc=ns.selected[targetKey],name=tc.name||nBaseKeyOf(targetKey,tc);const msg=historyReadonly?`Delete this board variant from this saved walk view?\n\n${name}\nSize: ${tc.size} · Copies: ${tc.copies}`:`Delete this board variant?\n\n${name}\nSize: ${tc.size} · Copies: ${tc.copies}`;if(!confirm(msg))return;const rem=removeBoardKeyPreservingGroup(ns.selected,targetKey,nBaseKeyOf);ns.selected=rem.nextMap;nSelectedBoardCodes.delete(targetKey);historySelectedCodes.delete(targetKey);nKnownBoardCodes.delete(targetKey);if(selCode===targetKey)selCode=rem.promotedKey||null;else if(rem.promotedKey&&!ns.selected[selCode])selCode=rem.promotedKey;quickEditVariantKey=null;ns.page=0;if(!historyReadonly){try{await saveN();}catch(err){return nToast('Delete failed: '+err.message);}}renderN();showPreview();nToast('Board variant deleted.');});N$('nRemove').addEventListener('click',async()=>{if(!selCode||!confirm(historyReadonly?'Remove selected board from this saved walk view?':'Remove selected board from NON-CORE only?'))return;const bc=nBaseKeyOf(selCode,ns.selected[selCode]);for(const [k]of nGroupEntries(bc)){delete ns.selected[k];nSelectedBoardCodes.delete(k);historySelectedCodes.delete(k);}selCode=null;quickEditVariantKey=null;if(!historyReadonly)await saveN();renderN()});
 h.querySelectorAll('input[name=nPaper]').forEach(inp=>inp.addEventListener('change',()=>{ns.paper=inp.value;ns.page=0;if(!historyReadonly)saveN().catch(e=>nToast('Autosave failed: '+e.message));renderN()}));h.querySelectorAll('input[name=nLayout]').forEach(inp=>inp.addEventListener('change',()=>{ns.layout=inp.value;ns.page=0;if(!historyReadonly)saveN().catch(e=>nToast('Autosave failed: '+e.message));renderN()}));N$('nPrev').addEventListener('click',()=>{ns.page--;renderN()});N$('nNext').addEventListener('click',()=>{ns.page++;renderN()});N$('nPrint').addEventListener('click',()=>nJob('print').catch(e=>nToast(e.message)));N$('nPDF').addEventListener('click',()=>nJob('pdf').catch(e=>nToast(e.message)));N$('nShareWhatsApp')?.addEventListener('click',()=>nJob('whatsapp').catch(e=>nToast(e.message)));
 N$('nHistory')?.addEventListener('click',async e=>{const btn=e.target.closest('[data-nhistory]');if(!btn)return;const job=history[Number(btn.dataset.nhistory)];if(!job)return;const absent=job.boards.filter(x=>!isManualCode(x.code,x.choice)&&!product(x.code));if(absent.length)return nToast(`${absent.length} prior codes missing from current stock snapshot`);ns.selected=Object.fromEntries(job.boards.map(x=>[x.code,x.choice]));ns.walkStatus='in-progress';ns.pending={};ns.paper=job.paper;ns.page=0;await saveN();h.querySelectorAll('input[name=nPaper]').forEach(x=>x.checked=x.value===ns.paper);showMode('noncore');showSub('boards');renderN();nToast('Historic Non-Core boards restored with current stock prices')});
 function looseInfo(){const x=looseSelection;if(!x)return;const saved=looseMemory[x.code];N$('nLooseProduct').textContent=`REG-STAT: ${x.stockName} · Bansal CODE ${x.code} · Original WORD board: ${x.board.name} · MACHINE CODE ${x.board.machineCode}`;N$('nLooseLast').textContent=saved?`Last exported price: ₹${saved.lastPrice} · ${saved.history?.length||0} saved export(s) · ${new Date(saved.when).toLocaleString('en-IN')}`:'No previous custom price saved for this product.';N$('nLoosePrice').value=saved?.lastPrice||'';N$('nLoosePricePanel').classList.remove('hidden');}
 N$('nLooseFind')?.addEventListener('click',async()=>{try{
  const term=N$('nLooseSearch').value.trim();if(!term)throw Error('Enter Bansal CODE, machine CODE or product name.');
  if(!isReady())throw Error('Import current REG-STAT and ITEM_EANS first.');
  const numeric=/^\d+$/.test(term),bcode=numeric?normalizeBansal(term):null;
  const all=Object.entries(context().master.products).map(([code,p])=>({...p,code}));
  const norm=x=>String(x||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
  let products=bcode&&product(bcode)?[{...product(bcode),code:bcode}]:all.filter(p=>norm(p.name).includes(norm(term))).slice(0,12);
  if(!products.length&&numeric&&term.length<=2){N$('nLooseProduct').textContent='Searching by original WordArt machine code…';products=all.slice(0,5000);}
  if(!products.length)throw Error('Bansal CODE / name not found in current REG-STAT. No board can be generated for an unknown product.');
  N$('nLooseProduct').textContent=products.length===1?`REG-STAT: ${products[0].name} · Bansal CODE ${products[0].code}`:`${products.length} stock products found. Select the matching stock product and Word board below.`;
  const resp=await fetch('/api/loose/catalog',{cache:'no-store'});
  if(!resp.ok)throw Error('Original WordArt catalog unavailable. Check AUREM server status.');
  const catalog=(await resp.json()).boards||[];const options=[];
  for(const p of products){
   const matched=looseMappings[p.code];
   let candidates=matched?catalog.filter(b=>b.index===matched.boardIndex&&b.name===matched.boardName).map(board=>({board,score:1,reason:'Previously confirmed Bansal CODE mapping'})) : looseCandidates(p.name,catalog,numeric&&term.length<=2?term:'');
   // Machine-code searches with a very broad set of stock products may only show a few likely names.
   if(numeric&&term.length<=2&&!matched)candidates=candidates.filter(x=>x.reason.includes('machine code')&&looseCandidates(p.name,[x.board]).length);
   // Consult private semantic AI only for a real, uniquely resolved Bansal CODE with weak offline matches.
   // It returns suggestions, never an automatic code-to-board assignment.
   if(products.length===1&&!matched&&(candidates.length===0||candidates[0].score<.85)){
     try{const aiResp=await fetch('/api/loose/match',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:p.name,catalog:catalog.map(b=>({index:b.index,name:b.name}))})});
      if(aiResp.ok){const ai=await aiResp.json();for(const v of ai.candidates||[]){const board=catalog.find(b=>b.index===v.index);if(board&&!candidates.some(x=>x.board.index===board.index))candidates.push({board,score:v.score,reason:'AI suggestion: '+v.reason});}}}
     catch(e){/* Offline dictionary remains available; no guessed match. */}
   }
   for(const x of candidates){if(!options.some(o=>o.code===p.code&&o.board.index===x.board.index))options.push({code:p.code,stockName:p.name,board:x.board,score:x.score,reason:x.reason,saved:!!matched});}
  }
  if(!options.length&&products.length===1){
   // Never guess: user may inspect the entire ORIGINAL board catalog for one-time explicit confirmation.
   const p=products[0];for(const board of catalog)options.push({code:p.code,stockName:p.name,board,score:0,reason:'Manual catalog choice — verify against original Word board',saved:false});
  }
  if(!options.length)throw Error('No reliable product/board match. Enter the exact permanent Bansal CODE.');
  options.sort((a,b)=>Number(b.saved)-Number(a.saved)||b.score-a.score);
  looseSelection=null;N$('nLoosePricePanel').classList.add('hidden');
  const shown=options.slice(0,options.every(x=>x.score===0)?51:15);
  N$('nLooseResults').innerHTML=shown.map((o,i)=>`<div class="recent-item"><div><strong>${ne(o.board.name)}</strong><div class="subline">REG-STAT ${ne(o.stockName)} · Bansal ${ne(o.code)} · WordArt MACHINE ${ne(o.board.machineCode)} · ${ne(o.reason)}</div></div><div style="display:flex;gap:6px;flex-wrap:wrap"><button data-loose-preview="${i}">View original</button><button data-loose-match="${i}">${o.saved?'Use confirmed':'Confirm once'}</button></div></div>`).join('');
  N$('nLooseResults').querySelectorAll('[data-loose-preview]').forEach(btn=>btn.onclick=async()=>{try{
    const selected=shown[Number(btn.dataset.loosePreview)];
    const r=await fetch('/api/loose-board',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({index:selected.board.index})});
    if(!r.ok){const error=await r.json().catch(()=>({}));throw Error(error.error||'Cannot preview original WordArt board. Word export needs installed Microsoft Word on PC.');}
    const b=await r.blob(),url=URL.createObjectURL(b);window.open(url,'_blank');setTimeout(()=>URL.revokeObjectURL(url),120000);
   }catch(e){N$('nLooseMsg').textContent=e.message;N$('nLooseMsg').className='notice warn';}});
  N$('nLooseResults').querySelectorAll('[data-loose-match]').forEach(btn=>btn.onclick=async()=>{try{
   const selected=shown[Number(btn.dataset.looseMatch)];
   if(!selected.saved&&!confirm(`Confirm original WordArt "${selected.board.name}" for REG-STAT "${selected.stockName}" (Bansal ${selected.code})? This permanent mapping will be remembered.`))return;
   looseMappings[selected.code]={boardIndex:selected.board.index,boardName:selected.board.name,confirmedAt:Date.now()};
   await saveLooseMappings();looseSelection=selected;looseInfo();N$('nLooseMsg').textContent='Confirmed and remembered by unique Bansal CODE. Set selling price to export only this original WordArt board.';
  }catch(e){N$('nLooseMsg').textContent=e.message;}});
  if(shown.length===1&&shown[0].saved){looseSelection=shown[0];looseInfo();}
  N$('nLooseMsg').textContent=shown.length===1&&shown[0].saved?'Previously confirmed WordArt mapping restored.':`Showing ${shown.length} candidate(s). Confirm the correct original board once; no automatic guess.`;
 }catch(e){looseSelection=null;N$('nLoosePricePanel').classList.add('hidden');N$('nLooseResults').innerHTML='';N$('nLooseMsg').textContent=e.message;N$('nLooseMsg').className='notice warn'}});
 N$('nLooseBackup')?.addEventListener('click',()=>{const content=JSON.stringify({format:'AUREM_LOOSE_MAPPING_BACKUP',version:1,createdAt:new Date().toISOString(),mappings:looseMappings,prices:looseMemory},null,2);nDownload(new Blob([content],{type:'application/json'}),'AUREM_LOOSE_MAPPINGS_BACKUP.json');});
 N$('nLooseRestore')?.addEventListener('change',async e=>{try{const file=e.target.files[0];if(!file)return;if(file.size>3_000_000)throw Error('Backup too large');const backup=JSON.parse(await file.text());if(backup.format!=='AUREM_LOOSE_MAPPING_BACKUP'||backup.version!==1||!backup.mappings||!backup.prices)throw Error('Not a valid AUREM Loose Grocery backup.');
  if(!confirm('Restore confirmed Loose Grocery code mappings and custom prices from this backup? This merges records and can update older entries.'))return;
  const resp=await fetch('/api/loose/catalog',{cache:'no-store'});if(!resp.ok)throw Error('Cannot validate against original WordArt catalog.');const orig=(await resp.json()).boards;
  const accepted={};for(const [code,entry] of Object.entries(backup.mappings)){if(!/^\d{6,12}$/.test(code)||!entry||typeof entry!=='object')continue;const matched=orig.find(b=>b.index===entry.boardIndex&&b.name===entry.boardName);if(matched)accepted[code]={boardIndex:matched.index,boardName:matched.name,confirmedAt:entry.confirmedAt||Date.now()};}
  Object.assign(looseMappings,accepted);for(const [code,entry] of Object.entries(backup.prices))if(/^\d{6,12}$/.test(code)&&entry&&typeof entry==='object'&&/^\d{1,6}(?:\.\d{1,2})?$/.test(String(entry.lastPrice||'')))looseMemory[code]=entry;
  await saveLooseMappings();await saveLoose();N$('nLooseMsg').textContent=`Backup restored: ${Object.keys(accepted).length} confirmed mappings checked against original WordArt catalog.`;N$('nLooseMsg').className='notice good';
 }catch(err){N$('nLooseMsg').textContent='Backup restore failed: '+err.message;N$('nLooseMsg').className='notice warn';}finally{e.target.value='';}});
 N$('nLoosePrint')?.addEventListener('click',async()=>{try{
  if(!looseSelection)throw Error('Search and select your product first.');
  const raw=N$('nLoosePrice').value.trim(),value=Number(raw);if(!/^\d{1,6}(?:\.\d{1,2})?$/.test(raw)||value<=0)throw Error('Enter a positive selling price (up to 2 decimal places).');
  N$('nLooseMsg').textContent='Preparing the exact original WordArt board using Microsoft Word…';
  const res=await fetch('/api/loose-board',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({index:looseSelection.board.index,price:raw})});
  if(!res.ok){const info=await res.json().catch(()=>({}));throw Error(info.error||'WordArt single-board export failed.');}
  const blob=await res.blob();
  nDownload(blob,`AUREM_LOOSE_${looseSelection.code}.pdf`);
  const code=looseSelection.code;const previous=looseMemory[code]||{history:[]};looseMemory[code]={lastPrice:raw,when:Date.now(),history:[...(previous.history||[]).slice(-99),{at:Date.now(),price:raw,board:looseSelection.board.index}]};await saveLoose();looseInfo();
  N$('nLooseMsg').textContent='Single original WordArt board ready. Open the PDF and print manually. Custom price saved by Bansal CODE (export recorded, not proof that physical printing completed).';N$('nLooseMsg').className='notice good';
 }catch(e){N$('nLooseMsg').textContent=e.message;N$('nLooseMsg').className='notice warn'}});
 N$('nRoundBuild').addEventListener('click',async()=>{try{
  const raw=N$('nRoundPrice').value.trim(),rawQty=N$('nRoundQty').value.trim(),price=Number(raw),count=Number(rawQty);
  if(!raw||!Number.isFinite(price)||price<=0||!/^\d+(?:\.\d{1,2})?$/.test(raw))throw Error('Enter a valid positive price (maximum 2 decimal places).');
  if(!rawQty||!Number.isInteger(count)||count<1||count>150)throw Error('Number of boards must be a whole number from 1 to 150.');
  if(ns.roundPrices.length+count>150)throw Error('Maximum 150 round boards per batch. Print or clear first.');
  ns.roundRows??=[];ns.roundRows.push({price,count});ns.roundPrices.push(...Array(count).fill(price));ns.roundPage=Math.ceil(ns.roundPrices.length/15)-1;
  await saveN();N$('nRoundPrice').value='';N$('nRoundQty').value='';showRound();
 }catch(err){N$('nRoundMsg').textContent=err.message;N$('nRoundMsg').className='notice error'}});
 N$('nRoundRows').addEventListener('click',async e=>{const b=e.target.closest('[data-round-remove]');if(!b)return;const idx=Number(b.dataset.roundRemove);if(!ns.roundRows?.[idx])return;ns.roundRows.splice(idx,1);ns.roundPrices=ns.roundRows.flatMap(x=>Array(x.count).fill(x.price));ns.roundPage=0;await saveN();showRound()});
 N$('nRoundClear').addEventListener('click',async()=>{if(!confirm('Clear only the current Round Board list?'))return;ns.roundRows=[];ns.roundPrices=[];ns.roundPage=0;await saveN();showRound()});
 N$('nRoundPrev').addEventListener('click',()=>{ns.roundPage--;showRound()});N$('nRoundNext').addEventListener('click',()=>{ns.roundPage++;showRound()});N$('nRoundPrint').addEventListener('click',async()=>{const btn=N$('nRoundPrint');if(btn?.disabled)return;try{if(!ns.roundPrices?.length)throw Error('Add at least one round price board first.');if(typeof window!=='undefined'&&typeof window.auremEnsureOwnerAccess==='function'){const ok=await window.auremEnsureOwnerAccess();if(!ok)return;}const progress=(done,total)=>{if(done===1||done===total||done%5===0)nToast(`Preparing print · page ${done} of ${total}`)};if(window.AUREMNative?.printPdf){if(btn)btn.disabled=true;const t0=performance.now();const descriptors=roundBoardPdfDescriptors(ns.roundPrices);await exportDescriptorPdf({keyPrefix:'round',descriptors,planningMs:performance.now()-t0,onProgress:progress,action:'print',jobTitle:'AUREM ROUND BOARDS'});}else{await nPrint(Array.from({length:Math.ceil(ns.roundPrices.length/15)},(_,i)=>roundArt(ns.roundPrices,i*15)),'AUREM ROUND BOARDS',{button:btn});}}catch(e){nToast(e.message)}finally{if(btn)btn.disabled=false;}});N$('nRoundPdf').addEventListener('click',async()=>{const btn=N$('nRoundPdf');if(btn?.disabled)return;if(btn)btn.disabled=true;try{if(!ns.roundPrices?.length)throw Error('Add at least one round price board first.');if(typeof window!=='undefined'&&typeof window.auremEnsureOwnerAccess==='function'){const ok=await window.auremEnsureOwnerAccess();if(!ok)return;}const progress=(done,total)=>{if(done===1||done===total||done%5===0)nToast(`Preparing PDF · page ${done} of ${total}`)};const t0=performance.now();const descriptors=roundBoardPdfDescriptors(ns.roundPrices);await exportDescriptorPdf({keyPrefix:'round',descriptors,planningMs:performance.now()-t0,onProgress:progress,action:'save',fileName:'AUREM_ROUND_BOARDS.pdf'});}catch(e){nToast(e.message)}finally{if(btn)btn.disabled=false;}});N$('nRoundShareWa')?.addEventListener('click',async()=>{const btn=N$('nRoundShareWa');if(btn?.disabled)return;if(btn)btn.disabled=true;try{if(!ns.roundPrices?.length)throw Error('Add at least one round price board first.');if(typeof window!=='undefined'&&typeof window.auremEnsureOwnerAccess==='function'){const ok=await window.auremEnsureOwnerAccess();if(!ok)return;}const progress=(done,total)=>{if(done===1||done===total||done%5===0)nToast(`Preparing WhatsApp PDF · page ${done} of ${total}`)};const t0=performance.now();const descriptors=roundBoardPdfDescriptors(ns.roundPrices);await exportDescriptorPdf({keyPrefix:'round',descriptors,planningMs:performance.now()-t0,onProgress:progress,action:'share',fileName:'AUREM_ROUND_BOARDS.pdf',targetPackage:'whatsapp'});nToast(window.AUREMNative?.sharePdf?'Opening WhatsApp with PDF…':'WhatsApp sharing is active in installed app');}catch(e){nToast(e.message)}finally{if(btn)btn.disabled=false;}});
 N$('nReplicaFile')?.addEventListener('change',async e=>{try{const img=await nReplicaFileData(e.target.files[0]);ns.replica={image:img,output:'',orientation:'portrait'};N$('nReplicaPreview').innerHTML=`<img alt="Uploaded board photograph (automatic crop starting)" src="${img}" style="max-width:100%;max-height:390px;object-fit:contain">`;N$('nReplicaNotice').textContent='Image loaded. Automatically finding the poster and removing surroundings…';await saveN();await autoCropReplica();}catch(err){nToast(err.message)}});
 async function autoCropReplica(){try{if(location.protocol==='file:')throw Error('Smart Crop needs the AUREM desktop backend. Open AUREM using its desktop icon.');if(!ns.replica?.image)throw Error('Upload the original board photo first');N$('nReplicaNotice').textContent='Detecting the poster boundaries…';const res=await fetch('/api/replica/crop',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({image:ns.replica.image})});const data=await res.json();if(!res.ok)throw Error(data.error||'Smart crop failed');ns.replica.output=data.image;ns.replica.orientation=data.orientation;N$('nReplicaOrientation').value=data.orientation;N$('nReplicaPreview').innerHTML=replicaArt(ns.replica);N$('nReplicaNotice').textContent='Smart crop ready. Inspect the cropped board; use AI redesign to change its actual orientation.';await saveN()}catch(e){N$('nReplicaNotice').textContent='Automatic detection could not isolate the board: '+e.message+' Original photo will NOT be exported as a board.';N$('nReplicaPreview').innerHTML='<div class="notice warn">No safe board crop detected. Try a clearer photograph.</div>';ns.replica.output='';await saveN().catch(()=>{});}}
 N$('nReplicaCrop')?.addEventListener('click',autoCropReplica);
 N$('nReplicaRecompose')?.addEventListener('click',async()=>{try{if(!ns.replica?.output)throw Error('First smart crop the actual board.');const orient=N$('nReplicaOrientation')?.value||'portrait';N$('nReplicaNotice').textContent='AI is rebuilding the board composition in '+orient+'…';const res=await fetch('/api/ai/generate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({prompt:`Recreate the supplied advertising BOARD as faithfully as possible. Retain its graphic identity, colors, wording and artwork. Remove all surroundings and camera perspective. Layout the design itself in ${orient} orientation, NOT just on rotated paper. Do not invent prices or offers.`,reference:ns.replica.output,orientation:orient,refine:true})});const data=await res.json();if(!res.ok)throw Error(data.error||'AI redesign failed');ns.replica.output=data.image;ns.replica.orientation=orient;N$('nReplicaPreview').innerHTML=replicaArt(ns.replica);N$('nReplicaNotice').textContent='AI recomposition complete. Verify text, proportions, design accuracy and prices.';await saveN()}catch(e){N$('nReplicaNotice').textContent=e.message}});
 N$('nReplicaOrientation')?.addEventListener('change',()=>{if(ns.replica?.output&&N$('nReplicaOrientation')?.value!==ns.replica.orientation)N$('nReplicaNotice').textContent='Orientation changed: click AI redesign to recompose the actual board. Existing artwork remains unchanged until then.'});
 const replicaDescriptor=()=>{const svg=replicaArt(ns.replica),portrait=ns.replica?.orientation==='portrait',pwmm=portrait?210:297,phmm=portrait?297:210;return [{prefix:'replica',pwmm,phmm,boards:[{x:0,y:0,w:pwmm,h:phmm,svg}]}];};
 N$('nReplicaPrint')?.addEventListener('click',async()=>{const btn=N$('nReplicaPrint');if(btn?.disabled)return;try{if(!ns.replica?.output)throw Error('Smart crop the board before printing.');if(typeof window!=='undefined'&&typeof window.auremEnsureOwnerAccess==='function'){const ok=await window.auremEnsureOwnerAccess();if(!ok)return;}if(window.AUREMNative?.printPdf){if(btn)btn.disabled=true;await exportDescriptorPdf({keyPrefix:'nc_replica',descriptors:replicaDescriptor(),action:'print',jobTitle:'AUREM SMART BOARD REPLICA',forceWebViewFallback:true});}else{await nPrint([replicaArt(ns.replica)],'AUREM SMART BOARD REPLICA',{button:btn});}}catch(e){nToast(e.message)}finally{if(btn)btn.disabled=false;}});
 N$('nReplicaPDF')?.addEventListener('click',async()=>{const btn=N$('nReplicaPDF');if(btn?.disabled)return;if(btn)btn.disabled=true;try{if(!ns.replica?.output)throw Error('Smart crop the board before printing.');if(typeof window!=='undefined'&&typeof window.auremEnsureOwnerAccess==='function'){const ok=await window.auremEnsureOwnerAccess();if(!ok)return;}await exportDescriptorPdf({keyPrefix:'nc_replica',descriptors:replicaDescriptor(),action:'save',fileName:'AUREM_SMART_BOARD_REPLICA.pdf',forceWebViewFallback:true});}catch(e){nToast(e.message)}finally{if(btn)btn.disabled=false;}});

 }
 window.addEventListener('aurem-master-updated',()=>{if(readyDone)renderN();});
 window.addEventListener('aurem-data-cleared',e=>{const groups=e.detail.selected||[];if(groups.includes('noncore')){ns.selected={};ns.pending={};selCode=null;}if(groups.includes('custom')){ns.roundRows=[];ns.roundPrices=[];ns.replica=null;looseMemory={};looseSelection=null;N$('nLooseResults').innerHTML='';N$('nLoosePricePanel').classList.add('hidden');N$('nReplicaPreview').innerHTML='<div class="notice">No saved replica. Upload a new photo.</div>';showRound();}if(groups.includes('history'))history=[];renderN();});
 window.auremRenderNonCoreHistory=renderNonCorePrintHistory;
 window.__auremNonCorePracticeHooks={snapshot:()=>structuredClone(ns),restore:snap=>{if(snap)ns=snap;selCode=null;if(readyDone){renderN();showRound();}}};
 mountEvents();placeEditor();mountStudio();mountNotebookBoards({getContext, nToast, saveBlob: nDownload, printPdf: nPrint, renderPdf: nPdf});mountLooseGrocery({containerId: 'looseGroceryMount', getContext, nToast, saveBlob: nDownload, printPdf: nPrint, renderPdf: nPdf});mountSmartReplica({containerId: 'smartReplicaMount', nToast, saveBlob: nDownload, printPdf: nPrint, renderPdf: nPdf});loadN().then(()=>{readyDone=true;showRound();h.querySelectorAll('input[name=nPaper]').forEach(x=>x.checked=x.value===ns.paper);h.querySelectorAll('input[name=nLayout]').forEach(x=>x.checked=x.value===ns.layout);renderN();renderNonCorePrintHistory();});
}
