import { execFile } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

export interface Launch {
  session: string;
  command: string;
  cwd?: string;
}

function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: 10_000, maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => resolve(error && !stdout ? "" : stdout));
  });
}

export function folderName(path: string): string {
  return path.replace(/[^a-zA-Z0-9]/g, "-");
}

export function taskOf(stdout: string): { session?: string; task?: string } {
  const match = /\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/tasks\/([\w-]+)\.output$/.exec(stdout);
  return match ? { session: match[1]!, task: match[2]! } : {};
}

export function needleOf(stdout: string | undefined, command: string): string {
  const task = stdout ? taskOf(stdout).task : undefined;
  if (task) return task;
  if (stdout && !stdout.includes("/claude-")) return basename(stdout);
  return command.split(/\s+/).slice(0, 3).join(" ");
}

interface Entry {
  type?: string;
  timestamp?: string;
  sessionId?: string;
  cwd?: string;
  message?: { content?: unknown };
  toolUseResult?: unknown;
}

function bashCalls(entry: Entry): { id: string; command: string }[] {
  const content = entry.message?.content;
  if (!Array.isArray(content)) return [];
  return content
    .filter((part): part is { type: string; id: string; name: string; input: { command?: unknown } } =>
      Boolean(part && typeof part === "object" && (part as { type?: unknown }).type === "tool_use" && (part as { name?: unknown }).name === "Bash"))
    .filter((part) => typeof part.input?.command === "string")
    .map((part) => ({ id: part.id, command: part.input.command as string }));
}

function resultIds(entry: Entry, needle: string): string[] {
  const content = entry.message?.content;
  if (!Array.isArray(content)) return [];
  const said = JSON.stringify(entry.toolUseResult ?? "");
  return content
    .filter((part): part is { type: string; tool_use_id: string } =>
      Boolean(part && typeof part === "object" && (part as { type?: unknown }).type === "tool_result"))
    .filter((part) => said.includes(needle) || JSON.stringify(part).includes(needle))
    .map((part) => part.tool_use_id);
}

export const BEFORE_MS = 120_000;
export const AFTER_MS = 15_000;

function near(entry: Entry, started: number | undefined): boolean {
  if (started === undefined) return true;
  const at = Date.parse(entry.timestamp ?? "");
  return Number.isFinite(at) && at >= started - BEFORE_MS && at <= started + AFTER_MS;
}

function closest<T extends { entry: Entry }>(calls: T[], started: number | undefined): T | undefined {
  if (started === undefined) return calls.at(-1);
  return [...calls].sort(
    (a, b) => Math.abs(Date.parse(a.entry.timestamp ?? "") - started) - Math.abs(Date.parse(b.entry.timestamp ?? "") - started),
  )[0];
}

export function launchIn(lines: readonly string[], needle: string, started?: number): Launch | undefined {
  const entries = lines
    .map((line) => {
      try {
        return JSON.parse(line) as Entry;
      } catch {
        return undefined;
      }
    })
    .filter((entry): entry is Entry => Boolean(entry));
  const calls = entries.flatMap((entry) => bashCalls(entry).map((call) => ({ ...call, entry })));
  const direct = closest(
    calls.filter((call) => call.command.includes(needle) && near(call.entry, started)),
    started,
  );
  const viaResult = direct
    ? undefined
    : entries
        .flatMap((entry) => resultIds(entry, needle))
        .map((id) => calls.find((call) => call.id === id && near(call.entry, started)))
        .find(Boolean);
  const found = direct ?? viaResult;
  if (!found?.entry.sessionId) return undefined;
  return { session: found.entry.sessionId, command: found.command, ...(found.entry.cwd ? { cwd: found.entry.cwd } : {}) };
}

export function callById(lines: readonly string[], id: string, started?: number): Launch | undefined {
  for (const line of lines) {
    let entry: Entry;
    try {
      entry = JSON.parse(line) as Entry;
    } catch {
      continue;
    }
    const call = bashCalls(entry).find((one) => one.id === id);
    if (call && entry.sessionId && near(entry, started)) return { session: entry.sessionId, command: call.command, ...(entry.cwd ? { cwd: entry.cwd } : {}) };
  }
  return undefined;
}

export async function findLaunch(
  repo: string,
  needle: string,
  started: number,
  home = homedir(),
): Promise<Launch | undefined> {
  const since = started - BEFORE_MS;
  const root = join(home, ".claude", "projects");
  const near = folderName(repo);
  let folders: string[] = [];
  try {
    folders = readdirSync(root).filter((name) => near.startsWith(name) || name.startsWith(near));
  } catch {
    return undefined;
  }
  const files = folders.flatMap((folder) => {
    try {
      return readdirSync(join(root, folder))
        .filter((name) => name.endsWith(".jsonl"))
        .map((name) => join(root, folder, name))
        .filter((file) => statSync(file).mtimeMs >= since - 60_000);
    } catch {
      return [];
    }
  });
  if (files.length === 0) return undefined;
  const hits = (await run("grep", ["-lF", needle, ...files])).split("\n").filter(Boolean);
  for (const file of hits) {
    const lines = (await run("grep", ["-F", needle, file])).split("\n").filter(Boolean);
    let launch = launchIn(lines, needle, started);
    if (!launch) {
      const ids = lines.flatMap((line) => {
        try {
          return resultIds(JSON.parse(line) as Entry, needle);
        } catch {
          return [];
        }
      });
      for (const id of ids) {
        launch = callById((await run("grep", ["-F", id, file])).split("\n").filter(Boolean), id, started);
        if (launch) break;
      }
    }
    if (launch) return launch;
  }
  return undefined;
}
