# Dependency upgrade policy

Dependency upgrades in this repository are **deliberate, batched,
human-initiated pull requests**. There is no automated updater.

`.github/dependabot.yml` was removed under the no-scheduled-Actions policy in
[`CLAUDE.md`](../CLAUDE.md) — Dependabot is a scheduled updater, and a weekly PR
stream is exactly the timer-triggered, attributable-to-nobody automation that
policy exists to eliminate. GitHub **security alerts** (Dependabot _alerts_, not
Dependabot _PRs_) are event-driven notifications and remain enabled.

This document exists because that config carried a great deal of hard-won
knowledge in its `ignore:` list — every entry traceable to a specific PR that
went green while being broken. Deleting the file without recording it would
invite someone to walk into the same traps. See also
[ADR 0007](adr/0007-dependency-update-policy.md).

## The core problem

**CI cannot detect an Expo SDK / native ABI mismatch.** Expo unimodules declare
`peerDependencies: { "expo": "*" }`, so the package manager stays silent, and
format / lint / typecheck / Jest only ever read JavaScript source. A PR that
swaps in a module compiled against a different SDK runtime goes green and fails
**on device**.

This is not hypothetical. PRs #19, #20, #22 and #25 all looked merge-ready:

| PR  | Change                         | CI       | Reality                               |
| --- | ------------------------------ | -------- | ------------------------------------- |
| #19 | `expo-network` 8.0.8 → 56.0.5  | ✅ green | SDK 56 module in an SDK 54 app        |
| #20 | `expo-sqlite` 16.0.10 → 56.0.5 | ✅ green | takes out the whole persistence layer |
| #22 | `expo-haptics` 15.0.8 → 56.0.3 | ✅ green | ditto                                 |
| #25 | `react-native` 0.81.5 → 0.86.0 | ❌ red   | caught **by luck**                    |

PR #25 failed only because RN 0.86 happened to remove
`StyleSheet.absoluteFillObject`, which this codebase uses in two files. A
coincidence, not a safety net.

