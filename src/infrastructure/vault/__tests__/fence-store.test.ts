import { beforeEach, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => ({ raw: null as string | null, race: 0 }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(
    async (cmd: string, args: { expected: string | null; json: string }) => {
      if (cmd === "vault_read_collection") return disk.raw;
      if (cmd !== "vault_replace_collection") throw new Error(cmd);
      if (disk.race > 0) {
        // The MCP server gets in first.
        disk.race--;
        const all = JSON.parse(disk.raw ?? "{}");
        disk.raw = JSON.stringify({
          ...all,
          [`mcp${disk.race}`]: { primitives: [] },
        });
      }
      if (disk.raw !== args.expected) return false;
      disk.raw = args.json;
      return true;
    },
  ),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

import type { FenceStorePort } from "@/application/ports";
import { readFences, updateFences } from "../fence-store";

const add = async (store: FenceStorePort) => {
  const all = await store.read();
  await store.write({ ...all, mine: { primitives: [] } } as never);
};

beforeEach(() => {
  disk.raw = null;
  disk.race = 0;
});

it("creates the file, then keeps what another writer added meanwhile", async () => {
  expect(await readFences()).toEqual({});
  disk.race = 2;
  await updateFences(add);
  expect(Object.keys(await readFences()).sort()).toEqual([
    "mcp0",
    "mcp1",
    "mine",
  ]);
});

it("gives up rather than overwrite when the file never settles", async () => {
  disk.race = 99;
  await expect(updateFences(add)).rejects.toThrow("changed while saving");
  expect(Object.keys(await readFences())).not.toContain("mine");
});
