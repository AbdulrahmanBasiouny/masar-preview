# أكاديمية مسار — نسخة المعاينة / Masar Academy preview site

**باختصار بالعربي:** ده الكود الكامل لموقع المعاينة اللي شغّال على
<https://westford.university/preview/masar/>. الموقع ستاتيك بالكامل: صفحات HTML،
ملف CSS واحد، وشوية JavaScript — من غير framework ولا build step ولا قاعدة بيانات.
عشان تشغّله على جهازك: `python3 tools/serve.py` وبعدين افتح
<http://127.0.0.1:8080/preview/masar/programs> — المسار `/preview/masar/` مهم
لأن في ١٧٦ لينك مطلق في الـ CSS بيشاور على نفس مسار السيرفر. الرفع على نسخة المعاينة بيتم عن طريق FTP على
هوستنجر، المسار `preview/masar/` جوه الـ web root بتاع `westford.university`،
وبيانات الدخول موجودة في hPanel بتاع حساب الاستضافة ومش موجودة في الفولدر ده.
متحاولش ترفع أي حاجة من هنا على `masar-academy.org` — ده موقع تاني خالص
(WordPress + Tutor LMS) ومش جزء من الأرشيف ده.

---

## 1. What this is, and what it is not

A static preview of the Masar Academy training site: Arabic, RTL, 60 HTML pages,
one stylesheet, a handful of vanilla JS files. No framework, no bundler, no
package manager, no build step, no database, no server-side code.

- **This is the preview copy only.** It is served from a folder inside the
  westford.university web root: `https://westford.university/preview/masar/`.
- **It is not the live site.** `masar-academy.org` runs WordPress + Tutor LMS on
  a different server and is not part of this archive. Nothing here should ever be
  uploaded over it, and no file in this repo reads from or writes to it.
- Every page carries `<meta name="robots" content="noindex,nofollow,noarchive">`.
  Keep it: the preview must stay out of search results.
- Commerce is simulated. The shop, cart and checkout screens are UI only; no
  payment gateway is connected and no money moves.

## 2. Requirements

| Need | Version | Notes |
| --- | --- | --- |
| Python 3 | 3.8+ | Only for the helper scripts in `tools/`. The site itself needs no Python. |
| A modern browser | any current Chrome / Safari / Firefox | |
| A static web server | any | `tools/serve.py` is included; `npx serve`, `php -S`, nginx all work too |
| git | optional | For versioning your own changes |
| curl or lftp | optional | Only for deploying |

No `npm install`, no `pip install`, no credentials are needed to run the site.

## 3. Run it locally

```bash
cd masar-preview
python3 tools/serve.py            # defaults to http://127.0.0.1:8080
```

Then open <http://127.0.0.1:8080/preview/masar/programs> (the catalogue) or
<http://127.0.0.1:8080/preview/masar/> (home).

**Use the `/preview/masar/` URL, not the bare one.** The stylesheet and some
pages contain 176 absolute URLs of the form `/preview/masar/assets/...`, which is
the production path. `tools/serve.py` serves the site both at `/` and under
`/preview/masar/`, so those resolve exactly as they do on the server. Opened at
`/` instead, the page loads but the catalogue cover artwork and some logos come
up empty, because the absolute paths 404.

Options: `--port 3000`, `--bind 0.0.0.0`, `--dir <path>`.

Use any other static server if you prefer:

```bash
python3 tools/serve.py --port 3000     # preferred: handles the /preview/masar alias
```

A plain static server works too, but the site has to be mounted at
`/preview/masar` or the absolute URLs will 404:

```bash
npx serve .                            # then open /preview/masar/programs
python3 -m http.server 8080            # no alias: covers and some logos will be missing
```

**Why a server and not a double-click on `index.html`:** the pages rely on
same-origin `localStorage` (the lecture player remembers progress, the search
overlay keeps state) and on relative asset paths resolving the same way they do
in production. `file://` mostly works but behaves differently; test through a
server.

**Sanity check after any change:**

```bash
python3 tools/check-links.py     # every internal href/src in every page must resolve
```

It exits non-zero and lists the broken targets if anything is missing.

## 4. Project structure

