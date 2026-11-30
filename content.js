// Ordered preference. Resolved against the live /models list at runtime.
const ANSWER_MODELS = ["openai/gpt-oss-120b", "qwen/qwen3.8-27b"];
const VISION_MODELS = [
    "qwen/qwen3.8-27b",
    "qwen/qwen3-vl-32b-instruct",
    "meta-llama/llama-4-maverick-17b-128e-instruct"
];
const SCOPED_HOSTS = ['lmspro.id', 'cazboxedu.id', 'webbrowsertools.com'];
const TEXT_INPUT_TYPES = /^(text|search|number|email|url|password|tel)$/i;

let resolvedAnswer = null;
let resolvedVision = null;
let API_KEY = "";
let busy = false;

const IS_TOP = (() => { try { return window.top === window; } catch (_) { return true; } })();

function relay(msg) {
    return new Promise(resolve => {
        chrome.runtime.sendMessage(msg, r => {
            void chrome.runtime.lastError;
            resolve(r || { ok: false, error: 'no response from background (worker asleep?)' });
        });
    });
}

function getApiKey() {
    return new Promise(resolve => {
        chrome.storage.local.get(['apiKey'], (stored) => {
            API_KEY = stored.apiKey || "";
            resolve(API_KEY);
        });
    });
}

async function chatRequest(body) {
    const r = await relay({ type: 'apiChat', body });
    if (r.ok) return r.data;
    throw new Error(r.error || `HTTP ${r.status}`);
}

function isModelError(err) {
    return /does not exist|do not have access|decommission|model_not_found/i.test(err.message);
}

async function resolveModels() {
    const r = await relay({ type: 'apiModels' });
    if (!r.ok) throw new Error(r.error || 'could not list models');
    const ids = new Set((r.data?.data || []).map(m => m.id));
    resolvedAnswer = ANSWER_MODELS.find(m => ids.has(m)) || null;
    resolvedVision = VISION_MODELS.find(m => ids.has(m)) || null;
    return { ids };
}

async function chatWithModels(models, messages, opts = {}) {
    let lastErr = null;
    const seen = new Set();
    for (const model of models) {
        if (!model || seen.has(model)) continue;
        seen.add(model);
        const body = {
            model,
            messages,
            temperature: opts.temperature ?? 0.2,
            max_tokens: opts.max_tokens ?? 2048
        };
        if (/^(qwen\/|openai\/gpt-oss)/.test(model)) {
            body.reasoning_effort = opts.reasoning_effort || 'low';
        }
        try {
            return { data: await chatRequest(body), model };
        } catch (err) {
            lastErr = err;
            if (!isModelError(err)) throw err;
            console.warn(`[SimpleAdBlocker] ${model} rejected by API, trying next`);
        }
    }
    throw lastErr || new Error('no model candidates');
}

function stripThinking(text) {
    return (text || '')
        .replace(/ thinking[\s\S]*?<\/think>/gi, '')
        .replace(/```(?:\w*)\n?([\s\S]*?)```/g, '$1')
        .trim();
}

/* ============================ HUD ============================ */

let hudRoot = null;
let hudRowsEl = null;
let hudResults = [];

function hudPost(op, data) {
    if (IS_TOP) return;
    try { window.top.postMessage({ type: 'sab-hud', op, ...data }, '*'); } catch (_) {}
}

function hudDestroy() {
    if (hudRoot && hudRoot.host && hudRoot.host.isConnected) hudRoot.host.remove();
    hudRoot = null;
    hudRowsEl = null;
    hudResults = [];
}

