import { readFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

/**
 * The desktop app's web layer in a plain browser: a stand-in for the Tauri
 * bridge over an in-page vault. Mirrors src-tauri/src/vault (read, replace,
 * change events); everything else Tauri answers null. Synthetic data only.
 */
export async function mockVault(
  page: Page,
  extra: Record<string, unknown> = {},
): Promise<void> {
  const garden = JSON.parse(
    readFileSync(path.join(__dirname, "..", "fixtures", "garden.json"), "utf8"),
  ).data;
  await page.addInitScript(
    (seed: Record<string, unknown>) => {
      const key = "mock-vault";
      const files: Record<string, string> =
        JSON.parse(sessionStorage.getItem(key) ?? "null") ??
        Object.fromEntries(
          Object.entries(seed).map(([k, v]) => [k, JSON.stringify(v)]),
        );
      const callbacks = new Map<number, (e: unknown) => void>();
      const listeners: number[] = [];
      let n = 0;
      const save = () => sessionStorage.setItem(key, JSON.stringify(files));
      const w = window as unknown as Record<string, unknown>;
      w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
      w.__TAURI_INTERNALS__ = {
        metadata: {
          currentWindow: { label: "main" },
          currentWebview: { label: "main" },
        },
        transformCallback: (cb: (e: unknown) => void) => {
          callbacks.set(++n, cb);
          return n;
        },
        unregisterCallback: (id: number) => callbacks.delete(id),
        invoke: async (cmd: string, a: Record<string, never> = {}) => {
          const args = a as unknown as {
            collection: string;
            json: string;
            expected: string | null;
            event: string;
            handler: number;
          };
          if (cmd === "vault_read_collection")
            return files[args.collection] ?? null;
          if (cmd === "vault_replace_collection") {
            if ((files[args.collection] ?? null) !== args.expected)
              return false;
            files[args.collection] = args.json;
            save();
            return true;
          }
          if (cmd === "activity_read") return seed.__log ?? [];
          if (cmd === "plugin:event|listen") {
            if (args.event === "vault:collection-changed")
              listeners.push(args.handler);
            return args.handler;
          }
          return null;
        },
      };
      /** Another writer, as the MCP server would be. */
      w.externalWrite = (collection: string, value: unknown) => {
        files[collection] = JSON.stringify(value);
        save();
        for (const id of listeners)
          callbacks.get(id)?.({
            event: "vault:collection-changed",
            id,
            payload: { collection, change_type: "modified" },
          });
      };
      w.readFile = (collection: string) =>
        JSON.parse(files[collection] ?? "{}");
    },
    { ...garden, ...extra },
  );
}
