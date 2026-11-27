import { ProjectId, SpaceId, ThreadId } from "@iishko/contracts";
import { describe, expect, it } from "vitest";

import type { Project, SidebarThreadSummary, Space } from "~/types";
import { buildSpaceOverviews } from "./spacesOverview.logic";

const work = SpaceId.makeUnsafe("space-work");
const projectId = ProjectId.makeUnsafe("project-app");
const threadId = ThreadId.makeUnsafe("thread-app");

describe("buildSpaceOverviews", () => {
  it("groups projects and recent chats by Space instead of flattening them into Home", () => {
    const result = buildSpaceOverviews({
      spaces: [{ id: work, name: "Work" } as Space],
      projects: [
        {
          id: projectId,
          name: "App",
          cwd: "/work/app",
          spaceId: work,
          localName: null,
        } as Project,
      ],
      threads: {
        [threadId]: {
          id: threadId,
          projectId,
          title: "Implement Spaces",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
          archivedAt: null,
        } as SidebarThreadSummary,
      },
    });

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: work,
      projectCount: 1,
      threadCount: 1,
      latestThreadId: threadId,
    });
    expect(result[0]?.projects[0]).toMatchObject({
      id: projectId,
      name: "App",
      latestThreadTitle: "Implement Spaces",
    });
  });

  it("keeps unfiled projects in a separate Void group", () => {
    const result = buildSpaceOverviews({
      spaces: [],
      projects: [{ id: projectId, name: "Loose", cwd: "/loose", localName: null } as Project],
      threads: {},
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.id).toBeNull();
    expect(result[0]?.projectCount).toBe(1);
  });
});
