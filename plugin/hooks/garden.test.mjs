import { test } from "node:test";
import assert from "node:assert/strict";

const { reading, matchHabits, levelOf, searchTaps, tapLabel } = await import("./garden.ts");

const TODAY = "2026-10-27";
const at = (h, m = 0) => new Date(2026, 9, 27, h, m);
const phases = {
  m: { phase: "MORNING", label: "Morning", startHour: 7, endHour: 13 },
  a: { phase: "AFTERNOON", label: "Afternoon", startHour: 13, endHour: 19 },
};
const areas = { fun: { id: "fun", name: "Leisure", emoji: "🍿" } };
const vault = (over = {}) => ({ active: {}, moments: {}, habits: {}, areas, phases, ...over });
const moment = (id, name, phase, extra = {}) => ({ id, name, day: TODAY, phase, ...extra });
const filmMoment = (phase) => moment("n", "film", phase, { areaId: "fun" });

test("in a moment: the dive, no offers, no clock", () => {
  const r = reading(
    vault({ active: { momentId: "n", at: at(8).toISOString() }, moments: { n: filmMoment("MORNING") } }),
    at(9),
  );
  assert.equal(r.status, "≋ 🍿 film");
  assert.equal(r.band, null);
  assert.equal(r.dive.momentId, "n");
  assert.equal(r.dive.line, "≋ 🍿 film");
});

test("a running timer from the browser gate is not cut short by the phase", () => {
  const over = (until) => vault({ active: { momentId: "n", at: at(6).toISOString(), until }, moments: { n: filmMoment("AFTERNOON") } });
  assert.equal(reading(over(at(9, 15).toISOString()), at(9)).dive?.momentId, "n");
  assert.equal(reading(over(at(8, 45).toISOString()), at(9)).dive, null);
});

test("a moment of another phase, set since this one began, was meant", () => {
  const over = (setAt) => vault({ active: { momentId: "n", at: setAt.toISOString() }, moments: { n: filmMoment("AFTERNOON") } });
  assert.equal(reading(over(at(7, 1)), at(9)).dive?.momentId, "n");
  assert.equal(reading(over(at(6, 59)), at(9)).dive, null);
});

test("a night past midnight began yesterday", () => {
  const phases = { n: { phase: "NIGHT", label: "Night", startHour: 22, endHour: 6 } };
  const v = vault({ phases, active: { momentId: "n", at: at(23).toISOString() }, moments: { n: filmMoment("EVENING") } });
  assert.equal(reading(v, new Date(2026, 9, 28, 1)).dive?.momentId, "n");
});

test("an active moment from another phase offers three of this phase's moments, in order", () => {
  const r = reading(
    vault({
      active: { momentId: "n", at: at(6).toISOString() },
      moments: {
        n: filmMoment("AFTERNOON"),
        d: moment("d", "read", "MORNING", { order: 4 }),
        b: moment("b", "tea", "MORNING", { emoji: "🥐", order: 2 }),
        a: moment("a", "sit", "MORNING", { emoji: "🧘", order: 1 }),
        c: moment("c", "walk", "MORNING", { emoji: "🟰", order: 3 }),
      },
    }),
    at(9),
  );
  assert.equal(r.status, "≋ 🍿 film · from the afternoon");
  assert.deepEqual(r.band, {
    day: TODAY,
    phase: "MORNING",
    line: "≋ film is from the afternoon",
    taps: [
      { kind: "tend", momentId: "n", label: "Still film" },
      { kind: "tend", momentId: "a", label: "🧘 sit" },
      { kind: "tend", momentId: "b", label: "🥐 tea" },
      { kind: "tend", momentId: "c", label: "🟰 walk" },
    ],
  });
});

test("hours in the same phase never go stale", () => {
  const r = reading(vault({ active: { momentId: "n", at: at(7).toISOString() }, moments: { n: filmMoment("MORNING") } }), at(12, 59));
  assert.equal(r.status, "≋ 🍿 film");
  assert.equal(r.band, null);
});

