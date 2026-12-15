/**
 * The alert shown when navigation stops for want of a location (#300).
 *
 * Kept out of the navigation screen, like alertRouteUnavailable, so the screen
 * stays inside its size limit.
 */

import { Alert } from "react-native";

/**
 * Tell the driver turn-by-turn guidance has stopped because location is
 * unavailable, and where to turn instead.
 *
 * @param onDismiss - Called when the alert is dismissed.
 */
export function alertLocationUnavailable(onDismiss: () => void): void {
  Alert.alert(
    "Location unavailable",
    "BugRout cannot track your location, so navigation has stopped. Turn on location services and start again, and follow official evacuation routes.",
    [{ text: "OK", onPress: onDismiss }],
  );
}
