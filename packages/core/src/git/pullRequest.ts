import { execFile } from "node:child_process";

import type { Reviewer, PullRequest, PullRequestSummary } from "../model/types.js";
import type { GitOptions } from "./exec.js";
import { findPulls } from "./pullSearch.js";

/**
 * The pull request a branch belongs to, if the forge knows of one.
 *
 * Asked of the `gh` command line rather than of an API directly, so it inherits
 * whatever authentication the reviewer already has and needs no configuration
 * of its own. Everything about this is best-effort: `gh` may be absent, logged
 * out, pointed at a host that has no such branch, or simply slow. A review of
 * the diff is perfectly useful without a title, so any of those is treated as
 * "no pull request" rather than as an error worth interrupting for.
 */
export async function readPullRequest(
  branch: string,
  options: GitOptions & { timeoutMs?: number },
): Promise<PullRequest | undefined> {
  const json = await run(
    [
      "pr", "view", branch,
      "--json",
      "number,title,url,isDraft,state,baseRefName,headRefName,headRefOid,mergeCommit,reviewDecision,reviewRequests,latestReviews",
    ],
    options,
  );
  if (!json) return undefined;

  try {
    const parsed = JSON.parse(json) as Partial<PullRequest> & {
      isDraft?: boolean;
      state?: string;
      baseRefName?: string;
      headRefName?: string;
      headRefOid?: string;
      mergeCommit?: { oid?: string } | null;
      reviewDecision?: string | null;
      reviewRequests?: { login?: string; name?: string; slug?: string }[];
      latestReviews?: {
        state?: string;
        author?: { login?: string; url?: string };
      }[];
    };
    if (
      typeof parsed.number !== "number" ||
      typeof parsed.title !== "string" ||
      typeof parsed.url !== "string"
    ) {
      return undefined;
    }

    const pull: PullRequest = {
      number: parsed.number,
      title: parsed.title,
      url: parsed.url,
    };
    if (parsed.isDraft === true) pull.draft = true;
    if (parsed.state) pull.state = parsed.state;
    if (parsed.baseRefName) pull.baseRefName = parsed.baseRefName;
    if (parsed.headRefName) pull.headRefName = parsed.headRefName;
    if (parsed.headRefOid) pull.headSha = parsed.headRefOid;
    // Null for anything not merged, and an object with the sha in it once it
    // is. See `landed.ts` for what a reading of the working tree does with it.
    if (typeof parsed.mergeCommit?.oid === "string" && parsed.mergeCommit.oid) {
      pull.mergeCommit = parsed.mergeCommit.oid;
    }
    if (parsed.reviewDecision) pull.reviewDecision = parsed.reviewDecision;

    const reviewers = readReviewers(parsed.reviewRequests, parsed.latestReviews);
    if (reviewers.length > 0) pull.reviewers = reviewers;
    return pull;
  } catch {
    return undefined;
  }
}

/**
 * Who is on the review, and what they have said.
 *
 * Two lists from the forge and one answer: the reviews people have left, and
 * the requests nobody has answered yet. Somebody who has already spoken is not
 * also waiting, so a request is only carried through when it has no review
 * against it. Faces come from the avatar service by login, which needs no
 * second call and no token.
 */
function readReviewers(
  requests: { login?: string; name?: string; slug?: string }[] | undefined,
  reviews: { state?: string; author?: { login?: string; url?: string } }[] | undefined,
): Reviewer[] {
  const out: Reviewer[] = [];
  const seen = new Set<string>();

  for (const review of reviews ?? []) {
    const login = review.author?.login;
    if (!login || seen.has(login)) continue;
    seen.add(login);
    out.push({
      login,
      state: review.state ?? "COMMENTED",
      url: review.author?.url ?? `https://github.com/${login}`,
      avatarUrl: `https://github.com/${login}.png?size=64`,
    });
  }

  for (const request of requests ?? []) {
    // A team request has a slug where a person has a login, and no face.
    const login = request.login ?? request.slug ?? request.name;
    if (!login || seen.has(login)) continue;
    seen.add(login);

    const reviewer: Reviewer = {
      login,
      state: "PENDING",
      url: request.login
        ? `https://github.com/${request.login}`
        : `https://github.com/orgs/${login}/teams`,
    };
    if (request.login) reviewer.avatarUrl = `https://github.com/${request.login}.png?size=64`;
    else reviewer.team = true;
    out.push(reviewer);
  }

  return out;
}

