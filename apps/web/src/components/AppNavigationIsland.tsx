// FILE: AppNavigationIsland.tsx
// Purpose: Floating top navigation island for the rail layout, plus the editor
//          pane icon rail. Renders into the AppRail slot via portal so the route
//          shell owns placement; renders nothing until the slot mounts.
// Layer: App shell component
// Exports: AppNavigationIsland, AppNavigationIslandProps

import { useContext, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation, useParams, useRouter } from "@tanstack/react-router";

import type { RailItemId } from "~/appRail.logic";
import { useEditorRailStore } from "~/editorRailStore";
import { useTranslation } from "~/i18n";
import { CodeIcon, FolderIcon, GlobeIcon, SettingsIcon, TerminalIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { useRightDockStore } from "~/rightDockStore";
import type { RightDockHostId } from "~/rightDockStore.logic";

import { MediaWorkflowIsland } from "./media-workflow/MediaWorkflowIsland";
import { AgentTaskLauncher } from "./AgentTaskLauncher";
import { IishkoAccountFooterControl } from "./iishko/IishkoAccountFooterControl";
import { DesktopWindowControls } from "./DesktopWindowControls";
import { TasksCoachmark } from "./OneTimeCoachmark";
import type { AppRailItem, AppRailProps } from "./AppRail";
import { AppRailSlotContext } from "./appRailSlot";
import { APP_RAIL_LABEL_KEYS } from "./appRailLabels";

const WORKFLOW_EXIT_ROUTES: Partial<Record<RailItemId, string>> = {
  home: "/",
  inbox: "/inbox",
  kanban: "/kanban",
  tasks: "/tasks",
  pullRequests: "/pull-requests",
  automations: "/automations",
  settings: "/settings",
};

export type AppNavigationIslandProps = AppRailProps;

function NavGlyph({ item }: { item: AppRailItem }) {
  const Glyph = item.active ? item.glyphs.active : item.glyphs.idle;
  return <Glyph className="size-4" />;
}

function useNavigationLabel(item: AppRailItem) {
  const { t } = useTranslation();
  const labelKey = APP_RAIL_LABEL_KEYS[item.id as keyof typeof APP_RAIL_LABEL_KEYS];
  const itemLabel = labelKey ? t(labelKey) : item.label;
  return item.badge
    ? t("common:symbol9", { value0: itemLabel, value1: item.badge.accessibleLabel })
    : itemLabel;
}

function EditorRailButton({ item }: { item: AppRailItem }) {
  const label = useNavigationLabel(item);
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={item.active}
      title={label}
      data-app-rail-item={item.id}
      data-active={item.active ? "" : undefined}
      className={cn(
        "group relative flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-[color,background-color] duration-150 select-none focus-visible:ring-2 focus-visible:ring-[var(--color-input-border-focus)]/50 focus-visible:outline-none hover:bg-[var(--color-surface-hover)] hover:text-foreground",
        item.active && "bg-[var(--color-surface-hover)] text-foreground",
      )}
      onClick={item.onSelect}
      onMouseEnter={item.onMouseEnter}
      onFocus={item.onFocus}
    >
      <NavGlyph item={item} />
      {item.badge ? (
        <span
          aria-hidden
          className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-[var(--color-text-accent)]"
        />
      ) : null}
    </button>
  );
}

function TopNavigationButton({ item }: { item: AppRailItem }) {
  const label = useNavigationLabel(item);
  const pathname = useLocation({ select: (location) => location.pathname });
  const router = useRouter();
  const active = item.active && pathname !== "/workflow";

  const button = (
    <button
      type="button"
      aria-label={label}
      aria-current={active ? "page" : undefined}
      data-app-rail-item={item.id}
      data-active={active ? "" : undefined}
      className={cn(
        "group relative inline-flex h-8 shrink-0 items-center justify-center gap-2 rounded-full px-2.5 text-ui-sm transition-colors duration-150 select-none focus-visible:ring-2 focus-visible:ring-white/40 focus-visible:outline-none lg:px-3",
        active
          ? "bg-white/14 text-white shadow-sm ring-1 ring-inset ring-white/40"
          : "text-white/72 hover:bg-white/10 hover:text-white",
      )}
      onClick={() => {
        const exitRoute =
          pathname === "/workflow" ? WORKFLOW_EXIT_ROUTES[item.id as RailItemId] : undefined;
        if (exitRoute) {
          router.history.push(exitRoute);
        } else {
          item.onSelect();
        }
      }}
      onMouseEnter={item.onMouseEnter}
      onFocus={item.onFocus}
    >
      <NavGlyph item={item} />
      <span className="hidden whitespace-nowrap lg:inline">{label}</span>
      {item.badge ? (
        <span
          aria-hidden
          className="absolute top-1 right-1 size-1.5 rounded-full bg-[var(--color-text-accent)]"
        />
      ) : null}
    </button>
  );

  if (item.id === ("tasks" satisfies RailItemId)) {
    return <TasksCoachmark tooltip={label}>{button}</TasksCoachmark>;
  }
  return button;
}

