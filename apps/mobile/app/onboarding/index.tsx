/**
 * Onboarding Flow
 *
 * Multi-step first-launch experience:
 * 1. Welcome + disclaimer
 * 2. Location permission request
 * 3. Offline maps: the user's region, its size, and a one-tap download
 *    (OfflineMapStep); skipping schedules a reminder
 *
 * Minimal steps — user can skip download and do it later.
 */

/* eslint-disable max-lines-per-function -- pre-existing oversized onboarding screen rendering the first two step views inline; tracked in docs/tech-debt.md (decompose onboarding screen) */
import FontAwesome from "@expo/vector-icons/FontAwesome";
import { useRouter } from "expo-router";
import { useState, useCallback } from "react";
import { StyleSheet, View, Text, Pressable, ScrollView } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { withScreenTitle } from "@/components/common/ScreenTitle";
import { LegalLinks } from "@/components/onboarding/LegalLinks";
import { OfflineMapStep } from "@/components/onboarding/OfflineMapStep";
import { buttons, colors, spacing, typography } from "@/constants/theme";
import { track, Events } from "@/platform/analytics";
import { requestForegroundPermissionsAsync } from "@/platform/location";
import { acceptDisclaimer } from "@/services/AppBootstrap";
import { scheduleDownloadReminder } from "@/services/DownloadReminder";

type Step = "disclaimer" | "location" | "maps";

