# ADR 0006: ESLint composition decisions

- Status: Accepted
- Date: 2026-06-04
- Context: Issues #1 and #2 (lint stack, naming-convention)

## Decisions and rationale

1. **Hand-rolled mobile block instead of `eslint-config-expo`.** Expo's flat
   config registers its own `@typescript-eslint` plugin instance, which collides
   with `typescript-eslint`'s `strictTypeChecked` ("Cannot redefine plugin"). We
   register `eslint-plugin-expo` directly for its env-var rules and configure
   react/react-hooks/RN-a11y ourselves.
2. **No `eslint-plugin-react-refresh`.** It models Vite Fast Refresh boundaries;
   Expo Router requires export patterns that fight it.
3. **No `prettier-plugin-organize-imports`.** TS organize-imports sorting
   conflicts with the enforced `import-x/order` (groups + newlines +
   alphabetize). One owner for import order: ESLint, with autofix.
4. **`naming-convention` carve-outs** (issue #2 baseline plus): PascalCase
   functions (React components), `format: null` for destructured variables and
   object/type properties (external API payloads: Nominatim `display_name`, USFS
   `LATITUDE`, HTTP headers, MapLibre style keys).
5. **`platform/` wrappers exempt from `no-unsafe-*`/`no-require-imports`.**
   Conditional `require()` of native modules with mock fallbacks for web/Expo Go
   is the documented architecture of that directory.
6. **`security/detect-object-injection` stays a warning** (per issue #1's own
   config). Warnings remain on validated dynamic-key access, tracked in
   `docs/tech-debt.md`. Refined by decision 10: the warnings no longer pass
   unseen.
7. **ESLint 9, not 10.** `eslint-plugin-react` (≤9.7) and
   `eslint-plugin-react-native-a11y` (eslintrc-era, wrapped with
   `@eslint/compat`) don't yet support 10.
8. **Semgrep runs at pre-push/CI, not lint-staged** — per-commit latency would
   be seconds-to-minutes per file batch. **`tsc-files` is not used**: per-file
   typechecking can't honor seven different workspace tsconfigs;
   `turbo typecheck` at pre-push is correct and cached instead. Refined by
   decision 9: Turbo reaches workspaces only, so it is no longer the whole
   typecheck gate.
9. **Code outside every workspace gets its own root gate** (issue #306). Turbo
   runs a task only in a workspace, so `security/`, root `scripts/` and the root
   `*.mjs` configs were reached by no gate at all: ESLint parsed them and
   applied no rule, and `tsc` never saw them. `pnpm run lint` is now
   `lint:workspaces` plus `lint:root` (`eslint scripts "*.mjs"`), with one
   config block giving those files `js.configs.recommended`, `no-secrets` and
   the `security` rules that can fire in a local build script.
   `pnpm run typecheck` is `typecheck:workspaces` plus `typecheck:root`, a
   `tsc -b` over project references rather than a Turbo task: that program reads
   source from four other workspaces, which a per-package cache hash would not
   see change. The references also keep `@cloudflare/workers-types` in its own
   project, so its `declare const Buffer: any` cannot turn a Node API misuse in
   the security tests into `any`.
10. **Every lint script carries a `--max-warnings` ceiling** (issue #307).
    ESLint exits 0 on warnings, so with no ceiling a warn-level rule could never
    fail a gate, and the count drifted from the "~40" recorded here to 76
    unnoticed. Each workspace's `lint` script and `lint:root` now pass
    `--max-warnings` pinned at the measured count — `apps/mobile` 56, `security`
    19, root 1, the two packages 0, all of them `detect-object-injection` — so a
    new warning fails `pnpm run check`. Removing a warning means lowering that
    ceiling in the same change; raising it needs a reason in the PR.
