// FILE: appRailSlot.ts
// Purpose: Shared slot context for the AppRail/AppNavigationIsland portal.
//          Extracted to avoid circular imports between AppRail compatibility
//          exports and AppNavigationIsland.
// Layer: App shell component
// Exports: AppRailSlotContext, AppRailSlotProvider, useAppRailSlot

import { createContext, useContext } from "react";

export const AppRailSlotContext = createContext<HTMLElement | null>(null);

/** Provided by the route shell with the element the rail renders into. */
export const AppRailSlotProvider = AppRailSlotContext.Provider;

/** The element the rail renders into (null until the shell mounts); anchors rail popovers. */
export function useAppRailSlot(): HTMLElement | null {
  return useContext(AppRailSlotContext);
}
