// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { registerNavigator } from "@/lib/navigate";
import { viewCommands } from "../view-commands";

it("switches views through the router, never a page load (#252)", () => {
  const push = vi.fn();
  registerNavigator(push);
  const before = window.location.href;

  for (const id of ["view.plant", "view.cultivate", "view.harvest"]) {
    viewCommands.find((c) => c.id === id)?.action();
  }

  expect(push.mock.calls.flat()).toEqual(["/plant", "/cultivate", "/harvest"]);
  expect(window.location.href).toBe(before);
});
