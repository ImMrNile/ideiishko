export type ReferenceThemeMode = "light" | "dark";

export const REFERENCE_BREAKPOINTS = [320, 720, 1024, 1440] as const;
export type ReferenceBreakpoint = (typeof REFERENCE_BREAKPOINTS)[number];

export const REFERENCE_ACCENT = "#6366F1";

export interface ReferenceThemeTokens {
  bg: string;
  surface: string;
  side: string;
  accent: string;
  border: string;
  radius: string;
}

const LIGHT_TOKENS: ReferenceThemeTokens = {
  bg: "#F4F5F8",
  surface: "#FFFFFF",
  side: "#FAFBFC",
  accent: REFERENCE_ACCENT,
  border: "1px",
  radius: "calc(var(--radius) * 0.6)",
};

const DARK_TOKENS: ReferenceThemeTokens = {
  bg: "#181B23",
  surface: "#232732",
  side: "#20242E",
  accent: REFERENCE_ACCENT,
  border: "1px",
  radius: "calc(var(--radius) * 0.6)",
};

export function getReferenceThemeTokens(mode: ReferenceThemeMode): ReferenceThemeTokens {
  return mode === "dark" ? { ...DARK_TOKENS } : { ...LIGHT_TOKENS };
}

export function getActiveReferenceThemeMode(
  root: Pick<Element, "getAttribute" | "classList"> | null | undefined,
): ReferenceThemeMode {
  if (!root) return "light";
  const attr = root.getAttribute("data-theme-mode");
  if (attr === "dark") return "dark";
  if (attr === "light") return "light";
  const variant = root.getAttribute("data-theme-variant");
  if (variant === "dark") return "dark";
  if (variant === "light") return "light";
  if (root.classList?.contains("dark")) return "dark";
  return "light";
}

export function isReferenceBreakpoint(width: number): width is ReferenceBreakpoint {
  return (REFERENCE_BREAKPOINTS as readonly number[]).includes(width);
}

export function getReferenceBreakpointBucket(width: number): "base" | ReferenceBreakpoint {
  if (width >= 1440) return 1440;
  if (width >= 1024) return 1024;
  if (width >= 720) return 720;
  if (width >= 320) return 320;
  return "base";
}

export function shouldApplyDenseFrame(width: number): boolean {
  return width >= 320;
}
