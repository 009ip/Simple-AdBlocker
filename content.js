// Ordered preference. Resolved against the live /models list at runtime.
const ANSWER_MODELS = ["openai/gpt-oss-120b", "qwen/qwen3.8-27b"];
const VISION_MODELS = [
    "qwen/qwen3.8-27b",
    "qwen/qwen3-vl-32b-instruct",
    "meta-llama/llama-4-maverick-17b-128e-instruct"
];
const SCOPED_HOSTS = ['lmspro.id', 'cazboxedu.id', 'webbrowsertools.com'];
const TEXT_INPUT_TYPES = /^(text|search|number|email|url|password|tel)$/i;

const MULTI_HINTS = /(pilihan\s*ganda\s*kompleks|lebih\s+dari\s+satu|semua\s+jawaban\s+(yang\s+)?benar|jawaban\s+(yang\s+)?benar\s+(bisa|dapat|lebih)|pilih\s+(semua|beberapa|lebih)|pilih\s+\d+\s+jawaban|\d+\s+jawaban\s+(yang\s+)?benar)/i;

const HOTKEY_ANSWER = 'Shift+S';
const HOTKEY_DEBUG = 'Alt+Shift+S';

let resolvedAnswer = null;
let resolvedVision = null;
let API_KEY = "";
let busy = false;
let keyTrace = true;
let lastKey = null;

const IS_TOP = (() => { try { return window.top === window; } catch (_) { return true; } })();

/* ============================ LOG ============================ */

const TAG = '%c[SAB]';
const TAG_STYLE = 'color:#2962ff;font-weight:700';

const log = (...a) => console.log(TAG, TAG_STYLE, ...a);
const warn = (...a) => console.warn(TAG, TAG_STYLE, ...a);
const fail = (...a) => console.error(TAG, TAG_STYLE, ...a);
const traceKey = (...a) => console.debug(TAG, TAG_STYLE, ...a);

function msSince(t0) {
    return `${Math.round(performance.now() - t0)}ms`;
}

function recorder(label) {
    const results = [];
    const mark = (name, ok, detail = '') => {
        results.push({ check: name, result: ok ? 'PASS' : 'FAIL', detail });
        (ok ? log : fail)(`${ok ? 'PASS' : 'FAIL'} · ${name}${detail ? ' · ' + detail : ''}`);
    };
    return { label, results, mark };
}

/* ============================ PREFS ============================ */

function loadPrefs() {
    return new Promise(resolve => {
        chrome.storage.local.get(['keyTrace'], s => {
            if (typeof s.keyTrace === 'boolean') keyTrace = s.keyTrace;
            resolve();
        });
    });
}

chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.keyTrace) return;
    keyTrace = !!changes.keyTrace.newValue;
    log('key trace', keyTrace ? 'on' : 'off');
});

// Code-based so layout and shifted punctuation never matter. Numpad keys are
// aliased in case the user reaches for the numeric pad.
function matchBinding(e) {
    if (e.code !== 'KeyS') return null;
    if (e.ctrlKey || e.metaKey) return null;
    if (!e.shiftKey) return null;
    return e.altKey ? 'debug' : 'answer';
}

/* ============================ PLUMBING ============================ */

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
            const t0 = performance.now();
            const data = await chatRequest(body);
            log('model ok', model, msSince(t0), 'usage:', JSON.stringify(data?.usage || null));
            return { data, model };
        } catch (err) {
            lastErr = err;
            if (!isModelError(err)) throw err;
            warn('model rejected, next candidate:', model, '→', err.message);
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
        warn('background image fetch failed:', resp?.error);
    } catch (err) {
        warn('background image fetch unavailable:', err.message);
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
        warn('wiki search unavailable:', err.message);
        return '';
    }
}

/* ============================ DELIVERY ============================ */

function scrapeOptions() {
    return Array.from(document.querySelectorAll('.form-check-exam-ss')).map(el => {
        const input = el.querySelector('input[type="radio"], input[type="checkbox"]');
        return {
            el,
            input,
            type: input ? input.type : '',
            label: el.querySelector('.list-jawaban-soal'),
            letter: el.querySelector('h6')?.innerText?.trim().replace('.', '').toUpperCase() || '',
            text: el.querySelector('.konten-list-jawaban-soal')?.innerText?.trim() || ''
        };
    }).filter(o => o.letter || o.text);
}

function getEssayEditor() {
    return document.querySelector('.note-editor .note-editable') || document.querySelector('.note-editable[contenteditable]');
}

