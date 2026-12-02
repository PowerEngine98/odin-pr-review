import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PairingSession } from "../src/pairing.js";

const STUB = fileURLToPath(new URL("../media/approve.mjs", import.meta.url));
const SETTINGS = fileURLToPath(new URL("../../webview/src/app/chrome/Settings.svelte", import.meta.url));
const ANNOUNCER = fileURLToPath(new URL("../../webview/src/app/hud/announcer.svelte.ts", import.meta.url));

function memento() {
  const held: Record<string, unknown> = {};
  return {
    get: <T>(k: string, f?: T) => (k in held ? (held[k] as T) : f),
    update: (k: string, v: unknown) => {
      held[k] = v;
      return Promise.resolve();
    },
  };
}

async function until(what: () => boolean, ms = 10_000): Promise<void> {
  const stop = Date.now() + ms;
  while (Date.now() < stop) {
    if (what()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("gave up waiting");
}

describe("an agent telling the reader aloud that it is done, or that it needs them", () => {
  let bin: string;
  let repo: string;
  let path: string | undefined;

  beforeAll(() => {
    bin = mkdtempSync(join(tmpdir(), "odin-say-bin-"));
    repo = mkdtempSync(join(tmpdir(), "odin-say-repo-"));
    const file = join(bin, "claude");
    writeFileSync(
      file,
      [
        "#!/bin/sh",
        'if [ "$1" = "--version" ]; then echo "claude 1"; exit 0; fi',
        'echo "ARGS: $@" >&2',
        "config=''",
        "want=''",
        'while [ $# -gt 0 ]; do',
        '  if [ "$1" = "--mcp-config" ]; then config="$2"; fi',
        '  case "$1" in *SAY*) want="say";; *ASK*) want="ask";; esac',
        "  shift",
        "done",
        'if [ -n "$config" ] && [ -n "$want" ]; then',
        `  node ${JSON.stringify(join(bin, "caller.mjs"))} "$config" "$want"`,
        "fi",
        'echo "done here"',
      ].join("\n") + "\n",
    );
    chmodSync(file, 0o755);
    writeFileSync(
      join(bin, "caller.mjs"),
      `
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
const config = JSON.parse(readFileSync(process.argv[2], "utf8"));
const want = process.argv[3];
const server = config.mcpServers.odin;
const child = spawn(server.command, server.args, { stdio: ["pipe", "pipe", "inherit"] });
let held = "";
const call = want === "say"
  ? { name: "announce", arguments: { text: "Fixed the null check in the order total." } }
  : { name: "approve", arguments: { tool_name: "Bash", input: { command: "git push" }, tool_use_id: "u1" } };
child.stdout.on("data", (chunk) => {
  held += String(chunk);
  for (;;) {
    const at = held.indexOf("\\n");
    if (at < 0) break;
    const said = JSON.parse(held.slice(0, at));
    held = held.slice(at + 1);
    if (said.id === 1) child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\\n");
    else if (said.id === 2) {
      console.log("TOOLS " + said.result.tools.map((one) => one.name).join(","));
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: call }) + "\\n");
    } else if (said.id === 3) {
      console.log("ANSWER " + said.result.content[0].text);
      child.kill();
      process.exit(0);
    }
  }
});
child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\\n");
`,
    );
    path = process.env.PATH;
    process.env.PATH = `${bin}:${path ?? ""}`;
    PairingSession.stub = STUB;
  });

  afterAll(() => {
    process.env.PATH = path;
    rmSync(bin, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  });

  const where = { path: "a.ts", line: 1, side: "RIGHT" as const, author: "m" };

  async function session(rung: "read" | "ask" | "edits" | "full") {
    const paired = new PairingSession(memento() as never, "k", repo, () => {});
    await paired.look(true);
    paired.setOrder(["claude"]);
    paired.setAgency({ claude: rung });
    const said: [string, string][] = [];
    paired.onAnnounce = (agent, text) => said.push([agent, text]);
    return { paired, said };
  }

  it("speaks the sentence the agent chose when it finishes, and nothing else", async () => {
    const { paired, said } = await session("full");
    paired.ask({ ...where, body: "SAY it" });
    await until(() => paired.transcript("claude").includes("done here") && paired.busy().length === 0, 25_000);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(paired.transcript("claude")).toContain("announce");
    expect(paired.transcript("claude")).toContain("--allowedTools mcp__odin__announce");
    expect(said).toEqual([["claude", "Fixed the null check in the order total."]]);
    const at = paired.transcript("claude").match(/--mcp-config (\S+)/)?.[1] ?? "";
    expect(JSON.parse(readFileSync(at, "utf8")).mcpServers.odin.args[2]).toBe("claude");
    paired.dispose();
  }, 40_000);

  it("says the agent is done when the agent finished without saying anything", async () => {
    const { paired, said } = await session("full");
    paired.ask({ ...where, body: "just do it" });
    await until(() => said.length > 0, 25_000);
    expect(said).toEqual([["claude", "Claude is done."]]);
    paired.dispose();
  }, 40_000);

  it("says what the agent needs permission for while it waits on the reader", async () => {
    const { paired, said } = await session("edits");
    paired.ask({ ...where, body: "ASK please" });
    await until(() => paired.pending().length === 1, 25_000);
    expect(said).toEqual([["claude", "Claude needs your permission to run `git push`."]]);
    paired.answer(paired.pending()[0]!.id, false);
    paired.dispose();
  }, 40_000);

  it("speaks for a conversation in the CLI tab too: a question it asks there, and the end of its turn", async () => {
    const { paired, said } = await session("full");
    const reader = { name: "m" };
    paired.heard("claude", [{ role: "work", text: "→ Bash(ls)" }], reader);
    paired.heard("claude", [{ role: "asking", text: "" }], reader);
    paired.heard("claude", [{ role: "done", text: "" }], reader);
    paired.heard("claude", [{ role: "done", text: "" }], reader);
    expect(said).toEqual([
      ["claude", "Claude is asking you something in the CLI tab."],
      ["claude", "Claude is done."],
    ]);
    paired.dispose();
  });

  it("is a setting the reader can turn off, on by default", () => {
    expect(readFileSync(SETTINGS, "utf8")).toMatch(/label="Announce when agents finish"[\s\S]*?bind:checked=\{settings\.agentAnnouncements\}/);
    expect(readFileSync(ANNOUNCER, "utf8")).toContain("if (!settings.agentAnnouncements");
  });
});
