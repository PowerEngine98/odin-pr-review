import { describe, expect, it } from "vitest";

import type { Frame } from "@odin/core/tour/tour.js";

import { fileAt, leftFile } from "../src/app/tour/playhead.js";

const frames: Frame[] = [
  { kind: "title", say: "Totals" },
  { kind: "go", file: "src/Order.ts", say: "The order." },
  { kind: "say", say: "It sums its items." },
  { kind: "highlight", file: "src/Order.ts", code: "total()", say: "Here." },
  { kind: "arrow", from: { file: "src/Order.ts" }, to: { file: "src/Main.ts" }, say: "Main calls it." },
  { kind: "diagram", mermaid: "graph TD; A-->B", near: "src/Cart.ts", say: "The cart." },
  { kind: "pause", seconds: 2 },
];

describe("the file a tour has the reader in", () => {
  it("is nothing before a frame names one", () => {
    expect(fileAt(frames, 0)).toBeNull();
  });

  it("stays on the last file named while frames only talk", () => {
    expect(fileAt(frames, 1)).toBe("src/Order.ts");
    expect(fileAt(frames, 2)).toBe("src/Order.ts");
    expect(fileAt(frames, 3)).toBe("src/Order.ts");
  });

  it("follows an arrow to where it lands, and a diagram to the file it stands by", () => {
    expect(fileAt(frames, 4)).toBe("src/Main.ts");
    expect(fileAt(frames, 5)).toBe("src/Cart.ts");
    expect(fileAt(frames, 6)).toBe("src/Cart.ts");
  });
});

describe("auto-view", () => {
  it("marks the file the tour moves on from", () => {
    expect(leftFile("src/Order.ts", "src/Main.ts", true)).toBe("src/Order.ts");
  });

  it("marks the last file when the tour is left or the topic names none yet", () => {
    expect(leftFile("src/Order.ts", null, true)).toBe("src/Order.ts");
  });

  it("marks nothing while the tour stays in a file, before it reaches one, or with the flag off", () => {
    expect(leftFile("src/Order.ts", "src/Order.ts", true)).toBeNull();
    expect(leftFile(null, "src/Order.ts", true)).toBeNull();
    expect(leftFile("src/Order.ts", "src/Main.ts", false)).toBeNull();
  });
});
