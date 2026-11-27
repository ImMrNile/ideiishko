import { isBetaFeatureEnabled, MCP_CONNECTORS_BETA_FEATURE } from "@iishko/shared/betaFeatures";
import { describe, expect, it } from "vitest";

import {
  isSettingsSectionAvailable,
  normalizeSettingsSection,
  SETTINGS_NAV_ITEMS,
  SETTINGS_SECTION_IDS,
} from "./settingsNavigation";

describe("settings sections", () => {
  it("hides Connectors where its Beta feature is off", () => {
    expect(isSettingsSectionAvailable("connectors", () => false)).toBe(false);
    expect(
      isSettingsSectionAvailable(
        "connectors",
        (feature) => feature === MCP_CONNECTORS_BETA_FEATURE,
      ),
    ).toBe(true);
    expect(isSettingsSectionAvailable("integrations", () => false)).toBe(true);
  });

  it("lists restored sections with unique ids", () => {
    expect(
      isSettingsSectionAvailable("connectors", (feature) =>
        isBetaFeatureEnabled(feature, "production"),
      ),
    ).toBe(true);
    const ids = SETTINGS_NAV_ITEMS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.toSorted()).toEqual(SETTINGS_SECTION_IDS.toSorted());
    expect(isSettingsSectionAvailable("connections")).toBe(true);
    expect(normalizeSettingsSection("connectors")).toBe("connectors");
    expect(SETTINGS_NAV_ITEMS.find((item) => item.id === "connectors")?.badge).toBeUndefined();
  });

  it("settings includes previously existing connections section", () => {
    expect(isSettingsSectionAvailable("connections")).toBe(true);
  });

  it("falls back to General for unknown sections", () => {
    expect(normalizeSettingsSection("nope")).toBe("general");
    expect(normalizeSettingsSection(undefined)).toBe("general");
  });
});
