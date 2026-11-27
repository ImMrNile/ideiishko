// FILE: AgentBuilderDialog.tsx
// Purpose: Create a custom agent profile with explicit capabilities and permissions.
// Layer: Agent UI component

import { useState, type FormEvent } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import type {
  Agent,
  AgentCapability,
  AgentPermissions,
  AgentType,
  CapabilityCategory,
} from "~/types/agent";

const CAPABILITY_OPTIONS: ReadonlyArray<{
  category: CapabilityCategory;
  name: string;
  description: string;
}> = [
  { category: "file-operations", name: "File operations", description: "Read and edit files" },
  { category: "code-analysis", name: "Code analysis", description: "Search and inspect code" },
  { category: "media-processing", name: "Media", description: "Generate and process media" },
  { category: "project-management", name: "Project", description: "Analyze project structure" },
  { category: "testing", name: "Testing", description: "Run and author tests" },
  { category: "deployment", name: "Deployment", description: "Deploy project artifacts" },
  { category: "communication", name: "Communication", description: "Coordinate with agents" },
];

const PERMISSION_LABELS: ReadonlyArray<{ key: keyof AgentPermissions; label: string }> = [
  { key: "fileRead", label: "Read files" },
  { key: "fileWrite", label: "Write files" },
  { key: "fileDelete", label: "Delete files" },
  { key: "networkAccess", label: "Network access" },
  { key: "shellExecution", label: "Shell execution" },
  { key: "gitOperations", label: "Git operations" },
  { key: "packageManagement", label: "Package management" },
  { key: "systemCommands", label: "System commands" },
  { key: "mediaProcessing", label: "Media processing" },
  { key: "databaseAccess", label: "Database access" },
];

const DEFAULT_PERMISSIONS: AgentPermissions = {
  fileRead: true,
  fileWrite: false,
  fileDelete: false,
  networkAccess: false,
  shellExecution: false,
  gitOperations: false,
  packageManagement: false,
  systemCommands: false,
  mediaProcessing: true,
  databaseAccess: false,
};

export interface AgentBuilderConfig {
  name: string;
  type: AgentType;
  capabilities: AgentCapability[];
  permissions: AgentPermissions;
}

export function AgentBuilderDialog({
  open,
  onOpenChange,
  onCreate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (config: AgentBuilderConfig) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [type, setType] = useState<AgentType>("custom");
  const [categories, setCategories] = useState<ReadonlySet<CapabilityCategory>>(
    () => new Set(["file-operations", "code-analysis"]),
  );
  const [permissions, setPermissions] = useState<AgentPermissions>(DEFAULT_PERMISSIONS);
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitAttempted(true);
    if (!name.trim() || submitting) return;
    setSubmitting(true);
    try {
      await onCreate({
        name: name.trim(),
        type,
        capabilities: CAPABILITY_OPTIONS.filter((option) => categories.has(option.category)).map(
          (option) => ({
            id: option.category,
            name: option.name,
            description: option.description,
            category: option.category,
            enabled: true,
          }),
        ),
        permissions,
      });
      onOpenChange(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Custom Agent Builder</DialogTitle>
        </DialogHeader>
        <form onSubmit={(event) => void submit(event)}>
          <DialogPanel className="flex flex-col gap-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="flex flex-col gap-1.5 text-ui-sm font-medium">
                Agent name
                <Input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Project reviewer"
                  aria-invalid={submitAttempted && !name.trim()}
                  autoFocus
                />
                {submitAttempted && !name.trim() ? (
                  <span role="alert" className="text-ui-xs text-destructive">
                    Enter a name.
                  </span>
                ) : null}
              </label>
              <label className="flex flex-col gap-1.5 text-ui-sm font-medium">
                Agent type
                <select
                  className="h-9 rounded-md border border-border bg-background px-3 text-ui text-foreground"
                  value={type}
                  onChange={(event) => setType(event.target.value as AgentType)}
                >
                  <option value="custom">Custom</option>
                  <option value="code-reviewer">Code reviewer</option>
                  <option value="refactorer">Refactorer</option>
                  <option value="tester">Tester</option>
                  <option value="documenter">Documenter</option>
                  <option value="optimizer">Optimizer</option>
                  <option value="media-processor">Media processor</option>
                  <option value="project-analyzer">Project analyzer</option>
                </select>
              </label>
            </div>

            <fieldset>
              <legend className="text-ui-sm font-medium text-foreground">Capabilities</legend>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {CAPABILITY_OPTIONS.map((option) => (
                  <label
                    key={option.category}
                    className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-ui-sm"
                  >
                    <input
                      type="checkbox"
                      checked={categories.has(option.category)}
                      onChange={(event) =>
                        setCategories((current) => {
                          const next = new Set(current);
                          if (event.target.checked) next.add(option.category);
                          else next.delete(option.category);
                          return next;
                        })
                      }
                    />
                    <span>
                      <span className="block font-medium text-foreground">{option.name}</span>
                      <span className="block text-ui-xs text-muted-foreground">
                        {option.description}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            <fieldset>
              <legend className="text-ui-sm font-medium text-foreground">Permissions</legend>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {PERMISSION_LABELS.map((permission) => (
                  <label
                    key={permission.key}
                    className="flex items-center justify-between gap-3 rounded-lg px-1 py-1.5 text-ui-sm"
                  >
                    {permission.label}
                    <Switch
                      checked={permissions[permission.key]}
                      onCheckedChange={(checked) =>
                        setPermissions((current) => ({
                          ...current,
                          [permission.key]: Boolean(checked),
                        }))
                      }
                      aria-label={permission.label}
                    />
                  </label>
                ))}
              </div>
            </fieldset>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? "Creating…" : "Create agent"}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
