import type { Drift, PullRequest } from "@odin/core";

const OPERATION: Record<string, string> = {
  merge: "a merge",
  rebase: "a rebase",
  "cherry-pick": "a cherry-pick",
  revert: "a revert",
};

function commits(count: number): string {
  return `${count} commit${count === 1 ? "" : "s"}`;
}

export function driftText(drift: Drift, branch: string, pull?: PullRequest): string {
  const change = pull ? `#${pull.number}` : branch;
  const read = drift.read.slice(0, 7);
  if (drift.reason === "diverged") {
    return `Odin: your local ${branch} has split from ${change} on GitHub (${commits(drift.ahead ?? 0)} only here, ${commits(drift.behind ?? 0)} only there), probably after a rebase or force-push. Showing ${change} as pushed (${read}) instead of the files on disk.`;
  }
  if (drift.reason === "behind") {
    return `Odin: your local ${branch} is ${commits(drift.behind ?? 0)} behind ${change} on GitHub. Showing ${change} as pushed (${read}) instead of the files on disk.`;
  }
  const source = drift.read === drift.local ? `the last commit (${read})` : `${change} as pushed (${read})`;
  return `Odin: ${OPERATION[drift.reason] ?? "an operation"} is in progress in this checkout, so the files on disk carry changes from another branch. Showing ${source} instead.`;
}

export function driftKey(repo: string, drift: Drift): string {
  return `${repo}\u0000${drift.reason}\u0000${drift.local}\u0000${drift.read}`;
}