```
masar-preview/
├── index.html                  home
├── programs.html               catalogue: program cards, filters, search  ← entry point
├── p/                          27 program pages, one per programme (p/grcp.html, p/pmp.html, …)
├── blog.html                   10 articles: blog-grcp.html, blog-pmp.html, blog-dba.html, …
├── shop.html cart.html checkout.html pricing.html
├── certificates.html verify.html portal.html trainers.html reviews.html
├── accreditations.html corporate.html contact.html faq.html policies.html
├── policy-privacy.html policy-terms.html policy-cookie.html policy-exchange.html
├── postgraduate.html           programme landing page
├── selecttest.html             internal test page, not linked from anywhere
├── logo.webp                   header logo
├── img/                        23 files: awarding-body logos, blog thumbnails, poster frames
├── photos/                     154 files
│   ├── gen/                    generated programme artwork (27 hero images are in use; earlier
│   │                           iterations are kept on disk)
│   └── head/                   header and band photography
├── assets/                     178 files
│   ├── masar.v43.css           THE stylesheet — every page loads this one file (192 KB)
│   ├── site.js                 shared behaviour: header, nav, scroll reveals
│   ├── motion.v17–v20.js       motion layer, loaded in that order
│   ├── forms.js                form validation and submit states (client-side only)
│   ├── search.v2.js            catalogue search overlay
│   ├── catalog.v1.js           catalogue filtering (programs.html only)
│   ├── shop.v16.js             cart and checkout behaviour (shop/cart/checkout only)
│   ├── verify.v5.js            certificate verification demo (verify.html only)
│   ├── player.v2.js            lecture player, localStorage progress (portal.html only)
│   ├── covers/                 14 SVG motifs used by the programme cover system
│   ├── art/                    5 decorative assets
│   └── *.v1–v42.css            legacy stylesheets, no longer referenced by any page
├── .bak-lt/                    untouched copies of 19 pages from an earlier iteration; not linked
├── tools/                      helper scripts (not deployed)
├── env.example                 variable names for the deploy helper, no values
├── robots.txt sitemap.xml      both intentional (see §6)
└── README.md
```

Totals: 60 HTML pages, 178 asset files, 154 photos, ~21 MB on disk.

## 5. How a page is built

Every page is a single self-contained HTML file with the same skeleton:

1. `<head>`: `lang="ar" dir="rtl"`, viewport, the `noindex` robots meta, title and
   description, Google Fonts stylesheet, then `assets/masar.v43.css`.
2. Header: logo, primary nav, the two header actions.
3. Page body: hero, content bands, cards.
4. Footer with the four policy links and contact details.
5. Scripts at the end of `<body>`, in this order: `site.js`, `motion.v17.js`,
   `forms.js`, `search.v2.js`, `motion.v18.js`, `motion.v19.js`, `motion.v20.js`.

Pages inside `p/` are the same skeleton with `../` prefixes on every asset and
link. There are no partials, no includes and no templating: **a change to the
header or footer has to be made in all 60 files.** If you plan to keep editing
the site, adding a small build step (Eleventy, Astro, or even a Python script
that assembles pages from one layout) is the first thing worth doing — nothing in
the current code depends on the files staying hand-written.

Programme cover artwork is applied by a class on the cover element (`.m-risk`,
`.m-hr`, …) which points at an SVG in `assets/covers/`. The programme code and
the Arabic title are real HTML text over the artwork, not baked into the image.
Keep it that way: it stays sharp at any width and stays editable.

## 6. Rules the current build depends on

1. **New filename for every changed CSS or JS file.** The preview sits behind
   Cloudflare, which serves `assets/*` with `cache-control: public, max-age=2678400`
   (31 days) and answers from cache (`cf-cache-status: HIT`). Edit `masar.v43.css`
   in place and returning visitors keep the old file. Publish `masar.v44.css`,
   update the `<link>` in all 60 pages, and leave the old file in place.
   HTML itself is served `no-cache, must-revalidate`, so page edits go live
   immediately.
2. **No inline `<script>`.** The server sends
   `Content-Security-Policy: script-src 'self'`, so inline scripts are blocked.
   Inline `style=""` attributes are fine (`style-src` allows `'unsafe-inline'`).
3. **Arabic only, RTL.** There is no English version of this site.
4. **`noindex` on every page**, and `robots.txt` deliberately has no sitemap line
   while `sitemap.xml` is an empty `<urlset>`. Both are intentional.
5. **No invented content.** Do not add stock photography of people, invented
   testimonials, invented credentials, or prices that are not in the source data.
   Programme names, codes, hours and levels come from the live catalogue.
6. **Certificate verification ships with two demo records** in
   `assets/verify.v5.js` (a sample Arabic name). They are placeholders for the
   preview, not real graduates.

## 7. Deploying changes to the preview copy

**Host:** Hostinger shared hosting, FTP host `46.202.156.11` (the server address
is also shown in hPanel). **Web root:** `westford.university`.
**Preview path:** `preview/masar/` inside that web root — i.e. the folder that
`https://westford.university/preview/masar/` serves.

**Credentials are not in this repo.** They live in the Hostinger hPanel of the
hosting account, under *Files → FTP Accounts* (and *Websites → Manage → File
Manager* for the browser uploader). Use that account's host, username and
password; do not put them in a file that gets committed.

Recommended workflow, so the live preview is never broken while you work:

1. Upload to a **separate development folder**, `preview/masar-dev/`, and test at
   `https://westford.university/preview/masar-dev/`. This folder does not exist
   yet — create it from hPanel File Manager when you first need it. It is a plain
   copy of this tree and does not affect the preview.

   Because 176 URLs in the stylesheet and pages are absolute and name
   `/preview/masar/`, rewrite that prefix in your working copy before uploading
   to a different path, otherwise the dev copy pulls its covers and photos from
   the live preview folder:

   ```bash
   grep -rl '/preview/masar/' . --include='*.css' --include='*.html' \
     | xargs sed -i 's|/preview/masar/|/preview/masar-dev/|g'
   ```

   Undo that (or re-extract the ZIP) before copying anything back over
   `preview/masar/`.
