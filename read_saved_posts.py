#!/usr/bin/env python3
"""
LinkedIn Post Reader
Reads saved post URLs from linkedin_saved_posts.json,
fetches full content, and saves as local markdown files.
Reuses a single browser session.
"""

import asyncio
import json
import os
import re
import logging
import random
from datetime import datetime
from playwright.async_api import async_playwright

# Configuration
INPUT_FILE = "linkedin_saved_posts.json"
OUTPUT_DIR = "saved_posts"
PROGRESS_FILE = "reader_progress.json"
ERROR_LOG = "reader_errors.log"
BROWSER_PROFILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".browser_profile")
HEADLESS = False
DELAY_BETWEEN_POSTS = 2  # seconds
PARALLEL_TABS = 3  # Number of concurrent tabs (3-5 recommended)

logging.basicConfig(
    filename=ERROR_LOG,
    level=logging.ERROR,
    format='%(asctime)s | %(message)s',
    datefmt='%Y-%m-%d %H:%M:%S'
)


def clean_text(text):
    """Remove surrogate characters and clean text"""
    if not text:
        return ""
    return re.sub(r'[\ud800-\udfff]', '', text).strip()


def safe_filename(text, max_len=80):
    """Create a safe filename from text"""
    name = re.sub(r'[^\w\s-]', '', text)
    name = re.sub(r'[\s]+', '_', name).strip('_')
    return name[:max_len] if name else "untitled"


def load_progress():
    """Load set of already-processed post URLs"""
    if os.path.exists(PROGRESS_FILE):
        with open(PROGRESS_FILE, 'r') as f:
            data = json.load(f)
            print(f"📂 Resuming: {len(data['done'])} posts already processed")
            return set(data['done'])
    return set()


def save_progress_file(done_urls):
    """Save progress"""
    with open(PROGRESS_FILE, 'w') as f:
        json.dump({"done": list(done_urls), "last_saved": datetime.now().isoformat()}, f)


def load_saved_posts():
    """Load posts from scraper output"""
    with open(INPUT_FILE, 'r', encoding='utf-8') as f:
        data = json.load(f)
    posts = data.get("posts", [])
    # Filter to posts with URLs
    posts_with_urls = [p for p in posts if p.get("post_url")]
    print(f"📄 Loaded {len(posts_with_urls)} posts with URLs (out of {len(posts)} total)")
    return posts_with_urls


async def ensure_logged_in(page):
    """Check if already logged in via persistent session, prompt only if needed"""
    await page.goto("https://www.linkedin.com/feed/", wait_until="domcontentloaded")
    await asyncio.sleep(3)

    if "/login" in page.url or "/checkpoint" in page.url:
        print("\n" + "=" * 60)
        print("MANUAL LOGIN (one-time, session will be saved)")
        print("=" * 60)
        print("1. Login with your credentials")
        print("2. Complete any 2FA/CAPTCHA")
        print("3. Press ENTER here when done")
        print("=" * 60 + "\n")
        input("Press ENTER after you've logged in...")
        await asyncio.sleep(2)
    else:
        print("✅ Already logged in via saved session")
    print()


async def extract_post_content(page, post_url):
    """Navigate to a post and extract its full content"""
    await page.goto(post_url, wait_until="domcontentloaded")
    await asyncio.sleep(2)

    # Try clicking "see more" to expand content
    try:
        see_more = await page.query_selector('button:has-text("see more"), button:has-text("…more")')
        if see_more and await see_more.is_visible():
            await see_more.click()
            await asyncio.sleep(1)
    except:
        pass

    content = await page.evaluate("""
        () => {
            const clean = (s) => s ? s.replace(/[\\uD800-\\uDFFF]/g, '') : '';

            // Post content selectors
            const contentSelectors = [
                '.feed-shared-update-v2__description',
                '.feed-shared-inline-show-more-text',
                '.update-components-text',
                '[data-ad-preview="message"]',
                '.break-words',
                'article',
                '.feed-shared-update-v2'
            ];

            let postText = '';
            for (const sel of contentSelectors) {
                const el = document.querySelector(sel);
                if (el && el.innerText && el.innerText.trim().length > 20) {
                    postText = clean(el.innerText.trim());
                    break;
                }
            }

            // Fallback: get main content area
            if (!postText) {
                const main = document.querySelector('main');
                if (main) postText = clean(main.innerText).substring(0, 5000);
            }

            // Author info
            const authorEl = document.querySelector(
                '.update-components-actor__name, .feed-shared-actor__name, ' +
                'a[class*="actor__name"], .artdeco-entity-lockup__title'
            );
            const author = authorEl ? clean(authorEl.innerText).trim() : '';

            const headlineEl = document.querySelector(
                '.update-components-actor__description, .feed-shared-actor__description, ' +
                '.artdeco-entity-lockup__subtitle'
            );
            const headline = headlineEl ? clean(headlineEl.innerText).trim() : '';

            // Date
            const timeEl = document.querySelector(
                'time, .update-components-actor__sub-description, ' +
                '.feed-shared-actor__sub-description'
            );
            const postDate = timeEl ? clean(timeEl.getAttribute('datetime') || timeEl.innerText).trim() : '';

            // All links in the post
            const linkEls = document.querySelectorAll(
                '.feed-shared-update-v2 a[href], article a[href], ' +
                '.update-components-text a[href]'
            );
            const links = [];
            const seen = new Set();
            linkEls.forEach(a => {
                const href = a.href || '';
                const text = clean(a.innerText || '').trim();
                if (href && !seen.has(href) &&
                    !href.includes('/login') &&
                    !href.includes('javascript:') &&
                    text.length > 0) {
                    seen.add(href);
                    links.push({ text: text.substring(0, 200), url: href });
                }
            });

            // Article content (for LinkedIn articles/pulse)
            const articleEl = document.querySelector('.reader-article-content, .article-content');
            const articleText = articleEl ? clean(articleEl.innerText) : '';

            return {
                author, headline, postDate,
                content: postText,
                article: articleText,
                links
            };
        }
    """)

    return content


