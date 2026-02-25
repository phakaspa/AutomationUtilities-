// ==UserScript==
// @name         LinkedIn Saved Posts Scraper
// @namespace    linkedin-saved-posts
// @version      6.0
// @description  Scrape saved posts from LinkedIn into a JSON file
// @match        https://www.linkedin.com/my-items/saved-posts*
// @match        https://www.linkedin.com/my-items/saved-posts/*
// @run-at       document-idle
// @noframes
// @grant        GM_addStyle
// ==/UserScript==

(function () {
    'use strict';
    if (window.__lsp_scraper_loaded) return;
    window.__lsp_scraper_loaded = true;

    const SCROLL_PAUSE_BASE = 3000;
    const MAX_NO_NEW = 5;
    const clean = (s) => s ? s.replace(/[\uD800-\uDFFF]/g, '') : '';
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const randDelay = () => SCROLL_PAUSE_BASE + Math.random() * 3000;

    let running = false;
    const savedPosts = [];
    const SEEN_KEY = 'lsp_scraper_seen';
    const BOOKMARK_KEY = 'lsp_scraper_bookmark';
    const seenUrls = new Set(JSON.parse(localStorage.getItem(SEEN_KEY) || '[]'));

    GM_addStyle(`
        #lsp-scraper-panel { position:fixed !important; bottom:20px; right:20px; z-index:2147483647 !important;
            width:320px; background:#1a1a2e !important; padding:14px 18px; border-radius:12px;
            box-shadow:0 4px 20px rgba(0,0,0,0.4); font-family:system-ui,sans-serif; font-size:14px;
            color:#eee !important; cursor:grab; user-select:none; }
        #lsp-scraper-panel.lsp-dragging { cursor:grabbing; }
        #lsp-scraper-panel .lsp-title { font-weight:bold; margin-bottom:6px; }
        #lsp-scraper-panel .lsp-row { margin:5px 0; }
        #lsp-scraper-panel button {
            display:inline-block; padding:6px 14px; border:none; border-radius:6px; color:#fff !important;
            cursor:pointer; font-size:13px; margin:2px 4px 2px 0; }
        #lsp-scraper-panel .lsp-blue { background:#0a66c2 !important; }
        #lsp-scraper-panel .lsp-gray { background:#666 !important; }
        #lsp-scraper-panel .lsp-dark { background:#444 !important; }
        #lsp-scraper-panel .lsp-hidden { display:none !important; }
        #lsp-scraper-panel input[type=file] { display:none; }
        #lsp-scraper-panel label.lsp-btn {
            display:inline-block; padding:6px 14px; border:none; border-radius:6px; color:#fff !important;
            cursor:pointer; font-size:13px; margin:2px 4px 2px 0; }
    `);

    // --- Build panel with createElement (no innerHTML) ---
    const panel = document.createElement('div');
    panel.id = 'lsp-scraper-panel';

    function el(tag, attrs, children) {
        const e = document.createElement(tag);
        if (attrs) Object.entries(attrs).forEach(([k,v]) => { if (k === 'cls') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v); });
        if (children) children.forEach(c => e.appendChild(c));
        return e;
    }

    const statusEl = el('div', {id:'lsp-s-status', text:'Ready'});
    const countEl = el('div', {id:'lsp-s-count', cls:'lsp-row', text:'Posts: 0'});
    const startBtn = el('button', {id:'lsp-s-start', cls:'lsp-blue', text:'Start'});
    const stopBtn = el('button', {id:'lsp-s-stop', cls:'lsp-gray lsp-hidden', text:'Stop & Download'});
    const importInput = el('input', {type:'file', accept:'.json'});
    const importLabel = el('label', {cls:'lsp-btn lsp-dark', text:'Import Known'});
    importLabel.appendChild(importInput);

    panel.appendChild(el('div', {cls:'lsp-title', text:'🔖 Saved Posts Scraper'}));
    panel.appendChild(statusEl);
    panel.appendChild(countEl);
    const btnRow = el('div', {cls:'lsp-row'});
    btnRow.appendChild(startBtn); btnRow.appendChild(stopBtn); btnRow.appendChild(importLabel);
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

    // --- Mount to documentElement to avoid LinkedIn containers ---
    function mount() { if (!document.getElementById('lsp-scraper-panel')) document.documentElement.appendChild(panel); }
    mount();
    setInterval(mount, 2000);

    // Show last bookmark & set stop marker
    const lastBm = JSON.parse(localStorage.getItem(BOOKMARK_KEY) || 'null');
    let stopAtUrl = lastBm ? lastBm.lastUrl : null;
    if (lastBm) { statusEl.textContent = `Last: ${lastBm.count} posts (${lastBm.date})`; countEl.textContent = `🔖 ${lastBm.lastAuthor}`; }
    if (seenUrls.size) { statusEl.textContent += ` | ${seenUrls.size} known`; importLabel.classList.add('lsp-hidden'); }

    function saveSeenUrls() { localStorage.setItem(SEEN_KEY, JSON.stringify([...seenUrls])); }
    function saveBookmark() {
        const first = savedPosts.find(p => p.post_url) || savedPosts[0];
        localStorage.setItem(BOOKMARK_KEY, JSON.stringify({
            count: savedPosts.length, date: new Date().toLocaleString(),
            lastAuthor: first ? first.author : '', lastUrl: first ? first.post_url : ''
        }));
    }

    importInput.addEventListener('change', (e) => {
        const file = e.target.files[0]; if (!file) return;
        const r = new FileReader();
        r.onload = (ev) => {
            try {
                const imported = JSON.parse(ev.target.result).posts || [];
                imported.forEach(p => { if (p.post_url) seenUrls.add(p.post_url); });
                const first = imported.find(p => p.post_url);
                if (first) {
                    stopAtUrl = first.post_url;
                    localStorage.setItem(BOOKMARK_KEY, JSON.stringify({
                        count: imported.length, date: new Date().toLocaleString(),
                        lastAuthor: first.author || '', lastUrl: first.post_url
                    }));
                }
                saveSeenUrls();
                statusEl.textContent = `Imported ${seenUrls.size} known URLs`;
                importLabel.classList.add('lsp-hidden');
            } catch (err) { statusEl.textContent = `❌ ${err.message}`; }
        };
        r.readAsText(file);
    });

    function extractPosts() {
        const items = document.querySelectorAll('main ul.list-style-none > li');
        const results = [];
        items.forEach(el => {
            try {
                const text = clean(el.innerText || ''); if (text.trim().length < 10) return;
                const links = el.querySelectorAll('a[href]');
                let postUrl = '', authorUrl = '', authorName = '';
                links.forEach(link => {
                    const href = link.href || '', lt = clean(link.innerText || '').trim();
                    if (href.includes('/posts/') || href.includes('/pulse/') || href.includes('/feed/update/')) postUrl = href;
                    else if ((href.includes('/in/') || href.includes('/company/')) && !authorUrl) { authorUrl = href; if (lt) authorName = lt; }
                });
                const sub = el.querySelector('[class*="content-actor"],[class*="primary-subtitle"]');
                const emb = el.querySelector('[class*="embedded-object-sub-title"]');
                const badge = el.querySelector('[class*="badge-text"]');
                const timeEl = el.querySelector('time');
                let postDate = timeEl ? clean(timeEl.getAttribute('datetime') || timeEl.innerText).trim() : '';
                if (!postDate) { const m = text.match(/(\d+[dhwmy]\s*ago|\d+\s*(day|hour|week|month|year)s?\s*ago|just now|yesterday|\w+\s+\d{1,2},?\s*\d{4})/i); if (m) postDate = m[0]; }
                const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 0);
                results.push({
                    author: authorName || lines[0] || 'Unknown', author_url: authorUrl,
                    headline: sub ? clean(sub.innerText).trim() : '', content_title: emb ? clean(emb.innerText).trim() : '',
                    post_date: postDate, saved_info: badge ? clean(badge.innerText).trim() : '',
                    post_url: postUrl, full_text: lines.join(' | ').substring(0, 500)
                });
            } catch (e) {}
        });
        return results;
    }

    function downloadJSON() {
        saveBookmark(); saveSeenUrls();
        const blob = new Blob([JSON.stringify({
            total_posts: savedPosts.length, scraped_at: new Date().toISOString(),
            oldest_post_date: savedPosts.length ? savedPosts[savedPosts.length - 1].post_date : '',
            newest_post_date: savedPosts.length ? savedPosts[0].post_date : '',
            posts: savedPosts
        }, null, 2)], { type: 'application/json' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
        a.download = `linkedin_saved_posts_${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.json`;
        document.body.appendChild(a); a.click(); a.remove();
    }

    async function run() {
        running = true;
        startBtn.classList.add('lsp-hidden'); stopBtn.classList.remove('lsp-hidden');
        statusEl.textContent = 'Scrolling...';
        let noNewCount = 0, hitStop = false;

        while (running && noNewCount < MAX_NO_NEW && !hitStop) {
            window.scrollTo(0, document.body.scrollHeight); await sleep(randDelay());
            const showMore = document.querySelector('button[aria-label*="more"], button[aria-label*="next"]');
            if (showMore && showMore.offsetParent !== null) { showMore.click(); await sleep(3000); }
            window.scrollTo(0, document.body.scrollHeight); await sleep(randDelay());

            const posts = extractPosts();
            let newCount = 0;
            for (const post of posts) {
                const key = post.post_url || post.full_text;
                if (stopAtUrl && key === stopAtUrl) { hitStop = true; statusEl.textContent = `Hit last known post. Done.`; break; }
                if (key && !seenUrls.has(key)) { seenUrls.add(key); post.scraped_at = new Date().toISOString(); savedPosts.push(post); newCount++; }
            }
            countEl.textContent = `Posts: ${savedPosts.length}`;
            statusEl.textContent = `Page: ${posts.length} | New: ${newCount}`;
            if (newCount === 0) { noNewCount++; statusEl.textContent += ` | Stall ${noNewCount}/${MAX_NO_NEW}`; } else noNewCount = 0;
        }
        running = false; downloadJSON();
        statusEl.textContent = `✅ Done! ${savedPosts.length} posts.`;
        startBtn.classList.remove('lsp-hidden'); stopBtn.classList.add('lsp-hidden');
    }

    startBtn.addEventListener('click', run);
    stopBtn.addEventListener('click', () => {
        running = false; downloadJSON();
        statusEl.textContent = `Stopped. ${savedPosts.length} posts.`;
        startBtn.classList.remove('lsp-hidden'); stopBtn.classList.add('lsp-hidden');
    });
})();
