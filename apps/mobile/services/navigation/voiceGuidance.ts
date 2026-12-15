/**
 * The speaker behind NavigationController's voice guidance (#380).
 *
 * Turn-by-turn prompts replace one another: a new prompt stops the one being
 * spoken, so the driver never hears a stale instruction to the end. A prompt
 * that has to be heard whole, such as the warning that a reroute may pass
 * through a threat area, is held instead. It does not stop what is being
 * spoken, so it queues behind a turn already in progress, and nothing stops
 * it: prompts given while it is held queue behind it in turn. The hold ends
 * when the device reports the held prompt done, stopped or failed.
 */

import * as Speech from "@/platform/speech";

/** The held prompts that have not finished yet, one token each. */
const held = new Set<symbol>();

/**
 * Speak one voice-guidance prompt.
 *
 * @param text - What to say.
 * @param hold - Whether it has to be heard whole. A held prompt never stops
 *   speech and is never stopped by the prompts after it.
 */
export function speakGuidance(text: string, hold = false): void {
  if (!hold && held.size === 0) Speech.stop();
  Speech.speak(text, {
    language: "en",
    rate: 0.9,
    pitch: 1.0,
    ...(hold ? finishHandlers() : {}),
  });
}

/** Stop all guidance speech, held prompts included, at the end of a trip. */
export function silenceGuidance(): void {
  held.clear();
  Speech.stop();
}

/** Hold until this prompt ends, however it ends. */
function finishHandlers(): Speech.SpeechCallbacks {
  const token = Symbol("held prompt");
  held.add(token);
  const finish = (): void => {
    held.delete(token);
  };
  return { onDone: finish, onStopped: finish, onError: finish };
}
