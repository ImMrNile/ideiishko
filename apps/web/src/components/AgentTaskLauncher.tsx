import { useRouter } from "@tanstack/react-router";

import { ComposerPickerMenuPopup } from "~/components/chat/ComposerPickerMenuPopup";
import { Button } from "~/components/ui/button";
import { Menu, MenuGroup, MenuItem, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { useTranslation } from "~/i18n";
import { BotIcon } from "~/lib/icons";

import { IISHKO_OPEN_STUDIO_EVENT } from "./agentTaskLauncher.logic";
import { useAgentTaskDispatcher } from "./useAgentTaskDispatcher";

export function AgentTaskLauncher() {
  const { t } = useTranslation();
  const router = useRouter();
  const { dispatch, status, threadId } = useAgentTaskDispatcher();

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            className="gap-1.5 rounded-full px-3 py-2 text-ui-sm text-white/70 hover:bg-white/10 hover:!text-white"
            aria-label={t("common:agents")}
            disabled={status === "dispatching"}
          />
        }
      >
        <BotIcon className="size-4" />
        <span className="hidden whitespace-nowrap lg:inline">{t("common:agents")}</span>
      </MenuTrigger>
      <ComposerPickerMenuPopup align="center" side="bottom" sideOffset={6} className="w-64">
        <MenuGroup>
          <MenuItem
            onClick={() =>
              router.history.push(
                threadId ? `/agents?threadId=${encodeURIComponent(threadId)}` : "/agents",
              )
            }
          >
            {t("common:agentControlCenter")}
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            closeOnClick={false}
            disabled={!threadId || status === "dispatching"}
            onClick={() => void dispatch("review")}
          >
            {t("common:reviewProject")}
          </MenuItem>
          <MenuItem
            closeOnClick={false}
            disabled={!threadId || status === "dispatching"}
            onClick={() => void dispatch("continue")}
          >
            {t("common:continueTask")}
          </MenuItem>
          <MenuSeparator />
          <MenuItem onClick={() => window.dispatchEvent(new CustomEvent(IISHKO_OPEN_STUDIO_EVENT))}>
            {t("common:openStudio")}
          </MenuItem>
        </MenuGroup>
        {status === "accepted" ? (
          <p role="status" className="px-3 py-2 text-ui-xs text-muted-foreground">
            {t("common:taskAccepted")}
          </p>
        ) : status === "error" ? (
          <p role="alert" className="px-3 py-2 text-ui-xs text-destructive">
            {t("common:taskLaunchFailed")}
          </p>
        ) : null}
      </ComposerPickerMenuPopup>
    </Menu>
  );
}