function isPlaceholder(text) {
    return /^(?:[-_–—.\s*]|none|n\/a|kosong|tidak ada jawaban)$/i.test(text.trim());
}

function detectMulti(options, text) {
    if (options.some(o => o.type === 'checkbox')) return true;
    return MULTI_HINTS.test(text || '');
}

function expectedCount(text) {
    const m = (text || '').match(/(?:pilih|pilihlah|jawaban\s+(?:yang\s+)?benar)\D{0,24}?(\d+)/i)
        || (text || '').match(/(\d+)\s+jawaban\s+(?:yang\s+)?benar/i);
    if (!m) return null;
    const n = parseInt(m[1], 10);
    return n >= 2 && n <= 8 ? n : null;
}

// Collect every valid letter. The leading run is preferred so trailing
// explanation prose cannot inject stray letters.
function parseLetters(raw, valid) {
    const clean = stripThinking(raw);
    const scan = (str) => {
        const out = [];
        const re = /(?:^|[^A-Za-z])([A-E])(?![A-Za-z])/g;
        let m;
        while ((m = re.exec(str))) {
            const L = m[1].toUpperCase();
            if (valid.has(L) && !out.includes(L)) out.push(L);
        }
        return out;
    };
    const lead = clean.match(/^\s*(?:jawaban\s*:?\s*)?((?:[A-E](?:\s*[,.;\-&/]|\s+dan|\s+and|\s)*)+)/i);
    if (lead) {
        const out = scan(lead[1]);
        if (out.length) return out;
    }
    return scan(clean);
}

function highlightOption(opt) {
    if (!opt.label) return;
    opt.label.style.border = '2px solid #2962ff';
    opt.label.style.backgroundColor = 'rgba(41,98,255,0.08)';
}

// Never re-click an already-checked box, otherwise a second run unchecks it.
function commitOptions(list) {
    for (const opt of list) {
        if (opt.input?.checked) { highlightOption(opt); continue; }
        try {
            if (opt.input) opt.input.click();
            else opt.label?.click();
        } catch (err) {
            try { opt.label?.click(); } catch (_) {}
        }
        highlightOption(opt);
        log('clicked option', `${opt.letter}.`, opt.text.slice(0, 80));
    }
}

function deliverMCQ(answerRaw, options, multi = false) {
    const clean = stripThinking(answerRaw);
    const valid = new Set(options.map(o => o.letter).filter(Boolean));

    let letters = parseLetters(answerRaw, valid);
    if (!multi) letters = letters.slice(0, 1);

    if (letters.length) {
        const picked = options.filter(o => letters.includes(o.letter));
        if (picked.length) { commitOptions(picked); return true; }
    }

    const hits = options.filter(o => !isPlaceholder(o.text) && o.text.length > 3 &&
        clean.toLowerCase().includes(o.text.toLowerCase()));
    if (hits.length) { commitOptions(multi ? hits : hits.slice(0, 1)); return true; }

    warn('no option matched; raw answer:', clean);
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
        warn('essay answer empty');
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
        warn('summernote API path failed:', err.message);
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
            warn('editor fill failed:', err);
        }
    }

    if (filled) syncTextarea(ta, html);

    if (navigator.clipboard) navigator.clipboard.writeText(clean).catch(() => {});
    log(filled ? 'essay written to editor' : 'essay copied to clipboard only');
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

