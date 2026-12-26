// @vitest-environment happy-dom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import type { FenceRow } from "@/application/use-cases/fenceRows";
import { FenceList, type FenceListProps } from "../FenceList";

globalThis.React = React;
afterEach(cleanup);

const row = (over: Partial<FenceRow> = {}): FenceRow => ({
  target: { id: "r1" },
  name: "youtube.com",
  covers: ["youtube.com"],
  does: "blocks",
  when: "always",
  why: "Back to Music",
  areaIds: [],
  state: "standing",
  holders: ["browser"],
  ...over,
});

function show(over: Partial<FenceListProps> = {}) {
  const props: FenceListProps = {
    rows: [row()],
    seen: { browser: null, "claude-code": null },
    now: 0,
    areas: [{ id: "music", name: "Music" }],
    areaColor: () => "#123456",
    problems: [],
    onPause: vi.fn(async () => true),
    onClear: vi.fn(async () => true),
    onFence: vi.fn(async () => true),
    ...over,
  };
  render(<FenceList {...props} />);
  return props;
}

const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

it("pauses at once, but clears only after asking in place", () => {
  const props = show();
  press("Pause");
  expect(props.onPause).toHaveBeenCalledWith(props.rows[0], false);

  press("Clear");
  expect(props.onClear).not.toHaveBeenCalled();
  press("Keep it");
  press("Clear");
  press("Clear it");
  expect(props.onClear).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("says so when nothing enforces a fence", () => {
  show();
  expect(screen.getByText(/Nothing enforces this yet/)).toBeInTheDocument();
});

it("carries an area's colour only on a fence scoped to that area", () => {
  show({
    rows: [
      row(),
      row({ target: { policy: "feeds" }, name: "feeds", areaIds: ["music"] }),
    ],
  });
  const swatches = (name: string) =>
    within(screen.getByRole("listitem", { name }))
      .getByText(name)
      .parentElement?.querySelectorAll("[data-area-swatch]").length;
  expect(swatches("youtube.com")).toBe(0);
  expect(swatches("feeds")).toBe(1);
});

it("fences a site between hours, and shows every problem", () => {
  const props = show({ problems: ["one", "two"] });
  expect(screen.getByRole("alert")).toHaveTextContent("onetwo");
  fireEvent.change(screen.getByLabelText("Site"), {
    target: { value: "chess.com" },
  });
  fireEvent.change(screen.getByLabelText("When"), {
    target: { value: "hours" },
  });
  fireEvent.change(screen.getByLabelText("From"), { target: { value: "16" } });
  fireEvent.change(screen.getByLabelText("To"), { target: { value: "23" } });
  press("Fence it");
  expect(props.onFence).toHaveBeenCalledWith({
    host: "chess.com",
    hours: { fromHour: 16, toHour: 23 },
    returnsTo: "music",
  });
});
