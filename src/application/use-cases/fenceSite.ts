import type { AreaId } from "../../domain/attention/ids.ts";
import type { FenceDeps } from "../ports.ts";
import { declareHostBlock, declareWateringHours } from "./fences.ts";

/**
 * Fence one site from the app: always, or between two hours.
 *
 * Always is a standing host block; hours are a one-host `dry` watering policy
 * named after the host. Both go through the writers the MCP tools use, so the
 * app cannot set a fence those would refuse.
 */

export interface SiteFence {
  readonly host: string;
  /** Null: always. Whole hours, local; `toHour` before `fromHour` crosses midnight. */
  readonly hours: { readonly fromHour: number; readonly toHour: number } | null;
  /** The plot attention should come back to. */
  readonly returnsTo: AreaId;
}

export type FenceSiteResult =
  | { readonly fenced: string }
  | { readonly problems: readonly string[] };

const WAY_OUT = "Pause or clear it in Zenborg, under Fences.";

export async function fenceSite(
  deps: FenceDeps,
  input: SiteFence,
): Promise<FenceSiteResult> {
  // A fence on www.example.com would leave example.com open.
  const host = input.host
    .trim()
    .toLowerCase()
    .replace(/^www\./, "");
  const { hours } = input;

  if (hours && hours.fromHour === hours.toHour) {
    return { problems: ["pick two different hours, or choose always"] };
  }

  const standing = Object.values(await deps.store.read()).find(
    (rule) =>
      rule.scope.surface === "browser" &&
      [rule.scope.domain].flat().includes(host) &&
      (rule.id.startsWith(`watering:${host}:`) ||
        rule.primitives.some((p) => p.kind === "cooldown")),
  );
  if (standing) {
    return {
      problems: [
        standing.defaultEnabled === false
          ? `${host} already has a fence, paused: resume it, or clear it first`
          : `${host} is already fenced: clear it first to change it`,
      ],
    };
  }

  const result = hours
    ? await declareWateringHours(deps, {
        name: host,
        mode: "dry",
        window: hours,
        waters: [input.returnsTo],
        restricts: { hosts: [host] },
        unlockNote: WAY_OUT,
      })
    : await declareHostBlock(deps, {
        host,
        returnsTo: [input.returnsTo],
        unlockNote: WAY_OUT,
        description: `Set in Zenborg.`,
      });
  return "problems" in result ? result : { fenced: host };
}
