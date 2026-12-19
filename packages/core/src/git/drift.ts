import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";

import type { Drift, DriftReason, PullRequest } from "../model/types.js";
import { git, revParse, type GitOptions } from "./exec.js";

const OPERATIONS: readonly (readonly [string, DriftReason])[] = [
  ["MERGE_HEAD", "merge"],
  ["rebase-merge", "rebase"],
  ["rebase-apply", "rebase"],
  ["CHERRY_PICK_HEAD", "cherry-pick"],
  ["REVERT_HEAD", "revert"],
];

export interface Apart {
  ahead: number;
  behind: number;
}

export type Source = "disk" | "head" | "pushed";

export function sourceOf(
  operation: DriftReason | undefined,
  apart: Apart | undefined,
): { source: Source; reason?: DriftReason } {
  if (apart && apart.behind > 0) {
    return { source: "pushed", reason: apart.ahead > 0 ? "diverged" : "behind" };
  }
  if (operation) return { source: "head", reason: operation };
  return { source: "disk" };
}

export async function operationInProgress(
  options: GitOptions,
): Promise<DriftReason | undefined> {
  const out = await git(
    ["rev-parse", ...OPERATIONS.flatMap(([marker]) => ["--git-path", marker])],
    options,
  ).catch(() => "");
  const paths = out.split("\n").map((line) => line.trim());
  for (const [index, [, reason]] of OPERATIONS.entries()) {
    const path = paths[index];
    if (!path) continue;
    if (existsSync(isAbsolute(path) ? path : join(options.cwd, path))) return reason;
  }
  return undefined;
}

export async function apart(
  local: string,
  pushed: string,
  options: GitOptions,
): Promise<Apart | undefined> {
  const out = await git(
    ["rev-list", "--left-right", "--count", `${pushed}...${local}`],
    options,
  ).catch(() => "");
  const [behind, ahead] = out.trim().split(/\s+/).map(Number);
  if (!Number.isFinite(behind) || !Number.isFinite(ahead)) return undefined;
  return { ahead: ahead!, behind: behind! };
}

async function present(sha: string, options: GitOptions): Promise<boolean> {
  return Boolean(await revParse(`${sha}^{commit}`, options).catch(() => ""));
}

export async function pushedCommit(
  pull: PullRequest,
  options: GitOptions,
): Promise<string | undefined> {
  const sha = pull.headSha;
  if (!sha) return undefined;
  if (await present(sha, options)) return sha;
  await git(["fetch", "--quiet", "--no-tags", "origin", sha], options).catch(() => "");
  if (await present(sha, options)) return sha;
  await git(
    ["fetch", "--quiet", "--no-tags", "origin", `pull/${pull.number}/head`],
    options,
  ).catch(() => "");
  return (await present(sha, options)) ? sha : undefined;
}

export async function driftOf(
  pull: PullRequest | undefined,
  options: GitOptions,
): Promise<Drift | undefined> {
  const local = await revParse("HEAD", options).catch(() => "");
  if (!local) return undefined;
  const open = pull !== undefined && (pull.state === undefined || pull.state === "OPEN");
  const [operation, pushed] = await Promise.all([
    operationInProgress(options),
    open ? pushedCommit(pull, options) : Promise.resolve(undefined),
  ]);
  const gap = pushed && pushed !== local ? await apart(local, pushed, options) : undefined;
  const { source, reason } = sourceOf(operation, gap);
  if (source === "disk" || !reason) return undefined;
  return {
    reason,
    local,
    read: source === "pushed" && pushed ? pushed : local,
    ...(gap ? gap : {}),
  };
}