/**
 * Places a command line tool is installed that a windowed application will not
 * find on its own.
 *
 * An editor launched from the dock inherits a bare PATH, not the one a login
 * shell builds, so anything installed by Homebrew or asdf is invisible to it.
 * Without this the pull request lookup fails silently in the editor while
 * working perfectly from a terminal, which is a maddening thing to debug.
 */
const EXTRA_PATH = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/opt/local/bin",
  `${process.env.HOME ?? ""}/.local/bin`,
];

/** The environment to run the forge client in, with those places added. */
export function forgeEnv(): NodeJS.ProcessEnv {
  const parts = (process.env.PATH ?? "").split(":").filter(Boolean);
  for (const dir of EXTRA_PATH) {
    if (dir && !parts.includes(dir)) parts.push(dir);
  }
  return { ...process.env, PATH: parts.join(":") };
}

/**
 * Runs a `gh` command and hands back its output, or nothing.
 *
 * Shared with the other readers here so they all fail the same way: `gh` may
 * be missing, signed out, pointed at a host with no such branch, or slow, and
 * none of those is worth interrupting a review for.
 */
export function run(
  args: string[],
  options: GitOptions & { timeoutMs?: number },
): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(
      "gh",
      args,
      {
        cwd: options.cwd,
        env: forgeEnv(),
        // Bounded so that a slow or hanging forge cannot hold up a review that
        // does not depend on it.
        timeout: options.timeoutMs ?? 4000,
        encoding: "utf8",
      },
      (error, stdout) => resolve(error ? undefined : stdout),
    );
  });
}

/** Which pull requests to ask the forge for. */
export type PullRequestState = "open" | "merged" | "closed" | "all";

/**
 * The pull requests on this repository, most recently active first.
 *
 * Activity is what a reviewer is actually looking for: the branch somebody
 * pushed to an hour ago is the one waiting on them, and the one that has not
 * moved in a fortnight is not. Within the same hour the order falls back to
 * creation, so a burst of comments across several pull requests does not
 * reshuffle them under the reader between one refresh and the next.
 */
export async function listPullRequests(
  options: GitOptions & {
    timeoutMs?: number;
    limit?: number;
    state?: PullRequestState;
    author?: string;
    search?: string;
    light?: boolean;
  },
): Promise<PullRequestSummary[] | undefined> {
  const { author, search, ...rest } = options;
  return findPulls(
    { state: options.state ?? "open", author: author ?? "", search: search ?? "" },
    {
      search: (query) => listOnce({ ...rest, state: "all", query }),
      recent: (limit) => listOnce({ ...rest, limit: options.limit ?? limit }),
      byAuthor: (login) => pullsBy(login, options.state ?? "open", rest),
      loginOf: (pull) => pull.author,
    },
  );
}

async function listOnce(
  options: GitOptions & {
    timeoutMs?: number;
    limit?: number;
    /**
     * Which pull requests to ask for. Open by default, since that is what a
     * reviewer is here to do; a change that has already landed is read for a
     * different reason — to see how something came to be the way it is.
     */
    state?: PullRequestState;
    query?: string;
    light?: boolean;
    base?: string;
    head?: string;
  },
): Promise<PullRequestSummary[] | undefined> {
  const json = await run(
    [
      "pr", "list",
      "--state", options.state ?? "open",
      ...(options.query ? ["--search", options.query] : []),
      ...(options.base ? ["--base", options.base] : []),
      ...(options.head ? ["--head", options.head] : []),
      "--limit", String(options.limit ?? 50),
      "--json",
      "number,title,url,headRefName,headRefOid,isDraft,author,createdAt,updatedAt," +
        (options.light ? "" : "reviewDecision,") +
        "reviewRequests,state,mergedAt,closedAt,baseRefName,mergeCommit",
    ],
    {
      ...options,
      // A list of fifty with every field the row needs takes a couple of
      // seconds against a busy repository, and longer when the token has to be
      // refreshed first. The old four-second ceiling turned a slow answer into
      // "there are none", which is a different and much worse statement.
      timeoutMs: options.timeoutMs ?? 20_000,
    },
  );
  // Nothing came back at all: no `gh`, not signed in, or it gave up. That is
  // not the same as an empty answer, and the difference is worth carrying.
  return parseList(json);
}

