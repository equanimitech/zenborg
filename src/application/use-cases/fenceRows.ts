import type { AreaId, Instant, RuleId } from "../../domain/attention/ids.ts";
import type {
  GateSpec,
  Primitive,
} from "../../domain/intervention/Primitive.ts";
import type { RuleSpec } from "../../domain/intervention/RuleSpec.ts";
import type { FenceTarget } from "./fences.ts";

/**
 * Fences as a gardener reads them: what each one covers, what it does, when,
 * why, and who holds it. Pure; the words live here so the screen stays dumb.
 *
 * A watering policy is one declaration that emits a rule per host or surface,
 * so its rules read as one row, and pausing or clearing the row takes them all.
 */

/** What can hold a fence up. `none`: nothing we ship enforces it. */
export type Holder = "browser" | "claude-code" | "claude-advice" | "none";

export interface FenceRow {
  readonly target: FenceTarget;
  readonly name: string;
  readonly covers: readonly string[];
  readonly does: string;
  readonly when: string;
  readonly why: string;
  /** The last "Paused …" or "Resumed …" line, when there is one. */
  readonly history?: string;
  /** Areas the fence is scoped to, the only ones whose colour it may carry. */
  readonly areaIds: readonly AreaId[];
  readonly state: "standing" | "paused" | "partly paused";
  readonly holders: readonly Holder[];
}

/** When each holder last left a footprint; null: not in the days we looked at. */
export type HolderSeen = Readonly<
  Record<"browser" | "claude-code", Instant | null>
>;

export interface FenceNames {
  readonly area: (id: AreaId) => string | undefined;
  readonly season: (id: string) => string | undefined;
}

