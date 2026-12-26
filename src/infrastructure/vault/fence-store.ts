/**
 * The app's side of `fences.json`: a `FenceStorePort` over the generic vault
 * commands. Rust moves opaque JSON; every shape here is the domain's.
 *
 * Fences write at once, never through the 2 s debounce: a boundary someone
 * just set or dropped should hold now, and the MCP server writes this file too.
 */
import type { FenceStorePort } from "@/application/ports";
import type { RuleId } from "@/domain/attention/ids";
import { rulesIn, withRules } from "@/domain/intervention/FenceRecords";
import type { RuleSpec } from "@/domain/intervention/RuleSpec";
import {
  readCollectionFile,
  replaceCollection,
  subscribeToCollection,
} from "./adapter";

const FILE = "fences";
const ATTEMPTS = 5;

class FencesMoved extends Error {}

export async function readFences(): Promise<Record<RuleId, RuleSpec>> {
  return rulesIn((await readCollectionFile<unknown>(FILE))?.value ?? {});
}

/** A store good for one read-modify-write: its write refuses a file that moved since its read. */
function onePassStore(): FenceStorePort {
  let raw: string | null = null;
  let records: Record<string, unknown> = {};
  return {
    async read() {
      const file = await readCollectionFile<unknown>(FILE);
      raw = file?.raw ?? null;
      records = file?.value ?? {};
      return rulesIn(records);
    },
    async write(rules) {
      if (!(await replaceCollection(FILE, raw, withRules(records, rules)))) {
        throw new FencesMoved("fences.json changed while saving");
      }
    },
  };
}

/** Run a fence use case, starting over if another writer got in between. */
export async function updateFences<T>(
  operation: (store: FenceStorePort) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await operation(onePassStore());
    } catch (error) {
      if (!(error instanceof FencesMoved) || attempt === ATTEMPTS) throw error;
    }
  }
}

export const subscribeToFences = (onChange: () => void) =>
  subscribeToCollection(FILE, onChange);
