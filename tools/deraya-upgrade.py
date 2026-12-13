#!/usr/bin/env python3
"""Deraya-blueprint upgrade transform (2026-12-13, dev branch only).
Idempotent: pages already carrying deraya.v1.css are skipped for the
header/asset injection. Prices come ONLY from assets/data/programs.json
(confirmed prices; null = «استفسر عن السعر», 0 = مجانًا). No invented
claims/stats/payment methods. WhatsApp official number only."""
import glob, json, os, re, sys
from urllib.parse import quote

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
os.chdir(ROOT)
WA = "966577480348"
progs = {p["slug"]: p for p in json.load(open("assets/data/programs.json"))["programs"]}

CHEV = ('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
        'stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
        '<path d="M6 9l6 6 6-6"/></svg>')
SEARCH_SVG = ('<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
              'stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/>'
              '<path d="M20 20l-3.6-3.6"/></svg>')
BURGER_SVG = ('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
              'stroke-width="2.2" stroke-linecap="round" aria-hidden="true">'
              '<path d="M4 7h16M4 12h16M4 17h16"/></svg>')

# unified 24px line icons (stroke=currentColor)
def ico(paths):
    return ('<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
            'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
            + paths + '</svg>')
ICONS = {
    "cert": ico('<circle cx="12" cy="9" r="6"/><path d="M8.5 14L7 21l5-2.6L17 21l-1.5-7"/><path d="M9.5 9l2 2 3.5-3.5"/>'),
    "target": ico('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/>'),
    "path": ico('<path d="M4 20L10 12l4 3 6-9"/><path d="M15 6h5v5"/><circle cx="4" cy="20" r="1.4" fill="currentColor"/>'),
    "grad": ico('<path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11.5V16c0 1.7 2.7 3 6 3s6-1.3 6-3v-4.5"/><path d="M22 9v5"/>'),
    "brief": ico('<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M3 13h18"/>'),
    "shield": ico('<path d="M12 3l7 3v5c0 4.6-3 8.4-7 10-4-1.6-7-5.4-7-10V6z"/><path d="M9 12l2 2 4-4"/>'),
    "users": ico('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.4 3.4-5 6.5-5s5.7 1.6 6.5 5"/><path d="M16 5.2a3.5 3.5 0 0 1 0 5.9M18.5 15.4c1.6.7 2.7 2.2 3.1 4.6"/>'),
    "scale": ico('<path d="M12 4v16M6 20h12"/><path d="M12 6L6 6l-2.5 6a3.6 3.6 0 0 0 5 0zM12 6l6 0 2.5 6a3.6 3.6 0 0 1-5 0z"/>'),
    "book": ico('<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V4a2 2 0 0 0-2-2H6.5A2.5 2.5 0 0 0 4 4.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>'),
}
TRACK_ICON = {"business": "brief", "cert": "cert", "edu": "users", "law": "scale", "masar": "path",
              "governance": "shield", "projects": "target", "hr": "users"}

def fmt(v):
    return f"{v:,} ر.س"

def wa_link(text):
    return f"https://wa.me/{WA}?text=" + quote(text)

