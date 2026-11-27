import type { RailItemId } from "~/appRail.logic";

export const APP_RAIL_LABEL_KEYS: Readonly<Record<RailItemId, string>> = {
  home: "common:home",
  inbox: "workspace:inbox",
  kanban: "chat:tasks",
  tasks: "chat:tasks",
  pullRequests: "chat:codeReview",
  automations: "common:automations",
  spaces: "common:spaces",
  studio: "common:hubs",
  settings: "common:settings",
};
