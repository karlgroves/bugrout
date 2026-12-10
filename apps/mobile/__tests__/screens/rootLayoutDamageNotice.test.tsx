/**
 * The root layout shows the damaged-data notice even when bootstrap rejects
 * (#309, #410 review).
 *
 * The damage the notice announces can itself make `bootstrap()` reject. The
 * layout then has no `dataDamageNotice` result, so it must fall back to the
 * pending flag. Without the fallback the user is never told.
 */

import { render, waitFor } from "@testing-library/react-native";

import RootLayout from "@/app/_layout";

import type { BootstrapResult } from "@/services/AppBootstrap";

const mockReplace = jest.fn();
jest.mock("expo-router", () => {
  const Stack = (): null => null;
  Stack.Screen = (): null => null;
  // One router object, as in the app: a new one per render would re-run the
  // layout's effects.
  const router = { replace: (href: string) => mockReplace(href) as unknown };
  return {
    Stack,
    useRouter: () => router,
    useRootNavigationState: () => ({ key: "root" }),
    ErrorBoundary: () => null,
  };
});
// Theme only. The real package reaches an ESM-only file Jest does not compile.
jest.mock("@react-navigation/native", () => ({
  DarkTheme: { colors: {} },
  ThemeProvider: () => null,
}));
jest.mock("expo-font", () => ({ useFonts: () => [true, null] }));
jest.mock("expo-splash-screen", () => ({
  preventAutoHideAsync: () => Promise.resolve(true),
  hideAsync: () => Promise.resolve(true),
}));
jest.mock("react-native-get-random-values", () => ({}));
jest.mock("react-native-reanimated", () => ({}));
jest.mock("@/hooks/useConnectivityTracking", () => ({
  useConnectivityTracking: () => undefined,
}));

const mockBootstrap = jest.fn<Promise<BootstrapResult>, []>();
jest.mock("@/services/AppBootstrap", () => ({
  bootstrap: () => mockBootstrap(),
}));

const mockIsPending = jest.fn<boolean, []>();
const mockShowNotice = jest.fn<Promise<void>, []>();
jest.mock("@/services/DatabaseIntegrity", () => ({
  isDataDamageNoticePending: () => mockIsPending(),
  showDataDamageNotice: () => mockShowNotice(),
}));

/** A bootstrap that completed, with the given notice decision. */
function booted(dataDamageNotice: boolean): BootstrapResult {
  return {
    needsOnboarding: true,
    hasDownloadedTiles: false,
    staleTileCount: 0,
    dataDamageNotice,
  };
}

/** Render the layout and wait for its one routing decision. */
async function launch(): Promise<void> {
  await render(<RootLayout />);
  await waitFor(() => {
    expect(mockReplace).toHaveBeenCalledWith("/onboarding");
  });
}

describe("root layout: damaged-data notice", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsPending.mockReturnValue(false);
    mockShowNotice.mockResolvedValue(undefined);
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("shows the pending notice when bootstrap rejects", async () => {
    mockBootstrap.mockRejectedValue(
      new Error("database disk image is malformed"),
    );
    mockIsPending.mockReturnValue(true);

    await launch();

    expect(mockShowNotice).toHaveBeenCalledTimes(1);
  });

  it("shows nothing when bootstrap rejects with no notice pending", async () => {
    mockBootstrap.mockRejectedValue(new Error("sqlite unavailable"));

    await launch();

    expect(mockShowNotice).not.toHaveBeenCalled();
  });

  it("shows the notice when bootstrap asks for it", async () => {
    mockBootstrap.mockResolvedValue(booted(true));

    await launch();

    expect(mockShowNotice).toHaveBeenCalledTimes(1);
  });

  it("shows nothing when bootstrap does not ask for it", async () => {
    mockBootstrap.mockResolvedValue(booted(false));

    await launch();

    expect(mockShowNotice).not.toHaveBeenCalled();
  });
});
