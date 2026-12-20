import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { launchIn, needleOf, taskOf } from "../src/launches.js";
import { inOtherCheckout, inside, ProcessWatch } from "../src/processes.js";

function until(what: () => boolean, ms = 20_000): Promise<void> {
  const stop = Date.now() + ms;
  return new Promise((resolve, reject) => {
    const look = () => {
      if (what()) resolve();
      else if (Date.now() > stop) reject(new Error("gave up waiting"));
      else setTimeout(look, 100);
    };
    look();
  });
}

const at = (iso: string) => Date.parse(iso);
const line = (timestamp: string, command: string, id = "toolu_1", session = "s-1") =>
  JSON.stringify({
    type: "assistant",
    timestamp,
    sessionId: session,
    cwd: "/work/shop",
    message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] },
  });

describe("the session a process left running came from", () => {
  it("is read from what the agent ran: the call that started it, near when it started", () => {
    const lines = [
      line("2026-01-01T10:00:00Z", "cd web && nohup yarn dev > /tmp/shop-web.log 2>&1 &", "toolu_1", "s-1"),
      line("2026-01-02T09:00:00Z", "tail /tmp/shop-web.log", "toolu_2", "s-2"),
    ];
    expect(launchIn(lines, "shop-web.log", at("2026-01-01T10:00:03Z"))).toEqual({
      session: "s-1",
      command: "cd web && nohup yarn dev > /tmp/shop-web.log 2>&1 &",
      cwd: "/work/shop",
    });
    expect(launchIn(lines, "shop-web.log", at("2026-01-05T10:00:00Z"))).toBeUndefined();
  });

  it("looks for the task a background command became, or the file it writes to", () => {
    expect(taskOf("/private/tmp/claude-501/-work-shop/0d9a1e2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b/tasks/b6nrubmi8.output")).toEqual({
      session: "0d9a1e2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b",
      task: "b6nrubmi8",
    });
    expect(needleOf("/private/tmp/claude-501/-work-shop/0d9a1e2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b/tasks/b6nrubmi8.output", "node x")).toBe("b6nrubmi8");
    expect(needleOf("/private/tmp/shop-web.log", "node /bin/yarn dev")).toBe("shop-web.log");
    expect(inside("/work/shop/web", "/work/shop")).toBe(true);
    expect(inside("/work/shopfront", "/work/shop")).toBe(false);
  });
});

describe.skipIf(process.platform === "win32")("a process an ended session left running in this checkout", () => {
  it("is found though nothing Odin started is its parent, and is related to the conversation that started it", async () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "odin-orphan-")));
    const starter = spawn("sh", ["-c", `node -e 'setInterval(()=>{},1000)' > /dev/null 2>&1 &`], { cwd: repo, detached: true, stdio: "ignore" });
    starter.unref();
    const posted: { type?: string; lists?: Record<string, { pid: number; orphan?: boolean; session?: string; rerunnable: boolean; icon: string }[]> }[] = [];
    const watch = new ProcessWatch(
      () => new Map(),
      (message) => posted.push(message as never),
      () => undefined,
      undefined,
      undefined,
      () => ({ repo, agents: ["claude"], sessions: { claude: "s-1" } }),
      async () => ({ session: "s-1", command: "node -e 'setInterval(()=>{},1000)'", cwd: repo }),
    );
    let pid: number | undefined;
    try {
      await until(() => {
        void watch.poll();
        const found = [...posted].reverse().find((one) => one.type === "processes")?.lists?.claude?.find((one) => one.orphan && one.session === "s-1");
        pid = found?.pid;
        return Boolean(found?.rerunnable);
      });
      expect(pid).toBeGreaterThan(0);
    } finally {
      watch.stop();
      if (pid) process.kill(pid, "SIGKILL");
    }
  }, 40_000);
});

describe("a process in another checkout nested inside this one", () => {
  it("belongs to that checkout, not to this one", () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "odin-nested-")));
    mkdirSync(join(repo, ".worktrees", "feature", "web"), { recursive: true });
    writeFileSync(join(repo, ".worktrees", "feature", ".git"), "gitdir: elsewhere\n");
    mkdirSync(join(repo, "web"), { recursive: true });
    expect(inOtherCheckout(join(repo, ".worktrees", "feature", "web"), repo)).toBe(true);
    expect(inOtherCheckout(join(repo, "web"), repo)).toBe(false);
    expect(inOtherCheckout(repo, repo)).toBe(false);
  });
});

describe.skipIf(process.platform === "win32")("a process left running that no agent conversation started", () => {
  it("is not shown, however long it has been running in this checkout", async () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "odin-stranger-")));
    const starter = spawn("sh", ["-c", `node -e 'setInterval(()=>{},1000)' > /dev/null 2>&1 & echo $!`], { cwd: repo, detached: true, stdio: ["ignore", "pipe", "ignore"] });
    let pid = 0;
    starter.stdout.on("data", (chunk: Buffer) => (pid = Number(String(chunk).trim())));
    const posted: { type?: string; lists?: Record<string, { pid: number }[]> }[] = [];
    let asked = 0;
    const watch = new ProcessWatch(
      () => new Map(),
      (message) => posted.push(message as never),
      () => undefined,
      undefined,
      undefined,
      () => ({ repo, agents: ["claude"], sessions: { claude: "s-1" } }),
      async () => {
        asked += 1;
        return undefined;
      },
    );
    try {
      await until(() => {
        void watch.poll();
        return asked > 0;
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      await watch.poll();
      const shown = posted.filter((one) => one.type === "processes").flatMap((one) => Object.values(one.lists ?? {}).flat());
      expect(pid).toBeGreaterThan(0);
      expect(shown.some((one) => one.pid === pid)).toBe(false);
    } finally {
      watch.stop();
      if (pid) process.kill(pid, "SIGKILL");
    }
  }, 40_000);
});
