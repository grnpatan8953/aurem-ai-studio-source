/* AUREM board layout V2. Existing Core artwork and geometry preserved. */
import {money,unitPrice} from './core.js';
import {RS_SHAPE,OFF_SHAPE} from './rsoft_shapes.js';
import {NUMBER_SHAPES} from './number_shapes.js';
const esc=s=>String(s??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[ch]));
const FONT_NUMBER="'AuremSerif','AuremSans','DejaVu Serif','Georgia','Times New Roman',serif";
const FONT_NAME="'AuremCondensed','AuremSans','AuremGujarati','Arial Narrow','Liberation Sans Narrow','DejaVu Sans Condensed','Arial',sans-serif";
const FONT_PROMO="'AuremSerif','AuremSans','Georgia','DejaVu Serif','Times New Roman',serif";
const FONT_FOOT="'AuremSerif','AuremSans','Georgia','DejaVu Serif','Times New Roman',serif";
// Footer-only digit treatment. Main offer numeral paths and all name fonts are unchanged.
const FONT_FOOT_DIGITS="'AuremSans','AuremCondensed','Arial Black','DejaVu Sans','Liberation Sans',Arial,sans-serif";
export const FORMAT_SIZE={'1/20':{cols:4,rows:5,portrait:false},'1/9':{cols:3,rows:3,portrait:false},'1/8':{cols:2,rows:4,portrait:true},'1/4':{cols:2,rows:2,portrait:false},'1/3':{cols:1,rows:3,portrait:true},'1/2':{cols:1,rows:2,portrait:true},'1/1':{cols:1,rows:1,portrait:false}};
export const sizeSpec=size=>FORMAT_SIZE[size]||FORMAT_SIZE['1/8'];
export const SAFE_PAGE_INSET_MM=3;
export const REDUCED_BOARD_SCALE=0.90;
export const REDUCED_BOARD_SIZES=new Set(['1/1','1/4','1/8','1/20']);
export const boardSizeScale=size=>REDUCED_BOARD_SIZES.has(size)?REDUCED_BOARD_SCALE:1;
export const sheetDimensionsMm=portrait=>({w:portrait?210:297,h:portrait?297:210});
export function safeAreaGuideSvg(pwmm,phmm,insetMm=SAFE_PAGE_INSET_MM){
 const m=Math.max(0,Number(insetMm)||0);
 if(m<=0||pwmm<=2*m||phmm<=2*m)return '';
 return `<g data-preview-guide="safe-area" pointer-events="none"><rect x="${m}" y="${m}" width="${(pwmm-2*m).toFixed(2)}" height="${(phmm-2*m).toFixed(2)}" fill="none" stroke="#64748b" stroke-opacity="0.55" stroke-width="0.4" stroke-dasharray="2.4 1.6"/></g>`;
}
let ctx;
function measure(text,fontSize,fontFamily=FONT_NAME){try{ctx??=document.createElement('canvas').getContext('2d');ctx.font=`900 ${fontSize}px ${fontFamily}`;return ctx.measureText(String(text)).width}catch{return String(text).length*fontSize*.64}}
function txt(text,x,y,size,opts={}){
 const {family=FONT_NAME,anchor='start',weight=900,stroke=0,attrs='',targetWidth}=opts;
 const measured=Math.max(1,measure(text,size,family));
 // SVG textLength provides the measured, fixed-zone number scaling that R-Soft exhibits.
 const length=targetWidth?` textLength="${targetWidth.toFixed(2)}" lengthAdjust="spacingAndGlyphs"`:'';
 return `<text x="${x.toFixed(2)}" y="${y.toFixed(2)}" fill="#000" font-family="${family}" font-size="${size.toFixed(2)}" font-weight="${weight}" text-anchor="${anchor}"${length} ${stroke?`stroke="#000" stroke-width="${stroke}" paint-order="stroke"`:''} ${attrs}>${esc(text)}</text>`;
}
// The MRP/Price/boxed unit figures use a clean, compact bold font, while
// their labels retain the original V3 typeface and every original baseline.
// A natural-width <tspan> is used instead of changing or retracing offer numerals.
function footerDigitSegments(value){
 const str=String(value);
 return str.replace(/(\d[\d,.]*)/g,(m)=>`<tspan font-family="${FONT_FOOT_DIGITS}" font-size="1.055em" font-weight="900" stroke-width="1.05">${esc(m)}</tspan>`).replace(/^/, '');
}
function footerWidth(value,size,family){
 const str=String(value);let width=0,last=0;
 for(const m of str.matchAll(/\d[\d,.]*/g)){
  width+=measure(str.slice(last,m.index),size,family);
  width+=measure(m[0],size*1.055,FONT_FOOT_DIGITS);
  last=m.index+m[0].length;
 }
 width+=measure(str.slice(last),size,family);
 return width;
}
function footerText(value,x,y,size,opts={}){
 const {family=FONT_FOOT,anchor='start',stroke=1.7,attrs='',maxWidth,targetWidth}=opts;
 const content=footerDigitSegments(esc(value));
 // For this font-sensitive SVG label, shrink *horizontally only* if the
 // original footer slot would otherwise overflow. Never alter print geometry.
 const natural=footerWidth(value,size,family);
 const allowed=maxWidth??targetWidth;
 const drawW=allowed?Math.min(natural,allowed):natural;
 const fitted=allowed?` textLength="${drawW.toFixed(2)}" lengthAdjust="spacingAndGlyphs"`:'';
 return `<text x="${x.toFixed(2)}" y="${y.toFixed(2)}" fill="#000" font-family="${family}" font-size="${size.toFixed(2)}" font-weight="900" text-anchor="${anchor}" aria-label="${esc(value)}"${fitted} ${stroke?`stroke="#000" stroke-width="${stroke}" paint-order="stroke"`:''} ${attrs}>${content}</text>`;
}
function shape(asset,x,y,width,height,attrs=''){
 return `<g ${attrs} transform="translate(${x.toFixed(2)} ${y.toFixed(2)}) scale(${(width/asset.width).toFixed(6)} ${(height/asset.height).toFixed(6)})"><path d="${asset.d}" fill="black" fill-rule="evenodd"/></g>`;
}
const pad=s=>String(s??'').trim().replace(/\s+/g,' ');
function nameBand(n,W,H){
 n=pad(n);if(!n)return {svg:'',overflow:true,lines:[]};
 const wide=W*.952,origFont=H*.191, twoFont=H*.095;
 // Preserve V2's accepted name region, switching ONLY to classic condensed sans letterforms.
 // Break only if it would require excessive horizontal compression. Maximum two lines.
 const singleWidth=measure(n,origFont);
 const chooseSingle=singleWidth/wide<3.25;
 if(chooseSingle){
   return {svg:txt(n,W/2,H*.700,origFont,{anchor:'middle',targetWidth:wide,stroke:2.7,attrs:'data-zone="product-name"'}),overflow:false,lines:[n]};
 }
 const words=n.split(' ');let best=null;
 for(let i=1;i<words.length;i++){
  const a=words.slice(0,i).join(' '),b=words.slice(i).join(' '),wa=measure(a,twoFont),wb=measure(b,twoFont);
  const worst=Math.max(wa,wb)/wide,balance=Math.abs(wa-wb)/wide;
  const cost=worst+balance*.12;
  if(!best||cost<best.cost)best={a,b,wa,wb,worst,cost};
 }
 if(!best||best.worst>3.25)return{svg:'',overflow:true,lines:[]};
 const one=txt(best.a,W/2,H*.620,twoFont,{anchor:'middle',targetWidth:Math.min(wide,Math.max(wide*.67,best.wa)),stroke:1.1,attrs:'data-zone="product-name"'});
 const two=txt(best.b,W/2,H*.724,twoFont,{anchor:'middle',targetWidth:Math.min(wide,Math.max(wide*.67,best.wb)),stroke:1.1,attrs:'data-zone="product-name"'});
 return {svg:one+two,overflow:false,lines:[best.a,best.b]};
}
function footer(p,fmt,W,H){
 const left=fmt.hideMrp?'':`MRP ₹ ${money(fmt.mrpCents)}`;
 const right=['₹ OFF','% OFF'].includes(fmt.format)?`Price ₹ ${money(fmt.spCents)}`:'';
 // Original PPT: footer's raster band starts at 77.9% and has ~12% height.
 const base=H*.116,y=H*.842;
 if(!left&&!right)return{svg:'',overflow:false};
 if(right){
  const span=Math.max(1,footerWidth(left,base,FONT_FOOT)+footerWidth(right,base,FONT_FOOT));
  const w=W*.86;const factor=Math.min(1,w/span,(W*.430)/Math.max(1,footerWidth(left,base,FONT_FOOT)),(W*.430)/Math.max(1,footerWidth(right,base,FONT_FOOT)));
  const size=base*factor;
  return{svg:footerText(left,W*.032,y,size,{family:FONT_FOOT,stroke:1.7,attrs:'data-zone="footer"',maxWidth:W*.43})+footerText(right,W*.970,y,size,{family:FONT_FOOT,anchor:'end',stroke:1.7,attrs:'data-zone="footer"',maxWidth:W*.43}),overflow:false};
 }
 return {svg:footerText(left,W/2,y,base,{family:FONT_FOOT,anchor:'middle',stroke:1.7,attrs:'data-zone="footer"',maxWidth:W*.91}),overflow:false};
}
function ribbon(str,W,H){
 // Upper-left angled text ribbon, sized to stay clear of main glyphs.
 const rw=W*.25,rh=H*.081,fs=H*.032;
 const inner=`<rect x="0" y="0" width="${rw}" height="${rh}" fill="white" stroke="#000" stroke-width="3.5"/>${txt(str,rw/2,rh*.70,fs,{family:FONT_FOOT,anchor:'middle',targetWidth:rw*.94,stroke:.4})}`;
 return `<g data-zone="ribbon" transform="translate(${W*.029} ${H*.288}) rotate(-35)">${inner}</g>`;
}

