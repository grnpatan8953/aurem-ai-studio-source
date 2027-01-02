/* AUREM Loose Grocery meanings. Conservative, explainable matching; NO silent guess.
   Confirmed code->WordArt mappings are always the authority. */
export const normalizeLoose=s=>String(s||'').toUpperCase().replace(/\b(LOOSE|L[.\s]|BULK|NOS|NO|KG|KGS|GRAM|GMS|PACK|PKT|PCS|PIECE|FRESH|STORE|1|2|3)\b/g,' ').replace(/[^A-Z0-9\u0A80-\u0AFF]+/g,' ').replace(/\s+/g,' ').trim();
const ALIASES=[
 ['WHEAT FLOUR',['ATTA','AATA','GHAU NO ATO','ઘઉંનો આટો','GHAV NO ATO','WHEAT ATTA']],
 ['BAJARI FLOUR',['BAJRA ATTA','BAJRI ATTA','BAJRI NO ATO','BAJARI ATTA']],
 ['BESAN',['GRAM FLOUR','CHANA FLOUR','CHICKPEA FLOUR']],
 ['SOOJI',['SUJI','RAVA','RAWA','SEMOLINA']],
 ['MAIDA',['REFINED FLOUR','REFINED WHEAT FLOUR']],
 ['LOOSE SUGAR',['SUGAR','SAKAR','SAKKAR','KHAND']],
 ['POHA',['PAUVA','PAUHA','FLATTENED RICE']],
 ['L.MASUR DALL',['MASOOR DAL','MASOOR DALL','MASUR DAL']],
 ['L.MOONG DALL',['MUNG DAL','MOONG DAL','MUNG DALL']],
 ['L.CHANA DALL',['CHANA DAL','CHANA DALL','CHANA DAAL']],
 ['L.TOOR DALL OILY DESHI',['TUVAR DAL','TOOR DAL','TUR DAL']],
 ['L.JUVAR',['JOWAR','JOWARI','SORGHUM']],
 ['L.SABUDANA',['SAGO','SABU DANA']],
 ['L.GREEN PEAS',['VATANA GREEN','DRIED GREEN PEAS']],
 ['LOOSE VATANA WHITE',['WHITE VATANA','SAFED VATANA','WHITE PEAS']],
 ['L.JEERA',['CUMIN','CUMIN SEEDS']],
 ['L.MAKHANA',['FOX NUT','LOTUS SEEDS']],
 ['L.SOYABEAN WADI',['SOYA CHUNKS','SOYA WADI']],
 ['L.FRYMS',['FRYUMS','FRYUM']]
];
const words=s=>new Set(normalizeLoose(s).split(' ').filter(x=>x.length>1));
function similar(a,b){const aa=words(a),bb=words(b);if(!aa.size||!bb.size)return 0;let intersection=0;for(const word of aa)if(bb.has(word))intersection++;return intersection/Math.max(aa.size,bb.size)}
export function looseCandidates(stockName, catalog, searchMachine=''){
 const raw=normalizeLoose(stockName),out=[];
 for(const board of catalog){const nm=normalizeLoose(board.name);let score=similar(stockName,board.name),reasons=[];
  if(raw&&raw===nm){score=1;reasons.push('exact normalized product name');}
  else if(raw.length>=5&&nm.length>=5&&(raw.includes(nm)||nm.includes(raw))){score=Math.max(score,.84);reasons.push('partial product name');}
  for(const [canonical,terms] of ALIASES){if(normalizeLoose(canonical)!==nm)continue;
   for(const term of terms){const tag=normalizeLoose(term);if(tag&&((raw===tag)||(raw.includes(tag)&&tag.length>=4))){score=Math.max(score,raw===tag?.98:.86);reasons.push('known grocery synonym: '+term);}}
  }
  if(searchMachine&&String(Number(board.machineCode))===String(Number(searchMachine))){score=1;reasons.push('exact original machine code');}
  if(score>=.34)out.push({board,score:Number(score.toFixed(3)),reason:reasons.join('; ')||'product words overlap'});
 }
 // Return candidates ordered; never automatically confirm even a single unverified semantic match.
 return out.sort((a,b)=>b.score-a.score||a.board.index-b.board.index).slice(0,10);
}

function editDistanceBounded(a, b, maxDist = 2) {
 if (a === b) return 0;
 const la = a.length, lb = b.length;
 if (Math.abs(la - lb) > maxDist) return maxDist + 1;
 let prevPrev = new Array(lb + 1).fill(0);
 let prev = new Array(lb + 1);
 let curr = new Array(lb + 1);
 for (let j = 0; j <= lb; j++) prev[j] = j;
 for (let i = 1; i <= la; i++) {
  curr[0] = i;
  let rowMin = curr[0];
  for (let j = 1; j <= lb; j++) {
   const cost = a[i - 1] === b[j - 1] ? 0 : 1;
   let val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
   if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
    val = Math.min(val, prevPrev[j - 2] + 1);
   }
   curr[j] = val;
   if (val < rowMin) rowMin = val;
  }
  if (rowMin > maxDist) return maxDist + 1;
  const tmp = prevPrev;
  prevPrev = prev;
  prev = curr;
  curr = tmp;
 }
 return prev[lb];
}

