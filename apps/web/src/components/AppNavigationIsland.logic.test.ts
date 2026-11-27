import { describe, expect, it } from "vitest";

import type { AppRailItem } from "./AppRail";
import { filterRailFixedItems } from "./AppNavigationIsland.logic";

const makeItem = (id: string): AppRailItem => ({
  id,
  glyphs: { idle: () => null, active: () => null } as unknown as AppRailItem["glyphs"],
  label: id,
  badge: null,
  active: false,
  onSelect: () => {},
});

describe("filterRailFixedItems", () => {
  const items = [makeItem("a"), makeItem("b"), makeItem("c")];

  it("returns all items when no fixed ids provided", () => {
    expect(filterRailFixedItems(items)).toBe(items);
  });

  it("returns all items when fixed ids set is empty", () => {
    expect(filterRailFixedItems(items, new Set())).toBe(items);
  });

  it("filters to fixed ids preserving item order", () => {
    const result = filterRailFixedItems(items, new Set(["c", "a"]));
    expect(result.map((item) => item.id)).toEqual(["a", "c"]);
  });
});
