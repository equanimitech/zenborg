/**
 * The garden as the moment band reads it. Pure: no I/O, so it runs under
 * `node --test` and inside the Claude Code mod alike.
 */
import type { Band, Dive, Tap } from "../types";
import { staleReason, wakingDayKey } from "../domain/attention/ActiveMoment.ts";
import { addDays } from "./board.ts";

export interface PhaseConfig {
  phase: string;
  label: string;
  emoji?: string | null;
  startHour: number;
  endHour: number;
}
interface Named {
  name: string;
  emoji?: string | null;
  areaId?: string | null;
  order?: number;
}
export interface Moment extends Named {
  id: string;
  day?: string | null;
  phase?: string | null;
  cyclePlanId?: string | null;
  habitId?: string | null;
  /** Registry keys of who is there and where; names live in people.json and places.json. */
  personIds?: string[];
  placeIds?: string[];
  refs?: readonly string[];
}
export interface Person {
  name: string;
  key: string;
  aliases?: string[];
  isSelf?: boolean;
}
export interface Place {
  name: string;
  key: string;
  parentKey?: string | null;
}
export interface Habit extends Named {
  id: string;
  phase?: string | null;
  isArchived?: boolean;
  /** "PRUNING" marks a deliberate taper. */
  attitude?: string | null;
  guidance?: string;
  link?: string;
}
export interface Cycle {
  id: string;
  /** "YYYY-MM-DD", inclusive both ends. */
  startDate: string;
  endDate: string | null;
  /** What each area means this season, in the gardener's words. */
  areaIntentions?: Record<string, string>;
}
export interface Area {
  id: string;
  name: string;
  emoji?: string | null;
  order?: number;
  tags?: string[];
  /** Territory the area declares; `paths` are absolute prefixes. */
  surfaces?: { paths?: string[] } | null;
}
export interface Vault {
  /** The pointer in force (already resolved); `until` marks a timed switch. */
  active: { momentId?: string; at?: string; until?: string };
  moments: Record<string, Moment>;
  habits: Record<string, Habit>;
  areas: Record<string, Area>;
  phases: Record<string, PhaseConfig>;
  cycles: Record<string, Cycle>;
  people?: Record<string, Person>;
  places?: Record<string, Place>;
}
/** The topic the gardener is studying (an oliba run), read by Haiku into one habit; holds for its (day, phase). */
export interface Study {
  day: string;
  phase: string;
  topic: string;
  habitId: string;
}
export interface Reading {
  status: string;
  band: Band | null;
  /** The moment the gardener is in, when the pointer holds; null once surfaced or left behind by the phase. */
  dive: Dive | null;
}

const MAX_TAPS = 3;
/** Buttons one level of the dive shows; the search field reaches the rest. */
const MAX_LEVEL = 10;
const MAX_LINKS = 3;
export const LOOKBACK_DAYS = 56;

/** Unarchived habits that are not being tapered: the only ones ever offered. */
export const offerable = (h: Habit | undefined): h is Habit => !!h && !h.isArchived && h.attitude !== "PRUNING";

/** Plantings of each habit in the 56 days up to `today`. */
function plantCounts(v: Vault, today: string): Map<string, number> {
  const from = addDays(today, -LOOKBACK_DAYS);
  const n = new Map<string, number>();
  for (const m of Object.values(v.moments)) {
    if (m.habitId && m.day && m.day >= from && m.day <= today) n.set(m.habitId, (n.get(m.habitId) ?? 0) + 1);
  }
  return n;
}

/** Of `ids`, the habit planted on most days in the 56 days up to `today`; ties by id. */
export function mostPlanted(v: Vault, ids: string[], today: string): string | undefined {
  const n = plantCounts(v, today);
  return [...ids].sort((a, b) => (n.get(b) ?? 0) - (n.get(a) ?? 0) || a.localeCompare(b))[0];
}

