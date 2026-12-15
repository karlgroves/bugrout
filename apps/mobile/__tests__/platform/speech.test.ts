/**
 * Tests for the speech platform shim.
 *
 * It forwards to expo-speech on native, callbacks included, and where nothing
 * can speak (web) it reports the utterance done at once, so the voice
 * guidance's hold on a prompt is never left waiting (#380).
 */

import { Platform } from "react-native";

import { speak } from "@/platform/speech";

const mockSpeak = jest.fn();
jest.mock("expo-speech", () => ({
  speak: (...args: unknown[]) => {
    mockSpeak(...args);
  },
  stop: jest.fn(),
}));

beforeEach(() => {
  mockSpeak.mockClear();
  jest.spyOn(console, "log").mockImplementation(jest.fn());
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("speech shim", () => {
  it("passes the callbacks to expo-speech and leaves them to it", () => {
    const onDone = jest.fn();
    speak("Turn left", { rate: 0.9, onDone });

    expect(mockSpeak).toHaveBeenCalledWith("Turn left", { rate: 0.9, onDone });
    expect(onDone).not.toHaveBeenCalled();
  });

  it("reports the utterance done at once on web", () => {
    const os = jest.replaceProperty(Platform, "OS", "web");
    const onDone = jest.fn();
    speak("Turn left", { onDone });

    expect(mockSpeak).not.toHaveBeenCalled();
    expect(onDone).toHaveBeenCalledTimes(1);
    os.restore();
  });
});