2. Review it at 390 px and 1440 px wide.
3. When it is right, copy the changed files over `preview/masar/`.

Upload with the included helper (dry run by default):

```bash
cp env.example .env          # fill in FTP_HOST, FTP_USER, FTP_PASS, FTP_REMOTE_PATH
tools/deploy.sh              # lists what would be uploaded, uploads nothing
tools/deploy.sh --apply      # uploads
```

Or with any FTP client (FileZilla, hPanel File Manager, `lftp`):

```bash
lftp -u "$FTP_USER","$FTP_PASS" 46.202.156.11 \
  -e "mirror -R --exclude tools --exclude .git --exclude .bak-lt \
      --exclude README.md --exclude .env --exclude env.example . preview/masar"
```

After deploying, check the live page in a private window with the cache disabled,
and confirm the asset you changed is served under its new filename.

**Do not touch, in this order of importance:**

- `masar-academy.org` — a different server, a WordPress install, not part of this
  repo. Nothing here belongs there.
- Server configuration (`.htaccess`, the CSP header, redirects, DNS). The CSP
  header is set outside this repo; ask before changing it.
- Anything outside `preview/masar/` and `preview/masar-dev/`.

## 8. Services, keys and environment variables

The site needs **no API keys, no secrets and no environment variables** to run or
to build. Everything is static files. This is the full inventory:

| Service | What it does | Required? | Key / account needed | Status on the server |
| --- | --- | --- | --- | --- |
| Hostinger shared hosting | Serves the files, provides FTP/SFTP | Required | hPanel login + FTP account | Exists (`platform: hostinger` response header) |
| Cloudflare (zone `westford.university`) | DNS, CDN, asset caching, email obfuscation | Required, already configured | Cloudflare account | Exists (`server: cloudflare`, `cf-cache-status: HIT`) |
| Google Fonts | Cairo, Tajawal, IBM Plex Sans Arabic | Optional — without it the site falls back to system fonts | None (public CDN) | Reachable; allowed by the CSP `style-src` / `font-src` |
| Google Cloud Storage sample clip | The demo lecture video on `portal.html` | Optional — cosmetic | None (public URL) | Blocked by the CSP `media-src 'self'` on the server; plays locally (see §9) |
| Payment gateway | — | Not connected | — | Checkout is simulated |
| Form backend / email service | — | Not connected | — | `forms.js` validates in the browser only; nothing is sent |
| Analytics / tag manager | — | Not present | — | None installed |

`env.example` lists the four variables the optional deploy helper reads
(`FTP_HOST`, `FTP_USER`, `FTP_PASS`, `FTP_REMOTE_PATH`) plus one optional
(`SITE_BASE_URL`). They are for `tools/deploy.sh` only — the site never reads
them. Copy it to `.env` (git-ignored) and fill it in on your machine.

## 9. Known gaps and caveats

- **The demo video on `portal.html` does not play on the deployed preview.** Its
  `src` is an external Google Cloud Storage URL and the server's CSP sets
  `media-src 'self'`. It plays when you run the site locally, where no CSP is
  applied. To fix it properly, host the clip under `assets/` (then it satisfies
  `'self'`) or widen `media-src` — the second changes server config, so decide
  deliberately.
- **`assets/` carries ~100 legacy stylesheets** (`masar.v1–v42.css`, `light.*`,
  `luxe.*`, `gen.*`, …) that no page references. They are kept because the
  archive was handed over complete. Safe to delete in a future cleanup, but not
  before you have checked the pages you changed.
- **`.bak-lt/`** holds 19 older page copies from an earlier iteration. Nothing
  links to them. Kept for the same reason.
- **`selecttest.html`** is an internal test page (title "select proof"), unlinked
  and `noindex`. Delete it when convenient.
- **Absolute `/preview/masar/` URLs.** 176 references in `assets/masar.v43.css`
  and a few in the pages (`/preview/masar/logo.webp`, canonical links) are
  absolute, not relative. That is why the site must stay at `/preview/masar/`,
  and why `tools/serve.py` aliases that path locally. A cleaner long-term fix is
  to make them relative (`../photos/gen/...` from the stylesheet): behaviour is
  identical once the site lives at that path, and any later move to a new path
  then needs no rewriting.
- **The header and footer are duplicated in all 60 pages** (§5). Any global edit
  is a 60-file change until a build step exists.
- **`photos/` is 11 MB.** Most of it is programme artwork; if load time matters on
  mobile, convert to AVIF/WebP at the sizes actually used.

## 10. Quick reference

```bash
python3 tools/serve.py                 # local dev server on :8080
                                       # -> http://127.0.0.1:8080/preview/masar/programs
python3 tools/serve.py --port 3000     # different port
python3 tools/check-links.py           # verify every internal link and asset path
tools/deploy.sh                        # dry run: show what would upload
tools/deploy.sh --apply                # upload to FTP_REMOTE_PATH
```
