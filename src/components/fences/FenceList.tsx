"use client";

import { type FormEvent, useState } from "react";
import {
  type FenceRow,
  type HolderSeen,
  holderLine,
} from "@/application/use-cases/fenceRows";
import type { SiteFence } from "@/application/use-cases/fenceSite";
import { cn } from "@/lib/utils";

/**
 * The fences as rows, plus one row to fence a site. Stone tones; an area's
 * colour appears only on a fence scoped to that area. No modal: clearing asks
 * in place, because it is the one action here that can't be undone.
 */

const ink = "text-stone-900 dark:text-stone-100";
const muted = "text-stone-500 dark:text-stone-400";
const rule = "border-stone-200 dark:border-stone-700";
const action = cn(
  "rounded px-2 py-1 text-xs font-mono",
  "text-stone-600 hover:bg-stone-200 hover:text-stone-900",
  "dark:text-stone-400 dark:hover:bg-stone-700 dark:hover:text-stone-100",
);
const field = cn(
  "border-b bg-transparent px-0 py-1 text-xs font-mono outline-none focus:border-stone-500",
  "border-stone-300 dark:border-stone-600",
  ink,
);

export interface FenceListProps {
  readonly rows: readonly FenceRow[];
  /** Null while the log is still being read. */
  readonly seen: HolderSeen | null;
  readonly now: number;
  readonly areas: readonly { readonly id: string; readonly name: string }[];
  readonly areaColor: (id: string) => string | undefined;
  readonly problems: readonly string[];
  readonly onPause: (row: FenceRow, enabled: boolean) => Promise<boolean>;
  readonly onClear: (row: FenceRow) => Promise<boolean>;
  readonly onFence: (site: SiteFence) => Promise<boolean>;
}

export function FenceList(props: FenceListProps) {
  const { rows, problems } = props;
  return (
    <div className="max-h-[45vh] overflow-y-auto px-6 pb-4">
      <NewFence areas={props.areas} onFence={props.onFence} />
      {problems.length > 0 && (
        <ul className={cn("py-2 text-xs", ink)} role="alert">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {rows.length > 0 && (
        <ul>
          {rows.map((row) => (
            <Row key={keyOf(row)} row={row} {...props} />
          ))}
        </ul>
      )}
    </div>
  );
}

const keyOf = (row: FenceRow): string =>
  "id" in row.target ? row.target.id : `policy:${row.target.policy}`;

function Row({
  row,
  seen,
  now,
  areaColor,
  onPause,
  onClear,
}: FenceListProps & { readonly row: FenceRow }) {
  const [asking, setAsking] = useState(false);
  const paused = row.state === "paused";
  const others = row.covers.filter((c) => c !== row.name);
  const swatches = row.areaIds.map(areaColor).filter((c) => c !== undefined);

  return (
    <li
      aria-label={row.name}
      className={cn("flex items-start gap-6 border-t py-3", rule)}
    >
      <div className={cn("min-w-0 flex-1 space-y-0.5", paused && "opacity-60")}>
        <p className={cn("flex items-baseline gap-2 text-sm font-mono", ink)}>
          {swatches.map((color) => (
            <span
              className="h-2 w-2 shrink-0 self-center"
              data-area-swatch
              key={color}
              style={{ backgroundColor: color }}
            />
          ))}
          <span className="truncate font-semibold">{row.name}</span>
          <span className={cn("shrink-0 text-xs", muted)}>
            {row.does} · {row.when}
          </span>
        </p>
        {others.length > 0 && (
          <p className={cn("break-words text-xs", muted)}>
            {others.join(", ")}
          </p>
        )}
        {row.why && <p className={cn("text-xs", muted)}>{row.why}</p>}
        <p className={cn("text-xs", muted)}>
          {paused
            ? "Nothing holds it"
            : seen &&
              row.holders.map((h) => holderLine(h, seen, now)).join(" · ")}
          {row.state === "partly paused" && " · partly paused"}
          {row.history && ` · ${row.history}`}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {asking ? (
          <>
            <span className={cn("text-xs", muted)}>Clear for good?</span>
            <button
              className={action}
              onClick={() => void onClear(row)}
              type="button"
            >
              Clear it
            </button>
            <button
              className={action}
              onClick={() => setAsking(false)}
              type="button"
            >
              Keep it
            </button>
          </>
        ) : (
          <>
            <button
              className={action}
              onClick={() => void onPause(row, row.state !== "standing")}
              type="button"
            >
              {row.state === "standing" ? "Pause" : "Resume"}
            </button>
            <button
              className={action}
              onClick={() => setAsking(true)}
              type="button"
            >
              Clear
            </button>
          </>
        )}
      </div>
    </li>
  );
}

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const clock = (h: number) => `${String(h).padStart(2, "0")}:00`;

function NewFence({
  areas,
  onFence,
}: Pick<FenceListProps, "areas" | "onFence">) {
  const [host, setHost] = useState("");
  const [timed, setTimed] = useState(false);
  const [fromHour, setFrom] = useState(9);
  const [toHour, setTo] = useState(18);
  const [area, setArea] = useState("");
  const returnsTo = area || areas[0]?.id;

  if (returnsTo === undefined) {
    return (
      <p className={cn("py-3 text-xs", muted)}>
        Name an area on Plant first: a fence says where to come back to.
      </p>
    );
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const hours = timed ? { fromHour, toHour } : null;
    if (await onFence({ host, hours, returnsTo })) setHost("");
  };

  const hourPicker = (
    label: string,
    value: number,
    set: (h: number) => void,
  ) => (
    <select
      aria-label={label}
      className={field}
      onChange={(e) => set(Number(e.target.value))}
      value={value}
    >
      {HOURS.map((h) => (
        <option key={h} value={h}>
          {clock(h)}
        </option>
      ))}
    </select>
  );

  return (
    <form
      className={cn(
        "flex flex-wrap items-center gap-3 py-3 text-xs font-mono",
        muted,
      )}
      onSubmit={submit}
    >
      <input
        aria-label="Site"
        autoCapitalize="off"
        autoCorrect="off"
        className={cn(field, "w-48")}
        onChange={(e) => setHost(e.target.value)}
        placeholder="youtube.com"
        spellCheck={false}
        value={host}
      />
      <select
        aria-label="When"
        className={field}
        onChange={(e) => setTimed(e.target.value === "hours")}
        value={timed ? "hours" : "always"}
      >
        <option value="always">always</option>
        <option value="hours">from</option>
      </select>
      {timed && (
        <>
          {hourPicker("From", fromHour, setFrom)}
          <span>to</span>
          {hourPicker("To", toHour, setTo)}
        </>
      )}
      <span>back to</span>
      <select
        aria-label="Back to"
        className={field}
        onChange={(e) => setArea(e.target.value)}
        value={returnsTo}
      >
        {areas.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </select>
      <button className={action} disabled={host.trim() === ""} type="submit">
        Fence it
      </button>
    </form>
  );
}
