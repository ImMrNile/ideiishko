// FILE: WorkspaceToolSettingsPanel.tsx
// Purpose: Descriptive, actionable Settings destinations for workspace tool areas.
// Layer: Settings panel

import { useRouter } from "@tanstack/react-router";

import { useTranslation } from "~/i18n";
import type { SettingsSectionId } from "~/settingsNavigation";
import { Button } from "../ui/button";
import { SettingsSection } from "./SettingsPanelPrimitives";

type ToolSection = "search" | "browser" | "console" | "files" | "code";

const TOOL_DESTINATIONS: Record<
  ToolSection,
  { label: string; description: string; target: string }
> = {
  search: {
    label: "settings:nav_search",
    description: "settings:searchToolsDescription",
    target: "/agents",
  },
  browser: {
    label: "settings:nav_browser",
    description: "settings:browserToolsDescription",
    target: "/settings?section=integrations",
  },
  console: {
    label: "settings:nav_console",
    description: "settings:consoleToolsDescription",
    target: "/settings?section=advanced",
  },
  files: {
    label: "settings:nav_files",
    description: "settings:filesToolsDescription",
    target: "/",
  },
  code: {
    label: "settings:nav_code",
    description: "settings:codeToolsDescription",
    target: "/",
  },
};

export function WorkspaceToolSettingsPanel({ section }: { section: SettingsSectionId }) {
  const { t } = useTranslation();
  const router = useRouter();
  const destination = TOOL_DESTINATIONS[section as ToolSection] ?? TOOL_DESTINATIONS.code;
  return (
    <SettingsSection title={destination.label}>
      <p className="text-ui text-muted-foreground">{t(destination.description)}</p>
      <div>
        <Button onClick={() => router.history.push(destination.target)}>
          {t("settings:goToSection", { section: t(destination.label) })}
        </Button>
      </div>
    </SettingsSection>
  );
}