test("nothing planted: habits of this phase, unarchived, in order, as plant taps", () => {
  const r = reading(
    vault({
      habits: {
        h2: { id: "h2", name: "run", phase: "MORNING", order: 2 },
        h1: { id: "h1", name: "sit", phase: "MORNING", emoji: "🧘", order: 1 },
        h0: { id: "h0", name: "old", phase: "MORNING", order: 0, isArchived: true },
        h4: { id: "h4", name: "nap", phase: "AFTERNOON", order: 0 },
      },
    }),
    at(9),
  );
  assert.equal(r.status, "≋ Morning");
  assert.equal(r.band.line, "≋ Nothing planted this morning");
  assert.deepEqual(r.band.taps, [
    { kind: "plant", habitId: "h1", label: "+ 🧘 sit" },
    { kind: "plant", habitId: "h2", label: "+ run" },
  ]);
});

test("a pointer to a moment off today's board reads as none", () => {
  const r = reading(
    vault({
      active: { momentId: "n", at: at(8).toISOString() },
      moments: { n: { ...filmMoment("MORNING"), day: "2026-10-20" }, a: moment("a", "sit", "MORNING") },
    }),
    at(9),
  );
  assert.equal(r.status, "≋ Morning");
  assert.equal(r.band.line, "≋ No intention this morning");
});

test("nothing to offer: status only", () => {
  assert.deepEqual(reading(vault(), at(9)), { status: "≋ Morning", band: null, dive: null });
});

test("habits in other phases only: the band stays, with no taps, so search remains", () => {
  const r = reading(vault({ habits: { h: { id: "h", name: "nap", phase: "AFTERNOON" } } }), at(9));
  assert.deepEqual(r.band.taps, []);
});

test("outside every phase: nothing at all", () => {
  assert.equal(reading(vault(), at(22)), null);
});

const habits = {
  a: { id: "a", name: "Café time", phase: "MORNING", order: 3 },
  b: { id: "b", name: "iced cafe", phase: "AFTERNOON", order: 1 },
  c: { id: "c", name: "cafetière", order: 2 },
  d: { id: "d", name: "cafe old", isArchived: true, order: 0 },
  e: { id: "e", name: "run", order: 4 },
};
const ids = (q, limit) => matchHabits(habits, q, limit).map((h) => h.id);

test("matchHabits: folds case and accents, skips archived, matches any phase", () => {
  assert.deepEqual(ids("CAFÉ").sort(), ["a", "b", "c"]);
});

test("matchHabits: prefix matches first, then by order", () => {
  assert.deepEqual(ids("cafe"), ["c", "a", "b"]);
});

test("matchHabits: blank query matches nothing", () => {
  assert.deepEqual([ids(""), ids("   ")], [[], []]);
});

test("matchHabits: limited to three by default", () => {
  const many = Object.fromEntries([1, 2, 3, 4].map((i) => [i, { id: `${i}`, name: `x${i}`, order: i }]));
  assert.equal(matchHabits(many, "x").length, 3);
  assert.equal(matchHabits(many, "x", 4).length, 4);
});

test("band habits: workspace area, then craft areas, then the rest, order breaking ties", () => {
  const A = {
    w: { id: "w", name: "Workshop Alpha", tags: [], surfaces: { paths: ["/src/alpha"] } },
    c: { id: "c", name: "Craft Beta", tags: ["craft"] },
    r: { id: "r", name: "Rest Gamma", tags: ["texture"] },
  };
  const h = (id, areaId, order) => ({ id, name: id, phase: "MORNING", areaId, order });
  const habits = { r1: h("r1", "r", 1), r2: h("r2", "r", 2), c1: h("c1", "c", 3), c2: h("c2", "c", 4), w1: h("w1", "w", 5) };
  const ids = (cwd) => reading(vault({ areas: A, habits }), at(9), cwd).band.taps.map((t) => t.habitId);
  assert.deepEqual(ids("/src/alpha/pkg"), ["w1", "c1", "c2"]);
  assert.deepEqual(ids("/elsewhere"), ["c1", "c2", "r1"]);
  assert.deepEqual(ids(undefined), ["c1", "c2", "r1"]);
});

