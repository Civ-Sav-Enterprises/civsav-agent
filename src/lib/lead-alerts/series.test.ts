import { describe, expect, it } from "vitest";
import { buildSourceDays, dayFetchedBy } from "./series";

const at = (iso: string) => new Date(iso);

describe("dayFetchedBy", () => {
  it("is the client's own yesterday at the time of the run", () => {
    // 08:00 UTC Dec 11 is 03:00 Dec 11 in New York and 13:00 Dec 11 in Karachi.
    expect(dayFetchedBy(at("2026-12-11T08:00:00Z"), "America/New_York")).toBe("2026-12-10");
    expect(dayFetchedBy(at("2026-12-11T08:00:00Z"), "Asia/Karachi")).toBe("2026-12-10");
  });
});

describe("buildSourceDays", () => {
  const snapshots = [
    { date: "2026-12-08", leads: 12 },
    { date: "2026-12-09", leads: 15 },
    { date: "2026-12-10", leads: 14 },
  ];

  it("treats a day no sync has reached yet as unknown, not zero", () => {
    // The 19:00 UTC check on Dec 11: in Karachi it's already Dec 12, so
    // "yesterday" is Dec 11, which the morning sync of Dec 12 hasn't fetched.
    const days = buildSourceDays({
      snapshots,
      runs: [
        { fetchedAt: at("2026-12-09T08:05:00Z"), failed: false },
        { fetchedAt: at("2026-12-10T08:05:00Z"), failed: false },
        { fetchedAt: at("2026-12-11T08:05:00Z"), failed: false },
      ],
      timezone: "Asia/Karachi",
      yesterday: "2026-12-11",
      runsSince: at("2026-12-07T19:00:00Z"),
    });
    expect(days.at(-1)).toEqual({ date: "2026-12-11", value: null });
    expect(days.at(-2)).toEqual({ date: "2026-12-10", value: 14 });
  });

  it("treats a day the sync never got to (timed out, skipped) as unknown", () => {
    const days = buildSourceDays({
      snapshots,
      runs: [{ fetchedAt: at("2026-12-10T08:05:00Z"), failed: false }],
      timezone: "America/New_York",
      yesterday: "2026-12-11",
      runsSince: at("2026-12-08T09:15:00Z"),
    });
    expect(days.at(-1)).toEqual({ date: "2026-12-11", value: null });
  });

  it("counts a synced day with no snapshot as zero leads", () => {
    const days = buildSourceDays({
      snapshots,
      runs: [{ fetchedAt: at("2026-12-12T08:05:00Z"), failed: false }],
      timezone: "America/New_York",
      yesterday: "2026-12-11",
      runsSince: at("2026-12-08T09:15:00Z"),
    });
    expect(days.at(-1)).toEqual({ date: "2026-12-11", value: 0 });
  });

  it("keeps a failed day unknown unless a later run for it succeeded", () => {
    const base = { snapshots, timezone: "America/New_York", yesterday: "2026-12-11", runsSince: at("2026-12-08T09:15:00Z") };
    const failedOnly = buildSourceDays({ ...base, runs: [{ fetchedAt: at("2026-12-12T08:05:00Z"), failed: true }] });
    expect(failedOnly.at(-1)?.value).toBe(null);
    const retried = buildSourceDays({
      ...base,
      runs: [
        { fetchedAt: at("2026-12-12T08:05:00Z"), failed: true },
        { fetchedAt: at("2026-12-12T10:00:00Z"), failed: false },
      ],
    });
    expect(retried.at(-1)?.value).toBe(0);
  });

  it("takes days older than the kept runs as synced", () => {
    const days = buildSourceDays({
      snapshots: [{ date: "2026-12-01", leads: 5 }, { date: "2026-12-03", leads: 4 }],
      runs: [],
      timezone: "America/New_York",
      yesterday: "2026-12-03",
      runsSince: at("2026-12-08T09:15:00Z"),
    });
    expect(days.map((d) => d.value)).toEqual([5, 0, 4]);
  });
});
