#!/usr/bin/env bash
set -euo pipefail

# Test that the flood file every region package ships says when it is a
# placeholder (#309).
#
# Pinned here:
#   1. with no flood file, flood-file.sh writes an empty collection carrying
#      `"bugrout:placeholder": true` and reports it as a placeholder;
#   2. an unmarked empty collection, as packages built before the marker
#      shipped, is reported as a placeholder too;
#   3. a file with real features is left untouched and reported as data.
#
# Usage: ./test-flood-file.sh

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
FLOOD="$WORK/zz.flood.geojson"

got="$(bash "$SCRIPT_DIR/flood-file.sh" "$FLOOD" 2> /dev/null)"
[[ "$got" == "true" ]] || fail "missing file: expected 'true', got '$got'"
marked="$(python3 -c 'import json,sys; c=json.load(open(sys.argv[1])); print(c.get("bugrout:placeholder") is True and c["features"] == [])' "$FLOOD")"
[[ "$marked" == "True" ]] || fail "missing file: written file is not a marked empty collection"

echo '{"type":"FeatureCollection","features":[]}' > "$FLOOD"
got="$(bash "$SCRIPT_DIR/flood-file.sh" "$FLOOD" 2> /dev/null)"
[[ "$got" == "true" ]] || fail "unmarked empty file: expected 'true', got '$got'"

REAL='{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"FLD_ZONE":"AE"},"geometry":{"type":"Polygon","coordinates":[[[0,0],[1,0],[1,1],[0,0]]]}}]}'
echo "$REAL" > "$FLOOD"
got="$(bash "$SCRIPT_DIR/flood-file.sh" "$FLOOD" 2> /dev/null)"
[[ "$got" == "false" ]] || fail "real data: expected 'false', got '$got'"
[[ "$(cat "$FLOOD")" == "$REAL" ]] || fail "real data: the file was modified"

echo "PASS: flood placeholder marker (flood-file.sh)"