// SVG path numerals prevent platform font substitution and fill the same measured slot for all digit counts.
function numericArt(text,x,y,w,h){
 const chars=String(text).split('');let cursor=0,minx=Infinity,miny=Infinity,maxx=-Infinity,maxy=-Infinity;
 const parts=[];
 for(const c of chars){const g=NUMBER_SHAPES[c];if(!g)return txt(text,x+w/2,y+h,h*.5,{family:FONT_NUMBER,anchor:'middle',targetWidth:w});
  const [x0,y0,x1,y1]=g.bounds;minx=Math.min(minx,cursor+x0);maxx=Math.max(maxx,cursor+x1);miny=Math.min(miny,y0);maxy=Math.max(maxy,y1);
  parts.push(`<path d="${g.d}" transform="translate(${cursor} 0)" fill="black"/>`);cursor+=g.advance;
 }
 const iw=Math.max(1,maxx-minx),ih=Math.max(1,maxy-miny);
 return `<g data-zone="offer-number" transform="translate(${x.toFixed(3)} ${(y+h).toFixed(3)}) scale(${(w/iw).toFixed(7)} ${(-h/ih).toFixed(7)}) translate(${-minx} ${-miny})">${parts.join('')}</g>`;
}

function offer(p,fmt,W,H){
 if(fmt.format==='B1G1'||fmt.format==='B1G2'||fmt.format==='B2G2'){
  const buyNum=fmt.format==='B2G2'?'2':'1';
  const num=(fmt.format==='B1G2'||fmt.format==='B2G2')?'2':'1';
  const fs=H*.292;
  const width=W*.56;
  return {svg:txt('BUY '+buyNum,W*.555,H*.287,fs,{family:FONT_PROMO,anchor:'middle',targetWidth:width,stroke:3.8,attrs:'data-zone="offer"'})+
              txt('GET '+num,W*.555,H*.535,fs,{family:FONT_PROMO,anchor:'middle',targetWidth:width,stroke:3.8,attrs:'data-zone="offer"'})+
              txt('FREE',W*.980,H*.525,H*.123,{family:FONT_PROMO,anchor:'end',targetWidth:W*.14,stroke:1.5,attrs:'data-zone="offer"'}),overflow:false};
 }
 const format=fmt.format,only=format==='ONLY',pct=format==='% OFF';
 const number=pct?`${fmt.value}%`:only?money(fmt.spCents):money(fmt.diffCents);
 // Position derived from PPT: rupee x 14-26%, number x 30-75%, Off x 77-99%.
 const x=W*.308,nw=W*.438,baseline=H*.465;
 const numeric=numericArt(number,x,H*.069,nw,H*.421);
 const currency=pct?'':shape(RS_SHAPE,W*.146,H*.290,W*.115,H*.204,'data-zone="currency"');
 let qualifier='';
 if(only){qualifier=txt('ONLY',W*.985,H*.478,H*.129,{family:FONT_FOOT,anchor:'end',targetWidth:W*.225,stroke:2.2,attrs:'data-zone="qualifier"'});}
 else {qualifier=shape(OFF_SHAPE,W*.768,H*.389,W*.213,H*.149,'data-zone="qualifier"');}
 return {svg:currency+numeric+qualifier,overflow:false};
}
function focusStar(W,H,small=false){
 // Measured from the user's blue placement mark and R-Soft reference.
 // Larger, but safely inside the original border and clear of BUY/GET text.
 const r=Math.min(W*(small?.035:.032),H*(small?.070:.060));
 const x=W*.900, y=H*(small?.112:.099);let points='';
 for(let i=0;i<10;i++){const a=-Math.PI/2+i*Math.PI/5,rr=i%2?r*.45:r;points+=`${(x+rr*Math.cos(a)).toFixed(3)},${(y+rr*Math.sin(a)).toFixed(3)} `;}
 return `<polygon data-zone="focus" points="${points}" fill="#000" stroke="#fff" stroke-width="3"/>`;
}
function compactName(str,W,H){
 const n=pad(str), max=W*.92,base=H*.194;
 if(!n)return{svg:'',overflow:true,lines:[]};
 // The real R-Soft 1/20 uses one crisp, bold centered line where feasible without over-stretching short names.
 const mw=Math.max(1,measure(n,base,FONT_PROMO));
 if(mw/max<4.8){
  const targetWidth=mw>max?max:undefined;
  return {svg:txt(n,W/2,H*.724,base,{family:FONT_PROMO,anchor:'middle',targetWidth,stroke:2.0,attrs:'data-zone="product-name"'}),overflow:false,lines:[n]};
 }
 const words=n.split(/\s+/);let candidate=null;
 for(let i=1;i<words.length;i++){
  const a=words.slice(0,i).join(' '),b=words.slice(i).join(' ');
  const wa=measure(a,base*.58,FONT_PROMO),wb=measure(b,base*.58,FONT_PROMO);
  const v=Math.max(wa,wb);
  if(!candidate||v<candidate.v)candidate={a,b,wa,wb,v};
 }
 if(!candidate||candidate.v/max>4.8)return{svg:'',overflow:true,lines:[]};
 const twA=candidate.wa>max?max:undefined;
 const twB=candidate.wb>max?max:undefined;
 return{svg:txt(candidate.a,W/2,H*.650,base*.58,{family:FONT_PROMO,anchor:'middle',targetWidth:twA,stroke:1.4,attrs:'data-zone="product-name"'})+txt(candidate.b,W/2,H*.746,base*.58,{family:FONT_PROMO,anchor:'middle',targetWidth:twB,stroke:1.4,attrs:'data-zone="product-name"'}),overflow:false,lines:[candidate.a,candidate.b]};
}
// Mahir's Style is an OPT-IN 1/20 buy/get footer experiment.
// It is deliberately disconnected from the original 1/20 Standard renderer.
// In particular it cannot alter the main BUY/GET artwork, product name, star,
// board dimensions, spacing rules for other sizes, or any R-Soft-style number.
function mahir20Footer(product,fmt,choice,W,H){
 const mrp=`MRP ₹ ${money(fmt.mrpCents)}/-`;
 const per=unitPrice(product,fmt,choice);
 if(!per||per.unit!=='PCS')return null;
 const unit=`₹${money(per.amount)} PER PCS`;
 const box={x:W*.534,y:H*.810,w:W*.433,h:H*.151};
 const mrpSize=H*.139; // retain the original 1/20 MRP font height
 const leftSpace=box.x-W*.039-W*.018;
 const leftWidth=Math.max(1,footerWidth(mrp,mrpSize,FONT_PROMO));
 // Scaling, if needed, is only horizontal inside this optional mode.
 // Existing baseline styles and font sizes are never changed.
 const leftFit=Math.min(leftWidth,leftSpace);
 const mrpArt=footerText(mrp,W*.039,H*.912,mrpSize,{family:FONT_PROMO,maxWidth:leftFit,stroke:1.9,attrs:'data-zone="mahir-mrp"'});
 const unitSize=H*.120;
 const unitSpace=box.w*.932;
 const unitWidth=Math.max(1,footerWidth(unit,unitSize,FONT_PROMO));
 const textWidth=Math.min(unitWidth,unitSpace);
 const boxArt=`<rect data-zone="mahir-per-pcs-box" x="${box.x.toFixed(2)}" y="${box.y.toFixed(2)}" width="${box.w.toFixed(2)}" height="${box.h.toFixed(2)}" fill="none" stroke="#000" stroke-width="4"/>`;
 const labelArt=footerText(unit,box.x+box.w/2,box.y+box.h*.780,unitSize,{family:FONT_PROMO,anchor:'middle',maxWidth:textWidth,stroke:2.1,attrs:'data-zone="mahir-per-pcs"'});
 return mrpArt+boxArt+labelArt;
}