def header(pfx, active):
    def on(key):
        return " on" if active == key else ""
    return f'''<nav class="nav" aria-label="التنقل الرئيسي">
  <div class="nitem has-sub"><button class="nlink{on('programs')}" type="button" aria-expanded="false" aria-haspopup="true">البرامج {CHEV}</button>
    <div class="sub"><a href="{pfx}programs.html">جميع البرامج</a><a href="{pfx}certificates.html">الشهادات المهنية</a><a href="{pfx}live.html">البث المباشر</a><a href="{pfx}self-study.html">الدراسة الذاتية</a><a href="{pfx}shop.html">المتجر</a></div></div>
  <div class="nitem has-sub"><button class="nlink{on('postgrad')}" type="button" aria-expanded="false" aria-haspopup="true">الدراسات العليا {CHEV}</button>
    <div class="sub"><a href="{pfx}postgraduate.html">الدراسات العليا المهنية</a><a href="{pfx}p/mba.html">ماجستير إدارة الأعمال MBA</a><a href="{pfx}postgraduate.html">الدكتوراه المهنية DBA</a></div></div>
  <div class="nitem"><a class="nlink{on('corporate')}" href="{pfx}corporate.html">مسار للشركات</a></div>
  <div class="nitem"><a class="nlink{on('blog')}" href="{pfx}blog.html">المدونة</a></div>
  <div class="nitem has-sub"><button class="nlink{on('about')}" type="button" aria-expanded="false" aria-haspopup="true">عن مسار {CHEV}</button>
    <div class="sub"><a href="{pfx}about.html">من نحن</a><a href="{pfx}accreditations.html">الاعتمادات</a><a href="{pfx}trainers.html">المدربون</a><a href="{pfx}reviews.html">آراء المتدربين</a><a href="{pfx}verify.html">التحقق من الشهادات</a><a href="{pfx}faq.html">الأسئلة الشائعة</a><a href="{pfx}contact.html">تواصل معنا</a></div></div>
</nav>
  <button class="sopen" type="button" aria-label="بحث في الموقع">{SEARCH_SVG}<span class="sopen-t">ابحث</span><kbd>Ctrl K</kbd></button><a class="cartb" href="{pfx}cart.html" aria-label="سلة المشتريات">السلة <i style="display:none">0</i></a><a class="tlogin" href="https://masar-academy.org/account-login/">دخول المتدربين</a><a class="cta" href="{pfx}programs.html">تصفح البرامج</a>
  <button class="burger" aria-label="القائمة">{BURGER_SVG}</button>'''

ACTIVE = {}
for f in ["programs.html", "certificates.html", "live.html", "self-study.html", "shop.html",
          "pricing.html", "cart.html", "checkout.html", "register.html"]:
    ACTIVE[f] = "programs"
ACTIVE["postgraduate.html"] = "postgrad"
ACTIVE["corporate.html"] = ACTIVE["for-companies.html"] = "corporate"
ACTIVE["blog.html"] = "blog"
for f in ["about.html", "accreditations.html", "trainers.html", "reviews.html", "verify.html",
          "faq.html", "contact.html"]:
    ACTIVE[f] = "about"

HDR_PAT = re.compile(r'<nav class="nav">.*?</nav>\s*<button class="sopen".*?</button>'
                     r'<a class="btn s cartb" href="([^"]*)".*?</a><a class="cta".*?</a>\s*'
                     r'<button class="burger"[^>]*>.*?</button>', re.S)

files = sorted(glob.glob("*.html") + glob.glob("p/*.html"))
changed = []
for f in files:
    s = open(f, encoding="utf-8").read()
    if "deraya.v1.css" in s:
        continue
    pfx = "../" if f.startswith("p/") else ""
    active = ACTIVE.get(os.path.basename(f), "programs" if f.startswith("p/") else "")
    if f == "p/mba.html":
        active = "postgrad"
    s2, n = HDR_PAT.subn(lambda m: header(pfx, active), s, count=1)
    assert n == 1, f"header not matched: {f}"
    s = s2.replace(f'href="{pfx}assets/masar.v44.css">',
                   f'href="{pfx}assets/masar.v44.css"><link rel="stylesheet" href="{pfx}assets/deraya.v1.css">', 1)
    s = s.replace(f'<script src="{pfx}assets/motion.v21.js" defer></script>',
                  f'<script src="{pfx}assets/motion.v21.js" defer></script>\n<script src="{pfx}assets/deraya.v1.js" defer></script>', 1)
    assert "deraya.v1.css" in s and "deraya.v1.js" in s, f
    open(f, "w", encoding="utf-8").write(s)
    changed.append(f)
print(f"header+assets: {len(changed)} pages")

# ---------- primitive glyphs -> unified SVG icons ----------
glyph_map = {"&#9678;": ICONS["cert"], "&#9672;": ICONS["target"], "&#9671;": ICONS["path"]}
for f in ["index.html", "about.html"]:
    s = open(f, encoding="utf-8").read()
    for g, svg in glyph_map.items():
        s = s.replace(g, svg)
    open(f, "w", encoding="utf-8").write(s)
print("glyphs replaced")

