import type { RuleId } from "../attention/ids.ts";
import { isRuleRecord } from "./Opening.ts";
import type { RuleSpec } from "./RuleSpec.ts";

/**
 * `fences.json` holds rules and two records that are not rules (planned
 * openings, the pass allowance). Both adapters, the MCP server's and the
 * app's, read and write rules through these two functions, so neither can
 * drop the rest of the file.
 */

export type FenceRecords = Readonly<Record<string, unknown>>;

export function rulesIn(records: FenceRecords): Record<RuleId, RuleSpec> {
  return Object.fromEntries(
    Object.entries(records).filter(([, value]) => isRuleRecord(value)),
  ) as Record<RuleId, RuleSpec>;
}

/** Rules replaced whole; everything else (openings, the allowance, a newer build's records) kept. */
export function withRules(
  records: FenceRecords,
  rules: Readonly<Record<RuleId, RuleSpec>>,
): Record<string, unknown> {
  const kept = Object.entries(records).filter(
    ([, value]) => !isRuleRecord(value),
  );
  return { ...Object.fromEntries(kept), ...rules };
}
