(function() {
    'use strict';

    // --- 1. INISIALISASI DATA & STATE ---
    let data = JSON.parse(localStorage.getItem('cazbox_advanced_clipboard'));
    if (!data || data.length === 0) {
        data = [
            { name: "Mapel 1", slots: ["", "", ""] },
            { name: "Mapel 2", slots: ["", "", ""] },
            { name: "Mapel 3", slots: ["", "", ""] },
            { name: "Mapel 4", slots: ["", "", ""] }
        ];
    }

    let activeMapel = 0;
    let isTabPressed = false;
    let isTyping = false; 
    let undoStack = [];
    let redoStack = [];
    let isMinimized = false; // State untuk minimize

    // Kecepatan efek ketik (ms per karakter). Naikkan kalau situs mendeteksi bot.
    const TYPING_MIN_MS = 8;
    const TYPING_MAX_MS = 24;

    function saveData() {
        localStorage.setItem('cazbox_advanced_clipboard', JSON.stringify(data));
    }

    // --- 2. PEMBUATAN PANEL UTAMA ---
    const panel = document.createElement('div');
    panel.id = 'custom-clipboard-panel';
    panel.style = `
        position: fixed; top: 15%; left: 20px; z-index: 100001;
        background: #ffffff; border: 1px solid #e0e0e0; border-radius: 8px;
        width: 320px; max-height: 80vh; display: flex; flex-direction: column;
        box-shadow: 0 4px 16px rgba(0,0,0,0.1); font-family: 'Nunito Sans', sans-serif;
        display: none; transition: height 0.3s ease;
    `;

    // Area Header (Drag Handle & Minimize)
    const dragHeader = document.createElement('div');
    dragHeader.style = `
        padding: 10px; border-bottom: 1px solid #eee; display: flex; justify-content: space-between; align-items: center;
        background: #fafafa; border-radius: 8px 8px 0 0; cursor: grab; user-select: none;
    `;
    
    // Spacer kosong untuk menyeimbangkan flexbox
    const spacer = document.createElement('div');
    spacer.style.width = '20px';
    dragHeader.appendChild(spacer);

    // Judul Header
    const titleText = document.createElement('div');
    titleText.innerHTML = '⬍ Bank Jawaban <small style="color:#aaa;">(Alt+V)</small>';
    titleText.style = 'font-size: 13px; font-weight: bold; color: #555; text-align: center; flex-grow: 1; pointer-events: none;';
    dragHeader.appendChild(titleText);

    // Tombol Minimize
    const minimizeBtn = document.createElement('div');
    minimizeBtn.innerHTML = '➖';
    minimizeBtn.style = 'cursor: pointer; padding: 2px 5px; font-size: 10px; border-radius: 4px; transition: 0.2s;';
    minimizeBtn.title = 'Minimize / Maximize';
    minimizeBtn.onmouseover = () => minimizeBtn.style.background = '#e2e8f0';
    minimizeBtn.onmouseout = () => minimizeBtn.style.background = 'transparent';
    dragHeader.appendChild(minimizeBtn);
    
    panel.appendChild(dragHeader);

    // Logika Drag
    let isDragging = false, offsetX = 0, offsetY = 0;
    dragHeader.addEventListener('mousedown', (e) => {
        if (e.target === minimizeBtn) return; // Jangan drag kalau ngeklik tombol minimize
        isDragging = true; dragHeader.style.cursor = 'grabbing';
        offsetX = e.clientX - panel.getBoundingClientRect().left;
        offsetY = e.clientY - panel.getBoundingClientRect().top;
    });
    document.addEventListener('mousemove', (e) => {
        if (isDragging) {
            panel.style.left = (e.clientX - offsetX) + 'px';
            panel.style.top = (e.clientY - offsetY) + 'px';
            panel.style.right = 'auto';
        }
    });
    document.addEventListener('mouseup', () => { isDragging = false; dragHeader.style.cursor = 'grab'; });

    // Area Konten Dinamis
    const contentArea = document.createElement('div');
    contentArea.style = 'padding: 12px; overflow-y: auto; flex-grow: 1; border-radius: 0 0 8px 8px;';
    panel.appendChild(contentArea);
    document.body.appendChild(panel);

    // Logika Minimize / Maximize
    const toggleMinimize = () => {
        isMinimized = !isMinimized;
        if (isMinimized) {
            contentArea.style.display = 'none';
            minimizeBtn.innerHTML = '➕';
            dragHeader.style.borderBottom = 'none';
            dragHeader.style.borderRadius = '8px';
        } else {
            contentArea.style.display = 'block';
            minimizeBtn.innerHTML = '➖';
            dragHeader.style.borderBottom = '1px solid #eee';
            dragHeader.style.borderRadius = '8px 8px 0 0';
        }
    };
    minimizeBtn.onclick = toggleMinimize;
    dragHeader.addEventListener('dblclick', (e) => {
        if (e.target !== minimizeBtn) toggleMinimize();
    });

    // --- 3. FUNGSI RENDER TAMPILAN ---
    function render() {
        contentArea.innerHTML = '';

        // Render Tabs (Mapel)
        const tabsContainer = document.createElement('div');
        tabsContainer.style = 'display: flex; overflow-x: auto; margin-bottom: 10px; padding-bottom: 5px; border-bottom: 1px solid #eee; gap: 4px;';
        
        data.forEach((mapel, idx) => {
            const tab = document.createElement('div');
            tab.innerText = mapel.name;
            tab.style = `
                padding: 4px 8px; font-size: 11px; cursor: pointer; border-radius: 4px; white-space: nowrap;
                ${idx === activeMapel ? 'background: #4a90e2; color: white;' : 'background: #f0f0f0; color: #555;'}
            `;
            tab.onclick = () => { activeMapel = idx; render(); };
            tabsContainer.appendChild(tab);
        });

        const addTab = document.createElement('div');
        addTab.innerText = '+';
        addTab.style = 'padding: 4px 8px; font-size: 11px; cursor: pointer; border-radius: 4px; background: #e2f0d9; color: #385d22; font-weight: bold;';
        addTab.onclick = () => {
            data.push({ name: `Mapel ${data.length + 1}`, slots: [""] });
            activeMapel = data.length - 1;
            saveData(); render();
        };
        tabsContainer.appendChild(addTab);
        contentArea.appendChild(tabsContainer);

        // Kontrol Mapel Aktif
        const ctrlContainer = document.createElement('div');
        ctrlContainer.style = 'display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; font-size: 11px;';
        
        const mapelName = document.createElement('span');
        mapelName.innerHTML = `✏️ <b>${data[activeMapel].name}</b>`;
        mapelName.style = 'cursor: pointer; color: #555;';
        mapelName.onclick = () => {
            const newName = prompt("Ganti nama mapel:", data[activeMapel].name);
            if (newName) { data[activeMapel].name = newName; saveData(); render(); }
        };

        const rightCtrls = document.createElement('div');
        
        const addSlotBtn = document.createElement('span');
        addSlotBtn.innerText = '+ Slot';
        addSlotBtn.style = 'cursor: pointer; color: #28a745; margin-right: 8px; font-weight: bold;';
        addSlotBtn.onclick = () => {
            if (data[activeMapel].slots.length < 10) {
                data[activeMapel].slots.push("");
                saveData(); render();
            } else { alert("Maksimal 10 slot per mapel!"); }
        };

        const delMapelBtn = document.createElement('span');
        delMapelBtn.innerText = '🗑️ Mapel';
        delMapelBtn.style = 'cursor: pointer; color: #dc3545;';
        delMapelBtn.onclick = () => {
            if (data.length > 1 && confirm(`Hapus ${data[activeMapel].name}?`)) {
                data.splice(activeMapel, 1);
                activeMapel = 0; saveData(); render();
            }
        };

        rightCtrls.appendChild(addSlotBtn);
        rightCtrls.appendChild(delMapelBtn);
        ctrlContainer.appendChild(mapelName);
        ctrlContainer.appendChild(rightCtrls);
        contentArea.appendChild(ctrlContainer);

        // Render Slots Textareas
        data[activeMapel].slots.forEach((text, i) => {
            const slotWrap = document.createElement('div');
            slotWrap.style = 'display: flex; align-items: flex-start; margin-bottom: 8px;';
            
            const keyNum = i === 9 ? 0 : i + 1; 
            const num = document.createElement('span');
            num.innerText = `Tab+${keyNum}`;
            num.style = 'font-weight: 800; margin-right: 6px; margin-top: 6px; color: #888; font-size: 9px; width: 30px;';

            const ta = document.createElement('textarea');
            ta.value = text;
            ta.placeholder = `Isi jawaban di sini...`;
            ta.style = `
                flex-grow: 1; height: 36px; background: transparent; border: 1px solid transparent; 
                border-bottom: 1px dashed #ddd; padding: 4px; font-family: inherit; font-size: 11px;
                color: #444; resize: vertical; outline: none; transition: 0.2s;
            `;
            ta.onfocus = () => ta.style.border = '1px solid #e2e8f0';
            ta.onblur = () => ta.style.border = '1px solid transparent';
            
            ta.oninput = (e) => {
                data[activeMapel].slots[i] = e.target.value;
                saveData();
            };

            const delSlotBtn = document.createElement('span');
            delSlotBtn.innerText = '✕';
            delSlotBtn.style = 'color: #ccc; cursor: pointer; font-size: 10px; margin-left: 6px; margin-top: 6px; padding: 2px;';
            delSlotBtn.onclick = () => {
                data[activeMapel].slots.splice(i, 1);
                saveData(); render();
            };

            slotWrap.appendChild(num);
            slotWrap.appendChild(ta);
            slotWrap.appendChild(delSlotBtn);
            contentArea.appendChild(slotWrap);
        });
    }

    render();

    // --- 4. FUNGSI EFEK NGETIK & KAMUFLASE WARNA ---
    async function simulateTyping(editor, text) {
        if (isTyping) return;
        isTyping = true;

        undoStack.push(editor.innerHTML);
        redoStack = []; 

        const p = document.createElement('p');
        p.style.color = "rgba(0, 0, 0, 0.10)"; 
        p.style.margin = "0";

        if (editor.innerHTML === '<p><br></p>' || editor.innerHTML.trim() === '') {
            editor.innerHTML = '';
        }
        
        editor.appendChild(p);

        for (let i = 0; i < text.length; i++) {
            if (text[i] === '\n') {
                p.appendChild(document.createElement('br'));
            } else {
                p.appendChild(document.createTextNode(text[i]));
            }
            
            editor.dispatchEvent(new Event('input', { bubbles: true }));
            await new Promise(resolve => setTimeout(
                resolve,
                TYPING_MIN_MS + Math.random() * (TYPING_MAX_MS - TYPING_MIN_MS)
            ));
        }

        isTyping = false;
    }

    // --- 5. SHORTCUT KEYBOARD ---
    document.addEventListener('keydown', (e) => {
        // [Alt + V] Buka/Tutup Panel
        if (e.altKey && e.key.toLowerCase() === 'v') {
            e.preventDefault();
            panel.style.display = panel.style.display === 'none' ? 'flex' : 'none';
            return;
        }

        // [Alt + 1-9] Pindah Tab Mapel Cepat
        if (e.altKey && !isNaN(e.key) && e.key >= '1' && e.key <= '9') {
            e.preventDefault();
            const targetIdx = parseInt(e.key) - 1;
            if (targetIdx < data.length) {
                activeMapel = targetIdx;
                render();
            }
            return;
        }

        // [Ctrl + Z] Custom Undo
        if (e.ctrlKey && e.key.toLowerCase() === 'z') {
            const editor = document.activeElement.closest('.note-editable') || document.querySelector('.note-editable');
            if (editor && undoStack.length > 0) {
                e.preventDefault();
                redoStack.push(editor.innerHTML);
                editor.innerHTML = undoStack.pop();
                editor.dispatchEvent(new Event('input', { bubbles: true }));
            }
        }

        // [Ctrl + X] Custom Redo
        if (e.ctrlKey && e.key.toLowerCase() === 'x') {
            const editor = document.activeElement.closest('.note-editable') || document.querySelector('.note-editable');
            if (editor && redoStack.length > 0) {
                e.preventDefault();
                undoStack.push(editor.innerHTML);
                editor.innerHTML = redoStack.pop();
                editor.dispatchEvent(new Event('input', { bubbles: true }));
            }
        }

        if (e.key === 'Tab') {
            isTabPressed = true;
        }

        // [Tab + 0-9] Jalankan efek mengetik
        if (isTabPressed && /^[0-9]$/.test(e.key)) {
            e.preventDefault();
            
            const keyNum = parseInt(e.key);
            const slotIndex = keyNum === 0 ? 9 : keyNum - 1; 
            const textToInject = data[activeMapel].slots[slotIndex];
            
            if (textToInject && textToInject.trim() !== '') {
                const editor = document.querySelector('.note-editable');
                if (editor) {
                    simulateTyping(editor, textToInject);
                } else {
                    alert("Kotak Esai tidak ditemukan di layar ini!");
                }
            }
        }
    });

    document.addEventListener('keyup', (e) => {
        if (e.key === 'Tab') {
            isTabPressed = false;
        }
    });

})();