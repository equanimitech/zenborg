import { beforeEach, describe, expect, it, vi } from "vitest";

const log = vi.hoisted(() => ({ host: [] as unknown[] | null, outbox: [] as unknown[], since: 0 }));
vi.mock("wxt/storage", () => ({
  storage: { defineItem: (_: string, o: { fallback: unknown }) => ({ getValue: async () => o.fallback, setValue: async () => {} }) },
}));
vi.mock("@/modules/relay/client", () => ({
  queryAllEvents: async (since: number) => ((log.since = since), log.host),
}));
vi.mock("@/modules/activity/log", () => ({ readEventsSince: async () => log.outbox }));

import { dayKey, dwellTodayFor, evaluateGate } from "./decide";

const MIN = 60_000;
const T0 = new Date(2026, 9, 31, 21, 0).getTime();
let n = 0;
const ev = (min: number, kind: string, domain?: string) => ({
  id: `e${n++}`, surface: "browser", kind, ts: T0 + min * MIN, sessionId: "s", payload: domain ? { domain } : {},
});
const at = (min: number) => T0 + min * MIN;
const minutes = async (now: number) => {
  const ms = await dwellTodayFor(["youtube.com"], now);
  return ms === null ? null : ms / MIN;
};

beforeEach(() => {
  log.host = [];
  log.outbox = [];
});

describe("dwellTodayFor", () => {
  it("counts the stretch still running, past 30 quiet minutes while a video plays", async () => {
    log.host = [ev(0, "tab_activated", "youtube.com"), ev(0, "video_started", "youtube.com"), ev(2, "idle_start")];
    expect(await minutes(at(25))).toBe(25);
    expect(await minutes(at(45))).toBe(45);
  });

  it("does not run on while idle with nothing playing", async () => {
    log.host = [ev(0, "tab_activated", "youtube.com"), ev(2, "idle_start")];
    expect(await minutes(at(25))).toBe(2);
  });

  it("never goes down as a quiet read passes 30 minutes", async () => {
    log.host = [ev(0, "tab_activated", "youtube.com")];
    expect(await minutes(at(30))).toBe(30);
    expect(await minutes(at(31))).toBe(30);
  });

  it("adds what is not flushed yet, once", async () => {
    const seen = ev(10, "tab_activated", "a.com");
    log.host = [ev(0, "tab_activated", "youtube.com"), seen];
    log.outbox = [seen, ev(12, "tab_activated", "youtube.com")];
    expect(await minutes(at(15))).toBe(13);
  });

  it("counts subdomains, not look-alikes", async () => {
    log.host = [ev(0, "tab_activated", "m.youtube.com"), ev(10, "tab_activated", "notyoutube.com")];
    expect(await minutes(at(20))).toBe(10);
  });

  it("is unknown, and fires nothing, when the host does not answer", async () => {
    log.host = null;
    log.outbox = [ev(0, "tab_activated", "youtube.com")];
    expect(await minutes(at(25))).toBeNull();
    const gate = {
      ruleId: "r", domains: ["youtube.com"], everyMinutes: 1, friction: { type: "confirmation" },
      proceed: { label: "", action: { type: "continue" } }, abort: { label: "" },
    } as const;
    expect(await evaluateGate(gate, at(25))).toEqual({ fire: false, dwellMs: null });
  });

  it("the day turns at 07h, not midnight", async () => {
    const late = new Date(2026, 10, 1, 0, 30).getTime();
    await minutes(late);
    expect(log.since).toBe(new Date(2026, 9, 31, 7).getTime());
    expect(dayKey(late)).toBe(dayKey(T0));
    expect(dayKey(new Date(2026, 10, 1, 7).getTime())).not.toBe(dayKey(T0));
  });
});
