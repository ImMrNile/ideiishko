// FILE: providerAccountCreation.ts
// Purpose: Shared custom-provider/account construction for Accounts and Providers settings.
// Layer: Settings model helpers

import {
  OPENAI_COMPATIBLE_BASE_URL_ENV,
  OPENAI_COMPATIBLE_PROVIDER_NAME_ENV,
  type ProviderInstanceConfig,
  type ProviderKind,
} from "@iishko/contracts";

import type { AppSettings } from "~/appSettings";
import { t } from "~/i18n";

import { providerInstanceLaunchConfigFor } from "../providers/providerInstallSettings";
import type {
  AddProviderAccountConfigField,
  AddProviderAccountInput,
} from "./AddProviderAccountDialog";

export function providerAccountIdentityFields(
  provider: ProviderKind,
): ReadonlyArray<AddProviderAccountConfigField> {
  if (provider === "codex") {
    return [
      {
        key: "homePath",
        label: t("settings:providers_codexHomePath"),
        placeholder: "~/.codex-work",
        description: t("settings:leaveBlankAndIishkoKeepsThisAccountSSign"),
      },
    ];
  }
  if (provider === "claudeAgent") {
    return [
      {
        key: "configDir",
        label: t("settings:claudeConfigDirectory"),
        placeholder: "~/.claude-work",
        description:
          "Leave blank and IISHKO keeps this account's sign-in in its own folder. " +
          "Set a directory to use a Claude config folder you already signed in to.",
      },
    ];
  }
  if (provider === "pi") {
    return [
      {
        key: OPENAI_COMPATIBLE_BASE_URL_ENV,
        label: t("settings:openAiCompatibleBaseUrl"),
        placeholder: "https://api.example.com/v1",
        description: t("settings:openAiCompatibleBaseUrlDescription"),
        target: "environment",
      },
      {
        key: "OPENAI_COMPATIBLE_API_KEY",
        label: t("settings:openAiCompatibleApiKey"),
        placeholder: "sk-…",
        description: t("settings:openAiCompatibleApiKeyDescription"),
        target: "environment",
        sensitive: true,
      },
    ];
  }
  if (provider === "omp") return [];
  return [
    {
      key: "profileDir",
      label: t("settings:profileDirectory"),
      placeholder: t("settings:providerAccountDirectory"),
      description: t("settings:usedAsThisAccountSProviderConfigRootWithout"),
    },
  ];
}

export function hasCustomOpenAiCredentials(input: AddProviderAccountInput): boolean {
  return input.environment.some((entry) => entry.name === OPENAI_COMPATIBLE_BASE_URL_ENV);
}

export function createProviderAccountInstance(
  input: AddProviderAccountInput,
  settings: AppSettings,
): ProviderInstanceConfig {
  const customOpenAi = hasCustomOpenAiCredentials(input);
  const environment = customOpenAi
    ? [
        ...input.environment.filter((entry) => entry.name !== OPENAI_COMPATIBLE_PROVIDER_NAME_ENV),
        {
          name: OPENAI_COMPATIBLE_PROVIDER_NAME_ENV,
          value: input.displayName || input.instanceId,
          sensitive: false,
        },
      ]
    : input.environment;

  return {
    driver: input.provider,
    ...(input.displayName ? { displayName: input.displayName } : {}),
    ...(input.accentColor ? { accentColor: input.accentColor } : {}),
    enabled: true,
    ...(environment.length > 0 ? { environment } : {}),
    config: {
      ...providerInstanceLaunchConfigFor(input.provider, settings),
      ...input.config,
    },
  };
}
