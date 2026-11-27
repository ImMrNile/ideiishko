import { create } from "zustand";

import type { MediaGenerationKind } from "@iishko/contracts";

import type { MediaAttachmentDraft, MediaWorkflowAsset } from "./mediaWorkflowLogic";
import type { StudioTabId } from "./studioWorkflow";

type Updatable<Value> = Value | ((current: Value) => Value);

interface StudioUiState {
  readonly open: boolean;
  readonly activeTab: StudioTabId;
  readonly kind: MediaGenerationKind;
  readonly prompt: string;
  readonly selectedKey: string | null;
  readonly attachments: MediaAttachmentDraft[];
  readonly generatedAssets: MediaWorkflowAsset[];
  readonly setOpen: (open: boolean) => void;
  readonly setActiveTab: (tab: StudioTabId) => void;
  readonly setKind: (kind: MediaGenerationKind) => void;
  readonly setPrompt: (prompt: Updatable<string>) => void;
  readonly setSelectedKey: (key: string | null) => void;
  readonly setAttachments: (attachments: Updatable<MediaAttachmentDraft[]>) => void;
  readonly setGeneratedAssets: (assets: Updatable<MediaWorkflowAsset[]>) => void;
}

/** Survives responsive navigation replacement; binary object URLs have a separate shared owner. */
export const useStudioUiStore = create<StudioUiState>()((set) => ({
  open: false,
  activeTab: "workflow",
  kind: "image",
  prompt: "",
  selectedKey: null,
  attachments: [],
  generatedAssets: [],
  setOpen: (open) => set({ open }),
  setActiveTab: (activeTab) => set({ activeTab }),
  setKind: (kind) => set({ kind }),
  setPrompt: (prompt) =>
    set((state) => ({ prompt: typeof prompt === "function" ? prompt(state.prompt) : prompt })),
  setSelectedKey: (selectedKey) => set({ selectedKey }),
  setAttachments: (attachments) =>
    set((state) => ({
      attachments: typeof attachments === "function" ? attachments(state.attachments) : attachments,
    })),
  setGeneratedAssets: (generatedAssets) =>
    set((state) => ({
      generatedAssets:
        typeof generatedAssets === "function"
          ? generatedAssets(state.generatedAssets)
          : generatedAssets,
    })),
}));

export const studioObjectUrls = { current: new Set<string>() };
