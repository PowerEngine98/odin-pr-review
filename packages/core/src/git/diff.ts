import { parseUnifiedDiff, type ParsedFile } from "../diff/parse.js";
import { unquotePath } from "../diff/unquote.js";
import { buildGraph } from "../graph/build.js";
import { annotateTests } from "../graph/tests.js";
import type { ChangeGraph, GraphMeta, PullRequest } from "../model/types.js";
import type { Author } from "../model/types.js";
import { driftOf } from "./drift.js";
import { landedAt } from "./landed.js";
import { enrichMedia } from "./media.js";
import { readPullRequest } from "./pullRequest.js";
import {
  currentBranch,
  git,
  mergeBase,
  repoRoot,
  resolveBaseRef,
  followedBase,
  revParse,
  type GitOptions,
} from "./exec.js";

/**
 * The files git has never been told about, as a patch.
 *
 * `git diff` cannot see them. It compares the index and the tree to a commit,
 * and a file that has never been added is in none of those — so a reading of
 * the working tree showed every edit to an existing file and nothing at all of
 * the new ones. A change is very often mostly new files, and to the reader they
 * are the most changed thing in it: they had just written them.
 *
 * Produced with `--no-index` against nothing, which is exactly the "new file"
 * patch git would emit once they were added, without adding them. Nothing here
 * writes to the repository being read — an `--intent-to-add` would be the
 * shorter way and it puts entries in somebody's index for the privilege of
 * drawing a picture.
 *
 * `--exclude-standard` keeps whatever the repository ignores out of it, so
 * build output and dependencies do not arrive as somebody's change.
 */
async function untracked(req: DiffRequest): Promise<string> {
  const listed = await git(
    ["ls-files", "--others", "--exclude-standard", "-z"],
    req,
  ).catch(() => "");
  const paths = listed.split("\0").filter(Boolean);
  if (paths.length === 0) return "";

  const patches = await Promise.all(
    paths.map((path) =>
      git(
        [
          "diff", "--no-color", "--no-ext-diff", "--no-textconv",
          `--unified=${req.context ?? 3}`,
          "--no-index", "--", "/dev/null", path,
        ],
        req,
      ).catch((error: { stdout?: string }) =>
        // `--no-index` reports a difference by exiting 1, which is every time:
        // that is the answer, not a failure, and the patch is on stdout.
        typeof error?.stdout === "string" ? error.stdout : "",
      ),
    ),
  );

  return patches.join("");
}

export interface DiffRequest extends GitOptions {
  /**
   * A base to fall back on when nothing better is known.
   *
   * Separate from `baseRef` because they mean different things. `baseRef` is
   * somebody asking for a comparison against something particular, and nothing
   * should overrule that. This is a workspace's stored preference, which the
   * pull request's own base beats — a setting left over from an afternoon's
   * debugging otherwise measures every change in that repository against the
   * wrong point for ever.
   */
  fallbackBaseRef?: string;
  /**
   * Branch the PR targets. Treated as a preference: if it does not exist here,
   * the remote's default branch and the usual names are tried before giving up.
   * Omit it to detect the base entirely.
   */
  baseRef?: string;
  /** The branch under review. Defaults to the working tree via `HEAD`. */
  headRef?: string;
  /** Lines of context around each hunk. */
  context?: number;
  /** Rename detection threshold, 0-100. */
  renameThreshold?: number;
  /** Pathspecs to restrict the diff to. */
  pathspecs?: string[];
  /** Record the wall-clock time in `meta.generatedAt`. Off by default so that
   *  the same inputs always serialise to the same bytes. */
  stamp?: boolean;
  /** Ask `gh` for the pull request this branch belongs to. */
  pullRequest?: boolean;
  /**
   * Which pull request this reading is of, when the caller already knows.
   *
   * Asked of the forge by number instead of by ref, and it exists because a
   * change that has finished cannot be named by a ref at all. Its branch is
   * taken away the moment it lands, so what is left to read is the head commit
   * under `refs/pull/<n>/head` — and a bare commit is not a question `gh` can
   * answer, so the lookup fell through to asking about the branch the working
   * tree happened to be on. That always answered, and it answered about a
   * different change: the reader pressed one row and got that row's diff
   * wearing another row's number, title, comments and checks, every time,
   * because the answer never depended on which row was pressed.
   *
   * Only consulted when `pullRequest` asks for the lookup at all. It overrules
   * the ref, since a caller who has the number has it from the forge's own list
   * and a ref is at best a guess at the same thing.
   */
  pullRequestNumber?: number;
  /**
   * Diff the working tree rather than a commit.
   *
   * `HEAD` names a commit, so the ordinary reading of a branch stops at the
   * last thing committed — everything a reviewer has edited but not committed
   * is invisible to it. This compares the base to the files as they are on
   * disk, staged or not, which is the change the person at this keyboard
   * actually has. Only meaningful for the branch this checkout holds; ignored
   * when `headRef` names something else.
   *
   * Untracked files are left out. Git cannot diff a file it has never been
   * told about, and a build directory is not a change to review.
   */
  worktree?: boolean;
  /**
   * Read only what the head gained after this commit.
   *
   * A reviewer who has left their remarks and is shown the whole change again
   * when the author answers has to find the answer themselves, file by file,
   * among everything they already read. This is the commit they read; the diff
   * starts there instead of at the merge base.
   *
   * Only honoured while it is still an ancestor of the head. A branch rebased or
   * force-pushed since has no such point any more — the old commit is not in its
   * history — and a diff from it would be a comparison of two unrelated
   * snapshots, full of the base's own work. The whole change is read instead,
   * and `meta.sinceLost` says so.
   */
  sinceRef?: string;
  knownPull?: PullRequest;
}

