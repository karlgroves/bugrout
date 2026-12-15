/**
 * The voice guidance's held prompts (#380).
 *
 * A reroute's threat warning must not cut off a turn being spoken, and the
 * next turn must not cut the warning off. Turn prompts otherwise replace one
 * another, as before.
 */

import {
  silenceGuidance,
  speakGuidance,
} from "@/services/navigation/voiceGuidance";

import type { SpeechCallbacks } from "@/platform/speech";

const mockSpeak = jest.fn<undefined, [string, SpeechCallbacks | undefined]>();
const mockStop = jest.fn();
jest.mock("@/platform/speech", () => ({
  speak: (text: string, options?: SpeechCallbacks) => {
    mockSpeak(text, options);
  },
  stop: () => {
    mockStop();
  },
}));

/** The callbacks the held prompt with this text was spoken with. */
function callbacksFor(text: string): SpeechCallbacks {
  const call = mockSpeak.mock.calls.find(([t]) => t === text);
  if (!call?.[1]) throw new Error(`no callbacks for "${text}"`);
  return call[1];
}

beforeEach(() => {
  silenceGuidance();
  mockSpeak.mockClear();
  mockStop.mockClear();
});

describe("speakGuidance", () => {
  it("stops the prompt in progress before a turn prompt", () => {
    speakGuidance("Turn left");
    expect(mockStop).toHaveBeenCalledTimes(1);
    expect(mockSpeak).toHaveBeenCalledWith(
      "Turn left",
      expect.objectContaining({ language: "en" }),
    );
  });

  it("queues a held prompt behind the turn being spoken", () => {
    speakGuidance("Warning", true);
    expect(mockStop).not.toHaveBeenCalled();
  });

  it("does not stop a held prompt for the turns after it", () => {
    speakGuidance("Warning", true);
    speakGuidance("Turn left");
    speakGuidance("In 200 meters, turn left");
    expect(mockStop).not.toHaveBeenCalled();
    expect(mockSpeak.mock.calls.map(([t]) => t)).toEqual([
      "Warning",
      "Turn left",
      "In 200 meters, turn left",
    ]);
  });

  it.each<[string, (c: SpeechCallbacks) => (() => void) | undefined]>([
    ["onDone", (c) => c.onDone],
    ["onStopped", (c) => c.onStopped],
    ["onError", (c) => c.onError],
  ])(
    "lets turn prompts stop speech again once the held prompt reports %s",
    (_end, pick) => {
      speakGuidance("Warning", true);
      pick(callbacksFor("Warning"))?.();
      speakGuidance("Turn left");
      expect(mockStop).toHaveBeenCalledTimes(1);
    },
  );

  it("waits for every held prompt, not just the first to finish", () => {
    speakGuidance("First warning", true);
    speakGuidance("Second warning", true);
    callbacksFor("First warning").onDone?.();
    speakGuidance("Turn left");
    expect(mockStop).not.toHaveBeenCalled();
  });

  it("stops holding after the time limit if the device never reports", () => {
    jest.useFakeTimers();
    try {
      speakGuidance("Warning", true);
      jest.advanceTimersByTime(14_999);
      speakGuidance("Turn left");
      expect(mockStop).not.toHaveBeenCalled();
      jest.advanceTimersByTime(1);
      speakGuidance("Turn right");
      expect(mockStop).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("drops every hold when the trip's speech is silenced", () => {
    speakGuidance("Warning", true);
    silenceGuidance();
    mockStop.mockClear();
    speakGuidance("Turn left");
    expect(mockStop).toHaveBeenCalledTimes(1);
  });
});