Boot validation now exists — the Detox smoke suite in
`.github/workflows/e2e.yml` launches the app on an emulator — but it is not yet
a required check (issue #30), so the constraints below still stand on their own.

## Packages that must not be upgraded in isolation

### The Expo / React Native stack

**Do not bump individually:** `expo`, `expo-*`, `@expo/*`, `react-native`,
`react-native-*`, `@react-native/*`, `@react-native-community/*`, `react`,
`react-dom`, `react-test-renderer`, `@types/react`, `@types/react-dom`,
`jest-expo`, `@maplibre/maplibre-react-native`.

Every unimodule's native side is compiled against one SDK's runtime, and the
pinned set lives in `expo/bundledNativeModules.json`. React Native is also still
`0.x`, so a five-release jump (0.81 → 0.86) registers as a **minor** bump and
would land in a grouped update.

Upgrade the whole set together with `npx expo install --fix`, in a dedicated
SDK-upgrade PR validated against a real device build.

### `jest` — no major

Jest's major is dictated by `jest-expo`, which is SDK-locked. `jest-expo`
depends on the Jest 29 packages directly (`@jest/globals`, `jest-snapshot`,
`babel-jest`, `jest-environment-jsdom`, all `^29.2.1`), so a Jest 30 runner
calls into APIs the installed `jest-mock` does not have and every suite dies at
load with:

```text
this._moduleMocker.clearMocksOnScope is not a function
```

PR #34 hit exactly this: 14 suites, 102 tests, 0 running. `jest-expo` 55.x still
pins `^29.2.1`, so the SDK 54 → 55 upgrade does not unblock it — it needs
upstream Expo to migrate `jest-expo` to Jest 30 first. Patch and minor Jest
updates are fine.

### `typescript` — no major, no minor

The Expo SDK pins TypeScript too: SDK 54 expects `~5.9.2`, so expo-doctor's
"packages match versions required by installed Expo SDK" check fails on anything
at or above 5.10. PR #32 (6.0.3) passed lint, typecheck, test and bundle after
two tsconfig `types` additions, and still could not clear that gate without
adding `typescript` to `expo.install.exclude` — permanently silencing SDK drift
detection for the compiler in exchange for an early major with no benefit.

`~5.9.2` allows patch only. TypeScript rides along with the SDK upgrade via
`npx expo install --fix`.

### `@types/node` — no major

Its major tracks the Node major, and Node 22 is pinned in two places here:
`.nvmrc` and `engines` (`>=22.0.0`). It was three — route-tracker's Dockerfile
(`node:22-slim`) is the third, and it moved to AFixt/bugrout-server on
2026-11-15, so the two repositories can now drift apart on the Node major. Types
ahead of the runtime are **invisible to CI** — `@types/node` 26 declares
`node:ffi` and `node:quic`, both of which throw `ERR_UNKNOWN_BUILTIN_MODULE` on
Node 22. Importing one would typecheck, lint, pass CI, and crash in production
(PR #60).

22.x updates are fine. When the repo moves to a newer Node, `@types/node` moves
in that same PR, where runtime and types change together.

### Unbounded `pnpm` overrides

PR #28 was a near-miss of the same shape: an unbounded override resolved `uuid`
to a version that breaks `require('uuid')` in the Expo iOS prebuild path. It
passed `pnpm audit` and the full check suite, and was caught only by
hand-reading the lockfile. Bound every override to a range.

It had already happened again, silently, and stayed that way until #126 swept
the file. Three of the 23 overrides had no upper bound, and one of them had
drifted across a major exactly as #28 predicted:

```json
"@tootallnate/once@2.0.0": ">=2.0.1"
```

`http-proxy-agent@5.0.0` declares `"@tootallnate/once": "2"`. The unbounded
replacement resolved it to **3.0.1** — a different major than its only consumer
asks for. Bounding it to `>=2.0.1 <3` moved it back to 2.0.1, which is both
inside the consumer's range and still patched: GHSA-vpq2-c234-7xj6 has separate
fix lines per major, at 2.0.1 and 3.0.1.

The uncomfortable part is that this path is not obscure. `jsdom` — the Jest
environment — loads `http-proxy-agent` eagerly, which pulls `@tootallnate/once`,
so **every one of the 34 suites loaded the wrong major on every run** and stayed
green. Loading succeeds under both, and nothing asserts on the behaviour that
differs. An exercised code path is not a tested one, and a green suite is not
evidence that a resolved version is the intended one.

The lesson is narrower than "add a bound": an unbounded override is invisible
once it drifts, because the resolved version only appears in the lockfile. Diff
the resolved versions, not just the manifest, whenever an override changes. The
sweep that bounded every one of them was #126; there are 46 now, and all 46 are
bounded.

**Bounding an override is half the check. The other half is the consumer.** A
replacement range can be perfectly bounded and still land outside what the
package that depends on it asks for — which is what #28 actually was, an
unbounded `uuid` override resolving past its consumer. Until 2026-10-11, five of
the entries here crossed an _exact_ pin:

| consumer                       | declares             | forced to |
| ------------------------------ | -------------------- | --------- |
| `miniflare@5.20260801.0-alpha` | `sharp@0.35.2`       | `0.35.4`  |
| `miniflare@5.20260801.0-alpha` | `undici@7.28.0`      | `7.29.1`  |
| `markdownlint-cli2@0.23.2`     | `smol-toml@1.7.0`    | `1.8.0`   |
| `markdownlint-cli2@0.23.2`     | `js-yaml@5.2.2`      | `5.4.2`   |
| `markdownlint-cli2@0.23.2`     | `markdown-it@14.3.0` | `14.3.2`  |

**Four cross a pin today, and none is one of the five above.** The 2026-10-11
tooling update moved both consumers onto the fixed versions themselves
(`wrangler@4.147.0` brings `miniflare@5.20261001.0-alpha`, which declares
`sharp@0.35.4` and `undici@7.29.1` exactly; `markdownlint-cli2@0.23.3` declares
`smol-toml@1.8.0`, `js-yaml@5.4.1` and `markdown-it@15.0.1`), and then new
advisories landed above three of those pins — two on the same day, and
`markdown-it`'s in October. The fourth, `semver`, was added on 2026-12-22:

| consumer                       | declares             | forced to | advisory            |
| ------------------------------ | -------------------- | --------- | ------------------- |
| `miniflare@5.20261001.0-alpha` | `sharp@0.35.4`       | `0.35.5`  | GHSA-wq5f-xc86-pv6w |
| `markdownlint-cli2@0.23.3`     | `smol-toml@1.8.0`    | `1.9.0`   | GHSA-r4xh-jqrq-34v2 |
| `markdownlint-cli2@0.23.3`     | `markdown-it@15.0.1` | `15.0.3`  | GHSA-gfr2-rv44-r23c |
| `react-native-worklets@0.5.1`  | `semver@7.7.2`       | `7.8.6`   | GHSA-rfgr-cjwv-66j6 |

All four were exercised through the live resolution path. `sharp@0.35.5` loads
from miniflare's own `node_modules` link (libvips 8.18.7) and encodes a PNG, and
`wrangler dev` serves the tile-server's `/health` with `check-headers.js`
passing. `smol-toml@1.9.0` parses a document through `markdownlint-cli2`'s link,
and `pnpm run markdownlint` passes. `markdown-it@15.0.3` resolves from
`markdownlint-cli2`'s own link and renders headings, a list and inline code, and
`pnpm run markdownlint` passes on all 25 files. Worklets uses `semver` only in
its `validate-react-native-version.js`, which under 7.8.6 still accepts React
Native 0.81.5 and rejects 0.60.0.

`markdown-it` is the one to drop first: **`markdownlint-cli2@0.24.0` declares
`markdown-it@15.0.3` itself**, so the override becomes redundant the moment that
release is installable. It was published 2026-10-21 and `minimumReleaseAge` is
10080 minutes, so it matures on **2026-10-28**; bump the devDependency then and
delete the `markdown-it@>=15 <15.0.3` entry. The override exists only because
three advisories (two at 7.5) sat open against 15.0.1 and 15.0.3 had itself only
just matured. Re-read these consumers' declared versions whenever `wrangler` or
`markdownlint-cli2` moves. The rest of this section records how the original
five were checked while they crossed.

`undici` and `zod` moved on 2026-10-24 by raising the bound on an override that
already existed, which is the cheap case: `undici@<6.28.1` became `<6.29.1` and
`undici@>=7 <7.29.1` became `>=7 <7.30.1`, closing GHSA-xjj6-f33q-929c,
GHSA-4qv8-2p9j-2685 and GHSA-f72v-6w45-q472. `zod` is a new entry,
`zod@>=4 <4.6.6` → `>=4.6.6 <5`, closing GHSA-mrhx-c7xc-m3w5 against the two
copies `eslint-plugin-react-hooks` and `knip` pull in. All three fixed versions
had matured: undici 6.29.1 and 7.30.1 on 2026-10-15, zod 4.6.6 on 2026-10-11.

`fast-uri` was held back until it matured, deliberately. Four advisories
(GHSA-333x-w4r6-6crp, GHSA-w74x-v6f9-j3xg, GHSA-wjr9-j795-jxcr,
GHSA-xhq7-xmqj-769h — two Low, two Moderate) stood against 4.2.1 and are fixed
in 4.2.3, but 4.2.3 was published 2026-10-19 and the quarantine refused it:

```text
ERR_PNPM_NO_MATURE_MATCHING_VERSION  Version 4.2.3 (released 4 days ago) of
fast-uri does not meet the minimumReleaseAge constraint
```

`--minimum-release-age 0` would have taken it at once. It was not worth it: the
only consumer is `ajv@8`, reached through `detox`, `@commitlint/cli` and
`expo-dev-client` (development builds only), so trading a supply-chain control
for two Low and two Moderate findings was the wrong side of that bargain when
waiting cost two days. It matured on 2026-10-26, and the override then moved
from `fast-uri@<4.1.4` to `fast-uri@<4.2.3` → `>=4.2.3 <5`, closing all four.

All five were exercised rather than argued. `sharp` is a native package, so the
check is that it loads through the live resolution path — `wrangler` →
`miniflare` → `sharp@0.35.4`, libvips 8.18.6, API responding — and not merely
that the lockfile records the version. `undici` is checked the same way: with
the live `miniflare` directory linked to `undici@7.29.1`, `wrangler dev` serves
the tile-server's `/health` and `check-headers.js` passes against it. The
`undici@>=7` override crossed this pin before it was recorded here — at 7.29.0,
also above the declared 7.28.0 — which is the drift this section warns about.
The three `markdownlint-cli2` pins are exercised by `pnpm run markdownlint`,
which passes, and by loading `js-yaml` and `markdown-it` through
`markdownlint-cli2`'s own `node_modules` links. The other `js-yaml` entries (3.x
and 4.x) need no such note: every consumer of those majors declares a caret
range that already contains the fixed version.

Two traps when checking this by hand. A naive grep of the store finds
`wrangler@4.119.0` declaring `smol-toml@1.5.2`, which looks like a sixth
crossing — it is a **devDependency**, so it is neither installed nor affected.
And the store keeps orphaned directories from earlier installs: reading
`node_modules/.pnpm/miniflare@*` without the peer suffix finds a stale copy
still linked to the old `sharp`, while the live one carries a
`_@types+node@25.5.2` suffix. Follow the symlinks from a workspace rather than
globbing the store.

**Bound the selector too, not just the replacement.** `@xmldom/xmldom@<0.9.12`
had a perfectly bounded replacement (`>=0.9.12 <0.10`), but its _selector_ had
no floor, so it also caught `@expo/plist`'s `^0.8.8` and forced it onto 0.9 — a
breaking release line for a 0.x package. 0.9 made `DOMParser.parseFromString`
reject a missing MIME type, which `@expo/plist` never passes, so
`expo prebuild --platform ios` failed outright:

```text
TypeError: [ios.infoPlist]: withIosInfoPlistBaseMod: DOMParser.parseFromString:
the provided mimeType "undefined" is not valid.
```

Nothing in the gate runs an iOS prebuild, so it went unnoticed. The fix is one
entry per release line — `<0.8.15 → >=0.8.15 <0.9` (0.8.15 carries every 0.8
advisory fix) and `>=0.9 <0.9.12 → >=0.9.12 <0.10` for `plist`'s `^0.9.10`.
Write every selector with the same major as its replacement.

**A bounded override is not finished, it is dated.** Its upper bound records the
advisories known when it was written, and the next one lands inside it. When
that happens the entry is tightened in place rather than added to —
`js-yaml@>=3 <3.15.1` became `>=3 <3.15.2` for CVE-2026-84375, which the
previous bound predated. Adding a second entry for the same major instead would
leave two overlapping rules for one package; which of them wins has not been
tested here, and an override whose effect nobody has established is the thing
this whole section is about.

**One entry crosses a major on purpose: `glob`.** GHSA-3g3m-2fjr-6pw4 (an
aborted walk keeps reading directories) covers glob 9.0.0 through 14.0.1 with no
backport — `glob@13.0.7`, the `v13-legacy` release, is still reported affected —
so `glob@>=9 <14.0.2` → `>=14.0.2 <15` moves every 13.x copy onto 14.x, outside
the `^13.0.0` that `@expo/cli`, `@expo/config`, `@expo/config-plugins`,
`@expo/fingerprint` and `@expo/metro-config` all declare, at their latest
releases too. That is the first of five deliberate exceptions to "same major as
its replacement" above, and to ADR 0007's current-major bound, made in #302. It
is still bounded on both sides, so it cannot drift on to 15.

It was exercised, not argued, because glob 14 changed its API (minimatch 11
matchers in place of RegExps, `walk()` returning arrays). All five consumers
resolve 14.0.3 through their own links; `pnpm run doctor` passes 18/18;
`pnpm run bundle:check` exports iOS and Android; and `@expo/fingerprint`'s
`createFingerprintAsync` on `apps/mobile` returns the **same hash over the same
70 sources** under glob 13.0.6 and 14.0.3, which is the check that the
file-walking these packages do still finds the same files. Retire the entry when
an Expo SDK declares glob 14 itself.

The floor has since moved within 14.x, which crosses no major and needs no new
approval. GHSA-qxr8-q827-836c (`ignore` patterns skip the `braceExpandMax`
limit, `>=13.0.5 <14.0.6`, published 2026-12-01) covers 14.0.3 (#396), so the
entry is now `glob@>=9 <14.0.6` → `>=14.0.6 <15`, and every consumer resolves
14.0.6. glob 14.0.6 declares `minimatch@^11.0.5`, which the `minimatch` floor
below (11.0.8, #398) already satisfies, so glob's own copy stays on 11.0.9.

**A second entry crosses a major on purpose: `minimatch`.** GHSA-g3hv-75wg-m249
(globparts amplification) covers minimatch 7.0.0 up to the fix in 11.0.1 with no
9.x or 10.x backport, so `minimatch@>=7 <11.0.1` → `>=11.0.1 <12` moves every
9.x and 10.x copy onto 11.x. That is outside the range four consumers declare:
`@typescript-eslint/typescript-estree` (`^10.2.2`), `eslint-plugin-sonarjs`
(`^10.2.6`), `@expo/fingerprint` on SDK 54 (`^10.2.2`) and `@expo/cli` on SDK 54
(`^9.0.0`). The repository owner approved it on 2026-11-14 (#350) as the second
exception to ADR 0007's current-major bound. It is bounded on both sides, so it
cannot drift on to 12.

It waited for `eslint-plugin-import-x`. Until 4.18.0 the same override took
ESLint down in every workspace, because minimatch 11 removed `makeRe()` and
import-x 4.17.1 imported it by name at load; the advisory sat in
`osv-scanner.toml` as an ignore instead. 4.18.0 declares `^11.0.1` and cleared
the release-age quarantine on 2026-11-13, so the bump and the override landed
together and the ignore was deleted.

It was exercised, not argued. Every consumer resolves 11.0.3 through its own
links and no 9.x or 10.x is left in the lockfile; ESLint over the whole
repository gives identical output before and after (364 files, the same 78
messages), which covers typescript-estree, sonarjs and import-x;
`@expo/fingerprint`'s `createFingerprintAsync` on `apps/mobile` returns the
**same hash over the same 70 sources** under minimatch 10.2.6 and 11.0.3;
`@expo/cli` declares minimatch but its build never loads it; and
`pnpm run doctor` and `pnpm run bundle:check` pass. Retire the entry when
typescript-estree, eslint-plugin-sonarjs and the Expo SDK packages declare
minimatch 11 (typescript-estree's 8.72.3-alpha canary already does).

The floor has since moved within 11.x, which crosses no major and needs no new
approval. Three advisories cover 11.0.3 (#398): GHSA-cf2h-pxjq-68xw (quadratic
compile time, `>=11.0.0 <11.0.7`), GHSA-hqmv-qgp3-jx75 (the pattern cache keeps
large expansions, `>=11.0.3 <11.0.8`) and GHSA-c859-jr93-m5j4 (`escape()`
output, `>=7.4.0 <11.0.8`). 11.0.7 still carries the last two, so the entry is
now `minimatch@>=7 <11.0.8` → `>=11.0.8 <12`, and every consumer resolves
11.0.9.

It moved again for GHSA-3924-r96c-gp9w (cache-key weighting bypass, published
2026-12-04; fixed in 11.0.10, released 2026-11-30), which covers 11.0.9 (#412).
The entry is now `minimatch@>=7 <11.0.10` → `>=11.0.10 <12`, and every consumer
resolves 11.0.10.

**A third entry crosses a release line on purpose: `katex`.**
GHSA-238p-pmpm-9mq7 (inherited options treated as trusted once
`Object.prototype` is polluted) is fixed in 0.18.2 with no 0.16.x backport, so
`katex@>=0.11 <0.18.2` → `>=0.18.2 <0.19` moves the one copy in the tree from
0.16.47 to 0.18.10. That is outside the `^0.16.0` its only consumer declares —
`micromark-extension-math@3.1.0`, reached through `markdownlint`, still the
latest release — and 0.18 is a breaking line for a 0.x package. The repository
owner approved it on 2026-11-30 (#378) as the third exception to ADR 0007's
current-major bound. It is bounded on both sides, so it cannot drift on to 0.19.

It was exercised, not argued. `pnpm run markdownlint` output is byte-identical
under 0.16.47 and 0.18.10 (27 files, 0 issues); `micromark` with
`micromark-extension-math`'s `mathHtml()` still renders display and inline math
to KaTeX markup with 0.18.10 loaded through the extension's own link; and
osv-scanner then reports the katex ignore as unused, so it was deleted. The move
also swaps katex's `commander` from 8.3.0 to 15.1.0, which needs Node ≥22.12
(`engines` here is `^22.22.2 || >=24.15.0`) and is loaded only by katex's CLI,
never by `katex.js`. Retire the entry when `micromark-extension-math` declares
katex 0.18 itself, or when markdownlint stops depending on it.

**A fourth and a fifth entry cross a major on purpose: `plist` and `parse5`.**
Neither has a backport. GHSA-rwwr-mcmf-whxp covers every `plist` below 5.0.1, so
`plist@<5.0.1` → `>=5.0.1 <6` moves 3.1.1 to 5.2.2, outside the `^3.0.5` that
`simple-plist@1.3.1` declares. GHSA-wp8c-jm64-5g84 covers `parse5` 7.0.0 up to
8.1.1, so `parse5@>=7 <8.1.1` → `>=8.1.1 <9` moves 7.3.0 to 8.1.1, outside the
`^7.1.1` of `jsdom@20.0.3` and the `^7.0.0` of `@types/jsdom@20.0.1`. Both rest
on the repository owner's 2026-12-10 ruling (#412): take a fixed version even
across a major when it passes its tests. Both are bounded on both sides.

They were exercised, not argued. Both packages are ESM-only and their consumers
are CommonJS, so loading them needs a Node that can `require()` an ES module. On
Node 22.16.0 (the EAS build version) and 26.15.1, `simple-plist` writes and
reads XML and binary plists, `jsdom` parses and serializes HTML, and
`expo prebuild --platform all` completes. Jest cannot `require()` an ES module,
so `apps/mobile/jest.config.js` transforms `plist`. Retire the entries when
`simple-plist` declares plist 5 and `jest-environment-jsdom` moves to a jsdom
that declares parse5 8.

**A dead override says nothing either.** An entry whose package has left the
tree, or moved to a release line its selector does not cover, matches nothing
and stays in the diff looking like protection. `markdown-it@>=14 <14.3.1` was
one: no markdown-it 14.x was installed, only 15.0.3, which its sibling entry
covers. pnpm does not report this, so `pnpm run check` runs
`security/scripts/check-overrides.mjs`, which fails when an entry has no
installed version inside either its selector or its replacement.

## What runs in CI instead

| Check                                  | Where          | Gating                |
| -------------------------------------- | -------------- | --------------------- |
| `pnpm audit --prod --audit-level=high` | `ci.yml`       | yes                   |
| Dead `pnpm.overrides` entries          | `ci.yml`       | yes                   |
| `expo-doctor` (SDK alignment)          | `ci.yml`       | yes                   |
| `bundle:check` (Metro, iOS + Android)  | `ci.yml`       | yes                   |
| Semgrep (OWASP Top 10)                 | `security.yml` | yes — now runs on PRs |
| OSV-Scanner                            | `security.yml` | yes — now runs on PRs |
| License compliance                     | `ci.yml`       | yes                   |
| Detox smoke (does the app boot?)       | `e2e.yml`      | no — see issue #30    |
| Trivy filesystem scan                  | `security.yml` | yes                   |
| Checkov + `trivy config` (IaC)         | `security.yml` | yes                   |

`expo-doctor` and `bundle:check` are the two that specifically target the
failure class above, and both are already gating.

## GitHub Actions are pinned to commit SHAs

Every `uses:` across the eleven workflows is pinned to a full 40-character
commit SHA, with the human-readable version in a trailing comment:

```yaml
- uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
```

A tag is mutable. Whoever controls the action's repository can repoint `v7` at
any commit at any time, and every workflow here would pick it up on the next run
with no diff, no review and no notification. A SHA cannot move.

This is the same reasoning that governs everything above: the resolved artifact
is what gets reviewed, not a range that resolves to something else later.

### Updating a pinned action

There is no automated updater — that is the intended consequence, consistent
with the manual-upgrade posture the rest of this document describes. To move an
action forward:

1. Resolve the tag you want to its commit SHA:

   ```bash
   gh api repos/actions/checkout/commits/v7 --jq .sha
   ```

2. Confirm the SHA belongs to the tag you think it does, rather than trusting
   the tag alone:

   ```bash
   git ls-remote --tags https://github.com/actions/checkout | grep <sha>
   ```

3. Replace the SHA **and** the trailing version comment together. A comment that
   disagrees with its SHA is worse than no comment, because the next reader will
   believe it.

4. Read the upstream release notes for anything between the old SHA and the new
   one. Pinning does not remove the need to know what changed; it removes the
   possibility of not noticing that anything did.

Do this in one pass across all workflows rather than trickling, so the pins stay
internally consistent.

## Pinned scanner binaries

`ci.yml` installs `trufflehog` by downloading a pinned release and verifying its
SHA-256 before running it. A pinned URL on its own still trusts whatever bytes
the CDN returns; the checksum is what makes the pin mean something.

Every other release download in the workflows follows the same pattern, with a
`<TOOL>_VERSION` and `<TOOL>_SHA256` pair in the step's `env:`: OSV-Scanner,
Trivy in `security.yml`, actionlint in `workflow-lint.yml`, and Planetiler in
`data-pipeline.yml`. Tools installed through a package manager are pinned to an
exact version instead, since pipx and a global npm install have no checksum mode
here: Semgrep and Checkov (`pipx install <tool>==<version>`), wrangler in
`data-pipeline.yml` (`npm install -g wrangler@<version>`), and the EAS CLI
(`eas-version`). The wrangler pin used to be kept equal to what `pnpm-lock.yaml`
resolves; the server split on 2026-11-15 took the only workspaces that depended
on wrangler, so it is no longer in the lockfile at all and that cross-check is
gone. The global install in `data-pipeline.yml` is now the only place the
version is written, and nothing verifies it against a second source. A setup
action that installs a release names the version through its own input. The
example was `setup-flyctl` in `backend-deploy.yml`, which passes an exact
`version:` because with no `version:` the action resolves `latest` from the Fly
releases API and installs whatever comes back, inside the one job that holds
`FLY_API_TOKEN`; it downloads and extracts the release in its own JavaScript
with no hash check, so the `<TOOL>_SHA256` half of the pattern cannot be applied
to it without replacing the action. That workflow moved to AFixt/bugrout-server
on 2026-11-15, so no workflow here uses `setup-flyctl` today — the rule stays,
because the check below still enforces it if one appears.
`pnpm run security:tests` fails on a `releases/latest` URL, a
`/releases/download/` URL with no `sha256sum` check in its step, an unpinned
`pipx install` or `npm install -g`, `eas-version: latest`, or a `setup-flyctl`
step that does not name an exact `version:`. It reads whatever workflows are in
this repository, so it keeps enforcing the pattern for anything added later. It
does not recognise other install forms (`pip install`, `npm install --global`, a
download from outside GitHub releases, another setup action with no version), so
review a new tool's install step against this pattern.

Two values have to move together when bumping trufflehog:

```yaml
TRUFFLEHOG_VERSION: 3.97.4
TRUFFLEHOG_SHA256: dc24007c2f233bd61c05beabeb44aa27ea9b43288166279209abe0458c5ce76b
```

Pick the version Homebrew ships as stable rather than the newest release, so
`scripts/bootstrap.sh` and CI put the same binary on PATH. A scanner that finds
different things locally than in CI is worse than one a few days old.

To get the new checksum, download the asset and hash it — do not copy a value
from a release page you have not verified:

```bash
V=3.97.5
A="trufflehog_${V}_linux_amd64.tar.gz"
curl -sSLf -O "https://github.com/trufflesecurity/trufflehog/releases/download/v${V}/${A}"
shasum -a 256 "$A"
```

The release also publishes `trufflehog_${V}_checksums.txt` alongside a sigstore
`.sig`/`.pem` pair, so the value above can be cross-checked against a signed
manifest rather than only against your own download.

This fails closed: bump the version without the checksum and
`sha256sum --check --strict` rejects the download before the binary runs. That
is the intended behaviour — a mismatch is either a stale edit or a substituted
artifact, and neither should proceed.

Keep the pinned version in step with whatever developers run locally, so a local
`pnpm run security:secrets` and the CI step cannot disagree about which rules
exist.

## Install-time hardening

Three settings in `pnpm-workspace.yaml`, plus one in `.npmrc`, constrain what
`pnpm install` is willing to resolve in the first place. They sit upstream of
everything else in this document: a version that never gets installed does not
need to be reviewed.

| Setting                     | Where                 | Effect                                           |
| --------------------------- | --------------------- | ------------------------------------------------ |
| `minimumReleaseAge: 10080`  | `pnpm-workspace.yaml` | Refuse versions published in the last 7 days     |
| `trustPolicy: no-downgrade` | `pnpm-workspace.yaml` | A dependency cannot relax these settings         |
| `blockExoticSubdeps: true`  | `pnpm-workspace.yaml` | Sub-dependencies must come from the registry     |
| `min-release-age=7`         | `.npmrc`              | The same quarantine for a stray `npm` invocation |

`pnpm.onlyBuiltDependencies` in `package.json` is unchanged — `esbuild`,
`sharp`, `workerd` — and remains the build-script allowlist. `trustPolicy` is
the complementary control: the allowlist says which packages may run scripts,
the trust policy stops a package from changing that answer.

### These require a pnpm that understands them

`packageManager` is pinned to **pnpm 10.34.5** for this reason and no other. On
the previously pinned 10.11.0 every key above parses without complaint and does
nothing at all, which is worse than not setting them — it reads as protection in
a diff while providing none.

| Setting              | Minimum pnpm |
| -------------------- | ------------ |
| `minimumReleaseAge`  | 10.16.0      |
| `trustPolicy`        | 10.21.0      |
| `blockExoticSubdeps` | 10.26.0      |

`min-release-age` in `.npmrc` needs npm 11.10; older npm ignores it. It is set
regardless, because it costs nothing and takes effect when the toolchain catches
up.

### Effect on CI

None. `minimumReleaseAge` filters _resolution_, and
`pnpm install --frozen-lockfile` does not resolve — every version is already
pinned. Verified against a clean `node_modules`: the install succeeds and the
lockfile is byte-identical afterwards.

### When the quarantine gets in the way

Occasionally a fix you need is newer than seven days, usually the day an
advisory lands. Take it deliberately rather than by weakening the setting:

```bash
pnpm install --minimum-release-age 0
```

That is one command, in one shell, visible in the transcript — as opposed to
editing `pnpm-workspace.yaml`, which silently lowers the floor for everybody and
tends not to get put back.

### `trustPolicy` exempts ten verified false positives

`trustPolicy: no-downgrade` refuses any version with weaker trust evidence than
some earlier-published version of the same package. Ten packages in this
lockfile trip it, and all ten are false positives — checked against the registry
one at a time, not assumed.

They are not ten unrelated judgement calls. They are one defect in the check,
seen ten times. **npm provenance attaches to the release path, not to the
version.** A project whose nightlies and canaries publish from CI and whose
stable releases are cut by a human will publish an attested prerelease and then
an unattested release dated after it, every single time. `trustPolicy` compares
publish _dates_ across the whole package, so it reads that ordinary release
practice as trust going backwards. It is the entire React Native ecosystem, and
it is what this app is built on.

| package@version                   | published  | publisher            | what precedes it                                    |
| --------------------------------- | ---------- | -------------------- | --------------------------------------------------- |
| `expo@54.0.37`                    | 2026-08-17 | `alanhughes`         | SDK 58 canaries, CI-published, five days earlier    |
| `expo-constants@18.0.14`          | 2026-08-17 | `alanhughes`         | same canaries                                       |
| `expo-file-system@19.0.24`        | 2026-08-17 | `alanhughes`         | same canaries                                       |
| `expo-modules-autolinking@3.0.27` | 2026-08-17 | `alanhughes`         | same canaries                                       |
| `jest-expo@54.0.18`               | 2026-08-17 | `alanhughes`         | same canaries                                       |
| `react-native-reanimated@4.1.7`   | 2026-03-20 | `bartlomiejbloniarz` | a CI nightly from the day before                    |
| `react-native-screens@4.16.0`     | 2025-09-04 | `kligarski`          | a CI nightly from the day before                    |
| `react-native-worklets@0.5.1`     | 2025-09-09 | `tjzel`              | a CI nightly from the day before                    |
| `ua-parser-js@1.0.41`             | 2025-08-19 | `faisalman`          | the CI-published 2.x line                           |
| `undici-types@6.21.0`             | 2024-11-13 | `matteo.collina`     | 6.13.0–6.19.2 had provenance; 6.19.3 onward did not |

Every flagged version is **npm-signed**, and in every case the publisher also
published attested versions of the same package. None is a takeover.

Three of them make the pattern concrete:

- **`expo@54.0.37`** — 4 of expo's 972 published versions carry an attestation
  and every one of those four is an SDK 58 canary. The stable SDK 54 patch line
  has never had one.
- **`react-native-worklets@0.5.1`** — `0.6.0-nightly-20250908` was published
  from CI with provenance the day before, so a stable release cut by the
  package's own maintainer reads as a downgrade from a nightly.

**None of these versions is ours to move.** The five Expo packages plus
reanimated and screens are pinned by the SDK 54 set that `pnpm run doctor`
enforces, worklets 0.5.1 is what reanimated 4.1.7 requires, and `undici-types`
is transitive. So the choice is not "exempt these or upgrade them"; it is
"exempt these or make no dependency change at all".

#### How the list was produced

`pnpm` reports one violation per install, so discovering eleven this way takes
eleven installs and tells you nothing about the twelfth. Read the lockfile
against the registry instead: for each `name@version` in `pnpm-lock.yaml`, fetch
`https://registry.npmjs.org/<name>` and flag any version whose trust evidence
(attestation > npm signature > none) is weaker than that of some
earlier-published version. That is a single pass over 1081 packages, and it is
what turned "eleven so far" into **eleven of 1081**. The eleventh,
`semver@6.3.1`, left on 2026-12-22: the override moved it to 6.3.2, which
carries provenance.

#### This list goes stale silently

The entries are version-pinned, so bumping the Expo SDK invalidates five of them
and introduces five replacements — and nothing will tell you. Every other
suppression in this repository is self-policing: `osv-scanner.toml` entries have
`ignoreUntil` dates _and_ osv-scanner reports an ignore as unused once the
advisory leaves the tree, `patchedDependencies` fails the install outright with
`ERR_PNPM_UNUSED_PATCH`, and `pnpm.overrides` is policed by
`security/scripts/check-overrides.mjs` in `pnpm run check`, because pnpm itself
is silent about an override that matches nothing. `trustPolicyExclude` has none
of these — verified, an entry naming a package absent from the tree installs
silently.

So: **re-run the scan above after any upgrade that moves these packages**, and
delete the entries that no longer match. The block carries an advisory
`Review by 2026-11-11` on the same horizon as the osv ignores, because it is the
one class of suppression here that can rot without saying so.

#### The exemption is narrow, and that was verified

Each entry is an exact name at an exact version, never a package-wide
relaxation. Pointing the former semver entry at `semver@6.3.0` instead and
forcing a resolve made the install fail again on `6.3.1` — so `trustPolicy`
stays fully in force for every other package, and for every other version of
these ten.

#### Why config entries and not a per-install flag

PR #120 chose the visible-per-install form:

```bash
pnpm install --trust-policy-exclude "semver@6.3.1"
```

The reasoning was that the exemption stays attached to the install that needs
it, where a reviewer sees it. That held until the friction was measured: #126
and its three predecessors needed the flag on **eight** separate installs in a
single afternoon, because thirteen packages depended on `semver@6.3.1` and most
of them were the Babel toolchain this app is built on. The flag was not an
occasional exception, it was a precondition of every dependency change — and one
that fails closed for anyone who does not know to type it, including future
automation.

That argument only got stronger at ten packages: the command line would now
carry ten flags, and every one of them would have to be retyped on every
dependency change. A per-install flag that is always required is not more
visible than a config entry; it is just less reliable.

**Do not read the error's package as the cause.** It names whichever package
resolution reached first — `eslint-plugin-import` for the former semver case,
and `@types/node` for `undici-types`. The semver case, as it stood:

```console
$ awk '/^  [^ ]/{pkg=$0} /semver: 6\.3\.1/{print pkg}' pnpm-lock.yaml
  '@babel/core@7.29.7':
  '@babel/helper-compilation-targets@7.28.6':
  '@babel/helper-compilation-targets@7.29.7':
  '@babel/helper-create-class-features-plugin@7.28.6(@babel/core@7.29.7)':
  ... 9 more, incl. eslint-plugin-react, istanbul-lib-instrument
```

Retire an entry when npm backfills provenance onto that version, or when the
package leaves the tree. The test is concrete: delete the line, force a resolve
(any manifest change will do), and see whether it still fails.

## Known-vulnerable transitive packages

An advisory gets an ignore entry only when this repository cannot reach the fix.
That is two distinct situations, and the entry has to say which one it is,
because they retire on different signals:

1. **No fixed version is published.** Retires when upstream ships a fix.
   `braces` (GHSA-vfj7-8cjw-p6xm) and `node-forge` (GHSA-86w9-cpqp-85rv) were in
   this case, and both entries have retired: the `braces` advisory was withdrawn
   upstream, and `node-forge` shipped a fix in 1.4.1 that the
   `node-forge@<1.4.4` override now reaches inside `@expo/cli`. Their
   `pnpm.auditConfig.ignoreGhsas` entries went with them, so that list no longer
   exists; `osv-scanner.toml` records how each one left. `sprintf-js`
   (GHSA-hp3w-g68c-fv3c) is in this case too, reached through `argparse` in
   Jest's coverage config loading; it is moderate, below the `pnpm audit` gate,
   so it needs no `ignoreGhsas` entry. `deepmerge` (GHSA-gcqx-w48m-w2h4) was the
   last osv-scanner entry in this case; the advisory was withdrawn upstream on
   2026-11-16 and the entry was removed in #396. See
   [`image-size`](#image-size--how-an-unfixed-advisory-retired) below for how an
   entry in this case retires.
2. **A fixed version exists but is structurally unreachable** — pinning it
   breaks the consumer that pulls the package in, no upstream bump gets there,
   and no patch bridges the gap. Retires when the _consumer_ changes, not when
   the vulnerable package does.

**Two packages are in case 2.** `stream-json`, a devDependency of Detox, has the
evidence for all three grounds recorded in `osv-scanner.toml`. `tar` joined it
in #412, under the repository owner's 2026-12-10 ruling to try the override
first and ignore only what it measurably breaks, each with a 30-day expiry
(2027-01-09):

- **`tar` 7.5.24**: 22 advisories (21 high) fixed only in tar 8. The override
  `tar@<8.0.2` → `>=8.0.2 <9` passed `bundle:check`, `doctor` and the unit
  tests, but `expo prebuild` failed with
  `TypeError: extract needs input or file`. tar 8 removed the stream form of
  `extract()`, and `@expo/cli` 54 pipes the template tarball into that stream.
  tar is a prod dependency through `expo`, so the 21 high ids are in three lists
  that must move together: `osv-scanner.toml`, `.trivyignore` (under their CVE
  ids, with `exp:`) and `pnpm.auditConfig.ignoreGhsas`. The last one has no
  expiry field, so its 2027-01-09 date lives here, and
  `security/tests/audit-ignores.security.test.ts` fails if any of its ids lacks
  a dated entry in the other two lists, on the same date, at most 30 days out.
  **A patch was not tried.** `Unpack` is still exported and is a stream, so a
  `pnpm.patchedDependencies` shim on `@expo/cli` is the next thing to try, and
  it may meet the third ground's bar. The Expo SDK upgrade retires these ignores
  too: `@expo/cli` 55.0.5 and later have no tar dependency (55.0.0–55.0.4 still
  declare it).

`glob` 6.0.4 / 7.2.3 / 8.1.0 was in case 2 for GHSA-c6wh-w8c3-cv3g until
2026-12-22. The advisory was narrowed upstream to glob 14.0.0–14.0.5 on
2026-12-21, so those copies are no longer affected and the ignore was removed.

`katex` (GHSA-238p-pmpm-9mq7) was recorded here too, on the grounds that its
only consumer declares `^0.16.0` against a fix in 0.18.2. #378 measured the pin
instead of predicting it, found it broke nothing, and replaced the ignore with
the override described under
[Unbounded `pnpm` overrides](#unbounded-pnpm-overrides) above: a consumer's
declared range is not evidence that the pin breaks it. `minimatch`
(GHSA-g3hv-75wg-m249) was in case 2 until #350, and left the way this case says
an entry does — the consumer changed: `eslint-plugin-import-x@4.18.0` accepts
minimatch 11, so the override that used to break ESLint now holds (see
[Unbounded `pnpm` overrides](#unbounded-pnpm-overrides) above).
`decode-uri-component` was recorded there too, by PR #120, on the grounds that
`0.5.0` is ESM-only and its only consumer `query-string@7.1.3` is CommonJS. Both
of those facts hold. The conclusion did not: PR #124 closed the advisory with a
two-line `pnpm` patch that unwraps the interop, described under
[Patched transitive packages](#patched-transitive-packages).

The lesson is in the bar, not the entry. "Structurally unreachable" now requires
showing that a patch cannot bridge the gap either — the two cases above are
about fixes this repository genuinely cannot reach, and a patched dependency is
within reach.

Anything else gets a bounded `pnpm.overrides` entry instead.

### `image-size` — how an unfixed advisory retired

`image-size@1.2.1` carried two HIGH advisories — `GHSA-5p2g-fcmc-qvqq`
(CVE-2025-71329, JXL/HEIF) and `GHSA-w3rx-r6r6-pgpr` (CVE-2025-71330, ICNS),
both an infinite loop on a zero-valued size field — with no fixed version
published. They sat in case 1: ignored for `pnpm audit` and OSV-Scanner, and
passed by Trivy's `--ignore-unfixed`.

`image-size@2.0.3` shipped the fix, and the Trivy gate went red on its own the
same day, on every pull request and on `main` — which is exactly what
`--ignore-unfixed` was chosen to do.

The retirement condition written at the time was "when `image-size` publishes a
fix **and Metro takes it**". Upstream went further than that: Metro stopped
depending on `image-size` altogether and sizes images with its own
`src/lib/imageSize.js`, from 0.83.8, 0.84.5 and 0.87.1 (0.85.0–0.87.0 still
declare `^1.0.2`). But the Metro this repository bundles with cannot get there:
`@expo/metro@54.2.0` pins `metro@0.83.3` exactly, and no SDK 54 release of
`@expo/metro` pins a later one. Waiting for Expo would have meant waiting on an
SDK upgrade with the gate red.

`image-size@2.x` is not a drop-in either — it accepts only a buffer, and Metro
passes a path. But that is a gap a patch bridges, which is the lesson the case 2
note above already records. The fix is an override plus a one-line Metro patch,
described under [Patched transitive packages](#patched-transitive-packages), and
both ignores were deleted in the same change.

### Retiring an ignore

`osv-scanner` prints an `unused ignores` warning once an advisory is no longer
in the tree. That warning is the signal to delete the block — not to leave it in
place as insurance. It is how the `uuid@7.0.3` entry (`GHSA-w5hq-g745-h8pq`) was
found to be dead: the bounded `uuid@<11.1.1` override had already moved
`xcode@3.0.1` onto `uuid@11.1.1`, so the ignore was suppressing a finding that
no longer existed.

## Patched transitive packages

Two transitive packages carry patches in `patches/`, applied through
`pnpm.patchedDependencies`. Each exists to make a bounded override usable where
the fixed version is not a drop-in for the package that consumes it.

### `query-string@7.1.3`

`query-string@7.1.3` carries a two-line patch in `patches/`, applied through
`pnpm.patchedDependencies`. It exists to close `GHSA-vcc3-ghjq-m6fr` — denial of
service via exponential decoding of malformed percent-encoded input in
`decode-uri-component`.

Unlike the `image-size` advisories below, this one is **reachable in the shipped
app**. The chain is:

```text
decode-uri-component
  └── query-string@7.1.3
        ├── expo-router
        └── @react-navigation/core
```

Both use it for deep-link and route-parameter parsing, and `query-string` is
present in the production Metro bundle (verified by exporting an unminified
bundle and reading it). A crafted deep link is attacker-supplied input on a path
that ships. Measured on the unpatched tree, an 800-character malformed value
cost **8.6 seconds** of CPU in a single decode, and 2000 characters cost **over
a minute** (63–76 s across runs). Patched, that same 2000-character input costs
1–2 ms.

`security/tests/deep-link-decoding.security.test.ts` pins all of this, and both
controls below were mutation-tested against it.

#### Why a patch and not just an override

`decode-uri-component@0.5.0` is the first patched release, and every earlier
version is vulnerable (`<= 0.4.2`). The override that pins it is bounded, per
the rule above:

```json
"decode-uri-component@<0.5.0": ">=0.5.0 <1"
```

That alone is not enough. `0.5.0` is **ESM-only**, while `query-string@7.1.3` is
CommonJS and `require`s it — so the require yields the module namespace rather
than the function, and `decodeComponent is not a function` is thrown on the
first deep link. This reproduces under both Node and Metro; the bundle shows
Metro taking the `.default` branch, so the shim is load-bearing there, not only
in tests.

The floor has since moved to `0.5.1`. `GHSA-qr28-fpjm-wq7f` found that `0.5.0`
still replaces runs of percent-encoded sequences in quadratic time, so the
override now reads `"decode-uri-component@<0.5.1": ">=0.5.1 <0.6"`. `0.5.1` has
the same ESM-only shape, so the patch carries over unchanged in behaviour.

Nor can the version be lifted out of the problem. `query-string` first depends
on a patched `decode-uri-component` at `9.5.0`, but `@react-navigation/core`
(through `7.21.13`) and `expo-router@6.0.24` all pin `^7.1.3`, and the 9.x line
is itself ESM-only with a changed API. There is no upgrade path today.

So the patch does the narrowest possible thing — unwrap the interop, tolerating
both module shapes:

```js
const decodeComponentModule = require("decode-uri-component");
const decodeComponent = decodeComponentModule.default || decodeComponentModule;
```

#### Retirement

The patch comes out when `@react-navigation/core` and `expo-router` move to
`query-string@>=9.5.0`, which depends on a patched `decode-uri-component`
directly. At that point both the patch and the override can be deleted together.

This cannot rot unnoticed. The `patchedDependencies` key pins an exact version,
so if a future resolution moves `query-string` off `7.1.3` the install fails
with `ERR_PNPM_UNUSED_PATCH` rather than quietly dropping the patch — verified
by pointing the key at a version not in the tree. A stale patch is therefore a
loud error, not a silent reintroduction of the advisory.

### `metro@0.83.3`, and the CLI plugin's `metro@0.83.8`

`@expo/metro`'s Metro carries a one-line patch to `src/Assets.js`. It exists to
make the `image-size` override usable:

```json
"image-size@<2.0.3": ">=2.0.3 <3"
```

`image-size` reaches the tree only through Metro, which uses it to measure image
assets at build time. It never runs in the shipped app and never sees input from
a user, so the exposure was a hung local build on a crafted image committed to
the repository. Measured: a 16-byte ICNS buffer with a zero-length entry was
still looping in `image-size@1.2.1` when killed at 5 s; `2.0.4` rejects it
immediately.

#### Why a patch and not just an override

`image-size@2.x` sizes a buffer and nothing else. Metro's `getAssetData` passes
it a **file path** for every asset that is not inside a `.zip`, so the override
alone makes `bundle:check` fail on the first image:

```text
The "list" argument must be an instance of SharedArrayBuffer, ArrayBuffer or
ArrayBufferView.
```

Metro already reads `.zip` assets into a buffer before sizing them. The patch
does the same for every asset:

```js
const isImageInput = _fs.default.readFileSync(assetInfo.files[0]);
```

#### Two Metros, one patch

Two consumers load their own Metro. `@expo/metro@54.2.0` — what `expo export`
and the dev server run — pins `metro` and thirteen `metro-*` packages to exactly
`0.83.3`, so moving it means overriding a whole family across an exact pin; it
keeps the patch.

React Native's CLI plugin declares `metro@^0.83.1`. It used to resolve 0.83.5,
which needed a second patch (its `Assets.js` differs enough that one patch does
not apply to both). It now resolves **0.83.8**, which sizes images with its own
`src/lib/imageSize.js` and does not depend on `image-size` at all, so that copy
needs no patch (#156). Three scoped overrides hold it there:

```json
"@react-native/community-cli-plugin>metro": "0.83.8",
"@react-native/community-cli-plugin>metro-config": "0.83.8",
"@react-native/community-cli-plugin>metro-core": "0.83.8"
```

Overrides rather than a lockfile refresh, because a refresh does not move it:
`pnpm update metro --depth Infinity` kept 0.83.5 — now unpatched, so vulnerable
— and churned unrelated packages. `metro-runtime`, `metro-source-map`,
`metro-symbolicate` and `ob1` stay at 0.83.5: those are React Native's own
dependencies, and none of them loads `image-size`.

Nothing in this project builds through the CLI plugin's Metro, which is why the
risk of moving it is small (measured 2026-10-05): `@react-native-community/cli`
is not installed, so `react-native bundle` cannot reach the plugin, and running
that Metro directly with the app's `metro.config.js` fails on the `@/` path
alias, which only Expo CLI's resolver provides. Builds, the dev server and
Detox's debug builds all go through `@expo/metro`. The CLI plugin's copy still
matters for the advisory: it is installed, and it would run if the CLI were
added.

`security/tests/asset-sizing.security.test.ts` pins both copies, resolving each
the way its consumer does. For `@expo/metro`'s copy it checks the patch hash,
the `image-size` version, that a path-based asset is sized, and that the
zero-length ICNS loop is closed; dropping the patch or the override fails it
(mutation-tested when it was written). For the CLI plugin's copy it checks that
this Metro does not depend on `image-size` — so a fallback to a Metro that does,
which would be unpatched, fails — and that it gives every app image the same
dimensions as `@expo/metro`'s copy, since it is a different implementation.

#### Retirement

The patch and the `image-size` override come out together when the Expo SDK
moves to a `@expo/metro` that pins a Metro without the `image-size` dependency.
That is not simply "any newer Metro": 0.83.8, 0.84.5 and 0.87.1 dropped it, but
0.85.0–0.87.0 still declare `^1.0.2`, so check the pinned version's own
dependencies (`npm view metro@<version> dependencies`). The three CLI-plugin
overrides come out at the same time, or sooner if React Native's CLI plugin
itself requires a Metro without `image-size`. As with `query-string`, this
cannot rot quietly: `patchedDependencies` pins exact versions, so an SDK upgrade
that moves Metro off 0.83.3 fails install with `ERR_PNPM_UNUSED_PATCH` until the
patch is revisited.
