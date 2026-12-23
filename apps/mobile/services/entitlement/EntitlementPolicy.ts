/**
 * What a user may do, by the state of their trial or subscription (#447,
 * ADR 0009 Decision 2). Nothing calls this yet: there is no purchase code, so
 * gating a screen now would lock current testers out.
 */

/**
 * `lapsed` is a trial that expired or a subscription that ended. `unknown`
 * means there is no current proof either way, for example offline with nothing
 * cached; a cached entitlement that is still valid is `trialActive` or
 * `subscribed`, not `unknown`.
 */
export type EntitlementStatus =
  "trialActive" | "lapsed" | "subscribed" | "unknown";

/** `savedDataRouting` is routing and navigation on data already on the device. */
export type Capability =
  | "savedMaps"
  | "savedPlans"
  | "savedDataRouting"
  | "newDownloads"
  | "mapUpdates"
  | "liveThreatData";

/** Capabilities nobody loses, whatever the status, mid-navigation included. */
const KEPT: ReadonlySet<Capability> = new Set<Capability>([
  "savedMaps",
  "savedPlans",
  "savedDataRouting",
]);

/** Whether a user in `status` may use `capability`. */
export function isAllowed(
  status: EntitlementStatus,
  capability: Capability,
): boolean {
  return (
    KEPT.has(capability) || status === "trialActive" || status === "subscribed"
  );
}

/**
 * Whether the user must be shown that their threat data is out of date, which
 * is whenever they get no live threat data (ADR 0009 Decision 2).
 */
export function mustWarnThreatDataOutOfDate(
  status: EntitlementStatus,
): boolean {
  return !isAllowed(status, "liveThreatData");
}
