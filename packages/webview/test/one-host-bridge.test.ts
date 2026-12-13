import { describe, expect, it } from "vitest";

import { APP_SCRIPT } from "../src/generated/app.js";

describe("the page's bridge to the editor", () => {
  it("is acquired once, since the editor refuses a second acquisition and the page stops working", () => {
    expect(APP_SCRIPT.match(/acquireVsCodeApi\(\)/g)).toHaveLength(1);
  });
});
