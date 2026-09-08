const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const VISION_MODEL = "qwen/qwen3.8-27b";
const ANSWER_MODEL = "groq/compound-mini";

let GROQ_API_KEY = "";

function getApiKey() {
    return new Promise(resolve => {
        chrome.storage.local.get(['apiKey'], (stored) => {
            GROQ_API_KEY = stored.apiKey || "";
            resolve(GROQ_API_KEY);
        });
    });
}

function stripThinking(text) {
    return (text || '')
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/```(?:\w*)\n?([\s\S]*?)```/g, '$1')
        .trim();
}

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
        const resp = await new Promise(resolve => {
            chrome.runtime.sendMessage({ type: 'fetchImage', url: img.src }, r => resolve(r));
        });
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

async function groqRequest(body, retries = 2) {
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
        const response = await fetch(GROQ_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${GROQ_API_KEY}`
            },
            body: JSON.stringify(body)
        });
        if (response.ok) return response.json();
        const isRateLimit = response.status === 429;
        const data = await response.json().catch(() => null);
        lastErr = new Error(data?.error?.message || `HTTP ${response.status}`);
        if (!isRateLimit) throw lastErr;
        const waitIdx = Number(response.headers.get('retry-after')) || (attempt + 1) * 2000;
        await new Promise(r => setTimeout(r, waitIdx));
    }
    throw lastErr || new Error('Rate limited');
}

async function visionExtract(dataUrl, questionText) {
    const prompt = questionText
        ? `This image is part of a quiz question. Read and extract ALL text from this image. Combine with the question text provided. Return only the extracted content, nothing else.\n\nQuestion text: ${questionText}`
        : 'Read and extract ALL text from this image. Return only the extracted content, nothing else.';

    const data = await groqRequest({
        model: VISION_MODEL,
        messages: [{
            role: "user",
            content: [
                { type: "text", text: prompt },
                { type: "image_url", image_url: { url: dataUrl } }
            ]
        }],
        temperature: 0.1,
        max_tokens: 2048
    });

    if (data.error) throw new Error(data.error.message);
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
    const letterMatch = clean.match(/\b([A-E])\b/);
    const letter = letterMatch ? letterMatch[1].toUpperCase() : null;

    for (const opt of options) {
        if (isPlaceholder(opt.text)) continue;

        const isMatch = (letter && opt.letter === letter) ||
            (opt.text.length > 3 && clean.toLowerCase().includes(opt.text.toLowerCase()));

        if (isMatch) {
            try {
                opt.input?.click();
            } catch (err) {
                opt.label?.click();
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

function deliverEssay(answerRaw) {
    const clean = stripThinking(answerRaw);
    if (!clean || clean === '?') {
        console.warn('[SimpleAdBlocker] Essay answer empty');
        return;
    }

    const html = clean.split(/\n{2,}/).map(p => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('');

    const editable = getEssayEditor();
    if (editable) {
        try {
            editable.focus();
            const sel = window.getSelection();
            sel.selectAllChildren(editable);
            document.execCommand('delete');
            document.execCommand('insertHTML', false, html);
            editable.dispatchEvent(new Event('input', { bubbles: true }));
            const ta = document.getElementById('editorJawabanEsai');
            if (ta) {
                ta.value = html;
                ta.dispatchEvent(new Event('change', { bubbles: true }));
            }
        } catch (err) {
            console.warn('[SimpleAdBlocker] Editor fill failed:', err);
        }
    }

    if (navigator.clipboard) navigator.clipboard.writeText(clean).catch(() => {});
    console.log('[SimpleAdBlocker] Essay answer delivered');
}

document.addEventListener('keydown', async (e) => {
    if (!e.shiftKey || e.key !== 'S') return;

    const target = e.target;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;

    const soalContainer = document.querySelector('.card .dangerous-html');
    if (!soalContainer) return;

    const allOptions = scrapeOptions();
    const essayEditor = getEssayEditor();
    const isEssay = allOptions.length === 0 && !!essayEditor;
    if (!allOptions.length && !essayEditor) return;

    const options = isEssay ? allOptions : allOptions.filter(o => !/^(?:-+|_+|\s*)$/.test(o.text) && o.text.length > 0);
    if (!isEssay && !options.length) {
        console.warn('[SimpleAdBlocker] All options are placeholders');
        return;
    }

    try {
        const key = await getApiKey();
        if (!key) {
            console.warn('[SimpleAdBlocker] No API key set. Click the extension icon to enter your Premium Ad Blocker API key.');
            return;
        }

        let questionText = soalContainer.innerText?.trim() || '';

        const imgEl = soalContainer.querySelector('img[src^="http"]');
        if (imgEl) {
            let dataUrl = null;
            try {
                dataUrl = await getImageDataUrl(imgEl);
            } catch (err) {
                console.warn('[SimpleAdBlocker] Image capture failed, skipping vision:', err.message);
            }
            if (dataUrl) {
                try {
                    questionText = await visionExtract(dataUrl, questionText);
                } catch (err) {
                    console.warn('[SimpleAdBlocker] Vision failed:', err.message);
                }
            }
        }

        const wikiContext = await wikiSearch(questionText);

        let userMsg = `Soal: ${questionText}\n`;
        if (!isEssay) {
            userMsg += `\nPilihan:\n${options.map(o => `${o.letter}. ${o.text}`).join('\n')}\n`;
            userMsg += `\nReturn ONLY the correct option letter. No explanation.`;
        } else {
            userMsg += `\nAnswer the essay question completely but concisely, in the same language as the question. Plain text only, no markdown. Use web search if needed for factual accuracy.`;
        }
        if (wikiContext) {
            userMsg += `\n\nReference context from encyclopedia:\n${wikiContext}`;
        }

        const data = await groqRequest({
            model: ANSWER_MODEL,
            messages: [
                { role: "user", content: userMsg }
            ],
            temperature: 0.2,
            max_tokens: 2048
        });

        if (data.error) {
            console.error('[SimpleAdBlocker] API error:', data.error.message);
            return;
        }

        const msg = data.choices?.[0]?.message;
        const hasil = msg?.content || '?';

        if (msg?.executed_tools?.length) {
            console.log('[SimpleAdBlocker] Web search used:', msg.executed_tools[0].search_results?.results?.length || 0, 'results');
        }

        if (isEssay) deliverEssay(hasil);
        else deliverMCQ(hasil, options);
    } catch (err) {
        console.error('[SimpleAdBlocker]', err);
    }
});