function hudMount(frameLabel) {
    if (!IS_TOP) { hudPost('start', { from: frameLabel }); return; }
    hudDestroy();

    const host = document.createElement('div');
    host.style.cssText = 'all:initial;position:fixed;top:12px;right:12px;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>
        *{box-sizing:border-box;margin:0;padding:0}
        .panel{font:12px/1.45 ui-monospace,Menlo,Consolas,monospace;background:#0f1419;color:#e6edf3;
               border:1px solid #2a323c;border-radius:10px;width:372px;max-height:72vh;
               display:flex;flex-direction:column;box-shadow:0 12px 34px rgba(0,0,0,.5);overflow:hidden}
        .hdr{display:flex;align-items:center;justify-content:space-between;padding:8px 10px;
             background:#151c23;border-bottom:1px solid #2a323c}
        .ttl{font-weight:700;letter-spacing:.05em;text-transform:uppercase;font-size:11px;color:#9fb3c8}
        .x{background:none;border:0;color:#9fb3c8;font-size:16px;cursor:pointer;line-height:1;padding:0 4px}
        .x:hover{color:#fff}
        .meta{padding:6px 10px;color:#7d8b99;font-size:11px;border-bottom:1px solid #1c232b}
        .meta b{color:#9fb3c8;font-weight:600}
        .rows{overflow:auto;flex:1}
        .row{display:flex;gap:8px;padding:4px 10px;border-bottom:1px solid #161d24;align-items:flex-start}
        .row b{flex:0 0 11px}
        .ok b{color:#3fb950}.no b{color:#f85149}
        .det{color:#8b9aa8;font-size:11px;word-break:break-word}
        .ftr{display:flex;gap:6px;padding:8px 10px;background:#151c23;border-top:1px solid #2a323c}
        button.act{flex:1;background:#1f2933;color:#dbe6f0;border:1px solid #33404d;
                   border-radius:6px;padding:5px;font:inherit;font-size:11px;cursor:pointer}
        button.act:hover{background:#27333f}
        .sum{padding:6px 10px;font-weight:700;font-size:11px}
        .sum.good{color:#3fb950;background:#0d1f12}
        .sum.bad{color:#f85149;background:#20100f}
      </style>
      <div class="panel">
        <div class="hdr"><span class="ttl">SAB diagnostics</span><button class="x" title="close">×</button></div>
        <div class="meta">frame <b class="fr"></b> · Shift+S answer · Shift+Alt+S diagnostics</div>
        <div class="rows"></div>
        <div class="sum" hidden></div>
        <div class="ftr"><button class="act again">Run again</button><button class="act copy">Copy report</button></div>
      </div>`;

    document.documentElement.appendChild(host);

    hudRoot = root;
    hudRowsEl = root.querySelector('.rows');
    hudResults = [];
    root.querySelector('.fr').textContent = frameLabel;
    root.querySelector('.x').addEventListener('click', hudDestroy);
    root.querySelector('.again').addEventListener('click', () => { if (!busy) runDiagnostics(); });
    root.querySelector('.copy').addEventListener('click', () => {
        const report = {
            url: location.href,
            at: new Date().toISOString(),
            runtime: chrome.runtime?.id ? 'alive' : 'dead',
            results: hudResults
        };
        if (navigator.clipboard) navigator.clipboard.writeText(JSON.stringify(report, null, 2)).catch(() => {});
    });
}

function hudRow(name, ok, detail) {
    if (!IS_TOP) { hudPost('row', { name, ok, detail }); return; }
    hudResults.push({ check: name, result: ok ? 'PASS' : 'FAIL', detail });
    if (!hudRowsEl) return;

    const row = document.createElement('div');
    row.className = 'row ' + (ok ? 'ok' : 'no');
    const mark = document.createElement('b');
    mark.textContent = ok ? '✓' : '✗';
    const wrap = document.createElement('div');
    const label = document.createElement('div');
    label.textContent = name;
    wrap.appendChild(label);
    if (detail) {
        const det = document.createElement('div');
        det.className = 'det';
        det.textContent = detail;
        wrap.appendChild(det);
    }
    row.append(mark, wrap);
    hudRowsEl.appendChild(row);
    hudRowsEl.scrollTop = hudRowsEl.scrollHeight;
}

function hudSummary(failed) {
    if (!IS_TOP) { hudPost('done', { failed }); return; }
    if (!hudRoot) return;
    const sum = hudRoot.querySelector('.sum');
    if (!sum) return;
    sum.hidden = false;
    sum.className = 'sum ' + (failed ? 'bad' : 'good');
    sum.textContent = failed ? `${failed} CHECK(S) FAILED` : 'ALL CHECKS PASSED';
}

function trace(name, ok, detail = '') {
    console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`);
    hudRow(name, ok, detail);
}

if (IS_TOP) {
    window.addEventListener('message', (e) => {
        const d = e.data;
        if (!d || d.type !== 'sab-hud') return;
        if (d.op === 'start') hudMount(d.from || 'iframe');
        else if (d.op === 'row') hudRow(d.name, d.ok, d.detail);
        else if (d.op === 'done') hudSummary(d.failed);
    });
}

/* ============================ CAPTURE ============================ */

function downscaleAndEncode(img) {
    return new Promise((resolve, reject) => {
        try {
            const maxDim = 1024;
            const w0 = img.naturalWidth || img.width;
            const h0 = img.naturalHeight || img.height;
            if (!w0 || !h0) return reject(new Error('no dimensions'));
            const scale = Math.min(1, maxDim / Math.max(w0, h0));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(w0 * scale));
            canvas.height = Math.max(1, Math.round(h0 * scale));
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            canvas.toBlob(b => {
                if (!b) return reject(new Error('toBlob failed'));
                const reader = new FileReader();
                reader.onloadend = () => resolve(reader.result);
                reader.onerror = reject;
                reader.readAsDataURL(b);
            }, 'image/jpeg', 0.8);
        } catch (err) {
            reject(err);
        }
    });
}

async function getImageDataUrl(img) {
    try {
        const resp = await relay({ type: 'fetchImage', url: img.currentSrc || img.src });
        if (resp?.ok && resp.dataUrl) return resp.dataUrl;
        console.warn('[SimpleAdBlocker] Background fetch failed:', resp?.error);
    } catch (err) {
        console.warn('[SimpleAdBlocker] Background fetch unavailable:', err.message);
    }
    try {
        return await downscaleAndEncode(img);
    } catch (err) {
        throw new Error(`Image capture failed: ${err.message}`);
    }
}

async function visionExtract(dataUrl, questionText) {
    const prompt = questionText
        ? `This image is part of a quiz question. Read and extract ALL text from this image. Combine with the question text provided. Return only the extracted content, nothing else.\n\nQuestion text: ${questionText}`
        : 'Read and extract ALL text from this image. Return only the extracted content, nothing else.';

    const models = [resolvedVision, ...VISION_MODELS.filter(m => m !== resolvedVision)];
    const { data } = await chatWithModels(models, [{
        role: "user",
        content: [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: dataUrl } }
        ]
    }], { temperature: 0.1, max_tokens: 2048, reasoning_effort: 'none' });

    return stripThinking(data.choices?.[0]?.message?.content) || questionText;
}

async function wikiSearch(query) {
    try {
        const terms = query.replace(/\s+/g, ' ').trim().split(' ').slice(0, 8).join(' ');
        const resp = await fetch(`https://id.wikipedia.org/w/api.php?action=query&format=json&origin=*&list=search&srlimit=3&srsearch=${encodeURIComponent(terms)}`);
        const data = await resp.json();
        const hits = data?.query?.search || [];
        return hits.map(h => `${h.title}: ${h.snippet.replace(/<[^>]+>/g, '')}`).join('\n');
    } catch (err) {
        console.warn('[SimpleAdBlocker] wiki search unavailable:', err.message);
        return '';
    }
}

/* ============================ DELIVERY ============================ */

function scrapeOptions() {
    return Array.from(document.querySelectorAll('.form-check-exam-ss')).map(el => ({
        el,
        input: el.querySelector('input[type="radio"]'),
        label: el.querySelector('.list-jawaban-soal'),
        letter: el.querySelector('h6')?.innerText?.trim().replace('.', '').toUpperCase() || '',
        text: el.querySelector('.konten-list-jawaban-soal')?.innerText?.trim() || ''
    })).filter(o => o.letter || o.text);
}

function getEssayEditor() {
    return document.querySelector('.note-editor .note-editable') || document.querySelector('.note-editable[contenteditable]');
}

function isPlaceholder(text) {
    return /^(?:[-_–—.\s*]|none|n\/a|kosong|tidak ada jawaban)$/i.test(text.trim());
}

function deliverMCQ(answerRaw, options) {
    const clean = stripThinking(answerRaw);
    const valid = new Set(options.map(o => o.letter).filter(Boolean));

    let letter = null;
    const m = clean.match(/\b([A-E])\b/);
    if (m && valid.has(m[1].toUpperCase())) letter = m[1].toUpperCase();

    for (const opt of options) {
        if (isPlaceholder(opt.text)) continue;

        const isMatch = (letter && opt.letter === letter) ||
            (!letter && opt.text.length > 3 && clean.toLowerCase().includes(opt.text.toLowerCase()));

        if (isMatch) {
            try {
                if (opt.input) opt.input.click();
                else opt.label?.click();
            } catch (err) {
                try { opt.label?.click(); } catch (_) {}
            }
            if (opt.label) {
                opt.label.style.border = '2px solid #2962ff';
                opt.label.style.backgroundColor = 'rgba(41,98,255,0.08)';
            }
            console.log(`[SimpleAdBlocker] Jawaban: ${opt.letter}. ${opt.text}`);
            return true;
        }
    }

    console.warn('[SimpleAdBlocker] No valid option matched, raw answer:', clean);
    if (navigator.clipboard) navigator.clipboard.writeText(clean).catch(() => {});
    return false;
}

function escapeHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function syncTextarea(ta, html) {
    if (!ta) return;
    ta.value = html;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.dispatchEvent(new Event('change', { bubbles: true }));
}

function deliverEssay(answerRaw) {
    const clean = stripThinking(answerRaw);
    if (!clean || clean === '?') {
        console.warn('[SimpleAdBlocker] Essay answer empty');
        return false;
    }

    const html = clean.split(/\n{2,}/)
        .map(p => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
        .join('');

    const editable = getEssayEditor();
    const ta = document.getElementById('editorJawabanEsai');
    let filled = false;

    try {
        const $ = window.jQuery;
        if ($ && editable && $(editable).summernote) {
            $(editable).summernote('code', html);
            filled = true;
        }
    } catch (err) {
        console.warn('[SimpleAdBlocker] Summernote API path failed:', err.message);
    }

    if (!filled && editable) {
        try {
            editable.focus();
            const sel = window.getSelection();
            sel.selectAllChildren(editable);
            document.execCommand('delete');
            document.execCommand('insertHTML', false, html);
            editable.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
            filled = true;
        } catch (err) {
            console.warn('[SimpleAdBlocker] Editor fill failed:', err);
        }
    }

    if (filled) syncTextarea(ta, html);

    if (navigator.clipboard) navigator.clipboard.writeText(clean).catch(() => {});
    console.log(filled ? '[SimpleAdBlocker] Essay answer delivered' : '[SimpleAdBlocker] Essay copied to clipboard only');
    return filled;
}

/* ============================ SELF TEST ============================ */

function probeShield() {
    return new Promise(resolve => {
        const id = Math.random().toString(36).slice(2);
        let settled = false;

        const finish = (payload) => {
            if (settled) return;
            settled = true;
            window.removeEventListener('message', onMsg);
            resolve(payload);
        };

        const onMsg = (e) => {
            if (e.source !== window) return;
            const d = e.data;
            if (!d || d.type !== 'sab-probe-result' || d.id !== id) return;
            finish(d.payload);
        };

        window.addEventListener('message', onMsg);
        window.postMessage({ type: 'sab-probe', id }, '*');
        setTimeout(() => finish(null), 2000);
    });
}

function makeTestImage() {
    const c = document.createElement('canvas');
    c.width = 240;
    c.height = 80;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#000000';
    ctx.font = 'bold 52px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('42', c.width / 2, c.height / 2);
    return c.toDataURL('image/jpeg', 0.9);
}

async function runDiagnostics() {
    if (busy) return [];
    busy = true;
    try {
        hudMount(IS_TOP ? 'top' : 'iframe');

        const results = [];
        const mark = (name, ok, detail = '') => {
            results.push({ check: name, result: ok ? 'PASS' : 'FAIL', detail });
            trace(name, ok, detail);
        };

        resolvedAnswer = null;
        resolvedVision = null;

        console.log('%c[SimpleAdBlocker] DIAGNOSTICS', 'font-weight:bold;font-size:13px');

        mark('Content script loaded', true, `${location.hostname}${location.pathname}`);

        const inScope = SCOPED_HOSTS.some(h => location.hostname === h || location.hostname.endsWith('.' + h));
        mark('Page in extension scope', inScope, location.hostname || '(none)');

        mark('Runtime alive', !!chrome.runtime?.id, chrome.runtime?.id ? 'ok' : 'DEAD — reload the extension');

        const shield = await probeShield();
        mark('Shield alive in MAIN world', !!shield,
            shield
                ? `v${shield.version} hidden=${shield.hidden} state=${shield.visibilityState} hasFocus=${shield.hasFocus} blocked=${shield.blocked}`
                : 'no probe reply — check world:MAIN, matches, all_frames');

        const key = await getApiKey();
        mark('API key stored', !!key, key ? `${key.length} chars, ${key.slice(0, 4)}…` : 'enter it in the popup');

        if (key) {
            let ids = new Set();
            try {
                const listed = await resolveModels();
                ids = listed.ids;
                mark('Provider auth accepted', true, `${ids.size} models visible`);
            } catch (err) {
                mark('Provider auth accepted', false, err.message);
            }

            if (ids.size) {
                mark('Answer model resolved', !!resolvedAnswer,
                    resolvedAnswer || `none of: ${ANSWER_MODELS.join(' | ')}`);
                mark('Vision model resolved', !!resolvedVision,
                    resolvedVision || 'none — image questions will be text-only');
                mark('Legacy model retired (expected)', !ids.has('groq/compound-mini'), 'groq/compound-mini is gone');
                console.log('Sample of accessible IDs:', [...ids].slice(0, 12).join(', '));
            }

            if (resolvedAnswer) {
                const chat = await relay({
                    type: 'apiChat',
                    body: {
                        model: resolvedAnswer,
                        messages: [{ role: 'user', content: 'Reply with exactly: OK' }],
                        temperature: 0,
                        max_tokens: 64
                    }
                });
                const txt = chat.data?.choices?.[0]?.message?.content || '';
                mark('Answer model round-trip', chat.ok && /ok/i.test(txt),
                    chat.ok ? JSON.stringify(txt.slice(0, 40)) : chat.error);
            }

            if (resolvedVision) {
                const img = makeTestImage();
                const vis = await relay({
                    type: 'apiChat',
                    body: {
                        model: resolvedVision,
                        messages: [{
                            role: 'user',
                            content: [
                                { type: 'text', text: 'What number is in this image? Reply with digits only.' },
                                { type: 'image_url', image_url: { url: img } }
                            ]
                        }],
                        temperature: 0,
                        max_tokens: 64
                    }
                });
                const out = stripThinking(vis.data?.choices?.[0]?.message?.content || '');
                mark('Vision round-trip (expect 42)', vis.ok && out.includes('42'),
                    vis.ok ? JSON.stringify(out.slice(0, 40)) : vis.error);
            }
        }

        const wiki = await wikiSearch('Indonesia');
        mark('Wikipedia reachable', wiki.length > 0, wiki ? `${wiki.length} chars` : 'empty — host_permissions missing?');

        const failed = results.filter(r => r.result === 'FAIL').length;
        console.table(results);
        console.log(failed
            ? `%c${failed} CHECK(S) FAILED`
            : '%cALL CHECKS PASSED',
            failed ? 'color:#c00;font-weight:bold' : 'color:#0a0;font-weight:bold');

        hudSummary(failed);
        return results;
    } finally {
        busy = false;
    }
}

window.__sabDiagnostics = runDiagnostics;

/* ============================ HOTKEY ============================ */

async function onHotkey(e) {
    if (e.repeat) return;
    if (!e.shiftKey || e.ctrlKey || e.metaKey) return;
    if (String(e.key).toLowerCase() !== 's') return;

    const forceDiag = e.altKey;
    const t = e.target;
    const tag = t && t.tagName ? t.tagName.toLowerCase() : 'unknown';
    const typing = t && (t.tagName === 'TEXTAREA' ||
        (t.tagName === 'INPUT' && TEXT_INPUT_TYPES.test(t.type || '')));
    if (typing && !forceDiag) return;
    if (busy) return;

    hudMount(IS_TOP ? 'top' : 'iframe');
    trace('Shift+S reached the listener', true,
        `${new Date().toLocaleTimeString()} · target <${tag}>${forceDiag ? ' · forced' : ''}`);

    const soalContainer = document.querySelector('.card .dangerous-html');

    if (!soalContainer || forceDiag) {
        if (!soalContainer) trace('Question container', false, '.card .dangerous-html not found — homepage mode');
        await runDiagnostics();
        return;
    }

    trace('Question container', true, '.card .dangerous-html found');

    const allOptions = scrapeOptions();
    const essayEditor = getEssayEditor();
    const isEssay = allOptions.length === 0 && !!essayEditor;

    if (!allOptions.length && !essayEditor) {
        trace('Answer targets', false, 'no options and no essay editor');
        hudSummary(1);
        return;
    }

    const options = isEssay
        ? allOptions
        : allOptions.filter(o => o.text.length > 0 && !/^(?:-+|_+|\s*)$/.test(o.text));

    if (!isEssay && !options.length) {
        trace('Options scraped', false, 'all placeholders');
        hudSummary(1);
        return;
    }

    trace('Answer targets', true, isEssay ? 'essay editor' : `${options.length} usable options`);

    busy = true;
    let failed = 0;
    try {
        const key = await getApiKey();
        if (!key) {
            trace('API key stored', false, 'enter it in the popup');
            hudSummary(1);
            return;
        }

        let questionText = soalContainer.innerText?.trim() || '';
        trace('Question text', !!questionText, `${questionText.length} chars`);

        const imgEl = soalContainer.querySelector('img');
        if (imgEl && (imgEl.currentSrc || imgEl.src)) {
            let dataUrl = null;
            try {
                dataUrl = await getImageDataUrl(imgEl);
                trace('Image captured', true, `${dataUrl.length} chars`);
            } catch (err) {
                trace('Image captured', false, err.message);
            }
            if (dataUrl) {
                try {
                    questionText = await visionExtract(dataUrl, questionText);
                    trace('Vision extract', true, `${questionText.length} chars`);
                } catch (err) {
                    trace('Vision extract', false, err.message);
                }
            }
        }

        const wikiContext = await wikiSearch(questionText);
        trace('Reference context', wikiContext.length > 0, wikiContext ? `${wikiContext.length} chars` : 'none');

        let userMsg = `Soal: ${questionText}\n`;
        if (!isEssay) {
            userMsg += `\nPilihan:\n${options.map(o => `${o.letter}. ${o.text}`).join('\n')}\n`;
            userMsg += `\nReturn ONLY the correct option letter. No explanation.`;
        } else {
            userMsg += `\nAnswer the essay question completely but concisely, in the same language as the question. Plain text only, no markdown. Use web search if needed for factual accuracy.`;
        }
        if (wikiContext) userMsg += `\n\nReference context from encyclopedia:\n${wikiContext}`;

        if (!resolvedAnswer) await resolveModels();
        if (!resolvedAnswer) throw new Error('no answer model available on this key');

        const answerModels = [resolvedAnswer, ...ANSWER_MODELS.filter(m => m !== resolvedAnswer)];
        const { data, model: usedModel } = await chatWithModels(
            answerModels,
            [{ role: "user", content: userMsg }],
            { temperature: 0.2, max_tokens: 4096, reasoning_effort: 'low' }
        );
        if (usedModel !== resolvedAnswer) resolvedAnswer = usedModel;
        trace('Model answered', true, usedModel);

        const msg = data.choices?.[0]?.message;
        const hasil = msg?.content || '?';

        if (msg?.executed_tools?.length) {
            trace('Web search used', true, `${msg.executed_tools[0].search_results?.results?.length || 0} results`);
        }

        if (isEssay) {
            const ok = deliverEssay(hasil);
            trace('Delivered', ok, ok ? 'editor filled' : 'clipboard only');
            if (!ok) failed++;
        } else {
            const ok = deliverMCQ(hasil, options);
            trace('Delivered', ok, ok ? 'option clicked' : `raw: ${stripThinking(hasil).slice(0, 60)}`);
            if (!ok) failed++;
        }
    } catch (err) {
        failed++;
        trace('Fatal', false, err.message);
        console.error('[SimpleAdBlocker]', err);
    } finally {
        busy = false;
        hudSummary(failed);
    }
}

// Capture phase: the page cannot stopPropagation its way past this.
window.addEventListener('keydown', onHotkey, true);
console.log('[SimpleAdBlocker] hotkey armed: Shift+S (Shift+Alt+S forces diagnostics)');