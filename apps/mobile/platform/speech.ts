/**
 * Speech platform abstraction.
 * Silently no-ops in Expo Go.
 */

import { Platform } from "react-native";

/** Called by expo-speech when an utterance ends. */
export interface SpeechCallbacks {
  /** It was spoken to the end. */
  onDone?: () => void;
  /** It was cut off by stop(). */
  onStopped?: () => void;
  /** It could not be spoken. */
  onError?: () => void;
}

/** What {@link speak} passes on to expo-speech. */
interface SpeakOptions extends SpeechCallbacks {
  language?: string;
  rate?: number;
  pitch?: number;
}

/**
 * Speaks the given text aloud via expo-speech, logging to the console as a
 * fallback on web / in Expo Go. The fallback reports the utterance done at
 * once, so a caller waiting on onDone is never left waiting.
 */
export function speak(text: string, options?: SpeakOptions): void {
  if (Platform.OS === "web") {
    console.log("[BugRout Mock TTS]", text);
    options?.onDone?.();
    return;
  }
  try {
    const mod = "expo-speech";
    const Speech = require(mod);
    Speech.speak(text, options);
  } catch {
    console.log("[BugRout Mock TTS]", text);
    options?.onDone?.();
  }
}

/**
 * Stops any in-progress speech; a no-op on web / in Expo Go.
 */
export function stop(): void {
  if (Platform.OS === "web") {
    return;
  }
  try {
    const mod = "expo-speech";
    const Speech = require(mod);
    Speech.stop();
  } catch {
    // No-op
  }
}
