/**
 * ELF model tests, run against the shipped scoring in
 * packages/elf-model/src/train.ts rather than a copy of it (#308).
 */

import {
  computeELF,
  trainELFWeights,
} from "../../../../packages/elf-model/src/train";

import type { RoadSegmentFeatures } from "../../../../packages/elf-model/src/features";

const baseFeatures: RoadSegmentFeatures = {
  edgeId: "test-edge",
  roadClass: 4, // tertiary
  laneCount: 2,
  popProximity: 50, // far from city
  evacOriginProximity: 50, // far from evac zone
  isRamp: false,
  isBridgeOrTunnel: false,
  historicalADT: 5000,
};

describe("computeELF", () => {
  it("returns 1.0 range for quiet backroad", () => {
    const elf = computeELF(baseFeatures);
    expect(elf).toBeGreaterThanOrEqual(1.0);
    expect(elf).toBeLessThan(3.0);
  });

  it("returns high ELF for motorway near city", () => {
    const elf = computeELF({
      ...baseFeatures,
      roadClass: 0, // motorway
      popProximity: 2, // near city
      evacOriginProximity: 5, // near evac zone
      historicalADT: 80000,
    });
    expect(elf).toBeGreaterThan(5.0);
    expect(elf).toBeLessThanOrEqual(10.0);
  });

  it("penalizes bridges and tunnels", () => {
    const withBridge = computeELF({ ...baseFeatures, isBridgeOrTunnel: true });
    const without = computeELF(baseFeatures);
    expect(withBridge).toBeGreaterThan(without);
  });

  it("penalizes highway ramps", () => {
    const withRamp = computeELF({ ...baseFeatures, isRamp: true });
    const without = computeELF(baseFeatures);
    expect(withRamp).toBeGreaterThan(without);
  });

  it("penalizes high-class roads with few lanes", () => {
    const narrowHighway = computeELF({
      ...baseFeatures,
      roadClass: 1, // trunk
      laneCount: 2,
    });
    const wideHighway = computeELF({
      ...baseFeatures,
      roadClass: 1,
      laneCount: 4,
    });
    expect(narrowHighway).toBeGreaterThan(wideHighway);
  });

  it("clamps to 1.0-10.0 range", () => {
    // Maximum penalty scenario
    const maxELF = computeELF({
      edgeId: "max",
      roadClass: 0,
      laneCount: 1,
      popProximity: 1,
      evacOriginProximity: 1,
      isRamp: true,
      isBridgeOrTunnel: true,
      historicalADT: 100000,
    });
    // Unclamped this is ~44.7; the clamp is what holds it at 10.
    expect(maxELF).toBe(10.0);

    // Minimum penalty scenario
    const minELF = computeELF({
      edgeId: "min",
      roadClass: 6,
      laneCount: 1,
      popProximity: 100,
      evacOriginProximity: 100,
      isRamp: false,
      isBridgeOrTunnel: false,
      historicalADT: 100,
    });
    // Every factor is at least 1.0, so the lower clamp cannot act: this pins
    // the all-neutral product (residential, far, quiet), not the floor itself.
    expect(minELF).toBe(1.0);
  });

  it("residential roads far from evac zones get low ELF", () => {
    const elf = computeELF({
      ...baseFeatures,
      roadClass: 6, // residential
      popProximity: 100,
      evacOriginProximity: 100,
    });
    expect(elf).toBeLessThan(2.0);
  });

  it("scores busier roads as more congested, not less", () => {
    const quiet = computeELF(baseFeatures);
    const busy = computeELF({ ...baseFeatures, historicalADT: 30000 });
    const busiest = computeELF({ ...baseFeatures, historicalADT: 80000 });
    expect(busy).toBeCloseTo(quiet * 1.2, 10);
    expect(busiest).toBeCloseTo(quiet * 1.4, 10);
  });

  it("scores roads nearer people and evacuation origins as more congested", () => {
    const far = computeELF(baseFeatures);
    expect(computeELF({ ...baseFeatures, popProximity: 10 })).toBeCloseTo(
      far * 1.2,
      10,
    );
    expect(computeELF({ ...baseFeatures, popProximity: 2 })).toBeCloseTo(
      far * 1.5,
      10,
    );
    expect(
      computeELF({ ...baseFeatures, evacOriginProximity: 20 }),
    ).toBeCloseTo(far * 1.2, 10);
    expect(computeELF({ ...baseFeatures, evacOriginProximity: 5 })).toBeCloseTo(
      far * 1.4,
      10,
    );
  });

  it("applies the documented tertiary-road multiplier", () => {
    expect(computeELF(baseFeatures)).toBe(1.5);
  });
});

describe("trainELFWeights", () => {
  it("keys each multiplier by its edge id, in input order", () => {
    const weights = trainELFWeights([
      { ...baseFeatures, edgeId: "a" },
      { ...baseFeatures, edgeId: "b", roadClass: 0, laneCount: 4 },
    ]);
    expect(weights).toEqual([
      { edgeId: "a", multiplier: 1.5 },
      { edgeId: "b", multiplier: 6.0 },
    ]);
  });
});
