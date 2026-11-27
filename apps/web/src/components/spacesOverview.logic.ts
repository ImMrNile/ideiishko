// FILE: spacesOverview.logic.ts
// Purpose: Build the dedicated Spaces overview instead of mirroring the Home chat list.
// Layer: Spaces presentation logic

import type { ProjectId, SpaceId, ThreadId } from "@iishko/contracts";
import type { Project, SidebarThreadSummary, Space } from "~/types";

export interface SpaceProjectOverview {
  id: ProjectId;
  name: string;
  cwd: string;
  threadCount: number;
  latestThreadId: ThreadId | null;
  latestThreadTitle: string | null;
  updatedAt: string;
}

export interface SpaceOverview {
  id: SpaceId | null;
  projects: SpaceProjectOverview[];
  projectCount: number;
  threadCount: number;
  latestThreadId: ThreadId | null;
  updatedAt: string;
}

function projectName(project: Project): string {
  return (
    project.localName ?? project.name ?? project.remoteName ?? project.folderName ?? project.cwd
  );
}

export function buildSpaceOverviews(input: {
  spaces: readonly Space[];
  projects: readonly Project[];
  threads: Readonly<Record<string, SidebarThreadSummary>>;
}): SpaceOverview[] {
  const threads = Object.values(input.threads).filter((thread) => !(thread.archivedAt ?? null));
  const build = (spaceId: SpaceId | null): SpaceOverview | null => {
    const projects = input.projects
      .filter((project) => (project.spaceId ?? null) === spaceId)
      .map((project) => {
        const projectThreads = threads
          .filter((thread) => thread.projectId === project.id)
          .sort((left, right) =>
            (right.updatedAt ?? right.createdAt).localeCompare(left.updatedAt ?? left.createdAt),
          );
        const latest = projectThreads[0];
        return {
          id: project.id,
          name: projectName(project),
          cwd: project.cwd,
          threadCount: projectThreads.length,
          latestThreadId: latest?.id ?? null,
          latestThreadTitle: latest?.title ?? null,
          updatedAt:
            latest?.updatedAt ?? latest?.createdAt ?? project.updatedAt ?? project.createdAt ?? "",
        };
      })
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    const latest = projects[0];
    return {
      id: spaceId,
      projects,
      projectCount: projects.length,
      threadCount: projects.reduce((sum, project) => sum + project.threadCount, 0),
      latestThreadId: latest?.latestThreadId ?? null,
      updatedAt: latest?.updatedAt ?? "",
    };
  };

  const result = input.spaces.map((space) => build(space.id)).filter((space) => space !== null);
  const unfiled = build(null);
  if (unfiled && (unfiled.projectCount > 0 || result.length === 0)) result.push(unfiled);
  return result;
}
