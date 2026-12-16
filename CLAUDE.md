# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with
code in this repository.

## Project Overview

BugRout is a survival-focused mobile navigation app for emergency evacuation
scenarios. It optimizes for mission completion (safe arrival at destination)
rather than speed, using predictive congestion modeling (designed for; not yet
applied to routes, #195) and full offline capability. See `spec.md` for the full
product specification.

## Monorepo Structure

**The server side moved out.** On 2026-11-15 the Cloudflare Workers, the Fly.io
services, `packages/worker-utils`, their deploy workflows and the eight endpoint
security suites went to
[AFixt/bugrout-server](https://github.com/AFixt/bugrout-server), with their git
history. This repository is the app, the shared types, the ELF model, the data
pipeline and the release tooling. Nothing here serves HTTP. The app is designed
to route offline, but until in-process routing ships (#385, #146 and #388)
**shipped builds still route through the Fly Valhalla service**
(`EXPO_PUBLIC_VALHALLA_URL` in `apps/mobile/eas.json`), which now lives in the
server repository. Issue numbers in that repository's docs refer back to issues
here.

pnpm workspaces + Turborepo. Workspace roots:

- **`apps/mobile/`** — React Native (Expo SDK 54, New Architecture) app with
  Expo Router
- **`packages/shared/`** — Shared TypeScript types (route, threat, resource,
  scenario, geo)
- **`packages/elf-model/`** — ELF weight table training pipeline
- **`security/`** — security regression tests and scanner wrappers; a workspace
  only so `turbo run lint` reaches it (#306). Root `scripts/` and root `*.mjs`
  are linted by `pnpm run lint:root`. `pnpm run typecheck:root` type-checks
  `security/` and `scripts/` with `tsc -b`, both with Node types. The second
  project that checked Workers source with Workers types went to the server
  repository with those tests
- **`data-pipeline/`** — Shell scripts for OSM → Valhalla tiles and PMTiles
  builds

## Commands

```bash
# Install all dependencies (also installs Husky git hooks)
pnpm install

# Everyday quality gate: format check + lint + typecheck + knip + tests +
# markdownlint
pnpm run check

# Full gate: check + duplication, links, workflow lint, security scans,
# license compliance
pnpm run check:all

# Find unused files, exports, dependencies, and unlisted dependencies
pnpm run knip

# Lint the GitHub Actions workflows (actionlint + shellcheck on `run:` blocks)
pnpm run lint:actions

# Test the data pipeline's scripts against small fixtures (needs osmium-tool:
# brew install osmium-tool). CI runs it on PRs touching data-pipeline/
# Suites: the fuel extractor, the destination search index extractor (#208),
# the region id -> Geofabrik slug lookup that keeps pipeline ids and app ids
# the same set of things (#241), the region neighbours, the flood
# placeholder marker (#309), and the R2 upload path (#449: every put passes
# --remote and is read back).
pnpm run test:pipeline

# Lint all workspaces / autofix
pnpm run lint
pnpm run lint:fix

# Typecheck all workspaces
pnpm turbo typecheck

# Typecheck mobile app only
cd apps/mobile && npx tsc --noEmit

# Run all tests (mobile is the only workspace with a test task)
pnpm turbo test

# Start Expo dev server
cd apps/mobile && pnpm start

# Start web preview (works without native build)
cd apps/mobile && npx expo start --web

# Run a single test file
cd apps/mobile && npx jest __tests__/utils/geo.test.ts

# Build the Metro bundle for both native platforms (CI gate; no native toolchain)
pnpm run bundle:check

# Check the dependency set matches the installed Expo SDK (CI gate)
pnpm run doctor

# Run E2E tests. Requires a native build first: the app uses the managed
# workflow, so android/ and ios/ are generated, not committed.
cd apps/mobile
npx expo prebuild --platform android --no-install
pnpm run e2e:build   # gradle assembleDebug + assembleAndroidTest
pnpm run e2e:smoke   # all nine specs, against a Pixel_6_API_33 AVD


# Install scanner binaries (trufflehog, semgrep, osv-scanner, lychee)
bash scripts/bootstrap.sh
```

## Quality Tooling

- **ESLint:** single root `eslint.config.mjs` (flat config) covering every
  workspace — typescript-eslint strict type-checked, naming-convention,
  react/react-hooks/react-native-a11y (mobile), eslint-plugin-n (Node surfaces),
  security, sonarjs, import-x, jsdoc (TSDoc). All plugins are ROOT
  devDependencies (pnpm isolation) — never add ESLint deps to a workspace.
  Composition decisions: `docs/adr/0006`.
- **TypeScript:** `tsconfig.base.json` is strict + `noUncheckedIndexedAccess`
  - `exactOptionalPropertyTypes`. All workspaces extend it except `apps/mobile`
    (extends `expo/tsconfig.base`, flags repeated inline).
- **Hooks (Husky):** pre-commit = lint-staged + trufflehog; commit-msg =
  commitlint (Conventional Commits — commit messages MUST be conventional);
  pre-push = fleet secret gate (`~/.fleet-security`, push-scoped, skipped when
  absent) + `pnpm run check` + dupes/workflow-lint/secrets/licenses.
- **actionlint:** `pnpm run lint:actions` lints every workflow — syntax,
  expressions, `needs`/matrix references, runner labels, and shellcheck over
  `run:` blocks. Runs on any PR touching `.github/workflows/**`
  (`workflow-lint.yml`). It does **not** validate third-party action _inputs_,
  so it cannot catch a missing required `with:` key — that class is what left
  the container/IaC check red across five merges until #111 fixed it. Nor does
  it enforce SHA-pinned `uses:`; the Semgrep rule
  `github-actions-mutable-action-tag` covers that, and the two together are the
  workflow gate.
- **Knip:** `knip.jsonc` — unused files, exports, exported types, dependencies,
  and unlisted dependencies/binaries, across every workspace. Runs inside
  `pnpm run check` (~1s) and in `ci.yml`. **The gate is zero findings.** It is
  the only check here that reads the whole module graph, so it catches what
  ESLint cannot see from inside one file: an export nothing imports, a file
  nothing reaches, a package in `package.json` nothing requires. Exemptions are
  per-name with a written reason in `knip.jsonc`; never silence an issue type.
  Dynamic `require(variableSpecifier)` in `platform/` is invisible to it by
  design — those packages are listed under `ignoreDependencies`.
- **Grandfathered violations** live in `docs/tech-debt.md` with file-level
  eslint-disables; new code gets no exemptions. Adaptation decisions from the
  org tooling baseline (issue #1) are ADRs in `docs/adr/`.
- CI (`.github/workflows/ci.yml`) is a safety net re-running the same gates;
  `security.yml` (Semgrep, OSV-Scanner) and `docs.yml` (lychee) run on every
  pull request and push.

## Technical Stack

- **Framework:** React Native (Expo managed workflow, SDK 54)
- **Routing:** Expo Router (file-based, `app/` directory)
- **Routing Engine:** Valhalla via local HTTP server on localhost:8002 (Approach
  B), with native C++ Turbo Module as preferred alternative (Approach A)
- **Map Rendering:** MapLibre GL with Protomaps .pmtiles
- **State Management:** Zustand (stores in `apps/mobile/stores/`)
- **Local Storage:** SQLite via expo-sqlite (schema in
  `apps/mobile/db/schema.ts`)
- **Backend:** Cloudflare Workers + R2, Fly.io + Redis — in
  [AFixt/bugrout-server](https://github.com/AFixt/bugrout-server), not here
- **CI/CD:** GitHub Actions → EAS Build (mobile), Wrangler for the R2 region
  uploads (`data-pipeline.yml`). Service deploys are the server repository's

## Key Architecture Concepts

- **Offline-first:** App must be fully functional with zero connectivity after
  tile download. Every service has an offline fallback or cached mode.
- **Evacuation Load Factor (ELF):** Per-road-segment multiplier (1.0–10.0) meant
  to be baked into Valhalla routing tiles at build time. Defined in
  `packages/elf-model/`. Higher ELF = more congestion expected = route would
  avoid that segment. **Not yet applied (#195):** `bake-elf-weights.sh` writes
  the weight table but copies the tiles unchanged, and nothing reads the table,
  so every route today is plain fastest-path.
- **Threat avoidance:** Active fire and flood polygons are converted to Valhalla
  `exclude_polygons` to route around danger zones. Weather polygons (tornado,
  hurricane, ice storm, anything NWS reports that is not fire- or flood-worded)
  are deliberately **not** excluded — they are only warned about in the route
  preview (pinned by `ThreatAvoidance.test.ts`). Logic in
  `services/routing/ThreatAvoidance.ts`.
- **Three-tap navigation:** Launch → "Bug Out" FAB → Select destination →
  Confirm route. The primary UX flow must never exceed 3 taps.
- **Platform wrappers:** All native modules are imported via `platform/`
  directory, which provides mock fallbacks for web preview and Expo Go. Metro
  config (`metro.config.js`) aliases native-only modules to empty on web.

## Mobile App Layout

Screens (`app/` directory — Expo Router file-based routing):

- `app/(tabs)/index.tsx` — Main map screen with MapLibre, Bug Out FAB, threat
  overlays, resource markers, scenario quick-chips, stale tile warnings
- `app/(tabs)/scenarios.tsx` — Saved evacuation scenarios (max 3), links to
  editor
- `app/(tabs)/settings.tsx` — Settings menu (offline maps, contacts, voice,
  battery, legal)
- `app/navigation/[routeId].tsx` — Active turn-by-turn navigation with voice,
  deviation detection, emergency SMS, advisory badge, battery warning
- `app/route-preview/index.tsx` — Route confirmation: distance, ETA, threat
  warnings, resource stops, Go/Back buttons
- `app/destination/index.tsx` — Destination picker: search of the downloaded
  regions' indexes with a "Search online" (Nominatim) action, Nominatim when
  they have no match, scenario quick-select, recent destinations
- `app/downloads/index.tsx` — Offline tile download manager with progress bars,
  storage info, stale warnings
- `app/scenarios/edit.tsx` — Scenario editor (name, destination, fuel/water stop
  preferences)
- `app/contacts/index.tsx` — Emergency contacts manager (up to 5 contacts)
- `app/saved-destinations/index.tsx` — Saved destinations set up ahead of time
  in Settings (up to 10; name + address or pin), listed first in the picker
- `app/onboarding/index.tsx` — First-launch disclaimer with privacy policy and
  ToS links
- `app/legal/privacy.tsx` — Bundled privacy policy (accessible offline)
- `app/legal/terms.tsx` — Bundled terms of service (accessible offline)

Key service modules (`services/` directory):

- `valhalla/ValhallaModule.ts` — Valhalla native bridge (Approach B: HTTP,
  fallback: mock route)
- `navigation/NavigationController.ts` — Orchestrates GPS → maneuver → voice →
  deviation → crowd signal
- `tiles/TileManager.ts` — Resumable tile downloads via expo-file-system, SQLite
  tracking
- `geocoding/Geocoder.ts` — Destination search: the downloaded regions' own
  search indexes first (`geocoding/OnDeviceSearch.ts`, SQLite FTS5, #208), then
  Nominatim only when no region matches
- `routing/RouteEngine.ts` — Smart routing: threat avoidance + resource
  waypoints + deviation detection
- `routing/ThreatAvoidance.ts` — Point-in-polygon tests, Valhalla
  exclude_polygons conversion
- `routing/WaypointInsertion.ts` — Corridor search for fuel/water stops, rank by
  detour distance
- `threats/{NWS,FEMA,USFS}Service.ts` — Threat data fetching and caching
- `threats/ThreatSync.ts` — TTL-based refresh pipeline for all threat sources
- `threats/ThreatFreshness.ts` — Saves each source's last successful fetch time
  (SQLite `preferences`); the route preview warns when cached threat data is
  older than its refresh interval
- `resources/{NREL,USGS,Shelter}Service.ts` — Resource data fetching with real
  API integration
- `resources/ResourceSync.ts` — TTL-based resource refresh pipeline
- `location/LocationTracker.ts` — GPS tracking with expo-location, foreground +
  background modes
- `crowd/CrowdSignal.ts` — Anonymous telemetry with rotating 24hr device token,
  battery-aware
- `alerts/AlertParser.ts` — Route-threat intersection alerting
- `map/StyleBuilder.ts` — MapLibre dark style generation for offline PMTiles
- `AppBootstrap.ts` — Full initialization sequence on app launch
- `SettingsPersistence.ts` — Auto-persist Zustand settings to SQLite
- `CrashReporting.ts` — Sentry integration with privacy-preserving config

Database (`db/` directory):

- `database.ts` — SQLite init with WAL mode via expo-sqlite (mock fallback on
  web). Reads `PRAGMA integrity_check`; a failed check, or a corruption error
  that stops the open, is reported and shown to the user once
  (`services/DatabaseIntegrity.ts`). Neither deletes the file (#309): a file
  that cannot be read is left on disk and the session runs on an in-memory
  database
- `schema.ts` — 9 tables: regions, destinations, threats, resources, scenarios,
  saved destinations, contacts, preferences, downloads
- `queries/` — Type-safe query functions for each table
- `migrations.ts` — Idempotent data fixes run after the schema on every start
  (the schema is `CREATE TABLE IF NOT EXISTS`, so it never changes old rows)

## UX Constraints

- Minimum 44pt touch targets (defined in `constants/theme.ts` as `touchTarget`)
- High contrast dark theme only — stress-state design for scared/sleep-deprived
  users
- Online/offline status indicator visible at all times
- "Advisory Only" badge visible during navigation
- Legal disclaimers on first launch with links to bundled privacy policy and ToS
  (`constants/legal.ts`)
- No dark patterns, no upsells during navigation
- Battery warning banner during navigation when < 20%
- Crowd signal auto-disables when battery < 20%
- Demo location (Settings, for App Review; #205) replaces GPS with a simulated
  position in Baltimore that drives each trip's route
  (`services/location/DemoLocation.ts`). It is never persisted, and the map and
  navigation screens show a DEMO badge while it is on. The App Review notes that
  explain it live in
  `apps/mobile/fastlane/metadata/review_information/notes.txt`

## Key Integration Flows

1. **Bootstrap**: Sentry init → SQLite init → load settings → load scenarios →
   check tiles → init Valhalla → load cached data → start settings persistence →
   check onboarding
2. **3-tap navigation**: FAB → Destination (scenarios/search/recents) → Route &
   Go → Route Preview → Go → NavigationController starts
3. **2-tap scenario**: Scenario chip on map → auto-calculate with preferences →
   Route Preview → Go
4. **NavigationController**: GPS tracking → maneuver advance → voice TTS →
   deviation detection → crowd signal → battery-aware GPS frequency. Holds the
   screen awake (`platform/keepAwake`) from start until stop or arrival
5. **Data sync** (`useDataSync`): Triggers on connectivity change, region
   change, or app foreground. TTL-based refresh for threats and resources.
6. **Smart routing**: `calculateSmartRoute()` — two-pass: base route with threat
   avoidance → find resource waypoints along corridor → recalculate with
   waypoints

## Store listing

`apps/mobile/fastlane/metadata/` must claim only what the build does (Guideline
2.3.1). `docs/store-listing.md` maps each claim to its evidence and each removed
claim to the issue that reinstates it. Update it with any change that adds or
breaks a listed feature, and re-check it before every submission.

## Data Sources (all free/open for MVP)

OSM + Valhalla (road network), NWS api.weather.gov (weather alerts), FEMA NFHL
(flood zones — **not live**: the app never downloads the region's flood GeoJSON,
and region packages ship an empty one marked `"bugrout:placeholder": true` by
`data-pipeline/fema/flood-file.sh`, so the map says "Flood data unavailable
offline" (#309)), USFS/NIFC (fire perimeters, from the WFIGS current-perimeters
layer (#356) — the older NIFC layer was withdrawn and answered 400), OSM
`amenity=fuel` (fuel stations: packaged with each region by
`data-pipeline/osm/extract-fuel.sh`, refreshed online through Overpass; NREL
adds EV/alternative fuels only when a key is set), USGS NWIS (water sources),
FEMA ESF6-SS open shelters, synced from the Red Cross (shelters; source and
terms in `services/resources/ShelterService.ts`).

## Reviewing PRs

Whenever I ask to review a PR (pull request), use the `pr-review` skill.

## Issues a PR lands only part of

When a PR satisfies some of an issue's acceptance items but not all, it says
`Part of #n` (never `Closes`, and never "does not close #n" — GitHub auto-closes
on the negated keyword too). **When it merges, edit the issue's body**, not just
its comments: add a short "Landed / Still left" section at the top naming the PR
and listing what remains, and strike or tick the acceptance items it satisfied.
The original report can stay below it.

A body that still describes fixed behaviour costs more to re-triage than it
costs to update once. Sweeps that worked from issue bodies alone have nearly
re-written code that was already correct, and an issue's comment thread is not
authoritative either — a triage comment on #189 called landed work untouched
(#250). Before working an open issue, read its comments **and the code**; an
open issue is not evidence that nothing landed.

`.github/PULL_REQUEST_TEMPLATE.md` carries the checklist item.

## CI policy: no scheduled GitHub Actions

**No GitHub Actions workflow in this repository may use a `schedule:` (cron)
trigger, and no scheduled workflow that has been removed may be added back.**
This is a standing constraint, not a default to be traded away for convenience.

A timer-triggered check reports a problem hours or days after it entered the
codebase, attributes it to no one, and gets ignored. The same check run against
a pull request blocks the defect at the point of introduction.

### Rules

- No `on: schedule:` and no `- cron:` in any file under `.github/workflows/`.
- No `.github/dependabot.yml` — Dependabot is a scheduled updater and is covered
  by this policy. GitHub **security alerts** are event-driven notifications, not
  scheduled jobs, and remain enabled.
- Every check a scheduled job would have performed runs as a step in the
  pull-request pipeline instead:
  - Dependency vulnerability and freshness checks (`pnpm audit --prod`,
    OSV-Scanner) run on `pull_request`.
  - Static analysis (Semgrep) runs on `pull_request`.
  - Link checking, docs linting, and content checks run on `pull_request`,
    path-filtered to the files that can break them.
  - SBOM generation runs in the release/publish pipeline — an SBOM is a build
    output, not a periodic report.
  - DAST scans (ZAP and equivalents) run against the PR preview environment or
    as a post-deploy gate, not against a static URL on a timer. There is no DAST
    workflow here any more — `dast.yml` moved to the server repository with the
    worker it scans.
  - End-to-end suites run on `pull_request` and on merge to the default branch —
    never nightly. `e2e.yml` has one job and runs the whole suite in it; there
    is no separate full-matrix run, and the "smoke" in the script and job names
    is historical, from when it ran a single spec.
- `workflow_dispatch` is allowed. A manual, on-demand run is not a scheduled
  run.
- Event-driven triggers (`push`, `pull_request`, `release`,
  `repository_dispatch`, `workflow_call`) are allowed and preferred.
- Genuinely periodic _product_ work — batch jobs, data pipelines, report
  generation — does not belong in GitHub Actions at all. Run it on real
  infrastructure with its own scheduler, alerting, and retries.

### If you think you need an exception

You do not add the cron. Raise it with the repository owner first.
