/**
 * Relay client — the extension's channel to the zenborg store.
 *
 * ── One store, queried ──────────────────────────────────────────────────
 *
 * `~/.zenborg/keel/log/` is the store. The tray writes to it, the agent writes to it,
 * and this extension writes to it through the native host. Nobody keeps a
 * second copy.
 *
 * That means the extension's IndexedDB is an **outbox**, not a history: events
 * land there, get shipped, and are deleted on ack. When a surface needs to know
 * what happened, it *asks* (`queryEvents`) rather than remembering.
 *
 * This is ActivityWatch's shape — one server owning storage, clients querying —
 * arrived at after briefly building the alternative. A watermark plus a
 * duplicated local history was added and removed on 2026-08-06: both were
 * workarounds for the absence of a read path, and the read path is three
 * messages.
 *
 * Deliberately native messaging rather than aw-server's localhost HTTP: an
 * extension calling `http://localhost` needs a host permission, and shipping
 * zero `host_permissions` is zenborg's structural guarantee that it cannot read
 * your browsing. Same architecture, none of the exposure.
 *
 * Fail-open throughout. Pure helpers (chunkEvents/unacked) are unit-tested; the
 * connectNative wiring is integration.
 */
import type { ActivityEvent } from "../domain";
import { readAllEvents, deleteEventsByIds } from "../activity/log";
import { replaceObserveDomains } from "../watchlist/store";
import { replacePolicy, areaMap } from "../friction/policy/store";
import { replaceFences } from "../fence/store";
import { chunkEvents } from "./batch";

export { chunkEvents, unacked } from "./batch";

const HOST_NAME = "tech.equanimi.zenborg";
const MAX_BATCH = 1000;
/** A query streams in frames; give the host room to finish before hanging up. */
const QUERY_TIMEOUT_MS = 15_000;

/**
 * Assign a domain to an area (empty `areaId` un-assigns).
 *
 * A separate short-lived connection rather than riding the flush: assignment is
 * interactive and must land now, while the flush runs on a 5-minute alarm. The
 * host replies `area_set`, which triggers a re-pull so every surface agrees.
 */
export async function setArea(domain: string, areaId: string): Promise<boolean> {
  const map = await areaMap.getValue();
  const next = { ...map };
  if (areaId === "") {
    delete next[domain];
  } else {
    next[domain] = areaId;
  }
  await areaMap.setValue(next);

  let port: ReturnType<typeof browser.runtime.connectNative>;
  try {
    port = browser.runtime.connectNative(HOST_NAME);
  } catch {
    return false;
  }
  try {
    port.postMessage({ type: "set_area", domain, areaId });
    return true;
  } catch {
    return false;
  } finally {
    setTimeout(() => port.disconnect(), 1000);
  }
}

/**
 * Ask the store what happened since `since`.
 *
 * Returns raw events; the caller runs `bouts()` over them. The host streams
 * rather than computing because the domain module is TypeScript and the agent
 * surface is plain JS — so the one dwell implementation stays in one place,
 * and the cost is a few MB over a channel that is already local.
 *
 * Nothing is persisted. The page computes, renders, and discards.
 */
export async function queryEvents(
  since: number,
  /** Only these kinds. An older host ignores the filter, so it is applied here too. */
  kinds?: readonly string[]
): Promise<readonly ActivityEvent[]> {
  return (await streamEvents(since, kinds)).events;
}

/** The same, or null when the host did not answer in full: "unknown", never "nothing". */
export async function queryAllEvents(since: number): Promise<readonly ActivityEvent[] | null> {
  const { events, done } = await streamEvents(since);
  return done ? events : null;
}

async function streamEvents(
  since: number,
  kinds?: readonly string[]
): Promise<{ readonly events: readonly ActivityEvent[]; readonly done: boolean }> {
  let port: ReturnType<typeof browser.runtime.connectNative>;
  try {
    port = browser.runtime.connectNative(HOST_NAME);
  } catch (e) {
    console.warn("[zenborg relay] connectNative threw:", e);
    return { events: [], done: false };
  }

  return new Promise((resolve) => {
    const collected: ActivityEvent[] = [];
    let settled = false;
    let done = false;
    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      try {
        port.disconnect();
      } catch {
        // already gone
      }
      resolve({ events: collected, done });
    };

    // A host that dies mid-stream yields what arrived, never a hung page.
    const timer = setTimeout(finish, QUERY_TIMEOUT_MS);

    port.onDisconnect.addListener(() => {
      clearTimeout(timer);
      finish();
    });
    port.onMessage.addListener((raw: unknown) => {
      const msg = raw as { type?: string; events?: ActivityEvent[]; done?: boolean };
      if (msg.type !== "events_slice") {
        return;
      }
      if (Array.isArray(msg.events)) {
        collected.push(...(kinds ? msg.events.filter((e) => kinds.includes(e.kind)) : msg.events));
      }
      if (msg.done === true) {
        done = true;
        clearTimeout(timer);
        finish();
      }
    });

    try {
      port.postMessage({ type: "request_events", since, ...(kinds ? { kinds } : {}) });
    } catch {
      clearTimeout(timer);
      finish();
    }
  });
}