export function parseList(json: string | undefined): PullRequestSummary[] | undefined {
  if (!json) return undefined;

  try {
    const parsed = JSON.parse(json) as {
      number: number;
      title: string;
      url: string;
      headRefName: string;
      headRefOid?: string;
      isDraft: boolean;
      author?: { login?: string };
      createdAt: string;
      updatedAt?: string;
      reviewDecision?: string | null;
      reviewRequests?: { login?: string; slug?: string; name?: string }[];
      state?: string;
      mergedAt?: string | null;
      closedAt?: string | null;
      baseRefName?: string;
      mergeCommit?: { oid?: string } | null;
    }[];

    return parsed
      .map((pr) => {
        const summary: PullRequestSummary = {
          number: pr.number,
          title: pr.title,
          url: pr.url,
          branch: pr.headRefName,
          draft: pr.isDraft === true,
          author: pr.author?.login ?? "",
          createdAt: pr.createdAt,
        };
        // The commit the branch is on, so a reader can be told when it has
        // moved since they last looked at it.
        if (pr.headRefOid) summary.headSha = pr.headRefOid;
        // `pr list` does not carry a picture, and the forge serves one at a
        // predictable address. Whoever draws it has to inline it anyway.
        if (pr.author?.login) {
          summary.avatarUrl = `https://github.com/${pr.author.login}.png`;
        }
        if (pr.updatedAt) summary.updatedAt = pr.updatedAt;
        // Who the forge is waiting on. A reviewer's own list starts here.
        const asked = (pr.reviewRequests ?? [])
          .map((who) => who.login ?? who.slug ?? who.name ?? "")
          .filter(Boolean);
        if (asked.length > 0) summary.requestedFrom = asked;
        if (pr.reviewDecision) summary.reviewDecision = pr.reviewDecision;

        // How it ended, and what is left of it to read. A merged change no
        // longer has its branch — the merge commit is the only thing that
        // still points at what it did.
        const state = String(pr.state ?? "OPEN").toUpperCase();
        summary.state =
          state === "MERGED" ? "merged" : state === "CLOSED" ? "closed" : "open";
        if (pr.mergedAt) summary.mergedAt = pr.mergedAt;
        if (pr.closedAt) summary.closedAt = pr.closedAt;
        if (pr.baseRefName) summary.baseRef = pr.baseRefName;
        if (pr.mergeCommit?.oid) summary.mergeCommit = pr.mergeCommit.oid;
        return summary;
      })
      .sort(byActivity);
  } catch {
    return undefined;
  }
}

/**
 * Most recently active first, with creation as the tie-break.
 *
 * "Same hour" rather than "same instant": two pull requests touched minutes
 * apart are, to a reader scanning the list, equally recent, and letting a
 * comment on one of them jump it above the other every few minutes makes the
 * list impossible to learn. The hour is coarse enough to hold still and fine
 * enough to keep today above yesterday.
 */
export function byActivity(
  a: PullRequestSummary,
  b: PullRequestSummary,
): number {
  const hourA = hourOf(a.updatedAt ?? a.createdAt);
  const hourB = hourOf(b.updatedAt ?? b.createdAt);
  if (hourA !== hourB) return hourA < hourB ? 1 : -1;
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return a.number - b.number;
}

/** An ISO timestamp cut back to the hour, which is all the order uses. */
function hourOf(stamp: string): string {
  return stamp.slice(0, 13);
}

/** How a pull request stands against being merged. */
export interface MergeStatus {
  /** `MERGEABLE`, `CONFLICTING`, or `UNKNOWN` while the forge works it out. */
  mergeable: string;
  /**
   * Why it cannot be merged, in the forge's own words: `CLEAN`, `BLOCKED`
   * (waiting on approvals or checks), `BEHIND` (the base has moved on),
   * `DIRTY` (conflicts), `UNSTABLE` (checks failing but not required).
   */
  state: string;
  /**
   * Whether this account could merge it anyway.
   *
   * Administrators and maintainers can override a blocked merge. Offering that
   * to somebody who cannot is a button that fails with a permissions error
   * after they have already decided to press it.
   */
  canBypass: boolean;
  /**
   * The ways this repository allows a change to be put onto the base.
   *
   * Repositories turn these off: plenty allow only a squash, and offering a
   * rebase there is a button that fails after it has been pressed. Empty means
   * nothing could be read, and the caller falls back to the one the forge
   * itself defaults to.
   */
  methods: MergeMethod[];
}

