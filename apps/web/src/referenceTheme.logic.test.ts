import { describe, expect, it } from "vitest";
import {
  REFERENCE_ACCENT,
  REFERENCE_BREAKPOINTS,
  getActiveReferenceThemeMode,
  getReferenceBreakpointBucket,
  getReferenceThemeTokens,
  isReferenceBreakpoint,
  shouldApplyDenseFrame,
} from "./referenceTheme.logic";

function mockRoot(attrs: Record<string, string | null>, darkClass = false) {
  return {
    getAttribute: (name: string) => attrs[name] ?? null,
    classList: {
      contains: (name: string) => darkClass && name === "dark",
    },
  } as Pick<Element, "getAttribute" | "classList">;
}

describe("referenceTheme.logic", () => {
  it("exposes the required responsive breakpoints", () => {
    expect(REFERENCE_BREAKPOINTS).toEqual([320, 720, 1024, 1440]);
    expect(isReferenceBreakpoint(320)).toBe(true);
    expect(isReferenceBreakpoint(720)).toBe(true);
    expect(isReferenceBreakpoint(1024)).toBe(true);
    expect(isReferenceBreakpoint(1440)).toBe(true);
    expect(isReferenceBreakpoint(768)).toBe(false);
  });

  it("maps widths to breakpoint buckets including 320/720/1024/1440", () => {
    expect(getReferenceBreakpointBucket(319)).toBe("base");
    expect(getReferenceBreakpointBucket(320)).toBe(320);
    expect(getReferenceBreakpointBucket(719)).toBe(320);
    expect(getReferenceBreakpointBucket(720)).toBe(720);
    expect(getReferenceBreakpointBucket(1023)).toBe(720);
    expect(getReferenceBreakpointBucket(1024)).toBe(1024);
    expect(getReferenceBreakpointBucket(1439)).toBe(1024);
    expect(getReferenceBreakpointBucket(1440)).toBe(1440);
  });

  it("applies dense frame at supported widths", () => {
    expect(shouldApplyDenseFrame(319)).toBe(false);
    expect(shouldApplyDenseFrame(320)).toBe(true);
    expect(shouldApplyDenseFrame(1440)).toBe(true);
  });

  it("returns light tokens by default and preserves data-theme mode", () => {
    expect(getReferenceThemeTokens("light")).toMatchObject({
      bg: "#F4F5F8",
      surface: "#FFFFFF",
      side: "#FAFBFC",
      accent: REFERENCE_ACCENT,
    });
    expect(getReferenceThemeTokens("dark")).toMatchObject({
      bg: "#181B23",
      surface: "#232732",
      side: "#20242E",
      accent: REFERENCE_ACCENT,
    });
  });

  it("resolves active mode from data-theme attributes without overriding theme logic", () => {
    expect(getActiveReferenceThemeMode(mockRoot({ "data-theme-mode": "dark" }))).toBe("dark");
    expect(getActiveReferenceThemeMode(mockRoot({ "data-theme-mode": "light" }))).toBe("light");
    expect(getActiveReferenceThemeMode(mockRoot({ "data-theme-variant": "dark" }))).toBe("dark");
    expect(getActiveReferenceThemeMode(mockRoot({}, true))).toBe("dark");
    expect(getActiveReferenceThemeMode(null)).toBe("light");
  });
});
