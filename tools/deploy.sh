#!/usr/bin/env bash
# Upload the site to the preview copy over FTP.
#
#   tools/deploy.sh            dry run: list what would be uploaded, upload nothing
#   tools/deploy.sh --apply    upload for real
#
# Reads FTP_HOST, FTP_USER, FTP_PASS and FTP_REMOTE_PATH from .env in the repo
# root (copy env.example to .env) or from the environment. Never commit .env.
#
# The FTP password is passed to curl on the command line, so it is briefly
# visible to `ps` on the machine you run this from. On a shared machine, use
# lftp with a ~/.netrc file instead (see the README).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APPLY=0
case "${1:-}" in
  --apply) APPLY=1 ;;
  ""|--dry-run) ;;
  *) echo "usage: tools/deploy.sh [--apply]" >&2; exit 2 ;;
esac

if [ -f "$ROOT/.env" ]; then set -a; . "$ROOT/.env"; set +a; fi
: "${FTP_HOST:?FTP_HOST is not set — copy env.example to .env and fill it in}"
: "${FTP_USER:?FTP_USER is not set}"
: "${FTP_PASS:?FTP_PASS is not set}"
: "${FTP_REMOTE_PATH:?FTP_REMOTE_PATH is not set (e.g. preview/masar-dev)}"

REMOTE="${FTP_REMOTE_PATH#/}"; REMOTE="${REMOTE%/}"
if [ -z "$REMOTE" ]; then
  echo "refusing to deploy: FTP_REMOTE_PATH is empty (that would write to the web root)" >&2
  exit 1
fi

echo "target: ftp://$FTP_HOST/$REMOTE/   (mode: $([ "$APPLY" = 1 ] && echo UPLOAD || echo DRY RUN))"

files=$(cd "$ROOT" && find . -type f \
  ! -path './.git/*' ! -path './tools/*' ! -path './.bak-lt/*' \
  ! -name '.env' ! -name 'env.example' ! -name '.gitignore' ! -name 'README.md' \
  ! -name '.DS_Store' | sed 's|^\./||' | sort)

count=$(printf '%s\n' "$files" | wc -l | tr -d ' ')
echo "$count files"

if [ "$APPLY" = 0 ]; then
  printf '%s\n' "$files" | sed 's/^/  would upload: /'
  echo
  echo "dry run only — nothing was uploaded. re-run with --apply to upload."
  exit 0
fi

while IFS= read -r f; do
  [ -n "$f" ] || continue
  curl --silent --show-error --fail --ftp-create-dirs \
    --user "$FTP_USER:$FTP_PASS" \
    --upload-file "$ROOT/$f" "ftp://$FTP_HOST/$REMOTE/$f"
  echo "  uploaded $f"
done <<< "$files"

echo "done: https://westford.university/$REMOTE/"
