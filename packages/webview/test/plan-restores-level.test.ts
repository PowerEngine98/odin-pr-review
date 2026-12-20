import { describe, expect, it } from "vitest";

import { levelAfterPlan } from "../src/app/hud/planning.js";

const all = new Set(["read", "ask", "edits", "full"]);

describe("the level an agent goes back to once its plan is approved", () => {
  it("is the one it had before the tour sent it planning", () => {
    expect(levelAfterPlan("full", "read", all)).toBe("full");
    expect(levelAfterPlan("edits", "read", all)).toBe("edits");
  });

  it("is edits when nothing was remembered, or what was remembered could not carry out a plan", () => {
    expect(levelAfterPlan(undefined, "read", all)).toBe("edits");
    expect(levelAfterPlan("ask", "read", all)).toBe("edits");
  });

  it("is left alone when the reader already raised it during planning", () => {
    expect(levelAfterPlan("edits", "full", all)).toBe("full");
  });

  it("is never a rung the tool does not offer", () => {
    expect(levelAfterPlan("full", "read", new Set(["read", "ask", "edits"]))).toBe("edits");
    expect(levelAfterPlan(undefined, "ask", new Set(["ask"]))).toBe("ask");
  });
});
