/**
 * Legend State synced() factory for the zenborg vault.
 *
 * Produces a SyncedOptions config that:
 *   - Reads from $HOME/.zenborg/{collection}.json on boot
 *   - Writes on mutation (debounced 2s), replaying only what changed onto the
 *     file as it is now, so a change on disk the app hasn't seen survives (#252)
 *   - Subscribes to external edits via the Tauri watcher
 *   - Uses IndexedDB as a hot cache
 *
 * Usage:
 *   syncObservable(moments$, syncedVaultCollection("moments"));
 */

import { type Observable, syncState } from "@legendapp/state";
import { observablePersistIndexedDB } from "@legendapp/state/persist-plugins/indexeddb";
import { synced } from "@legendapp/state/sync";
import type { CollectionName } from "@/domain/registry";
import {
  readCollection,
  readCollectionFile,
  replaceCollection,
  subscribeToCollection,
} from "./adapter";
import { type Edit, editFrom, replay } from "./edits";
import { isTauri } from "./is-tauri.ts";

/**
 * IndexedDB plugin config — shared across collections.
 * Must match the tableNames registered in persistence.ts.
 */
const IDB_CONFIG = {
  databaseName: "zenborg",
  version: 10,
  tableNames: [
    "moments",
    "areas",
    "habits",
    "cycles",
    "cyclePlans",
    "phaseConfigs",
    "metricLogs",
    "dayNotes",
    "people",
    "places",
    "relationships",
    "routines",
  ],
};

const DEBOUNCE_MS = 2000;

/** Tries at one save before Legend State's backoff takes over. */
const SAVE_ATTEMPTS = 5;

/**
 * Replay `edits` onto the file and write it, re-reading if someone else writes
 * in between. `fallback` is the whole collection, used when no file exists yet.
 * Returns what the file holds afterwards.
 */
async function saveEdits(
  collection: CollectionName,
  edits: readonly Edit[],
  fallback: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt++) {
    const file = await readCollectionFile<unknown>(collection);
    const next = file ? replay(file.value, edits) : fallback;
    if (await replaceCollection(collection, file?.raw ?? null, next)) {
      return next;
    }
  }
  throw new Error(`${collection}.json kept changing while saving`);
}

/**
 * Build a synced() config for a single vault collection.
 *
 * The returned config can be passed to syncObservable(obs$, config).
 */
export function syncedVaultCollection<T>(collection: CollectionName) {
  // Local edits not on disk yet, oldest first.
  const unsaved: Edit[] = [];
  let watching = false;
  let saving: Promise<unknown> = Promise.resolve();
  let refreshFromDisk: (() => void) | undefined;
  let behindDisk = false;

  return synced<Record<string, T>>({
    // Initial + on-demand load from vault
    get: async ({ updateLastSync }) => {
      const value = await readCollection<T>(collection);
      if (value === null) {
        // Vault file doesn't exist yet. Returning {} here would overwrite
        // the IDB-cached observable (e.g. data from before the vault was
        // introduced) and the subsequent debounced set would then write {}
        // back to both IDB and the vault — destroying the data.
        //
        // Returning undefined signals "source has no value" so Legend State
        // keeps whatever the persist cache loaded. The next mutation triggers
        // a set(), which creates the vault file from the observable's value.
        return undefined as unknown as Record<string, T>;
      }
      updateLastSync(Date.now());
      // Keep unsaved edits on top. Legend State does this for records it finds
      // on disk, but drops one created here that disk doesn't have yet.
      return replay(value, unsaved) as Record<string, T>;
    },

    // Debounced write on mutation. Legend State batches rapid changes.
    set: async ({ value, value$ }) => {
      // One save at a time, so two never race each other for the same file.
      const save = saving.then(async () => {
        const count = unsaved.length;
        if (count === 0) return;
        const written = await saveEdits(
          collection,
          unsaved.slice(0, count),
          value,
        );
        unsaved.splice(0, count);
        behindDisk = JSON.stringify(written) !== JSON.stringify(value$.peek());
      });
      saving = save.catch(() => {});
      await save;
      // Advance lastSync. The Rust watcher suppresses our own writes, so
      // subscribe.refresh never re-runs get() after an internal mutation —
      // without this stamp, the Settings "Synced" label freezes at boot time.
      syncState(value$).lastSync.set(Date.now());
    },

    // The save may have picked up changes the app hadn't seen. The watcher can
    // miss those (it only sees our own final bytes), so read them back here,
    // once Legend State has let go of its own pending changes.
    onAfterSet: () => {
      if (!behindDisk) return;
      behindDisk = false;
      refreshFromDisk?.();
    },

    // External-edit subscription. When the watcher fires, we return a no-op
    // to force Legend State to re-run `get()` and refresh the observable.
    subscribe: ({ refresh, value$ }) => {
      refreshFromDisk = refresh;
      // Outlives the unsubscribe below on purpose: `set` relies on it.
      if (!watching) {
        watching = true;
        value$.onChange(({ value, changes, isFromSync, isFromPersist }) => {
          if (isFromSync || isFromPersist) return;
          unsaved.push(editFrom(changes, value));
        });
      }
      let unlisten: (() => void) | undefined;
      subscribeToCollection(collection, refresh).then((fn) => {
        unlisten = fn;
      });
      return () => {
        if (unlisten) unlisten();
      };
    },

    // Hot cache in IndexedDB — survives app restarts, provides instant boot.
    persist: {
      plugin: observablePersistIndexedDB(IDB_CONFIG),
      name: collection,
    },

    // Coalesce rapid mutations (e.g. typing a habit name) into one write.
    debounceSet: DEBOUNCE_MS,

    // Retry with exponential backoff on write failures (e.g. disk full).
    retry: {
      infinite: true,
      backoff: "exponential",
    },
  });
}

/**
 * Seed the vault from IDB-cached observables for any collection whose
 * vault file is missing. This is the one-way door for users who had data
 * in IndexedDB before the vault existed: without this, their observable
 * has data but the vault file is absent, so the first mutation would be
 * the only chance to persist to disk.
 *
 * Safe to call multiple times — only writes when the file is truly absent.
 * No-op on web (non-Tauri).
 */
export async function seedVaultFromCacheIfNeeded(
  observables: ReadonlyArray<
    [CollectionName, Observable<Record<string, unknown>>]
  >,
): Promise<void> {
  if (!isTauri()) return;

  for (const [name, obs$] of observables) {
    try {
      const vaultValue = await readCollection(name);
      if (vaultValue !== null) continue;

      const current = obs$.peek();
      if (!current || Object.keys(current).length === 0) continue;

      console.log(
        `[Zenborg] Seeding vault from cache: ${name} (${Object.keys(current).length} entries)`,
      );
      await replaceCollection(name, null, current);
    } catch (error) {
      console.error(`[Zenborg] Vault seed failed for ${name}:`, error);
    }
  }
}
