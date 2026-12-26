/**
 * Gate decision — the effectful half. Reads the local event log, computes
 * dwell, and answers "should this page be gated right now?".
 *
 * Dwell is computed with `bouts()` from the domain module, deliberately: it is the
 * same function `tide` and every retrospective read through, so the number the
 * gate acts on is the number the analysis reports. A second dwell
 * implementation here would be a second answer to "how long was I on YouTube",
 * and the two would drift.
 */

import { BOUT_GAP_MS, bouts, createDomain, type ActivityEvent } from "../../domain";
import { readEventsSince } from "@/modules/activity/log";
import { covers, startOfRationDay } from "../../fence/ration";
import { queryAllEvents } from "@/modules/relay/client";
import { storage } from "wxt/storage";
import { crossingsOf, gateAtRung, NO_CROSSINGS, recordCrossing, type Crossings } from "./ladder";
import { DEFAULT_WINDOW_MS, type DecisionPoint } from "../../fence/events";
import { isArrival } from "./arrival";
import { nextFiredAt, shouldGate, type GateReading } from "./state";

/**
 * What the gate asks of you when it fires — the author's declared mechanism, carried
 * whole rather than flattened to a string.
 *
 * `delay` and `breath` put the cost on CONTINUING. Nothing here ever delays leaving:
 * the abort affordance is live from the first frame, because friction on stopping is
 * punishment, and punishment is on the repo's documented-failure list.
 */
export type GateFriction =
  | { readonly type: "intention"; readonly prompt: string }
  | { readonly type: "confirmation" }
  | { readonly type: "delay"; readonly seconds: number }
  | { readonly type: "breath"; readonly cycles: number };

/** One rung of a ladder: everything that varies as the person crosses. */
export interface DwellRung {
  readonly everyMinutes: number;
  readonly friction: GateFriction;
  /** Click-trigger selectors for this rung; absent means a dwell rung. */
  readonly click?: readonly string[];
  /** Entry-trigger rung; absent means dwell (or click). */
  readonly entry?: true;
  /** Video-start trigger rung (afterMinutes); absent means another trigger. */
  readonly videoStart?: number;
  readonly proceed: DwellGate["proceed"];
  readonly abort: DwellGate["abort"];
}

/** A dwell gate as the extension sees it, pulled from ~/.zenborg/keel/rules. */
export interface DwellGate {
  readonly ruleId: string;
  readonly domains: readonly string[];
  readonly everyMinutes: number;
  readonly friction: GateFriction;
  readonly proceed: {
    readonly label: string;
    readonly action:
      | { readonly type: "continue" }
      | { readonly type: "redirect"; readonly to: string }
      | { readonly type: "abort" };
  };
  readonly abort: { readonly label: string };
  /**
   * Click trigger: the selectors of the controls this gate stands in front of.
   * Present, the gate fires on a click on a match (`evaluateClickGate`) and never
   * on dwell; absent, it is a dwell gate.
   */
  readonly click?: readonly string[];
  /**
   * Entry trigger: the gate asks once when the person arrives at the host (`isArrival`)
   * and never on dwell. Absent, it is a dwell gate (or a click gate).
   */
  readonly entry?: true;
  /**
   * Video-start trigger: afterMinutes of today's attended dwell. Present, the gate
   * fires when a video starts (`evaluateVideoStartGate`) and never on dwell.
   */
  readonly videoStart?: number;
  /** `RuleSpec.deliveryProbability`, when below 1. Drawn per click and per entry firing. */
  readonly deliveryProbability?: number;
  /** Outcome window from the vault record, for `decision_point`. */
  readonly windowMs?: number;
  /** `serves.areaId` from the vault record, for `decision_point`. */
  readonly servesAreaId?: string;
  /** Ladder: two or more rungs, indexed by today's crossings. Top-level fields mirror rung 0. */
  readonly rungs?: readonly DwellRung[];
  /** @deprecated Pre-2026-08-08 mirror shape. Read only by `normalizeGate`. */
  readonly prompt?: string;
}

/**
 * Accept a mirror written by an older host.
 *
 * The policy mirror survives extension restarts, so between an extension update and the
 * next policy pull the stored gates are still `{ruleId, domains, everyMinutes, prompt}`.
 * Reading that shape as the new one would render a gate with no friction and no labels —
 * failing toward a blank interstitial, which is worse than the old behaviour.
 */
export function normalizeGate(gate: DwellGate): DwellGate {
  if (gate.friction !== undefined && gate.proceed !== undefined) {
    return gate;
  }
  return {
    ...gate,
    friction: gate.friction ?? {
      type: "intention",
      prompt: gate.prompt ?? "Still what you came for?",
    },
    proceed: gate.proceed ?? { label: "Keep watching", action: { type: "continue" } },
    abort: gate.abort ?? { label: "Close the tab" },
  };
}

