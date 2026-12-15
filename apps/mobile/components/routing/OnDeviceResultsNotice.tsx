/**
 * The line above on-device search results in the destination picker (#208).
 *
 * Results from a downloaded region's index win when there are any, and the
 * search sends nothing. But a match inside the region is not always the place
 * the user meant: with Maryland downloaded, "washington" finds Washington
 * Boulevard and Mount Washington, never the city. Leaving the region is the
 * app's main use, so this says where the results came from and offers a
 * "Search online" action. Nothing goes to Nominatim unless the user taps it.
 */

import FontAwesome from "@expo/vector-icons/FontAwesome";
import { StyleSheet, View, Text, Pressable } from "react-native";

import { colors, spacing, typography, touchTarget } from "@/constants/theme";

/** How the last "Search online" went, when it found nothing to show. */
export type OnlineMiss = "none" | "failed";

/** Props for {@link OnDeviceResultsNotice}. */
interface OnDeviceResultsNoticeProps {
  /** Runs the online search. */
  onSearchOnline: () => void;
  /** True while a search is in flight. */
  disabled: boolean;
  /** Set when an online search found nothing or could not be sent. */
  onlineMiss: OnlineMiss | null;
}

/**
 * What the notice says when an online search found nothing (the action goes)
 * or could not be sent (the action stays, to retry).
 */
const MISS_TEXT: Record<OnlineMiss, string> = {
  none: "Nothing more found online.",
  failed: "Couldn't search online. Check your connection and try again.",
};

/**
 * Says the results came from the downloaded maps and offers to search online.
 */
export function OnDeviceResultsNotice({
  onSearchOnline,
  disabled,
  onlineMiss,
}: OnDeviceResultsNoticeProps): React.JSX.Element {
  return (
    <View style={styles.container} testID="on-device-results-notice">
      <Text style={styles.text}>
        From your downloaded maps. Not the place you meant?
      </Text>
      {onlineMiss === "none" ? (
        <Text style={styles.text} testID="online-search-miss">
          {MISS_TEXT.none}
        </Text>
      ) : (
        <>
          {onlineMiss === "failed" ? (
            <Text style={styles.text} testID="online-search-miss">
              {MISS_TEXT.failed}
            </Text>
          ) : null}
          <Pressable
            onPress={onSearchOnline}
            disabled={disabled}
            style={[styles.button, disabled && styles.disabled]}
            accessibilityRole="button"
            accessibilityLabel="Search online"
            accessibilityHint="Sends what you typed to OpenStreetMap's Nominatim service to look for places outside your downloaded maps"
            accessibilityState={{ disabled }}
            testID="destination-search-online"
          >
            <FontAwesome name="globe" size={16} color={colors.accent} />
            <Text style={styles.buttonText}>Search online</Text>
          </Pressable>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    gap: spacing.xs,
  },
  text: {
    ...typography.caption,
    color: colors.textSecondary,
  },
  button: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: spacing.sm,
    minHeight: touchTarget.minHeight,
    paddingHorizontal: spacing.md,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.accent,
  },
  // Opacity is not the only cue: the button also reports itself disabled.
  disabled: {
    opacity: 0.4,
  },
  buttonText: {
    ...typography.body,
    color: colors.accent,
    fontWeight: "600",
  },
});
