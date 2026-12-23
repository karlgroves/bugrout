/** The entitlement table of ADR 0009 Decision 2 (#447), written out in full. */

import {
  isAllowed,
  mustWarnThreatDataOutOfDate,
} from "@/services/entitlement/EntitlementPolicy";

import type {
  Capability,
  EntitlementStatus,
} from "@/services/entitlement/EntitlementPolicy";

const PAID = {
  savedMaps: true,
  savedPlans: true,
  savedDataRouting: true,
  newDownloads: true,
  mapUpdates: true,
  liveThreatData: true,
};

const KEPT_ONLY = {
  ...PAID,
  newDownloads: false,
  mapUpdates: false,
  liveThreatData: false,
};

const EXPECTED: Record<EntitlementStatus, Record<Capability, boolean>> = {
  trialActive: PAID,
  subscribed: PAID,
  lapsed: KEPT_ONLY,
  unknown: KEPT_ONLY,
};

const CASES = Object.entries(EXPECTED).flatMap(([status, row]) =>
  Object.entries(row).map(
    ([capability, allowed]) =>
      [status, capability, allowed] as [EntitlementStatus, Capability, boolean],
  ),
);

describe("isAllowed", () => {
  it.each(CASES)("%s / %s is %s", (status, capability, allowed) => {
    expect(isAllowed(status, capability)).toBe(allowed);
  });
});

describe("mustWarnThreatDataOutOfDate", () => {
  it.each([
    ["trialActive", false],
    ["subscribed", false],
    ["lapsed", true],
    ["unknown", true],
  ] as const)("%s is %s", (status, warn) => {
    expect(mustWarnThreatDataOutOfDate(status)).toBe(warn);
  });
});
