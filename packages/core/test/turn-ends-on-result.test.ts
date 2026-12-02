import { describe, expect, it } from "vitest";

import type { AgentKind } from "../src/agents/discover.js";
import { runAgent } from "../src/agents/run.js";
import { readClaude } from "../src/agents/stream.js";

const SCRIPT = `
const say = (event) => console.log(JSON.stringify(event));
say({ type: "assistant", message: { content: [{ type: "text", text: "Started the server." }] } });
say({ type: "result", result: "Started the server." });
setTimeout(() => {
  say({ type: "assistant", message: { content: [{ type: "text", text: "The server stopped." }] } });
  say({ type: "result", result: "The server stopped." });
}, 600);
setTimeout(() => process.exit(0), 1200);
`;

const kind = {
  id: "fake",
  name: "Fake",
  command: process.execPath,
  once: ["-e", SCRIPT],
  version: ["--version"],
  streams: { args: [], read: readClaude },
} as unknown as AgentKind;

describe("a turn of an agent that stays alive for what it left running in the background", () => {
  it("ends when the agent says its turn is over, not when the process exits, and a turn it starts later on its own is heard", async () => {
    const turns: string[] = [];
    const started = Date.now();
    const handle = runAgent({ kind, prompt: "", cwd: process.cwd(), onTurn: (state) => turns.push(state) });
    const run = await handle.done;
    expect(Date.now() - started).toBeLessThan(600);
    expect(run.answer).toBe("Started the server.");
    expect(turns).toEqual(["ended"]);
    let exited = false;
    void handle.exited.then(() => {
      exited = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(exited).toBe(false);
    await handle.exited;
    expect(turns).toEqual(["ended", "started", "ended"]);
  });
});
