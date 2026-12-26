import { describe, expect, it } from "vitest";
import type { TodayMoment } from "../../relay/client";
import {
  gateMomentFor,
  isLinked,
  minuteChoices,
  offerFor,
  readReflectRequest,
  readStartRequest,
  reflectionDue,
  REFLECT_WINDOW_MS,
} from "./intention";

const moment = (over: Partial<TodayMoment> = {}): TodayMoment => ({
  id: "yt",
  name: "YouTube",
  phase: "EVENING",
  areaName: "Leisure",
  areaEmoji: "",
  areaColor: "",
  active: false,
  startTime: null,
  durationMin: null,
  status: "accepted",
  ...over,
});

describe("gateMomentFor", () => {
  it("offers nothing when no moment for the host is planted today", () => {
    expect(gateMomentFor("youtube.com", [])).toBeNull();
    expect(gateMomentFor("youtube.com", [moment({ id: "r", name: "Run" })])).toBeNull();
  });

  it("matches a moment's refs, subdomains included", () => {
    const board = [moment({ id: "m", name: "Lecture", hosts: ["www.youtube.com"] })];
    expect(gateMomentFor("m.youtube.com", board)?.momentId).toBe("m");
  });

  it("falls back to a habit or moment named after the site", () => {
    expect(gateMomentFor("chess.com", [moment({ id: "c", name: "Blitz", habitName: "Chess" })])?.momentId).toBe("c");
    expect(gateMomentFor("youtube.com", [moment()])?.momentId).toBe("yt");
  });

  it("does not offer the moment already in force", () => {
    expect(gateMomentFor("youtube.com", [moment({ active: true })])).toBeNull();
  });

  it("prefers a refs match over a name match", () => {
    const board = [moment({ id: "byName" }), moment({ id: "byRef", name: "Talk", hosts: ["youtube.com"] })];
    expect(gateMomentFor("youtube.com", board)?.momentId).toBe("byRef");
  });

  it("does not match a different site sharing a suffix", () => {
    expect(gateMomentFor("notyoutube.com", [moment({ name: "Talk", hosts: ["youtube.com"] })])).toBeNull();
  });
});

describe("offerFor", () => {
  const chess = { id: "ch", name: "Chess", hosts: ["www.chess.com"], season: "one game well" };
  const board = (moments: TodayMoment[], habits = [chess]) => ({ moments, habits });

  it("offers to plant the linked habit when nothing for the site is planted", () => {
    expect(offerFor("chess.com", board([]))).toMatchObject({ habitId: "ch", context: ["one game well"] });
    expect(offerFor("chess.com", board([]))?.momentId).toBeUndefined();
  });

  it("prefers the planted moment, with who and where", () => {
    const m = moment({ id: "m", name: "Blitz", habitName: "Chess", people: ["Ada", "Cal"], places: ["Avalon"] });
    const offer = offerFor("chess.com", board([m]));
    expect(offer?.momentId).toBe("m");
    expect(offer?.habitId).toBeUndefined();
    expect(offer?.context).toEqual(["with Ada and Cal · at Avalon"]);
  });

  it("offers nothing while the site's own moment is in force, by name or by habit", () => {
    expect(offerFor("chess.com", board([moment({ name: "Chess", active: true })]))).toBeNull();
    expect(offerFor("chess.com", board([moment({ name: "Blitz", habitId: "ch", active: true })]))).toBeNull();
  });

  it("offers nothing on a site no habit is for", () => {
    expect(offerFor("example.com", board([]))).toBeNull();
    expect(isLinked("example.com", [chess])).toBe(false);
    expect(isLinked("chess.com", [chess])).toBe(true);
  });
});

describe("minuteChoices", () => {
  it("defaults to the moment's own duration", () => {
    expect(minuteChoices(45)).toEqual([45, 15, 30, 60]);
    expect(minuteChoices(30)).toEqual([30, 15, 60]);
  });
  it("else the short list", () => {
    expect(minuteChoices(null)).toEqual([15, 30, 60]);
    expect(minuteChoices(9999)).toEqual([15, 30, 60]);
  });
});

describe("reflectionDue", () => {
  const s = { domain: "youtube.com", momentId: "yt", name: "YouTube", intention: "one talk", until: 1_000 };
  it("asks on the host once the switch has ended", () => {
    expect(reflectionDue(s, "youtube.com", 999)).toBe(false);
    expect(reflectionDue(s, "youtube.com", 1_000)).toBe(true);
    expect(reflectionDue(s, "chess.com", 1_000)).toBe(false);
    expect(reflectionDue(null, "youtube.com", 1_000)).toBe(false);
  });
  it("asks once", () => {
    expect(reflectionDue({ ...s, asked: true }, "youtube.com", 1_000)).toBe(false);
  });
  it("lets an old end go unasked", () => {
    expect(reflectionDue(s, "youtube.com", 1_000 + REFLECT_WINDOW_MS)).toBe(false);
  });
});

describe("page requests", () => {
  it("accepts a well-formed start and refuses the rest", () => {
    const plant = { type: "kairos-gate-start", habitId: "ch", minutes: 15, intention: "one game" };
    expect(readStartRequest(plant)).toEqual({ habitId: "ch", minutes: 15, intention: "one game" });
    expect(readStartRequest({ ...plant, momentId: "yt" })).toBeNull(); // exactly one
    const ok = { type: "kairos-gate-start", momentId: "yt", minutes: 15, intention: " one talk " };
    expect(readStartRequest(ok)).toEqual({ momentId: "yt", minutes: 15, intention: "one talk" });
    expect(readStartRequest({ ...ok, minutes: 0 })).toBeNull();
    expect(readStartRequest({ ...ok, minutes: 1.5 })).toBeNull();
    expect(readStartRequest({ ...ok, intention: "  " })).toBeNull();
    expect(readStartRequest({ ...ok, type: "other" })).toBeNull();
  });
  it("reads a reflection, a skip, and ignores other messages", () => {
    expect(readReflectRequest({ type: "kairos-gate-reflect", text: " a good talk " })).toEqual({ text: "a good talk" });
    expect(readReflectRequest({ type: "kairos-gate-reflect", text: null })).toEqual({ text: null });
    expect(readReflectRequest({ type: "kairos-gate-check" })).toBeUndefined();
  });
});