async function runDiagnostics(trigger = 'manual') {
    if (busy) { warn('busy, diagnostics skipped'); return []; }
    busy = true;
    const t0 = performance.now();
    const rec = recorder('diagnostics');

    try {
        console.groupCollapsed(`%c[SAB] diagnostics · ${trigger} · ${new Date().toLocaleTimeString()}`, TAG_STYLE);

        log('build', 'v1.8');
        log('frame', IS_TOP ? 'top' : 'iframe', '|', location.href);
        log('shield attribute', document.documentElement.getAttribute('data-sab-shield') || '(missing)');

        rec.mark('Content script loaded', true, `${location.hostname}${location.pathname}`);
        rec.mark('Hotkey bindings', true, `${HOTKEY_ANSWER} answer · ${HOTKEY_DEBUG} diagnostics`);
        rec.mark('Key trace', keyTrace, keyTrace ? 'on' : 'off (chrome.storage.local.set({ keyTrace: true }))');
        rec.mark('Last keydown received', !!lastKey,
            lastKey ? JSON.stringify(lastKey) : 'none — keystrokes typed in DevTools never reach the page; click the page first');
        rec.mark('Console bridge', typeof window.__sabDiag !== 'undefined' || typeof window.__sabSolve !== 'undefined',
            '__sabDiag() / __sabSolve() in the page console');

        const inScope = SCOPED_HOSTS.some(h => location.hostname === h || location.hostname.endsWith('.' + h));
        rec.mark('Page in extension scope', inScope, location.hostname || '(none)');

        rec.mark('Runtime alive', !!chrome.runtime?.id, chrome.runtime?.id ? chrome.runtime.id : 'DEAD — reload the extension');

        const shield = await probeShield();
        rec.mark('Shield alive in MAIN world', !!shield,
            shield
                ? `v${shield.version} hidden=${shield.hidden} state=${shield.visibilityState} hasFocus=${shield.hasFocus} blocked=${shield.blocked}`
                : 'no probe reply — check world:MAIN, matches, all_frames');

        const key = await getApiKey();
        rec.mark('API key stored', !!key, key ? `${key.length} chars, ${key.slice(0, 4)}…` : 'enter it in the popup');

        if (key) {
            let ids = new Set();
            try {
                const listed = await resolveModels();
                ids = listed.ids;
                rec.mark('Provider auth accepted', true, `${ids.size} models visible`);
                console.log('accessible ids (first 15):', [...ids].slice(0, 15).join(', '));
            } catch (err) {
                rec.mark('Provider auth accepted', false, err.message);
            }

            if (ids.size) {
                rec.mark('Answer model resolved', !!resolvedAnswer,
                    resolvedAnswer || `none of: ${ANSWER_MODELS.join(' | ')}`);
                rec.mark('Vision model resolved', !!resolvedVision,
                    resolvedVision || 'none — image questions will be text-only');
            }

            if (resolvedAnswer) {
                const t = performance.now();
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
                log('answer round-trip raw:', JSON.stringify(txt), msSince(t), 'usage:', JSON.stringify(chat.data?.usage || null));
                rec.mark('Answer model round-trip', chat.ok && /ok/i.test(txt),
                    chat.ok ? `status ${chat.status}` : chat.error);
            }

            if (resolvedVision) {
                const t = performance.now();
                const vis = await relay({
                    type: 'apiChat',
                    body: {
                        model: resolvedVision,
                        messages: [{
                            role: 'user',
                            content: [
                                { type: 'text', text: 'What number is in this image? Reply with digits only.' },
                                { type: 'image_url', image_url: { url: makeTestImage() } }
                            ]
                        }],
                        temperature: 0,
                        max_tokens: 64
                    }
                });
                const out = stripThinking(vis.data?.choices?.[0]?.message?.content || '');
                log('vision round-trip raw:', JSON.stringify(out), msSince(t), 'usage:', JSON.stringify(vis.data?.usage || null));
                rec.mark('Vision round-trip (expect 42)', vis.ok && out.includes('42'),
                    vis.ok ? `status ${vis.status}` : vis.error);
            }
        }

        const wiki = await wikiSearch('Indonesia');
        rec.mark('Wikipedia reachable', wiki.length > 0, wiki ? `${wiki.length} chars` : 'empty — host_permissions missing?');

        const failed = rec.results.filter(r => r.result === 'FAIL').length;
        console.table(rec.results);
        log(`finished in ${msSince(t0)} · ${failed ? failed + ' FAILED' : 'all passed'}`);
        return rec.results;
    } finally {
        console.groupEnd();
        busy = false;
    }
}

