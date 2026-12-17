import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const root = join(__dirname, "..");

describe("the Kokoro narrator on a fresh install", () => {
  it("is set up in the background unless the reader turns it off", () => {
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(manifest.contributes.configuration.properties["odin.kokoro.autoSetup"].default).toBe(true);
    const source = readFileSync(join(root, "src", "extension.ts"), "utf8");
    expect(source).toContain('get("autoSetup", true)');
  });
});