/** Raw patch text for a base..head comparison, taken from the merge base. */
export async function readPatch(req: DiffRequest): Promise<{
  patch: string;
  meta: GraphMeta;
}> {
  const headRef = req.headRef ?? "HEAD";

  /*
   * What the change is a change *to*.
   *
   * The forge is asked first when it is going to be asked at all, because it is
   * the only authority on this: a configured base is a preference and a
   * detected one is a guess, and when either disagrees with the pull request
   * the reader almost always meant the pull request. A workspace that still
   * carries `odin.baseRef` from some afternoon's debugging otherwise measures
   * every change against the wrong point for ever — and what that looks like is
   * not an error but other people's merged work appearing inside somebody's
   * branch, which is very hard to read as a misconfiguration.
   *
   * An explicit base still wins. Asking for a comparison against something
   * particular is a thing reviewers do, and the forge's answer is not more
   * correct than the question that was actually asked.
   */
  // Naming only the base leaves git comparing it to the files on disk. Naming
  // both compares two commits, and the working tree does not come into it.
  const dirty = req.worktree === true && (req.headRef === undefined || req.headRef === "HEAD");

  let pull: PullRequest | undefined = req.pullRequest ? undefined : req.knownPull;
  if (req.pullRequest) {
    /*
     * The branch this reading is *of*, not the one the working tree is on.
     *
     * Those were the same thing while opening a change meant checking it out.
     * They are routinely different now: reading a change no longer moves the
     * working tree, so a reviewer sits on their own branch and reads somebody
     * else's. Asking the forge about the checkout meant every such reading was
     * labelled with the pull request of whatever the reader happened to have
     * out — a graph built from one branch, wearing another's number and title,
     * in the tab strip and in the bar across the top.
     *
     * Nothing about it looks like a bug. Both halves are real, and the only way
     * to catch it is to notice that the branch named in the bar is not the
     * branch the files came from.
     *
     * The number comes before either of them, because a ref only names a change
     * while there is a change being worked on. A reading of finished work has
     * no name of that kind — the branch was taken away when it landed and what
     * is left is a commit — so the fallback below was reached on every such
     * reading, and the branch it asked about was the reader's own. That is the
     * same wrong label as before, arriving by the route that was left open when
     * it was fixed. Where the caller knows the number, nothing else is guessed.
     */
    const branch = pullBranch(req.headRef);
    pull =
      req.pullRequestNumber !== undefined
        ? await readPullRequest(String(req.pullRequestNumber), req)
        : branch
          ? await readPullRequest(branch, req)
          : await readPullRequest((await currentBranch(req)) ?? headRef, req);
    /*
     * A number remembered for the working tree, which has since moved on.
     *
     * A live reading is of whatever the checkout holds, and the number it was
     * opened with is the branch it held then. Switch branch and reload, and the
     * number still named the old change: its title and base over the new
     * branch's files. The checkout's own branch is the better witness.
     */
    if (dirty && req.pullRequestNumber !== undefined && pull?.headRefName) {
      const here = await currentBranch(req);
      if (here && here !== pull.headRefName) pull = await readPullRequest(here, req);
    }
  }
  const wanted =
    req.baseRef && pull?.baseRefName
      ? await followedBase(req.baseRef, pull.baseRefName, req)
      : req.baseRef ??
        (pull?.baseRefName ? pull.baseRefName : undefined) ??
        req.fallbackBaseRef;

  /*
   * And which copy of it.
   *
   * A pull request is the forge's, so it is measured against the forge's copy
   * of the base — that is what it will actually be merged into, whatever this
   * machine has or has not fetched. Two reviewers on the same change should see
   * the same files, and under the old rule they saw different ones depending on
   * when each of them last pulled.
   *
   * Everything else is the reader's own. A working tree compared against a
   * branch they have not got is measured against something they cannot see, and
   * commits sitting unpushed on their base are part of what their branch was
   * cut from rather than part of the change. Their copy is preferred there —
   * but only while it is current, because a base from before other people's
   * work landed puts all of that work inside their change, which is the
   * complaint this whole distinction exists to answer.
   */
  // The configured name may not exist here: worktrees and fresh clones often
  // carry only `origin/main`, and plenty of repositories still use `master`.
  const drift = dirty ? await driftOf(pull, req) : undefined;
  const reading = dirty && !drift;
  const tip = drift ? drift.read : headRef;
  const baseRef = await resolveBaseRef(
    wanted,
    req,
    !reading && pull ? "forge" : "local",
  );
  const merged = await mergeBase(baseRef, tip, req);
  const since = req.sinceRef
    ? await sinceCommit(req.sinceRef, merged, tip, req)
    : undefined;

  /*
   * A change that has already landed, measured from where it landed.
   *
   * The fork point is the right place to measure an open change from and the
   * wrong one the moment it is merged — the whole argument is in `landed.ts`.
   * Only taken when this checkout actually has the commit: the forge names it,
   * and a repository that has not fetched since the merge would otherwise be
   * handed a revision it cannot resolve, several layers below anything that
   * knows which change is being read.
   */
  const landed = landedAt({
    live: reading,
    ...(pull?.state ? { state: pull.state } : {}),
    ...(pull?.mergeCommit ? { mergeCommit: pull.mergeCommit } : {}),
  });
  const here =
    landed && (await revParse(`${landed}^{commit}`, req).catch(() => ""))
      ? landed
      : undefined;

  // What the reader asked for beats what was worked out for them: "since my
  // last review" is a question about a point they named.
  const base = since ?? here ?? merged;

  const args = [
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    `--find-renames=${req.renameThreshold ?? 50}%`,
    `--unified=${req.context ?? 3}`,
    "--patch",
    base,
    ...(reading ? [] : [tip]),
  ];
  if (req.pathspecs?.length) args.push("--", ...req.pathspecs);

  const patch = (await git(args, req)) + (reading ? await untracked(req) : "");

  // `HEAD` names a commit, not a change. Everything downstream reads headRef as
  // the answer to "which review is this" — the window title, the file a
  // rendered page is written to, the key the viewed marks are stored under —
  // and every branch answering "HEAD" makes all three collide.
  const headName =
    headRef === "HEAD" ? (await currentBranch(req)) ?? headRef : headRef;

  const meta: GraphMeta = {
    repo: await repoRoot(req),
    baseRef,
    headRef: headName,
    baseSha: await revParse(baseRef, req),
    headSha: await revParse(tip, req),
    mergeBase: base,
    generator: "odin-pr-review/0.1.0",
  };
  if (dirty) meta.worktree = true;
  if (drift) meta.drift = drift;
  if (since) meta.since = since;
  else if (req.sinceRef) meta.sinceLost = req.sinceRef;
  if (req.stamp) meta.generatedAt = new Date().toISOString();

  const authors = await readAuthors(base, tip, req);
  if (authors.length > 0) meta.authors = authors;

  if (pull) meta.pullRequest = pull;

  return { patch, meta };
}

