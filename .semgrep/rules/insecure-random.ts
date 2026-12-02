// Fixture for `semgrep --test .semgrep/rules` (pnpm run security:semgrep:test).
//
// Semgrep reads the comment above each line: `ruleid:` says the next line must
// be flagged, `ok:` says it must not be. The test fails in both directions, so
// it pins the exemption as tightly as the finding. The `ruleid:` cases below
// are the shapes the #308 review found the old keyword-based rule missed.

// ruleid: bugrout-no-insecure-random-token
export const BOOT_TOKEN = (() => String(Math.random()))();

export function mintKey(): string {
  // ruleid: bugrout-no-insecure-random-token
  return Math.random().toString(36);
}

export function makeDeviceHandle(): number {
  // ruleid: bugrout-no-insecure-random-token
  return Math.random();
}

// ruleid: bugrout-no-insecure-random-token
export const rotate = (): number => Math.random();

// ruleid: bugrout-no-insecure-random-token
export const signingPassword = Math.random();

// ruleid: bugrout-no-insecure-random-token
export const iv = Math.random();

export class Keys {
  seed(): number {
    // ruleid: bugrout-no-insecure-random-token
    return Math.random();
  }

  // ruleid: bugrout-no-insecure-random-token
  challenge = (): number => Math.random();

  unsafeMethod(): number {
    // ok: bugrout-no-insecure-random-token
    return Math.random();
  }

  // ok: bugrout-no-insecure-random-token
  unsafeField = (): number => Math.random();
}

export const literal = {
  otp(): number {
    // ruleid: bugrout-no-insecure-random-token
    return Math.random();
  },
  insecureShuffleKey(): number {
    // ok: bugrout-no-insecure-random-token
    return Math.random();
  },
};

// The shape of unsafeRandomId() in apps/mobile/platform/crypto.ts: the call
// sits in an anonymous callback inside the declared-unsafe function.
export function unsafeRandomId(): string {
  return "xxxx".replace(/x/g, () => {
    // ok: bugrout-no-insecure-random-token
    const r = (Math.random() * 16) | 0;
    return r.toString(16);
  });
}

// The shape of the backoff jitter in apps/mobile/utils/retry.ts.
function unsafeJitter(maxMs: number): number {
  // ok: bugrout-no-insecure-random-token
  return Math.random() * maxMs;
}

// ok: bugrout-no-insecure-random-token
export const insecureArrow = (): number => Math.random();

export const jittered = unsafeJitter(100);
