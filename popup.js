const input = document.getElementById('key');
const saveBtn = document.getElementById('save');
const clearBtn = document.getElementById('clear');
const statusEl = document.getElementById('status');

function setStatus(text, cls) {
    statusEl.textContent = text;
    statusEl.className = cls;
}

async function validateKey(key) {
    const resp = await fetch('https://api.groq.com/openai/v1/models', {
        headers: { 'Authorization': `Bearer ${key}` }
    });
    return resp.ok;
}

chrome.storage.local.get(['apiKey'], (stored) => {
    if (stored.apiKey) {
        input.value = stored.apiKey;
        setStatus('Key loaded from storage', 'info');
    }
});

saveBtn.addEventListener('click', async () => {
    const key = input.value.trim();
    if (!key) {
        setStatus('Please enter a key', 'err');
        return;
    }
    if (!key.startsWith('gsk_')) {
        setStatus('Key should start with gsk_', 'err');
        return;
    }
    saveBtn.disabled = true;
    saveBtn.textContent = 'Validating...';
    setStatus('Validating key...', 'info');
    try {
        const valid = await validateKey(key);
        if (!valid) {
            setStatus('Invalid key — rejected by server', 'err');
            return;
        }
        await chrome.storage.local.set({ apiKey: key });
        setStatus('Activated', 'ok');
        setTimeout(() => window.close(), 800);
    } catch (err) {
        setStatus(`Network error: ${err.message}`, 'err');
    } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save & Activate';
    }
});

clearBtn.addEventListener('click', async () => {
    await chrome.storage.local.remove('apiKey');
    input.value = '';
    setStatus('Key removed', 'info');
});