/**
 * What the forge would say if asked to merge this now.
 *
 * Two questions rather than one: the pull request's own standing, and what this
 * account is allowed to do about it. They come from different places — the
 * second is a property of the repository — and neither is worth failing the
 * other for, so a missing answer leaves the conservative value.
 */
export async function readMergeStatus(
  branch: string,
  options: GitOptions & { timeoutMs?: number },
): Promise<MergeStatus | undefined> {
  const [json, rights] = await Promise.all([
    run(["pr", "view", branch, "--json", "mergeable,mergeStateStatus"], options),
    run(
      [
        "api", "repos/{owner}/{repo}",
        "--jq",
        "{permissions, allow_squash_merge, allow_merge_commit, allow_rebase_merge}",
      ],
      options,
    ),
  ]);
  if (!json) return undefined;

  try {
    const parsed = JSON.parse(json) as {
      mergeable?: string;
      mergeStateStatus?: string;
    };
    let canBypass = false;
    const methods: MergeMethod[] = [];
    if (rights) {
      try {
        const about = JSON.parse(rights) as {
          permissions?: Record<string, boolean>;
          allow_squash_merge?: boolean;
          allow_merge_commit?: boolean;
          allow_rebase_merge?: boolean;
        };
        const permissions = about.permissions ?? {};
        canBypass = permissions["admin"] === true || permissions["maintain"] === true;
        // Squash first, because it is what most repositories that restrict
        // anything restrict everything else down to.
        if (about.allow_squash_merge) methods.push("squash");
        if (about.allow_merge_commit) methods.push("merge");
        if (about.allow_rebase_merge) methods.push("rebase");
      } catch {
        // Not being sure means not offering it.
      }
    }
    return {
      mergeable: parsed.mergeable ?? "UNKNOWN",
      state: parsed.mergeStateStatus ?? "UNKNOWN",
      canBypass,
      methods,
    };
  } catch {
    return undefined;
  }
}

/**
 * Brings the base branch's commits into this one.
 *
 * `gh` refuses when there is nothing to bring, which is not a failure worth
 * reporting as one — so the caller is told what happened rather than handed an
 * error to interpret.
 */
export async function updateBranch(
  number: number,
  options: GitOptions & { timeoutMs?: number; rebase?: boolean },
): Promise<boolean> {
  const out = await run(
    [
      "pr", "update-branch", String(number),
      ...(options.rebase ? ["--rebase"] : []),
    ],
    { ...options, timeoutMs: options.timeoutMs ?? 30_000 },
  );
  return out !== undefined;
}

/** How the commits of a change are put onto the base branch. */
export type MergeMethod = "squash" | "merge" | "rebase";

/**
 * Merges the change.
 *
 * The one thing here that cannot be undone from this window, so it is the one
 * thing every caller confirms first. `admin` is the forge's own word for
 * merging past rules that have not been met; it fails for an account that may
 * not, which is why nothing offers it without asking whether this one can.
 */
export async function mergePullRequest(
  number: number,
  options: GitOptions & {
    timeoutMs?: number;
    method?: MergeMethod;
    admin?: boolean;
  },
): Promise<boolean> {
  const method = options.method ?? "squash";
  const out = await run(
    [
      "pr", "merge", String(number),
      `--${method}`,
      ...(options.admin ? ["--admin"] : []),
    ],
    { ...options, timeoutMs: options.timeoutMs ?? 60_000 },
  );
  return out !== undefined;
}

const STATES: Record<PullRequestState, string> = {
  open: "[OPEN]",
  merged: "[MERGED]",
  closed: "[CLOSED]",
  all: "[OPEN, MERGED, CLOSED]",
};