const POLICY_ID = /^watering:(.+):(?:garden|session|browser)(?::[^:]+)?$/;
const HISTORY = /^(Paused|Resumed) \d{4}-\d{2}-\d{2}/;
const GENERATED = /^(Watering hours policy "|Set in Zenborg\.$)/;

const unwrap = (p: Primitive): Primitive =>
  p.kind === "schedule" ? unwrap(p.wraps) : p;

const unique = <T>(items: readonly T[]): T[] => [...new Set(items)];

function gateDoes({ trigger }: GateSpec): string {
  switch (trigger.type) {
    case "entry":
      return "asks on arrival";
    case "dwell":
      return `asks every ${trigger.everyMinutes} min there`;
    case "video_start":
      return `asks when a video starts, after ${trigger.afterMinutes} min`;
    case "click":
      return "asks before a click";
  }
}

function primitiveDoes(p: Primitive): string {
  const inner = unwrap(p);
  switch (inner.kind) {
    case "cooldown": {
      if (p.kind === "schedule" && p.budget) {
        return `blocks after ${p.budget.minutes} min a day`;
      }
      const e = inner.enforcement;
      return e?.at === "browser" && e.reach === "navigation"
        ? "blocks new page loads"
        : "blocks";
    }
    case "gate":
      return gateDoes(inner);
    case "transform":
      return "hides parts of the page";
    default:
      return "watches";
  }
}

const clock = (hour: number): string => `${String(hour).padStart(2, "0")}:00`;
const dayName = (day: string): string => day[0] + day.slice(1).toLowerCase();

function primitiveWhen(p: Primitive): string {
  if (p.kind !== "schedule") return "always";
  const { fromHour, toHour, weekdays } = p.window;
  const allDay = fromHour === toHour || (fromHour === 0 && toHour === 24);
  const hours = allDay ? "all day" : `${clock(fromHour)} to ${clock(toHour)}`;
  return weekdays?.length
    ? `${hours}, ${weekdays.map(dayName).join(" ")}`
    : hours;
}

function covers(rule: RuleSpec, names: FenceNames): string[] {
  const { scope } = rule;
  switch (scope.surface) {
    case "browser":
      return [scope.domain].flat();
    case "session":
      return scope.paths.map((p) =>
        scope.match === "inside" ? p : `everything outside ${p}`,
      );
    case "garden":
      return scope.areaIds.map((id) => names.area(id) ?? "a removed area");
    case "desktop":
      return [...scope.apps];
  }
}

function holder(rule: RuleSpec): Holder {
  switch (rule.scope.surface) {
    case "session":
      return "claude-code";
    case "garden":
      return "claude-advice";
    case "desktop":
      return "none";
    case "browser": {
      const elsewhere = rule.primitives.map(unwrap).every((p) => {
        const at = p.kind === "cooldown" ? p.enforcement?.at : undefined;
        return at !== undefined && at !== "browser";
      });
      return elsewhere ? "none" : "browser";
    }
  }
}

function why(rules: readonly RuleSpec[], names: FenceNames): string {
  const own = rules[0].description
    .split("\n")
    .filter((l) => l.trim() !== "" && !HISTORY.test(l) && !GENERATED.test(l));
  const measure = rules[0].outcome.measure;
  const back =
    measure.kind === "next_span_in"
      ? measure.areaIds.map(names.area).filter(Boolean)
      : [];
  const season = names.season(rules[0].serves.cycleId);
  return [
    ...own,
    ...(back.length > 0 ? [`Back to ${back.join(", ")}`] : []),
    ...(season ? [`for ${season}`] : []),
  ].join(" · ");
}

function toRow(
  target: FenceTarget,
  name: string,
  rules: readonly RuleSpec[],
  names: FenceNames,
): FenceRow {
  const paused = rules.filter((r) => r.defaultEnabled === false).length;
  const primitives = rules.flatMap((r) => r.primitives);
  const history = rules
    .flatMap((r) => r.description.split("\n"))
    .filter((l) => HISTORY.test(l))
    .at(-1);
  return {
    target,
    name,
    covers: unique(rules.flatMap((r) => covers(r, names))),
    does: unique(primitives.map(primitiveDoes)).join(", then "),
    when: unique(primitives.map(primitiveWhen)).join("; "),
    why: why(rules, names),
    ...(history ? { history } : {}),
    areaIds: unique(
      rules.flatMap((r) =>
        r.scope.surface === "garden" ? r.scope.areaIds : [],
      ),
    ),
    state:
      paused === 0
        ? "standing"
        : paused === rules.length
          ? "paused"
          : "partly paused",
    holders: unique(rules.map(holder)),
  };
}

/** Every fence, one row each: standing first, then by name. */
export function fenceRows(
  fences: Readonly<Record<RuleId, RuleSpec>>,
  names: FenceNames,
): FenceRow[] {
  const policies = new Map<string, RuleSpec[]>();
  const rows: FenceRow[] = [];
  for (const rule of Object.values(fences)) {
    const policy = POLICY_ID.exec(rule.id)?.[1];
    if (policy === undefined) {
      rows.push(toRow({ id: rule.id }, rule.name, [rule], names));
    } else {
      policies.set(policy, [...(policies.get(policy) ?? []), rule]);
    }
  }
  for (const [policy, rules] of policies) {
    rows.push(toRow({ policy }, policy, rules, names));
  }
  const rank = (r: FenceRow) => (r.state === "paused" ? 1 : 0);
  return rows.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

function ago(then: Instant, now: Instant): string {
  const min = Math.max(0, Math.round((now - then) / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const hours = Math.round(min / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
}

/** Who holds a fence, in words. A fence nothing enforces says so. */
export function holderLine(
  holder: Holder,
  seen: HolderSeen,
  now: Instant,
): string {
  switch (holder) {
    case "browser":
      return seen.browser === null
        ? "Nothing enforces this yet: no sign of the browser extension in 7 days"
        : `Held in the browser, seen ${ago(seen.browser, now)}`;
    case "claude-code":
      return seen["claude-code"] === null
        ? "Nothing enforces this yet: no sign of the Claude Code plugin in 7 days"
        : `Held in Claude Code, seen ${ago(seen["claude-code"], now)}`;
    case "claude-advice":
      return "Claude is told when you plant there; nothing blocks it";
    case "none":
      return "Nothing enforces this";
  }
}