async function solve() {
    if (busy) { warn('busy, solve skipped'); return; }
    busy = true;
    const t0 = performance.now();
    const rec = recorder('solve');

    try {
        console.groupCollapsed(`%c[SAB] solve · ${new Date().toLocaleTimeString()}`, TAG_STYLE);

        const soalContainer = document.querySelector('.card .dangerous-html');
        log('frame', IS_TOP ? 'top' : 'iframe', '|', location.href);
        rec.mark('Question container', !!soalContainer, soalContainer ? '.card .dangerous-html' : 'not found');

        const allOptions = scrapeOptions();
        const essayEditor = getEssayEditor();
        const isEssay = allOptions.length === 0 && !!essayEditor;

        if (!allOptions.length && !essayEditor) {
            rec.mark('Answer targets', false, 'no options and no essay editor');
            return;
        }

        const options = isEssay
            ? allOptions
            : allOptions.filter(o => o.text.length > 0 && !/^(?:-+|_+|\s*)$/.test(o.text));

        if (!isEssay && !options.length) {
            rec.mark('Options scraped', false, 'all placeholders');
            return;
        }

        rec.mark('Answer targets', true, isEssay ? 'essay editor' : `${options.length} usable options`);
        if (!isEssay) console.table(options.map(o => ({ letter: o.letter, text: o.text.slice(0, 70), type: o.type })));

        const key = await getApiKey();
        if (!key) {
            rec.mark('API key stored', false, 'enter it in the popup');
            return;
        }

        let questionText = soalContainer.innerText?.trim() || '';
        rec.mark('Question text', !!questionText, `${questionText.length} chars`);
        log('question preview:', JSON.stringify(questionText.slice(0, 300)));

        const imgEl = soalContainer.querySelector('img');
        if (imgEl && (imgEl.currentSrc || imgEl.src)) {
            log('image src:', (imgEl.currentSrc || imgEl.src).slice(0, 160));
            let dataUrl = null;
            const tImg = performance.now();
            try {
                dataUrl = await getImageDataUrl(imgEl);
                rec.mark('Image captured', true, `${dataUrl.length} chars · ${msSince(tImg)}`);
            } catch (err) {
                rec.mark('Image captured', false, err.message);
            }
            if (dataUrl) {
                const tVis = performance.now();
                try {
                    questionText = await visionExtract(dataUrl, questionText);
                    rec.mark('Vision extract', true, `${questionText.length} chars · ${msSince(tVis)}`);
                    log('vision text:', JSON.stringify(questionText.slice(0, 400)));
                } catch (err) {
                    rec.mark('Vision extract', false, err.message);
                }
            }
        } else {
            log('no image in question');
        }

        const tWiki = performance.now();
        const wikiContext = await wikiSearch(questionText);
        rec.mark('Reference context', wikiContext.length > 0, wikiContext ? `${wikiContext.length} chars · ${msSince(tWiki)}` : 'none');
        if (wikiContext) log('reference preview:', JSON.stringify(wikiContext.slice(0, 300)));

        const cardText = soalContainer.closest('.card')?.innerText || '';
        const multi = !isEssay && detectMulti(options, `${questionText}\n${cardText}`);
        const expect = multi ? expectedCount(questionText) : null;
        rec.mark('Answer mode', true, isEssay ? 'essay' : multi ? `multi${expect ? ` · expect ${expect}` : ''}` : 'single');

        let userMsg = `Soal: ${questionText}\n`;
        if (!isEssay) {
            userMsg += `\nPilihan:\n${options.map(o => `${o.letter}. ${o.text}`).join('\n')}\n`;
            userMsg += multi
                ? `\nSoal ini PILIHAN GANDA KOMPLEKS: lebih dari satu jawaban benar. Kembalikan HANYA huruf opsi yang benar, dipisah koma (contoh: A, C, D). Tanpa penjelasan.`
                : `\nReturn ONLY the correct option letter. No explanation.`;
        } else {
            userMsg += `\nAnswer the essay question completely but concisely, in the same language as the question. Plain text only, no markdown. Use web search if needed for factual accuracy.`;
        }
        if (wikiContext) userMsg += `\n\nReference context from encyclopedia:\n${wikiContext}`;

        if (!resolvedAnswer) {
            log('no cached model, resolving');
            await resolveModels();
        }
        if (!resolvedAnswer) throw new Error('no answer model available on this key');

        const answerModels = [resolvedAnswer, ...ANSWER_MODELS.filter(m => m !== resolvedAnswer)];
        const tAns = performance.now();
        const { data, model: usedModel } = await chatWithModels(
            answerModels,
            [{ role: "user", content: userMsg }],
            { temperature: 0.2, max_tokens: 4096, reasoning_effort: 'low' }
        );
        if (usedModel !== resolvedAnswer) resolvedAnswer = usedModel;

        const msg = data.choices?.[0]?.message;
        const hasil = msg?.content || '?';
        rec.mark('Model answered', !!hasil && hasil !== '?', `${usedModel} · ${msSince(tAns)}`);

        log('raw answer:', JSON.stringify(hasil.slice(0, 600)));
        log('usage:', JSON.stringify(data?.usage || null));
        if (msg?.executed_tools?.length) {
            log('web search:', msg.executed_tools[0].search_results?.results?.length || 0, 'results');
        }

        if (isEssay) {
            const ok = deliverEssay(hasil);
            rec.mark('Delivered', ok, ok ? 'editor filled' : 'clipboard only');
        } else {
            let finalAnswer = hasil;
            const validLetters = new Set(options.map(o => o.letter).filter(Boolean));
            if (multi) {
                const got = parseLetters(hasil, validLetters);
                if (expect && got.length !== expect) {
                    rec.mark('Letter count', false, `got ${got.length}, expected ${expect} — repairing`);
                    try {
                        const { data: fix } = await chatWithModels(answerModels, [
                            { role: 'user', content: userMsg },
                            { role: 'assistant', content: hasil },
                            { role: 'user', content: `Tepat ${expect} opsi benar. Kembalikan HANYA ${expect} huruf, dipisah koma. Tanpa penjelasan.` }
                        ], { temperature: 0, max_tokens: 256, reasoning_effort: 'none' });
                        const fixed = fix.choices?.[0]?.message?.content || '';
                        const fixedLetters = parseLetters(fixed, validLetters);
                        if (fixedLetters.length) {
                            finalAnswer = fixed;
                            rec.mark('Repair', fixedLetters.length === expect, fixedLetters.join(','));
                        }
                    } catch (err) {
                        warn('repair failed:', err.message);
                    }
                } else {
                    rec.mark('Letter count', true, got.join(',') || 'none');
                }
            }
            const ok = deliverMCQ(finalAnswer, options, multi);
            rec.mark('Delivered', ok, ok ? 'option(s) clicked' : 'no match');
            if (multi) {
                const checked = options.filter(o => o.input?.checked).length;
                rec.mark('Checked state', expect ? checked === expect : checked > 0, `${checked} checked`);
            }
        }
    } catch (err) {
        rec.mark('Fatal', false, err.message);
        fail(err.stack || err);
    } finally {
        const realFailed = rec.results.filter(r => r.result === 'FAIL').length;
        console.table(rec.results);
        log(`finished in ${msSince(t0)} · ${realFailed ? realFailed + ' FAILED' : 'all passed'}`);
        console.groupEnd();
        busy = false;
    }
}

