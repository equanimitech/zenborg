// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { type Observable, observable } from "@legendapp/state";
import { syncObservable } from "@legendapp/state/sync";
import { beforeEach, expect, it, vi } from "vitest";

/**
 * #252: a change on disk the app hasn't seen survives the app's save.
 *
 * A fake vault behind the Tauri bridge. Its replace command compares before
 * it writes, as `replace_collection` in src-tauri/src/vault/fs.rs does.
 */
const { disk, listeners, hooks } = vi.hoisted(() => ({
  disk: {} as Record<string, string>,
  listeners: [] as Array<(e: { payload: { collection: string } }) => void>,
  hooks: { beforeReplace: null as null | (() => void) },
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(
    async (
      cmd: string,
      args: { collection: string; json: string; expected?: string | null },
    ) => {
      if (cmd === "vault_read_collection") return disk[args.collection] ?? null;
      if (cmd === "vault_write_collection") disk[args.collection] = args.json;
      if (cmd === "vault_replace_collection") {
        const hook = hooks.beforeReplace;
        hooks.beforeReplace = null;
        hook?.();
        if ((disk[args.collection] ?? null) !== args.expected) return false;
        disk[args.collection] = args.json;
        return true;
      }
    },
  ),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (_name: string, cb: (typeof listeners)[number]) => {
    listeners.push(cb);
    return () => {};
  }),
}));

import { syncedVaultCollection } from "../synced-vault";

type Rec = { id: string; name: string; phase?: string; future?: string };
type Garden = Record<string, Rec>;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DEBOUNCE = 2000;
const saved = () => wait(DEBOUNCE + 400);
const read = (c: string): Garden => JSON.parse(disk[c]);

/** The MCP server's write. `notify: false` is a watcher event not yet delivered. */
function external(c: string, edit: (g: Garden) => void, notify = true) {
  const g = read(c);
  edit(g);
  disk[c] = JSON.stringify(g, null, 2);
  if (notify) for (const l of listeners) l({ payload: { collection: c } });
}

async function boot(c: string): Promise<Observable<Garden>> {
  disk[c] = JSON.stringify({
    m1: { id: "m1", name: "Run", phase: "MORNING" },
    m2: { id: "m2", name: "Read", phase: "EVENING" },
  });
  const garden$ = observable<Garden>({});
  syncObservable(garden$, syncedVaultCollection<Rec>(c as "moments"));
  garden$.get();
  await wait(200);
  expect(garden$.m1.name.peek()).toBe("Run");
  return garden$;
}

beforeEach(() => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  hooks.beforeReplace = null;
});

it.concurrent(
  "keeps a record added on disk between the app's read and its save",
  async () => {
    const g$ = await boot("moments");
    g$.m1.name.set("Swim");
    external(
      "moments",
      (g) => {
        g.m3 = { id: "m3", name: "Cook" };
      },
      false,
    );
    await saved();
    expect(read("moments").m1.name).toBe("Swim");
    expect(read("moments").m3?.name).toBe("Cook");
    expect(g$.m3.name.peek()).toBe("Cook"); // and the app catches up
  },
);

it.concurrent(
  "keeps a field changed on disk when the app replaces the whole record",
  async () => {
    const g$ = await boot("areas");
    g$.m1.set({ ...g$.m1.peek(), name: "Swim" });
    external(
      "areas",
      (g) => {
        g.m1.phase = "NIGHT";
        g.m1.future = "x";
      },
      false,
    );
    await saved();
    expect(read("areas").m1).toEqual({
      id: "m1",
      name: "Swim",
      phase: "NIGHT",
      future: "x",
    });
    expect(g$.m1.phase!.peek()).toBe("NIGHT");
  },
);

it.concurrent(
  "keeps it when the app replaces the whole collection, or deletes",
  async () => {
    const g$ = await boot("habits");
    const { m2: _gone, ...rest } = g$.peek();
    g$.set(rest);
    external(
      "habits",
      (g) => {
        g.m3 = { id: "m3", name: "Cook" };
        g.m1.phase = "NIGHT";
      },
      false,
    );
    await saved();
    expect(Object.keys(read("habits")).sort()).toEqual(["m1", "m3"]);
    expect(read("habits").m1.phase).toBe("NIGHT");
  },
);

it.concurrent("does not bring back a record deleted on disk", async () => {
  const g$ = await boot("cycles");
  g$.m1.name.set("Swim");
  external(
    "cycles",
    (g) => {
      delete g.m2;
    },
    false,
  );
  await saved();
  expect(Object.keys(read("cycles"))).toEqual(["m1"]);
  expect(g$.m2.peek()).toBeUndefined();
});

it.concurrent(
  "keeps an unsaved new record when the vault reloads inside the debounce",
  async () => {
    const g$ = await boot("people");
    g$.m9.set({ id: "m9", name: "Ada" });
    await wait(50);
    external("people", (g) => {
      g.m3 = { id: "m3", name: "Cook" };
    });
    await wait(100);
    expect(g$.m9.name.peek()).toBe("Ada");
    expect(g$.m3.name.peek()).toBe("Cook");
    await saved();
    expect(Object.keys(read("people")).sort()).toEqual([
      "m1",
      "m2",
      "m3",
      "m9",
    ]);
  },
);

it("retries when the file changes between the check and the write", async () => {
  const g$ = await boot("places");
  g$.m1.name.set("Swim");
  hooks.beforeReplace = () =>
    external(
      "places",
      (g) => {
        g.m3 = { id: "m3", name: "Cook" };
      },
      false,
    );
  await saved();
  expect(read("places").m1.name).toBe("Swim");
  expect(read("places").m3?.name).toBe("Cook");
});