export function AppNavigationIsland({
  items,
  shortcuts,
  moreSlot,
  bottomItems,
  onContextMenu,
}: AppNavigationIslandProps) {
  const { t } = useTranslation();
  const router = useRouter();
  const pathname = useLocation({ select: (location) => location.pathname });
  const slot = useContext(AppRailSlotContext);
  const editorItems = useEditorRailStore((state) => state.items);
  const threadId = useParams({ strict: false, select: (params) => params.threadId });
  const openDockPane = useRightDockStore((state) => state.openPane);
  const fixedItems = items.filter((item) => item.id !== "studio");
  const [bodyPortalHost, setBodyPortalHost] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    if (slot || typeof document === "undefined") return;
    const host = document.createElement("div");
    host.dataset.appTopNotchPortal = "";
    document.body.appendChild(host);
    setBodyPortalHost(host);
    return () => {
      host.remove();
      setBodyPortalHost(null);
    };
  }, [slot]);

  useEffect(() => {
    document.body.dataset.appTopNotchMounted = "true";
    return () => {
      delete document.body.dataset.appTopNotchMounted;
    };
  }, []);

  const content = (
    <>
      <nav
        aria-label={t("common:primary")}
        onContextMenu={onContextMenu}
        data-app-top-navigation=""
        data-app-top-notch=""
        className="group no-drag fixed top-0 left-1/2 z-[300] flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center justify-start gap-0.5 overflow-visible rounded-b-[1.25rem] rounded-t-none border border-t-0 border-white/10 bg-[#1a1a1a] px-2 py-1 font-system-ui shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
      >
        <div
          data-app-top-notch-content=""
          className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]"
        >
          <button
            type="button"
            aria-label={items.find((item) => item.id === "home")?.label ?? "ИИШКО"}
            className="mr-0.5 shrink-0 rounded-full px-1.5 text-ui-lg font-black tracking-tight text-white/90"
            onClick={items.find((item) => item.id === "home")?.onSelect}
          >
            И.
          </button>
          <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-white/12" />
          <span
            aria-label="IISHKO"
            className="hidden shrink-0 px-1 text-ui-lg font-semibold tracking-tight text-white/90 xl:inline"
          >
            ИИШКО
          </span>
          <MediaWorkflowIsland />
          <AgentTaskLauncher />
          {fixedItems.map((item) => (
            <TopNavigationButton key={item.id} item={item} />
          ))}
          {bottomItems.map((item) => (
            <TopNavigationButton key={item.id} item={item} />
          ))}
          {[
            { kind: "file" as const, label: t("chat:file"), Icon: CodeIcon },
            { kind: "terminal" as const, label: t("chat:terminal"), Icon: TerminalIcon },
            { kind: "browser" as const, label: t("computer:browser"), Icon: GlobeIcon },
          ].map(({ kind, label, Icon }) => (
            <button
              key={kind}
              type="button"
              aria-label={label}
              title={label}
              disabled={!threadId}
              className="flex size-8 shrink-0 items-center justify-center rounded-full text-white/70 transition-colors duration-150 hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/40 focus-visible:outline-none disabled:opacity-40"
              onClick={() => {
                if (!threadId) return;
                openDockPane(
                  threadId as RightDockHostId,
                  kind === "file" ? { kind, filePath: null } : { kind },
                );
              }}
            >
              <Icon className="size-4" />
            </button>
          ))}
          <div className="ml-1 flex shrink-0 items-center gap-1 border-l border-white/10 pl-1 [&_button]:text-white/70">
            <IishkoAccountFooterControl
              inIsland
              buttonClassName="text-white/70 hover:bg-white/10 hover:text-white"
            />
          </div>
          <button
            type="button"
            aria-label={t("workspace:explorer")}
            title={t("workspace:explorer")}
            disabled={!threadId}
            className="ml-0.5 flex size-8 shrink-0 items-center justify-center rounded-full text-white/70 transition-colors duration-150 hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/40 focus-visible:outline-none disabled:opacity-40"
            onClick={() => {
              if (threadId) openDockPane(threadId as RightDockHostId, { kind: "explorer" });
            }}
          >
            <FolderIcon className="size-4" />
          </button>
          <button
            type="button"
            aria-label={t("workspace:toast_settings")}
            title={t("workspace:toast_settings")}
            data-app-rail-item="settings"
            data-active={pathname === "/settings" ? "" : undefined}
            className={cn(
              "flex size-8 shrink-0 items-center justify-center rounded-full transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-white/40 focus-visible:outline-none",
              pathname === "/settings"
                ? "bg-white/14 text-white ring-1 ring-inset ring-white/40"
                : "text-white/70 hover:bg-white/10 hover:text-white",
            )}
            onClick={() => router.history.push("/settings")}
          >
            <SettingsIcon className="size-4" />
          </button>
        </div>
        <div
          data-app-window-controls=""
          className="ml-1 flex shrink-0 items-center border-l border-white/10 pl-1"
        >
          <DesktopWindowControls className="h-7 [&_button]:h-7 [&_button]:w-8 [&_button]:text-white/70" />
        </div>
      </nav>
    </>
  );
  if (typeof document === "undefined") return content;
  return createPortal(content, slot ?? bodyPortalHost ?? document.body);
}