function compactBoardSvg(product,fmt,choice,{watermark=false}={}){
 const W=1400,H=780;
 const b1=['B1G1','B1G2','B2G2'].includes(fmt.format);
 const nm=compactName(choice.name||product.name,W,H);
 let main='';
 if(b1){
  const buyNum=fmt.format==='B2G2'?'2':'1';
  const num=(fmt.format==='B1G2'||fmt.format==='B2G2')?'2':'1';
  main=txt('BUY '+buyNum,W*.43,H*.248,H*.305,{family:FONT_PROMO,anchor:'middle',targetWidth:W*.66,stroke:3.5})+
       txt('GET '+num,W*.43,H*.518,H*.305,{family:FONT_PROMO,anchor:'middle',targetWidth:W*.66,stroke:3.5})+
       txt('FREE',W*.956,H*.518,H*.135,{family:FONT_PROMO,anchor:'end',targetWidth:W*.17,stroke:1.8});
 }else{
  const pct=fmt.format==='% OFF',only=fmt.format==='ONLY';
  const val=pct?String(fmt.value)+'%':money(only?fmt.spCents:fmt.diffCents);
  // Digit-count independent: align rupee, offer numeral, and qualifier to a single crisp visual baseline (H*.484).
  const zoneX=pct?W*.085:W*.210, zoneW=pct?W*.680:W*.575, zoneH=H*.452;
  const drawW=val.replace(/[^0-9]/g,'').length===1?Math.min(zoneW,zoneH*1.20):zoneW;
  const numeric=numericArt(val,zoneX+(zoneW-drawW)/2,H*.032,drawW,zoneH);
  const rupee=pct?'':shape(RS_SHAPE,W*.036,H*.258,W*.155,H*.226,'data-zone="currency"');
  const qualifier=txt(only?'ONLY':'off',W*.968,H*.482,H*.146,{family:FONT_PROMO,anchor:'end',targetWidth:W*.168,stroke:1.4,attrs:'data-zone="qualifier"'});
  main=rupee+numeric+qualifier;
 }
 const footText=b1?`MRP ₹ ${money(fmt.mrpCents)}/-`:'';
 const mahir=b1&&choice.style20==='mahir';
 let foot='';
 if(mahir){
  foot=mahir20Footer(product,fmt,choice,W,H);
 }else if(b1){
  foot=footerText(footText,W/2,H*.899,H*.139,{family:FONT_PROMO,anchor:'middle',maxWidth:W*.70,stroke:1.9,attrs:'data-zone="compact-footer"'});
 }else{
  const leftFoot=fmt.hideMrp?'':`MRP ₹ ${money(fmt.mrpCents)}`;
  const hasRight=['₹ OFF','% OFF'].includes(fmt.format);
  const rightFoot=hasRight?`Price ₹ ${money(fmt.spCents)}`:'';
  const fBase=H*.124,fY=H*.904;
  if(leftFoot&&rightFoot){
   const span=Math.max(1,footerWidth(leftFoot,fBase,FONT_PROMO)+footerWidth(rightFoot,fBase,FONT_PROMO));
   const factor=Math.min(1,(W*.86)/span,(W*.43)/Math.max(1,footerWidth(leftFoot,fBase,FONT_PROMO)),(W*.43)/Math.max(1,footerWidth(rightFoot,fBase,FONT_PROMO)));
   const fSize=fBase*factor;
   foot=footerText(leftFoot,W*.036,fY,fSize,{family:FONT_PROMO,maxWidth:W*.43,stroke:1.6,attrs:'data-zone="compact-footer"'})+
        footerText(rightFoot,W*.964,fY,fSize,{family:FONT_PROMO,anchor:'end',maxWidth:W*.43,stroke:1.6,attrs:'data-zone="compact-footer"'});
  }else if(leftFoot){
   foot=footerText(leftFoot,W/2,fY,fBase,{family:FONT_PROMO,anchor:'middle',maxWidth:W*.88,stroke:1.6,attrs:'data-zone="compact-footer"'});
  }else if(rightFoot){
   foot=footerText(rightFoot,W/2,fY,fBase,{family:FONT_PROMO,anchor:'middle',maxWidth:W*.88,stroke:1.6,attrs:'data-zone="compact-footer"'});
  }
 }
 const watermarkSvg='';
 // The 1/20 specific exception: NO per-unit ribbon, not even for B1G1/B1G2.
 const art=`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="white"/><rect x="7" y="7" width="${W-14}" height="${H-14}" fill="none" stroke="black" stroke-width="10"/>${main}${nm.svg}${foot}${fmt.focus?focusStar(W,H,true):''}${watermarkSvg}</svg>`;
 return{svg:art,width:W,height:H,overflow:nm.overflow,lines:nm.lines,unit:mahir?unitPrice(product,fmt,choice):null};
}

