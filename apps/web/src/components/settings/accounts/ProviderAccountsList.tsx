// FILE: ProviderAccountsList.tsx
// Purpose: One agent's card on the Accounts page: every account with its status,
//          identity, usage, and enable switch, plus Import directory and Add account.
// Layer: Settings UI
// Exports: ProviderAccountsList

import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderInstanceConfig,
  type ProviderInstanceConfigMap,
  type ProviderInstanceId,
  type ProviderKind,
  type ServerProviderStatus,
  type ServerProviderUsageSnapshot,
} from "@iishko/contracts";
import { providerImportedDirectoryConfig } from "@iishko/shared/providerInstances";
import { useState } from "react";

import {
  getProviderInstanceOptions,
  removeManageableProviderInstance,
  type AppSettings,
  type ProviderInstanceOption,
} from "~/appSettings";
import { resolveProviderUsageSummary } from "~/hooks/useProviderUsageSummary";
import { useTranslation } from "~/i18n";
import { ChevronRightIcon, FolderOpenIcon, PlusIcon } from "~/lib/icons";
import { providerAccountIdentityLabel } from "~/lib/providerInstancePresentation";
import {
  type ProviderAccountStatusSummary,
  providerAccountNeedsSignIn,
  providerAccountStatusSummary,
} from "~/lib/providerSetupStatus";
import { deriveProviderUsageDisplayRows } from "~/lib/providerUsageDisplay";
import { rateLimitWindowDisplayLabel } from "~/lib/rateLimits";
import { cn } from "~/lib/utils";
import { ensureNativeApi } from "~/nativeApi";
import { providerAccountAnchorId, providerAccountsSectionId } from "~/settingsNavigation";
import {
  SETTINGS_CARD_CLASS_NAME,
  SETTINGS_STACKED_ROWS_DIVIDER_CLASS_NAME,
} from "~/settingsPanelStyles";

import { ProviderAccountAvatar } from "../../ProviderAccountMark";
import { Button } from "../../ui/button";
import { IconButton } from "../../ui/icon-button";
import { StatusChip } from "../../ui/status-chip";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import { Switch } from "../../ui/switch";
import { toastManager } from "../../ui/toast";
import {
  PROVIDER_VISIBILITY_OPTIONS,
  providerInstanceLaunchConfigFor,
} from "../providers/providerInstallSettings";
import { SettingsListRow, SettingsSectionShell } from "../SettingsPanelPrimitives";
import { AddProviderAccountDialog, type AddProviderAccountInput } from "./AddProviderAccountDialog";
import {
  createProviderAccountInstance,
  hasCustomOpenAiCredentials,
  providerAccountIdentityFields,
} from "./providerAccountCreation";
import {
  ACCOUNT_STATUS_DOT_CLASS_NAME,
  DefaultAccountBadge,
  providerInstanceUpdater,
  useProviderAccountSignIn,
} from "./providerAccountShared";

