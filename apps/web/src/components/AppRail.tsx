// FILE: AppRail.tsx
// Purpose: Compatibility surface for the rail navigation redesign. Keeps the
//          historical AppRail exports so existing imports and tests continue to
//          work, while rendering the new floating AppNavigationIsland.
// Layer: App shell component
// Exports: AppRail, AppRailItem, AppRailPortal, AppRailSlotProvider, useAppRailSlot,
//          rail glyph helpers and APP_RAIL_GLYPH_CLASS_NAME

import type { ComponentType, MouseEvent, ReactNode } from "react";

import type { RailItemId } from "~/appRail.logic";
import { createCentralIconComponent } from "~/lib/central-icons";
import {
  ClockIcon,
  CodeReviewIcon,
  EllipsisIcon,
  FoldersIcon,
  HomeIcon,
  HubIcon,
  InboxIcon,
  TasksIcon,
} from "~/lib/icons";
import { projectAppearanceKey, type ProjectAppearance } from "~/lib/projectAppearance";
import { cn } from "~/lib/utils";
import { SIDEBAR_ROW_ACTIVE_CLASS_NAME, SIDEBAR_ROW_HOVER_CLASS_NAME } from "~/sidebarRowStyles";

import { ProjectSidebarIcon } from "./ProjectSidebarIcon";
import type { SidebarActionBadge } from "./Sidebar.logic";
import { SidebarIconButton } from "./SidebarIconButton";
import { AppNavigationIsland } from "./AppNavigationIsland";

export interface AppRailProps {
  readonly items: ReadonlyArray<AppRailItem>;
  readonly shortcuts: ReadonlyArray<AppRailItem>;
  readonly moreSlot?: ReactNode;
  readonly bottomItems: ReadonlyArray<AppRailItem>;
  readonly bottomSlot?: ReactNode;
  readonly onContextMenu?: ((event: MouseEvent<HTMLElement>) => void) | undefined;
}

type RailGlyph = ComponentType<{ className?: string }>;
/** A rail button's glyph pair: outline at rest, filled while active (like Codex). */
export type AppRailGlyphs = { readonly idle: RailGlyph; readonly active: RailGlyph };

export interface AppRailItem {
  readonly id: RailItemId | string;
  /** Outline and filled glyphs; active rail items render the filled glyph. */
  readonly glyphs: AppRailGlyphs;
  /** Used for the tooltip and the screen-reader label. */
  readonly label: string;
  /** The item-local signal the sidebar already computes (count, dot, status). */
  readonly badge: SidebarActionBadge | null;
  readonly active: boolean;
  readonly onSelect: () => void;
  /** Optional hover/focus prewarm hook for route items. */
  readonly onMouseEnter?: (() => void) | undefined;
  readonly onFocus?: (() => void) | undefined;
}

export const APP_RAIL_GLYPH_CLASS_NAME = "size-[1.125rem]";
export { APP_RAIL_LABEL_KEYS } from "./appRailLabels";

// Glyph components are cached so a shortcut keeps one component identity across renders.
const glyphCache = new Map<string, AppRailGlyphs>();

/** Rail glyphs for a Central icon name (rail items and Space shortcuts). */
export function railCentralGlyphs(name: string): AppRailGlyphs {
  const cacheKey = `central:${name}`;
  const cached = glyphCache.get(cacheKey);
  if (cached) return cached;
  const glyphs = {
    idle: createCentralIconComponent(name),
    active: createCentralIconComponent(name, "fill"),
  };
  glyphCache.set(cacheKey, glyphs);
  return glyphs;
}