export function boardSvg(product,fmt,choice={size:'1/8'},{watermark=false}={}){
 const W=choice.size==='1/3'?1400:1000,H=choice.size==='1/3'?660:705;
 if(fmt.error)return{svg:'',width:W,height:H,overflow:true};
 if(choice.size==='1/20')return compactBoardSvg(product,fmt,choice,{watermark});
 const name=nameBand(choice.name||product.name,W,H),foot=footer(product,fmt,W,H),main=offer(product,fmt,W,H);
 const unit=unitPrice(product,fmt,choice);
 const unitSvg=unit?ribbon(`₹ ${money(unit.amount)} Per ${unit.unit.toLowerCase()}`,W,H):'';
 const warn='';
 const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="white"/><rect x="9" y="9" width="${W-18}" height="${H-18}" fill="none" stroke="#000" stroke-width="14"/>${main.svg}${unitSvg}${name.svg}${foot.svg}${fmt.focus?focusStar(W,H):''}${warn}</svg>`;
 return {svg,width:W,height:H,overflow:main.overflow||name.overflow||foot.overflow,lines:name.lines,unit};
}
export function pagePlan(selections){
 const groups=new Map();for(const item of selections){const size=item.choice.size||'1/8';if(!FORMAT_SIZE[size])throw Error('Unknown board size');const n=Number(item.choice.copies);if(!Number.isInteger(n)||n<1||n>300)throw Error('Copies must be a whole number 1 to 300');if(!groups.has(size))groups.set(size,[]);for(let i=0;i<n;i++)groups.get(size).push(item)}
 const pages=[];for(const[size,items]of groups){const g=sizeSpec(size);for(let j=0;j<items.length;j+=g.cols*g.rows)pages.push({...g,size,items:items.slice(j,j+g.cols*g.rows)})}return pages;
}
export function computePageBoardPlacements(page,safeInsetMm=SAFE_PAGE_INSET_MM){
 const {w:W,h:H}=sheetDimensionsMm(!!page.portrait);
 if(page.mode==='saver'||page.saver){
  return (page.items||[]).map(item=>{
   const r=item.rect||item;
   return {x:Number(r.x)||0,y:Number(r.y)||0,w:Number(r.w)||0,h:Number(r.h)||0};
  });
 }
 const cols=Math.max(1,Number(page.cols)||1),rows=Math.max(1,Number(page.rows)||1);
 const size=page.size||'1/8';
 const scale=boardSizeScale(size);
 const rawW=(W/cols)*scale,rawH=(H/rows)*scale;
 const inset=Math.max(0,Number(safeInsetMm)||0);
 const safeW=Math.max(1,W-2*inset),safeH=Math.max(1,H-2*inset);
 const reqW=cols*rawW,reqH=rows*rawH;
 const EPS=1e-6;
 // Apply at most ONE uniform aspect-preserving fit factor, and only when the grid exceeds the safe area.
 const fit=(reqW>safeW+EPS||reqH>safeH+EPS)?Math.min(safeW/reqW,safeH/reqH):1;
 const bw=rawW*fit,bh=rawH*fit;
 const slotW=safeW/cols,slotH=safeH/rows;
 const items=page.items||[];
 const count=items.length;
 const usedCols=count>0?Math.min(cols,count):1;
 const usedRows=count>0?Math.min(rows,Math.ceil(count/cols)):1;
 const originX=inset+(safeW-usedCols*slotW)*0.5;
 const originY=inset+(safeH-usedRows*slotH)*0.5;
 return items.map((_,i)=>{
  const col=i%cols,row=Math.floor(i/cols);
  const x=originX+col*slotW+(slotW-bw)*0.5;
  const y=originY+row*slotH+(slotH-bh)*0.5;
  return {x,y,w:bw,h:bh};
 });
}
export function a4Svg(page,{watermark=false,showSafeGuide=false,interactive=false}={}){
 const {w:W,h:H}=sheetDimensionsMm(!!page.portrait);
 const rects=computePageBoardPlacements(page);
 let art=`<rect width="${W}" height="${H}" fill="white"/>`;
 (page.items||[]).forEach((item,i)=>{
  const b=boardSvg(item.product,item.format,item.choice,{watermark});
  const r=rects[i]||{x:0,y:0,w:W,h:H};
  const key=String(item.product?.code??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
  const editAttr=interactive&&key?` data-preview-edit-key="${key}" style="cursor:pointer"`:'';
  art+=b.svg.replace(/^<svg[^>]+>/,`<svg x="${r.x.toFixed(4)}" y="${r.y.toFixed(4)}" width="${r.w.toFixed(4)}" height="${r.h.toFixed(4)}" viewBox="0 0 ${b.width} ${b.height}" preserveAspectRatio="none"${editAttr}>`);
 });
 if(showSafeGuide)art+=safeAreaGuideSvg(W,H);
 return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}mm" height="${H}mm" viewBox="0 0 ${W} ${H}" aria-label="A4 printable layout">${art}</svg>`;
}
// Page Saver operates on complete physical board rectangles; it never distorts or rotates artwork.
export function boardPhysicalSize(size,specOverride=null){
 const g=specOverride||sizeSpec(size),{w:W,h:H}=sheetDimensionsMm(!!g.portrait);
 const scale=boardSizeScale(size);
 return{w:(W/g.cols)*scale,h:(H/g.rows)*scale,portrait:!!g.portrait,scale};
}
const PINK_CORE_FORMATS=new Set(['B1G1','B1G2','B2G2']);
export function paperGroup(item){
 const fmt=String(item?.format?.format||'').trim().toUpperCase();
 if(PINK_CORE_FORMATS.has(fmt))return 'PINK';
 return item?.format?.focus?'YELLOW':'WHITE';
}
export function filterCoreBoardItems(items,{sizes=null,types=null}={}){
 const list=Array.isArray(items)?items:[];
 const sizeSet=sizes&&sizes.size?sizes:null;
 const typeSet=types&&types.size?types:null;
 if(!sizeSet&&!typeSet)return list;
 return list.filter(item=>{
  if(sizeSet&&!sizeSet.has(item?.choice?.size))return false;
  if(typeSet&&!typeSet.has(String(item?.format?.format||'').trim()))return false;
  return true;
 });
}
export function planByPaper(items,mode='standard',margin=SAFE_PAGE_INSET_MM){
 const out=[];
 for(const color of ['WHITE','YELLOW','PINK']){
  const group=items.filter(x=>paperGroup(x)===color);if(!group.length)continue;
  const pages=mode==='saver'?pageSaverPlan(group,margin):pagePlan(group);
  for(const p of pages)out.push({...p,paper:color,mode});
 }
 return out;
}
export function packMixedBoardsA4(entries,margin=SAFE_PAGE_INSET_MM){
 if(![0,1,2,3].includes(Number(margin)))throw Error('Unsupported printer margin');
 const safeInset=Math.max(SAFE_PAGE_INSET_MM,Number(margin)||0),EPS=1e-6;
 const items=entries.map((entry,idx)=>({
  entry,
  w:entry.phys.w,
  h:entry.phys.h,
  portrait:!!entry.phys.portrait,
  idx
 }));
 let hasEdgeToEdgeItem=false;
 for(const it of items){
  const fitsSafePort=it.w<=210-2*safeInset+EPS&&it.h<=297-2*safeInset+EPS;
  const fitsSafeLand=it.w<=297-2*safeInset+EPS&&it.h<=210-2*safeInset+EPS;
  const fitsFullPort=it.w<=210+EPS&&it.h<=297+EPS;
  const fitsFullLand=it.w<=297+EPS&&it.h<=210+EPS;
  if(!fitsFullPort&&!fitsFullLand){
   const szLabel=it.entry?.choice?.size||`${it.w}x${it.h}mm`;
   throw Error(`A ${szLabel} board cannot fit on an A4 sheet.`);
  }
  if(!fitsSafePort&&!fitsSafeLand)hasEdgeToEdgeItem=true;
  if(!it.entry?.phys?.scale||it.entry.phys.scale>=1-1e-6)hasEdgeToEdgeItem=true;
 }
 let queue=items.slice().sort((a,b)=>(b.w*b.h-a.w*a.h)||(b.w-a.w)||(b.h-a.h)||(a.idx-b.idx));
 const binMargin=hasEdgeToEdgeItem?0:safeInset;
 const createBin=portrait=>{
  const W=portrait?210:297,H=portrait?297:210;
  return{portrait,W,H,free:[{x:binMargin,y:binMargin,w:W-2*binMargin,h:H-2*binMargin}],placements:[]};
 };
 const overlaps=(a,b)=>!(a.x>=b.x+b.w-EPS||a.x+a.w<=b.x+EPS||a.y>=b.y+b.h-EPS||a.y+a.h<=b.y+EPS);
 const pruneContained=free=>{
  const out=[];
  for(let i=0;i<free.length;i++){
   const a=free[i];
   if(a.w<=EPS||a.h<=EPS)continue;
   let contained=false;
   for(let j=0;j<free.length;j++){
    if(i===j)continue;
    const b=free[j];
    if(a.x>=b.x-EPS&&a.y>=b.y-EPS&&a.x+a.w<=b.x+b.w+EPS&&a.y+a.h<=b.y+b.h+EPS){
     if(j<i||a.w<b.w-EPS||a.h<b.h-EPS){contained=true;break;}
    }
   }
   if(!contained)out.push(a);
  }
  return out;
 };
 const findBestRect=(bin,bw,bh)=>{
  let best=null,bestShort=Infinity,bestLong=Infinity;
  for(const r of bin.free){
   if(bw>r.w+EPS||bh>r.h+EPS)continue;
   const lx=Math.max(0,r.w-bw),ly=Math.max(0,r.h-bh);
   const shortSide=Math.min(lx,ly),longSide=Math.max(lx,ly);
   if(
    shortSide<bestShort-EPS||
    (Math.abs(shortSide-bestShort)<=EPS&&longSide<bestLong-EPS)||
    (Math.abs(shortSide-bestShort)<=EPS&&Math.abs(longSide-bestLong)<=EPS&&best&&(r.y<best.y-EPS||(Math.abs(r.y-best.y)<=EPS&&r.x<best.x-EPS)))
   ){
    bestShort=shortSide;bestLong=longSide;best={x:r.x,y:r.y,w:bw,h:bh};
   }
  }
  return best;
 };
 const placeRect=(bin,item,rect)=>{
  const nextFree=[];
  for(const f of bin.free){
   if(!overlaps(f,rect)){nextFree.push(f);continue;}
   if(rect.y>f.y+EPS)nextFree.push({x:f.x,y:f.y,w:f.w,h:rect.y-f.y});
   if(rect.y+rect.h<f.y+f.h-EPS)nextFree.push({x:f.x,y:rect.y+rect.h,w:f.w,h:(f.y+f.h)-(rect.y+rect.h)});
   if(rect.x>f.x+EPS)nextFree.push({x:f.x,y:f.y,w:rect.x-f.x,h:f.h});
   if(rect.x+rect.w<f.x+f.w-EPS)nextFree.push({x:rect.x+rect.w,y:f.y,w:(f.x+f.w)-(rect.x+rect.w),h:f.h});
  }
  bin.free=pruneContained(nextFree);
  bin.placements.push({item,x:rect.x,y:rect.y,w:rect.w,h:rect.h});
 };
 const simulateSinglePage=(pool,portrait)=>{
  const bin=createBin(portrait);
  const chosenIndices=[];
  let filledArea=0;
  for(let i=0;i<pool.length;i++){
   const it=pool[i],pos=findBestRect(bin,it.w,it.h);
   if(pos){placeRect(bin,it,pos);chosenIndices.push(i);filledArea+=it.w*it.h;}
  }
  return{bin,chosenIndices,filledArea};
 };
 const pages=[];
 while(queue.length>0){
  let fitted=false;
  for(const pg of pages){
   const pos=findBestRect(pg,queue[0].w,queue[0].h);
   if(pos){placeRect(pg,queue[0],pos);queue.shift();fitted=true;break;}
  }
  if(fitted)continue;
  const lead=queue[0];
  const canPort=lead.w<=210-2*binMargin+EPS&&lead.h<=297-2*binMargin+EPS;
  const canLand=lead.w<=297-2*binMargin+EPS&&lead.h<=210-2*binMargin+EPS;
  const simPort=canPort?simulateSinglePage(queue,true):null;
  const simLand=canLand?simulateSinglePage(queue,false):null;
  let winner=null;
  if(simPort&&simLand){
   if(Math.abs(simPort.filledArea-simLand.filledArea)>1e-3)winner=simPort.filledArea>simLand.filledArea?simPort:simLand;
   else if(simPort.chosenIndices.length!==simLand.chosenIndices.length)winner=simPort.chosenIndices.length>simLand.chosenIndices.length?simPort:simLand;
   else winner=lead.portrait?simPort:simLand;
  }else{
   winner=simPort||simLand;
  }
  if(!winner||!winner.chosenIndices.length)throw Error(`Board could not fit at physical size with ${safeInset}mm margins.`);
  const usedSet=new Set(winner.chosenIndices);
  pages.push(winner.bin);
  queue=queue.filter((_,idx)=>!usedSet.has(idx));
 }
 return pages.map(pg=>{
  const pls=pg.placements;
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
  for(const pl of pls){
   minX=Math.min(minX,pl.x);
   minY=Math.min(minY,pl.y);
   maxX=Math.max(maxX,pl.x+pl.w);
   maxY=Math.max(maxY,pl.y+pl.h);
  }
  const usedW=Math.max(EPS,maxX-minX),usedH=Math.max(EPS,maxY-minY);
  const safeW=pg.W-2*safeInset,safeH=pg.H-2*safeInset;
  const fit=(usedW>safeW+EPS||usedH>safeH+EPS)?Math.min(safeW/usedW,safeH/usedH):1;
  const offX=(pg.W-usedW*fit)*0.5-minX*fit;
  const offY=(pg.H-usedH*fit)*0.5-minY*fit;
  return {
   portrait:pg.portrait,
   items:pls.map(pl=>({...pl.item.entry,x:pl.x*fit+offX,y:pl.y*fit+offY,w:pl.w*fit,h:pl.h*fit}))
  };
 });
}
export function pageSaverPlan(items,margin=SAFE_PAGE_INSET_MM){
 if(![0,1,2,3].includes(Number(margin)))throw Error('Unsupported printer margin');
 const copies=[];
 for(const item of items){
  const g=boardPhysicalSize(item.choice.size),n=Number(item.choice.copies);
  if(!Number.isInteger(n)||n<1||n>300)throw Error('Invalid number of copies');
  for(let i=0;i<n;i++)copies.push({...item,phys:g});
 }
 return packMixedBoardsA4(copies,margin).map(pg=>({
  portrait:pg.portrait,
  mode:'saver',
  size:'mixed',
  cols:0,
  rows:0,
  items:pg.items
 }));
}
const bytes=s=>new TextEncoder().encode(s);
const PAGE_JPEG_CACHE=new Map();
const MAX_PAGE_JPEG_CACHE=48;
const BOARD_BITMAP_CACHE=new Map();
const MAX_BOARD_BITMAP_CACHE=48;
const MAX_RAW_VERIFY_LEN=65536;
export function contentDigest(str){
 const s=String(str??'');
 let h1=0x811c9dc5>>>0,h2=0x9e3779b9>>>0,h3=0x85ebca6b>>>0,h4=0xc2b2ae35>>>0;
 for(let i=0;i<s.length;i++){
  const c=s.charCodeAt(i);
  h1=Math.imul(h1^c,0x01000193)>>>0;
  h2=Math.imul(h2^((c+i)&0xffff),0x85ebca6b)>>>0;
  h3=Math.imul((h3<<5)-h3+c,0xc2b2ae35)>>>0;
  h4=Math.imul(h4^(c*31+(i&255)),0x27d4eb2f)>>>0;
 }
 return `${s.length}:${h1.toString(36)}-${h2.toString(36)}-${h3.toString(36)}-${h4.toString(36)}`;
}
function getCachedBoardBitmap(key,svg){
 if(!BOARD_BITMAP_CACHE.has(key))return null;
 const entry=BOARD_BITMAP_CACHE.get(key);
 if(entry.svg!==undefined&&svg!==undefined&&entry.svg!==svg)return null;
 BOARD_BITMAP_CACHE.delete(key);
 BOARD_BITMAP_CACHE.set(key,entry);
 return entry.canvas;
}
function setCachedBoardBitmap(key,canvas,svg){
 if(!canvas)return;
 if(BOARD_BITMAP_CACHE.has(key))BOARD_BITMAP_CACHE.delete(key);
 const entry=svg!==undefined&&svg.length<=MAX_RAW_VERIFY_LEN?{canvas,svg}:{canvas};
 BOARD_BITMAP_CACHE.set(key,entry);
 while(BOARD_BITMAP_CACHE.size>MAX_BOARD_BITMAP_CACHE){
  const oldestKey=BOARD_BITMAP_CACHE.keys().next().value;
  const oldest=BOARD_BITMAP_CACHE.get(oldestKey);
  if(oldest?.canvas){oldest.canvas.width=0;oldest.canvas.height=0;}
  BOARD_BITMAP_CACHE.delete(oldestKey);
 }
}
function getCachedPage(key,rawSig){
 if(!PAGE_JPEG_CACHE.has(key))return null;
 const entry=PAGE_JPEG_CACHE.get(key);
 if(entry.rawSig!==undefined&&rawSig!==undefined&&entry.rawSig!==rawSig)return null;
 PAGE_JPEG_CACHE.delete(key);
 PAGE_JPEG_CACHE.set(key,entry);
 return entry.sheet;
}
function setCachedPage(key,sheet,rawSig){
 if(PAGE_JPEG_CACHE.has(key))PAGE_JPEG_CACHE.delete(key);
 const entry=rawSig!==undefined&&rawSig.length<=MAX_RAW_VERIFY_LEN?{sheet,rawSig}:{sheet};
 PAGE_JPEG_CACHE.set(key,entry);
 while(PAGE_JPEG_CACHE.size>MAX_PAGE_JPEG_CACHE){
  const oldest=PAGE_JPEG_CACHE.keys().next().value;
  PAGE_JPEG_CACHE.delete(oldest);
 }
}
export function clearPdfCache(){
 PAGE_JPEG_CACHE.clear();
 for(const entry of BOARD_BITMAP_CACHE.values()){
  if(entry?.canvas){entry.canvas.width=0;entry.canvas.height=0;}
 }
 BOARD_BITMAP_CACHE.clear();
}
function bytesEqual(a,b){
 if(a===b)return true;
 if(!a||!b||a.length!==b.length)return false;
 for(let i=0;i<a.length;i++)if(a[i]!==b[i])return false;
 return true;
}
export function jpegPdf(pages){
 const obj=[null],alloc=()=>{obj.push(null);return obj.length-1},root=alloc(),tree=alloc(),kidIds=[];
 const imCache=new Map();
 for(const page of pages){
  const id=alloc(),stream=alloc(),B=page.jpeg,W=page.wPt,H=page.hPt;
  kidIds.push(id);
  const sig=`${page.wPx}x${page.hPx}:${B.length}:${B[0]||0}:${B[B.length>>1]||0}:${B[B.length-1]||0}`;
  let im=null;
  const bucket=imCache.get(sig);
  if(bucket){
   for(const cand of bucket){
    if(bytesEqual(cand.bytes,B)){im=cand.im;break;}
   }
  }
  if(im===null){
   im=alloc();
   obj[im]=[bytes(`<< /Type /XObject /Subtype /Image /Width ${page.wPx} /Height ${page.hPx} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${B.length} >>\nstream\n`),B,bytes('\nendstream')];
   if(bucket)bucket.push({bytes:B,im});
   else imCache.set(sig,[{bytes:B,im}]);
  }
  obj[id]=bytes(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${W.toFixed(3)} ${H.toFixed(3)}] /Resources << /XObject << /Im${im} ${im} 0 R >> >> /Contents ${stream} 0 R >>`);
  const drawing=`q ${W.toFixed(3)} 0 0 ${H.toFixed(3)} 0 0 cm /Im${im} Do Q`;
  obj[stream]=bytes(`<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`);
 }
 obj[root]=bytes(`<< /Type /Catalog /Pages ${tree} 0 R >>`);obj[tree]=bytes(`<< /Type /Pages /Kids [${kidIds.map(x=>x+' 0 R').join(' ')}] /Count ${kidIds.length} >>`);
 let file=[bytes('%PDF-1.4\n% AUREM\n')],offset=file[0].length;const offsets=[0];for(let i=1;i<obj.length;i++){offsets[i]=offset;const parts=[bytes(`${i} 0 obj\n`),...(Array.isArray(obj[i])?obj[i]:[obj[i]]),bytes('\nendobj\n')];for(const part of parts){file.push(part);offset+=part.length}}
 const start=offset;let xref=`xref\n0 ${obj.length}\n0000000000 65535 f \n`;for(let i=1;i<obj.length;i++)xref+=String(offsets[i]).padStart(10,'0')+' 00000 n \n';file.push(bytes(xref+`trailer\n<< /Size ${obj.length} /Root ${root} 0 R >>\nstartxref\n${start}\n%%EOF`));return new Blob(file,{type:'application/pdf'});
}
export function svgImageBlob(svg){
 return new Promise((res,rej)=>{
  const blob=new Blob([svg],{type:'image/svg+xml;charset=utf-8'}),u=URL.createObjectURL(blob),img=new Image();
  img.onload=()=>{URL.revokeObjectURL(u);res(img)};
  img.onerror=()=>{URL.revokeObjectURL(u);rej(Error('Unable to render sheet preview image'))};
  img.src=u;
 });
}
export function svgImage(svg){
 if(typeof svg==='string'&&svg.length<24000&&!svg.includes('data:image/')){
  return new Promise((res,rej)=>{
   const img=new Image();
   img.onload=()=>res(img);
   img.onerror=()=>{svgImageBlob(svg).then(res,rej)};
   img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
  });
 }
 return svgImageBlob(svg);
}
export async function mapWithConcurrency(items,limit,fn){
 if(!items.length)return [];
 const out=new Array(items.length);
 let cursor=0;
 const workers=Array.from({length:Math.min(limit,items.length)},async()=>{
  while(cursor<items.length){
   const idx=cursor++;
   out[idx]=await fn(items[idx],idx);
  }
 });
 await Promise.all(workers);
 return out;
}
function createWorkCanvas(w,h){
 if(typeof OffscreenCanvas!=='undefined')return new OffscreenCanvas(w,h);
 const c=document.createElement('canvas');c.width=w;c.height=h;return c;
}
function isPageFullyCovered(pd){
 const pls=pd.placements;if(!pls||!pls.length)return false;
 const totalArea=pd.wPx*pd.hPx;
 if(pls.length===1){const p=pls[0];return p.dx<=0&&p.dy<=0&&p.dx+p.dw>=pd.wPx&&p.dy+p.dh>=pd.hPx;}
 let covered=0;
 const clipped=[];
 for(let i=0;i<pls.length;i++){
  const p=pls[i];
  const x0=Math.max(0,p.dx),y0=Math.max(0,p.dy);
  const x1=Math.min(pd.wPx,p.dx+p.dw),y1=Math.min(pd.hPx,p.dy+p.dh);
  if(x1<=x0||y1<=y0)continue;
  for(let j=0;j<clipped.length;j++){
   const q=clipped[j];
   if(x0<q.x1&&x1>q.x0&&y0<q.y1&&y1>q.y0)return false;
  }
  clipped.push({x0,y0,x1,y1});
  covered+=(x1-x0)*(y1-y0);
 }
 return covered>=totalArea;
}
async function encodeCanvasJpeg(canvas,quality=0.90){
 if(typeof canvas.convertToBlob==='function'){
  const b=await canvas.convertToBlob({type:'image/jpeg',quality});
  return new Uint8Array(await b.arrayBuffer());
 }
 return new Promise((resolve,reject)=>canvas.toBlob(b=>b?b.arrayBuffer().then(a=>resolve(new Uint8Array(a))):reject(Error('Could not encode PDF page')),'image/jpeg',quality));
}
export async function renderSvgPagesPdf(svgs,onProgress=()=>{}){
 const started=performance.now();
 if(!svgs.length)throw Error('Nothing to export.');
 if(svgs.length>150)throw Error('Maximum 150 A4 pages per PDF');
 const pxMm=5,quality=0.90,WAVE_PAGES=8;
 const sheets=new Array(svgs.length),canvases=new Map();
 let svgMs=0,canvasMs=0,jpegMs=0,done=0,lastYield=performance.now();
 const pageInfos=svgs.map((svg,idx)=>{
  const isPortrait=/width="210mm" height="297mm"/.test(svg),w=isPortrait?210:297,h=isPortrait?297:210;
  const sigKey=`svg:${pxMm}:${quality}:${w}x${h}:${contentDigest(svg)}`;
  const cached=getCachedPage(sigKey,svg);
  if(cached){sheets[idx]=cached;return {idx,sigKey,svg,w,h,cached:true};}
  return {idx,sigKey,svg,w,h,cached:false};
 });
 try{
  const builtByKey=new Map();
  const uncachedQueue=[];
  for(const info of pageInfos){
   if(info.cached){
    onProgress(++done,svgs.length,{stage:'render',cached:true,svgMs,canvasMs,jpegMs,totalMs:performance.now()-started});
    continue;
   }
   uncachedQueue.push(info);
  }
  for(let start=0;start<uncachedQueue.length;start+=WAVE_PAGES){
   const wave=uncachedQueue.slice(start,start+WAVE_PAGES);
   const toDecode=[];
   const waveKeys=new Set();
   for(const info of wave){
    const built=builtByKey.get(info.sigKey);
    if(built&&(built.rawSvg===undefined||built.rawSvg===info.svg))continue;
    if(!waveKeys.has(info.sigKey)){
     waveKeys.add(info.sigKey);
     toDecode.push(info);
    }
   }
   const decodedImgs=new Map();
   if(toDecode.length){
    const m0=performance.now();
    const imgs=await mapWithConcurrency(toDecode,6,item=>svgImage(item.svg));
    svgMs+=performance.now()-m0;
    toDecode.forEach((item,i)=>decodedImgs.set(item.sigKey,{img:imgs[i],svg:item.svg}));
   }
   for(const info of wave){
    const existing=builtByKey.get(info.sigKey);
    if(existing&&(existing.rawSvg===undefined||existing.rawSvg===info.svg)){
     sheets[info.idx]=existing.sheet;
     onProgress(++done,svgs.length,{stage:'render',cached:true,svgMs,canvasMs,jpegMs,totalMs:performance.now()-started});
     continue;
    }
    const wPx=Math.round(info.w*pxMm),hPx=Math.round(info.h*pxMm),ckey=wPx+'x'+hPx;
    let canvas=canvases.get(ckey);
    if(!canvas){canvas=createWorkCanvas(wPx,hPx);canvases.set(ckey,canvas);}
    const c=canvas.getContext('2d',{alpha:false});
    c.fillStyle='#fff';c.fillRect(0,0,wPx,hPx);
    const decoded=decodedImgs.get(info.sigKey);
    let mark=performance.now();
    const img=decoded&&decoded.svg===info.svg?decoded.img:await svgImage(info.svg);
    c.drawImage(img,0,0,wPx,hPx);
    img.src='';
    canvasMs+=performance.now()-mark;
    mark=performance.now();
    const jpg=await encodeCanvasJpeg(canvas,quality);
    jpegMs+=performance.now()-mark;
    const sheet={jpeg:jpg,wPt:info.w*72/25.4,hPt:info.h*72/25.4,wPx,hPx};
    setCachedPage(info.sigKey,sheet,info.svg);
    builtByKey.set(info.sigKey,info.svg.length<=MAX_RAW_VERIFY_LEN?{sheet,rawSvg:info.svg}:{sheet});
    sheets[info.idx]=sheet;
    onProgress(++done,svgs.length,{stage:'render',svgMs,canvasMs,jpegMs,totalMs:performance.now()-started});
    if(performance.now()-lastYield>32){await new Promise(resolve=>setTimeout(resolve,0));lastYield=performance.now();}
   }
  }
 }finally{
  for(const cv of canvases.values()){cv.width=0;cv.height=0;}
 }
 const serializationStarted=performance.now(),blob=jpegPdf(sheets),serializationMs=performance.now()-serializationStarted;
 const metrics={stage:'complete',svgMs,canvasMs,jpegMs,serializationMs,totalMs:performance.now()-started,bytes:blob.size};
 onProgress(svgs.length,svgs.length,metrics);
 return blob;
}
export async function renderBoardPagesPdf(planDescriptors,onProgress=()=>{},planningMs=0){
 const started=performance.now();
 if(!planDescriptors.length)throw Error('Nothing to export.');
 if(planDescriptors.length>150)throw Error('Maximum 150 A4 review pages. Split into smaller batches.');
 const pxMm=5,quality=0.90,WAVE_PAGES=8;
 const pages=new Array(planDescriptors.length),pageCanvases=new Map(),boardBitmaps=new Map();
 let done=0,svgMs=0,canvasMs=0,jpegMs=0,uniqueBoardTotal=0,lastYield=performance.now();
 const uniqueBoards=new Map();
 const resolveBoardKey=(dw,dh,svg)=>{
  const baseKey=`${dw}x${dh}|${contentDigest(svg)}`;
  let key=baseKey,bump=0;
  while(uniqueBoards.has(key)&&uniqueBoards.get(key).bSvg!==svg){
   key=`${baseKey}#${++bump}`;
  }
  if(!uniqueBoards.has(key)){
   uniqueBoards.set(key,{bKey:key,dw,dh,bSvg:svg});
   uniqueBoardTotal++;
  }
  return key;
 };
 const pageDescriptors=planDescriptors.map((desc,pIdx)=>{
  const pwmm=desc.pwmm,phmm=desc.phmm;
  const wPx=Math.round(pwmm*pxMm),hPx=Math.round(phmm*pxMm);
  const sigParts=[`${desc.prefix||'brd'}:${pxMm}:${quality}:${pwmm}x${phmm}`],placements=[];
  for(const brd of desc.boards){
   const dx=Math.round(brd.x*pxMm),dy=Math.round(brd.y*pxMm);
   const dw=Math.max(1,Math.round((brd.x+brd.w)*pxMm)-dx),dh=Math.max(1,Math.round((brd.y+brd.h)*pxMm)-dy);
   const bKey=resolveBoardKey(dw,dh,brd.svg);
   sigParts.push(`${dx},${dy}:${bKey}`);
   placements.push({dx,dy,dw,dh,bKey});
  }
  const sigKey=`board:${contentDigest(sigParts.join(';'))}`;
  const rawJoin=sigParts.join(';');
  const cached=getCachedPage(sigKey,rawJoin);
  if(cached)pages[pIdx]=cached;
  return {pIdx,pwmm,phmm,wPx,hPx,sigKey,rawJoin,placements,cached:!!cached};
 });
 try{
  const uncachedPages=[];
  const remainingUses=new Map();
  for(const pd of pageDescriptors){
   if(pd.cached){
    onProgress(++done,planDescriptors.length,{stage:'render',cached:true,planningMs,svgMs,canvasMs,jpegMs,serializationMs:0,totalMs:performance.now()-started});
    continue;
   }
   uncachedPages.push(pd);
   for(const pl of pd.placements){
    remainingUses.set(pl.bKey,(remainingUses.get(pl.bKey)||0)+1);
   }
  }
  const builtThisRun=new Map();
  for(let start=0;start<uncachedPages.length;start+=WAVE_PAGES){
   const wave=uncachedPages.slice(start,start+WAVE_PAGES);
   const missingBoards=[];
   const directImgs=new Map();
   const queuedKeys=new Set();
   for(const pd of wave){
    const built=builtThisRun.get(pd.sigKey);
    if(built&&(built.rawJoin===undefined||built.rawJoin===pd.rawJoin))continue;
    for(const pl of pd.placements){
     if(!boardBitmaps.has(pl.bKey)&&!directImgs.has(pl.bKey)&&!queuedKeys.has(pl.bKey)){
      const uBoard=uniqueBoards.get(pl.bKey);
      const cachedBmp=getCachedBoardBitmap(pl.bKey,uBoard?.bSvg);
      if(cachedBmp){
       boardBitmaps.set(pl.bKey,cachedBmp);
      }else{
       queuedKeys.add(pl.bKey);
       missingBoards.push(uBoard);
      }
     }
    }
   }
   if(missingBoards.length){
    const mark=performance.now();
    const decodedImgs=await mapWithConcurrency(missingBoards,6,b=>svgImage(b.bSvg));
    svgMs+=performance.now()-mark;
    const cMark=performance.now();
    for(let i=0;i<missingBoards.length;i++){
     const b=missingBoards[i],img=decodedImgs[i];
     if((remainingUses.get(b.bKey)||0)<=1&&b.bSvg.length>MAX_RAW_VERIFY_LEN){
      directImgs.set(b.bKey,img);
     }else{
      const bCanv=createWorkCanvas(b.dw,b.dh);
      bCanv.getContext('2d',{alpha:false}).drawImage(img,0,0,b.dw,b.dh);
      img.src='';
      boardBitmaps.set(b.bKey,bCanv);
      setCachedBoardBitmap(b.bKey,bCanv,b.bSvg);
     }
    }
    canvasMs+=performance.now()-cMark;
   }
   for(const pd of wave){
    const existing=builtThisRun.get(pd.sigKey);
    if(existing&&(existing.rawJoin===undefined||existing.rawJoin===pd.rawJoin)){
     pages[pd.pIdx]=existing.sheet;
     for(const pl of pd.placements){
      const left=(remainingUses.get(pl.bKey)||1)-1;
      remainingUses.set(pl.bKey,left);
      if(left<=0){
       boardBitmaps.delete(pl.bKey);
       const di=directImgs.get(pl.bKey);if(di){di.src='';directImgs.delete(pl.bKey);}
      }
     }
     onProgress(++done,planDescriptors.length,{stage:'render',cached:true,planningMs,svgMs,canvasMs,jpegMs,serializationMs:0,totalMs:performance.now()-started});
     continue;
    }
    const ckey=pd.wPx+'x'+pd.hPx;
    let canv=pageCanvases.get(ckey);
    if(!canv){canv=createWorkCanvas(pd.wPx,pd.hPx);pageCanvases.set(ckey,canv);}
    const c=canv.getContext('2d',{alpha:false});
    if(!isPageFullyCovered(pd)){c.fillStyle='white';c.fillRect(0,0,pd.wPx,pd.hPx);}
    let mark=performance.now();
    for(const pl of pd.placements){
     const bCanv=boardBitmaps.get(pl.bKey);
     const dImg=bCanv?null:directImgs.get(pl.bKey);
     if(bCanv)c.drawImage(bCanv,pl.dx,pl.dy,pl.dw,pl.dh);
     else if(dImg)c.drawImage(dImg,pl.dx,pl.dy,pl.dw,pl.dh);
     const left=(remainingUses.get(pl.bKey)||1)-1;
     remainingUses.set(pl.bKey,left);
     if(left<=0){
      boardBitmaps.delete(pl.bKey);
      if(dImg){dImg.src='';directImgs.delete(pl.bKey);}
     }
    }
    canvasMs+=performance.now()-mark;
    mark=performance.now();
    const jpeg=await encodeCanvasJpeg(canv,quality);
    jpegMs+=performance.now()-mark;
    const sheet={jpeg,wPt:pd.pwmm*72/25.4,hPt:pd.phmm*72/25.4,wPx:pd.wPx,hPx:pd.hPx};
    setCachedPage(pd.sigKey,sheet,pd.rawJoin);
    builtThisRun.set(pd.sigKey,pd.rawJoin.length<=MAX_RAW_VERIFY_LEN?{sheet,rawJoin:pd.rawJoin}:{sheet});
    pages[pd.pIdx]=sheet;
    onProgress(++done,planDescriptors.length,{stage:'render',planningMs,svgMs,canvasMs,jpegMs,serializationMs:0,totalMs:performance.now()-started});
    if(performance.now()-lastYield>32){await new Promise(resolve=>setTimeout(resolve,0));lastYield=performance.now();}
   }
  }
 }finally{
  for(const canv of pageCanvases.values()){canv.width=0;canv.height=0;}
  boardBitmaps.clear();
 }
 const serializationStarted=performance.now(),blob=jpegPdf(pages),serializationMs=performance.now()-serializationStarted;
 onProgress(done,planDescriptors.length,{stage:'complete',planningMs,svgMs,canvasMs,jpegMs,serializationMs,totalMs:performance.now()-started,bytes:blob.size,uniqueBoards:uniqueBoardTotal});
 return blob;
}
export function coreBoardPdfDescriptors(selections,preparedPages=null){
 const planStarted=performance.now();
 if(!selections.length)throw Error('Scan products first.');
 const plan=preparedPages||pagePlan(selections),planningMs=performance.now()-planStarted;
 if(plan.length>150)throw Error('More than 150 A4 review pages. Split into smaller batches.');
 const svgCache=new Map();
 const descriptors=plan.map(page=>{
  const {w:pwmm,h:phmm}=sheetDimensionsMm(!!page.portrait);
  const rects=computePageBoardPlacements(page);
  return {
   prefix:'core',pwmm,phmm,
   boards:page.items.map((it,i)=>{
    const r=rects[i]||{x:0,y:0,w:pwmm,h:phmm};
    const itemKey=`${it.product?.code||''}|${it.choice?.size||''}|${it.choice?.style20||''}|${it.choice?.name||''}|${it.format?.format||''}|${it.format?.spCents||''}|${it.format?.mrpCents||''}|${!!it.format?.focus}`;
    let svg=svgCache.get(itemKey);
    if(!svg){
     svg=boardSvg(it.product,it.format,it.choice,{watermark:false}).svg;
     svgCache.set(itemKey,svg);
    }
    return {x:r.x,y:r.y,w:r.w,h:r.h,svg};
   })
  };
 });
 return {descriptors,planningMs};
}
export async function makeTestPDF(selections,onProgress=()=>{},preparedPages=null){
 const {descriptors,planningMs}=coreBoardPdfDescriptors(selections,preparedPages);
 return renderBoardPagesPdf(descriptors,onProgress,planningMs);
}