test("band habits: cwd segment falls back to the squashed area name", () => {
  const A = {
    e: { id: "e", name: "equanimi.tech", tags: [] },
    o: { id: "o", name: "Other", tags: [] },
  };
  const habits = {
    o1: { id: "o1", name: "o1", phase: "MORNING", areaId: "o", order: 1 },
    e1: { id: "e1", name: "e1", phase: "MORNING", areaId: "e", order: 2 },
  };
  const first = (cwd) => reading(vault({ areas: A, habits }), at(9), cwd).band.taps[0].habitId;
  assert.equal(first("/home/me/Developer/equanimitech/app"), "e1");
  assert.equal(first("/home/me/nowhere"), "o1");
});

test("band habits: a declared path beats the name fallback, deepest prefix wins", () => {
  const A = {
    n: { id: "n", name: "Zen", tags: [] },
    d: { id: "d", name: "Declared", tags: [], surfaces: { paths: ["/w/zen"] } },
    k: { id: "k", name: "Deeper", tags: [], surfaces: { paths: ["/w/zen/deep"] } },
  };
  const habits = Object.fromEntries(
    ["n", "d", "k"].map((a, i) => [`${a}1`, { id: `${a}1`, name: a, phase: "MORNING", areaId: a, order: i }]),
  );
  const first = (cwd) => reading(vault({ areas: A, habits }), at(9), cwd).band.taps[0].habitId;
  assert.equal(first("/w/zen/src"), "d1");
  assert.equal(first("/w/zen/deep/x"), "k1");
});

const people = {
  1: { key: "ada", name: "Ada Example", aliases: ["Ada"] },
  2: { key: "cal", name: "Cal" },
  3: { key: "me", name: "Me", isSelf: true },
};
const places = {
  1: { key: "cafe", name: "Avalon Cafe", parentKey: "avalon" },
  2: { key: "avalon", name: "Avalon", parentKey: null },
};
const cycles = { c: { id: "c", startDate: "2026-10-01", endDate: null, areaIntentions: { fun: "slow evenings\nmore" } } };

test("the dive holds who, where, season, guidance and links", () => {
  const v = vault({
    people, places, cycles,
    habits: { h: { id: "h", name: "dinner", areaId: "fun", guidance: "phones away\nlong text", link: "https://example.com/menu" } },
    moments: { n: { ...filmMoment("MORNING"), name: "dinner", habitId: "h", personIds: ["me", "ada", "cal"], placeIds: ["avalon", "cafe"], refs: ["https://example.com/menu"] } },
    active: { momentId: "n", at: at(8).toISOString() },
  });
  const r = reading(v, at(9));
  assert.deepEqual(r.dive, {
    momentId: "n",
    line: "≋ 🍿 dinner · with Ada and Cal · at Avalon Cafe",
    season: "slow evenings",
    guidance: "phones away",
    links: ["https://example.com/menu"],
  });
  assert.equal(r.status, "≋ 🍿 dinner · Ada +1");
});

test("tapLabel: first name, else the place, else the label; an unknown key reads as itself", () => {
  const v = vault({ people, places });
  const l = (m) => tapLabel(v, { id: "x", name: "tea", ...m });
  assert.equal(l({ personIds: ["zoe"] }), "tea · zoe");
  assert.equal(l({ personIds: ["me"], placeIds: ["cafe"] }), "tea · Avalon Cafe");
  assert.equal(l({}), "tea");
});