export function ProviderAccountsList(props: {
  provider: ProviderKind;
  providerStatusByInstance: ReadonlyMap<string, ServerProviderStatus>;
  /** Usage snapshots by account, fetched once for the whole Accounts page. */
  usageByInstance: ReadonlyMap<string, ServerProviderUsageSnapshot>;
  settings: AppSettings;
  updateSettings: (patch: Partial<AppSettings>) => void;
  updateSettingsAndWait: (patch: Partial<AppSettings>) => Promise<void>;
  /** Opens an account's detail view. */
  onOpenAccount: (instanceId: string) => void;
}) {
  const { t } = useTranslation();

  const provider = props.provider;
  const providerLabel = PROVIDER_DISPLAY_NAMES[provider];
  const allAccounts = getProviderInstanceOptions(props.settings);
  // Default first, then the provider's other accounts by name.
  const accounts = allAccounts.filter((account) => account.provider === provider);
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const { startSignIn, startingSignIn, signInDialog } = useProviderAccountSignIn(
    props.updateSettingsAndWait,
  );
  const updateInstance = providerInstanceUpdater(props.settings, props.updateSettings);

  const updateInstances = (next: Record<string, ProviderInstanceConfig>) => {
    props.updateSettings({ providerInstances: next as ProviderInstanceConfigMap });
  };
  const addAccount = (input: AddProviderAccountInput) => {
    const hasCustomOpenAiProvider = hasCustomOpenAiCredentials(input);
    updateInstances({
      ...props.settings.providerInstances,
      [input.instanceId]: createProviderAccountInstance(input, props.settings),
    });
    toastManager.add({
      type: "success",
      title: t("settings:accountAdded"),
      description: t("settings:accountWasAdded", {
        value0: PROVIDER_DISPLAY_NAMES[input.provider],
        value1: input.displayName || input.instanceId,
      }),
    });
    // A new account has no sign-in yet unless it points at a folder that already has
    // one, so adding goes straight on to signing in.
    const hasExistingConfiguration =
      hasCustomOpenAiProvider ||
      Object.values(input.config).some((value) => value.trim().length > 0);
    if (!hasExistingConfiguration) {
      void startSignIn({
        instanceId: input.instanceId as ProviderInstanceId,
        provider: input.provider,
        driver: input.provider,
        label: input.displayName || input.instanceId,
        enabled: true,
        isDefault: false,
        supported: true,
      });
    }
  };
  const nextImportedInstanceId = () => {
    const prefix = provider === "claudeAgent" ? "claude" : provider;
    const existingIds = new Set(allAccounts.map((option) => String(option.instanceId)));
    let index = 2;
    while (existingIds.has(`${prefix}_${index}`)) index += 1;
    return `${prefix}_${index}`;
  };
  const importInstance = async () => {
    const selectedDirectory = await ensureNativeApi().dialogs.pickFolder();
    if (!selectedDirectory) return;
    // Derived accounts share this namespace with explicit entries. Reusing a
    // derived id would mutate that account instead of creating a new one.
    const instanceId = nextImportedInstanceId();
    const directoryName = selectedDirectory.split(/[\\/]/).filter(Boolean).at(-1);
    updateInstances({
      ...props.settings.providerInstances,
      [instanceId]: {
        driver: provider,
        displayName: directoryName || `${providerLabel} imported`,
        enabled: true,
        config: {
          ...providerInstanceLaunchConfigFor(provider, props.settings),
          ...providerImportedDirectoryConfig(provider, selectedDirectory),
        },
      },
    });
    toastManager.add({
      type: "success",
      title: t("settings:accountImported", { value0: providerLabel }),
      description: t("settings:iishkoReferencesTheSelectedDirectoryNoFilesWereMoved"),
    });
  };

  const [accountPendingDelete, setAccountPendingDelete] = useState<ProviderInstanceOption | null>(
    null,
  );

  const removeAccount = (account: ProviderInstanceOption) => {
    if (!account.isDefault) setAccountPendingDelete(account);
  };

  const confirmDeleteAccount = () => {
    if (!accountPendingDelete) return;
    props.updateSettings(
      removeManageableProviderInstance(props.settings, accountPendingDelete.instanceId),
    );
    toastManager.add({
      type: "success",
      title: t("settings:accountDeleted", { value0: accountPendingDelete.label }),
    });
    setAccountPendingDelete(null);
  };

  const renderListRow = (account: ProviderInstanceOption) => {
    const instanceId = String(account.instanceId);
    const liveStatus = props.providerStatusByInstance.get(instanceId);
    const usageSnapshot = props.usageByInstance.get(instanceId);
    const status = providerAccountStatusSummary(
      { status: liveStatus, enabled: account.enabled, usageSnapshot },
      t,
    );
    const identity = providerAccountIdentityLabel(liveStatus);
    const planName =
      usageSnapshot && (usageSnapshot.status ?? "ok") === "ok" ? usageSnapshot.planName : undefined;
    const needsSignIn = providerAccountNeedsSignIn({
      status: liveStatus,
      enabled: account.enabled,
    });
    return (
      <div
        key={instanceId}
        id={providerAccountAnchorId(instanceId)}
        role="listitem"
        className={cn("scroll-mt-24", !account.enabled && "opacity-60")}
      >
        <SettingsListRow
          leading={<ProviderAccountAvatar provider={provider} accentColor={account.accentColor} />}
          title={
            <button
              type="button"
              aria-label={t("settings:select", { value0: account.label })}
              className="flex min-w-0 cursor-pointer items-center gap-2 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--color-border-focus)]"
              onClick={() => props.onOpenAccount(instanceId)}
            >
              <span className="truncate">{account.label}</span>
              {account.isDefault && accounts.length > 1 ? <DefaultAccountBadge /> : null}
            </button>
          }
          description={
            <span className="flex min-w-0 flex-col gap-0.5 text-ui-sm">
              <ProviderInstanceStatusLine status={status} />
              {identity || planName ? (
                <span className="truncate">{[identity, planName].filter(Boolean).join(" · ")}</span>
              ) : null}
              {usageSnapshot ? <ProviderAccountUsageSummary snapshot={usageSnapshot} /> : null}
            </span>
          }
          actions={
            <>
              {needsSignIn ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={startingSignIn}
                  aria-label={t("settings:signInTo2", { value0: account.label })}
                  onClick={() => void startSignIn(account)}
                >
                  {t("chat:providerModelPicker_signIn")}
                </Button>
              ) : null}
              <Button
                type="button"
                size="xs"
                variant="ghost"
                aria-label={t("settings:accounts_editAccount", { value0: account.label })}
                onClick={() => props.onOpenAccount(instanceId)}
              >
                {t("workspace:edit")}
              </Button>
              {!account.isDefault ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="text-destructive"
                  aria-label={t("settings:accounts_deleteAccount", { value0: account.label })}
                  onClick={() => removeAccount(account)}
                >
                  {t("workspace:edit_remove")}
                </Button>
              ) : null}
              <Switch
                checked={account.enabled}
                onCheckedChange={(enabled) =>
                  updateInstance(account.instanceId, { enabled: Boolean(enabled) })
                }
                aria-label={t("workspace:enable", { value0: account.label })}
              />
              <IconButton
                label={t("settings:accounts_openAccount", { value0: account.label })}
                onClick={() => props.onOpenAccount(instanceId)}
              >
                <ChevronRightIcon className="size-4" />
              </IconButton>
            </>
          }
        />
      </div>
    );
  };

  return (
    <>
      <SettingsSectionShell
        id={providerAccountsSectionId(provider)}
        title={providerLabel}
        translateTitle={false}
        action={
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={importInstance}
              disabled={typeof window === "undefined" || !window.desktopBridge}
              title={
                typeof window === "undefined" || !window.desktopBridge
                  ? t("settings:directoryImportIsAvailableInTheIishkoDesktopApp")
                  : t("settings:useAnExistingDirectoryAsANewAccountWithout", {
                      value0: providerLabel,
                    })
              }
            >
              <FolderOpenIcon className="size-3.5" />
              {t("settings:importDirectory")}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => setAddDialogOpen(true)}
            >
              <PlusIcon className="size-3.5" />
              {t("settings:addAccount")}
            </Button>
          </div>
        }
      >
        <div
          role="list"
          aria-label={t("settings:accounts2", { value0: providerLabel })}
          tabIndex={0}
          className={cn(
            "max-h-[min(32rem,70dvh)] overflow-y-auto overscroll-contain outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--color-border-focus)]",
            SETTINGS_CARD_CLASS_NAME,
            SETTINGS_STACKED_ROWS_DIVIDER_CLASS_NAME,
          )}
        >
          {accounts.map(renderListRow)}
        </div>

        {signInDialog}
        <AddProviderAccountDialog
          open={addDialogOpen}
          onOpenChange={setAddDialogOpen}
          providers={PROVIDER_VISIBILITY_OPTIONS.filter(
            (option) => !props.settings.disabledProviders.includes(option.provider),
          ).map((option) => ({
            provider: option.provider,
            label: option.title,
          }))}
          initialProvider={provider}
          // Includes accounts of a missing driver, which the list does not show.
          existingIds={
            new Set([
              ...allAccounts.map((option) => String(option.instanceId)),
              ...Object.keys(props.settings.providerInstances),
            ])
          }
          configFieldsFor={providerAccountIdentityFields}
          onAdd={addAccount}
        />
      </SettingsSectionShell>
      <Dialog
        open={accountPendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setAccountPendingDelete(null);
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{t("settings:deleteAccount")}</DialogTitle>
            <DialogDescription>
              {t("settings:deleteAccountConfirmation", {
                value0: accountPendingDelete?.label ?? "",
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setAccountPendingDelete(null)}>
              {t("common:cancel")}
            </Button>
            <Button type="button" variant="destructive" onClick={confirmDeleteAccount}>
              {t("workspace:edit_remove")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}

// "5h 58% left · Weekly 39% left": the account's limits at a glance, from the same rows
// the Usage page draws as meters.
function ProviderAccountUsageSummary({ snapshot }: { snapshot: ServerProviderUsageSnapshot }) {
  const { t } = useTranslation();
  if ((snapshot.status ?? "ok") !== "ok") return null;
  const summary = resolveProviderUsageSummary({
    provider: snapshot.provider,
    accountRateLimits: [],
    authoritativeLiveSnapshot: snapshot,
  });
  const rows = deriveProviderUsageDisplayRows(summary.rateLimits, t);
  if (rows.length === 0) return null;
  return (
    <span className="block truncate tabular-nums">
      {rows
        .map((row) =>
          t("settings:accounts_usageSummary", {
            window: rateLimitWindowDisplayLabel(row.label, t),
            percent: row.leftText,
          }),
        )
        .join(" · ")}
    </span>
  );
}

function ProviderInstanceStatusLine(props: { status: ProviderAccountStatusSummary }) {
  return (
    <StatusChip
      className="text-ui-xs text-muted-foreground"
      dotClassName={ACCOUNT_STATUS_DOT_CLASS_NAME[props.status.tone]}
    >
      <span className="truncate">{props.status.headline}</span>
    </StatusChip>
  );
}