/** Dwell reading at which each gate last fired, keyed by rule id. Day-scoped. */
export const gateFiredAt = storage.defineItem<Record<string, number>>("local:friction:gateFiredAt", {
  fallback: {},
});

/** The day the fired-at map belongs to; a new day resets it. */
export const gateFiredDay = storage.defineItem<string>("local:friction:gateFiredDay", {
  fallback: "",
});

/** When each entry gate last saw an attended poll, keyed by rule id. Background only. */
export const gateLastSeen = storage.defineItem<Record<string, number>>("local:friction:gateLastSeen", {
  fallback: {},
});

/** Proceeds per rule today — the ladder's position. Written only by the background. */
export const gateCrossings = storage.defineItem<Crossings>("local:friction:gateCrossings", {
  fallback: NO_CROSSINGS,
});

/**
 * Day key on the SAME boundary the dwell read uses.
 *
 * These must not disagree: a key that turned at another hour would leave a window
 * where dwell has already reset to ~0 while `lastFiredAtMs` still holds the
 * previous day's total, during which the gate silently never fires. The day turns
 * at 07h, as the rations' does: midnight falls inside a long evening.
 */
export function dayKey(now: number): string {
  return String(startOfRationDay(now));
}

/** Attended ms today across `domains` and their subdomains, up to `now`, via the
 * shared bout derivation. Null when the host cannot be read: unknown is not zero.
 *
 * The host holds the day up to the last flush, the outbox what came after. The
 * outbox is read first: an event flushed between the two reads is then seen twice
 * (`bouts` dedups by id), never missed. A domain-less mark at `now` closes the
 * stretch still running, which no event has closed yet; past the bout timeout it
 * stands at the timeout, so a long quiet read stops counting instead of vanishing. */
export async function dwellTodayFor(
  domains: readonly string[],
  now: number = Date.now()
): Promise<number | null> {
  const wanted = domains.map((d) => createDomain(d));
  const since = startOfRationDay(now);
  const outbox = await readEventsSince(since);
  const stored = await queryAllEvents(since);
  if (stored === null) return null;
  const events = [...stored, ...outbox];
  const lastTs = events.reduce((t, e) => Math.max(t, e.ts), 0);
  const until = (ts: number) => attended(events, wanted, ts);
  return Math.max(until(now), until(Math.min(now, lastTs + BOUT_GAP_MS)));
}

/** Ms on `wanted` when the log is read as ending at `ts`. */
function attended(events: readonly ActivityEvent[], wanted: readonly string[], ts: number): number {
  const mark = { id: "dwell_mark", surface: "browser", kind: "dwell_mark", ts, sessionId: "", payload: {} } as const;
  let total = 0;
  for (const bout of bouts([...events, mark])) {
    for (const [domain, ms] of bout.byDomain) {
      if (wanted.some((d) => covers(d, domain))) {
        total += ms;
      }
    }
  }
  return total;
}

export interface GateVerdict {
  readonly fire: boolean;
  /** Attended ms today; null when it could not be counted. */
  readonly dwellMs: number | null;
  /**
   * Which rule fired. Present only on a firing, and it travels all the way to
   * the page and back so the delivery and its settlement name the same thing —
   * an `intervention_shown` nobody can join to its outcome settles nothing.
   */
  readonly ruleId?: string;
  readonly friction?: GateFriction;
  readonly proceed?: DwellGate["proceed"];
  readonly abort?: DwellGate["abort"];
  /** Rung index the rule was on when it fired; 0 for a single-gate rule. */
  readonly rung?: number;
  /** Interval of the rung that fired, for picking among rules. */
  readonly everyMinutes?: number;
  /** One per decision point reached on this evaluation, delivered or withheld. */
  readonly points?: readonly DecisionPoint[];
}

/** The decision point for `g` at `rung`: delivered iff `draw < p`. */
export function decisionPoint(
  g: DwellGate,
  trigger: DecisionPoint["trigger"],
  rung: number,
  draw: number
): DecisionPoint {
  const p = g.deliveryProbability ?? 1;
  const delivered = draw < p;
  return {
    ruleId: g.ruleId,
    trigger,
    delivered,
    p,
    draw,
    rung,
    windowMs: g.windowMs ?? DEFAULT_WINDOW_MS,
    ...(g.servesAreaId === undefined ? {} : { servesAreaId: g.servesAreaId }),
    ...(delivered ? {} : { reason: "draw" as const }),
  };
}

