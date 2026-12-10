/**
 * Every `pnpm.auditConfig.ignoreGhsas` id must also carry a dated ignore in
 * `osv-scanner.toml` and `.trivyignore` (#412).
 *
 * `ignoreGhsas` has no expiry field, so on its own an id there suppresses
 * `pnpm audit --prod` for ever. The owner's 2026-12-10 ruling caps every
 * ignore at 30 days. This test holds the audit list to the dates the other two
 * lists carry. An id cannot stay in `ignoreGhsas` once its OSV and Trivy
 * entries are removed, and it cannot be renewed past the cap.
 *
 * Read from the repository's own files, because the thing that must go red is
 * the drift between them.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";

const repoRoot = path.resolve(import.meta.dirname, "../..");

/** Reads a file at the repository root by its literal name. */
function readRoot(name: string): string {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- `name` is a literal repository-root file at every call site
  return readFileSync(path.join(repoRoot, name), "utf8");
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_DAYS = 30;

const pkg = JSON.parse(readRoot("package.json")) as {
  pnpm?: { auditConfig?: { ignoreGhsas?: string[] } };
};
const ignoreGhsas = pkg.pnpm?.auditConfig?.ignoreGhsas ?? [];

/** GHSA id -> `ignoreUntil` date, for each `[[IgnoredVulns]]` block. */
const osvDates = new Map<string, string>();
for (const block of readRoot("osv-scanner.toml")
  .split("[[IgnoredVulns]]")
  .slice(1)) {
  const id = /^id = "([^"]+)"$/m.exec(block)?.[1];
  const until = /^ignoreUntil = (\d{4}-\d{2}-\d{2})$/m.exec(block)?.[1];
  if (id !== undefined && until !== undefined) osvDates.set(id, until);
}

/** GHSA id -> `exp:` date, for each `.trivyignore` line that names one. */
const trivyDates = new Map<string, string>();
for (const line of readRoot(".trivyignore").split("\n")) {
  const m = /^CVE-\S+\s+exp:(\d{4}-\d{2}-\d{2})\s+#\s*(GHSA-[\w-]+)\s*$/.exec(
    line,
  );
  if (m?.[1] !== undefined && m[2] !== undefined) trivyDates.set(m[2], m[1]);
}

describe("pnpm.auditConfig.ignoreGhsas", () => {
  test("is non-empty, so the checks below are not vacuous", () => {
    assert.ok(ignoreGhsas.length > 0);
  });

  for (const id of ignoreGhsas) {
    test(`${id} has a dated OSV and Trivy ignore within the 30-day cap`, () => {
      const osv = osvDates.get(id);
      const trivy = trivyDates.get(id);
      assert.ok(
        osv,
        `${id} has no dated [[IgnoredVulns]] entry in osv-scanner.toml`,
      );
      assert.ok(trivy, `${id} has no "exp:" line in .trivyignore`);
      assert.equal(
        trivy,
        osv,
        `${id}: .trivyignore and osv-scanner.toml dates differ`,
      );
      const daysOut = (Date.parse(osv) - Date.now()) / DAY_MS;
      assert.ok(
        daysOut <= MAX_DAYS,
        `${id} is ignored until ${osv}, more than ${String(MAX_DAYS)} days out`,
      );
    });
  }
});
