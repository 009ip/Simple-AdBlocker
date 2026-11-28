'use strict';

/*
 * background.js — the only place that talks to api.groq.com.
 *
 * Why: content scripts are subject to the *page's* CORS policy, so a fetch to
 * Groq from content.js can be blocked. The background page is covered by
 * host_permissions and is not CORS-restricted. Routing through here also keeps
 * the API key out of the page's JS context.
 */

const api = globalThis.browser ?? globalThis.chrome;

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

// Groq's vision-capable model, newest first. First one that the key can reach wins.
const VISION_MODELS = [
    'meta-llama/llama-4-scout-17b-16e-instruct',
    'meta-llama/llama-4-maverick-17b-128e-instruct'
];

function getApiKey() {
    return new Promise((resolve) => {
        api.storage.local.get(['apiKey'], (stored) => resolve(stored?.apiKey || ''));
    });
}

async function fetchImageAsDataUrl(url) {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const blob = await resp.blob();

    let outBlob = blob;
    try {
        const bitmap = await createImageBitmap(blob);
        const maxDim = 1024;
        const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
        const w = Math.max(1, Math.round(bitmap.width * scale));
        const h = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = new OffscreenCanvas(w, h);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bitmap, 0, 0, w, h);
        outBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
    } catch (err) {
        console.warn('[SimpleAdBlocker] Downscale failed, using original:', err.message);
    }

    const buf = await outBlob.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return 'data:image/jpeg;base64,' + btoa(binary);
}

function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

async function postGroq(key, body) {
    const response = await fetch(GROQ_URL, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${key}`
        },
        body: JSON.stringify(body)
    });

    if (response.ok) {
        return { ok: true, status: response.status, data: await response.json() };
    }

    const data = await response.json().catch(() => null);
    return {
        ok: false,
        status: response.status,
        error: data?.error?.message || `HTTP ${response.status}`,
        code: data?.error?.code || null,
        retryAfter: Number(response.headers.get('retry-after')) || 0
    };
}

function isModelMissing(result) {
    if (!result || result.ok) return false;
    const msg = (result.error || '').toLowerCase();
    return result.status === 404 ||
        result.code === 'model_not_found' ||
        result.code === 'model_decommissioned' ||
        msg.includes('model') && (msg.includes('not found') || msg.includes('does not exist') || msg.includes('decommission'));
}

async function groqRequest(body, retries = 2) {
    const key = await getApiKey();
    if (!key) {
        const err = new Error('No API key set. Click the extension icon to add one.');
        err.code = 'NO_KEY';
        throw err;
    }

    // Vision calls: fall back to the next known-good model if this one is gone.
    const modelList = (body.model === 'vision' || body.__vision)
        ? VISION_MODELS
        : [body.model];

    const payload = { ...body };
    delete payload.__vision;

    let last = null;

    for (const model of modelList) {
        payload.model = model;

        for (let attempt = 0; attempt <= retries; attempt++) {
            const result = await postGroq(key, payload);

            if (result.ok) return result.data;

            if (isModelMissing(result)) {
                last = result;
                break; // try next model in the list
            }

            if (result.status === 429 && attempt < retries) {
                await sleep(result.retryAfter || (attempt + 1) * 2000);
                continue;
            }

            const err = new Error(result.error);
            err.code = result.code;
            err.status = result.status;
            throw err;
        }
    }

    const err = new Error(last?.error || 'Request failed');
    err.code = last?.code;
    err.status = last?.status;
    throw err;
}

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg?.type === 'fetchImage' && msg.url) {
        fetchImageAsDataUrl(msg.url)
            .then((dataUrl) => sendResponse({ ok: true, dataUrl }))
            .catch((err) => sendResponse({ ok: false, error: err.message }));
        return true;
    }

    if (msg?.type === 'groq' && msg.body) {
        groqRequest(msg.body, msg.retries ?? 2)
            .then((data) => sendResponse({ ok: true, data }))
            .catch((err) => sendResponse({
                ok: false,
                error: err.message,
                code: err.code || null,
                status: err.status || 0
            }));
        return true;
    }

    return false;
});