test("the dive's levels: areas with something in them, the session's own first; then moments and habits, most planted first", () => {
  const areas = {
    fun: { id: "fun", name: "Leisure", order: 1 },
    th: { id: "th", name: "Themia", order: 2 },
    no: { id: "no", name: "Empty", order: 0 },
  };
  const h = (id, extra = {}) => ({ id, name: id, areaId: "fun", ...extra });
  const v = vault({
    areas, cycles,
    habits: { rare: h("rare"), often: h("often"), here: h("here"), taper: h("taper", { attitude: "PRUNING" }), api: h("api", { areaId: "th" }) },
    moments: {
      now: moment("now", "here", "MORNING", { habitId: "here" }),
      p1: { ...moment("p1", "often", "MORNING", { habitId: "often" }), day: "2026-10-20" },
    },
  });
  assert.deepEqual(levelOf(v, null, at(9), "/x/themia").taps.map((t) => t.areaId), ["th", "fun"]);
  const fun = levelOf(v, "fun", at(9));
  assert.equal(fun.season, "slow evenings");
  assert.deepEqual(fun.taps.map((t) => t.momentId ?? t.habitId), ["now", "often", "rare"]);
  assert.equal(levelOf(v, null, at(22)), null);
});

test("search finds this phase's moments, habits and areas, and never plants what is already here", () => {
  const v = vault({
    habits: { h: { id: "h", name: "film club", areaId: "fun" }, g: { id: "g", name: "film notes" } },
    areas: { fun: { id: "fun", name: "Films" } },
    moments: { n: moment("n", "film club", "MORNING", { habitId: "h" }) },
  });
  assert.deepEqual(searchTaps(v, "film", at(9)).map((t) => t.kind), ["tend", "plant", "area"]);
});

const { resolveNow } = await import("./garden.ts");
const nowVault = () =>
  vault({
    areas: { ...areas, th: { id: "th", name: "Themia", surfaces: { paths: ["/w/themia"] } } },
    moments: {
      s: moment("s", "Stratégie", "MORNING", { emoji: "♟️" }),
      l: moment("l", "lunch", "AFTERNOON"),
      c: { id: "c", name: "call", emoji: "📞" },
      x: { id: "x", name: "old call", day: "2026-10-20", phase: "MORNING" },
    },
    habits: { h: { id: "h", name: "singing", emoji: "🎸", phase: "EVENING" }, g: { id: "g", name: "gone", isArchived: true } },
  });
const plan = (words, cwd) => resolveNow(nowVault(), words, at(9), cwd);

test("/now resolves: this phase, other phase, board, habit, new", () => {
  assert.deepEqual(plan("strat"), { kind: "set", momentId: "s", text: "≋ ♟️ Stratégie, now" });
  assert.deepEqual(plan("lun"), { kind: "set", momentId: "l", text: "≋ lunch, now" });
  assert.deepEqual(plan("call"), {
    kind: "move", momentId: "c", day: TODAY, phase: "MORNING", text: "≋ 📞 call, from the board",
  });
  assert.deepEqual(plan("sing"), {
    kind: "plant", habitId: "h", day: TODAY, phase: "MORNING", text: "≋ 🎸 singing, planted",
  });
  assert.equal(plan("gone").kind, "create");
  assert.deepEqual(plan("deep work", "/w/themia/x"), {
    kind: "create", name: "deep work", areaId: "th", day: TODAY, phase: "MORNING",
    text: '≋ new moment "deep work" planted in Themia',
  });
  assert.equal(plan("deep work").text, '≋ new moment "deep work" planted');
});

test("/now: more than 3 new words refuses, no words hints", () => {
  assert.deepEqual(plan("a b c d"), { kind: "reply", text: "now: 3 words or fewer, nothing changed" });
  assert.deepEqual(plan(""), { kind: "reply", text: "now: Stratégie" });
});

test("a label that already starts with the glyph is not prefixed twice", () => {
  const v = vault({
    moments: { s: { id: "s", name: "zenborg", emoji: "≋", day: TODAY, phase: "MORNING" } },
    active: { momentId: "s", at: new Date(at(9).getTime() - 60_000).toISOString() },
  });
  assert.equal(reading(v, at(9)).status, "≋ zenborg");
});
