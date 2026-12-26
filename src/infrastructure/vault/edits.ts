/**
 * What the gardener changed, as edits rather than as a whole collection.
 *
 * The app used to save a collection by writing its full in-memory copy, so
 * any change on disk it hadn't seen yet (an MCP write, another device) was
 * overwritten (#252). Instead, each local change is kept as an `Edit` naming
 * only the records and fields it touched, and a save replays the unsaved edits
 * onto the file as it is now.
 *
 * Two sides touching the same field: the app's edit wins. An edit outlives a
 * deletion on disk; a deletion in the app holds.
 *
 * Pure: no Tauri, no Legend State.
 */

export type Collection = Record<string, unknown>;

type RecordEdit =
  | { readonly kind: "delete" }
  | {
      readonly kind: "write";
      /** Touched fields. `undefined` means the field was removed. */
      readonly fields: Readonly<Record<string, unknown>>;
      /** The whole record after the edit, for when disk no longer has it. */
      readonly record: unknown;
    };

/** Record id → what happened to it. */
export type Edit = Readonly<Record<string, RecordEdit>>;

/** The part of a Legend State change this module reads. */
export interface Change {
  readonly path: readonly string[];
  readonly prevAtPath: unknown;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

function changedKeys(before: unknown, after: unknown): string[] {
  const a = isRecord(before) ? before : {};
  const b = isRecord(after) ? after : {};
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
    (key) => !same(a[key], b[key]),
  );
}

/** The edit a batch of local changes amounts to. `after` is the collection once applied. */
export function editFrom(changes: readonly Change[], after: unknown): Edit {
  const now = isRecord(after) ? after : {};
  const touched = new Map<string, Set<string>>();
  const touch = (id: string, fields: readonly string[]) => {
    const seen = touched.get(id) ?? new Set<string>();
    for (const field of fields) seen.add(field);
    touched.set(id, seen);
  };

  for (const { path, prevAtPath } of changes) {
    const [id, field] = path;
    if (id === undefined) {
      const before = isRecord(prevAtPath) ? prevAtPath : {};
      for (const key of changedKeys(before, now)) {
        touch(key, changedKeys(before[key], now[key]));
      }
    } else if (field === undefined) {
      touch(id, changedKeys(prevAtPath, now[id]));
    } else {
      touch(id, [field]);
    }
  }

  const edit: Record<string, RecordEdit> = {};
  for (const [id, fields] of touched) {
    const record = now[id];
    if (!isRecord(record)) {
      edit[id] = { kind: "delete" };
    } else if (fields.size > 0) {
      // Cloned: the store mutates records in place after this returns.
      const copy = structuredClone(record);
      edit[id] = {
        kind: "write",
        fields: Object.fromEntries([...fields].map((f) => [f, copy[f]])),
        record: copy,
      };
    }
  }
  return edit;
}

function applyEdit(collection: Collection, edit: Edit): Collection {
  const out = { ...collection };
  for (const [id, change] of Object.entries(edit)) {
    if (change.kind === "delete") {
      delete out[id];
      continue;
    }
    const current = out[id];
    out[id] = isRecord(current)
      ? Object.fromEntries(
          Object.entries({ ...current, ...change.fields }).filter(
            ([, v]) => v !== undefined,
          ),
        )
      : change.record;
  }
  return out;
}

/** `collection` with every edit applied, oldest first. */
export function replay(
  collection: Collection,
  edits: readonly Edit[],
): Collection {
  return edits.reduce(applyEdit, collection);
}