/** Rail glyphs for a project shortcut: the same glyph its sidebar row shows. */
export function railProjectGlyphs(
  cwd: string,
  appearance: ProjectAppearance | null,
): AppRailGlyphs {
  const cacheKey = `project:${cwd}:${projectAppearanceKey(appearance)}`;
  const cached = glyphCache.get(cacheKey);
  if (cached) return cached;
  function ProjectRailGlyph({ className }: { className?: string }) {
    return (
      <ProjectSidebarIcon
        cwd={cwd}
        expanded={false}
        appearance={appearance}
        {...(className ? { glyphClassName: className } : {})}
      />
    );
  }
  const glyphs = { idle: ProjectRailGlyph, active: ProjectRailGlyph };
  glyphCache.set(cacheKey, glyphs);
  return glyphs;
}

/** A rail item whose glyph has no solid twin: the same icon at rest and while active. */
const sameGlyphs = (glyph: RailGlyph): AppRailGlyphs => ({ idle: glyph, active: glyph });
export const RAIL_MORE_GLYPHS = sameGlyphs(EllipsisIcon);

type HugeiconRailItemId =
  | "home"
  | "inbox"
  | "pullRequests"
  | "automations"
  | "tasks"
  | "spaces"
  | "studio";

const RAIL_HUGEICON_GLYPHS: Record<HugeiconRailItemId, AppRailGlyphs> = {
  home: sameGlyphs(HomeIcon),
  inbox: sameGlyphs(InboxIcon),
  pullRequests: sameGlyphs(CodeReviewIcon),
  automations: sameGlyphs(ClockIcon),
  tasks: sameGlyphs(TasksIcon),
  spaces: sameGlyphs(FoldersIcon),
  studio: sameGlyphs(HubIcon),
};

const RAIL_ITEM_GLYPH_NAMES: Record<Exclude<RailItemId, HugeiconRailItemId | "kanban">, string> = {
  settings: "IconSettings-3",
};

const RailKanbanGlyph = createCentralIconComponent("IconKanban");

export function railItemGlyphs(id: RailItemId): AppRailGlyphs {
  if (id in RAIL_HUGEICON_GLYPHS) {
    return RAIL_HUGEICON_GLYPHS[id as HugeiconRailItemId];
  }
  if (id === "kanban") {
    return { idle: RailKanbanGlyph, active: RailKanbanGlyph };
  }
  return railCentralGlyphs(
    RAIL_ITEM_GLYPH_NAMES[id as Exclude<RailItemId, HugeiconRailItemId | "kanban">],
  );
}

export function appRailButtonClassName(active: boolean): string {
  return cn(
    "group relative flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-[color,background-color] duration-150 select-none focus-visible:ring-2 focus-visible:ring-[var(--color-input-border-focus)]/50 focus-visible:outline-none",
    SIDEBAR_ROW_HOVER_CLASS_NAME,
    active && SIDEBAR_ROW_ACTIVE_CLASS_NAME,
    active && "text-[var(--color-text-foreground)]",
  );
}

export function AppRailButton({ item }: { item: AppRailItem }) {
  const Glyph = item.active ? item.glyphs.active : item.glyphs.idle;
  return (
    <SidebarIconButton
      icon={Glyph}
      label={item.label}
      tooltip={item.label}
      aria-pressed={item.active}
      aria-current={item.active ? "page" : undefined}
      data-app-rail-item={item.id}
      data-active={item.active ? "" : undefined}
      className={appRailButtonClassName(item.active)}
      onClick={item.onSelect}
      onMouseEnter={item.onMouseEnter}
      onFocus={item.onFocus}
    >
      <Glyph className={APP_RAIL_GLYPH_CLASS_NAME} />
      {item.badge ? (
        <span
          aria-hidden
          className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-[var(--color-text-accent)]"
        />
      ) : null}
    </SidebarIconButton>
  );
}

export function AppRail(props: AppRailProps) {
  return <AppNavigationIsland {...props} />;
}

export { AppRailSlotProvider, useAppRailSlot } from "./appRailSlot";

/** Renders the rail into the shell's slot; nothing until the slot is mounted. */
export function AppRailPortal(props: AppRailProps) {
  return <AppRail {...props} />;
}
