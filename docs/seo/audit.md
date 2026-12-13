# SEO and AI-search audit

Checked against the nine steps in the SEO/AI guide, on 2026-12-13.

| Step | State | Where |
|---|---|---|
| 1. Audit | done | this file, and `keyword-map.md` beside it |
| 2. robots.txt + sitemap.xml | done | `public/robots.txt` (search and AI crawlers allowed, `/api/` blocked, `Sitemap:` line), `public/sitemap.xml` (10 URLs, real `lastmod`) |
| 3. Per-page meta | done | one `h1` per page, unique title and description, canonical, `lang`, Open Graph and Twitter at 1200x630, descriptive `alt` with width and height |
| 4. Keywords | done | `docs/seo/keyword-map.md` |
| 5. Schema | done | Organization, WebSite, VideoGame, FAQPage on `/`, and Article + BreadcrumbList + FAQPage on each help page |
| 6. Help articles | done | `/help` and six articles under `/help/<slug>` |
| 7. llms.txt | done | `public/llms.txt`, 41 lines, under the 150 limit |
| 8. IndexNow | done | key at `public/<key>.txt`, `scripts/indexnow.py` reads the sitemap and posts the URLs |
| 9. Report and the three clicks | partial | this report is done; Search Console, Bing import and Business Profile are the owner's to click |

## What is deliberately not here

- No `aggregateRating` and no `Review` about the game itself: Google ignores
  self-serving reviews, and inventing them would be a lie in structured data.
- No Search Console verification tag. The token belongs to the owner's account and
  must not be guessed or borrowed; until it is pasted in, verification is the HTML
  file route or a DNS record.
- No prices anywhere, because the game is free and the store spends gold.

## Known gaps

- Splash images are PNG and SVG, not WebP or AVIF. They are small and above the fold,
  so lazy loading them would cost more than it saves.
- The lobby and the world are one document, so their headings share a page. Only one
  `h1` is used; the rest are `h2`.
