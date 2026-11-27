// FILE: _chat.spaces.tsx
// Purpose: Dedicated workspace/Space overview, separate from the Home chat surface.
// Layer: Route

import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";

import { RouteInsetSurface } from "~/components/RouteInsetSurface";
import { buildSpaceOverviews } from "~/components/spacesOverview.logic";
import { Button } from "~/components/ui/button";
import { useTranslation } from "~/i18n";
import { ArrowRightIcon, FolderIcon } from "~/lib/icons";
import { spaceDisplayName } from "~/lib/spaceGrouping";
import { useVoidSpace } from "~/voidSpaceStore";
import { useSpacesUiStore } from "~/spacesUiStore";
import { EMPTY_THREAD_IDS, useStore } from "~/store";

function SpacesRoute() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const spaces = useStore((state) => state.spaces);
  const projects = useStore((state) => state.projects);
  const threadIds = useStore((state) => state.threadIds ?? EMPTY_THREAD_IDS);
  const summaries = useStore((state) => state.sidebarThreadSummaryById);
  const voidSpace = useVoidSpace();
  const setActiveSpaceId = useSpacesUiStore((state) => state.setActiveSpaceId);
  const overviews = useMemo(
    () =>
      buildSpaceOverviews({
        spaces,
        projects,
        threads: Object.fromEntries(
          threadIds.flatMap((id) => {
            const summary = summaries[id];
            return summary ? [[id, summary]] : [];
          }),
        ),
      }),
    [projects, spaces, summaries, threadIds],
  );

  const openSpace = (spaceId: (typeof overviews)[number]["id"], threadId: string | null) => {
    setActiveSpaceId(spaceId);
    if (threadId) {
      void navigate({ to: "/$threadId", params: { threadId } });
    } else {
      void navigate({ to: "/" });
    }
  };

  return (
    <RouteInsetSurface>
      <div className="h-full overflow-y-auto" data-page="spaces">
        <div className="mx-auto w-full max-w-7xl px-4 pt-[calc(var(--app-top-strip-height,44px)+4.5rem)] pb-12 sm:px-6 lg:px-8">
          <header className="mb-8">
            <h1 className="text-2xl font-semibold text-foreground">{t("common:spaces")}</h1>
            <p className="mt-2 text-ui text-muted-foreground">
              {t("workspace:spacesOverviewDescription")}
            </p>
          </header>

          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {overviews.map((overview) => (
              <section
                key={overview.id ?? "void"}
                className="flex min-w-0 flex-col rounded-2xl border border-border bg-card/40 p-4 shadow-sm"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="truncate text-ui-lg font-semibold text-foreground">
                      {spaceDisplayName(overview.id, spaces, voidSpace, t)}
                    </h2>
                    <p className="mt-1 text-ui-xs text-muted-foreground">
                      {t("workspace:projectsShort", { count: overview.projectCount })}
                      {" · "}
                      {t("workspace:chatsShort", { count: overview.threadCount })}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={`${t("workspace:openSpace")}: ${spaceDisplayName(overview.id, spaces, voidSpace, t)}`}
                    onClick={() => openSpace(overview.id, overview.latestThreadId)}
                  >
                    <ArrowRightIcon aria-hidden />
                  </Button>
                </div>

                <div className="mt-4 flex flex-col gap-2">
                  {overview.projects.length === 0 ? (
                    <p className="text-ui-sm text-muted-foreground">
                      {t("workspace:noSpaceProjects")}
                    </p>
                  ) : (
                    overview.projects.map((project) => (
                      <button
                        key={project.id}
                        type="button"
                        className="flex min-w-0 items-center gap-3 rounded-xl border border-border/70 bg-background/60 px-3 py-2 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                        onClick={() => openSpace(overview.id, project.latestThreadId)}
                      >
                        <FolderIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-ui-sm font-medium text-foreground">
                            {project.name}
                          </span>
                          <span className="block truncate text-ui-xs text-muted-foreground">
                            {project.latestThreadTitle ?? project.cwd}
                          </span>
                        </span>
                        <span className="shrink-0 text-ui-xs text-muted-foreground">
                          {project.threadCount}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </section>
            ))}
          </div>
        </div>
      </div>
    </RouteInsetSurface>
  );
}

export const Route = createFileRoute("/_chat/spaces")({
  component: SpacesRoute,
});
