#!/usr/bin/env bash
set -euo pipefail

# Test that the R2 upload path writes to the REAL bucket (#449).
#
# Wrangler v4's `r2 object put` writes to local Miniflare storage unless
# --remote is passed, so an upload without it exits 0 and changes nothing. A
# fake wrangler stands in for the CLI: it stores objects only when called with
# --remote (like the real bucket) and otherwise to a "local" store that the
# test never reads. Pinned here:
#   1. upload-region.sh lands every package file in the remote store;
#   2. r2-put.sh fails when the object read back differs from the local file;
#   3. upload-region.sh fails before any put when the package is incomplete;
#   4. a put that never reached the remote store (no --remote) is caught.
#
# Usage: ./test-r2-upload.sh

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/remote" "$WORK/local" "$WORK/pkg"

cat > "$WORK/wrangler" <<'FAKE'
#!/usr/bin/env bash
# fake wrangler: r2 object put|get <bucket/key> [--remote] --file <path> ...
set -euo pipefail
verb="$3"; target="$4"; shift 4
remote=0; file=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --remote) remote=1; shift ;;
    --file) file="$2"; shift 2 ;;
    *) shift ;;
  esac
done
store="$FAKE_ROOT/local"
[[ $remote -eq 1 ]] && store="$FAKE_ROOT/remote"
key="$(printf '%s' "$target" | tr '/' '_')"
echo "$verb remote=$remote $target" >> "$FAKE_ROOT/calls.log"
case "$verb" in
  put) cp "$file" "$store/$key" ;;
  get)
    [[ -f "$store/$key" ]] || { echo "no such object" >&2; exit 1; }
    cp "$store/$key" "$file"
    ;;
esac
FAKE
chmod +x "$WORK/wrangler"
export FAKE_ROOT="$WORK" WRANGLER="$WORK/wrangler"

for f in zz.pmtiles zz.valhalla.tar.gz zz.flood.geojson zz.geocode.sqlite zz.fuel.json manifest.json; do
  printf 'content of %s\n' "$f" > "$WORK/pkg/$f"
done

# 1. Every package file reaches the remote store, and no call omits --remote.
PACKAGE_DIR="$WORK/pkg" "$SCRIPT_DIR/upload-region.sh" zz > /dev/null
for f in zz.pmtiles zz.valhalla.tar.gz zz.flood.geojson zz.geocode.sqlite zz.fuel.json manifest.json; do
  [[ -f "$WORK/remote/bugrout-tiles_zz_$f" ]] || fail "$f never reached the remote store"
done
if grep -q 'remote=0' "$WORK/calls.log"; then
  fail "a wrangler call ran without --remote: $(grep 'remote=0' "$WORK/calls.log" | head -1)"
fi
[[ -z "$(ls -A "$WORK/local")" ]] || fail "something was written to local storage"

# 2. A read-back that differs from the local file fails the upload.
cat > "$WORK/wrangler-corrupt" <<'FAKE'
#!/usr/bin/env bash
if [[ "$3" == "get" ]]; then
  while [[ $# -gt 0 ]]; do [[ "$1" == "--file" ]] && printf 'stale\n' > "$2"; shift; done
  exit 0
fi
exec "$FAKE_ROOT/wrangler" "$@"
FAKE
chmod +x "$WORK/wrangler-corrupt"
if WRANGLER="$WORK/wrangler-corrupt" "$SCRIPT_DIR/r2-put.sh" bugrout-tiles/zz/manifest.json "$WORK/pkg/manifest.json" > /dev/null 2>&1; then
  fail "r2-put.sh accepted an object whose MD5 differs from the local file"
fi

# 3. An incomplete package fails before anything is put.
: > "$WORK/calls.log"
rm "$WORK/pkg/zz.valhalla.tar.gz"
if PACKAGE_DIR="$WORK/pkg" "$SCRIPT_DIR/upload-region.sh" zz > /dev/null 2>&1; then
  fail "upload-region.sh accepted a package with no routing archive"
fi
[[ ! -s "$WORK/calls.log" ]] || fail "a put ran before the package was checked"

# 4. A put that lands in local storage only (the v4 default) is caught.
cat > "$WORK/wrangler-local" <<'FAKE'
#!/usr/bin/env bash
# Only the put loses --remote; the read-back still asks the real bucket.
args=(); for a in "$@"; do [[ "$a" == "--remote" && "$3" == "put" ]] || args+=("$a"); done
exec "$FAKE_ROOT/wrangler" "${args[@]}"
FAKE
chmod +x "$WORK/wrangler-local"
rm -f "$WORK"/remote/*
if WRANGLER="$WORK/wrangler-local" "$SCRIPT_DIR/r2-put.sh" bugrout-tiles/zz/manifest.json "$WORK/pkg/manifest.json" > /dev/null 2>&1; then
  fail "r2-put.sh passed although nothing reached the remote store"
fi

echo "PASS: R2 uploads go to the remote bucket and are verified"
