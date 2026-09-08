const GROQ_API_KEY = "";
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const VISION_MODEL = "qwen/qwen3.8-27b";
const ANSWER_MODEL = "groq/compound";

function stripThinking(text) {
    return (text || '')
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/```(?:\w*)\n?([\s\S]*?)```/g, '$1')
        .trim();
}

async function imageToBase64(imgSrc) {
    const resp = await fetch(imgSrc);
    const blob = await resp.blob();
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result.split(',')[1]);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
    });
}

async function visionExtract(imageBase64, questionText) {
    const prompt = questionText
        ? `This image is part of a quiz question. Read and extract ALL text from this image. Combine with the question text provided. Return only the extracted content, nothing else.\n\nQuestion text: ${questionText}`
        : 'Read and extract ALL text from this image. Return only the extracted content, nothing else.';

    const response = await fetch(GROQ_URL, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${GROQ_API_KEY}`
        },
        body: JSON.stringify({
            model: VISION_MODEL,
            messages: [{
                role: "user",
                content: [
                    { type: "text", text: prompt },
                    { type: "image_url", image_url: { url: `data:image/png;base64,${imageBase64}` } }
                ]
            }],
            temperature: 0.1,
            max_tokens: 2048
        })
    });

    const data = await response.json();
    if (data.error) throw new Error(data.error.message);
    return stripThinking(data.choices?.[0]?.message?.content) || questionText;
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

function deliverMCQ(answerRaw, options) {
    const clean = stripThinking(answerRaw);
    const letterMatch = clean.match(/\b([A-E])\b/);
    const letter = letterMatch ? letterMatch[1].toUpperCase() : null;

    for (const opt of options) {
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

    console.warn('[SimpleAdBlocker] No option matched, raw answer:', clean);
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

    const options = scrapeOptions();
    const essayEditor = getEssayEditor();
    const isEssay = options.length === 0 && !!essayEditor;
    if (!options.length && !essayEditor) return;

    try {
        let questionText = soalContainer.innerText?.trim() || '';

        const imgEl = soalContainer.querySelector('img[src^="http"]');
        if (imgEl) {
            const imageData = await imageToBase64(imgEl.src);
            questionText = await visionExtract(imageData, questionText);
        }

        let userMsg = `Soal: ${questionText}\n`;
        if (!isEssay) {
            userMsg += `\nPilihan:\n${options.map(o => `${o.letter}. ${o.text}`).join('\n')}\n`;
            userMsg += `\nReturn ONLY the correct option letter. No explanation.`;
        } else {
            userMsg += `\nAnswer the essay question completely but concisely, in the same language as the question. Plain text only, no markdown. Use web search if needed for factual accuracy.`;
        }

        const response = await fetch(GROQ_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${GROQ_API_KEY}`
            },
            body: JSON.stringify({
                model: ANSWER_MODEL,
                messages: [
                    { role: "user", content: userMsg }
                ],
                temperature: 0.2,
                max_tokens: 2048
            })
        });

        const data = await response.json();

        if (data.error) {
            console.error('[SimpleAdBlocker] API error:', data.error.message);
            return;
        }

        const msg = data.choices?.[0]?.message;
        const hasil = msg?.content || '?';

        if (msg?.executed_tools?.length) {
            console.log('[SimpleAdBlocker] Web search used:', msg.executed_tools[0].search_results?.length || 0, 'results');
        }

        if (isEssay) deliverEssay(hasil);
        else deliverMCQ(hasil, options);
    } catch (err) {
        console.error('[SimpleAdBlocker]', err);
    }
});
