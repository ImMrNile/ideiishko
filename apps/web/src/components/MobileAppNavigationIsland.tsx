import { useMemo } from "react";
import { useLocation, useRouter } from "@tanstack/react-router";

import type { AppRailItem } from "./AppRail";
import { AppNavigationIsland } from "./AppNavigationIsland";
import { railItemGlyphs } from "./AppRail";

const MOBILE_ROUTES = [
  { id: "home", label: "Главная", path: "/" },
  { id: "inbox", label: "Входящие", path: "/inbox" },
  { id: "spaces", label: "Пространства", path: "/spaces" },
  { id: "tasks", label: "Задачи", path: "/tasks" },
  { id: "pullRequests", label: "Ревью кода", path: "/pull-requests" },
  { id: "automations", label: "Автоматизации", path: "/automations" },
] as const;

/** The mobile sidebar lives inside a closed Sheet, so its rail cannot own global navigation. */
export function MobileAppNavigationIsland() {
  const router = useRouter();
  const pathname = useLocation({ select: (location) => location.pathname });
  const items = useMemo<ReadonlyArray<AppRailItem>>(
    () =>
      MOBILE_ROUTES.map((route) => ({
        id: route.id,
        label: route.label,
        active: route.id === "home" ? pathname === "/" : pathname.startsWith(route.path),
        badge: null,
        glyphs: railItemGlyphs(route.id),
        onSelect: () => {
          router.history.push(route.path);
        },
      })),
    [pathname, router],
  );
  return (
    <AppNavigationIsland
      items={items}
      shortcuts={[]}
      moreSlot={null}
      bottomItems={[]}
      bottomSlot={null}
    />
  );
}
