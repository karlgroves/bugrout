/**
 * The first-launch disclaimer links the documents it asks the user to accept
 * (#309).
 *
 * It said "By continuing, you agree to our Privacy Policy and Terms of
 * Service" as plain text, and nothing in the app routed to `/legal/privacy` or
 * `/legal/terms`, so neither bundled document could be opened from the screen
 * where the user agrees to them.
 */
import { fireEvent, render } from "@testing-library/react-native";

import OnboardingScreen from "@/app/onboarding/index";

const mockPush = jest.fn();

jest.mock("expo-router", () => ({
  useRouter: () => ({ replace: jest.fn(), push: mockPush }),
}));
jest.mock("@/platform/analytics", () => ({ track: jest.fn(), Events: {} }));
jest.mock("@/platform/location", () => ({
  requestForegroundPermissionsAsync: jest
    .fn()
    .mockResolvedValue({ status: "granted" }),
}));
jest.mock("@/services/AppBootstrap", () => ({ acceptDisclaimer: jest.fn() }));

describe("Onboarding disclaimer — legal document links", () => {
  beforeEach(() => {
    mockPush.mockClear();
  });

  it("opens the bundled privacy policy", async () => {
    const { getByRole } = await render(<OnboardingScreen />);
    await fireEvent.press(getByRole("link", { name: "Privacy Policy" }));
    expect(mockPush).toHaveBeenCalledWith("/legal/privacy");
  });

  it("opens the bundled terms of service", async () => {
    const { getByRole } = await render(<OnboardingScreen />);
    await fireEvent.press(getByRole("link", { name: "Terms of Service" }));
    expect(mockPush).toHaveBeenCalledWith("/legal/terms");
  });

  it("shows the links on the disclaimer step, before the user accepts", async () => {
    const { getByTestId } = await render(<OnboardingScreen />);
    expect(getByTestId("onboarding-accept-btn")).toBeTruthy();
    expect(getByTestId("onboarding-privacy-link")).toBeTruthy();
    expect(getByTestId("onboarding-terms-link")).toBeTruthy();
  });
});
