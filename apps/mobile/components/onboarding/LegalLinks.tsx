/**
 * Links from the first-launch disclaimer to the bundled legal documents (#309).
 *
 * The disclaimer tells the user "By continuing, you agree to our Privacy Policy
 * and Terms of Service", but named both as plain text: nothing in the app
 * opened `app/legal/privacy.tsx` or `app/legal/terms.tsx`, so the documents the
 * user was agreeing to could not be read. Both screens are bundled, so these
 * links work offline.
 *
 * Separate controls rather than tappable words inside the sentence: a nested
 * `<Text onPress>` is far smaller than the 44pt touch target and is not its own
 * focus stop for VoiceOver.
 */
import { useRouter } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { colors, spacing, touchTarget, typography } from "@/constants/theme";

/** "Privacy Policy" and "Terms of Service" links, shown under the disclaimer. */
export function LegalLinks(): React.JSX.Element {
  const router = useRouter();

  return (
    <View style={styles.row}>
      <Pressable
        testID="onboarding-privacy-link"
        style={styles.link}
        onPress={() => {
          router.push("/legal/privacy");
        }}
        accessibilityRole="link"
        accessibilityLabel="Privacy Policy"
        accessibilityHint="Opens the privacy policy"
      >
        <Text style={styles.linkText}>Privacy Policy</Text>
      </Pressable>
      <Pressable
        testID="onboarding-terms-link"
        style={styles.link}
        onPress={() => {
          router.push("/legal/terms");
        }}
        accessibilityRole="link"
        accessibilityLabel="Terms of Service"
        accessibilityHint="Opens the terms of service"
      >
        <Text style={styles.linkText}>Terms of Service</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: spacing.lg,
    marginTop: spacing.xs,
  },
  link: {
    minHeight: touchTarget.minHeight,
    minWidth: touchTarget.minWidth,
    justifyContent: "center",
    paddingHorizontal: spacing.sm,
  },
  linkText: {
    ...typography.caption,
    color: colors.accent,
    textDecorationLine: "underline",
  },
});
