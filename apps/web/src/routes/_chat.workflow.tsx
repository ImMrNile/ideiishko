import { createFileRoute } from "@tanstack/react-router";

import { MediaWorkflowIsland } from "../components/media-workflow/MediaWorkflowIsland";

export const Route = createFileRoute("/_chat/workflow")({
  component: WorkflowRoute,
});

function WorkflowRoute() {
  return <MediaWorkflowIsland mode="route" />;
}