# ---------- index hero: 2 CTAs, most-searched links, geometric art, bento ----------
s = open("index.html", encoding="utf-8").read()
if "heroart" not in s:
    # max 2 CTAs: keep programs + WhatsApp, drop the middle consultation button
    s = re.sub(r'<a class="btn s" href="contact\.html">احجز استشارة</a>', "", s, count=1)
    # most-searched tags as real links
    tags = "".join(f'<a href="p/{slug}.html">{label}</a>' for slug, label in
                   [("mba", "MBA"), ("pmp", "PMP"), ("grcp", "GRCP"), ("rmp", "RMP"), ("aphri", "aPHRi")])
    s = re.sub(r'<div class="hchips">.*?</div>',
               f'<div class="hchips"><span class="hchips-l">الأكثر بحثًا:</span>{tags}</div>', s, count=1)
    # geometric visual side: ascending-path triangle composition + 2 floating cards
    art = '''<div class="pathwrap heroart"><svg class="hart" viewBox="0 0 520 440" fill="none" aria-hidden="true">
<defs><linearGradient id="hg1" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#0F2A55"/><stop offset=".55" stop-color="#1D4E89"/><stop offset="1" stop-color="#2E6FB7"/></linearGradient>
<linearGradient id="hg2" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#2BE08C"/><stop offset="1" stop-color="#7CF2B8"/></linearGradient></defs>
<circle cx="260" cy="215" r="185" stroke="rgba(227,234,246,.16)" stroke-width="1.5"/>
<circle cx="260" cy="215" r="140" stroke="rgba(227,234,246,.10)" stroke-width="1.5"/>
<path d="M260 55 L445 375 L75 375 Z" fill="url(#hg1)" opacity=".92"/>
<path d="M260 105 L400 350 L120 350 Z" fill="none" stroke="rgba(227,234,246,.35)" stroke-width="1.5"/>
<path d="M130 345 L215 262 L272 300 L392 168" stroke="url(#hg2)" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
<circle cx="130" cy="345" r="10" fill="#fff"/><circle cx="215" cy="262" r="10" fill="#2BE08C"/>
<circle cx="272" cy="300" r="10" fill="#fff"/><circle cx="392" cy="168" r="12" fill="#2BE08C" stroke="#fff" stroke-width="3"/>
<path d="M368 150 L398 142 L394 174" stroke="#7CF2B8" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
<rect x="96" y="96" width="34" height="34" rx="9" fill="rgba(43,224,140,.25)"/>
<circle cx="440" cy="90" r="16" fill="rgba(227,234,246,.30)"/>
<path d="M60 250 a26 26 0 0 1 52 0 z" fill="rgba(43,224,140,.35)"/>
</svg><div class="hfloat fc-a"><b>شهادة إتمام</b><small>صادرة ومعتمدة من جامعة ويستفورد</small><span class="pill">موثّقة برقم تسلسلي</span></div><div class="hfloat fc-b"><b>محترف إدارة المشاريع PMP</b><small>1,150 ر.س — الدفعة الأولى 230 ر.س</small></div></div>'''
    s = re.sub(r'<div class="pathwrap">.*?</svg></div>', art, s, count=1, flags=re.S)
    assert "heroart" in s

    # tracks bento from programs.json sections (actual counts)
    secs = {}
    for p in progs.values():
        secs.setdefault(p["section"], []).append(p)
    def names(sec, k=5):
        return "".join(f"<span>{p['code'] or p['name']}</span>" for p in secs[sec][:k])
    bento = f'''<section class="sec lt"><div class="wrap">
 <div class="shead rv"><div><span class="kick">مسارات البرامج</span><h2>اختر مسارك… وابدأ</h2></div>
 <a class="more" href="programs.html">جميع البرامج &#8592;</a></div>
 <div class="bento">
  <a class="bento-card featured rv" href="programs.html#sec-certificates"><span class="bento-ico">{ICONS['cert']}</span><h3>الشهادات المهنية</h3><span class="bento-count">{len(secs['certificates'])} <small>برامج</small></span><p>تأهيل احترافي لاختبارات الشهادات المهنية العالمية في إدارة المشاريع والحوكمة والموارد البشرية.</p><span class="bento-tags">{names('certificates')}</span><span class="go">تصفح الشهادات <span>&#8592;</span></span></a>
  <a class="bento-card rv" href="programs.html#sec-postgraduate"><span class="bento-ico">{ICONS['grad']}</span><h3>الدراسات العليا المهنية</h3><span class="bento-count">{len(secs['postgraduate'])} <small>برنامجان</small></span><span class="bento-tags">{names('postgraduate')}</span><span class="go">تصفح الدراسات العليا <span>&#8592;</span></span></a>
  <a class="bento-card rv" href="live.html"><span class="bento-ico">{ICONS['users']}</span><h3>البث المباشر</h3><p>جلسات مباشرة أونلاين مع مدرب، تسأل وتتفاعل أثناء الجلسة.</p><span class="go">تعرّف على البث المباشر <span>&#8592;</span></span></a>
  <a class="bento-card wide rv" href="programs.html#sec-training"><span class="bento-ico">{ICONS['book']}</span><h3>الدورات التدريبية</h3><span class="bento-count">{len(secs['training'])} <small>دورة</small></span><p>دورات تطبيقية في الإدارة والأعمال والمهارات المهنية، ببث مباشر أو دراسة ذاتية.</p><span class="bento-tags">{names('training', 6)}</span><span class="go">تصفح الدورات <span>&#8592;</span></span></a>
 </div>
</div></section>
'''
    marker = '<div class="sart s-skyline"'
    assert marker in s
    s = s.replace(marker, bento + marker, 1)
    open("index.html", "w", encoding="utf-8").write(s)
    print("index hero+bento done")

