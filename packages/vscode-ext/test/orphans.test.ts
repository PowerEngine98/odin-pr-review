import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { launchIn, needleOf, taskOf } from "../src/launches.js";
import { inside, ProcessWatch } from "../src/processes.js";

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
