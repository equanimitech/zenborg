import { describe, expect, it } from "vitest";
import type { FenceDeps } from "@/application/ports";
import { rulesIn, withRules } from "@/domain/intervention/FenceRecords";
import type { RuleSpec } from "@/domain/intervention/RuleSpec";
import { fenceRows, holderLine } from "../use-cases/fenceRows";
import { fenceSite } from "../use-cases/fenceSite";
import {
  clearFences,
  declareBrowserGate,
  declareWateringHours,
  setFencesEnabled,
} from "../use-cases/fences";

function setup() {
  let all: Record<string, RuleSpec> = {};
  let n = 0;
  const deps: FenceDeps = {
    store: {
      read: async () => all,
      write: async (next) => {
        all = next;
      },
    },
    tally: { read: async () => ({}) },
    garden: {
      areas: async () => [
        { id: "music", name: "Music" },
        { id: "body", name: "Body" },
      ],
      activeCycleId: async () => "s1",
      cycles: async () => [{ id: "s1", name: "Winter", endDate: null }],
      phaseConfigs: async () => [],
    },
    newRuleId: () => `r${++n}`,
  };
  const rows = () =>
    fenceRows(all, {
      area: (id) => ({ music: "Music", body: "Body" })[id],
      season: () => "Winter",
    });
  return { deps, rows, all: () => all };
}

const site = { host: "youtube.com", hours: null, returnsTo: "music" } as const;

describe("fenceSite", () => {
  it("fences a site always, as a browser block", async () => {
    const { deps, rows, all } = setup();
    expect(
      await fenceSite(deps, { ...site, host: " WWW.YouTube.com " }),
    ).toEqual({ fenced: "youtube.com" });
    expect(all().r1.scope).toMatchObject({
      surface: "browser",
      domain: "youtube.com",
    });
    expect(rows()[0]).toMatchObject({
      name: "youtube.com",
      does: "blocks",
      when: "always",
      why: "Back to Music · for Winter",
      state: "standing",
      holders: ["browser"],
    });
  });

  it("fences a site between two hours", async () => {
    const { deps, rows, all } = setup();
    await fenceSite(deps, { ...site, hours: { fromHour: 16, toHour: 23 } });
    const [rule] = Object.values(all());
    expect(rule.primitives[0]).toMatchObject({
      kind: "schedule",
      window: { fromHour: 16, toHour: 23 },
      wraps: { kind: "cooldown" },
    });
    expect(rows()[0]).toMatchObject({
      target: { policy: "youtube.com" },
      when: "16:00 to 23:00",
    });
  });

  it("refuses a URL, an empty window, and a site already fenced", async () => {
    const { deps, all } = setup();
    const problems = async (s: Parameters<typeof fenceSite>[1]) => {
      const r = await fenceSite(deps, s);
      return "problems" in r ? r.problems.join() : "";
    };
    expect(
      await problems({ ...site, host: "https://youtube.com/feed" }),
    ).toContain("not a registrable host");
    expect(
      await problems({ ...site, hours: { fromHour: 9, toHour: 9 } }),
    ).toContain("two different hours");
    expect(all()).toEqual({});

    await fenceSite(deps, site);
    expect(await problems(site)).toContain("already fenced");
    expect(
      await problems({ ...site, hours: { fromHour: 9, toHour: 18 } }),
    ).toContain("already fenced");
    await setFencesEnabled(deps, { id: "r1" }, false, "x", "2026-12-26");
    expect(await problems(site)).toContain("resume it");
    expect(Object.keys(all())).toEqual(["r1"]);
  });
});

describe("fenceRows", () => {
  it("reads a watering policy as one row, and pauses and clears it whole", async () => {
    const { deps, rows, all } = setup();
    await declareWateringHours(deps, {
      name: "feeds",
      mode: "dry",
      window: { fromHour: 8, toHour: 12, weekdays: ["MON", "TUE"] },
      waters: ["Music"],
      restricts: { hosts: ["x.com", "chess.com"], areas: ["Body"] },
      unlockNote: "tomorrow",
    });
    await fenceSite(deps, site);
    const row = rows()[0];
    expect(row).toMatchObject({
      name: "feeds",
      covers: ["Body", "x.com", "chess.com"],
      does: "blocks",
      when: "08:00 to 12:00, Mon Tue",
      areaIds: ["body"],
      holders: ["claude-advice", "browser"],
    });

    await setFencesEnabled(deps, row.target, false, "in Zenborg", "2026-12-26");
    // Paused rows sink below standing ones.
    expect(rows().map((r) => [r.name, r.state])).toEqual([
      ["youtube.com", "standing"],
      ["feeds", "paused"],
    ]);
    expect(rows()[1].history).toBe("Paused 2026-12-26: in Zenborg");

    await clearFences(deps, row.target);
    expect(Object.keys(all())).toEqual(["r1"]);
  });

  it("says what a gate asks, and when a fence is only enforced elsewhere", async () => {
    const { deps, rows, all } = setup();
    await declareBrowserGate(deps, {
      host: "chess.com",
      returnsTo: ["Music"],
      everyMinutes: 20,
      prompt: "One more?",
    });
    expect(rows()[0].does).toBe("asks every 20 min there");

    const [gate] = Object.values(all());
    const resolver: RuleSpec = {
      ...gate,
      primitives: [
        {
          kind: "cooldown",
          enforcement: { at: "resolver", profile: "home" },
          duration: { type: "standing" },
          unlockPath: { type: "out_of_band", note: "x" },
        },
      ],
    };
    const [row] = fenceRows(
      { [gate.id]: resolver },
      { area: () => undefined, season: () => undefined },
    );
    expect(row.holders).toEqual(["none"]);
  });

  it("says when nothing enforces a fence", () => {
    const now = 1_000_000_000;
    const seen = { browser: now - 120_000, "claude-code": null };
    expect(holderLine("browser", seen, now)).toBe(
      "Held in the browser, seen 2 min ago",
    );
    expect(holderLine("claude-code", seen, now)).toMatch(
      /^Nothing enforces this yet/,
    );
  });
});

it("an app write keeps openings, the allowance and unknown records", () => {
  const rule = { id: "r1", primitives: [] } as unknown as RuleSpec;
  const file = {
    r1: rule,
    r2: { ...rule, id: "r2" },
    "pass-allowance": { kind: "pass-allowance", perMonth: 4 },
    "opening:x": { kind: "opening" },
    later: { from: "a newer build" },
  };
  expect(Object.keys(rulesIn(file))).toEqual(["r1", "r2"]);
  expect(withRules(file, { r1: rule })).toEqual({
    r1: rule,
    "pass-allowance": file["pass-allowance"],
    "opening:x": file["opening:x"],
    later: file.later,
  });
});
