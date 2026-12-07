#!/usr/bin/env python3
"""Local development server for the Masar preview site.

    python3 tools/serve.py                 # http://127.0.0.1:8080
    python3 tools/serve.py --port 3000
    python3 tools/serve.py --bind 0.0.0.0  # reachable from a phone on the LAN

Serves the folder that contains this tools/ directory. Sends no-cache headers so
an edit shows up on reload, and falls back to <path>.html when a request has no
extension, so both /programs and /programs.html work.

The site is served twice, at "/" and under "/preview/masar", because the
stylesheet and some pages carry absolute URLs of the form
/preview/masar/assets/... — the production path. The alias makes those resolve
locally exactly as they do on the server.
"""
import argparse
import os
import posixpath
import http.server
import urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PREFIX = '/preview/masar'


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def translate_path(self, path):
        clean = path.split('?', 1)[0].split('#', 1)[0]
        if clean == PREFIX or clean.startswith(PREFIX + '/'):
            path = clean[len(PREFIX):] or '/'
        p = super().translate_path(path)
        if os.path.exists(p):
            return p
        if not os.path.splitext(p)[1] and os.path.exists(p + '.html'):
            return p + '.html'
        return p

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, must-revalidate')
        super().end_headers()

    def log_message(self, fmt, *args):
        print('%s  %s' % (self.address_string(), fmt % args), flush=True)


def main():
    ap = argparse.ArgumentParser(description='Serve the Masar preview site locally.')
    ap.add_argument('-p', '--port', type=int, default=8080)
    ap.add_argument('-b', '--bind', default='127.0.0.1')
    ap.add_argument('-d', '--dir', default=ROOT, help='folder to serve (default: the repo root)')
    a = ap.parse_args()
    os.chdir(a.dir)
    print('Masar preview: http://%s:%d/  (root: %s)' % (a.bind, a.port, a.dir))
    print('Catalogue:     http://%s:%d/programs' % (a.bind, a.port))
    print('Production path alias: http://%s:%d%s/' % (a.bind, a.port, PREFIX))
    http.server.ThreadingHTTPServer((a.bind, a.port), Handler).serve_forever()


if __name__ == '__main__':
    main()