/**
 * The commit a "since" reading starts from, or nothing when there is none.
 *
 * Fetched when it is missing: the review was very likely left on a commit this
 * machine never had, because the reader looked at it on the forge. The forge
 * still serves a commit by its sha while any pull request refers to it.
 *
 * Refused unless it lies between the merge base and the head. Outside that
 * range it is not a point in this change's history — the branch was rewritten
 * under it — and starting a diff there would show the base's work as the
 * author's.
 */
async function sinceCommit(
  ref: string,
  merged: string,
  headRef: string,
  req: GitOptions,
): Promise<string | undefined> {
  let sha = await revParse(`${ref}^{commit}`, req).catch(() => undefined);
  if (!sha && /^[0-9a-f]{40}$/i.test(ref)) {
    await git(["fetch", "--quiet", "--no-tags", "origin", ref], req).catch(() => "");
    sha = await revParse(`${ref}^{commit}`, req).catch(() => undefined);
  }
  if (!sha) return undefined;

  const ancestor = (a: string, b: string) =>
    git(["merge-base", "--is-ancestor", a, b], req).then(
      () => true,
      () => false,
    );
  if (!(await ancestor(sha, headRef))) return undefined;
  if (!(await ancestor(merged, sha))) return undefined;
  return sha;
}

/**
 * Which files moved after a commit, without reading the change itself.
 *
 * For marking, not drawing: a reading of the whole change can say which of its
 * files the author touched after the reader's review, or which the reader has
 * edited and not committed, and that needs names rather than a patch. With no
 * `headRef` the far end is the files on disk, untracked ones included — the
 * new file nobody has added yet is the most uncommitted thing there is.
 *
 * Empty when the commit is not in the head's history: there is no "after" to
 * speak of on a branch rewritten past it.
 */