export async function pullsBy(
  login: string,
  state: PullRequestState,
  options: GitOptions & { timeoutMs?: number },
): Promise<PullRequestSummary[] | undefined> {
  if (!/^[\w-]+$/.test(login)) return undefined;
  const repo = (await run(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], options))?.trim();
  if (!repo) return undefined;
  const query = `query($login: String!) {
    user(login: $login) {
      pullRequests(first: 100, states: ${STATES[state]}, orderBy: { field: UPDATED_AT, direction: DESC }) {
        nodes {
          number title url headRefName headRefOid isDraft createdAt updatedAt state mergedAt closedAt baseRefName
          author { login }
          mergeCommit { oid }
          repository { nameWithOwner }
          reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login } ... on Team { slug name } } } }
        }
      }
    }
  }`;
  const json = await run(["api", "graphql", "-f", `query=${query}`, "-F", `login=${login}`], {
    ...options,
    timeoutMs: options.timeoutMs ?? 20_000,
  });
  if (!json) return undefined;
  try {
    const nodes = (JSON.parse(json) as {
      data?: { user?: { pullRequests?: { nodes?: ({
        repository?: { nameWithOwner?: string };
        reviewRequests?: { nodes?: { requestedReviewer?: { login?: string; slug?: string; name?: string } }[] };
      } & Record<string, unknown>)[] } } };
    }).data?.user?.pullRequests?.nodes ?? [];
    const here = nodes
      .filter((node) => node.repository?.nameWithOwner?.toLowerCase() === repo.toLowerCase())
      .map(({ repository: _repository, reviewRequests, ...rest }) => ({
        ...rest,
        reviewRequests: (reviewRequests?.nodes ?? []).map((one) => one.requestedReviewer ?? {}),
      }));
    return parseList(JSON.stringify(here));
  } catch {
    return undefined;
  }
}

export interface PullStack {
  pulls: PullRequestSummary[];
  base: string;
  at: number;
}

export interface StackPlace {
  number: number;
  head: string;
  base: string;
}

const STACK_DEPTH = 10;

export async function stackAround(
  current: StackPlace,
  find: {
    headed: (branch: string) => Promise<PullRequestSummary[] | undefined>;
    based: (branch: string) => Promise<PullRequestSummary[] | undefined>;
    merged?: (pull: StackPlace) => Promise<PullRequestSummary | undefined>;
  },
): Promise<PullStack | undefined> {
  const seen = new Set<number>([current.number]);
  const down = async () => {
    const found: PullRequestSummary[] = [];
    let base = current.base;
    let lowest: StackPlace = current;
    let step = 0;
    for (; step < STACK_DEPTH && base; step++) {
      const under = (await find.headed(base))?.find((pr) => !seen.has(pr.number) && pr.baseRef && pr.baseRef !== base);
      if (!under) break;
      seen.add(under.number);
      found.unshift(under);
      base = under.baseRef ?? "";
      lowest = { number: under.number, head: under.branch, base };
    }
    for (; find.merged && step < STACK_DEPTH && lowest.base; step++) {
      const merged = await find.merged(lowest);
      if (!merged || seen.has(merged.number)) break;
      seen.add(merged.number);
      found.unshift(merged);
      lowest = { number: merged.number, head: merged.branch, base: merged.baseRef ?? lowest.base };
    }
    return { found, base };
  };
  const up = async () => {
    const found: PullRequestSummary[] = [];
    let head = current.head;
    for (let step = 0; step < STACK_DEPTH && head; step++) {
      const over = (await find.based(head))
        ?.filter((pr) => !seen.has(pr.number))
        .sort(byActivity)[0];
      if (!over) break;
      seen.add(over.number);
      found.push(over);
      head = over.branch;
    }
    return found;
  };
  const [{ found: below, base }, above, mine] = await Promise.all([down(), up(), find.headed(current.head)]);
  if (below.length === 0 && above.length === 0) return undefined;
  const self = mine?.find((pr) => pr.number === current.number);
  return { pulls: [...below, ...(self ? [self] : []), ...above], base, at: below.length };
}

export interface NativeStack {
  base: string;
  pulls: { number: number; head: string }[];
}