/* ============================ ENTRY ============================ */

function onKeyEvent(e) {
    lastKey = {
        code: e.code,
        key: e.key,
        shift: e.shiftKey,
        ctrl: e.ctrlKey,
        alt: e.altKey,
        target: e.target && e.target.tagName ? e.target.tagName.toLowerCase() : 'unknown',
        at: new Date().toISOString()
    };

    if (keyTrace && (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey)) {
        traceKey('keydown', JSON.stringify(lastKey));
    }

    if (e.repeat) return;

    const match = matchBinding(e);
    if (!match) {
        if (keyTrace && (e.shiftKey || e.ctrlKey || e.altKey)) {
            traceKey('no binding for', e.code, '· want', HOTKEY_ANSWER, 'or', HOTKEY_DEBUG);
        }
        return;
    }

    const t = e.target;
    const typing = t && (t.tagName === 'TEXTAREA' ||
        (t.tagName === 'INPUT' && TEXT_INPUT_TYPES.test(t.type || '')));

    log('hotkey', match === 'debug' ? HOTKEY_DEBUG : HOTKEY_ANSWER, '· target', `<${lastKey.target}>`, '· typing', typing);

    if (typing && match !== 'debug') return;
    if (busy) { warn('busy, ignored'); return; }

    if (match === 'debug' || !document.querySelector('.card .dangerous-html')) {
        runDiagnostics(match === 'debug' ? 'debug hotkey' : 'no question on page');
        return;
    }

    solve();
}

window.addEventListener('keydown', onKeyEvent, true);

// Console bridge from the MAIN world (bypass.js) — works even when DevTools
// has focus and eats every keystroke.
document.addEventListener('sab:diag', (e) => {
    runDiagnostics(String(e.detail || 'console bridge'));
}, true);
document.addEventListener('sab:solve', () => { solve(); }, true);

loadPrefs().then(() => {
    log('armed ·', HOTKEY_ANSWER, 'answer ·', HOTKEY_DEBUG, 'diagnostics');
    log('test without the keyboard: __sabDiag()');
});

window.__sabDiagnostics = runDiagnostics;
window.__sabSolve = solve;
window.__sabHotkey = () => ({ answer: HOTKEY_ANSWER, debug: HOTKEY_DEBUG });