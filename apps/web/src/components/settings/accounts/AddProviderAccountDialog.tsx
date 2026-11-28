// FILE: AddProviderAccountDialog.tsx
// Purpose: Collects what a new provider account needs — which provider it runs, its
//   label, the routing id derived from that label, an accent, and its own paths.
// Layer: Settings UI components
// Depends on: dialog primitives, settings select control, account presentation helpers.

import type {
  ProviderInstanceEnvironment,
  ProviderInstanceEnvironmentVariable,
  ProviderKind,
} from "@iishko/contracts";
import { type FormEvent, useId, useState } from "react";

import {
  deriveProviderAccountId,
  validateProviderAccountId,
} from "~/lib/providerInstancePresentation";

import { ProviderIcon } from "../../ProviderIcon";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogDescription,
  dialogFieldLabelClassName,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import { Input } from "../../ui/input";
import { SelectItem } from "../../ui/select";
import { ProviderAccentColorControl } from "./ProviderAccentColorControl";
import { SettingsSelectControl } from "../SettingControls";
import { useTranslation } from "~/i18n";

export type AddProviderAccountConfigField = {
  /** Key written into the account's launch config. */
  readonly key: string;
  readonly label: string;
  readonly placeholder: string;
  readonly description?: string;
  /** Environment credentials use the server's per-instance secret store when sensitive. */
  readonly target?: "config" | "environment";
  readonly sensitive?: boolean;
};

export type AddProviderAccountInput = {
  readonly provider: ProviderKind;
  readonly instanceId: string;
  readonly displayName: string;
  readonly accentColor: string | undefined;
  /** Only the config fields the user filled in. */
  readonly config: Readonly<Record<string, string>>;
  readonly environment: ProviderInstanceEnvironment;
};

export function resolveAddProviderAccountFields(
  fields: ReadonlyArray<AddProviderAccountConfigField>,
  values: Readonly<Record<string, string>>,
  requireEnvironmentFields = false,
) {
  const config: Record<string, string> = {};
  const environment: ProviderInstanceEnvironmentVariable[] = [];
  const environmentFields = fields.filter((field) => field.target === "environment");
  let filledEnvironmentFields = 0;
  for (const field of fields) {
    const value = values[field.key]?.trim();
    if (!value) continue;
    if (field.target === "environment") {
      filledEnvironmentFields += 1;
      environment.push({ name: field.key, value, sensitive: field.sensitive === true });
    } else {
      config[field.key] = value;
    }
  }
  return {
    config,
    environment,
    environmentIncomplete:
      environmentFields.length > 0 &&
      filledEnvironmentFields < environmentFields.length &&
      (requireEnvironmentFields || filledEnvironmentFields > 0),
  };
}

