#!/usr/bin/env python3
"""
LinkedIn Saved Posts Scraper
Fetches all saved posts from LinkedIn using Playwright
Supports incremental saves and resume from last run
"""

import asyncio
import json
import os
import logging
import random
from datetime import datetime
from playwright.async_api import async_playwright

# Configuration
OUTPUT_FILE = "linkedin_saved_posts.json"
ERROR_LOG = "failed_posts.log"
BROWSER_PROFILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".browser_profile")
HEADLESS = False
SCROLL_PAUSE = 3
SAVE_EVERY = 50

# Setup logging for failed posts
logging.basicConfig(
    filename=ERROR_LOG,
    level=logging.ERROR,
    format='%(asctime)s | %(message)s',
    datefmt='%Y-%m-%d %H:%M:%S'
)  # Save progress every N new posts


def load_existing_data():
    """Load previously saved data for resume support"""
    if os.path.exists(OUTPUT_FILE):
        with open(OUTPUT_FILE, 'r', encoding='utf-8') as f:
            data = json.load(f)
            posts = data.get("posts", [])
            seen = {p.get('post_url') or p.get('full_text', '') for p in posts}
            print(f"📂 Loaded {len(posts)} existing posts from previous run")
            print(f"   Last saved: {data.get('last_saved_at', 'unknown')}")
            return posts, seen
    return [], set()


def save_progress(posts):
    """Save current progress to file"""
    with open(OUTPUT_FILE, 'w', encoding='utf-8') as f:
        # Handle surrogate characters from LinkedIn's fancy unicode text
        data = json.dumps({
            "total_posts": len(posts),
            "scraped_at": datetime.now().isoformat(),
            "last_saved_at": datetime.now().isoformat(),
            "oldest_post_date": posts[-1].get("post_date", "") if posts else "",
            "newest_post_date": posts[0].get("post_date", "") if posts else "",
            "posts": posts
        }, indent=2, ensure_ascii=False)
        f.write(data.encode('utf-8', errors='surrogateescape').decode('utf-8', errors='replace'))


async def ensure_logged_in(page):
    """Check if already logged in via persistent session, prompt only if needed"""
    await page.goto("https://www.linkedin.com/feed/", wait_until="domcontentloaded")
    await asyncio.sleep(3)

    if "/login" in page.url or "/checkpoint" in page.url:
        print("\n" + "=" * 60)
        print("MANUAL LOGIN REQUIRED (one-time, session will be saved)")
        print("=" * 60)
        print("1. Login with your credentials in the browser")
        print("2. Complete any 2FA/CAPTCHA if required")
        print("3. Once you see your LinkedIn feed, press ENTER here")
        print("=" * 60 + "\n")
        input("Press ENTER after you've logged in successfully...")
        await asyncio.sleep(2)
    else:
        print("✅ Already logged in via saved session")
    print()


