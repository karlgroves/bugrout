/**
 * Says when the route was not planned around every threat area (#337).
 *
 * Three things leave a fire or flood area out of the routing request, and all
 * were console-only. The routing engine caps the total outline it will avoid,
 * so when the areas near a trip do not fit, the furthest are left out (#168);
 * when fitting them fails, none is sent, which is reported as `"all"`; and an
 * area whose geometry cannot be read is never sent at all (#287). Each way the
 * driver was shown a route that looks like it avoids danger and does not, at
 * least not all of it.
 *
 * The count is of areas near the trip. An area far from it is clipped away
 * before the limit is applied and is not counted: it could not have changed
 * the route, and warning about it would be a false alarm.
 *
 * It follows the DroppedStopNotice pattern (#341): a pure message function and
 * a thin component, announced as well as rendered, because
 * accessibilityLiveRegion is Android-only and iOS VoiceOver does not announce
 * a view just because it appeared.
 *
 * The navigation screen shows it too, for the route being driven (#380). With
 * voice guidance on it is not announced there: the controller says "Route
 * updated. It may pass through a threat area." in the voice guidance, held so
 * that it neither cuts off a spoken turn nor is cut off by the next one
 * (voiceGuidance), and an announcement would talk over that prompt. With voice
 * guidance off nothing is spoken, so it is announced as on the preview, or an
 * iOS VoiceOver user would not hear it at all. The live region carries it on
 * Android either way.
 */

import { useEffect, useRef } from "react";
import { StyleSheet, Text } from "react-native";

import { colors, spacing, typography } from "@/constants/theme";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { announcePolitely } from "@/utils/announce";

import type { UnavoidedThreats } from "@bugrout/shared";

/** Where the notice is shown: before the trip, or while driving it. */
export type UnavoidedThreatContext = "preview" | "navigation";

/** What the driver can do about it before setting off. */
const PREVIEW_ADVICE =
  "Check the map and the threat warnings before you set off.";

/** What the driver can do about it on the way. */
const NAVIGATION_ADVICE =
  "Watch for threat areas ahead and follow official evacuation routes.";

/**
 * The notice for the threat areas a route was not planned around.
 *
 * @param unavoided - What the route carries: a count, `"all"`, or nothing.
 * @param context - Where it is shown, which decides the advice.
 * @returns The notice, or null when the route avoids everything it was asked
 *   to.
 */
export function unavoidedThreatMessage(
  unavoided: UnavoidedThreats | undefined,
  context: UnavoidedThreatContext = "preview",
): string | null {
  if (unavoided === undefined || unavoided === 0) return null;
  const advice = context === "navigation" ? NAVIGATION_ADVICE : PREVIEW_ADVICE;
  if (unavoided === "all") {
    return `Threat areas could not be avoided on this route. It was planned without going around them and may pass through them. ${advice}`;
  }
  if (unavoided === 1) {
    return `1 threat area on this trip could not be avoided. This route was planned without going around it and may pass through it. ${advice}`;
  }
  return `${String(unavoided)} threat areas on this trip could not be avoided. This route was planned without going around them and may pass through them. ${advice}`;
}

/**
 * Props for {@link UnavoidedThreatNotice}.
 */
interface UnavoidedThreatNoticeProps {
  /** The route's `unavoidedThreats`. */
  unavoided: UnavoidedThreats | undefined;
  /**
   * Where it is shown. Defaults to the route preview. On the navigation
   * screen the advice is for the trip in progress, and it is announced only
   * when voice guidance is off.
   */
  context?: UnavoidedThreatContext;
}

/** The unavoided-threat notice, or nothing when everything was avoided. */
export function UnavoidedThreatNotice({
  unavoided,
  context = "preview",
}: UnavoidedThreatNoticeProps): React.JSX.Element | null {
  const message = unavoidedThreatMessage(unavoided, context);
  const voiceEnabled = useSettingsStore((s) => s.voiceEnabled);
  const announce = context === "preview" || !voiceEnabled;
  const announced = useRef<string | null>(null);

  // Announced once per message, not on every render: an announcement speaks
  // without moving the screen reader's cursor, so the driver hears it while
  // keeping their place on the screen. The live region covers Android.
  //
  // Queued through announcePolitely, because DroppedStopNotice announces on
  // this screen too and both can show for one route: a plain announcement on
  // iOS interrupts speech in progress. The helper keeps the plain call on web,
  // which has no queued one (#383).
  useEffect(() => {
    if (message === null || !announce) {
      announced.current = null;
      return;
    }
    if (announced.current === message) return;
    announced.current = message;
    announcePolitely(message);
  }, [message, announce]);

  if (message === null) return null;
  return (
    <Text
      style={styles.text}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      testID="unavoided-threats"
    >
      {message}
    </Text>
  );
}

const styles = StyleSheet.create({
  text: {
    ...typography.body,
    fontWeight: "600",
    color: colors.warning,
    marginTop: spacing.md,
    padding: spacing.md,
    backgroundColor: colors.surfaceElevated,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: colors.warning,
    overflow: "hidden",
  },
});