/** The person chose to proceed on `ruleId`: one more crossing today. Background only. */
export async function recordProceed(ruleId: string, now: number = Date.now()): Promise<void> {
  await gateCrossings.setValue(recordCrossing(await gateCrossings.getValue(), dayKey(now), ruleId));
}

/**
 * Decide whether `gate` should fire, and record the firing if so.
 *
 * Recording happens here rather than in the content script because the content
 * script is untrusted and can be reloaded at will — a page that could decline
 * to report "I showed the gate" would get a free pass by refreshing.
 */
export async function evaluateGate(
  gate: DwellGate,
  now: number = Date.now(),
  draw: number = Math.random()
): Promise<GateVerdict> {
  const base = normalizeGate(gate);
  const today = dayKey(now);
  if ((await gateFiredDay.getValue()) !== today) {
    await gateFiredDay.setValue(today);
    await gateFiredAt.setValue({});
  }

  const { gate: g, rung } = gateAtRung(
    base,
    crossingsOf(await gateCrossings.getValue(), today, base.ruleId)
  );
  // A click rung never fires on dwell: that is the mid-game interruption it exists to end.
  // Nor does a video-start rung: it asks between videos, not during one.
  if (g.click !== undefined || g.videoStart !== undefined) {
    return { fire: false, dwellMs: 0 };
  }
  if (g.entry) {
    // Every attended poll refreshes the stay; only the first after a long absence asks.
    // A withheld delivery (the draw) still consumes the arrival: once per visit, not
    // "retry on the next poll until the dice land".
    const seen = await gateLastSeen.getValue();
    const arrived = isArrival(seen[g.ruleId] ?? null, now);
    await gateLastSeen.setValue({ ...seen, [g.ruleId]: now });
    if (!arrived) {
      return { fire: false, dwellMs: 0 };
    }
    const point = decisionPoint(g, "entry", rung, draw);
    if (!point.delivered) {
      return { fire: false, dwellMs: 0, points: [point] };
    }
    return {
      points: [point],
      fire: true,
      dwellMs: await dwellTodayFor(g.domains, now),
      ruleId: g.ruleId,
      friction: g.friction,
      proceed: g.proceed,
      abort: g.abort,
      rung,
      everyMinutes: g.everyMinutes,
    };
  }
  const dwellMs = await dwellTodayFor(g.domains, now);
  if (dwellMs === null) {
    return { fire: false, dwellMs };
  }
  const fired = await gateFiredAt.getValue();
  const reading: GateReading = {
    dwellMs,
    lastFiredAtMs: fired[g.ruleId] ?? 0,
    everyMs: g.everyMinutes * 60_000,
  };

  if (!shouldGate(reading)) {
    return { fire: false, dwellMs };
  }
  // Advance even when the draw withholds: the point was reached, so it must not re-fire
  // on the next poll.
  await gateFiredAt.setValue({ ...fired, [g.ruleId]: nextFiredAt(reading) });
  const point = decisionPoint(g, "dwell", rung, draw);
  if (!point.delivered) {
    return { fire: false, dwellMs, points: [point] };
  }
  return {
    points: [point],
    fire: true,
    dwellMs,
    ruleId: g.ruleId,
    friction: g.friction,
    proceed: g.proceed,
    abort: g.abort,
    rung,
    everyMinutes: g.everyMinutes,
  };
}

/**
 * The verdict for a click on one of `gate`'s controls.
 *
 * The click itself is the decision point, so there is no interval to check: the
 * rung is today's crossings, and the only reason not to fire is the delivery
 * draw. `draw` is injectable so a test can pin it. A withheld delivery still
 * carries its decision point; the click goes through as if no gate were there.
 */
export async function evaluateClickGate(
  gate: DwellGate,
  now: number = Date.now(),
  draw: number = Math.random()
): Promise<GateVerdict> {
  const base = normalizeGate(gate);
  const { gate: g, rung } = gateAtRung(
    base,
    crossingsOf(await gateCrossings.getValue(), dayKey(now), base.ruleId)
  );
  if (g.click === undefined) {
    return { fire: false, dwellMs: 0 };
  }
  const point = decisionPoint(g, "click", rung, draw);
  if (!point.delivered) {
    return { fire: false, dwellMs: 0, points: [point] };
  }
  return {
    points: [point],
    fire: true,
    dwellMs: await dwellTodayFor(g.domains, now),
    ruleId: g.ruleId,
    friction: g.friction,
    proceed: g.proceed,
    abort: g.abort,
    rung,
    everyMinutes: g.everyMinutes,
  };
}

