/* Smart Replica 3.0 — Blueprint v3 Schema, Normalizer & v2->v3 Migration */

export const REPLICA_SCHEMA_VERSION = 3;

export const REPLICA_ELEMENT_ROLES = [
  'heading',
  'subheading',
  'product',
  'price',
  'mrp',
  'discount',
  'warranty',
  'size_qty',
  'footer',
  'label'
];

function clamp01(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : fallback;
}

function clampRange(v, min, max, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

export function normalizeHexColor(c, fallback = '#111111') {
  const s = String(c || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    const r = s[1], g = s[2], b = s[3];
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  const rgb = s.match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i);
  if (rgb) {
    const hex = [rgb[1], rgb[2], rgb[3]]
      .map(n => Math.max(0, Math.min(255, parseInt(n, 10) || 0)).toString(16).padStart(2, '0'))
      .join('');
    return `#${hex}`.toUpperCase();
  }
  return fallback;
}

export function createElementV3(partial = {}, idx = 0) {
  const role = REPLICA_ELEMENT_ROLES.includes(partial.role) ? partial.role : 'label';
  const x = clampRange(partial.x ?? partial.xNorm, 0.01, 0.96, 0.1);
  const y = clampRange(partial.y ?? partial.yNorm, 0.01, 0.96, 0.1);
  const w = clampRange(partial.w ?? partial.wNorm, 0.05, 0.98 - x, 0.4);
  const h = clampRange(partial.h ?? partial.hNorm, 0.025, 0.98 - y, 0.08);
  const align = ['left', 'center', 'right'].includes(partial.align) ? partial.align : 'center';
  const fontFamily = ['display', 'sans', 'serif'].includes(partial.fontFamily) ? partial.fontFamily : 'sans';
  const fontWeight = ['500', '600', '700', '800', '900'].includes(String(partial.fontWeight || ''))
    ? String(partial.fontWeight)
    : (role === 'price' || role === 'discount' || role === 'heading' ? '900' : '800');

  return {
    id: String(partial.id || `el-${idx + 1}`),
    panelId: String(partial.panelId || ''),
    role,
    text: String(partial.text ?? ''),
    x,
    y,
    w,
    h,
    align,
    fontFamily,
    fontWeight,
    fontSizePct: clampRange(partial.fontSizePct, 1.5, 32, Math.max(2.2, Math.min(20, h * 74))),
    textColor: normalizeHexColor(partial.textColor ?? partial.textColorHex, '#111111'),
    bgFillColor: partial.bgFillColor ? normalizeHexColor(partial.bgFillColor, '') : '',
    uppercase: !!partial.uppercase,
    visible: partial.visible !== false,
    uncertain: !!partial.uncertain,
    uncertainReason: String(partial.uncertainReason || ''),
    edited: !!partial.edited
  };
}

export function normalizeBlueprintV3(raw = {}, fallbackMeta = {}) {
  const orient = raw.orientation === 'landscape' || fallbackMeta.orientation === 'landscape'
    ? 'landscape'
    : 'portrait';

  const bgRaw = raw.background || {};
  const background = {
    type: bgRaw.type === 'gradient' ? 'gradient' : 'solid',
    color: normalizeHexColor(bgRaw.color, '#FFFFFF'),
    color2: normalizeHexColor(bgRaw.color2, '#FFF3B0'),
    angle: clampRange(bgRaw.angle, 0, 360, 90)
  };

  const borders = (Array.isArray(raw.borders) ? raw.borders : []).map(b => {
    const x = clamp01(b.x, 0.02);
    const y = clamp01(b.y, 0.02);
    return {
      x,
      y,
      w: clampRange(b.w, 0.1, 1 - x, 0.96),
      h: clampRange(b.h, 0.1, 1 - y, 0.96),
      strokeColor: normalizeHexColor(b.strokeColor, '#111111'),
      strokeWidth: clampRange(b.strokeWidth, 1, 32, 10),
      rx: clampRange(b.rx, 0, 48, 0)
    };
  });

  const panels = (Array.isArray(raw.panels) ? raw.panels : []).map((p, idx) => {
    const x = clamp01(p.x, 0.03);
    const y = clamp01(p.y, 0.03);
    return {
      id: String(p.id || `panel-${idx + 1}`),
      x,
      y,
      w: clampRange(p.w, 0.08, 1 - x, 0.94),
      h: clampRange(p.h, 0.08, 1 - y, 0.94),
      fillColor: normalizeHexColor(p.fillColor, background.color),
      strokeColor: p.strokeColor ? normalizeHexColor(p.strokeColor, '#111111') : '',
      strokeWidth: clampRange(p.strokeWidth, 0, 24, 0),
      rx: clampRange(p.rx, 0, 40, 0)
    };
  });

  const dividers = (Array.isArray(raw.dividers) ? raw.dividers : []).map(d => ({
    x1: clamp01(d.x1, 0.04),
    y1: clamp01(d.y1, 0.5),
    x2: clamp01(d.x2, 0.96),
    y2: clamp01(d.y2, 0.5),
    color: normalizeHexColor(d.color, '#111111'),
    width: clampRange(d.width, 1, 24, 6),
    style: d.style === 'dashed' ? 'dashed' : 'solid'
  }));

  const shapes = (Array.isArray(raw.shapes) ? raw.shapes : []).map(s => {
    const x = clamp01(s.x, 0.1);
    const y = clamp01(s.y, 0.1);
    const kind = ['rect', 'circle', 'ellipse', 'badge'].includes(s.kind) ? s.kind : 'rect';
    return {
      kind,
      x,
      y,
      w: clampRange(s.w, 0.02, 1 - x, 0.2),
      h: clampRange(s.h, 0.02, 1 - y, 0.1),
      fillColor: s.fillColor ? normalizeHexColor(s.fillColor, '#FFFFFF') : '',
      strokeColor: s.strokeColor ? normalizeHexColor(s.strokeColor, '#111111') : '',
      strokeWidth: clampRange(s.strokeWidth, 0, 20, 0),
      rx: clampRange(s.rx, 0, 40, kind === 'badge' ? 10 : 0)
    };
  });

  const artworkCrops = (Array.isArray(raw.artworkCrops) ? raw.artworkCrops : []).map((a, idx) => {
    const x = clamp01(a.x, 0.1);
    const y = clamp01(a.y, 0.1);
    return {
      id: String(a.id || `art-${idx + 1}`),
      x,
      y,
      w: clampRange(a.w, 0.03, 1 - x, 0.2),
      h: clampRange(a.h, 0.03, 1 - y, 0.15),
      label: String(a.label || 'Artwork'),
      keepInReconstruction: a.keepInReconstruction !== false
    };
  });

  const elements = (Array.isArray(raw.elements) ? raw.elements : [])
    .map((el, idx) => createElementV3(el, idx));

  return {
    schemaVersion: REPLICA_SCHEMA_VERSION,
    orientation: orient,
    sourceMeta: {
      provider: String(raw.sourceMeta?.provider || fallbackMeta.provider || 'local'),
      model: String(raw.sourceMeta?.model || fallbackMeta.model || ''),
      cropApplied: !!(raw.sourceMeta?.cropApplied ?? fallbackMeta.cropApplied),
      reconstructedAt: Number(raw.sourceMeta?.reconstructedAt || Date.now())
    },
    background,
    borders: borders.length ? borders : [{ x: 0.02, y: 0.02, w: 0.96, h: 0.96, strokeColor: '#111111', strokeWidth: 8, rx: 0 }],
    panels,
    dividers,
    shapes,
    artworkCrops,
    elements
  };
}

function inferRoleFromText(text, fontSizePct = 5) {
  const t = String(text || '').trim();
  if (/%\s*off|^\d+\s*%$/i.test(t)) return 'discount';
  if (/₹|rs\.?|only/i.test(t) || (/^\d{2,5}$/.test(t) && fontSizePct >= 9)) return 'price';
  if (/mrp/i.test(t)) return 'mrp';
  if (/warranty|guarantee/i.test(t)) return 'warranty';
  if (/^\(.+\)$|\b(pcs|set|pack|kg|ltr|ml|size)\b/i.test(t)) return 'size_qty';
  if (fontSizePct >= 7) return 'heading';
  return 'label';
}

export function migrateReplicaRecordV2ToV3(record = {}) {
  if (record.blueprint && Number(record.blueprint.schemaVersion) >= 3) {
    return normalizeBlueprintV3(record.blueprint, {
      orientation: record.orientation,
      cropApplied: record.cropApplied
    });
  }

  let rawElements = [];
  if (Array.isArray(record.layers) && record.layers.length) {
    rawElements = record.layers.map((l, idx) => ({
      id: l.id || `migrated-${idx + 1}`,
      role: inferRoleFromText(l.text, l.fontSizePct),
      text: l.text || '',
      x: l.xNorm ?? 0.08,
      y: l.yNorm ?? 0.1,
      w: l.wNorm ?? 0.84,
      h: l.hNorm ?? 0.08,
      align: l.align || 'center',
      fontWeight: l.fontWeight || '800',
      fontSizePct: l.fontSizePct || 5,
      textColor: l.textColorHex || '#111111',
      bgFillColor: l.bgColorHex && l.bgColorHex.toUpperCase() !== '#FFFFFF' ? l.bgColorHex : '',
      visible: l.visible !== false,
      uncertain: false,
      edited: !!l.edited
    }));
  } else if (record.editableData) {
    if (record.editableData.title) {
      rawElements.push({
        id: 'legacy-title',
        role: 'heading',
        text: record.editableData.title,
        x: 0.08, y: 0.14, w: 0.84, h: 0.14,
        fontSizePct: 6.5, fontWeight: '900', align: 'center', textColor: '#111111', edited: true
      });
    }
    if (record.editableData.price) {
      rawElements.push({
        id: 'legacy-price',
        role: 'price',
        text: `₹${record.editableData.price}`,
        x: 0.15, y: 0.42, w: 0.70, h: 0.24,
        fontSizePct: 16, fontWeight: '900', align: 'center', textColor: '#111111', edited: true
      });
    }
  }

  return normalizeBlueprintV3({
    orientation: record.orientation || 'portrait',
    sourceMeta: { provider: 'migrated-v2', cropApplied: !!record.cropApplied },
    background: { type: 'solid', color: '#FFFFFF' },
    borders: [{ x: 0.02, y: 0.02, w: 0.96, h: 0.96, strokeColor: '#111111', strokeWidth: 8, rx: 0 }],
    elements: rawElements
  });
}

export function addElementToBlueprint(bp, partial = {}) {
  const next = normalizeBlueprintV3(bp);
  const id = `el-${Date.now().toString(36)}-${next.elements.length + 1}`;
  const el = createElementV3({
    id,
    role: 'label',
    text: 'NEW TEXT',
    x: 0.14,
    y: 0.42,
    w: 0.72,
    h: 0.08,
    fontSizePct: 5.5,
    ...partial
  }, next.elements.length);
  next.elements.push(el);
  return { blueprint: next, addedId: el.id };
}

export function deleteElementFromBlueprint(bp, elementId) {
  const next = normalizeBlueprintV3(bp);
  next.elements = next.elements.filter(e => e.id !== elementId);
  return next;
}