# ---------- home .prog cards: icon + mode line + price badge ----------
s = open("index.html", encoding="utf-8").read()
if "pricebadge" not in s:
    def prog_card(m):
        card, cat, slug = m.group(0), m.group(1), m.group(2)
        p = progs.get(slug)
        if not p:
            return card
        icon = f'<span class="cardico">{ICONS[TRACK_ICON.get(cat, "path")]}</span>'
        card = card.replace('<div class="bd">', icon + '</div><div class="bd">', 1) \
            if False else card
        # icon goes inside the navy head (.im)
        card = re.sub(r'(<div class="im[^"]*"><b>[^<]*</b>)', r'\1' + icon, card, count=1)
        price = p["modes"]["live"]["priceSar"]
        badge = (f'<span class="pricebadge">{fmt(price)}</span>' if price
                 else '<span class="pricebadge ask">استفسر عن السعر</span>' if price is None
                 else '<span class="pricebadge">مجانًا</span>')
        extra = f'<span class="pmode-line">بث مباشر أو دراسة ذاتية</span>{badge}'
        card = card.replace('<span class="go">', extra + '<span class="go">', 1)
        return card
    s = re.sub(r'<a class="prog rv" data-cat="([^"]+)" data-slug="([^"]+)"[^>]*>.*?</a>',
               prog_card, s, flags=re.S)
    open("index.html", "w", encoding="utf-8").write(s)
    print("home prog cards done")

# ---------- programs.html pcards: icon, price badge, single CTA ----------
s = open("programs.html", encoding="utf-8").read()
if "pricebadge" not in s:
    def pcard(m):
        card = m.group(0)
        slug = re.search(r'data-slug="([^"]+)"', card).group(1)
        track = re.search(r'data-track="([^"]+)"', card).group(1)
        p = progs[slug]
        icon = f'<span class="cardico">{ICONS[TRACK_ICON.get(track, "path")]}</span>'
        card = card.replace('<i class="art"></i>', '<i class="art"></i>' + icon, 1)
        price = p["modes"]["live"]["priceSar"]
        badge = (f'<span class="pricebadge">{fmt(price)}</span>' if price
                 else '<span class="pricebadge ask">استفسر عن السعر</span>' if price is None
                 else '<span class="pricebadge">مجانًا</span>')
        card = card.replace('<div class="pmode">', badge + '<div class="pmode">', 1)
        if price:
            cta = f'<div class="preg"><a class="btn p" href="pricing.html?p={slug}">سجّل الآن &#8592;</a></div>'
        elif price == 0:
            cta = f'<div class="preg"><a class="btn p" href="pricing.html?p={slug}">سجّل مجانًا &#8592;</a></div>'
        else:
            txt = f"السلام عليكم، أرغب في الاستفسار عن سعر برنامج {p['name']} في أكاديمية مسار."
            cta = (f'<div class="preg"><a class="btn p" href="{wa_link(txt)}" target="_blank" '
                   f'rel="noopener">استفسر عن السعر عبر واتساب &#8592;</a></div>')
        card = re.sub(r'<div class="preg">.*?</div>', cta, card, count=1, flags=re.S)
        return card
    s = re.sub(r'<article class="pcard".*?</article>', pcard, s, flags=re.S)
    open("programs.html", "w", encoding="utf-8").write(s)
    print("programs pcards done")

