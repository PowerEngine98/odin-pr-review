import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { sourceOf } from "../src/git/drift.js";
import { readPatch } from "../src/git/diff.js";

describe("sourceOf", () => {
  it("reads the disk when nothing is off", () => {
    expect(sourceOf(undefined, undefined)).toEqual({ source: "disk" });
    expect(sourceOf(undefined, { ahead: 2, behind: 0 })).toEqual({ source: "disk" });
  });

  it("reads the pushed head when the branch split or fell behind", () => {
    expect(sourceOf(undefined, { ahead: 3, behind: 1 })).toEqual({ source: "pushed", reason: "diverged" });
    expect(sourceOf(undefined, { ahead: 0, behind: 4 })).toEqual({ source: "pushed", reason: "behind" });
    expect(sourceOf("merge", { ahead: 1, behind: 1 })).toEqual({ source: "pushed", reason: "diverged" });
  });

  it("reads the last commit while an operation is half done", () => {
    expect(sourceOf("merge", undefined)).toEqual({ source: "head", reason: "merge" });
    expect(sourceOf("rebase", { ahead: 1, behind: 0 })).toEqual({ source: "head", reason: "rebase" });
  });
});

describe("a live reading of a checkout that cannot stand for the change", () => {
  let bin: string;
  let repo: string;
  let path: string | undefined;

  const run = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: repo,
      stdio: "pipe",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@t",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@t",
      },
    })
      .toString()
      .trim();

  const commit = (file: string, text = `${file}\n`) => {
    writeFileSync(join(repo, file), text);
    run("add", "-A");
    run("commit", "--quiet", "-m", file);
    return run("rev-parse", "HEAD");
  };

  const forge = (head: string | null) => {
    writeFileSync(
      join(bin, "gh"),
      head === null
        ? "#!/bin/sh\nexit 1\n"
        : "#!/bin/sh\n" +
            `echo '{"number":7,"title":"t","url":"u","state":"OPEN","isDraft":false,` +
            `"baseRefName":"main","headRefName":"feature","headRefOid":"${head}",` +
            '"mergeCommit":null,"reviewDecision":null,"reviewRequests":[],"latestReviews":[]}\'\n',
    );
    chmodSync(join(bin, "gh"), 0o755);
  };

  const live = () =>
    readPatch({ cwd: repo, baseRef: "main", worktree: true, pullRequest: true, pullRequestNumber: 7 });

  const files = (patch: string) =>
    [...patch.matchAll(/^diff --git a\/(\S+)/gm)].map((match) => match[1]).sort();

  beforeEach(() => {
    bin = mkdtempSync(join(tmpdir(), "odin-drift-bin-"));
    repo = mkdtempSync(join(tmpdir(), "odin-drift-repo-"));
    execFileSync("git", ["init", "--quiet", "-b", "main", repo]);
    commit("Main.kt");
    run("checkout", "--quiet", "-b", "feature");
    path = process.env.PATH;
    process.env.PATH = `${bin}:${path ?? ""}`;
  });

  afterEach(() => {
    process.env.PATH = path;
    rmSync(bin, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  });

  it("reads the pushed head when the local branch was rewritten under it", async () => {
    commit("Order.kt");
    commit("Stale.kt");
    run("checkout", "--quiet", "-b", "pushed", "main");
    const pushed = commit("Order.kt", "rewritten\n");
    run("checkout", "--quiet", "feature");
    writeFileSync(join(repo, "Edit.kt"), "edit\n");
    forge(pushed);

    const { patch, meta } = await live();

    expect(files(patch)).toEqual(["Order.kt"]);
    expect(patch).toContain("+rewritten");
    expect(meta.drift).toMatchObject({ reason: "diverged", read: pushed, ahead: 2, behind: 1 });
    expect(meta.headSha).toBe(pushed);
    expect(meta.worktree).toBe(true);
    expect(meta.headRef).toBe("feature");
  });

  it("reads the pushed head when the local branch is behind it", async () => {
    commit("Order.kt");
    run("checkout", "--quiet", "-b", "pushed");
    const pushed = commit("Total.kt");
    run("checkout", "--quiet", "feature");
    forge(pushed);

    const { patch, meta } = await live();

    expect(files(patch)).toEqual(["Order.kt", "Total.kt"]);
    expect(meta.drift).toMatchObject({ reason: "behind", read: pushed, ahead: 0, behind: 1 });
  });

  it("keeps reading the disk when the local branch is only ahead", async () => {
    const pushed = commit("Order.kt");
    commit("Total.kt");
    writeFileSync(join(repo, "Edit.kt"), "edit\n");
    forge(pushed);

    const { patch, meta } = await live();

    expect(files(patch)).toEqual(["Edit.kt", "Order.kt", "Total.kt"]);
    expect(meta.drift).toBeUndefined();
  });

  it("reads the last commit while a merge is half done", async () => {
    const head = commit("Order.kt");
    run("checkout", "--quiet", "-b", "other", "main");
    commit("Other.kt");
    commit("Main.kt", "moved on\n");
    run("checkout", "--quiet", "feature");
    run("merge", "--quiet", "--no-commit", "--no-ff", "other");
    forge(head);

    const { patch, meta } = await live();

    expect(files(patch)).toEqual(["Order.kt"]);
    expect(meta.drift).toMatchObject({ reason: "merge", read: head, local: head });
    expect(meta.headSha).toBe(head);
  });

  it("reads the last commit during a merge even when the forge does not answer", async () => {
    const head = commit("Order.kt");
    run("checkout", "--quiet", "-b", "other", "main");
    commit("Other.kt");
    run("checkout", "--quiet", "feature");
    run("merge", "--quiet", "--no-commit", "--no-ff", "other");
    forge(null);

    const { patch, meta } = await live();

    expect(files(patch)).toEqual(["Order.kt"]);
    expect(meta.drift).toMatchObject({ reason: "merge", read: head });
  });

  it("carries the forge's head forward on rebuilds that do not ask it again", async () => {
    commit("Order.kt");
    run("checkout", "--quiet", "-b", "pushed", "main");
    const pushed = commit("Total.kt");
    run("checkout", "--quiet", "feature");
    forge(null);

    const { patch, meta } = await readPatch({
      cwd: repo,
      baseRef: "main",
      worktree: true,
      knownPull: { number: 7, title: "t", url: "u", state: "OPEN", headSha: pushed },
    });

    expect(files(patch)).toEqual(["Total.kt"]);
    expect(meta.drift?.reason).toBe("diverged");
  });
});
