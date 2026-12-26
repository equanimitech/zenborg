/**
 * Intention gate — the pure half.
 *
 * A gate on a host can offer to START the moment planted for it today, or to
 * PLANT and start the habit linked to it when none is: the
 * person names the intention, picks how long, passes a breath, and the active
 * moment switches for that long (through the writer; see relay/client.ts). At
 * the end, a quiet line on the page asks what it gave.
 *
 * Nothing here starts on a visit. The offer rides a gate that already fired,
 * or shows once per arrival as a quiet note in the page's corner; either way a
 * click starts it. A host with no habit or moment of its own offers nothing,
 * and neither does one whose moment is already in force.
 */

import { createDomain } from "../../domain";
import type { SiteHabit } from "../policy/store";
import type { TodayBoard, TodayMoment } from "../../relay/client";

/** What the gate offers to start. */
export interface StartOffer {
  /** The moment on today's board, or the habit to plant first: exactly one. */
  readonly momentId?: string;
  readonly habitId?: string;
  readonly name: string;
  /** What it holds, a line each: who and where, then the season's intention. */
  readonly context: readonly string[];
  /** Picker choices in minutes; the first is the default. */
  readonly minutes: readonly number[];
}

/** A switch the gate started, kept until its reflection is asked. */
export interface GateSession {
  readonly domain: string;
  readonly momentId: string;
  readonly name: string;
  readonly intention: string;
  readonly until: number;
  /** The reflection has been put to the page; it is asked once. */
  readonly asked?: true;
}

/** The short list when the moment carries no duration of its own. */
export const DEFAULT_MINUTES = [15, 30, 60] as const;
export const MAX_MINUTES = 240;
/** Past this, an end nobody was on the page for is let go unasked. */
export const REFLECT_WINDOW_MS = 30 * 60_000;
const MAX_TEXT = 500;

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** `m.youtube.com` → `youtube`: the label a habit would be named after. */
const siteLabel = (host: string) => {
  const parts = createDomain(host).split(".");
  return parts.length >= 2 ? parts[parts.length - 2] : parts[0];
};

/** True when `host` is `ref` or one of its subdomains. */
const onHost = (host: string, ref: string) => {
  const h = createDomain(host);
  const r = createDomain(ref);
  return h === r || h.endsWith(`.${r}`);
};

/**
 * The moment planted today that this host is for, or null.
 *
 * The moment's own `refs` first (the mapping zenborg already has — the same
 * hostnames moment friction reads); else a habit or moment whose name is the
 * site's label ("YouTube" ↔ youtube.com, "Chess" ↔ chess.com). The board is
 * already today's, in order.
 */
export function gateMomentFor(host: string, board: readonly TodayMoment[]): StartOffer | null {
  const hit = matching(host, board.filter((m) => !m.active))[0];
  if (!hit) return null;
  return {
    momentId: hit.id,
    name: hit.name,
    context: contextOf(hit),
    minutes: minuteChoices(hit.durationMin),
  };
}

type Matchable = {
  readonly name: string;
  readonly habitName?: string | null;
  readonly hosts?: readonly string[];
};

/** Those of `items` a host is for: by a linked host first, then by name. */
function matching<T extends Matchable>(host: string, items: readonly T[]): readonly T[] {
  const label = siteLabel(host);
  const linked = items.filter((m) => (m.hosts ?? []).some((ref) => onHost(host, ref)));
  const named = items.filter((m) =>
    [m.habitName, m.name].some((n) => typeof n === "string" && squash(n) === label)
  );
  return [...linked, ...named.filter((m) => !linked.includes(m))];
}

const listed = (names: readonly string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

function contextOf(m: Pick<TodayMoment, "people" | "places" | "season">): readonly string[] {
  const company = [
    m.people?.length ? `with ${listed(m.people)}` : "",
    m.places?.length ? `at ${listed(m.places)}` : "",
  ].filter((s) => s !== "");
  const season = m.season?.trim().split("\n")[0] ?? "";
  return [company.join(" · "), season].filter((s) => s !== "");
}

/**
 * What `host` offers: the moment planted for it today, else the habit it is
 * linked to, to plant and start. Null while the host's own moment is in force.
 */
export function offerFor(host: string, board: Pick<TodayBoard, "moments" | "habits">): StartOffer | null {
  if (matching(host, board.moments.filter((m) => m.active)).length > 0) return null;
  const planted = gateMomentFor(host, board.moments);
  if (planted !== null) return planted;
  const active = board.moments.find((m) => m.active)?.habitId;
  const habit = matching(host, board.habits)[0];
  if (habit === undefined || habit.id === active) return null;
  return {
    habitId: habit.id,
    name: habit.name,
    context: contextOf(habit),
    minutes: minuteChoices(habit.durationMin),
  };
}

/** Is any habit this host's? Local, so an ordinary page load asks the native host nothing. */
export const isLinked = (host: string, habits: readonly SiteHabit[]): boolean =>
  matching(host, habits).length > 0;

/** The moment's own duration first, then the short list. */
export function minuteChoices(durationMin: number | null | undefined): readonly number[] {
  const own =
    typeof durationMin === "number" && Number.isInteger(durationMin) && durationMin > 0 && durationMin <= MAX_MINUTES
      ? [durationMin]
      : [];
  return [...new Set([...own, ...DEFAULT_MINUTES])];
}

/** Is it time to ask what the session gave, on this host? */
export function reflectionDue(session: GateSession | null, domain: string, now: number): boolean {
  return (
    session !== null &&
    session.asked !== true &&
    session.domain === domain &&
    now >= session.until &&
    now - session.until < REFLECT_WINDOW_MS
  );
}

/** A start request from the page, reduced to well-formed scalars, or null. */
export function readStartRequest(
  msg: unknown
): { momentId?: string; habitId?: string; minutes: number; intention: string } | null {
  if (typeof msg !== "object" || msg === null) return null;
  const m = msg as Record<string, unknown>;
  if (m.type !== "kairos-gate-start") return null;
  const { minutes, intention } = m;
  const id = (v: unknown) => (typeof v === "string" && v !== "" && v.length <= 128 ? v : undefined);
  const momentId = id(m.momentId);
  const habitId = id(m.habitId);
  if ((momentId === undefined) === (habitId === undefined)) return null;
  if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES) return null;
  if (typeof intention !== "string" || intention.trim() === "" || intention.length > MAX_TEXT) return null;
  return {
    ...(momentId !== undefined ? { momentId } : { habitId }),
    minutes,
    intention: intention.trim(),
  };
}

/** The reflection from the page: text, or null for a skip. `undefined` = not this message. */
export function readReflectRequest(msg: unknown): { text: string | null } | undefined {
  if (typeof msg !== "object" || msg === null) return undefined;
  const m = msg as Record<string, unknown>;
  if (m.type !== "kairos-gate-reflect") return undefined;
  const text = typeof m.text === "string" ? m.text.trim().slice(0, MAX_TEXT) : "";
  return { text: text === "" ? null : text };
}