export function AddProviderAccountDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  providers: ReadonlyArray<{ readonly provider: ProviderKind; readonly label: string }>;
  initialProvider: ProviderKind;
  /** Every account id already in use, across providers. */
  existingIds: ReadonlySet<string>;
  configFieldsFor: (provider: ProviderKind) => ReadonlyArray<AddProviderAccountConfigField>;
  requireEnvironmentFields?: boolean;
  title?: string;
  description?: string;
  onAdd: (input: AddProviderAccountInput) => void | Promise<void>;
}) {
  const { t } = useTranslation();

  const formId = useId();
  const [provider, setProvider] = useState(props.initialProvider);
  const [label, setLabel] = useState("");
  // Null while the id still follows the label; typing in the field detaches it for good.
  const [idOverride, setIdOverride] = useState<string | null>(null);
  const [accentColor, setAccentColor] = useState<string | undefined>(undefined);
  const [config, setConfig] = useState<Record<string, string>>({});
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);

  // Start from a blank form every time the dialog opens.
  const [wasOpen, setWasOpen] = useState(props.open);
  if (wasOpen !== props.open) {
    setWasOpen(props.open);
    if (props.open) {
      setProvider(props.initialProvider);
      setLabel("");
      setIdOverride(null);
      setAccentColor(undefined);
      setConfig({});
      setSubmitAttempted(false);
      setSaveError(false);
    }
  }

  const providerLabel =
    props.providers.find((option) => option.provider === provider)?.label ?? provider;
  const instanceId = idOverride ?? deriveProviderAccountId(provider, label);
  const idError = validateProviderAccountId(instanceId, props.existingIds);
  const configFields = props.configFieldsFor(provider);
  const { environmentIncomplete } = resolveAddProviderAccountFields(
    configFields,
    config,
    props.requireEnvironmentFields,
  );

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitAttempted(true);
    if (saving || idError !== null || environmentIncomplete) return;
    const resolved = resolveAddProviderAccountFields(
      configFields,
      config,
      props.requireEnvironmentFields,
    );
    setSaving(true);
    setSaveError(false);
    try {
      await props.onAdd({
        provider,
        instanceId: instanceId.trim(),
        displayName: label.trim(),
        accentColor,
        config: resolved.config,
        environment: resolved.environment,
      });
      props.onOpenChange(false);
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!saving) props.onOpenChange(open);
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{props.title ?? t("settings:addAccount")}</DialogTitle>
          <DialogDescription>
            {props.description ?? t("settings:eachAccountSignsInOnItsOwnAndGets")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form id={formId} className="space-y-3" onSubmit={submit} noValidate>
            <div className="space-y-1">
              <span className={dialogFieldLabelClassName}>
                {t("workspace:models_customModelProvider")}
              </span>
              <SettingsSelectControl
                value={provider}
                onValueChange={(next) => setProvider(next as ProviderKind)}
                ariaLabel={t("workspace:models_customModelProvider")}
                triggerClassName="w-full"
                valueContent={
                  <span className="flex items-center gap-2">
                    <ProviderIcon provider={provider} className="size-4 shrink-0" />
                    <span className="truncate">{providerLabel}</span>
                  </span>
                }
              >
                {props.providers.map((option) => (
                  <SelectItem hideIndicator key={option.provider} value={option.provider}>
                    <span className="flex items-center gap-2">
                      <ProviderIcon provider={option.provider} className="size-4 shrink-0" />
                      <span className="truncate">{option.label}</span>
                    </span>
                  </SelectItem>
                ))}
              </SettingsSelectControl>
            </div>
            <label className="block space-y-1">
              <span className={dialogFieldLabelClassName}>
                {t("chat:pinned_renamePlaceholder")}
              </span>
              <Input
                size="sm"
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                placeholder={t("settings:eGWork")}
                spellCheck={false}
                autoFocus
              />
              <span className="block text-ui-sm text-muted-foreground">
                {t("settings:shownInTheAccountListAndTheModelPicker")}
              </span>
            </label>
            <label className="block space-y-1">
              <span className={dialogFieldLabelClassName}>{t("settings:accountID")}</span>
              <Input
                size="sm"
                className="font-mono"
                value={instanceId}
                onChange={(event) => setIdOverride(event.target.value)}
                placeholder={deriveProviderAccountId(provider, "work")}
                spellCheck={false}
                aria-invalid={submitAttempted && idError !== null}
              />
              <span
                className={
                  submitAttempted && idError !== null
                    ? "block text-ui-sm text-destructive"
                    : "block text-ui-sm text-muted-foreground"
                }
              >
                {submitAttempted && idError !== null
                  ? idError
                  : t("settings:routingKeyUsedByThreadsAndSessionsLettersDigits")}
              </span>
            </label>
            <div className="space-y-1">
              <span className={dialogFieldLabelClassName}>{t("settings:accentColor")}</span>
              <ProviderAccentColorControl
                value={accentColor}
                onChange={setAccentColor}
                accountLabel={label.trim() || "the new account"}
              />
              <span className="block text-ui-sm text-muted-foreground">
                {t("settings:optionalShowsAsADotOnTheAccountS")}
              </span>
            </div>
            {configFields.map((field) => (
              <label key={`${provider}:${field.key}`} className="block space-y-1">
                <span className={dialogFieldLabelClassName}>{field.label}</span>
                <Input
                  size="sm"
                  type={field.sensitive ? "password" : "text"}
                  autoComplete={field.sensitive ? "new-password" : "off"}
                  value={config[field.key] ?? ""}
                  onChange={(event) =>
                    setConfig((current) => ({ ...current, [field.key]: event.target.value }))
                  }
                  aria-label={field.label}
                  placeholder={field.placeholder}
                  spellCheck={false}
                  aria-invalid={
                    submitAttempted && field.target === "environment" && environmentIncomplete
                  }
                />
                {field.description ? (
                  <span className="block text-ui-sm text-muted-foreground">
                    {field.description}
                  </span>
                ) : null}
              </label>
            ))}
            {submitAttempted && environmentIncomplete ? (
              <span className="block text-ui-sm text-destructive" role="alert">
                {t("settings:openAiCompatibleCredentialsRequired")}
              </span>
            ) : null}
            {saveError ? (
              <p role="alert" className="break-words text-ui-sm text-destructive">
                {t("settings:modelCatalogFailed")}
              </p>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={saving}
            onClick={() => props.onOpenChange(false)}
          >
            {t("common:form_cancel")}
          </Button>
          <Button type="submit" form={formId} disabled={saving}>
            {t(saving ? "settings:checkingSetup" : "settings:addAccount")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