def save_post_as_markdown(post_meta, content, index):
    """Save a post as a markdown file"""
    author = clean_text(content.get('author', '') or post_meta.get('author', 'Unknown'))
    filename = f"{index:04d}_{safe_filename(author)}.md"
    filepath = os.path.join(OUTPUT_DIR, filename)

    post_url = post_meta.get('post_url', '')
    post_date = content.get('postDate', '') or post_meta.get('post_date', '')
    headline = clean_text(content.get('headline', '') or post_meta.get('headline', ''))
    body = clean_text(content.get('content', ''))
    article = clean_text(content.get('article', ''))
    links = content.get('links', [])

    md = f"# {author}\n\n"
    if headline:
        md += f"_{headline}_\n\n"
    if post_date:
        md += f"**Date:** {post_date}\n\n"
    md += f"**Original Post:** [{post_url}]({post_url})\n\n"
    md += "---\n\n"

    if body:
        md += f"{body}\n\n"
    if article:
        md += f"## Article Content\n\n{article}\n\n"

    if links:
        md += "## Links Referenced\n\n"
        for link in links:
            text = clean_text(link.get('text', ''))
            url = link.get('url', '')
            md += f"- [{text}]({url})\n"
        md += "\n"

    with open(filepath, 'w', encoding='utf-8', errors='replace') as f:
        f.write(md)

    return filepath


async def main():
    os.makedirs(OUTPUT_DIR, exist_ok=True)

    posts = load_saved_posts()
    done_urls = load_progress()

    # Filter out already processed
    remaining = [p for p in posts if p.get('post_url') not in done_urls]
    print(f"📋 {len(remaining)} posts remaining to process")
    print(f"🚀 Running with {PARALLEL_TABS} parallel tabs\n")

    if not remaining:
        print("✅ All posts already processed!")
        return

    async with async_playwright() as p:
        context = await p.firefox.launch_persistent_context(
            BROWSER_PROFILE,
            headless=HEADLESS,
            viewport={'width': 1920, 'height': 1080},
            locale='en-US'
        )
        # Login using first page
        login_page = context.pages[0] if context.pages else await context.new_page()
        await ensure_logged_in(login_page)
        await login_page.close()

        success = 0
        failed = 0
        lock = asyncio.Lock()
        semaphore = asyncio.Semaphore(PARALLEL_TABS)
        start_index = len(done_urls)

        async def process_post(i, post):
            nonlocal success, failed
            url = post.get('post_url', '')
            idx = start_index + i + 1
            label = f"[{idx}/{len(posts)}] {clean_text(post.get('author', 'Unknown'))[:40]}"

            async with semaphore:
                page = await context.new_page()
                try:
                    content = await extract_post_content(page, url)
                    filepath = save_post_as_markdown(post, content, idx)
                    async with lock:
                        done_urls.add(url)
                        success += 1
                        if success % 10 == 0:
                            save_progress_file(done_urls)
                    print(f"  {label} ✅ → {filepath}")
                except Exception as e:
                    async with lock:
                        failed += 1
                    logging.error(f"Failed: {url} | {e}")
                    print(f"  {label} ❌ (logged)")
                finally:
                    await page.close()
                    # Save after every single post completes
                    async with lock:
                        save_progress_file(done_urls)
                    await asyncio.sleep(DELAY_BETWEEN_POSTS + random.uniform(1, 4))

        # Process in batches
        batch_size = PARALLEL_TABS * 5
        for batch_start in range(0, len(remaining), batch_size):
            batch = remaining[batch_start:batch_start + batch_size]
            tasks = [process_post(batch_start + i, post) for i, post in enumerate(batch)]
            await asyncio.gather(*tasks)
            save_progress_file(done_urls)
            print(f"\n  💾 Progress saved ({success + failed}/{len(remaining)} processed)\n")

        save_progress_file(done_urls)
        await context.close()

    print(f"\n{'=' * 60}")
    print(f"✅ Done! Success: {success} | Failed: {failed}")
    print(f"📁 Posts saved to: {OUTPUT_DIR}/")
    if failed:
        print(f"⚠️  Errors logged to: {ERROR_LOG}")


if __name__ == "__main__":
    asyncio.run(main())
