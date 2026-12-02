#!/usr/bin/env bash
set -euo pipefail

# Make sure a region package has a flood GeoJSON, and say whether it is real.
#
# No region package carries FEMA NFHL data yet: extract-flood-zones.sh is not
# wired into build-region.sh. The package still ships a flood file, so it is
# written as an empty collection MARKED `"bugrout:placeholder": true` (#309).
# In an evacuation app an unmarked empty flood layer is indistinguishable from
# "no flood risk here"; the marker lets the app say flood data is unavailable.
#
# An existing file is left alone. It counts as a placeholder when it carries
# the marker or has no features: packages built before the marker shipped the
# same empty collection without it, and a statewide NFHL extract is never
# empty.
#
# Prints "true" when the file is a placeholder, "false" when it holds data.
#
# Usage: ./flood-file.sh <path-to-region.flood.geojson>

FLOOD_FILE="${1:?Usage: flood-file.sh <path-to-region.flood.geojson>}"

if [[ ! -f "$FLOOD_FILE" ]]; then
  echo '{"type":"FeatureCollection","bugrout:placeholder":true,"features":[]}' > "$FLOOD_FILE"
  echo "  Created placeholder flood GeoJSON, marked as one (no FEMA NFHL data)" >&2
  echo "  To get real data: download from https://msc.fema.gov/portal/advanceSearch" >&2
fi

python3 - "$FLOOD_FILE" <<'PY'
import json, sys

with open(sys.argv[1]) as f:
    collection = json.load(f)
placeholder = (
    collection.get("bugrout:placeholder") is True
    or len(collection.get("features", [])) == 0
)
print("true" if placeholder else "false")
PY
