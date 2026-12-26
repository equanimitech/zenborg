/**
 * Arm the dwell gate in a page.
 *
 * Polls the background rather than counting locally, for two reasons: the page
 * is untrusted (a local counter is a counter the page can reset by reloading),
 * and dwell must come from the same `bouts()` derivation everything else reads,
 * which lives where the log lives.
 *
 * A 30s poll is deliberately coarse. `shouldGate` is written to survive coarse
 * and skipped polls — it compares against the last firing rather than testing a
 * modulo, so a poll that lands late still fires, and one that misses an entire
 * interval still fires once. Cheaper than a push channel, with no correctness
 * cost.
 */

import { clickGateHit, createReplay, type ClickGate } from "./click";
import { safeRedirect, type GateFriction } from "./decide";
import { isAdPlaying, videoKey } from "./videoKey";
import type { StartOffer } from "./intention";
import { showGate, showOffer, showReflection, type StartChoice } from "./overlay";

/** The overlay's start option: a choice is sent to the background, which asks the writer. */
function startOption(offer: StartOffer | undefined) {
  if (offer === undefined) return undefined;
  return {
    ...offer,
    onStart: (choice: StartChoice): void => {
      void browser.runtime
        .sendMessage({
          type: "kairos-gate-start",
          ...(offer.momentId !== undefined ? { momentId: offer.momentId } : { habitId: offer.habitId }),
          ...choice,
        })
        .catch(() => {
          // Background asleep: the page proceeds as a plain click-through.
        });
    },
  };
}

/** The quiet offer on arriving at a linked site. Not now writes nothing and holds for the visit. */
export async function armOffer(offer: StartOffer): Promise<void> {
  const choice = await showOffer(offer);
  if (choice !== null) startOption(offer)?.onStart(choice);
}

const POLL_MS = 30_000;

interface GateVerdictMessage {
  readonly fire?: boolean;
  readonly dwellMs?: number | null;
  /** Which rule fired. Sent back with the settlement so the two join. */
  readonly ruleId?: string;
  readonly friction?: GateFriction;
  readonly proceed?: { label?: string; action?: { type?: string; to?: string } };
  readonly abort?: { label?: string };
  /** A moment planted today for this host, offered for a timed start. */
  readonly start?: StartOffer;
  /** A gate-started switch has ended here: ask what it gave. */
  readonly reflect?: { name?: string };
  /** @deprecated pre-2026-08-08 background. */
  readonly prompt?: string;
}

/** Start polling. Idempotent per page — a second call is a no-op. */
export function armDwellGate(): void {
  let showing = false;

  const check = async (): Promise<void> => {
    if (showing || document.hidden) {
      return; // Never gate a tab the user is not looking at.
    }
    let verdict: GateVerdictMessage;
    try {
      verdict = ((await browser.runtime.sendMessage({ type: "kairos-gate-check" })) ??
        {}) as GateVerdictMessage;
    } catch {
      return; // Background asleep or reloading — try again next tick.
    }
    if (typeof verdict.reflect?.name === "string") {
      showing = true;
      const text = await showReflection(verdict.reflect.name);
      showing = false;
      void browser.runtime.sendMessage({ type: "kairos-gate-reflect", text }).catch(() => {});
      return;
    }
    if (verdict.fire !== true) {
      return;
    }
    showing = true;
    // Labels and mechanism come from the rule now. The fallbacks are only for a
    // verdict from an older background; they are the same strings the page used to
    // hard-code, which is exactly what made the coercion invisible.
    const proceeded = await showGate({
      friction: verdict.friction ?? {
        type: "intention",
        prompt: verdict.prompt ?? "Is this still what you came for?",
      },
      dwellMs: verdict.dwellMs ?? null,
      proceedLabel: verdict.proceed?.label ?? "Keep watching",
      abortLabel: verdict.abort?.label ?? "Close the tab",
      start: startOption(verdict.start),
    });
    showing = false;
    // Report how it ended. The background writes the completion — the page is
    // untrusted, so it names the rule and the choice and nothing else; the
    // domain comes from the browser-attested sender tab on the other side.
    //
    // The `intervention_shown` half was already written when the verdict fired,
    // so a page that never gets here leaves a delivery with no settlement,
    // which reads as the abandonment it was rather than as nothing happening.
    if (verdict.ruleId !== undefined) {
      void browser.runtime
        .sendMessage({
          type: "kairos-intervention-settled",
          ruleId: verdict.ruleId,
          proceeded,
        })
        .catch(() => {
          // Background asleep. The shown stands; the settlement is lost, and a
          // settlement invented here would be worse than a missing one.
        });
    }
    // A declared `redirect` now actually reroutes. It used to be parsed, stored, and
    // ignored — every proceed was a `continue`.
    const action = verdict.proceed?.action;
    if (proceeded && action?.type === "redirect" && typeof action.to === "string") {
      // Re-validate at the page even though the host already did. This runs in a
      // content script on every site, so the target reaches `location.assign` with the
      // page in scope — a `javascript:` or `data:` scheme here is script execution, not
      // a reroute. The host check stops a bad rule shipping; this one stops a mirror
      // that was written before the host had the check.
      const target = safeRedirect(action.to);
      if (target !== null) {
        window.location.assign(target);
      }
      return;
    }
    if (proceeded && action?.type === "abort") {
      void browser.runtime.sendMessage({ type: "kairos-gate-leave" }).catch(() => {});
      return;
    }
    if (!proceeded) {
      // The page cannot close a tab it did not open, so ask the background.
      void browser.runtime.sendMessage({ type: "kairos-gate-leave" }).catch(() => {
        // Fall back to leaving the media paused — the gate already did that.
      });
    }
  };

  setInterval(() => void check(), POLL_MS);
  // Arrival is the moment an entry gate exists for; waiting a poll would let the page
  // be read first. Dwell gates are idempotent against an early check.
  void check();
  // Also check on return to the tab: a long background stretch accrues no
  // dwell, but coming back is exactly when a stopping cue lands well.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      void check();
    }
  });
}