function normLooseCode(raw) {
 const digits = String(raw || '').replace(/\s+/g, '');
 if (!/^\d+$/.test(digits)) return '';
 return digits;
}

/**
 * Live autocomplete search across Loose Boards master items (no network, no AI).
 * Ranking priority:
 *   1. Exact machine code or exact Bansal CODE (with leading-zero normalization)
 *   2. CODE prefix match (machine or Bansal CODE)
 *   3. Partial CODE match
 *   4. Exact/multi-word any-order name match (English, stock name, Gujarati)
 *   5. Typo-tolerant token match (edit distance <= 1 for 4-5 chars, <= 2 for >= 6 chars)
 */
export function searchLooseProducts(rawQuery, masterList = [], { limit = 10 } = {}) {
 const q = String(rawQuery || '').trim();
 if (!q || !Array.isArray(masterList) || !masterList.length) return [];
 const qUpper = q.toUpperCase();
 const qDigits = normLooseCode(q);
 const qNoZero = qDigits ? qDigits.replace(/^0+/, '') : '';
 const qTokens = qUpper.replace(/[^A-Z0-9\u0A80-\u0AFF]+/g, ' ').trim().split(/\s+/).filter(Boolean);

 const ranked = [];
 for (const item of masterList) {
  const machine = String(item?.machine || '').trim();
  const machinePad = machine.padStart(2, '0');
  const machineNoZero = machine.replace(/^0+/, '') || '0';
  const bansal = String(item?.bansal || '').trim();
  const bansalNoZero = bansal.replace(/^0+/, '') || '0';
  const eng = String(item?.english || '').toUpperCase();
  const name = String(item?.name || '').toUpperCase();
  const guj = String(item?.gujrati || '');
  const hayText = `${eng} ${name}`.replace(/[^A-Z0-9]+/g, ' ').trim();
  const hayTokens = hayText.split(/\s+/).filter(Boolean);

  let tier = 0;
  let score = 0;
  let matchReason = '';

  if (qDigits) {
   const mExact = qDigits === machine || qDigits === machinePad || (qNoZero && qNoZero === machineNoZero && qDigits.length <= 2);
   const bExact = qDigits === bansal || (qNoZero && qNoZero === bansalNoZero && qDigits.length <= 9);
   if (mExact || bExact) {
    tier = 100;
    score = mExact ? 1000 : 990;
    matchReason = mExact ? 'exact machine code' : 'exact CODE';
   } else if (bansal.startsWith(qDigits) || (qNoZero && bansalNoZero.startsWith(qNoZero)) || machinePad.startsWith(qDigits)) {
    tier = 80;
    score = 800 + (bansal.startsWith(qDigits) ? 20 : 10) - Math.max(0, bansal.length - qDigits.length);
    matchReason = 'CODE prefix';
   } else if (bansal.includes(qDigits) || (qNoZero && qNoZero.length >= 2 && bansalNoZero.includes(qNoZero))) {
    tier = 65;
    score = 650;
    matchReason = 'CODE partial';
   } else if (qDigits.length === 16 && bansal === qDigits.slice(0, 9)) {
    tier = 98;
    score = 980;
    matchReason = 'barcode prefix';
   }
  }

  if (tier === 0 && qTokens.length > 0) {
   if (guj && guj.includes(q)) {
    tier = 70;
    score = 720;
    matchReason = 'Gujarati name';
   } else if (eng === qUpper) {
    tier = 75;
    score = 780;
    matchReason = 'exact name';
   } else if (qTokens.every(tok => hayText.includes(tok) || (guj && guj.includes(tok)))) {
    const startsWithFirst = eng.startsWith(qTokens[0]);
    tier = 55;
    score = 550 + (startsWithFirst ? 40 : 0) + Math.min(30, qTokens.length * 10) - Math.min(20, eng.length * 0.2);
    matchReason = qTokens.length > 1 ? 'multi-word name' : 'name match';
   } else {
    // Typo tolerance per query token (only for tokens >= 4 chars)
    let matchedCount = 0;
    let totalPenalty = 0;
    for (const tok of qTokens) {
     if (hayText.includes(tok)) {
      matchedCount++;
      continue;
     }
     if (tok.length < 4 || /^\d+$/.test(tok)) continue;
     const maxD = tok.length >= 6 ? 2 : 1;
     let bestD = maxD + 1;
     for (const ht of hayTokens) {
      if (ht.length < 3) continue;
      const d = editDistanceBounded(tok, ht, maxD);
      if (d < bestD) bestD = d;
      if (bestD === 0) break;
     }
     if (bestD <= maxD) {
      matchedCount++;
      totalPenalty += bestD * 10;
     }
    }
    if (matchedCount === qTokens.length) {
     tier = 35;
     score = 350 - totalPenalty;
     matchReason = 'fuzzy match';
    }
   }
  }

  if (tier > 0) {
   ranked.push({ item, tier, score, matchReason });
  }
 }

 ranked.sort((a, b) => b.tier - a.tier || b.score - a.score || String(a.item.machine).localeCompare(String(b.item.machine)));
 return ranked.slice(0, Math.max(1, limit)).map(r => r.item);
}