async def scrape_saved_posts(page):
    """Scrape all saved posts with resume support"""
    saved_posts, seen_urls = load_existing_data()

    print("\nNavigating to saved posts...")
    await page.goto("https://www.linkedin.com/my-items/saved-posts/", wait_until="domcontentloaded")
    await asyncio.sleep(5)

    last_count = len(saved_posts)
    no_new_posts_count = 0
    unsaved_new = 0
    consecutive_dupes = 0
    MAX_CONSECUTIVE_DUPES = 20  # Stop if we see 20 already-known posts in a row

    print("Scrolling and collecting posts...\n")

    while no_new_posts_count < 5:
        await page.evaluate("window.scrollTo(0, document.body.scrollHeight)")
        await asyncio.sleep(SCROLL_PAUSE + random.uniform(1, 3))

        # Try clicking "Show more results" button
        try:
            show_more = await page.query_selector('button:has-text("Show more"), button:has-text("more results"), button[aria-label*="more"], button[aria-label*="next"]')
            if show_more and await show_more.is_visible():
                await show_more.click()
                print("  🔘 Clicked 'Show more' button")
                await asyncio.sleep(3)
        except:
            pass

        await page.evaluate("window.scrollTo(0, document.body.scrollHeight)")
        await asyncio.sleep(SCROLL_PAUSE + random.uniform(1, 3))

        # Extract posts with date info
        posts = await page.evaluate("""
            () => {
                // Helper to strip surrogate characters
                const clean = (s) => s ? s.replace(/[\uD800-\uDFFF]/g, '') : '';
                
                const lists = document.querySelectorAll('main ul.list-style-none > li');
                const items = lists.length > 0 
                    ? lists 
                    : document.querySelectorAll('li:has(.entity-result__content-image)');
                
                const results = [];
                items.forEach(el => {
                    try {
                        const text = clean(el.innerText || '');
                        if (text.trim().length < 10) return;
                        
                        const links = el.querySelectorAll('a[href]');
                        let postUrl = '';
                        let authorUrl = '';
                        let authorName = '';
                        
                        links.forEach(link => {
                            const href = link.href || '';
                            const linkText = clean(link.innerText || '').trim();
                            if (href.includes('/posts/') || href.includes('/pulse/') || href.includes('/feed/update/')) {
                                postUrl = href;
                            } else if (href.includes('/in/') || href.includes('/company/')) {
                                if (!authorUrl) {
                                    authorUrl = href;
                                    if (linkText) authorName = linkText;
                                }
                            }
                        });
                        
                        const subtitleEl = el.querySelector('[class*="content-actor"]') || 
                                           el.querySelector('[class*="primary-subtitle"]');
                        const headline = subtitleEl ? clean(subtitleEl.innerText).trim() : '';
                        
                        const embeddedEl = el.querySelector('[class*="embedded-object-sub-title"]');
                        const embeddedTitle = embeddedEl ? clean(embeddedEl.innerText).trim() : '';
                        
                        const badgeEl = el.querySelector('[class*="badge-text"]');
                        const badge = badgeEl ? clean(badgeEl.innerText).trim() : '';
                        
                        const timeEl = el.querySelector('time');
                        let postDate = timeEl ? clean(timeEl.getAttribute('datetime') || timeEl.innerText).trim() : '';
                        
                        if (!postDate) {
                            const datePatterns = text.match(/(\\d+[dhwmy]\\s*ago|\\d+\\s*(day|hour|week|month|year)s?\\s*ago|just now|yesterday|\\w+\\s+\\d{1,2},?\\s*\\d{4})/i);
                            if (datePatterns) postDate = datePatterns[0];
                        }
                        
                        const lines = text.split('\\n').map(l => l.trim()).filter(l => l.length > 0);
                        
                        results.push({
                            author: authorName || lines[0] || 'Unknown',
                            author_url: authorUrl,
                            headline: headline,
                            content_title: embeddedTitle,
                            post_date: postDate,
                            saved_info: badge,
                            post_url: postUrl,
                            full_text: lines.join(' | ').substring(0, 500)
                        });
                    } catch(e) {
                        // Skip problematic posts in JS too
                    }
                });
                
                return results;
            }
        """)

        new_count = 0
        failed_count = 0
        for post in posts:
            try:
                key = post.get('post_url') or post.get('full_text', '')
                if key and key not in seen_urls:
                    seen_urls.add(key)
                    post['scraped_at'] = datetime.now().isoformat()
                    saved_posts.append(post)
                    new_count += 1
                    unsaved_new += 1
                    consecutive_dupes = 0  # Reset on new post
                elif key:
                    consecutive_dupes += 1
            except Exception as e:
                failed_count += 1
                logging.error(f"Failed to process post: {e} | Raw: {str(post)[:200]}")
                continue

        total = len(saved_posts)
        msg = f"  Page elements: {len(posts)} | New: {new_count} | Total: {total}"
        if failed_count:
            msg += f" | ⚠️ Failed: {failed_count} (see {ERROR_LOG})"
        print(msg)

        # Early stop: we've caught up with previously saved posts
        if consecutive_dupes >= MAX_CONSECUTIVE_DUPES:
            print(f"\n🔄 Caught up! Saw {consecutive_dupes} consecutive already-saved posts. Stopping.")
            break

        # Periodic save
        if unsaved_new >= SAVE_EVERY:
            save_progress(saved_posts)
            print(f"  💾 Progress saved ({total} posts)")
            unsaved_new = 0

        if total == last_count:
            no_new_posts_count += 1
            print(f"  ⏳ No new posts ({no_new_posts_count}/5 before stopping)")
        else:
            no_new_posts_count = 0

        last_count = total

    # Final save
    save_progress(saved_posts)
    print(f"\n✅ Finished. Collected {len(saved_posts)} saved posts.")
    return saved_posts


async def main():
    async with async_playwright() as p:
        print("Launching Firefox browser (persistent profile)...")
        context = await p.firefox.launch_persistent_context(
            BROWSER_PROFILE,
            headless=HEADLESS,
            viewport={'width': 1920, 'height': 1080},
            locale='en-US'
        )
        page = context.pages[0] if context.pages else await context.new_page()
        print("Browser ready!\n")

        try:
            await ensure_logged_in(page)
            posts = await scrape_saved_posts(page)
            print(f"📄 Data saved to: {OUTPUT_FILE}")

        except Exception as e:
            print(f"❌ Error: {e}")
            try:
                existing, _ = load_existing_data()
                if existing:
                    save_progress(existing)
                    print(f"💾 Emergency save: {len(existing)} posts preserved")
            except:
                pass
            try:
                html = await page.content()
                with open("debug_page.html", 'w', encoding='utf-8', errors='replace') as f:
                    f.write(html)
                print("📋 Debug HTML saved to debug_page.html")
            except:
                pass
        finally:
            await context.close()


if __name__ == "__main__":
    asyncio.run(main())