export function currentPhase(phases: PhaseConfig[], now: Date): PhaseConfig | null {
  const hour = now.getHours();
  for (const cfg of phases) {
    const { startHour, endHour } = cfg;
    const inside =
      endHour <= startHour
        ? hour >= startHour || hour < endHour
        : hour >= startHour && hour < endHour;
    if (inside) return cfg;
  }
  return null;
}

/** "this morning", "tonight". */
const thisPhase = (label: string) =>
  label.toLowerCase() === "night" ? "tonight" : `this ${label.toLowerCase()}`;

/** "<emoji> <name>", the emoji falling back to the area's. */
export const labelOf = (areas: Record<string, Area>) => (x: Named) => {
  const emoji = x.emoji ?? (x.areaId ? areas[x.areaId]?.emoji : undefined);
  return emoji ? `${emoji} ${x.name}` : x.name;
};

/** Who and where, by name: a key nobody holds reads as itself; the gardener is not company. */
export function companyOf(v: Vault, m: Pick<Moment, "personIds" | "placeIds">): { people: string[]; places: string[] } {
  const people = Object.values(v.people ?? {});
  const places = Object.values(v.places ?? {});
  const parentOf = (key: string) => places.find((p) => p.key === key)?.parentKey ?? undefined;
  // A cafe and its city are both named on the moment; the finest grain says it.
  const coarse = new Set<string>();
  for (const id of m.placeIds ?? []) {
    for (let up = parentOf(id); up !== undefined && !coarse.has(up); up = parentOf(up)) coarse.add(up);
  }
  return {
    people: (m.personIds ?? []).flatMap((key) => {
      const p = people.find((x) => x.key === key);
      return p?.isSelf ? [] : [p ? (p.aliases?.[0] ?? p.name) : key];
    }),
    places: (m.placeIds ?? []).filter((id) => !coarse.has(id)).map((id) => places.find((p) => p.key === id)?.name ?? id),
  };
}