/**
 * The active moment — the running intention — from the vault.
 *
 * A short-lived connection: the new tab asks once at render, not on a cycle.
 * Null when nothing is active or the host is unreachable — the page shows
 * that honestly rather than guessing.
 */
export interface ActiveMoment {
  readonly id: string;
  readonly name: string;
  readonly area: string;
  readonly emoji: string;
}

export async function queryActiveMoment(): Promise<ActiveMoment | null> {
  let port: ReturnType<typeof browser.runtime.connectNative>;
  try {
    port = browser.runtime.connectNative(HOST_NAME);
  } catch {
    return null;
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: ActiveMoment | null): void => {
      if (settled) { return; }
      settled = true;
      try { port.disconnect(); } catch { /* already gone */ }
      resolve(result);
    };

    const timer = setTimeout(() => finish(null), 5_000);

    port.onDisconnect.addListener(() => {
      clearTimeout(timer);
      finish(null);
    });
    port.onMessage.addListener((raw: unknown) => {
      const msg = raw as { type?: string; moment?: ActiveMoment | null };
      if (msg.type === "active_moment") {
        clearTimeout(timer);
        finish(msg.moment ?? null);
      }
    });

    try {
      port.postMessage({ type: "request_active_moment" });
    } catch {
      clearTimeout(timer);
      finish(null);
    }
  });
}

/**
 * Today's moment board — what is planted for the current waking day, by phase.
 *
 * Same pattern as `queryActiveMoment`: one-shot, short-lived connection.
 */
export interface TodayMoment {
  readonly id: string;
  readonly name: string;
  readonly phase: string;
  readonly areaName: string;
  readonly areaEmoji: string;
  readonly areaColor: string;
  readonly active: boolean;
  readonly startTime: string | null;
  readonly durationMin: number | null;
  readonly status: string;
  /** Hostnames from the moment's refs; absent from an older host. */
  readonly hosts?: readonly string[];
  /** Name of the habit the moment waters, when it waters one. */
  readonly habitName?: string | null;
  readonly habitId?: string | null;
  /** Display names of who is there and where; absent from an older host. */
  readonly people?: readonly string[];
  readonly places?: readonly string[];
  /** What the moment's area means this season. */
  readonly season?: string | null;
}

/** A habit a site can offer to plant. */
export interface TodayHabit {
  readonly id: string;
  readonly name: string;
  readonly hosts: readonly string[];
  readonly durationMin?: number | null;
  readonly season?: string | null;
}

export interface TodayBoard {
  readonly moments: readonly TodayMoment[];
  /** Empty from an older host: nothing is offered for planting. */
  readonly habits: readonly TodayHabit[];
  readonly currentPhase: string;
}

export async function queryTodayMoments(): Promise<TodayBoard> {
  const empty: TodayBoard = { moments: [], habits: [], currentPhase: "" };
  let port: ReturnType<typeof browser.runtime.connectNative>;
  try {
    port = browser.runtime.connectNative(HOST_NAME);
  } catch {
    return empty;
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: TodayBoard): void => {
      if (settled) { return; }
      settled = true;
      try { port.disconnect(); } catch { /* already gone */ }
      resolve(result);
    };

    const timer = setTimeout(() => finish(empty), 5_000);

    port.onDisconnect.addListener(() => {
      clearTimeout(timer);
      finish(empty);
    });
    port.onMessage.addListener((raw: unknown) => {
      const msg = raw as { type?: string; moments?: TodayMoment[]; habits?: TodayHabit[]; currentPhase?: string };
      if (msg.type === "today_moments") {
        clearTimeout(timer);
        finish({
          moments: Array.isArray(msg.moments) ? msg.moments : [],
          habits: Array.isArray(msg.habits) ? msg.habits : [],
          currentPhase: typeof msg.currentPhase === "string" ? msg.currentPhase : "",
        });
      }
    });

    try {
      port.postMessage({ type: "request_today_moments" });
    } catch {
      clearTimeout(timer);
      finish(empty);
    }
  });
}

interface HostReply {
  readonly type?: string;
  readonly ok?: boolean;
  readonly error?: string;
  readonly momentId?: unknown;
}

/**
 * One message, one reply of `replyType`: the reply when the host said `ok`. Null on
 * a timeout, an unreachable host, or a refusal — the caller fails open.
 */
