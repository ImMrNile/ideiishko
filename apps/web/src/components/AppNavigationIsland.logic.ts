// FILE: AppNavigationIsland.logic.ts
// Purpose: Pure helpers for AppNavigationIsland rail item filtering.
// Layer: Web shell logic
// Exports: filterRailFixedItems

import type { AppRailItem } from "./AppRail";

/** Pure: filter rail items to the fixed set, preserving order. Empty/undefined set means all. */
export function filterRailFixedItems(
  items: ReadonlyArray<AppRailItem>,
  fixedItemIds?: ReadonlySet<string>,
): ReadonlyArray<AppRailItem> {
  if (!fixedItemIds || fixedItemIds.size === 0) return items;
  return items.filter((item) => fixedItemIds.has(item.id));
}
