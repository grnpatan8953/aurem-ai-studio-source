/**
 * AUREM AI Board Studio — Production Cloudflare Worker
 * Models Supported:
 * 1. @cf/black-forest-labs/flux-2-klein-4b (Default, balanced, supports up to 4 ref images)
 * 2. @cf/black-forest-labs/flux-1-schnell (Ultra fast 4-step, strictly prompt + steps: 4, no width/height)
 * 3. @cf/leonardo/lucid-origin (Leonardo Lucid Origin photorealistic retail)
 * 4. @cf/leonardo/phoenix-1.0 (Leonardo Phoenix 1.0 stylized creative)
 * 5. @cf/black-forest-labs/flux-2-klein-9b (9B high fidelity detail)
 * 6. @cf/black-forest-labs/flux-2-dev (FLUX.2 Dev maximum quality)
 *
 * Features:
 * - Mandatory server-side Google OAuth ID Token verification (aud, iss, exp, sub)
 * - Strict per-user daily quota enforcement (10 generations/user/day) via KV AI_USAGE
 * - Model-specific payload routing & constraint handling (e.g. FLUX.1 Schnell strictly excludes width/height)
 * - Support for up to 4 reference images (image_0 to image_3) where supported
 * - Robust output validation (JPEG/PNG magic bytes verification)
 * - Full CORS support
 */

const EXPECTED_CLIENT_ID = "119004603451-bnmu5tolkta41d5fgas0geueekpmf8bj.apps.googleusercontent.com";
const DAILY_LIMIT_PER_USER = 10;
const DAILY_TRANSLATE_LIMIT_PER_USER = 300;
const DAILY_SMART_REPLICA_LIMIT_PER_USER = 40;
const SMART_REPLICA_VISION_MODEL = "@cf/meta/llama-3.2-11b-vision-instruct";

const ALLOWED_MODELS = [
  "@cf/black-forest-labs/flux-2-klein-4b",
  "@cf/black-forest-labs/flux-1-schnell",
  "@cf/leonardo/lucid-origin",
  "@cf/leonardo/phoenix-1.0",
  "@cf/black-forest-labs/flux-2-klein-9b",
  "@cf/black-forest-labs/flux-2-dev"
];

const DEFAULT_MODEL = "@cf/black-forest-labs/flux-2-klein-4b";

const TRANSLATE_MODELS = [
  "@cf/google/gemma-3-12b-it",
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  "@cf/meta/llama-3.1-8b-instruct"
];

function getCorsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
  };
}