export async function pathsChangedSince(
  sinceRef: string,
  headRef: string | undefined,
  options: GitOptions,
): Promise<string[]> {
  const merged = await revParse(`${sinceRef}^{commit}`, options).catch(() => undefined);
  if (!merged) return [];
  const since = await sinceCommit(sinceRef, merged, headRef ?? "HEAD", options);
  if (!since) return [];

  const listed = await git(
    ["diff", "--name-only", "-z", "--no-renames", since, ...(headRef ? [headRef] : [])],
    options,
  ).catch(() => "");
  const paths = listed.split("\0").filter(Boolean);
  if (!headRef) {
    const untracked = await git(
      ["ls-files", "--others", "--exclude-standard", "-z"],
      options,
    ).catch(() => "");
    paths.push(...untracked.split("\0").filter(Boolean));
  }
  return [...new Set(paths)].sort();
}

/** Which lines of one file moved after a commit, as the head numbers them. */
export interface LinesMoved {
  /** Runs of head lines added or rewritten, first and last inclusive. */
  changed: [number, number][];
  /**
   * Head lines that something was removed straight after. Zero means before
   * the first line. A deleted line has no number on the head side, so the
   * place it used to be is the only thing left to point at.
   */
  gone: number[];
}

/**
 * Stands in for "to the end of the file" on a file that is new in its
 * entirety — one git has never been told about has no hunks to count.
 */
const WHOLE_FILE = 1_000_000_000;

/**
 * The lines behind the orange dot: which of a file's lines moved after a
 * commit, for every file that moved at all.
 *
 * Read from a patch with no context, where every hunk header is exactly the
 * run it changed: `@@ -a,b +c,d @@` is `d` head lines from `c`, or with `d` of
 * nought, a removal just after head line `c`. With no `headRef` the far end is
 * the files on disk, and a file git has never been told about is all new.
 */
export async function linesChangedSince(
  sinceRef: string,
  headRef: string | undefined,
  options: GitOptions,
): Promise<Record<string, LinesMoved>> {
  const found = await revParse(`${sinceRef}^{commit}`, options).catch(() => undefined);
  if (!found) return {};
  const since = await sinceCommit(sinceRef, found, headRef ?? "HEAD", options);
  if (!since) return {};

  const patch = await git(
    [
      "-c", "core.quotePath=false",
      "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames",
      "--unified=0", since, ...(headRef ? [headRef] : []),
    ],
    options,
  ).catch(() => "");
  const moved = hunksIn(patch);

  if (!headRef) {
    const untracked = await git(
      ["ls-files", "--others", "--exclude-standard", "-z"],
      options,
    ).catch(() => "");
    for (const path of untracked.split("\0").filter(Boolean)) {
      moved[path] = { changed: [[1, WHOLE_FILE]], gone: [] };
    }
  }
  return moved;
}

/**
 * The runs a zero-context patch changed, by the file's head path.
 *
 * Exported so the arithmetic can be tested on text rather than on a
 * repository: hunk headers are the whole of it, and a file deleted outright
 * has no head lines to mark.
 */
