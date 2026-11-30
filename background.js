// ============================================================
//  Adblock / DNR rules go below this comment if you have any.
// ============================================================

// The provider host is named exactly once, here.
const API_BASE = 'https://api.groq.com/openai/v1';
const CHAT_URL = `${API_BASE}/chat/completions`;
const MODELS_URL = `${API_BASE}/models`;

const MAX_FETCH_BYTES = 12 * 1024 * 1024;
const MAX_OUT_BYTES = 4 * 1024 * 1024;

async function getKey() {
  const { apiKey } = await chrome.storage.local.get('apiKey');
  return apiKey || '';
}

function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

async function apiCall(url, { method = 'GET', body, retries = 2 } = {}) {
  const key = await getKey();
  if (!key) return { ok: false, status: 0, error: 'No API key stored' };

  let last = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}` },
        body: body ? JSON.stringify(body) : undefined
      });
    } catch (err) {
      return { ok: false, status: 0, error: `Network: ${err.message}` };
    }

    if (res.ok) return { ok: true, status: res.status, data: await res.json().catch(() => null) };

    const payload = await res.json().catch(() => null);
    const apiMsg = payload?.error?.message || '';

    if (res.status === 401) return { ok: false, status: 401, error: apiMsg || 'Invalid API key (401)' };
    if (res.status === 403) return { ok: false, status: 403, error: apiMsg || 'Key lacks access to this resource (403)' };

    last = apiMsg || `HTTP ${res.status}`;
    if (res.status !== 429) return { ok: false, status: res.status, error: last };

    const secs = Number(res.headers.get('retry-after'));
    const waitMs = Math.min(Number.isFinite(secs) && secs > 0 ? secs * 1000 : (attempt + 1) * 2000, 20000);
    if (attempt < retries) await new Promise(r => setTimeout(r, waitMs));
  }
  return { ok: false, status: 429, error: last || 'Rate limited after retries' };
}

async function fetchImageDataUrl(url) {
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_FETCH_BYTES) throw new Error('image too large to fetch');

  const declared = (res.headers.get('content-type') || '').split(';')[0].trim();
  let blob = new Blob([buf], { type: declared || 'image/jpeg' });

  // Downscale before base64: the provider caps inline images and a 4 MP photo
  // blows past that. Vision only needs ~1 MP of a quiz diagram.
  try {
    const bitmap = await createImageBitmap(blob);
    const maxDim = 1024;
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(w, h);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
    if (typeof bitmap.close === 'function') bitmap.close();
    blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
  } catch (err) {
    console.warn('[SimpleAdBlocker] Downscale skipped, using original bytes:', err.message);
  }

  if (blob.size > MAX_OUT_BYTES) throw new Error('image too large after downscale');

  const mime = blob.type && /^image\//.test(blob.type) ? blob.type : 'image/jpeg';
  return `data:${mime};base64,${toBase64(await blob.arrayBuffer())}`;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;
  (async () => {
    try {
      switch (msg.type) {
        case 'fetchImage':
          sendResponse({ ok: true, dataUrl: await fetchImageDataUrl(msg.url) });
          return;
        case 'apiChat':
          sendResponse(await apiCall(CHAT_URL, { method: 'POST', body: msg.body }));
          return;
        case 'apiModels':
          sendResponse(await apiCall(MODELS_URL));
          return;
      }
    } catch (err) {
      sendResponse({ ok: false, status: 0, error: err.message });
    }
  })();
  return true;
});