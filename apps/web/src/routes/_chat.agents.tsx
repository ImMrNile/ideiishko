// FILE: _chat.agents.tsx
// Purpose: Central agent management surface inside the shared chat shell.
// Layer: Route
// Exports: Route

import { createFileRoute } from "@tanstack/react-router";

import { AgentControlPanel } from "~/components/agent/AgentControlPanel";
import { RouteInsetSurface } from "~/components/RouteInsetSurface";
import {
  CHAT_CONTENT_CARD_CLASS_NAME,
  CHAT_MAIN_VIEWPORT_SHELL_CLASS_NAME,
} from "~/components/chat/composerPickerStyles";
import { cn } from "~/lib/utils";

function AgentsRoute() {
  return (
    <div className={cn(CHAT_MAIN_VIEWPORT_SHELL_CLASS_NAME, CHAT_CONTENT_CARD_CLASS_NAME)}>
      <RouteInsetSurface>
        <div className="h-full overflow-y-auto">
          <div className="mx-auto w-full max-w-7xl px-4 pt-[calc(var(--app-top-strip-height,44px)+4.5rem)] pb-12 sm:px-6 lg:px-8">
            <AgentControlPanel />
          </div>
        </div>
      </RouteInsetSurface>
    </div>
  );
}

export const Route = createFileRoute("/_chat/agents")({
  component: AgentsRoute,
});
