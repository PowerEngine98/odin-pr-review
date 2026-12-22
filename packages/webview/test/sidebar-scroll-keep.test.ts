import { describe, expect, it } from "vitest";

import { ScrollKeeper } from "../src/app/sidebar/scrollKeep.js";

describe("ScrollKeeper", () => {
  it("records where the reader scrolls to", () => {
    const keeper = new ScrollKeeper();
    keeper.restored(0, 2000);
    expect(keeper.scrolled(640, 2000)).toBe(true);
    expect(keeper.top).toBe(640);
  });

  it("ignores the jump to the top when the list is redrawn shorter", () => {
    const keeper = new ScrollKeeper();
    keeper.restored(0, 2000);
    keeper.scrolled(640, 2000);
    expect(keeper.scrolled(0, 300)).toBe(false);
    expect(keeper.top).toBe(640);
  });

  it("ignores the scroll its own restore causes, even when the list cannot reach the spot yet", () => {
    const keeper = new ScrollKeeper();
    keeper.restored(0, 2000);
    keeper.scrolled(640, 2000);
    keeper.restored(200, 500);
    expect(keeper.scrolled(200, 500)).toBe(false);
    expect(keeper.top).toBe(640);
    keeper.restored(640, 2000);
    expect(keeper.scrolled(640, 2000)).toBe(false);
    expect(keeper.top).toBe(640);
  });

  it("follows the reader again once the list has settled", () => {
    const keeper = new ScrollKeeper(640);
    keeper.restored(640, 2000);
    keeper.scrolled(640, 2000);
    expect(keeper.scrolled(900, 2000)).toBe(true);
    expect(keeper.top).toBe(900);
  });

  it("ignores the browser cutting the place short after a restore on a shorter list", () => {
    const keeper = new ScrollKeeper();
    keeper.restored(0, 5000);
    keeper.scrolled(1500, 5000);
    keeper.restored(0, 800);
    expect(keeper.scrolled(0, 800)).toBe(false);
    expect(keeper.top).toBe(1500);
  });

  it("starts from a remembered place", () => {
    expect(new ScrollKeeper(320).top).toBe(320);
  });
});