/**
 * The verdict for a video starting on `gate`'s host.
 *
 * Like a click, the start is the decision point, so the rung is today's crossings
 * and the delivery draw is the only other gate. Unlike a click, there is a
 * threshold: below `videoStart` attended minutes today nothing is asked and no
 * point is recorded, since the rule could not have asked there.
 */
export async function evaluateVideoStartGate(
  gate: DwellGate,
  now: number = Date.now(),
  draw: number = Math.random()
): Promise<GateVerdict> {
  const base = normalizeGate(gate);
  const { gate: g, rung } = gateAtRung(
    base,
    crossingsOf(await gateCrossings.getValue(), dayKey(now), base.ruleId)
  );
  if (g.videoStart === undefined) {
    return { fire: false, dwellMs: 0 };
  }
  const dwellMs = await dwellTodayFor(g.domains, now);
  if (dwellMs === null || dwellMs < g.videoStart * 60_000) {
    return { fire: false, dwellMs };
  }
  const point = decisionPoint(g, "video_start", rung, draw);
  if (!point.delivered) {
    return { fire: false, dwellMs, points: [point] };
  }
  return {
    points: [point],
    fire: true,
    dwellMs,
    ruleId: g.ruleId,
    friction: g.friction,
    proceed: g.proceed,
    abort: g.abort,
    rung,
    everyMinutes: g.everyMinutes,
  };
}

/**
 * A redirect target, or `null` if it is not one zenborg will navigate to.
 *
 * Mirrors `safeRedirect` in `apps/plugin/store.mjs`. Duplicated rather than shared
 * because the agent is plain `@ts-check` JS that deploys standalone and cannot import
 * from a TS package — the same constraint that makes the kernel a contract rather than
 * a package. Two short functions with one behaviour, tested on both sides.
 */
export function safeRedirect(to: unknown): string | null {
  if (typeof to !== "string" || !to.trim()) {
    return null;
  }
  const url = to.trim();
  if (url.startsWith("/") && !url.startsWith("//")) {
    return url;
  }
  try {
    const parsed = new URL(url, window.location.href);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/** Every gate covering `domain`. */
export function gatesFor(gates: readonly DwellGate[], domain: string): DwellGate[] {
  return gates.filter((gate) => gate.domains.includes(domain));
}

/** The first gate covering `domain`, or null. Used for the arm handshake, which only
 * asks "is this domain gated at all". */
export function gateFor(gates: readonly DwellGate[], domain: string): DwellGate | null {
  return gatesFor(gates, domain)[0] ?? null;
}

/**
 * Evaluate every gate on a domain and surface the most demanding one that fired.
 *
 * Two things this fixes at once.
 *
 * **A second rule on a domain used to be silently dropped.** `gateFor` returned the
 * first match and nothing else was ever consulted, so authoring a second YouTube gate
 * produced a rule file that did nothing — the same shape of failure as the dead
 * selectors, and the reason escalation could not be expressed as data.
 *
 * **Escalation is now just several rules.** A cheap cue every 20 minutes and a longer
 * beat every 60 are two rules, not a new primitive. When both come due on the same
 * poll, the rarer one wins: a larger interval is the later stage of a progression, and
 * the later stage is the one worth showing. The overlay never stacks.
 *
 * Every due gate is still RECORDED, including the ones not shown. Skipping that would
 * leave the cheap gate perpetually due, so it would fire on the very next poll — thirty
 * seconds after the expensive one, which is how a stopping cue becomes noise.
 */
export async function evaluateGates(
  gates: readonly DwellGate[],
  now: number = Date.now(),
  draw: () => number = Math.random
): Promise<GateVerdict> {
  const points: DecisionPoint[] = [];
  let best: GateVerdict = { fire: false, dwellMs: 0 };
  let bestEvery = -1;
  for (const gate of gates) {
    const verdict = await evaluateGate(gate, now, draw());
    points.push(...(verdict.points ?? []));
    if (!verdict.fire) {
      if (!best.fire) {
        best = { ...best, dwellMs: Math.max(best.dwellMs ?? 0, verdict.dwellMs ?? 0) };
      }
      continue;
    }
    const every = verdict.everyMinutes ?? gate.everyMinutes;
    if (!best.fire || every > bestEvery) {
      best = verdict;
      bestEvery = every;
    }
  }
  // Only one overlay shows: a due gate that drew "deliver" but lost to a rarer one
  // was not delivered, and says why.
  const shown = best.fire ? best.ruleId : undefined;
  const settled = points.map((p) =>
    p.delivered && p.ruleId !== shown ? { ...p, delivered: false, reason: "superseded" as const } : p
  );
  return { ...best, points: settled };
}
