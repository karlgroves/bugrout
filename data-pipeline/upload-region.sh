#!/usr/bin/env bash
set -euo pipefail

# Publish an already-built regional package to Cloudflare R2 (#449).
#
# Does not build anything: it uploads what build-region.sh left in
# output/<region-id>/package, so republishing keeps the package's MD5s.
# Each object is written with --remote and read back (see r2-put.sh).
#
# Usage: ./upload-region.sh <region-id>
# Env:   WRANGLER  wrangler binary to call (default: wrangler)

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REGION_ID="${1:?Usage: $0 <region-id>}"
WRANGLER="${WRANGLER:-wrangler}"
export WRANGLER

PACKAGE_DIR="${PACKAGE_DIR:-$SCRIPT_DIR/output/$REGION_ID/package}"
BUCKET="bugrout-tiles"

echo "=== Uploading to Cloudflare R2 ==="

if ! command -v "$WRANGLER" &> /dev/null; then
  echo "Error: wrangler CLI not found. Install with: npm install -g wrangler"
  exit 1
fi

# Fail before the first put, not after half the package is published.
for f in "${REGION_ID}.pmtiles" "${REGION_ID}.valhalla.tar.gz" "${REGION_ID}.flood.geojson" \
  "${REGION_ID}.geocode.sqlite" "manifest.json"; do
  if [[ ! -f "$PACKAGE_DIR/$f" ]]; then
    echo "Error: $PACKAGE_DIR/$f not found. Build the package first (build-region.sh $REGION_ID)."
    exit 1
  fi
done

put() { "$SCRIPT_DIR/r2-put.sh" "$BUCKET/${REGION_ID}/$1" "$PACKAGE_DIR/$1" "${2:-}"; }

echo "  Uploading PMTiles..."
put "${REGION_ID}.pmtiles" "application/octet-stream"

echo "  Uploading Valhalla tiles..."
put "${REGION_ID}.valhalla.tar.gz" "application/gzip"

echo "  Uploading flood zones..."
put "${REGION_ID}.flood.geojson" "application/geo+json"

echo "  Uploading search index..."
put "${REGION_ID}.geocode.sqlite" "application/vnd.sqlite3"

echo "  Uploading resource data..."
for f in "${REGION_ID}.fuel.json" "${REGION_ID}.water.rdb" "elf-weights.json"; do
  if [[ -f "$PACKAGE_DIR/$f" ]]; then
    put "$f"
  fi
done

# The manifest goes last: the app reads it to find the files above.
echo "  Uploading manifest..."
put "manifest.json" "application/json"

echo "  Upload complete."
