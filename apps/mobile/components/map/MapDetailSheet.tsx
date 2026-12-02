/**
 * Map Detail Sheet
 *
 * Bottom-sheet modal shell used when a map feature is tapped. The threat
 * overlay and the resource markers both open one of these, and previously each
 * carried its own copy of the modal, the backdrop, the card and the close
 * button — including the 44pt touch target on that button.
 *
 * The card's contents scroll and the close button sits outside the scroll
 * area, so however long a threat description runs, Close stays on screen. A
 * tap on the dimmed backdrop also dismisses the sheet: on iOS there is no
 * hardware back button, so Close and the backdrop are the only ways out (#307).
 */

import {
  StyleSheet,
  View,
  Text,
  Pressable,
  Modal,
  ScrollView,
} from "react-native";

import { colors, spacing, typography, touchTarget } from "@/constants/theme";

/**
 * Props for {@link MapDetailSheet}.
 */
interface MapDetailSheetProps {
  /** Whether the sheet is open. Usually `selected !== null`. */
  visible: boolean;
  /**
   * Dismisses the sheet. Wired to the close button, a backdrop tap and
   * hardware back.
   */
  onClose: () => void;
  /**
   * Accessible name for the close button, e.g. `"Close threat details"`.
   * Required rather than defaulted: each sheet names what it is closing, and a
   * generic "Close" is noticeably worse with a screen reader.
   */
  closeLabel: string;
  /** Accessible hint for the close button. */
  closeHint: string;
  /** Caps the card at half the screen. Use for content that can run long. */
  capHeight?: boolean;
  /**
   * Card contents. Callers pass a conditional here (`selected ? <>…</> : null`)
   * so the card renders empty rather than half-populated while the modal
   * animates out — when this is null the close button is withheld too.
   */
  children: React.ReactNode;
}

/**
 * Bottom-sheet container for map feature details.
 */
export function MapDetailSheet({
  visible,
  onClose,
  closeLabel,
  closeHint,
  capHeight = false,
  children,
}: MapDetailSheetProps): React.JSX.Element {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        {/* Hidden from screen readers: the labelled Close button is the
            accessible way out, and an unnamed second button would be noise.
            accessible and importantForAccessibility do nothing on web, where
            react-native-web renders a Pressable as a tab stop; tabIndex and
            aria-hidden keep it out of the keyboard and screen-reader order
            there too. */}
        <Pressable
          testID="map-detail-sheet-backdrop"
          style={styles.backdrop}
          onPress={onClose}
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          aria-hidden
          tabIndex={-1}
        />
        <View
          style={capHeight ? [styles.card, styles.cardCapped] : styles.card}
        >
          {children ? (
            <>
              <ScrollView
                testID="map-detail-sheet-body"
                style={styles.body}
                bounces={false}
              >
                {children}
              </ScrollView>

              <Pressable
                style={styles.closeButton}
                onPress={onClose}
                accessibilityLabel={closeLabel}
                accessibilityHint={closeHint}
                accessibilityRole="button"
              >
                <Text style={styles.closeText}>Close</Text>
              </Pressable>
            </>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0,0,0,0.5)",
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  card: {
    backgroundColor: colors.surfaceElevated,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    padding: spacing.lg,
  },
  cardCapped: {
    maxHeight: "50%",
  },
  // flexShrink lets the body give up height to the close button when the card
  // is capped, instead of pushing the button past the card's edge.
  body: {
    flexShrink: 1,
  },
  closeButton: {
    backgroundColor: colors.surface,
    borderRadius: 8,
    padding: spacing.md,
    alignItems: "center",
    minHeight: touchTarget.minHeight,
    justifyContent: "center",
  },
  closeText: {
    ...typography.body,
    fontWeight: "600",
    color: colors.textPrimary,
  },
});
