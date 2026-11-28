# BugRout — Backlog plan

As of 2026-11-28. Tier 6. Tracker: GitHub karlgroves/bugrout (server side: AFixt/bugrout-server).
Sources read: 46 open issues, 0 open PRs, memory `backlog/github/karlgroves__bugrout.md`
(incl. the 2026-11-15 server-split section), the last comment on all 46 issues and the
closing keywords of 14 merged PRs (read-only `gh`), local `origin/main`@e297faf (2026-11-22),
README, package.json scripts, `osv-scanner.toml`, `pnpm-lock.yaml`.
Not checked: `pnpm run check` today; the live tile manifest; Fly and Cloudflare state; device
behaviour. Refs were not fetched; memory warns the main checkout can lag origin, so re-read
`origin/main` before each item. `gh issue list -R AFixt/bugrout-server` returned no issues.

## Goal

The app routes offline in-process on iOS and Android, and builds stop using the hosted
Valhalla service (#145, #146, #388). Open app-side defects, a11y announcement bugs and
dated security gates are closed. Server-side issues move to AFixt/bugrout-server.

## Definition of Done

- [ ] #378 closed before 2026-12-05: `pnpm run security:osv` exits 0 on `main` after that date
      is simulated (no ignore expires inside 30 days without a recorded decision).
- [ ] #389 closed: no picomatch 2.3.2 in `pnpm-lock.yaml`; `pnpm run security:osv` exits 0.
- [ ] #386 closed: both CI-only checks have a local script and the workflow calls it.
- [ ] #380, #381, #383 closed: every imperative announcement goes through `utils/announce.ts`;
      a test enforces it (per #383's recommendation).
- [ ] #382 closed: the stacked-notice layout is rendered on the iOS Simulator with VoiceOver
      and the result recorded in the issue.
- [ ] #346, #347, #348 closed with tests that fail before the fix.
- [ ] #336, #305, #285, #307, #308, #309 closed: residual criteria met or recorded as done.
- [ ] #208 closed: on-device per-region FTS geocoding, Nominatim as fallback only (decision 2026-11-06).
- [ ] #145 closed: Android in-process routing proven on an emulator, like the iOS half (#385).
- [ ] #146 done by Karl: `valhallaSize` > 0 for `md` in the live manifest.
- [ ] #388 closed: `eas.json` profiles use the in-process approach; no `bugrout-valhalla.fly.dev`.
- [ ] #193 closed after Karl's #142 airplane-mode drill on a real iPhone.
- [ ] Server-side issues transferred or closed per Decisions 1-2.
- [ ] `pnpm run check` (full local gate, as pre-push runs it) exits 0 on every PR branch.
- [ ] Every merged PR has a `/pr-review` verdict recorded at its head SHA.

Nothing outside this list is required for Done.

## Current state

- measured: `main` is the only long-lived branch (issue comments). PRs target `main`, so
  "Closes #N" fires on merge.
- measured: PR #387 (2026-11-22) moved all server code to AFixt/bugrout-server. The
  server-side issues stayed here. Karl decided to kill hosted Valhalla (memory 2026-11-15).
- measured: PR #385 landed in-process routing on the iOS Simulator ("Part of #145").
  Android is not done. `eas.json` still points every profile at the Fly service (#388).
- measured: four OSV ignores (stream-json x3, katex) expire 2026-12-05 in `osv-scanner.toml`
  (#378). That is 7 days away.
- measured: picomatch 2.3.2 is in `pnpm-lock.yaml` (#389).
- measured: many issues have merged "Part of" PRs: #336 (#356), #305 (#328), #307 (#332,
  9 of 16 points), #308 (#333), #309 (#334), #285 (#365), #208 (#362), #383 (#384).
- measured: #349's fix merged (PR #354), and its workflow file moved out in #387.
- measured: an untracked, gitignored file `cloudflare_token` (53 bytes, 2026-04-12) sits in
  the checkout root. It is not in git. Do not read, move or delete it; Karl decides.
- measured: ~40 local branches; most map to merged PRs. `feature/a11y-gate-in-check-all` has
  no upstream.

## Finish first: existing work

- No open PRs.
WIP rule: no new item starts while more than 2 PRs are open.

## Work items (in order)

### Milestone 1 — dated security gates (do first, deadline 2026-12-05)

| Ref | Done when | Verify | Size | Depends on |
|---|---|---|---|---|
| #378 OSV ignores | each of the 4 ids has a re-verified exposure argument and a new date, or a bounded override | `pnpm run security:osv` | S | Decision 3 |
| #389 picomatch 2.3.2 | lockfile clean | `pnpm why picomatch`; `pnpm run security:osv`; `pnpm test` | S | none |
| #386 CI-only checks | local scripts exist; workflow calls them | run each script; `pnpm run lint:actions` | S | none |

### Milestone 2 — app defects and residuals

| Ref | Done when | Verify | Size | Depends on |
|---|---|---|---|---|
| #381 StaleThreatNotice announce | it announces through `utils/announce.ts` | unit test | S | none |
| #383 remaining unqueued announcers + enforcement test | 0 direct `announceForAccessibility` calls outside `announce.ts` | the new test | S | #381 |
| #380 reroute `unavoidedThreats` | navigation screen shows and announces it | component test | S | #383 |
| #382 stacked notices | Simulator render + VoiceOver pass recorded | iOS Simulator screenshots in the issue | S | #380, #381 |
| #348 GPS error state mid-trip | failed restart shows "Location unavailable" | unit test | S | none |
| #347 start/restart races | `stop()` during `startTracking` leaves clean state | race unit test | M | #348 |
| #346 out-and-back resume | reproduce first; fix only if it reproduces | unit test on a spur fixture | M | none |
| #336 residual | WFIGS feed measured against #328's bounds; result in the issue | `pnpm run threats:check` | S | none |
| #305, #309, #285 residuals | each issue's remaining box is ticked or shown done on `main` | issue checklist vs `origin/main` | S each | none |
| #307, #308 app-side points | the remaining app-side points land; server points move (Decision 1) | `pnpm test`; security tests | M each | Decision 1 |
| #208 on-device FTS geocoding | per-region FTS index queried first; Nominatim only on miss | unit + pipeline test (`pnpm run test:pipeline`) | L, split: pipeline index, then app query | none |

### Milestone 3 — offline routing

| Ref | Done when | Verify | Size | Depends on |
|---|---|---|---|---|
| #145 Android in-process routing | an emulator route returns with no network | Android emulator in airplane mode | L, split: build, bridge, proof | none |
| #146 publish Maryland tarball | live manifest `md.valhallaSize` > 0 | `curl` the manifest | S (Karl) | none |
| #388 flip `eas.json` | all profiles use in-process routing | `grep -c fly.dev apps/mobile/eas.json` = 0 | S | #145, #146 |
| #142 real-iPhone drill, then #193 | airplane-mode journey recorded; #193 closed | Karl's checklist in #142 | S (Karl) | #388 |

## Close or defer (not in this plan)

- Close #349: fixed by PR #354 (44f4e88); the workflow now lives in AFixt/bugrout-server.
- Transfer to AFixt/bugrout-server (Decision 1): #343 (route-tracker limiter), #293
  (tile-server auth), #157 (deploy secrets), #144 (worker deploys).
- Close as obsolete once Karl destroys hosted Valhalla (Decision 2): #289 (public Valhalla),
  #266 (R0 graph out of image), #267 (R1 US South graph), #269 (exclude-polygon timing).
- Defer #310: summary tracker; it closes when its children close.
- Defer #153 (JSI Turbo Module): owner called it "a result, not a blocker" (2026-11-07).
- Defer #195 (ELF in routing): waits on ADR 0009 and a routing graph (decision 2026-11-05).
- Defer #196 (multi-state coverage): in-repo part landed (#280); rest waits on #147/#268.
- Defer #203 (fuel range warning): in-repo done (#253); closes after a fuel-bearing publish
  and #142 (decision 2026-11-06).
- Defer #241 (pipeline region ids): in-repo done (#247); needs an owner pipeline build.
- Defer #353 (MD5 in manifest): needs an owner republish of region packages.
- Defer #147 (more regions) and #268 (neighbour downloads): owner builds and publishes L2.
- Defer #151 (tile refresh): ADR 0010 runs it in the server-side builder; it may move with
  Decision 1.
- Defer #149, #150, #143 (store and production keys), #249 (hosted privacy page): owner-only.
- Defer #252 (`diag/e2e-screenshots`): only a remote branch delete is left; Karl's action.

## Decisions needed from Karl

1. Transfer #343, #293, #157, #144 (and the server halves of #307/#308) to
   AFixt/bugrout-server? Recommended: yes; it matches your 2026-11-15 split. Blocks: closing
   them here.
2. Close #289, #266, #267, #269 as obsolete after you destroy `bugrout-valhalla` on Fly?
   Recommended: yes, after #388 ships. Blocks: those four closes.
3. #378: re-date the stream-json and katex ignores after re-verifying exposure, or accept a
   red gate? Recommended: re-date 90 days, as you did for deepmerge. Blocks: Milestone 1.
   Deadline 2026-12-05.
4. `cloudflare_token` in the checkout root: keep it? Recommended: move it to your secret
   store and delete the file yourself. Blocks: nothing.

## Guardrails against drift

- New issues filed after 2026-11-28 do not enter this plan unless they block a Done line.
  They go to the tracker, not here.
- No refactors, upgrades or "while I'm here" changes beyond the listed items.
- Each PR maps to one listed item and says "Closes #N" or "Part of #N".
- Change this plan only by editing it with a dated Change log line stating why.
- Stop condition: when every Done line is checked, stop and report. Do not keep polishing.
- After a "Part of #N" PR merges, update the issue body's "Landed / Still left" section
  (CLAUDE.md; authorized 2026-11-06).
- No server code in this repo. Server work goes to AFixt/bugrout-server.
- No scheduled checks; on-demand scripts only (CLAUDE.md).
- Major-version overrides need Karl's approval (ADR 0007).
- Legal and store copy uses the owner-approved fastlane wording only (decision 2026-11-07).
- No EAS build, store submit, R2 publish or Fly change from a session.

## Risks

1. measured: #378's ignores expire 2026-12-05 and then every PR fails `security:osv`.
   Mitigation: Milestone 1 first.
2. hypothesis: Android Valhalla build is much harder than iOS (NDK, ABI matrix).
   Mitigation: split #145 Android into build, bridge and proof PRs; stop and report after build.
3. measured: parallel load pushes `pnpm run check` past 10 minutes (memory). Mitigation: run it
   in the background; diagnose timeouts as load first.
4. measured: a worktree needs the main checkout's `.husky/_` symlinked (memory). Mitigation:
   follow the memory recipe; remove the symlink before `git worktree remove`.
5. hypothesis: #346 does not reproduce. Mitigation: if a spur fixture passes, close it as not
   reproduced with the test kept.

## Change log

- 2026-11-28: Created from the backlog (46 issues, 0 PRs, no Jira).
