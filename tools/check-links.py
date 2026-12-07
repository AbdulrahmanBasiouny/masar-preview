#!/usr/bin/env python3
"""Check every internal link and asset path in the site.

    python3 tools/check-links.py

Walks every .html file, collects href/src attributes, skips external URLs,
mailto:, tel:, data: and pure fragments, and reports any target that does not
exist on disk. Exits 1 when something is missing.
"""
import os
import re
import sys
import urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SKIP_DIRS = {'.git', 'tools', '.bak-lt'}
ATTR = re.compile(r'(?:href|src)\s*=\s*"([^"]+)"', re.I)
EXTERNAL = ('http://', 'https://', '//', 'mailto:', 'tel:', 'data:', 'javascript:', '#')


def pages():
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for f in sorted(filenames):
            if f.endswith('.html'):
                yield os.path.join(dirpath, f)


def main():
    missing = {}
    checked = 0
    for page in sorted(pages()):
        rel_page = os.path.relpath(page, ROOT)
        html = open(page, encoding='utf-8', errors='replace').read()
        for raw in ATTR.findall(html):
            url = raw.strip()
            if not url or url.lower().startswith(EXTERNAL):
                continue
            url = urllib.parse.urlsplit(url).path
            if not url:
                continue
            target = os.path.normpath(os.path.join(os.path.dirname(page), urllib.parse.unquote(url)))
            checked += 1
            if os.path.isdir(target):
                target = os.path.join(target, 'index.html')
            if os.path.exists(target):
                continue
            alt = target + '.html'
            if not os.path.splitext(target)[1] and os.path.exists(alt):
                continue
            missing.setdefault(os.path.relpath(target, ROOT), []).append(rel_page)

    print('checked %d internal references across %d pages' % (checked, sum(1 for _ in pages())))
    if not missing:
        print('no broken internal links')
        return 0
    print('\n%d missing target(s):' % len(missing))
    for target, refs in sorted(missing.items()):
        print('  %s  <- referenced by %s' % (target, ', '.join(refs[:4]) + (' …' if len(refs) > 4 else '')))
    return 1


if __name__ == '__main__':
    sys.exit(main())
