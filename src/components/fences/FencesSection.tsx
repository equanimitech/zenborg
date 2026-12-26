"use client";

import { useValue } from "@legendapp/state/react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { FenceDeps } from "@/application/ports";
import {
  type FenceRow,
  fenceRows,
  type HolderSeen,
} from "@/application/use-cases/fenceRows";
import { fenceSite, type SiteFence } from "@/application/use-cases/fenceSite";
import { clearFences, setFencesEnabled } from "@/application/use-cases/fences";
import type { RuleId } from "@/domain/attention/ids";
import type { RuleSpec } from "@/domain/intervention/RuleSpec";
import {
  activeAreas$,
  activeCycle$,
  areas$,
  cycles$,
  phaseConfigs$,
} from "@/infrastructure/state/store";
import { tauriActivityLog } from "@/infrastructure/vault/activity-log";
import {
  readFences,
  subscribeToFences,
  updateFences,
} from "@/infrastructure/vault/fence-store";
import { isTauri } from "@/infrastructure/vault/is-tauri";
import { toISODate } from "@/lib/dates";
import { FenceList } from "./FenceList";

const DAY = 24 * 60 * 60_000;

/** What the fence use cases need to know about the garden, from the store. */
const garden: FenceDeps["garden"] = {
  areas: async () => activeAreas$.peek().map(({ id, name }) => ({ id, name })),
  activeCycleId: async () => activeCycle$.peek()?.id ?? null,
  cycles: async () =>
    Object.values(cycles$.peek()).map(({ id, name, endDate }) => ({
      id,
      name,
      endDate,
    })),
  phaseConfigs: async () => Object.values(phaseConfigs$.peek()),
};

/** Run a fence use case against the vault. The crossing tally is the plugin's; the app doesn't show it. */
const write = <T,>(useCase: (deps: FenceDeps) => Promise<T>): Promise<T> =>
  updateFences((store) =>
    useCase({
      store,
      garden,
      tally: { read: async () => ({}) },
      newRuleId: () => crypto.randomUUID(),
    }),
  );

/** The last footprint of each holder. Today answers it on most days; the week is read only when it doesn't. */
async function readSeen(): Promise<HolderSeen> {
  const now = Date.now();
  const last = async (days: number): Promise<HolderSeen> => {
    const events = await tauriActivityLog.read(now - days * DAY, now + 1);
    const of = (surface: string) =>
      events.findLast((e) => e.surface === surface)?.ts ?? null;
    return { browser: of("browser"), "claude-code": of("agent") };
  };
  const today = await last(1);
  return today.browser !== null && today["claude-code"] !== null
    ? today
    : last(7);
}

/**
 * Every fence, on Cultivate: see it, pause it, clear it, fence a site.
 * Desktop only, since the web build has no vault.
 */
export function FencesSection() {
  // Set after mount, so the static export and the first client render agree.
  const [desktop, setDesktop] = useState(false);
  useEffect(() => setDesktop(isTauri()), []);
  return desktop ? <Fences /> : null;
}

function Fences() {
  const areas = useValue(areas$);
  const cycles = useValue(cycles$);
  const choices = useValue(activeAreas$);

  const [fences, setFences] = useState<Record<RuleId, RuleSpec>>({});
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState<HolderSeen | null>(null);
  const [problems, setProblems] = useState<readonly string[]>([]);

  const load = useCallback(
    () =>
      readFences()
        .then(setFences)
        .catch((error) => setProblems([`Couldn't read the fences: ${error}`])),
    [],
  );

  useEffect(() => {
    void load();
    const listening = subscribeToFences(load);
    return () => {
      void listening.then((stop) => stop());
    };
  }, [load]);

  useEffect(() => {
    if (!open) return;
    let live = true;
    readSeen()
      .then((s) => live && setSeen(s))
      .catch((error) => console.error("[fences] log unreadable:", error));
    return () => {
      live = false;
    };
  }, [open]);

  const rows = useMemo(
    () =>
      fenceRows(fences, {
        area: (id) => areas[id]?.name,
        season: (id) => cycles[id]?.name,
      }),
    [fences, areas, cycles],
  );

  /** True when it went through. Every problem shows at once, in place. */
  const act = async (
    useCase: (deps: FenceDeps) => Promise<object>,
  ): Promise<boolean> => {
    try {
      const result = await write(useCase);
      const found =
        "problems" in result ? (result.problems as readonly string[]) : [];
      setProblems(found);
      await load();
      return found.length === 0;
    } catch (error) {
      setProblems([`Couldn't save: ${error}`]);
      return false;
    }
  };

  const pause = (row: FenceRow, enabled: boolean) =>
    act((deps) =>
      setFencesEnabled(
        deps,
        row.target,
        enabled,
        "in Zenborg",
        toISODate(new Date()),
      ),
    );

  const paused = rows.filter((r) => r.state === "paused").length;
  const standing = rows.length - paused;
  const Chevron = open ? ChevronDown : ChevronUp;

  return (
    <section
      aria-label="Fences"
      className="border-t border-stone-200 dark:border-stone-700"
    >
      <button
        aria-expanded={open}
        className="flex w-full items-center gap-3 px-6 py-2 text-left font-mono hover:bg-stone-100 dark:hover:bg-stone-800"
        onClick={() => setOpen(!open)}
        type="button"
      >
        <span className="text-sm font-semibold text-stone-900 dark:text-stone-100">
          Fences
        </span>
        <span className="text-xs text-stone-500 dark:text-stone-400">
          {rows.length === 0
            ? "none yet"
            : `${standing} standing${paused > 0 ? ` · ${paused} paused` : ""}`}
        </span>
        <Chevron className="ml-auto h-3.5 w-3.5 text-stone-400" />
      </button>
      {open && (
        <FenceList
          areaColor={(id) => areas[id]?.color}
          areas={choices}
          now={Date.now()}
          onClear={(row) => act((deps) => clearFences(deps, row.target))}
          onFence={(site: SiteFence) => act((deps) => fenceSite(deps, site))}
          onPause={pause}
          problems={problems}
          rows={rows}
          seen={seen}
        />
      )}
    </section>
  );
}