export function hunksIn(patch: string): Record<string, LinesMoved> {
  const moved: Record<string, LinesMoved> = {};
  let current: LinesMoved | undefined;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+++ ")) {
      const target = line.slice(4).trim();
      if (target === "/dev/null") {
        current = undefined;
        continue;
      }
      const path = unquotePath(target).replace(/^b\//, "");
      current = moved[path] ??= { changed: [], gone: [] };
      continue;
    }
    if (!current || !line.startsWith("@@")) continue;
    const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!header) continue;
    const start = Number(header[1]);
    const count = header[2] === undefined ? 1 : Number(header[2]);
    if (count === 0) current.gone.push(start);
    else current.changed.push([start, start + count - 1]);
  }
  for (const [path, lines] of Object.entries(moved)) {
    if (lines.changed.length === 0 && lines.gone.length === 0) delete moved[path];
  }
  return moved;
}

/**
 * The branch a ref names, as the forge would know it.
 *
 * A reading of the forge's copy asks for `origin/feature/x`, and `gh` knows
 * nothing about this machine's remotes — it wants `feature/x`. Undefined when
 * the ref does not name a branch at all: `HEAD` and a bare sha are questions
 * about this checkout, and the answer to those is the branch it is on.
 */
function pullBranch(ref: string | undefined): string | undefined {
  if (!ref || ref === "HEAD") return undefined;
  // A commit, not a branch. Asking the forge about one gets an answer about
  // whatever branch happens to contain it, which is not what was asked.
  if (/^[0-9a-f]{7,40}$/i.test(ref)) return undefined;

  const full = ref.startsWith("refs/remotes/")
    ? ref.slice("refs/remotes/".length)
    : ref.startsWith("refs/heads/")
      ? ref.slice("refs/heads/".length)
      : ref;

  /*
   * The remote's name, dropped when it is one.
   *
   * Only for the remotes anybody actually has: stripping the first segment of
   * every ref would turn the branch `feat/lab-135` into `lab-135`, which the
   * forge has never heard of — so a reading of a local branch with a slash in
   * its name would quietly lose its pull request instead of gaining one.
   */
  const at = full.indexOf("/");
  if (at > 0 && REMOTES.has(full.slice(0, at))) return full.slice(at + 1);
  return full;
}

/**
 * Remote names common enough to recognise without asking git.
 *
 * Asking would be a subprocess on every diff read to settle a question that is
 * `origin` in overwhelmingly the most cases, and getting it wrong costs a
 * title rather than a wrong graph.
 */
const REMOTES = new Set(["origin", "upstream", "fork"]);

/** Convenience: repo + refs in, change graph (without edges) out. */
export async function graphFromRepo(req: DiffRequest): Promise<ChangeGraph> {
  const { patch, meta } = await readPatch(req);
  const files: ParsedFile[] = parseUnifiedDiff(patch);
  const graph = annotateTests(buildGraph(files, { meta }));

  /*
   * The pictures and recordings, read here rather than by each caller after.
   *
   * Every caller needs them before it does anything else with the graph, and
   * for two different reasons that both bite. An image card is sized from its
   * picture's proportions, so a layout taken first is a layout of cards that do
   * not yet know they are pictures. And a live reading decides whether a
   * rebuild is worth redrawing by comparing two graphs — if only one of them
   * has been through this, every rebuild looks like a change, and if neither
   * has, a redrawn image looks like no change at all. It was the second of
   * those: the new image was read correctly and discarded as not news.
   *
   * A change with no pictures pays nothing; the filter is the file's extension
   * and stops before any git runs.
   */
  await enrichMedia(graph, req);
  return graph;
}

/**
 * Who wrote the commits between the merge base and the head.
 *
 * Counted rather than merely listed: on a branch several people touched, the
 * split matters more than the roll call, and a reviewer reads "mostly one
 * person, one drive-by commit" differently from "three people interleaved".
 * Ordered by count then name so the same range always reports the same way.
 */
export async function readAuthors(
  base: string,
  headRef: string,
  options: GitOptions,
): Promise<Author[]> {
  let output: string;
  try {
    output = await git(["log", "--format=%aN", `${base}..${headRef}`], options);
  } catch {
    return [];
  }

  const counts = new Map<string, number>();
  for (const line of output.split("\n")) {
    const name = line.trim();
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  }

  return [...counts.entries()]
    .map(([name, commits]) => ({ name, commits }))
    .sort((a, b) => b.commits - a.commits || (a.name < b.name ? -1 : 1));
}
