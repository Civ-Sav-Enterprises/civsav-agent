import { addDays, format, subDays } from "date-fns";
import { toZonedTime } from "date-fns-tz";
import type { DayValue } from "./detect";

// Turns one source's stored snapshots and recent sync runs into the daily
// series the detector reads. Pure, so the "is this day really zero?" rule
// can be tested without a database.

const KEY = "yyyy-MM-dd";

export function dateRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = new Date(`${from}T12:00:00Z`); format(d, KEY) <= to; d = addDays(d, 1)) out.push(format(d, KEY));
  return out;
}

// The day a sync run at `fetchedAt` asked for: "yesterday" in the client's
// own timezone, the same day the sync files its snapshot under.
export function dayFetchedBy(fetchedAt: Date, timezone: string): string {
  return format(subDays(toZonedTime(fetchedAt, timezone), 1), KEY);
}

export interface SyncRunInfo {
  fetchedAt: Date;
  failed: boolean;
}

// A day with no snapshot only counts as zero leads when a sync for it
// actually ran and succeeded (the sync writes no snapshot for an empty
// day). A day whose sync failed, or that no sync has reached yet (the
// morning sync hasn't run for a timezone that has just passed midnight, or
// a run timed out before this client), is unknown: null, never zero.
// Runs are only kept for the last few days (`runsSince`); before that,
// days are taken as synced.
export function buildSourceDays(input: {
  snapshots: { date: string; leads: number | null }[];
  runs: SyncRunInfo[];
  timezone: string;
  yesterday: string;
  runsSince: Date;
}): DayValue[] {
  const { snapshots, runs, timezone, yesterday } = input;
  const first = snapshots.map((s) => s.date).sort()[0];
  if (!first) return [];
  const byDate = new Map(snapshots.map((s) => [s.date, s.leads]));
  const failed = new Set<string>();
  const synced = new Set<string>();
  for (const r of runs) (r.failed ? failed : synced).add(dayFetchedBy(r.fetchedAt, timezone));
  // The first day whose sync would fall inside the kept runs.
  const checkedFrom = dayFetchedBy(input.runsSince, timezone);

  return dateRange(first, yesterday).map((date) => {
    if (byDate.has(date)) return { date, value: byDate.get(date) ?? null };
    if (synced.has(date)) return { date, value: 0 };
    if (failed.has(date) || date > checkedFrom) return { date, value: null };
    return { date, value: 0 };
  });
}