function ask(msg: Record<string, unknown>, replyType: string, timeoutMs: number): Promise<HostReply | null> {
  let port: ReturnType<typeof browser.runtime.connectNative>;
  try {
    port = browser.runtime.connectNative(HOST_NAME);
  } catch {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (reply: HostReply | null): void => {
      if (settled) { return; }
      settled = true;
      try { port.disconnect(); } catch { /* already gone */ }
      resolve(reply);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    port.onDisconnect.addListener(() => {
      clearTimeout(timer);
      finish(null);
    });
    port.onMessage.addListener((raw: unknown) => {
      const reply = raw as HostReply;
      if (reply.type !== replyType) { return; }
      if (reply.ok !== true) { console.warn(`[zenborg relay] ${replyType} refused:`, reply.error); }
      clearTimeout(timer);
      finish(reply.ok === true ? reply : null);
    });
    try {
      port.postMessage(msg);
    } catch {
      clearTimeout(timer);
      finish(null);
    }
  });
}

/**
 * Switch the active moment for `minutes`, then back. The host runs the writer
 * (`zenborg-mcp switch-moment`); the extension never writes the pointer.
 */
export async function switchMoment(momentId: string, minutes: number): Promise<boolean> {
  return (await ask({ type: "switch_moment", momentId, minutes }, "moment_switched", 10_000)) !== null;
}

/** Plant a habit today and switch to it for `minutes`; the new moment's id, or null when refused. */
export async function plantMoment(habitId: string, minutes: number): Promise<string | null> {
  const reply = await ask({ type: "plant_moment", habitId, minutes }, "moment_planted", 10_000);
  return typeof reply?.momentId === "string" ? reply.momentId : null;
}

/** What the session gave, appended to today's day note by the writer. */
export async function reflectOnMoment(momentId: string, text: string, intention: string): Promise<boolean> {
  return (await ask({ type: "reflect", momentId, text, intention }, "reflected", 10_000)) !== null;
}

/** Connect once, ship the outbox (ack-prune), pull observe + policy. */
export async function flushToHost(): Promise<void> {
  let port: ReturnType<typeof browser.runtime.connectNative>;
  try {
    port = browser.runtime.connectNative(HOST_NAME);
  } catch (e) {
    console.warn("[zenborg relay] connectNative threw:", e); // host not installed — stay on the export stopgap
    return;
  }
  try {
    // Surface a failed handshake instead of failing silently. connectNative
    // returns a port even when the host is unreachable; the failure only shows
    // up here as lastError on disconnect.
    port.onDisconnect.addListener(() => {
      const err = browser.runtime.lastError;
      if (err) console.warn("[zenborg relay] native host disconnected:", err.message);
    });
    port.onMessage.addListener((raw: unknown) => {
      const msg = raw as {
        type?: string;
        ids?: string[];
        domains?: string[];
        standing?: string[];
        armable?: string[];
        momentFriction?: { allow: string[]; deny: string[] } | null;
        fences?: unknown;
      };
      // Delete on ack: the outbox has done its job once the store has the
      // event. Keeping a second copy here is what produced a page that
      // reported minutes of buffer as if it were history.
      if (msg.type === "ack" && msg.ids) void deleteEventsByIds(msg.ids);
      else if (msg.type === "observe" && msg.domains) void replaceObserveDomains(msg.domains);
      else if (msg.type === "policy") void replacePolicy(msg);
      // The fence record. `msg.fences` is passed through untouched — validation
      // (including invariant 6) belongs at the cache door, not on the wire, so
      // there is exactly one place that decides what stands.
      else if (msg.type === "fences") {
        void replaceFences(msg.fences).then((result) => {
          if (!result.applied) {
            console.warn("[zenborg fence] malformed push — keeping the previous cache");
            return;
          }
          console.info(
            `[zenborg fence] ${result.accepted} fence(s) cached, ${result.refused.length} refused`
          );
          for (const refusal of result.refused) {
            console.error(
              `[zenborg fence] refused "${refusal.id}": ${refusal.reason}` +
                (refusal.reason === "no_exit"
                  ? " — invariant 6: a block with no visible exit is a bug, not a stricter shield"
                  : "")
            );
          }
        });
      } else if (msg.type === "area_set") void flushToHost(); // re-pull so every surface agrees
      else if (msg.type === "error") console.error("[zenborg relay] host refused:", msg);
    });
    const events = await readAllEvents();
    console.debug("[zenborg relay] flushing", events.length, "buffered events to", HOST_NAME);
    for (const batch of chunkEvents(events, MAX_BATCH)) {
      port.postMessage({ type: "events", events: batch });
    }
    port.postMessage({ type: "request_observe" });
    port.postMessage({ type: "request_policy" });
    // Rides the same connection as the policy pull rather than opening its own.
    // The push is what keeps the hot path local: actuation never asks, it reads
    // the cache this reply refreshes.
    port.postMessage({ type: "request_fences" });
  } catch (e) {
    console.warn("[zenborg relay] flush failed:", e);
  } finally {
    setTimeout(() => port.disconnect(), 5000); // allow acks + fence/policy responses to arrive
  }
}