const listed = (names: string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/** " · with Ada and Cal · at Avalon"; "" when nobody and nowhere. */
export function companyText(v: Vault, m: Moment): string {
  const { people, places } = companyOf(v, m);
  return `${people.length ? ` · with ${listed(people)}` : ""}${places.length ? ` · at ${listed(places)}` : ""}`;
}

/** A moment's button: its label and the first name, "🍷 dinner · Ada +1"; the place when nobody is named. */
export function tapLabel(v: Vault, m: Moment): string {
  const { people, places } = companyOf(v, m);
  const names = people.length ? people : places;
  const more = names.length > 1 ? ` +${names.length - 1}` : "";
  return `${labelOf(v.areas)(m)}${names.length ? ` · ${names[0]}${more}` : ""}`;
}

/** When the running phase began, today or (a phase past midnight) yesterday. */
function phaseStart(phase: PhaseConfig, now: Date): number {
  const start = new Date(now);
  start.setHours(phase.startHour, 0, 0, 0);
  if (start > now) start.setDate(start.getDate() - 1);
  return start.getTime();
}

/**
 * Has the phase moved on from the active moment? A dive holds until the
 * gardener leaves it or the phase does. A moment of another phase set since
 * this one began was meant, and so was a timer still running.
 */
export function leftByPhase(pointer: { at?: string; until?: string }, momentPhase: string | null | undefined, phase: PhaseConfig, now: Date): boolean {
  if (!momentPhase || momentPhase === phase.phase) return false;
  if (pointer.until !== undefined && Date.parse(pointer.until) > now.getTime()) return false;
  return !(pointer.at !== undefined && Date.parse(pointer.at) >= phaseStart(phase, now));
}

const areaIdOf = (v: Vault, m: Moment) => m.areaId ?? (m.habitId ? v.habits[m.habitId]?.areaId : undefined) ?? undefined;

/** The cycle whose dates contain `today`, if any; one with no end is still running. */
export const runningCycle = (v: Pick<Vault, "cycles">, today: string): Cycle | undefined =>
  Object.values(v.cycles ?? {}).find((c) => c.startDate.slice(0, 10) <= today && (!c.endDate || today <= c.endDate.slice(0, 10)));

/** What the area means this season, in the gardener's words. */
export function seasonOf(v: Vault, areaId: string | undefined, today: string): string | undefined {
  if (!areaId) return undefined;
  return runningCycle(v, today)?.areaIntentions?.[areaId]?.trim() || undefined;
}

const oneLine = (s: string | undefined) => s?.trim().split("\n")[0]?.trim() || undefined;

/** What a moment holds, for the gardener who is in it. */
function diveOf(v: Vault, m: Moment, today: string): Dive {
  const habit = m.habitId ? v.habits[m.habitId] : undefined;
  return {
    momentId: m.id,
    line: `${glyphed(labelOf(v.areas)(m))}${companyText(v, m)}`,
    season: oneLine(seasonOf(v, areaIdOf(v, m), today)),
    guidance: oneLine(habit?.guidance),
    links: [...new Set([...(m.refs ?? []), ...(habit?.link ? [habit.link] : [])])].slice(0, MAX_LINKS),
  };
}

/** Plant a habit now, or tend its moment when this phase already holds one. */
const tapFor = (v: Vault, h: Habit, here: Moment[]): Tap => {
  const own = here.find((m) => m.habitId === h.id);
  return own
    ? { kind: "tend", momentId: own.id, label: tapLabel(v, own) }
    : { kind: "plant", habitId: h.id, label: `+ ${labelOf(v.areas)(h)}` };
};

/** What one level of the dive offers; null outside every phase. */
export interface Level extends Band {
  season?: string;
}

/**
 * One level down: the areas (`areaId` null), or one area's moments of this
 * phase and then its habits, the most planted first. Areas with nothing to
 * offer are left out; the session's own area leads. Pure.
 */
export function levelOf(v: Vault, areaId: string | null, now: Date, cwd?: string): Level | null {
  const phase = currentPhase(Object.values(v.phases), now);
  if (!phase) return null;
  const day = wakingDayKey(now);
  const byOrder = (a: { order?: number }, b: { order?: number }) => (a.order ?? 0) - (b.order ?? 0);
  const habits = Object.values(v.habits).filter(offerable);
  const here = Object.values(v.moments).filter((m) => m.day === day && m.phase === phase.phase).sort(byOrder);
  const at = { day, phase: phase.phase };
  const area = areaId ? v.areas[areaId] : undefined;
  if (!area) {
    const own = areaOfCwd(v.areas, cwd);
    const areas = Object.values(v.areas)
      .filter((a) => habits.some((h) => h.areaId === a.id) || here.some((m) => areaIdOf(v, m) === a.id))
      .sort(byOrder)
      .sort((a, b) => Number(b.id === own) - Number(a.id === own));
    return { ...at, line: "≋ Dive into", taps: areas.slice(0, MAX_LEVEL).map((a) => ({ kind: "area", areaId: a.id, label: labelOf(v.areas)(a) })) };
  }
  const count = plantCounts(v, day);
  const inArea = here.filter((m) => areaIdOf(v, m) === area.id);
  const rest = habits
    .filter((h) => h.areaId === area.id && !inArea.some((m) => m.habitId === h.id))
    .sort(byOrder)
    .sort((a, b) => (count.get(b.id) ?? 0) - (count.get(a.id) ?? 0));
  const taps: Tap[] = [...inArea.map((m): Tap => ({ kind: "tend", momentId: m.id, label: tapLabel(v, m) })), ...rest.map((h) => tapFor(v, h, inArea))];
  return { ...at, line: `${glyphed(labelOf(v.areas)(area))}`, season: oneLine(seasonOf(v, area.id, day)), taps: taps.slice(0, MAX_LEVEL) };
}

/** The search field's finds: this phase's moments, then habits, then areas to dive into. Pure. */
export function searchTaps(v: Vault, query: string, now: Date): Tap[] {
  const phase = currentPhase(Object.values(v.phases), now);
  if (!phase) return [];
  const today = wakingDayKey(now);
  const here = Object.values(v.moments).filter((m) => m.day === today && m.phase === phase.phase);
  const moments = matchNamed(here, query).map((m): Tap => ({ kind: "tend", momentId: m.id, label: tapLabel(v, m) }));
  const habits = matchHabits(v.habits, query).map((h) => tapFor(v, h, here));
  const areas = matchNamed(Object.values(v.areas), query).map((a): Tap => ({ kind: "area", areaId: a.id, label: labelOf(v.areas)(a) }));
  const seen = new Set<string>();
  const acts = [...moments, ...habits].filter((t) => !seen.has(t.label) && !!seen.add(t.label));
  return [...acts.slice(0, MAX_TAPS), ...areas.slice(0, MAX_TAPS - 1)];
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** Unarchived habits of any phase whose name contains the query; prefix matches first, then by order. */
export function matchHabits(habits: Record<string, Habit>, query: string, limit = MAX_TAPS): Habit[] {
  return matchNamed(Object.values(habits).filter((h) => !h.isArchived), query).slice(0, limit);
}

/** Items whose name contains the query, accent- and case-folded; prefix matches first, then by order. */
export function matchNamed<T extends Named>(items: T[], query: string): T[] {
  const q = fold(query.trim());
  if (!q) return [];
  const byOrder = (a: Named, b: Named) => (a.order ?? 0) - (b.order ?? 0);
  const hits = items.filter((x) => fold(x.name).includes(q)).sort(byOrder);
  return [...hits.filter((x) => fold(x.name).startsWith(q)), ...hits.filter((x) => !fold(x.name).startsWith(q))];
}

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const under = (cwd: string, p: string) => cwd === p || cwd.startsWith(p.endsWith("/") ? p : `${p}/`);

/**
 * The area of a working directory. Declared `surfaces.paths` first (deepest
 * prefix wins); otherwise a cwd segment equal to the squashed area name.
 */
export function areaOfCwd(areas: Record<string, Area>, cwd: string | undefined): string | undefined {
  if (!cwd) return undefined;
  let best: { id: string; len: number } | undefined;
  for (const a of Object.values(areas)) {
    for (const p of a.surfaces?.paths ?? []) {
      if (under(cwd, p) && p.length > (best?.len ?? -1)) best = { id: a.id, len: p.length };
    }
  }
  if (best) return best.id;
  const segments = new Set(cwd.split("/").map(squash).filter(Boolean));
  return Object.values(areas).find((a) => squash(a.name) !== "" && segments.has(squash(a.name)))?.id;
}

/** Workspace area, then craft areas, then the rest; the caller's order breaks ties (sort is stable). */
const relevance = (areas: Record<string, Area>, cwd: string | undefined) => {
  const here = areaOfCwd(areas, cwd);
  const rank = (h: Named) =>
    h.areaId && h.areaId === here ? 0 : h.areaId && areas[h.areaId]?.tags?.includes("craft") ? 1 : 2;
  return (a: Named, b: Named) => rank(a) - rank(b);
};

// A moment or habit whose emoji is the glyph already carries it.
const glyphed = (label: string) => (label.startsWith("≋") ? label : `≋ ${label}`);

interface Proposal {
  /** The Later key: includes the signal and the active moment, so a hop raises it again. */
  key: string;
  line: string;
  taps: Tap[];
}

/**
 * A proposal to switch when what the session is doing diverges from the active
 * moment. A held study signal beats the working directory and, while held,
 * silences it. Only ever proposes: the gardener taps. Pure.
 */
export function proposalOf(v: Vault, today: string, phase: string, active: Moment | null, cwd?: string, study?: Study | null): Proposal | null {
  const label = labelOf(v.areas);
  const byOrder = (a: Named, b: Named) => (a.order ?? 0) - (b.order ?? 0);
  const areaOf = (m: Moment) => areaIdOf(v, m);
  const activeArea = active ? areaOf(active) : undefined;
  const board = Object.values(v.moments).filter((m) => m.day === today).sort(byOrder);
  const key = (signal: string) => `${today} ${phase} ${signal} ${active?.id ?? ""}`;
  const tend = (m: Moment): Tap => ({ kind: "tend", momentId: m.id, label: tapLabel(v, m) });
  const plant = (h: Habit): Tap => ({ kind: "plant", habitId: h.id, label: `+ ${label(h)}` });
  const intention = active ? ` · the intention is ${active.name}` : "";

  const habit = study && study.day === today && study.phase === phase ? v.habits[study.habitId] : undefined;
  if (study && offerable(habit)) {
    if (active?.habitId === habit.id) return null;
    // Only this phase's moment is tended: an active moment of another phase reads as stale.
    const own = board.find((m) => m.habitId === habit.id && m.phase === phase);
    return { key: key(`habit:${habit.id}`), line: `≋ Studying ${study.topic}${intention}`, taps: [own ? tend(own) : plant(habit)] };
  }

  const areaId = areaOfCwd(v.areas, cwd);
  if (!areaId || (active && (!activeArea || activeArea === areaId))) return null;
  const inArea = board.filter((m) => m.id !== active?.id && areaOf(m) === areaId);
  const here = inArea.filter((m) => m.phase === phase);
  // Another phase's moment is planted afresh into this one, once per habit; one with no offerable habit is dropped.
  const elsewhere = [...new Set(inArea.filter((m) => m.phase !== phase).map((m) => m.habitId))]
    .map((id) => v.habits[id ?? ""])
    .filter((h): h is Habit => offerable(h) && !here.some((m) => m.habitId === h.id));
  const segments = new Set((cwd ?? "").split("/").map(squash).filter(Boolean));
  const own = Object.values(v.habits).filter((h) => offerable(h) && h.areaId === areaId);
  const named = own.filter((h) => segments.has(squash(h.name)) && !here.some((m) => m.habitId === h.id) && !elsewhere.includes(h));
  const picks = [...here.map(tend), ...elsewhere.map(plant), ...named.map(plant)];
  const fallback = picks.length === 0 ? mostPlanted(v, own.map((h) => h.id), today) : undefined;
  const taps = [...picks, ...(fallback ? [plant(v.habits[fallback] as Habit)] : [])].slice(0, MAX_TAPS);
  if (taps.length === 0) return null;
  return { key: key(`area:${areaId}`), line: `≋ In ${v.areas[areaId]?.name}${intention}`, taps };
}

export function reading(v: Vault, now: Date, cwd?: string, study?: Study | null): Reading | null {
  const phase = currentPhase(Object.values(v.phases), now);
  if (!phase) return null;
  const today = wakingDayKey(now);
  const label = labelOf(v.areas);
  const byOrder = (a: Named, b: Named) => (a.order ?? 0) - (b.order ?? 0);

  // A pointer to a moment off today's board reads as none (staleReason).
  const pointed = v.active.momentId ? v.moments[v.active.momentId] : undefined;
  const active = pointed && staleReason(pointed, today) === null ? pointed : null;

  const left = active !== null && leftByPhase(v.active, active.phase, phase, now);
  const why = left
    ? `from the ${(Object.values(v.phases).find((p) => p.phase === active?.phase)?.label ?? active?.phase ?? "").toLowerCase()}`
    : "";

  const proposal = proposalOf(v, today, phase.phase, active, cwd, study);
  if (active && !left) {
    const band = proposal && { day: today, phase: phase.phase, line: proposal.line, taps: proposal.taps, laterKey: proposal.key };
    return { status: glyphed(tapLabel(v, active)), band: band ?? null, dive: diveOf(v, active, today) };
  }
  const status = active ? `${glyphed(tapLabel(v, active))} · ${why}` : `≋ ${phase.label}`;

  const planted = Object.values(v.moments)
    .filter((m) => m.day === today && m.phase === phase.phase && m.id !== active?.id)
    .sort(byOrder);
  const defaults: Tap[] =
    planted.length > 0
      ? planted
          .slice(0, MAX_TAPS)
          .map((m) => ({ kind: "tend" as const, momentId: m.id, label: tapLabel(v, m) }))
      : Object.values(v.habits)
          .filter((h) => !h.isArchived && h.phase === phase.phase)
          .sort(byOrder)
          .sort(relevance(v.areas, cwd))
          .slice(0, MAX_TAPS)
          .map((h) => ({ kind: "plant" as const, habitId: h.id, label: `+ ${label(h)}` }));
  // The proposal's taps lead, deduped, then the usual ones.
  const seen = new Set<string>();
  const offers = [...(proposal?.taps ?? []), ...defaults]
    .filter((t) => {
      const id = t.kind === "tend" ? `m${t.momentId}` : `h${t.habitId}`;
      return !seen.has(id) && !!seen.add(id);
    })
    .slice(0, MAX_TAPS);
  // Still in it: one tap sets it again, now in this phase.
  const taps: Tap[] = active ? [{ kind: "tend", momentId: active.id, label: `Still ${active.name}` }, ...offers] : offers;
  // No taps still keeps the band, and its search, while there are habits to find.
  if (taps.length === 0 && !Object.values(v.habits).some((h) => !h.isArchived)) return { status, band: null, dive: null };

  const line = active
    ? `≋ ${active.name} is ${why}`
    : `≋ ${planted.length > 0 ? "No intention" : "Nothing planted"} ${thisPhase(phase.label)}`;
  return { status, band: { day: today, phase: phase.phase, line, taps }, dive: null };
}

export type NowPlan =
  | { kind: "reply"; text: string }
  | { kind: "set"; momentId: string; text: string }
  | { kind: "move"; momentId: string; day: string; phase: string; text: string }
  | { kind: "plant"; habitId: string; day: string; phase: string; text: string }
  | { kind: "create"; name: string; areaId?: string; day: string; phase: string; text: string };

/**
 * What `/now <words>` does: a planted moment (this phase, then another), a
 * drawing-board moment, a habit, else a new standalone moment. Pure.
 */
export function resolveNow(v: Vault, words: string, now: Date, cwd?: string): NowPlan {
  const phase = currentPhase(Object.values(v.phases), now);
  if (!phase) return { kind: "reply", text: "now: no phase right now" };
  const today = wakingDayKey(now);
  const label = labelOf(v.areas);
  const moments = Object.values(v.moments);
  const planted = moments.filter((m) => m.day === today);
  const here = planted.filter((m) => m.phase === phase.phase);
  const q = words.trim().replace(/\s+/g, " ");

  if (!q) {
    const names = here.sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((m) => m.name);
    return { kind: "reply", text: names.length ? `now: ${names.join(" · ")}` : "now: nothing planted this phase" };
  }

  const steps: [Moment[], (m: Moment) => NowPlan][] = [
    [here, (m) => ({ kind: "set", momentId: m.id, text: `≋ ${label(m)}, now` })],
    [planted, (m) => ({ kind: "set", momentId: m.id, text: `≋ ${label(m)}, now` })],
    [
      moments.filter((m) => !m.day),
      (m) => ({ kind: "move", momentId: m.id, day: today, phase: phase.phase, text: `≋ ${label(m)}, from the board` }),
    ],
  ];
  for (const [pool, plan] of steps) {
    const hit = matchNamed(pool, q)[0];
    if (hit) return plan(hit);
  }
  const habit = matchHabits(v.habits, q, 1)[0];
  if (habit) {
    return { kind: "plant", habitId: habit.id, day: today, phase: phase.phase, text: `≋ ${label(habit)}, planted` };
  }

  if (q.split(" ").length > 3) return { kind: "reply", text: "now: 3 words or fewer, nothing changed" };
  const areaId = areaOfCwd(v.areas, cwd);
  const area = areaId ? v.areas[areaId] : undefined;
  return {
    kind: "create",
    name: q,
    areaId,
    day: today,
    phase: phase.phase,
    text: `≋ new moment "${q}" planted${area ? ` in ${area.name}` : ""}`,
  };
}
