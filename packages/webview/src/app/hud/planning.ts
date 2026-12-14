export type Rung = "read" | "ask" | "edits" | "full";

const LOOKING: ReadonlySet<string> = new Set(["read", "ask"]);

export function levelAfterPlan(before: Rung | undefined, now: Rung, rungs: ReadonlySet<string>): Rung {
  if (!LOOKING.has(now)) return now;
  if (before && !LOOKING.has(before) && rungs.has(before)) return before;
  return rungs.has("edits") ? "edits" : now;
}
