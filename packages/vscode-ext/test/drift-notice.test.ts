import { describe, expect, it } from "vitest";

import { driftKey, driftText } from "../src/drift.js";

const pull = { number: 12, title: "t", url: "u" };
const local = "a".repeat(40);
const pushed = "b".repeat(40);

describe("driftText", () => {
  it("says the branch split and what is shown instead", () => {
    const text = driftText({ reason: "diverged", local, read: pushed, ahead: 3, behind: 1 }, "feature", pull);
    expect(text).toContain("feature has split from #12");
    expect(text).toContain("3 commits only here, 1 commit only there");
    expect(text).toContain("Showing #12 as pushed (bbbbbbb)");
  });

  it("says how far behind the branch is", () => {
    const text = driftText({ reason: "behind", local, read: pushed, ahead: 0, behind: 2 }, "feature", pull);
    expect(text).toContain("2 commits behind #12");
  });

  it("names the operation and the last commit during a merge", () => {
    const text = driftText({ reason: "merge", local, read: local }, "feature");
    expect(text).toContain("a merge is in progress");
    expect(text).toContain("the last commit (aaaaaaa)");
  });

  it("keys a notice by what was read, so it is said once per state", () => {
    const one = driftKey("/repo", { reason: "merge", local, read: local });
    expect(driftKey("/repo", { reason: "merge", local, read: local })).toBe(one);
    expect(driftKey("/repo", { reason: "diverged", local, read: pushed })).not.toBe(one);
  });
});