async function verifyGoogleToken(idToken) {
  if (!idToken || typeof idToken !== "string" || idToken.length < 20) {
    return { valid: false, error: "Missing or malformed Google ID token" };
  }

  try {
    const res = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`, {
      headers: { "Accept": "application/json" }
    });

    if (!res.ok) {
      return { valid: false, error: "Google token verification failed (HTTP " + res.status + ")" };
    }

    const payload = await res.json();

    // Verify audience matches AUREM OAuth Web Client ID or project number
    if (payload.aud !== EXPECTED_CLIENT_ID && (!payload.aud || !payload.aud.startsWith("119004603451"))) {
      return { valid: false, error: "Token audience mismatch for AUREM" };
    }

    // Verify issuer
    if (payload.iss !== "accounts.google.com" && payload.iss !== "https://accounts.google.com") {
      return { valid: false, error: "Invalid token issuer" };
    }

    // Verify expiration
    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.exp && Number(payload.exp) < nowSec) {
      return { valid: false, error: "Google ID token has expired" };
    }

    const today = new Date().toISOString().slice(0, 10);
    const userId = payload.sub || payload.email || "unknown";

    return {
      valid: true,
      userId,
      email: payload.email || "",
      name: payload.name || "",
      dayKey: `aurem:quota:${today}:${userId}`,
      translateDayKey: `aurem:trquota:${today}:${userId}`,
      smartReplicaDayKey: `aurem:srquota:${today}:${userId}`
    };
  } catch (err) {
    return { valid: false, error: "Token verification network error: " + err.message };
  }
}

async function checkAndIncrementUsage(env, dayKey, limit = DAILY_LIMIT_PER_USER) {
  if (!env.AI_USAGE) {
    throw Error("Cloudflare KV binding 'AI_USAGE' is required for durable quota enforcement.");
  }
  const currentVal = await env.AI_USAGE.get(dayKey);
  const current = currentVal ? parseInt(currentVal, 10) : 0;
  if (current >= limit) {
    return { allowed: false, count: current };
  }
  await env.AI_USAGE.put(dayKey, (current + 1).toString(), { expirationTtl: 86400 });
  return { allowed: true, count: current + 1 };
}

function cleanGujaratiTranslation(raw) {
  let text = String(raw || "")
    .replace(/\r?\n/g, " ")
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/^(gujarati|output|answer|translation)\s*[:\-–]\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  // Strip any parenthetical notes/romanization appended after the Gujarati text
  text = text.replace(/\s*\([^)]*[a-zA-Z]{3,}[^)]*\)\s*$/g, "").trim();
  if (text.length > 90) text = text.slice(0, 90).trim();
  return text;
}

async function handleTranslate(request, env, user, cors) {
  let body;
  try {
    body = await request.json();
  } catch (_) {
    return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
      status: 400,
      headers: { "Content-Type": "application/json", ...cors }
    });
  }

  const productName = String(body?.productName || body?.text || "").replace(/\s+/g, " ").trim().slice(0, 160);
  if (!productName) {
    return new Response(JSON.stringify({ error: "Missing 'productName' parameter" }), {
      status: 400,
      headers: { "Content-Type": "application/json", ...cors }
    });
  }

  try {
    const usage = await checkAndIncrementUsage(env, user.translateDayKey, DAILY_TRANSLATE_LIMIT_PER_USER);
    if (!usage.allowed) {
      return new Response(
        JSON.stringify({
          error: `Daily translation quota reached (${DAILY_TRANSLATE_LIMIT_PER_USER}/day). You can still type or paste Gujarati manually.`,
          quotaReached: true
        }),
        { status: 429, headers: { "Content-Type": "application/json", ...cors } }
      );
    }
  } catch (quotaErr) {
    return new Response(
      JSON.stringify({ error: "Quota enforcement error: " + quotaErr.message }),
      { status: 500, headers: { "Content-Type": "application/json", ...cors } }
    );
  }

  const systemPrompt = [
    "You convert English Indian supermarket product titles into short, natural everyday Gujarati shelf board names.",
    "Rules:",
    "1. Use simple spoken Gujarati words customers in Gujarat supermarkets naturally understand.",
    "2. Transliterate recognizable brand/model names into natural Gujarati script (e.g. NAYASA -> નાયાસા, NELCON -> નેલકોન).",
    "3. Keep standard quantity units as crisp English tokens when present: ML, LTR, LT, L, G, GM, KG, CM, INCH.",
    "4. Do NOT include PCS count, MRP, SAVE, Rs, ₹, prices, promos, quotes, explanations, or English repetitions.",
    "5. Reply with ONLY the short Gujarati product name on one single line.",
    "Examples:",
    "VEGETABLE CUTTER -> શાકભાજી કટર",
    "NELCON WATER BOTTLE 1 LTR -> નેલકોન પાણીની બોટલ 1 LTR",
    "PLASTIC CONTAINER 250 ML -> પ્લાસ્ટિકનું ડબ્બું 250 ML",
    "NAYASA EASY FUNK CONTAINER 250 ML -> નાયાસા ઈઝી ફંક ડબ્બો 250 ML"
  ].join("\n");

  let lastError = "Translation model unavailable";
  for (const modelId of TRANSLATE_MODELS) {
    try {
      const aiRes = await env.AI.run(modelId, {
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: productName }
        ],
        max_tokens: 80,
        temperature: 0.2
      });
      const rawText = aiRes?.response ?? aiRes?.result?.response ?? aiRes?.choices?.[0]?.message?.content ?? "";
      const cleaned = cleanGujaratiTranslation(rawText);
      if (cleaned && /[\u0A80-\u0AFF]/.test(cleaned)) {
        return new Response(
          JSON.stringify({ gujaratiName: cleaned, model: modelId }),
          { headers: { "Content-Type": "application/json", ...cors } }
        );
      }
      lastError = "Model returned non-Gujarati output";
    } catch (err) {
      lastError = err?.message || String(err);
    }
  }

  return new Response(
    JSON.stringify({ error: "Gujarati translation failed: " + lastError }),
    { status: 502, headers: { "Content-Type": "application/json", ...cors } }
  );
}

function extractFirstJsonObject(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  const fenced = s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  try {
    return JSON.parse(fenced);
  } catch (_) {}
  const first = s.indexOf("{");
  const last = s.lastIndexOf("}");
  if (first >= 0 && last > first) {
    try {
      return JSON.parse(s.slice(first, last + 1));
    } catch (_) {}
  }
  return null;
}

const SMART_REPLICA_VISION_PROMPT = [
  "You are a retail signage layout & print-reconstruction vision engine.",
  "Inspect the provided retail promotional board image and optional OCR bounding-box hints, and reconstruct the ENTIRE poster as a clean editable vector Blueprint v3 JSON object.",
  "Return STRICT JSON ONLY (no markdown, no prose) with this exact top-level schema:",
  "{",
  '  "schemaVersion": 3,',
  '  "orientation": "portrait" | "landscape",',
  '  "background": { "type": "solid" | "gradient", "color": "#HEX", "color2": "#HEX", "angle": 90 },',
  '  "borders": [{ "x": 0..1, "y": 0..1, "w": 0..1, "h": 0..1, "strokeColor": "#HEX", "strokeWidth": 6..24, "rx": 0 }],',
  '  "panels": [{ "id": "p1", "x": 0..1, "y": 0..1, "w": 0..1, "h": 0..1, "fillColor": "#HEX", "strokeColor": "#HEX", "strokeWidth": 0, "rx": 0 }],',
  '  "dividers": [{ "x1": 0..1, "y1": 0..1, "x2": 0..1, "y2": 0..1, "color": "#HEX", "width": 4..18, "style": "solid" }],',
  '  "shapes": [{ "kind": "rect"|"circle"|"ellipse"|"badge", "x": 0..1, "y": 0..1, "w": 0..1, "h": 0..1, "fillColor": "#HEX", "strokeColor": "#HEX", "strokeWidth": 0, "rx": 0 }],',
  '  "artworkCrops": [{ "id": "art1", "x": 0..1, "y": 0..1, "w": 0..1, "h": 0..1, "label": "brand logo", "keepInReconstruction": true }],',
  '  "elements": [{',
  '    "id": "el-1", "panelId": "", "role": "heading"|"subheading"|"product"|"price"|"mrp"|"discount"|"warranty"|"size_qty"|"footer"|"label",',
  '    "text": "...", "x": 0..1, "y": 0..1, "w": 0..1, "h": 0..1, "align": "center"|"left"|"right",',
  '    "fontFamily": "display"|"sans"|"serif", "fontWeight": "700"|"800"|"900", "fontSizePct": 1.5..28,',
  '    "textColor": "#HEX", "bgFillColor": "", "uppercase": false, "uncertain": false, "uncertainReason": ""',
  "  }]",
  "}",
  "CRITICAL RULES:",
  "1. All coordinates x, y, w, h, x1, y1, x2, y2 MUST be normalized decimals between 0 and 1 relative to the full board.",
  "2. Detect multi-panel split boards (two-column left/right or stacked panels, shared top heading, center vertical divider, distinct panel fill colors like yellow or white).",
  "3. Detect exact hierarchy: brand logos/artwork crops, headings, product titles, giant discounts/prices (e.g. 69%, ₹1099 ONLY), warranty strips, qty/size notes (e.g. (3 PCS SET)), and footers (e.g. (FINAL PRICE ON THE PRODUCT)).",
  "4. NEVER include text lines inside artworkCrops. Only use artworkCrops for pure brand icons, emblems, or illustrations.",
  "5. Keep generous clean padding inside borders and dividers so text boxes never touch borders or cross dividers.",
  "6. NEVER guess blurry, distorted, or cropped digits/words. Preserve only clearly readable characters and set uncertain: true with a brief uncertainReason if any token is unclear."
].join("\n");

async function handleSmartReplicaAnalyze(request, env, user, cors) {
  let body;
  try {
    body = await request.json();
  } catch (_) {
    return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
      status: 400,
      headers: { "Content-Type": "application/json", ...cors }
    });
  }

  const imageDataUrl = String(body?.imageDataUrl || "").trim();
  const imgMatch = imageDataUrl.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!imgMatch) {
    return new Response(JSON.stringify({ error: "Missing or invalid imageDataUrl (expected JPEG/PNG/WebP data URL)" }), {
      status: 400,
      headers: { "Content-Type": "application/json", ...cors }
    });
  }
  const mimeType = imgMatch[1].toLowerCase() === "image/jpg" ? "image/jpeg" : imgMatch[1].toLowerCase();
  const base64Data = imgMatch[2].replace(/\s+/g, "");
  if (base64Data.length > 6_800_000) {
    return new Response(JSON.stringify({ error: "Image payload exceeds maximum 5MB upload size." }), {
      status: 413,
      headers: { "Content-Type": "application/json", ...cors }
    });
  }

  const ocrHints = Array.isArray(body?.ocrHints) ? body.ocrHints.slice(0, 48) : [];

  try {
    const usage = await checkAndIncrementUsage(env, user.smartReplicaDayKey, DAILY_SMART_REPLICA_LIMIT_PER_USER);
    if (!usage.allowed) {
      return new Response(
        JSON.stringify({
          error: `Daily Smart Replica AI quota reached (${DAILY_SMART_REPLICA_LIMIT_PER_USER}/day). Local offline layout analysis remains available.`,
          quotaReached: true
        }),
        { status: 429, headers: { "Content-Type": "application/json", ...cors } }
      );
    }
  } catch (quotaErr) {
    return new Response(
      JSON.stringify({ error: "Quota enforcement error: " + quotaErr.message }),
      { status: 500, headers: { "Content-Type": "application/json", ...cors } }
    );
  }

  const hintsText = ocrHints.length
    ? `\nOn-device OCR bounding-box hints (normalized xNorm/yNorm/wNorm/hNorm):\n${JSON.stringify(ocrHints.map(h => ({
        text: h.text, x: h.xNorm, y: h.yNorm, w: h.wNorm, h: h.hNorm, fg: h.textColorHex, bg: h.bgColorHex
      })))}`
    : "\nNo local OCR hints were available; read the image directly.";

  const fullPrompt = `${SMART_REPLICA_VISION_PROMPT}${hintsText}`;

  // 1. Prefer Gemini 2.5 Flash Vision when GEMINI_API_KEY secret is configured on the Worker
  if (env.GEMINI_API_KEY) {
    try {
      const gemRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{
              role: "user",
              parts: [
                { text: fullPrompt },
                { inline_data: { mime_type: mimeType, data: base64Data } }
              ]
            }],
            generationConfig: {
              temperature: 0.1,
              responseMimeType: "application/json"
            }
          })
        }
      );
      if (gemRes.ok) {
        const gemJson = await gemRes.json();
        const rawText = gemJson?.candidates?.[0]?.content?.parts?.[0]?.text || "";
        const parsed = extractFirstJsonObject(rawText);
        if (parsed && Array.isArray(parsed.elements)) {
          return new Response(
            JSON.stringify({ ok: true, provider: "gemini", model: "gemini-2.5-flash", blueprint: parsed }),
            { headers: { "Content-Type": "application/json", ...cors } }
          );
        }
      }
    } catch (_) {
      // Fall through cleanly to Cloudflare Workers AI vision model
    }
  }

  // 2. Fallback: Cloudflare Workers AI Vision model (no external secret required)
  try {
    const aiRes = await env.AI.run(SMART_REPLICA_VISION_MODEL, {
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: fullPrompt },
            { type: "image_url", image_url: { url: `data:${mimeType};base64,${base64Data}` } }
          ]
        }
      ],
      max_tokens: 2048,
      temperature: 0.1
    });
    const rawText = aiRes?.response ?? aiRes?.result?.response ?? aiRes?.choices?.[0]?.message?.content ?? "";
    const parsed = extractFirstJsonObject(rawText);
    if (parsed && Array.isArray(parsed.elements)) {
      return new Response(
        JSON.stringify({ ok: true, provider: "cloudflare-ai", model: SMART_REPLICA_VISION_MODEL, blueprint: parsed }),
        { headers: { "Content-Type": "application/json", ...cors } }
      );
    }
    return new Response(
      JSON.stringify({ error: "Vision model returned unparseable blueprint JSON." }),
      { status: 502, headers: { "Content-Type": "application/json", ...cors } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: "Smart Replica AI analysis failed: " + (err?.message || String(err)) }),
      { status: 502, headers: { "Content-Type": "application/json", ...cors } }
    );
  }
}

export default {
  async fetch(request, env) {
    const cors = getCorsHeaders();
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    if (request.method === "GET") {
      return new Response(
        JSON.stringify({
          status: "ok",
          service: "AUREM AI Board Studio",
          defaultModel: DEFAULT_MODEL,
          supportedModels: ALLOWED_MODELS,
          translateEndpoint: "/translate",
          smartReplicaEndpoint: "/smart-replica/analyze",
          smartReplicaVisionModel: SMART_REPLICA_VISION_MODEL,
          translateModels: TRANSLATE_MODELS,
          freeTierQuota: `${DAILY_LIMIT_PER_USER} generations/day`,
          translateQuota: `${DAILY_TRANSLATE_LIMIT_PER_USER} translations/day`,
          smartReplicaQuota: `${DAILY_SMART_REPLICA_LIMIT_PER_USER} reconstructions/day`,
          timestamp: new Date().toISOString()
        }),
        { headers: { "Content-Type": "application/json", ...cors } }
      );
    }

    if (request.method !== "POST") {
      return new Response(JSON.stringify({ error: "Method Not Allowed" }), {
        status: 405,
        headers: { "Content-Type": "application/json", ...cors }
      });
    }

    // MANDATORY AUTHENTICATION: Reject every unauthenticated request
    const authHeader = request.headers.get("Authorization") || "";
    const idToken = authHeader.replace(/^Bearer\s+/i, "").trim();

    if (!idToken) {
      return new Response(
        JSON.stringify({ error: "Authentication required. Google ID token missing." }),
        { status: 401, headers: { "Content-Type": "application/json", ...cors } }
      );
    }

    const authResult = await verifyGoogleToken(idToken);
    if (!authResult.valid) {
      return new Response(
        JSON.stringify({ error: authResult.error }),
        { status: 401, headers: { "Content-Type": "application/json", ...cors } }
      );
    }

    const user = authResult;

    if (path === "/translate") {
      return handleTranslate(request, env, user, cors);
    }
    if (path === "/smart-replica/analyze") {
      return handleSmartReplicaAnalyze(request, env, user, cors);
    }

    // Enforce durable daily free usage quota
    try {
      const usage = await checkAndIncrementUsage(env, user.dayKey, DAILY_LIMIT_PER_USER);
      if (!usage.allowed) {
        return new Response(
          JSON.stringify({
            error: `Daily free quota reached (${DAILY_LIMIT_PER_USER} generations/day). Quota resets tomorrow.`,
            quotaReached: true
          }),
          { status: 429, headers: { "Content-Type": "application/json", ...cors } }
        );
      }
    } catch (quotaErr) {
      return new Response(
        JSON.stringify({ error: "Quota enforcement error: " + quotaErr.message }),
        { status: 500, headers: { "Content-Type": "application/json", ...cors } }
      );
    }

    // Parse payload
    let prompt = "";
    let width = 1024;
    let height = 1024;
    let requestedModel = DEFAULT_MODEL;
    const images = [];

    try {
      const contentType = request.headers.get("content-type") || "";
      if (contentType.includes("multipart/form-data")) {
        const formData = await request.formData();
        prompt = (formData.get("prompt") || "").toString().trim();
        const m = (formData.get("model") || "").toString().trim();
        if (m && ALLOWED_MODELS.includes(m)) requestedModel = m;

        const w = parseInt(formData.get("width"), 10);
        const h = parseInt(formData.get("height"), 10);
        if (!isNaN(w) && w > 0) width = w;
        if (!isNaN(h) && h > 0) height = h;

        // Extract up to 4 reference images (image_0 to image_3)
        for (let i = 0; i < 4; i++) {
          const imgField = formData.get(`image_${i}`) || formData.get(`image${i}`);
          if (imgField && typeof imgField === "object") {
            const arrayBuffer = await imgField.arrayBuffer();
            images.push([...new Uint8Array(arrayBuffer)]);
          }
        }
      } else {
        const json = await request.json().catch(() => ({}));
        prompt = (json.prompt || "").toString().trim();
        const m = (json.model || "").toString().trim();
        if (m && ALLOWED_MODELS.includes(m)) requestedModel = m;
        if (json.width) width = json.width;
        if (json.height) height = json.height;
      }
    } catch (parseErr) {
      return new Response(
        JSON.stringify({ error: "Failed to parse request payload: " + parseErr.message }),
        { status: 400, headers: { "Content-Type": "application/json", ...cors } }
      );
    }

    if (!prompt || prompt.length < 3) {
      return new Response(
        JSON.stringify({ error: "Missing or invalid 'prompt' parameter" }),
        { status: 400, headers: { "Content-Type": "application/json", ...cors } }
      );
    }

    try {
      let aiInput;

      if (requestedModel === "@cf/black-forest-labs/flux-1-schnell") {
        // FLUX.1 Schnell strictly forbids width/height and references (Error 5006)
        aiInput = {
          prompt,
          steps: 4
        };
      } else {
        aiInput = {
          prompt,
          width,
          height
        };

        if (images.length > 0) {
          aiInput.image = images[0];
          if (images.length > 1) {
            aiInput.images = images;
          }
        }
      }

      const aiResponse = await env.AI.run(requestedModel, aiInput);

      let imageBytes = null;
      let contentType = "image/jpeg";

      if (aiResponse instanceof Uint8Array || aiResponse instanceof ArrayBuffer) {
        imageBytes = new Uint8Array(aiResponse);
      } else if (aiResponse && typeof aiResponse === "object") {
        if (aiResponse.image && typeof aiResponse.image === "string") {
          const b64 = aiResponse.image.replace(/^data:image\/[a-z]+;base64,/, "");
          const bin = atob(b64);
          imageBytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) imageBytes[i] = bin.charCodeAt(i);
        } else if (aiResponse instanceof ReadableStream) {
          const buf = await new Response(aiResponse).arrayBuffer();
          imageBytes = new Uint8Array(buf);
        }
      }

      if (!imageBytes || imageBytes.length < 100) {
        throw Error("AI model returned invalid or empty image output");
      }

      // Detect format: JPEG (FF D8 FF) or PNG (89 50 4E 47)
      const isJpeg = imageBytes[0] === 0xff && imageBytes[1] === 0xd8 && imageBytes[2] === 0xff;
      const isPng = imageBytes[0] === 0x89 && imageBytes[1] === 0x50 && imageBytes[2] === 0x4e && imageBytes[3] === 0x47;

      if (isJpeg) {
        contentType = "image/jpeg";
      } else if (isPng) {
        contentType = "image/png";
      } else {
        try {
          const text = new TextDecoder().decode(imageBytes);
          const json = JSON.parse(text);
          if (json.error) throw Error(json.error);
        } catch (_) {}
        throw Error("Generated output is not a valid JPEG/PNG image stream");
      }

      return new Response(imageBytes, {
        headers: {
          "Content-Type": contentType,
          "Cache-Control": "public, max-age=86400",
          ...cors
        }
      });
    } catch (err) {
      return new Response(
        JSON.stringify({ error: "Cloudflare AI generation failed: " + err.message }),
        { status: 500, headers: { "Content-Type": "application/json", ...cors } }
      );
    }
  }
};