export function nativeStack(json: string | undefined, number: number): NativeStack | undefined {
  if (!json) return undefined;
  try {
    const stacks = JSON.parse(json) as {
      base?: { ref?: string };
      pull_requests?: { number?: number; head?: { ref?: string } }[];
    }[];
    if (!Array.isArray(stacks)) return undefined;
    for (const stack of stacks) {
      const pulls = (stack.pull_requests ?? [])
        .filter((pull) => typeof pull.number === "number" && typeof pull.head?.ref === "string")
        .map((pull) => ({ number: pull.number!, head: pull.head!.ref! }));
      if (pulls.length > 1 && pulls.some((pull) => pull.number === number) && stack.base?.ref) {
        return { base: stack.base.ref, pulls };
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function usesStacks(json: string | undefined): boolean {
  try {
    const stacks = JSON.parse(json ?? "") as unknown;
    return Array.isArray(stacks) && stacks.length > 0;
  } catch {
    return false;
  }
}

export async function stackFrom(
  native: NativeStack,
  current: number,
  headed: (branch: string) => Promise<PullRequestSummary[] | undefined>,
): Promise<PullStack | undefined> {
  const found = await Promise.all(
    native.pulls.map(async (pull) => (await headed(pull.head))?.find((one) => one.number === pull.number)),
  );
  if (found.some((one) => !one)) return undefined;
  const pulls = found as PullRequestSummary[];
  const at = pulls.findIndex((one) => one.number === current);
  return at < 0 ? undefined : { pulls, base: native.base, at };
}

export async function pullStack(
  current: StackPlace,
  options: GitOptions & { timeoutMs?: number },
): Promise<PullStack | undefined> {
  const timed = { ...options, timeoutMs: options.timeoutMs ?? 20_000 };
  const answer = await run(["api", `repos/{owner}/{repo}/stacks?pull_request=${current.number}`], timed);
  const native = nativeStack(answer, current.number);
  if (native) {
    const stacked = await stackFrom(native, current.number, (branch) =>
      listOnce({ ...options, head: branch, state: "all", light: true }),
    );
    if (stacked) return stacked;
  } else if (answer?.trim() === "[]" && usesStacks(await run(["api", "repos/{owner}/{repo}/stacks?per_page=1"], timed))) {
    return undefined;
  }
  return stackAround(current, {
    headed: (branch) => listOnce({ ...options, head: branch, light: true }),
    based: (branch) => listOnce({ ...options, base: branch, light: true }),
    merged: (pull) => mergedUnder(pull, options),
  });
}

const BRANCH = /^[\w./-]+$/;

export function formerBases(json: string | undefined): { createdAt?: string; former: string[] } {
  if (!json) return { former: [] };
  try {
    const pull = (JSON.parse(json) as {
      data?: { repository?: { pullRequest?: { createdAt?: string; timelineItems?: { nodes?: { previousRefName?: string }[] } } } };
    }).data?.repository?.pullRequest;
    const names = (pull?.timelineItems?.nodes ?? [])
      .map((node) => node.previousRefName ?? "")
      .filter(Boolean)
      .reverse();
    return { ...(pull?.createdAt ? { createdAt: pull.createdAt } : {}), former: [...new Set(names)] };
  } catch {
    return { former: [] };
  }
}

export function landedUnder(
  pull: { createdAt?: string },
  sits: string | undefined,
  candidates: readonly PullRequestSummary[] | undefined,
): PullRequestSummary | undefined {
  if (!sits || !pull.createdAt) return undefined;
  return candidates?.find(
    (one) => one.state === "merged" && one.mergeCommit === sits && Boolean(one.mergedAt) && one.mergedAt! > pull.createdAt!,
  );
}

async function mergedUnder(
  pull: StackPlace,
  options: GitOptions & { timeoutMs?: number },
): Promise<PullRequestSummary | undefined> {
  if (!BRANCH.test(pull.base) || !BRANCH.test(pull.head)) return undefined;
  const timed = { ...options, timeoutMs: options.timeoutMs ?? 20_000 };
  const query = `query($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) {
        createdAt
        timelineItems(itemTypes: [BASE_REF_CHANGED_EVENT], last: 20) { nodes { ... on BaseRefChangedEvent { previousRefName } } }
      }
    }
  }`;
  const [history, sits] = await Promise.all([
    run(["api", "graphql", "-f", `query=${query}`, "-F", "owner={owner}", "-F", "repo={repo}", "-F", `number=${pull.number}`], timed),
    run(["api", `repos/{owner}/{repo}/compare/${pull.base}...${pull.head}`, "--jq", ".merge_base_commit.sha"], timed),
  ]);
  const facts = formerBases(history);
  for (const name of facts.former.filter((one) => BRANCH.test(one))) {
    const merged = (await listOnce({ ...options, head: name, state: "merged", light: true }))?.find(
      (one) => one.number !== pull.number,
    );
    if (merged) return merged;
  }
  const sha = sits?.trim();
  if (!sha || !/^[0-9a-f]{40}$/.test(sha)) return undefined;
  return landedUnder(facts, sha, await listOnce({ ...options, state: "merged", query: sha, light: true, limit: 5 }));
}

