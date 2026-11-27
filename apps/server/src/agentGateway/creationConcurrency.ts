import { Effect } from "effect";

export const CREATION_MAX_ACTIVE_PER_PROVIDER = 8;

interface CreationTargetEntry {
  readonly index: number;
  readonly target: {
    readonly provider: string;
    readonly instanceId?: string | undefined;
  };
}

/** One API key/account is one admission group; provider alone is not sufficient. */
export function creationProviderKey(entry: CreationTargetEntry): string {
  return `${entry.target.provider}:${entry.target.instanceId ?? "default"}`;
}

export function groupCreationEntriesByProvider<Entry extends CreationTargetEntry>(
  entries: ReadonlyArray<Entry>,
): Entry[][] {
  const groups = new Map<string, Entry[]>();
  for (const entry of entries) {
    const key = creationProviderKey(entry);
    const group = groups.get(key);
    if (group) {
      group.push(entry);
    } else {
      groups.set(key, [entry]);
    }
  }
  return [...groups.values()];
}

export function restoreCreationResultOrder<Entry extends { readonly index: number }>(
  groups: ReadonlyArray<ReadonlyArray<Entry>>,
): Entry[] {
  return groups.flat().sort((left, right) => left.index - right.index);
}

export function runCreationEntriesInParallel<
  Entry extends CreationTargetEntry,
  Result extends { readonly index: number },
  Error,
  Context,
>(
  entries: ReadonlyArray<Entry>,
  run: (entry: Entry) => Effect.Effect<Result, Error, Context>,
): Effect.Effect<Result[], Error, Context> {
  if (entries.length <= 1) {
    return Effect.forEach(entries, run, { concurrency: 1 });
  }
  return Effect.forEach(
    groupCreationEntriesByProvider(entries),
    (providerEntries) =>
      Effect.forEach(providerEntries, run, { concurrency: CREATION_MAX_ACTIVE_PER_PROVIDER }),
    { concurrency: "unbounded" },
  ).pipe(Effect.map(restoreCreationResultOrder));
}
