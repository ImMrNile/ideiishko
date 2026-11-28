import { create } from "zustand";

import type { MediaGenerationKind } from "@iishko/contracts";
import { executionStorage } from "~/lib/hosts/executionStorage";
import {
  createEmptyWorkflowGraphState,
  type WorkflowGraphState,
} from "~/components/workflow-graph/workflowGraphLogic";

import type { MediaAttachmentDraft, MediaWorkflowAsset } from "./mediaWorkflowLogic";
import {
  attachStudioGenerationAssets,
  loadStudioGenerations,
  saveStudioGeneration,
  type StudioGeneration,
} from "./studioGenerationHistory";
import {
  loadWorkflowGraphState,
  mergeWorkflowAssets,
  saveWorkflowGraphState,
  workflowAssetsFromAttachments,
  workflowAssetsFromMediaAssets,
  type StudioTabId,
} from "./studioWorkflow";

type Updatable<Value> = Value | ((current: Value) => Value);

interface StudioUiState {
  readonly open: boolean;
  readonly activeTab: StudioTabId;
  readonly kind: MediaGenerationKind;
  readonly prompt: string;
  readonly selectedKey: string | null;
  readonly attachments: MediaAttachmentDraft[];
  readonly generatedAssets: MediaWorkflowAsset[];
  readonly generations: StudioGeneration[];
  readonly workflowGraph: WorkflowGraphState;
  readonly generationStorageFailed: boolean;
  readonly hydrateWorkflow: () => Promise<void>;
  readonly recordGeneration: (generation: StudioGeneration) => Promise<void>;
  readonly setWorkflowGraph: (graph: Updatable<WorkflowGraphState>) => void;
  readonly setOpen: (open: boolean) => void;
  readonly setActiveTab: (tab: StudioTabId) => void;
  readonly setKind: (kind: MediaGenerationKind) => void;
  readonly setPrompt: (prompt: Updatable<string>) => void;
  readonly setSelectedKey: (key: string | null) => void;
  readonly setAttachments: (attachments: Updatable<MediaAttachmentDraft[]>) => void;
  readonly setGeneratedAssets: (assets: Updatable<MediaWorkflowAsset[]>) => void;
}

/** Survives responsive navigation replacement; binary object URLs have a separate shared owner. */
export const useStudioUiStore = create<StudioUiState>()((set, get) => ({
  open: false,
  activeTab: "workflow",
  kind: "image",
  prompt: "",
  selectedKey: null,
  attachments: [],
  generatedAssets: [],
  generations: [],
  workflowGraph: createEmptyWorkflowGraphState(),
  generationStorageFailed: false,
  hydrateWorkflow: () =>
    (workflowHydration ??= (async () => {
      const graph = loadWorkflowGraphState(executionStorage);
      if (graph) set({ workflowGraph: graph });
      try {
        const generations = await loadStudioGenerations();
        set((state) => ({
          generations,
          workflowGraph: generations.reduceRight(
            (current, generation) => attachStudioGenerationAssets(current, generation, false),
            state.workflowGraph,
          ),
        }));
      } catch {
        set({ generationStorageFailed: true });
      }
    })()),
  recordGeneration: async (generation) => {
    set((state) => ({
      generations: state.generations.some((row) => row.id === generation.id)
        ? state.generations.map((row) => (row.id === generation.id ? generation : row))
        : [generation, ...state.generations],
    }));
    try {
      await saveStudioGeneration(generation);
    } catch {
      set({ generationStorageFailed: true });
    }
    get().setWorkflowGraph((graph) => attachStudioGenerationAssets(graph, generation));
  },
  setWorkflowGraph: (update) => {
    const state = get();
    const graph = typeof update === "function" ? update(state.workflowGraph) : update;
    if (state.workflowGraph === graph) return;
    set({ workflowGraph: graph });
    saveWorkflowGraphState(
      executionStorage,
      graph,
      mergeWorkflowAssets(
        workflowAssetsFromMediaAssets(state.generations.flatMap((generation) => generation.assets)),
        workflowAssetsFromMediaAssets(state.generatedAssets),
        workflowAssetsFromAttachments(state.attachments),
      ),
    );
  },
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

let workflowHydration: Promise<void> | undefined;

export const studioObjectUrls = { current: new Set<string>() };
