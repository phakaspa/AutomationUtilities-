# LinkedIn Saved Posts Scraper & Reader

Two scripts to export and read your saved LinkedIn posts locally.

## Scripts

### 1. `linkedin_saved_posts.py` - Scrape saved post URLs
Scrolls through your LinkedIn saved posts page and collects metadata (author, URL, date, etc.) into a JSON file.

### 2. `read_saved_posts.py` - Fetch full post content
Reads each post URL from the JSON, extracts full content, and saves as individual markdown files for offline reading.

## Setup

```bash
pip install -r requirements.txt
playwright install firefox
```

## Usage

### Step 1: Scrape saved posts
```bash
python linkedin_saved_posts.py
```
- Opens Firefox → login manually → press ENTER
- Scrolls and collects all saved post URLs
- Saves to `linkedin_saved_posts.json`

### Step 2: Read full post content
```bash
python read_saved_posts.py
```
- Opens Firefox → login manually → press ENTER
- Fetches full content from each post URL (3 parallel tabs)
- Saves each post as a markdown file in `saved_posts/`

## Features

- **Manual login** - No credentials stored in code
- **Resume support** - Both scripts pick up where they left off
- **Parallel processing** - Reader uses multiple tabs (configurable `PARALLEL_TABS`)
- **Incremental updates** - Re-run the scraper to fetch only new posts
- **Error handling** - Failed posts are skipped and logged, never blocks progress
- **Unicode safe** - Handles fancy LinkedIn text (bold, math symbols, etc.)

## Configuration

### `linkedin_saved_posts.py`
| Setting | Default | Description |
|---------|---------|-------------|
| `SCROLL_PAUSE` | 3 | Seconds between scrolls |
| `SAVE_EVERY` | 50 | Save progress every N new posts |

### `read_saved_posts.py`
| Setting | Default | Description |
|---------|---------|-------------|
| `PARALLEL_TABS` | 3 | Concurrent browser tabs (3-5 recommended) |
| `DELAY_BETWEEN_POSTS` | 2 | Seconds between post fetches |

## Output Files

```
linkedin_saved_posts/
├── linkedin_saved_posts.py     # Scraper script
├── read_saved_posts.py         # Reader script
├── requirements.txt
├── linkedin_saved_posts.json   # Scraped post metadata
├── reader_progress.json        # Reader checkpoint
├── failed_posts.log            # Scraper errors
├── reader_errors.log           # Reader errors
├── debug_page.html             # Debug HTML (on error)
└── saved_posts/                # Markdown files
    ├── 0001_Author_Name.md
    ├── 0002_Another_Author.md
    └── ...
```

## Time Estimates (~1500 posts)

| Script | Mode | Time |
|--------|------|------|
| Scraper | First run | ~5-10 min |
| Scraper | Re-run (incremental) | ~30 sec |
| Reader | Sequential | ~2 hours |
| Reader | 3 parallel tabs | ~42 min |
| Reader | 5 parallel tabs | ~25 min |

## Resume After Interruption

Both scripts are safe to stop (`Ctrl+C`) and re-run anytime:
- **Scraper** → Loads existing `linkedin_saved_posts.json`, skips known posts
- **Reader** → Loads `reader_progress.json`, skips already-downloaded posts

## Important Notes
- Keep `PARALLEL_TABS` at 3-5 to avoid throttling
- 2FA/CAPTCHA must be handled manually during login

