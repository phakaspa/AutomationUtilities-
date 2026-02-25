// ==UserScript==
// @name         LinkedIn Saved Posts Reader
// @namespace    linkedin-saved-posts
// @version      6.0
// @description  Load scraped JSON, visit each post, extract content, download as markdown
// @match        https://www.linkedin.com/*
// @exclude      https://www.linkedin.com/my-items/saved-posts*
// @exclude      https://www.linkedin.com/my-items/saved-posts/*
// @run-at       document-idle
// @noframes
// @grant        GM_addStyle
// ==/UserScript==

(function () {
    'use strict';
    if (window.__lsp_reader_loaded) return;
    window.__lsp_reader_loaded = true;

    const DELAY_BASE = 15000;
    const clean = (s) => s ? s.replace(/[\uD800-\uDFFF]/g, '') : '';
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const randDelay = () => DELAY_BASE + Math.random() * 10000;
    const safeName = (s, max = 80) => (s || 'untitled').replace(/[^\w\s-]/g, '').replace(/\s+/g, '_').substring(0, max) || 'untitled';

    let posts = [], doneUrls = new Set(), currentIdx = 0, running = false;
    const STORAGE_KEY = 'lsp_reader_done';
    const BOOKMARK_KEY = 'lsp_reader_bookmark';

    try { doneUrls = new Set(JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')); } catch (e) {}
    function saveProgress() { localStorage.setItem(STORAGE_KEY, JSON.stringify([...doneUrls])); }
    function saveBookmark(post, idx) {
        localStorage.setItem(BOOKMARK_KEY, JSON.stringify({
            index: idx, author: post.author || 'Unknown', url: post.post_url, date: new Date().toLocaleString()
        }));
    }

    GM_addStyle(`
        #lsp-reader-panel { position:fixed !important; bottom:20px; right:20px; z-index:2147483647 !important;
            width:340px; background:#1a1a2e !important; padding:14px 18px; border-radius:12px;
            box-shadow:0 4px 20px rgba(0,0,0,0.4); font-family:system-ui,sans-serif; font-size:14px;
            color:#eee !important; cursor:grab; user-select:none; }
        #lsp-reader-panel.lsp-dragging { cursor:grabbing; }
        #lsp-reader-panel .lsp-title { font-weight:bold; margin-bottom:6px; }
        #lsp-reader-panel .lsp-row { margin:5px 0; }
        #lsp-reader-panel .lsp-small { font-size:12px; color:#aaa; }
        #lsp-reader-panel button {
            display:inline-block; padding:6px 14px; border:none; border-radius:6px; color:#fff !important;
            cursor:pointer; font-size:13px; margin:2px 4px 2px 0; }
        #lsp-reader-panel .lsp-blue { background:#0a66c2 !important; }
        #lsp-reader-panel .lsp-dark { background:#444 !important; }
        #lsp-reader-panel .lsp-red { background:#c22 !important; }
        #lsp-reader-panel .lsp-hidden { display:none !important; }
        #lsp-reader-panel input[type=file] { display:none; }
        #lsp-reader-panel label.lsp-btn {
            display:inline-block; padding:6px 14px; border:none; border-radius:6px; color:#fff !important;
            cursor:pointer; font-size:13px; margin:2px 4px 2px 0; }
    `);

    // --- Build panel with createElement ---
    function el(tag, attrs, children) {
        const e = document.createElement(tag);
        if (attrs) Object.entries(attrs).forEach(([k,v]) => { if (k === 'cls') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v); });
        if (children) children.forEach(c => e.appendChild(c));
        return e;
    }

    const panel = document.createElement('div');
    panel.id = 'lsp-reader-panel';

    const statusEl = el('div', {cls:'', text:'Load a JSON file to start'});
    const bookmarkEl = el('div', {cls:'lsp-row lsp-small'});
    const progressEl = el('div', {cls:'lsp-row'});
    const fileInput = el('input', {type:'file', accept:'.json'});
    const loadLabel = el('label', {cls:'lsp-btn lsp-blue', text:'Load JSON'});
    loadLabel.appendChild(fileInput);
    const importInput = el('input', {type:'file', accept:'.json'});
    const importLabel = el('label', {cls:'lsp-btn lsp-dark', text:'Import Progress'});
    importLabel.appendChild(importInput);
    const startBtn = el('button', {cls:'lsp-blue lsp-hidden', text:'Start'});
    const stopBtn = el('button', {cls:'lsp-red lsp-hidden', text:'Pause'});
    const resetBtn = el('button', {cls:'lsp-dark lsp-hidden', text:'↺'});
    resetBtn.style.padding = '6px 12px';

    panel.appendChild(el('div', {cls:'lsp-title', text:'📖 Saved Posts Reader'}));
    panel.appendChild(statusEl);
    panel.appendChild(bookmarkEl);
    panel.appendChild(progressEl);
    const fileRow = el('div', {cls:'lsp-row'});
    fileRow.appendChild(loadLabel); fileRow.appendChild(importLabel);
    panel.appendChild(fileRow);
    const btnRow = el('div', {cls:'lsp-row'});
    btnRow.appendChild(startBtn); btnRow.appendChild(stopBtn); btnRow.appendChild(resetBtn);
    panel.appendChild(btnRow);

    // --- Draggable ---
    let dragging = false, dx = 0, dy = 0;
    panel.addEventListener('mousedown', (e) => {
        if (e.target.closest('button, input, label')) return;
        dragging = true; dx = e.clientX - panel.getBoundingClientRect().left; dy = e.clientY - panel.getBoundingClientRect().top;
        panel.classList.add('lsp-dragging');
    });
    document.addEventListener('mousemove', (e) => {
        if (!dragging) return;
        panel.style.left = (e.clientX - dx) + 'px'; panel.style.top = (e.clientY - dy) + 'px';
        panel.style.right = 'auto'; panel.style.bottom = 'auto';
    });
    document.addEventListener('mouseup', () => { dragging = false; panel.classList.remove('lsp-dragging'); });

    // --- Mount to documentElement to escape LinkedIn containers ---
    function mount() { if (!document.getElementById('lsp-reader-panel')) document.documentElement.appendChild(panel); }
    mount();
    setInterval(mount, 2000);

    // Show last bookmark
    const lastBm = JSON.parse(localStorage.getItem(BOOKMARK_KEY) || 'null');
    if (lastBm) {
        bookmarkEl.textContent = `🔖 Last read: #${lastBm.index} ${lastBm.author} (${lastBm.date})`;
        if (doneUrls.size) statusEl.textContent = `${doneUrls.size} posts done. Load JSON to continue.`;
    }

    // --- File handlers ---
    fileInput.addEventListener('change', (e) => {
        const file = e.target.files[0]; if (!file) return;
        const r = new FileReader();
        r.onload = (ev) => {
            try {
                const data = JSON.parse(ev.target.result);
                posts = (data.posts || []).filter(p => p.post_url);
                const remaining = posts.filter(p => !doneUrls.has(p.post_url));
                statusEl.textContent = `Loaded ${posts.length} posts (${remaining.length} remaining)`;
                progressEl.textContent = `Done: ${doneUrls.size} | Remaining: ${remaining.length}`;
                loadLabel.classList.add('lsp-hidden'); importLabel.classList.add('lsp-hidden');
                startBtn.classList.remove('lsp-hidden'); resetBtn.classList.remove('lsp-hidden');
            } catch (err) { statusEl.textContent = `❌ ${err.message}`; }
        };
        r.readAsText(file);
    });

    importInput.addEventListener('change', (e) => {
        const file = e.target.files[0]; if (!file) return;
        const r = new FileReader();
        r.onload = (ev) => {
            try {
                const urls = (JSON.parse(ev.target.result)).done || [];
                urls.forEach(u => doneUrls.add(u)); saveProgress();
                statusEl.textContent = `Imported ${urls.length} URLs. Total: ${doneUrls.size}`;
                bookmarkEl.textContent = `🔖 Imported from reader_progress.json`;
                importLabel.classList.add('lsp-hidden');
            } catch (err) { statusEl.textContent = `❌ ${err.message}`; }
        };
        r.readAsText(file);
    });

    // --- Content extraction ---
    function extractContent() {
        const seeMore = document.querySelector('button.see-more-less-toggle, button[aria-label*="see more"]');
        if (seeMore && seeMore.offsetParent !== null) seeMore.click();
        const selectors = ['.feed-shared-update-v2__description','.feed-shared-inline-show-more-text','.update-components-text','[data-ad-preview="message"]','.break-words','article','.feed-shared-update-v2'];
        let postText = '';
        for (const sel of selectors) { const el = document.querySelector(sel); if (el && el.innerText && el.innerText.trim().length > 20) { postText = clean(el.innerText.trim()); break; } }
        if (!postText) { const main = document.querySelector('main'); if (main) postText = clean(main.innerText).substring(0, 5000); }
        const authorEl = document.querySelector('.update-components-actor__name,.feed-shared-actor__name,a[class*="actor__name"],.artdeco-entity-lockup__title');
        const headlineEl = document.querySelector('.update-components-actor__description,.feed-shared-actor__description,.artdeco-entity-lockup__subtitle');
        const timeEl = document.querySelector('time,.update-components-actor__sub-description,.feed-shared-actor__sub-description');
        const linkEls = document.querySelectorAll('.feed-shared-update-v2 a[href],article a[href],.update-components-text a[href]');
        const links = [], seen = new Set();
        linkEls.forEach(a => { const href = a.href||'', text = clean(a.innerText||'').trim(); if (href && !seen.has(href) && !href.includes('/login') && text.length > 0) { seen.add(href); links.push({text:text.substring(0,200),url:href}); }});
        const articleEl = document.querySelector('.reader-article-content,.article-content');
        return {
            author: authorEl ? clean(authorEl.innerText).trim() : '',
            headline: headlineEl ? clean(headlineEl.innerText).trim() : '',
            postDate: timeEl ? clean(timeEl.getAttribute('datetime') || timeEl.innerText).trim() : '',
            content: postText, article: articleEl ? clean(articleEl.innerText) : '', links
        };
    }

    function buildMarkdown(meta, content, idx) {
        const author = content.author || meta.author || 'Unknown';
        let md = `# ${author}\n\n`;
        if (content.headline) md += `_${content.headline}_\n\n`;
        if (content.postDate) md += `**Date:** ${content.postDate}\n\n`;
        md += `**Original Post:** [${meta.post_url}](${meta.post_url})\n\n---\n\n`;
        if (content.content) md += `${content.content}\n\n`;
        if (content.article) md += `## Article Content\n\n${content.article}\n\n`;
        if (content.links && content.links.length) { md += '## Links Referenced\n\n'; content.links.forEach(l => { md += `- [${clean(l.text)}](${l.url})\n`; }); }
        return { md, filename: `${String(idx).padStart(4, '0')}_${safeName(author)}.md` };
    }

    function downloadFile(name, text) {
        const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], {type:'text/markdown'}));
        a.download = name; document.body.appendChild(a); a.click(); a.remove();
    }
    function downloadProgress() {
        const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify({done:[...doneUrls],last_saved:new Date().toISOString()},null,2)], {type:'application/json'}));
        a.download = `reader_progress_${new Date().toISOString().replace(/[:.]/g,'-').slice(0,19)}.json`; document.body.appendChild(a); a.click(); a.remove();
    }

    async function processNext() {
        while (running && currentIdx < posts.length) {
            const post = posts[currentIdx];
            if (doneUrls.has(post.post_url)) {
                currentIdx++;
                continue;
            }
            statusEl.textContent = `Loading: [${currentIdx+1}/${posts.length}]`;
            sessionStorage.setItem('lsr_running', JSON.stringify({ currentIdx, postsJson: JSON.stringify(posts) }));
            window.location.href = post.post_url;
            return;
        }
        running = false; sessionStorage.removeItem('lsr_running'); downloadProgress();
        if (!statusEl.textContent.startsWith('Hit')) statusEl.textContent = `✅ Done! ${doneUrls.size} posts.`;
        startBtn.classList.remove('lsp-hidden'); stopBtn.classList.add('lsp-hidden');
    }

    startBtn.addEventListener('click', () => {
        running = true; currentIdx = 0;
        startBtn.classList.add('lsp-hidden'); stopBtn.classList.remove('lsp-hidden');
        processNext();
    });
    stopBtn.addEventListener('click', () => {
        running = false; sessionStorage.removeItem('lsr_running'); downloadProgress();
        statusEl.textContent = `Paused. ${doneUrls.size} done.`;
        startBtn.classList.remove('lsp-hidden'); stopBtn.classList.add('lsp-hidden');
    });
    resetBtn.addEventListener('click', () => {
        if (confirm('Reset all reader progress?')) {
            doneUrls.clear(); localStorage.removeItem(STORAGE_KEY); localStorage.removeItem(BOOKMARK_KEY);
            sessionStorage.removeItem('lsr_running');
            progressEl.textContent = ''; bookmarkEl.textContent = '';
            statusEl.textContent = 'Reset. Load JSON to start fresh.';
        }
    });

    // --- Resume after navigation ---
    const resumeState = sessionStorage.getItem('lsr_running');
    if (resumeState) {
        try {
            const state = JSON.parse(resumeState);
            posts = JSON.parse(state.postsJson); currentIdx = state.currentIdx; running = true;
            window.addEventListener('load', async () => {
                await sleep(2500 + Math.random() * 1500);
                const post = posts[currentIdx];
                const content = extractContent();
                const { md, filename } = buildMarkdown(post, content, currentIdx + 1);
                downloadFile(filename, md);
                doneUrls.add(post.post_url); saveProgress(); saveBookmark(post, currentIdx + 1);
                if (doneUrls.size % 50 === 0) downloadProgress();
                const remaining = posts.filter(p => !doneUrls.has(p.post_url)).length;
                progressEl.textContent = `Done: ${doneUrls.size} | Left: ${remaining}`;
                bookmarkEl.textContent = `🔖 #${currentIdx+1} ${post.author||'Unknown'}`;
                statusEl.textContent = `✅ ${filename}`;
                loadLabel.classList.add('lsp-hidden'); stopBtn.classList.remove('lsp-hidden'); resetBtn.classList.remove('lsp-hidden');
                currentIdx++; await sleep(randDelay()); processNext();
            });
        } catch (e) { sessionStorage.removeItem('lsr_running'); }
    }
})();
