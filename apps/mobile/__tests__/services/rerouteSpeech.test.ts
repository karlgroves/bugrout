/**
 * What a reroute says when its route leaves threat areas unavoided (#380).
 *
 * The screen-level behaviour is in navigationRerouteAnnouncement.test.tsx;
 * this pins the comparison Karl decided on: warn only when the new route
 * leaves some area unavoided and is no better than the one it replaces.
 */

import {
  REROUTE_THREAT_PROMPT,
  rerouteLeavesThreatsUnavoided,
  rerouteSpeech,
} from "@/services/navigation/rerouteSpeech";

import type { Route, UnavoidedThreats } from "@bugrout/shared";

describe("rerouteLeavesThreatsUnavoided (#380)", () => {
  it("is false when the new route avoids everything", () => {
    expect(rerouteLeavesThreatsUnavoided(undefined, undefined)).toBe(false);
    expect(rerouteLeavesThreatsUnavoided(2, undefined)).toBe(false);
    expect(rerouteLeavesThreatsUnavoided("all", 0)).toBe(false);
  });

  it("is true when the new route is worse than the old one", () => {
    expect(rerouteLeavesThreatsUnavoided(undefined, 1)).toBe(true);
    expect(rerouteLeavesThreatsUnavoided(1, 3)).toBe(true);
    expect(rerouteLeavesThreatsUnavoided(3, "all")).toBe(true);
  });

  it("is true when the new route is no better than the old one", () => {
    expect(rerouteLeavesThreatsUnavoided(2, 2)).toBe(true);
    expect(rerouteLeavesThreatsUnavoided("all", "all")).toBe(true);
  });

  it("is false when the new route avoids more areas than before", () => {
    expect(rerouteLeavesThreatsUnavoided(3, 1)).toBe(false);
    expect(rerouteLeavesThreatsUnavoided("all", 5)).toBe(false);
  });
});

describe("rerouteSpeech", () => {
  function route(unavoided?: UnavoidedThreats): Route {
    return {
      id: "r",
      geometry: "",
      coordinates: [],
      distance: 0,
      duration: 0,
      legs: [],
      summary: "",
      ...(unavoided === undefined ? {} : { unavoidedThreats: unavoided }),
    };
  }

  it("says only Route updated when nothing is left unavoided", () => {
    expect(rerouteSpeech(route(2), route())).toBe("Route updated");
  });

  it("folds the warning into the same utterance", () => {
    expect(rerouteSpeech(route(), route(1))).toBe(REROUTE_THREAT_PROMPT);
    expect(REROUTE_THREAT_PROMPT).toBe(
      "Route updated. It may pass through a threat area.",
    );
  });
});