/** First-launch onboarding: disclaimer, location permission, and ready steps. */
function OnboardingScreen(): React.JSX.Element {
  const router = useRouter();
  const [step, setStep] = useState<Step>("disclaimer");
  const [locationGranted, setLocationGranted] = useState(false);

  const handleAcceptDisclaimer = useCallback(async () => {
    await acceptDisclaimer();
    setStep("location");
  }, []);

  const handleRequestLocation = useCallback(async () => {
    // A request the OS rejects outright is not a grant.
    const granted = await requestForegroundPermissionsAsync().then(
      ({ status }) => status === "granted",
      () => false,
    );
    setLocationGranted(granted);
    track(
      granted
        ? Events.LOCATION_PERMISSION_GRANTED
        : Events.LOCATION_PERMISSION_DENIED,
    );
    setStep("maps");
  }, []);

  const handleSkipLocation = useCallback(() => {
    setStep("maps");
  }, []);

  const handleFinish = useCallback(
    (downloadStarted: boolean) => {
      track(Events.ONBOARDING_COMPLETED);
      // No map yet: remind them in a day or two (spec §10). A download that
      // completes cancels it.
      if (!downloadStarted) void scheduleDownloadReminder();
      router.replace("/(tabs)");
    },
    [router],
  );

  return (
    <SafeAreaView style={styles.container}>
      {/* Progress dots */}
      <View style={styles.progress}>
        <View style={[styles.dot, step === "disclaimer" && styles.dotActive]} />
        <View style={[styles.dot, step === "location" && styles.dotActive]} />
        <View style={[styles.dot, step === "maps" && styles.dotActive]} />
      </View>

      {step === "disclaimer" && (
        <ScrollView
          style={styles.scrollContent}
          contentContainerStyle={styles.centeredContent}
        >
          <Text style={styles.title} accessibilityRole="header" aria-level={1}>
            BugRout
          </Text>
          <Text style={styles.subtitle}>Evacuation-Aware Navigation</Text>

          <View style={styles.disclaimerBox}>
            <FontAwesome
              name="exclamation-triangle"
              size={24}
              color={colors.warning}
            />
            <Text
              style={styles.disclaimerTitle}
              accessibilityRole="header"
              aria-level={2}
            >
              Important Disclaimer
            </Text>
            <Text style={styles.disclaimerText}>
              BugRout provides advisory routing only. Route suggestions are
              based on map data and cached threat information, and may not
              reflect real-time conditions.
            </Text>
            <Text style={styles.disclaimerText}>
              Do not rely solely on this app for life-safety decisions. Always
              follow official evacuation orders and use your own judgment.
            </Text>
          </View>

          <Text style={styles.legalHint}>
            By continuing, you agree to our Privacy Policy and Terms of Service.
          </Text>
          <LegalLinks />

          <Pressable
            testID="onboarding-accept-btn"
            style={styles.primaryButton}
            onPress={handleAcceptDisclaimer}
            accessibilityLabel="I Understand — Continue"
            accessibilityHint="Acknowledges the advisory-only disclaimer and moves to the location permission step"
            accessibilityRole="button"
          >
            <Text style={styles.primaryButtonText}>
              I Understand — Continue
            </Text>
          </Pressable>
        </ScrollView>
      )}

      {step === "location" && (
        <View style={styles.centeredContent}>
          <FontAwesome name="map-marker" size={56} color={colors.accent} />
          <Text
            style={styles.stepTitle}
            accessibilityRole="header"
            aria-level={1}
          >
            Enable Location
          </Text>
          <Text style={styles.stepDescription}>
            BugRout needs your location to provide turn-by-turn navigation and
            calculate routes from your current position.
          </Text>
          <Text style={styles.privacyNote}>
            When you ask for a route, your starting point and destination are
            sent to BugRout's routing service. Otherwise your location leaves
            your device only if you turn on Crowd Signal in Settings.
          </Text>

          <Pressable
            style={styles.primaryButton}
            onPress={handleRequestLocation}
            accessibilityLabel="Allow location access"
            accessibilityHint="Opens the system prompt to grant location access for navigation"
            accessibilityRole="button"
          >
            <Text style={styles.primaryButtonText}>Allow Location</Text>
          </Pressable>

          <Pressable
            style={styles.skipButton}
            onPress={handleSkipLocation}
            accessibilityLabel="Skip for now"
            accessibilityHint="Continues without granting location; you can enable it later in Settings"
            accessibilityRole="button"
          >
            <Text style={styles.skipText}>Skip for now</Text>
          </Pressable>
        </View>
      )}

      {step === "maps" && (
        <OfflineMapStep
          locationGranted={locationGranted}
          onFinish={handleFinish}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  progress: {
    flexDirection: "row",
    justifyContent: "center",
    gap: spacing.sm,
    paddingTop: spacing.lg,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.border,
  },
  dotActive: {
    backgroundColor: colors.accent,
    width: 24,
  },
  scrollContent: {
    flex: 1,
  },
  centeredContent: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: spacing.xl,
  },
  title: {
    fontSize: 40,
    fontWeight: "800",
    color: colors.accent,
    textAlign: "center",
  },
  subtitle: {
    ...typography.caption,
    textAlign: "center",
    marginTop: spacing.xs,
    marginBottom: spacing.xxl,
  },
  disclaimerBox: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: 12,
    padding: spacing.lg,
    borderWidth: 1,
    borderColor: colors.warning,
    alignItems: "center",
    gap: spacing.sm,
    width: "100%",
  },
  disclaimerTitle: {
    ...typography.subheading,
    color: colors.warning,
  },
  disclaimerText: {
    ...typography.body,
    color: colors.textSecondary,
    lineHeight: 24,
    textAlign: "center",
  },
  legalHint: {
    ...typography.caption,
    color: colors.textMuted,
    textAlign: "center",
    marginTop: spacing.lg,
  },
  stepTitle: {
    ...typography.heading,
    marginTop: spacing.lg,
    textAlign: "center",
  },
  stepDescription: {
    ...typography.body,
    color: colors.textSecondary,
    textAlign: "center",
    lineHeight: 24,
    marginTop: spacing.md,
    maxWidth: 320,
  },
  privacyNote: {
    ...typography.caption,
    color: colors.textMuted,
    textAlign: "center",
    fontStyle: "italic",
    marginTop: spacing.md,
    maxWidth: 280,
  },
  primaryButton: buttons.primary,
  primaryButtonText: buttons.primaryText,
  skipButton: buttons.skip,
  skipText: buttons.skipText,
  featureList: {
    alignSelf: "stretch",
    marginTop: spacing.xl,
    gap: spacing.md,
  },
});

export default withScreenTitle(OnboardingScreen, "Welcome");
