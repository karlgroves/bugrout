#!/usr/bin/env bash
set -euo pipefail

# Put one file into the R2 bucket and prove it arrived (#449).
#
# Wrangler v4 made `r2 object put` write to LOCAL (Miniflare) storage unless
# --remote is passed, so a bare put exits 0 and leaves the real bucket
# untouched. Every R2 call here therefore passes --remote, and the object is
# read back from the bucket and its MD5 compared with the local file, so an
# upload that changed nothing fails loudly instead of reporting success.
#
# Usage: ./r2-put.sh <bucket/key> <file> [content-type]
# Env:   WRANGLER  wrangler binary to call (default: wrangler); tests point it
#                  at a fake.

TARGET="${1:?Usage: $0 <bucket/key> <file> [content-type]}"
FILE="${2:?Usage: $0 <bucket/key> <file> [content-type]}"
CONTENT_TYPE="${3:-}"
WRANGLER="${WRANGLER:-wrangler}"

if [[ ! -f "$FILE" ]]; then
  echo "Error: $FILE not found" >&2
  exit 1
fi

md5_of() {
  python3 -c "
import hashlib, sys
h = hashlib.md5()
with open(sys.argv[1], 'rb') as f:
    for chunk in iter(lambda: f.read(1 << 20), b''):
        h.update(chunk)
print(h.hexdigest())
" "$1"
}

put_args=(r2 object put "$TARGET" --remote --file "$FILE")
if [[ -n "$CONTENT_TYPE" ]]; then
  put_args+=(--content-type "$CONTENT_TYPE")
fi
"$WRANGLER" "${put_args[@]}"

CHECK_DIR="$(mktemp -d)"
trap 'rm -rf "$CHECK_DIR"' EXIT
"$WRANGLER" r2 object get "$TARGET" --remote --file "$CHECK_DIR/readback" >/dev/null

if [[ ! -f "$CHECK_DIR/readback" ]]; then
  echo "Error: $TARGET could not be read back from R2 after upload" >&2
  exit 1
fi
LOCAL_MD5="$(md5_of "$FILE")"
REMOTE_MD5="$(md5_of "$CHECK_DIR/readback")"
if [[ "$LOCAL_MD5" != "$REMOTE_MD5" ]]; then
  echo "Error: $TARGET in R2 has MD5 $REMOTE_MD5, expected $LOCAL_MD5" >&2
  exit 1
fi
echo "    verified $TARGET (md5 $LOCAL_MD5)"
