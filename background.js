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

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg?.type === 'fetchImage' && msg.url) {
        fetchImageAsDataUrl(msg.url)
            .then(dataUrl => sendResponse({ ok: true, dataUrl }))
            .catch(err => sendResponse({ ok: false, error: err.message }));
        return true;
    }
});