# ---------- program pages p/*.html: tabs + sticky toggle card ----------
TAB_DEFS = [("overview", "نظرة عامة"), ("audience", "لمن البرنامج"),
            ("curriculum", "المحاور"), ("modes", "طريقتا الدراسة"),
            ("certificate", "الشهادة"), ("faq", "الأسئلة الشائعة")]
for f in sorted(glob.glob("p/*.html")):
    slug = os.path.basename(f)[:-5]
    p = progs[slug]
    s = open(f, encoding="utf-8").read()
    if 'data-pb' in s:
        continue
    # add ids to existing sections only (no invented content)
    s = re.sub(r'<h2([^>]*)>محاور البرنامج</h2>', r'<h2\1 id="curriculum">محاور البرنامج</h2>', s, count=1)
    s = re.sub(r'<h2([^>]*)>الشهادة</h2>', r'<h2\1 id="certificate">الشهادة</h2>', s, count=1)
    tabs = "".join(f'<a href="#{i}">{label}</a>' for i, label in TAB_DEFS if f'id="{i}"' in s)
    s = re.sub(r'<nav class="tabs"[^>]*><div class="wrap">.*?</div></nav>',
               f'<nav class="tabs" aria-label="أقسام البرنامج"><div class="wrap">{tabs}</div></nav>',
               s, count=1, flags=re.S)

    live, self_ = p["modes"]["live"], p["modes"]["self"]
    priced = live["priceSar"] not in (None, 0)
    free = live["priceSar"] == 0
    if not free:
        def mode_href(mode):
            if priced:
                return f"../register.html?p={slug}" + ("&mode=self" if mode == "self" else "")
            mode_ar = "البث المباشر مع مدرب" if mode == "live" else "الدراسة الذاتية المسجّلة"
            return wa_link(f"السلام عليكم، أرغب في الاستفسار عن سعر برنامج {p['name']} "
                           f"({mode_ar}) في أكاديمية مسار.")
        attrs = (f'data-pb data-live-price="{live["priceSar"] if priced else ""}" '
                 f'data-self-price="{self_["priceSar"] if priced else ""}" '
                 f'data-live-first="{live["firstPaymentSar"] or ""}" data-live-rest="{live["remainingSar"] or ""}" '
                 f'data-self-first="{self_["firstPaymentSar"] or ""}" data-self-rest="{self_["remainingSar"] or ""}" '
                 f'data-live-href="{mode_href("live")}" data-self-href="{mode_href("self")}"')
        s = s.replace('<div class="pricebox">', f'<div class="pricebox" {attrs}>', 1)
        toggle = ('<div class="mode-toggle" role="group" aria-label="طريقة الدراسة">'
                  '<button type="button" data-mode="live" aria-pressed="true">مباشر مع مدرب</button>'
                  '<button type="button" data-mode="self" aria-pressed="false">مسجّل — دراسة ذاتية</button></div>')
        # insert toggle right after the price headline <b ...>...</b>
        s = re.sub(r'(<div class="pricebox"[^>]*><span class="k">[^<]*</span><b[^>]*>[^<]*</b>)',
                   lambda m: m.group(1).replace('<b data-price-live>', '<b data-pb-price>')  # no data-price-live: program.v1.js TBD text must not overwrite
                   + toggle, s, count=1)
        # wire split + CTA for JS updates
        s = s.replace('<b data-first-live>', '<b data-pb-first data-first-live>', 1)
        s = s.replace('<b data-remaining-live>', '<b data-pb-rest data-remaining-live>', 1)
        s = re.sub(r'(<a class="btn p" href=")([^"]*)(")', r'\1\2" data-pb-cta', s, count=1)
        if not priced:
            # unpriced headline reads «استفسر عن السعر» (badge wording), split stays hidden
            s = s.replace('<b data-pb-price>يحدد قبل الدفع</b>', '<b data-pb-price>استفسر عن السعر</b>', 1)
    open(f, "w", encoding="utf-8").write(s)
print("program pages done")
print("ALL OK")