/**
 * Arm the click gates in a page: the gate before a new round starts.
 *
 * One capture-phase listener on `window`, so it runs before any handler the
 * page attached, and it lives as long as the document, which is what makes it
 * survive an SPA's route changes: nothing re-renders `window`. The selectors
 * come from the arm handshake; the background still decides every firing (rung,
 * friction, labels, the delivery draw), exactly as the dwell poll does.
 *
 * On proceed the click is replayed once on the control that was clicked, with a
 * one-shot bypass, so the round starts as the person asked. On abort nothing
 * happens: the click is simply not delivered and the page stays where it was.
 */
export function armClickGate(gates: readonly ClickGate[]): void {
  if (gates.length === 0) return;
  const { bypassing, replay } = createReplay();
  let pending = false;

  const ask = async (ruleId: string, element: Element): Promise<void> => {
    let verdict: GateVerdictMessage;
    try {
      verdict = ((await browser.runtime.sendMessage({ type: "kairos-gate-click", ruleId })) ??
        {}) as GateVerdictMessage;
    } catch {
      // Background asleep or reloading. Fail open: a gate that silently eats the
      // click is a broken button, not a stopping cue.
      verdict = { fire: false };
    }
    let proceeded = true;
    if (verdict.fire === true && verdict.friction !== undefined) {
      proceeded = await showGate({
        friction: verdict.friction,
        dwellMs: verdict.dwellMs ?? null,
        proceedLabel: verdict.proceed?.label ?? "Continue",
        abortLabel: verdict.abort?.label ?? "Not now",
        start: startOption(verdict.start),
      });
      // Settled exactly as a dwell gate is, so the crossing counts and the ladder climbs.
      if (verdict.ruleId !== undefined) {
        void browser.runtime
          .sendMessage({ type: "kairos-intervention-settled", ruleId: verdict.ruleId, proceeded })
          .catch(() => {});
      }
    }
    if (proceeded && element.isConnected) {
      replay(() =>
        element.dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, view: window })
        )
      );
    }
  };

  window.addEventListener(
    "click",
    (event) => {
      if (bypassing()) return;
      const hit = clickGateHit<Element>(event.composedPath(), gates);
      if (hit === null) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (pending) return; // A second click while the question is on its way.
      pending = true;
      void ask(hit.ruleId, hit.element).finally(() => {
        pending = false;
      });
    },
    true
  );
}

/**
 * Arm the video-start gates in a page: the gate between one video and the next.
 *
 * `playing` does not bubble, but a capture listener on `document` still hears it,
 * so one listener covers every <video> the page ever creates, SPA swaps included.
 * Each VIDEO is asked about once, keyed by `videoKey`, not each element: YouTube
 * reuses one <video> across navigations, ads and Shorts swipes, so the element
 * is not a video. A resume is the same key and does not ask again. While an ad
 * plays (`isAdPlaying`, read at event time) nothing is asked and the key is not
 * consumed, so the content's own later `playing` still asks.
 *
 * The page only reports "a video started"; the background decides threshold, rung,
 * draw. When a verdict fires, `showGate` pauses all media itself, so there is no
 * replay: proceed resumes what it paused, abort leaves it paused and the tab goes.
 */
export function armVideoStartGate(ruleIds: readonly string[]): void {
  if (ruleIds.length === 0) return;
  const asked = new Set<string>();
  let showing = false;

  const ask = async (ruleId: string): Promise<void> => {
    let verdict: GateVerdictMessage;
    try {
      verdict = ((await browser.runtime.sendMessage({ type: "kairos-gate-video-start", ruleId })) ??
        {}) as GateVerdictMessage;
    } catch {
      return; // Background asleep or reloading: fail open, the video plays.
    }
    if (verdict.fire !== true || verdict.friction === undefined || showing) return;
    showing = true;
    const proceeded = await showGate({
      friction: verdict.friction,
      dwellMs: verdict.dwellMs ?? null,
      proceedLabel: verdict.proceed?.label ?? "Continue",
      abortLabel: verdict.abort?.label ?? "Close the tab",
      start: startOption(verdict.start),
    });
    showing = false;
    // Settled exactly as a dwell gate is, so the crossing counts and the ladder climbs.
    if (verdict.ruleId !== undefined) {
      void browser.runtime
        .sendMessage({ type: "kairos-intervention-settled", ruleId: verdict.ruleId, proceeded })
        .catch(() => {});
    }
    if (!proceeded) {
      void browser.runtime.sendMessage({ type: "kairos-gate-leave" }).catch(() => {});
    }
  };

  document.addEventListener(
    "playing",
    (event) => {
      const video = event.target;
      if (!(video instanceof HTMLVideoElement) || isAdPlaying(document)) return;
      const key = videoKey(window.location, video);
      if (asked.has(key)) return;
      asked.add(key);
      for (const ruleId of ruleIds) void ask(ruleId);
    },
    true
  );
}
