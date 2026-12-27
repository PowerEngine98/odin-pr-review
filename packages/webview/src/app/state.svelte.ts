// Two things called a delta, and they are not the same thing. This one is a
// rebuild's difference from the last drawing; the ledger's is one edit an agent
// made. Aliased at the door rather than renamed, so each stays what it is
// called in the file it lives in.
import { drive, type DriveStep } from "./drive.js";
import type { Delta as LedgerEntry } from "@odin/core/agents/deltas.js";
import type { Step } from "@odin/core/agents/deciding.js";
import { titled } from "@odin/core/tour/tour.js";
import { deltaOf, type Delta } from "./canvas/deltas.js";
import { fileDrafts, load, shelfOf, type Draft } from "./panels/drafts.js";
import { partPaths } from "./parts.js";

import type { RowView } from "./canvas/rows.js";
import type { CommentView, ReaderSettings, ViewModel } from "./model.js";
import { tour } from "./tour/state.svelte.js";

/**
 * What the page is showing, as data the components react to.
 *
 * The extension embeds a view model in the document and then sends messages
 * that change it — a rebuild starting, a check finishing, a comment arriving.
 * Under the old renderer each of those was a hand-written search of the DOM
 * for the elements it affected; here it is an assignment, and the components
 * that read the field are the ones that redraw.
 *
 * This is also what makes a rebuild cheap. The host can hand over a whole new
 * model and the page keeps its scroll, its open threads and its camera,
 * because nothing was thrown away to apply it.
 */

/** Where one unsent remark has got to, as the host works it out. */
interface Placed {
  id: string;
  line?: number;
  startLine?: number;
  /** Its code is not in the file any more, so it has nowhere to be. */
  gone?: boolean;
}

/**
 * The name the composer's own anchor goes under.
 *
 * Drafts are named by their key in the filing cabinet; the box being typed into
 * has no key, because it is not filed until it is finished — and it is the one
 * that matters most, since it is the one the reader is looking at.
 */
const COMPOSING = "\u0000composing";

/**
 * Asks the host where every unsent remark's code has got to.
 *
 * The store renumbers the remarks it holds — it has the passage each was
 * written against. These are the ones it does not hold: drafts waiting on a
 * verdict, and the box open right now. In a live reading an agent's edit moves
 * every line below it, and a region picked before that edit covers different
 * code after it, with nothing on screen saying so.
 */
export function replaceAnchors(): void {
  if (!host) return;
  const anchors: {
    id: string;
    path: string;
    text: string;
    line: number;
    startLine?: number;
  }[] = [];

  const composing = ui.composer;
  if (composing?.line !== undefined && composing.lines?.length) {
    anchors.push({
      id: COMPOSING,
      path: composing.path,
      text: composing.lines.join("\n"),
      line: composing.line,
      ...(composing.startLine === undefined ? {} : { startLine: composing.startLine }),
    });
  }

  for (const draft of load(shelfOf(model.current)).drafts) {
    if (draft.line === undefined || !draft.lines?.length) continue;
    anchors.push({
      id: draftKey(draft),
      path: draft.path,
      text: draft.lines.join("\n"),
      line: draft.line,
      ...(draft.startLine === undefined ? {} : { startLine: draft.startLine }),
    });
  }

  if (anchors.length > 0) notify("replace", { anchors });
}

/** A draft's name, which has to be worked out the same way twice. */
function draftKey(draft: Draft): string {
  return [draft.path, draft.side, draft.startLine ?? "", draft.line ?? ""].join("\u0000");
}

/** Puts one unsent remark back where its code is now. */
function applyPlacement(span: Placed): void {
  if (span.gone || span.line === undefined) return;

  if (span.id === COMPOSING && ui.composer) {
    /*
     * The open box, moved under the reader.
     *
     * Which is the point: they picked a region, and the region is what they
     * meant. The box stays where it is on screen — it is anchored to a row that
     * the rebuild has already redrawn — and what changes is the lines it will
     * be filed against.
     */
    const { startLine: _was, ...rest } = ui.composer;
    ui.composer = {
      ...rest,
      line: span.line,
      ...(span.startLine === undefined ? {} : { startLine: span.startLine }),
    };
    return;
  }

  const shelf = shelfOf(model.current);
  const held = load(shelf).drafts;
  let touched = false;
  const next = held.map((draft) => {
    if (draftKey(draft) !== span.id) return draft;
    touched = true;
    const { startLine: _was, ...rest } = draft;
    return {
      ...rest,
      line: span.line,
      ...(span.startLine === undefined ? {} : { startLine: span.startLine }),
    };
  });
  if (touched) fileDrafts(shelf, next);
}

/** The bridge to the extension, absent when the page is opened in a browser. */
declare function acquireVsCodeApi(): {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
};

export const host =
  typeof acquireVsCodeApi === "function" ? acquireVsCodeApi() : null;

/**
 * The one piece of state a webview keeps across a reload, shared.
 *
 * There is exactly one slot, and two things want it: the camera, so a reader
 * comes back to the two cards they were reading rather than to the whole
 * picture at ten per cent, and the reading itself, so the host can tell one
 * restored frame from another.
 *
 * Both used to call `setState` directly, which meant each quietly replaced the
 * other. The camera lost its place on every rebuild — the agent changes a file,
 * the graph is rebuilt, and the reader is thrown across the drawing — and the
 * reading was lost whenever the camera moved. Neither failure said anything.
 *
 * So it is one object with a name per tenant, merged rather than overwritten.
 */
export function keep(part: Record<string, unknown>): void {
  if (!host) return;
  try {
    const held = (host.getState() ?? {}) as Record<string, unknown>;
    host.setState({ ...held, ...part });
  } catch {
    /* a host that will not hold state is not worth failing a paint over */
  }
}

/** Whatever that tenant last kept, if anything. */
export function held<T>(name: string): T | undefined {
  if (!host) return undefined;
  try {
    const all = (host.getState() ?? {}) as Record<string, unknown>;
    return all[name] as T | undefined;
  } catch {
    return undefined;
  }
}

/**
 * What the host embedded, if there is a host.
 *
 * Read through a guard because this module is evaluated by Node as well as by
 * a browser: the same components are compiled a second time to render the page
 * as text, for a webview to show before its script has parsed, for the file
 * `odin view` writes, and for an SVG that will never run anything at all. On
 * that side there is no window, and reaching for one at module scope threw
 * before a component existed to be rendered — which made the failure look like
 * the renderer being broken rather than a missing global.
 *
 * The server is handed its model as a prop instead, and seeds this.
 */
function embedded(): ViewModel {
  if (typeof window !== "undefined" && window.__ODIN__) return window.__ODIN__;
  return EMPTY;
}

/**
 * A page with nothing in it.
 *
 * Not an error: rendering on the server starts here and is given the real
 * model a moment later, and a browser that opened the document before the host
 * wrote it gets an empty drawing rather than a stack trace.
 */
const EMPTY: ViewModel = {
  width: 0,
  height: 0,
  rowGap: 0,
  charWidth: 0,
  textLeft: 0,
  padding: 0,
  gutterWidth: 0,
  columnGap: 0,
  margin: 0,
  nodes: [],
  edges: [],
  parts: [],
  meta: { baseRef: "", headRef: "" },
  arrangements: {
    withTests: { width: 0, height: 0, nodes: {} },
    withoutTests: { width: 0, height: 0, nodes: {} },
  },
  unified: false,
  canReview: false,
  review: "",
  viewer: "",
  viewerFace: "",
  comments: [],
};

/** The graph, the layout and everything drawn from them. */
export const model = $state<{ current: ViewModel }>({ current: embedded() });

/**
 * Told before the drawing changes under the reader, so their place can be kept.
 *
 * A hook rather than a call, because what has to happen is the camera's own
 * business and this module is imported by the camera — naming it here directly
 * would be a cycle between the two. It is registered when a canvas mounts and
 * is nothing at all in a page that has none, which is every rendering done by
 * Node.
 *
 * Deliberately before rather than after: where the reader is has to be read
 * against the arrangement they were looking at, and by the time the new model
 * is assigned that arrangement is gone.
 */
export const rebuilding = { before: null as (() => void) | null };

/**
 * Where the reader has the drawing, in canvas units.
 *
 * `placed` says whether they have moved it themselves. A resize of a view
 * nobody has touched should grow the picture to fill the room; a resize of one
 * they have framed should keep their framing and let the room appear at the
 * edges. `framed` is the viewport that framing was made against.
 */
export const view = $state({
  x: 0,
  y: 0,
  scale: 1,
  placed: false,
  framed: null as { width: number; height: number } | null,
});

/**
 * How the change is being read, as opposed to what it is.
 *
 * Every one of these survives a rebuild: they are the reader's choices, and a
 * graph arriving from disk is no reason to undo them.
 */
const DEFAULTS: ReaderSettings = {
  unified: false,
  showTests: false,
  showImports: true,
  showUnchanged: false,
  showUntouched: true,
  hideViewed: false,
  showInfra: true,
  fileIcons: true,
  clusters: false,
  narrateExtensions: true,
  narrateFolders: false,
  autoNarrate: false,
  agentAnnouncements: true,
  systemVoice: false,
  kokoroVoice: false,
  tourNarration: true,
  tourAutoView: false,
  hud: {
    reviewers: true,
    comments: true,
    map: true,
    checks: true,
    checksFolded: false,
    // On by default, and still invisible over a reading of the forge's copy:
    // there is nothing for an agent to change in a picture of somebody else's
    // commits, and a panel offering it would be offering a thing that cannot
    // work.
    agents: true,
    agentsFolded: false,
  },
  pairing: [],
  terminals: [],
  terminalsFolded: [],
  agency: {},
  model: {},
  terminalWidth: 360,
  terminalHeight: 320,
  diagrams: {},
  asMarkup: {},
};

/**
 * The defaults, with whatever the host remembered laid over them.
 *
 * Field by field rather than wholesale, and the same for the panels inside
 * `hud`. A setting introduced after the reader last changed anything has no
 * stored answer, and taking the stored object entire would hand it `undefined`
 * — so a new toggle would arrive switched off for everyone who had ever opened
 * the settings panel, and on for everyone who had not.
 */
function remembered(): ReaderSettings {
  const saved = embedded().settings ?? {};
  return {
    ...DEFAULTS,
    ...saved,
    hud: { ...DEFAULTS.hud, ...(saved.hud ?? {}) },
  };
}

export const settings = $state<ReaderSettings>(remembered());

/*
 * The tour reads the reader's choice from its own state, so the player has one
 * place to ask; the setting is what survives the reload.
 */
tour.narrated = settings.tourNarration;

/**
 * Hands the reader's choices to the host, which is the only thing here that
 * outlives the page.
 *
 * These are about the reader rather than about the change — somebody who does
 * not want to see imports does not want to see them in the next review either —
 * so the host keeps them against the editor rather than against the repository.
 *
 * Called from a single effect over the whole object rather than from each
 * control, so a setting added later is carried without anybody remembering to
 * wire it up.
 */
export function watchSettings(): void {
  // Reading them all is what subscribes to them all.
  const now = $state.snapshot(settings);
  if (!host) return;
  notify("settings", now);
}

/** The folder boxes whose bars have been collapsed, by path. */
export type Folds = Record<string, true>;

/**
 * What the host remembered about collapsed folders, read back.
 *
 * Everything unrecognised is dropped rather than trusted, and an unreadable
 * answer is no folds rather than an error. The field arrives from a document
 * the host wrote, a file on a disk a reviewer can edit, or not at all — and
 * every one of those is better answered by the state the page would have had
 * anyway than by a stack trace in front of a reader who wanted to look at a
 * diff.
 *
 * Read as `unknown` and checked rather than trusted to be the `string[]` the
 * model now declares. The value does not come from the type: it comes from a
 * global on a page a reviewer can run scripts in, written by a host that may be
 * older than this code, and a declaration is a promise about what ought to be
 * there rather than a fact about what is.
 */
function seededFolds(): Folds {
  const held = (embedded() as { folded?: unknown }).folded;
  if (!Array.isArray(held)) return {};
  const out: Folds = {};
  for (const one of held) if (typeof one === "string" && one) out[one] = true;
  return out;
}

/**
 * A folder's bar folded out of the stack, or brought back into it.
 *
 * A new record rather than the same one altered, on the rule this module keeps
 * learning: what holds this is reactive state, and a collection changed in
 * place is a collection nothing is watching. The record is a proxy and would in
 * fact survive being mutated, unlike the sets beside it — but the two are
 * written the same way here so that nobody has to know which is which in order
 * to change one safely.
 *
 * The host is told after the fact and is not asked first. Collapsing is about
 * how much of the window the chrome is allowed, which is the reader's business
 * and takes effect the moment they press; a page that waited for an answer
 * before redrawing would put a round trip in the middle of a gesture whose
 * whole purpose is to recover thirty pixels.
 */
export function setFolded(path: string, folded: boolean): void {
  const next: Folds = { ...ui.folded };
  if (folded) next[path] = true;
  else delete next[path];
  ui.folded = next;
  notify("folded", { path, folded });
}

/**
 * The parts of the page that are about the page rather than about the change.
 *
 * `refreshing` is the working tree being read again because the reader saved
 * something; `note` says what provoked it, when the host knows.
 */
export const ui = $state({
  refreshing: false,
  note: "Refreshing",
  /** How many times the forge has answered about the checks. */
  checksAt: 0,
  /** Agents mid-turn, for the badge on what they were asked. */
  busyAgents: new Set<string>(),
  /** What each agent has printed this session, by agent id. */
  transcripts: {} as Record<string, string>,
  /**
   * Every edit the agents have made in this reading, oldest first.
   *
   * One list rather than one per agent: each entry says who made it, and the
   * terminals filter it down to their own. Kept whole because the order that
   * matters is the order things happened in — two agents editing the same file
   * within a minute of each other is the situation a ledger exists to make
   * visible, and splitting the list by agent hides exactly that.
   *
   * Not `deltas`, which is taken by the rebuild's own — a map of what moved on
   * each card since the last drawing. Two unrelated things wearing one name in
   * one object is a field that silently replaces the other.
   */
  written: [] as LedgerEntry[],
  /**
   * Which tools say what they are doing while they do it.
   *
   * The ledger is read off those announcements, so a tool without them has an
   * empty one however much it changed. That is a different fact from having
   * written nothing, and the list has to be able to say which.
   */
  narrating: new Set<string>(),
  /**
   * Which agent has claimed which conversation, by the thread's root comment.
   *
   * Decided by the host, because the same rule decides who the next message in
   * that thread goes to — and two spellings of it would drift into the thread
   * naming one agent while the work went to another.
   */
  owners: {} as Record<string, string>,
  /**
   * Agents that have a conversation about this reading to carry on from.
   *
   * An agent that remembers the last hour of this change behaves differently
   * from one meeting it for the first time, and nothing else on screen tells
   * those two apart.
   */
  carrying: new Set<string>(),
  /** What the reader calls each agent's conversation, where they named one. */
  labels: {} as Record<string, string>,
  /**
   * Which rungs of the ladder each tool actually offers.
   *
   * Not every tool has a word for every level, and a control offering one the
   * tool has never heard of is a control that silently does nothing.
   */
  rungs: {} as Record<string, string[]>,
  /**
   * Which models each tool can be put on, as the host found them.
   *
   * From the machine rather than from this file: the good answer is the one
   * the tool gives when it is asked, and what a tool can run depends on the
   * account it is signed into. A tool with no entry cannot be told which model
   * to use at all, and is offered no choice rather than a choice that does
   * nothing.
   */
  models: {} as Record<string, string[]>,
  modelsInUse: {} as Record<string, string>,
  /** The conversation id each agent is carrying, for copying out. */
  sessions: {} as Record<string, string>,
  /**
   * What an agent has asked to do and nobody has answered yet.
   *
   * Shown in two places — the thread, which is the record, and the terminal,
   * which is where somebody staring at a stalled log will be looking.
   */
  pending: [] as { id: string; what: string }[],
  /**
   * Questions an agent has stopped on, waiting for the reader to choose.
   *
   * Not the same as `pending`, which is permission — yes or no about something
   * the agent wants to do. These are a choice among options it worked out, and
   * the turn is stopped on every one of them until it is answered.
   */
  deciding: [] as { id: string; agent: string; steps: Step[] }[],
  cliAsking: [] as string[],
  /**
   * What the reader has asked that nobody has started on yet.
   *
   * In the order it will be taken, which is the order it is shown in: a queue
   * whose order is not the order it runs in is a worse answer than no queue.
   * Kept beside the comments rather than derived from them, because which agent
   * a message is addressed to is the queue's own business and no remark says
   * it.
   */
  queued: [] as { id: number; body: string; addressee?: string }[],
  /** The first build is still finishing, so the drawing is not to be trusted. */
  settling: false,
  /** How far through that build, for the cover that says so. */
  at: 0,
  /** The part of the change on screen, or null for all of it. */
  part: null as string | null,
  /**
   * What the last rebuild did to each card, by file.
   *
   * Drawn over the rows for as long as the animation runs and then invisible,
   * so a reader looking elsewhere when a file changed is not left with a page
   * covered in colour. Replaced wholesale by each rebuild: the marks are about
   * the last one, and two rebuilds' worth of them at once would be a card
   * claiming lines changed that changed a minute ago.
   */
  deltas: new Map<string, Delta>(),
  /** Files the reader has marked off. */
  viewed: new Set<string>(),
  changedSinceViewed: new Set<string>(),
  /**
   * Folder boxes whose bars the reader has collapsed into their parent's.
   *
   * A record and not a `Set`, which is not a matter of taste. A plain `Set`
   * inside `$state` is not watched from the inside — adding to one changes
   * nothing anybody can see, and this page has had that bug before and fixed it
   * twice by replacing the set wholesale. A record is a deep proxy and cannot
   * be got wrong the same way, and it is the shape `shut.ts` already keeps the
   * side bar's closed folders in, so there is one answer to "how is a set of
   * paths held here" rather than two.
   *
   * What is recorded is what the reader has collapsed, not what they have left
   * open, for the same reason the side bar records what is shut: folders start
   * showing their own bar, so the departures from that are the part worth
   * keeping, and a folder appearing for the first time after a rebuild draws
   * its bar rather than inheriting a state nobody chose for it.
   *
   * Seeded from the view model where the host has remembered one, and read
   * defensively: the field is optional and absent altogether from the static
   * page `odin view` writes, since a file opened from disk has no host behind
   * it to have remembered anything.
   */
  folded: seededFolds(),
  /** The card and edge under the reader's attention, for dimming the rest. */
  activeNode: null as string | null,
  activeEdge: null as string | null,
  /**
   * The conversation on screen, and where its mark is.
   *
   * Shared rather than owned by the thread, because three things open one: the
   * mark in the margin, the reviewer list, and a card's remarks button. Held
   * as the root comment's id rather than the thread itself, so a reply
   * arriving does not have to be found and re-opened — the thread derives
   * itself from the comments and simply contains the new one.
   */
  /*
   * `at` says which end of it the reader asked for. Opening from the badge on
   * an agent's mark means "show me what it said", and what it said is at the
   * bottom of a conversation that may be long — the top of the box would be
   * the reader's own question, which they already know.
   */
  thread: null as { id: string; anchor: DOMRect | null; at?: "agent" } | null,
  /**
   * Where a new remark is being written.
   *
   * The composer is anchored to a row rather than living in the card, because
   * a box inside a card changes that card's height, and every arrow below it
   * is placed from that height.
   */
  composer: null as {
    path: string;
    /*
     * The forge's spelling, not the drawing's.
     *
     * Everywhere else in this page a side is `base` or `head`, because that is
     * what the two halves of a diff are called. A comment is different: it
     * leaves this page and goes to GitHub, which accepts only `LEFT` and
     * `RIGHT` and rejects anything else — after the reader has written it.
     * Carrying the forge's word this far means the translation happens once,
     * where the pick is made, rather than being remembered at the moment of
     * posting by whoever is posting.
     */
    side: "LEFT" | "RIGHT";
    /**
     * The line the remark is filed against — the last of a range.
     *
     * Absent for a remark about the file itself, which has no line to sit on:
     * "this file should not exist" pinned to line one reads as a note about an
     * import. The composer and `drafts.ts` have always modelled it that way;
     * this said `number`, so the one place that opens a file-level composer had
     * to cast its way past the declaration to say a true thing.
     */
    line?: number;
    /** The first of a range, absent when only one line was picked. */
    startLine?: number;
    /** The picked code, so a suggestion can start from what is there. */
    lines?: string[];
    /*
     * Two boxes, not one. The composer is placed against the row it is about
     * and held within the card that row belongs to — a box anchored to the row
     * alone would hang off the side of a narrow card.
     */
    anchor: { row: DOMRect; card: DOMRect } | null;
  } | null,
  /**
   * Which cards are on the canvas right now.
   *
   * Derived by the canvas from the part, the filters and what has been read,
   * and published here because two things outside the canvas need the same
   * answer — the map draws these and no others, and the reviewer list shows
   * the faces belonging to them. Re-deriving that rule in three places is how
   * three places come to disagree about it.
   */
  visible: new Set<string>(),
});

/**
 * A review being written, which is not part of the change.
 *
 * Kept here because the two components that touch it are siblings: the
 * composer appends a remark and the review panel lists them and takes them
 * away again. Passing one array down and binding it to both made the parent
 * the owner of something neither of its children could describe.
 */
export const review = $state({
  drafts: [] as {
    id: string;
    path: string;
    side: "base" | "head";
    line: number;
    startLine?: number;
    body: string;
  }[],
  summary: "",
  open: false,
});

/**
 * A comment as the page names its fields.
 *
 * The forge calls the author's picture `avatarUrl`; this model calls it
 * `avatar`. The document the host builds does that renaming as it embeds the
 * first set of comments, and then the refresh — a reply arriving, a review
 * being posted — sends the forge's own shape straight down the channel. Two
 * spellings for one field meant a face that was there when the page opened and
 * gone the moment anybody said anything, which is not a failure anyone would
 * think to look for in a message handler.
 *
 * Renaming here rather than at the sending end because this is where the
 * model's names are decided, and there is more than one sender.
 */
function normalise(comments: unknown): CommentView[] {
  if (!Array.isArray(comments)) return [];
  return comments.map((comment) => {
    const c = comment as CommentView & { avatarUrl?: string };
    if (c.avatar === undefined && c.avatarUrl) {
      return { ...c, avatar: c.avatarUrl };
    }
    return c;
  });
}

/**
 * Sends something to the extension, and does nothing without one.
 *
 * Snapshotted on the way out. Anything held in `$state` is handed around as a
 * proxy, and the channel to the extension copies what it is given rather than
 * sharing it — a proxy has no copy, so it throws `DataCloneError` and the
 * message is simply lost. That is a whole review's worth of drafts disappearing
 * on the press of a button, and it is invisible from the host side, which
 * merely never hears anything. Doing it here rather than at each caller means a
 * payload cannot acquire the fault later by being made reactive.
 */
/**
 * Whether a passage can be handed to an agent from this page.
 *
 * A live reading with at least one agent switched on. Both halves matter: an
 * agent works on the files on disk, so over a reading of the forge's copy it
 * would be changing a checkout the reader is not looking at — and a button
 * that hands work to nobody is a button that does nothing.
 *
 * Nothing here needs the forge. A branch nobody has pushed has no pull request
 * to review, and it is exactly the branch somebody is asking an agent about.
 */
export function canAskAgents(): boolean {
  return (
    model.current.meta.worktree === true &&
    (settings.pairing ?? []).length > 0 &&
    (model.current.agents ?? []).length > 0
  );
}

export function notify(type: string, payload?: unknown): void {
  host?.postMessage({ type, payload: $state.snapshot(payload) });
}

/**
 * Where the host may send the reader, once the page has somewhere to send them.
 *
 * Pressing a file in the side bar, or one of the references under it, is a
 * message that ends in a camera flight — and the camera is the one thing this
 * module must not know about. Everything on this page reads the state; the
 * camera reads it too, so importing it back would tie the two into a knot for
 * the sake of two calls, and the leaf of the graph would suddenly drag the
 * placement, the arrows and the measurements into anything that wanted a
 * setting.
 *
 * So the page hands its answers in. Filled by the component that owns the
 * drawing and emptied when it goes; absent while the page is being rendered to
 * text on the server, where there is no camera and nobody to press anything.
 */
export const travel: {
  toFile?: (path: string) => void;
  toLine?: (path: string, line: number, side: "base" | "head") => void;
} = {};

/**
 * Says again which part is open, over a graph that has just been rebuilt.
 *
 * A rebuild replaces the change wholesale, and the host drops whatever the list
 * beside it was narrowed to when it does — it has a new set of parts and no way
 * to know that one of them is the same part the reader had open. So the page,
 * which does know, says so again.
 *
 * The paths are re-read rather than remembered, and that is the point of doing
 * it here rather than keeping the old ones: what a part contains is exactly
 * what the rebuild may have changed. A file renamed into a part, or one whose
 * new import joins it to the chain, belongs in the list the moment it belongs
 * in the drawing.
 *
 * A part that is gone — its files deleted, or its chain broken up — takes the
 * reader back to the whole change rather than to a tab that no longer exists.
 */
/**
 * The tab the reader had open, put back after a reload.
 *
 * A reader who has narrowed a change of two hundred files to the five they are
 * reviewing, and then reloads the window, was dropped back in front of all two
 * hundred: the place they had chosen gone, and — since a part is a smaller
 * drawing — the whole change built again to show them what they had stepped
 * out of.
 *
 * Only a part that still exists. A rebuilt change can have lost the chain a tab
 * stood for, and opening a tab that is not there would be a drawing of nothing
 * with no way back to the whole.
 */
export function restorePart(): void {
  const wanted = held<string | null>("part");
  if (wanted === undefined || wanted === null) return;
  if (ui.part === wanted) return;
  const parts = model.current.parts ?? [];
  if (!parts.some((part) => part.id === wanted)) return;
  ui.part = wanted;
  // The list beside the canvas is the host's, and it does not know a part was
  // reopened unless it is told — the same message pressing the tab sends.
  notify("part", { paths: partPaths(model.current, wanted) });
}

function samePart(): void {
  const paths = partPaths(model.current, ui.part);
  if (ui.part && paths === null) ui.part = null;
  notify("part", { paths });
}

/**
 * Everything the host says, routed to the field it belongs to.
 *
 * One listener rather than one per concern: the messages arrive on a single
 * channel, and a page that registered six listeners would run all six for
 * every message anyway.
 */
export function listen(): void {
  window.addEventListener("message", (event: MessageEvent) => {
    const message = event.data;
    if (!message || typeof message.type !== "string") return;

    switch (message.type) {
      case "refreshing":
        ui.refreshing = message.value === true;
        if (message.note) ui.note = message.note;
        /*
         * Whether this is the first build still finishing, rather than a
         * redraw of a picture that was already right.
         *
         * The two want opposite things from the page. A rebuild says so in a
         * corner and leaves the reader alone; a first build has a drawing that
         * looks finished and is not — no arrows yet, parts about to be named,
         * colours on their way — and somebody who starts reading it is reading
         * something that is about to move under them.
         */
        ui.settling = ui.refreshing && message.settling === true;
        if (typeof message.percent === "number") ui.at = message.percent;
        return;

      /*
       * Who is reading, once the forge has said.
       *
       * The document is built before that answer arrives, so the name and the
       * face turn up a beat later — on the reader's first question, which is
       * what sends Odin to ask. It used to arrive by rebuilding the document,
       * and rebuilding the document replaces the page: the loader returned and
       * every card was made again, on the first question of a session and no
       * other. Two strings do not need a new page.
       */
      case "viewer":
        if (typeof message.login === "string") model.current.viewer = message.login;
        if (typeof message.face === "string") model.current.viewerFace = message.face;
        return;

      // The host taking the file list over for this reading, and asking which
      // part of it to show. Only the page knows: a part is where the reader is,
      // and nothing outside this page has been told they moved.
      case "sayPart":
        samePart();
        return;

      /*
       * What this frame is a reading of, kept where a reload can find it.
       *
       * The host has no way to tell one restored frame from another — the
       * editor hands back empty panels and nothing else — so the frame carries
       * the answer itself. This is the only thing on this side that outlives
       * the window, and it is not drawn anywhere: the page is told, writes it
       * down, and the host reads it back after a reload to know which change
       * to rebuild into which tab.
       */
      case "reading":
        keep({ reading: message.payload });
        return;

      /*
       * Which agents this machine can run.
       *
       * Assigned onto the model rather than kept beside it, so a rebuild does
       * not lose it — the same reason the forge's verdicts are carried across
       * one. An empty array is an answer: it says the host looked and found
       * none, which the panel draws differently from not having asked.
       */
      case "agents":
        model.current.agents = Array.isArray(message.payload)
          ? message.payload
          : [];
        return;

      // A rebuilt graph, applied without the document being replaced. This is
      // the whole reason for the reactive rendering: the reader keeps their
      // camera, their scroll and whatever thread they had open.
      case "model": {
        if (!message.payload) return;
        const next = message.payload as ViewModel;
        /*
         * The forge's verdicts survive a rebuild.
         *
         * A rebuild is a new reading of the working tree, and it has nothing to
         * say about what CI made of the branch — but it replaces the model
         * whole, so anything the host had only ever sent as a message went with
         * it. The checks panel disappeared on the first save after it appeared.
         */
        if (next.checks === undefined && model.current.checks !== undefined) {
          next.checks = model.current.checks;
        }
        if (next.merging === undefined && model.current.merging !== undefined) {
          next.merging = model.current.merging;
        }
        // What is installed on this machine does not change because a file was
        // saved, and looking again on every keystroke would be a `which` per
        // known tool per rebuild.
        if (next.agents === undefined && model.current.agents !== undefined) {
          next.agents = model.current.agents;
        }
        /*
         * Where the reader is, before the drawing they are reading is replaced.
         *
         * The camera survives this — the document is not — but the coordinates
         * it holds only mean anything against one arrangement. A rebuild that
         * adds a file, or that makes one card taller, moves every card below
         * and to the right of it, so the same numbers now frame a different
         * part of the picture. Which is what an agent finishing its work looked
         * like: the view left where it was and the change moved out from under
         * it.
         */
        /*
         * What this rebuild did, worked out before the old rows are let go.
         *
         * A whole new model is what arrives when the edit was structural — an
         * arrow appeared, a file joined the change — and it is still the same
         * file changing under the reader. The cards that only moved are silent;
         * the ones whose lines are different say so.
         */
        const was = new Map(
          model.current.nodes.map((node) => [
            node.id,
            node.rows ? ($state.snapshot(node.rows) as RowView[]) : undefined,
          ]),
        );

        rebuilding.before?.();
        model.current = next;

        // After the swap, and against the model that is now on the page: the
        // marks are keyed by the row objects the cards will read, which are the
        // proxied ones this assignment has just made.
        const deltas = new Map<string, Delta>();
        for (const node of model.current.nodes) {
          const before = was.get(node.id);
          if (!before || !node.rows) continue;
          const delta = deltaOf(before, node.rows as RowView[]);
          if (delta.marks.size > 0 || delta.gone.length > 0) deltas.set(node.id, delta);
        }
        ui.deltas = deltas;
        // The list beside the drawing is told again, because the part it was
        // narrowed to has just been recomputed from a different graph.
        samePart();
        return;
      }

      /*
       * A few cards' rows, and deliberately nothing else.
       *
       * Swapping the whole model is cheap for the host and not free for the
       * page: every card object is replaced, so everything derived from any of
       * them is recomputed — including the map in the corner, which is drawn
       * from the cards and has nothing whatever to say about somebody editing
       * a comment inside one. The reader sees the map flicker on every save,
       * for a change it cannot represent.
       *
       * So the host names the cards it redrew and this writes into the node
       * objects the page already has. Each node is its own piece of state, so
       * assigning one card's rows wakes that card and no other: the map reads
       * a node's box and its status, and if neither moved it is never told
       * anything happened.
       *
       * Which is why every field is compared before it is written. Assigning
       * an identical width is still an assignment, and to everything watching
       * that width it is indistinguishable from a card that moved.
       */
      case "rows": {
        const patches: Record<string, unknown>[] = Array.isArray(message.nodes)
          ? message.nodes
          : [];
        if (message.fileIcons) {
          const known = model.current.fileIcons ?? { of: {}, icons: {} };
          model.current.fileIcons = {
            of: { ...known.of, ...message.fileIcons.of },
            icons: { ...known.icons, ...message.fileIcons.icons },
          };
        }
        /*
         * Arrows the host cannot vouch for yet.
         *
         * Taken out of the drawing and nothing else. The host still has them —
         * it has to, because which files are connected is what decides the
         * parts and the whole arrangement, and a graph two arrows short lays
         * out differently. Withdrawing them here rather than there is what
         * keeps the picture still: the cards do not move, the strip does not
         * rename itself, and the reader's view stays where they put it. They
         * come back with the next answer, on the right lines.
         */
        const withdraw: string[] = Array.isArray(message.withdraw)
          ? message.withdraw
          : [];
        if (withdraw.length > 0) {
          const gone = new Set(withdraw);
          model.current.edges = model.current.edges.filter((e) => !gone.has(e.id));
        }

        /*
         * The same hold as a whole new model, for the same reason.
         *
         * This message is the small one — a card's rows, and nothing else — but
         * rows are what a card's height is made of, and a card that grows by
         * twelve lines pushes every card under it down by twelve lines' worth.
         * The reader's numbers do not move and the drawing does.
         */
        if (patches.length > 0 || message.arrangements) rebuilding.before?.();

        /*
         * Where the cards now stand, when the edit moved any of them.
         *
         * A card is drawn at the width its arrangement gives it rather than the
         * width written on the card, so rows that made a card wider — a line
         * grown to a hundred and eleven characters — were drawn in the old box
         * with the end of the line behind an ellipsis. The host sends all four
         * arrangements whenever they differ from the ones this page holds, and
         * never otherwise, so there is nothing to compare here: arriving is the
         * news that they changed.
         */
        if (message.arrangements && typeof message.arrangements === "object") {
          model.current.arrangements = message.arrangements;
          if (typeof message.width === "number") model.current.width = message.width;
          if (typeof message.height === "number") model.current.height = message.height;
        }

        const deltas = new Map<string, Delta>();
        for (const patch of patches) {
          const node = model.current.nodes.find((n) => n.id === patch["id"]);
          if (!node) continue;
          const fields = node as unknown as Record<string, unknown>;

          /*
           * What is about to be overwritten, kept until there is something to
           * compare it with.
           *
           * The old rows are gone the moment the assignment below runs, and
           * they are the only thing that says which of the new ones are new.
           * Snapshotted because they are proxies, and a proxy of a row that no
           * longer exists is not something to hold on to.
           */
          const before = Array.isArray(fields["rows"])
            ? ($state.snapshot(fields["rows"]) as RowView[])
            : undefined;

          for (const key of Object.keys(patch)) {
            if (key === "id") continue;
            // `rows` is an array rebuilt every time and never equal by
            // identity, so it is always written; it is also the one thing this
            // message exists to deliver.
            if (key !== "rows" && fields[key] === patch[key]) continue;
            fields[key] = patch[key];
          }

          /*
           * Compared after the assignment, against what the card will read.
           *
           * The marks are keyed by the row itself rather than by a line number,
           * and the rows a card draws are the proxied ones this state holds —
           * not the plain objects that arrived in the message. Keying on those
           * looks right and matches nothing: every card comes up unmarked
           * because no row on the page is the object the mark was filed under.
           */
          if (before && Array.isArray(node.rows)) {
            const delta = deltaOf(before, node.rows as RowView[]);
            if (delta.marks.size > 0 || delta.gone.length > 0) {
              deltas.set(node.id, delta);
            }
          }
        }

        /*
         * Handed over as one object, so the cards that changed light up
         * together and everything else is left alone. Cleared on the next
         * patch: a mark that outlived the edit it was about would be a card
         * claiming to be mid-change long after it had settled.
         */
        ui.deltas = deltas;
        /*
         * And the list beside it, again.
         *
         * A rebuild takes the list back to the whole change whichever message
         * it sends, and this is the one it sends most: a save that moved no
         * arrows patches a few cards' rows and nothing else. Which meant that
         * on a live reading — the one being rebuilt every few seconds while an
         * agent works — the list came back to the whole change almost as fast
         * as a reader could narrow it, with the drawing beside it still showing
         * the part they had opened.
         */
        samePart();
        // The rows moved, so anything anchored to a line and not yet sent has
        // to be asked where its code went.
        replaceAnchors();
        return;
      }

      /*
       * Where the remarks still being written have got to.
       *
       * The host answers, because only it has the file. A remark whose passage
       * has gone keeps the numbers it had and is left to the reader: there is
       * nowhere honest to move it to, and quietly filing it against whatever is
       * on that line now is the failure this exists to prevent.
       */
      case "replaced": {
        const spans = message.payload?.spans;
        if (!Array.isArray(spans)) return;
        for (const span of spans as Placed[]) applyPlacement(span);
        return;
      }

      /*
       * What has become of the pull request, without rebuilding anything.
       *
       * A review outlives the window it was opened in: come back the next day
       * and somebody else may have merged it. Nothing about the diff has moved
       * — what has changed is whether reviewing it still means anything, and
       * that is a line in the bar rather than a reason to redraw the change.
       */
      case "pullRequest":
        if (message.payload) {
          model.current.meta = {
            ...model.current.meta,
            pullRequest: message.payload as never,
          };
        }
        return;

      case "merging":
        model.current.merging = message.payload;
        return;

      case "checks":
        model.current.checks = message.payload;
        // Counted as well as stored. A refresh that comes back saying exactly
        // what it said before is still an answer, and the control that asked
        // has to stop spinning — which it cannot tell from the payload, since
        // an unchanged summary is an unchanged summary.
        ui.checksAt += 1;
        return;

      case "fresh":
        model.current.fresh = message.fresh ?? undefined;
        return;

      case "comments":
        model.current.comments = normalise(message.comments);
        // Which agents are mid-turn, sent alongside because it changes at the
        // same moments and for the same reasons: a turn starting and a turn
        // finishing are both a comment appearing.
        if (Array.isArray(message.busy)) {
          ui.busyAgents = new Set(message.busy as string[]);
        }
        if (message.owners && typeof message.owners === "object") {
          ui.owners = message.owners as Record<string, string>;
        }
        if (Array.isArray(message.carrying)) {
          ui.carrying = new Set(message.carrying as string[]);
        }
        if (message.labels && typeof message.labels === "object") {
          ui.labels = message.labels as Record<string, string>;
        }
        if (message.rungs && typeof message.rungs === "object") {
          ui.rungs = message.rungs as Record<string, string[]>;
        }
        if (message.models && typeof message.models === "object") {
          ui.models = message.models as Record<string, string[]>;
        }
        if (message.modelsInUse && typeof message.modelsInUse === "object") {
          ui.modelsInUse = message.modelsInUse as Record<string, string>;
        }
        if (message.sessions && typeof message.sessions === "object") {
          ui.sessions = message.sessions as Record<string, string>;
        }
        if (Array.isArray(message.narrating)) {
          ui.narrating = new Set(message.narrating as string[]);
        }
        if (Array.isArray(message.pending)) {
          ui.pending = message.pending as { id: string; what: string }[];
        }
        if (Array.isArray(message.cliAsking)) {
          ui.cliAsking = message.cliAsking.filter((one): one is string => typeof one === "string");
        }
        if (Array.isArray(message.deciding)) {
          ui.deciding = message.deciding as { id: string; agent: string; steps: Step[] }[];
        }
        if (Array.isArray(message.queued)) {
          ui.queued = message.queued as { id: number; body: string; addressee?: string }[];
        }
        return;

      /*
       * A line an agent printed.
       *
       * Its own channel rather than part of the model, because these arrive
       * continuously for minutes and the model is what the whole page is drawn
       * from — folding them in would be a redraw of every card per line of
       * output. Kept here so the terminal has a session to show when it is
       * opened rather than only what has been printed since.
       */
      /*
       * Everything one agent has printed, in answer to being asked.
       *
       * Replaces rather than appends: this is the session, and a terminal that
       * appended it to whatever had already streamed in would show the first
       * half of the turn twice.
       */
      case "agentTranscript": {
        const who = message.payload?.agent;
        if (typeof who !== "string") return;
        ui.transcripts[who] = String(message.payload.text ?? "");
        return;
      }

      /*
       * What the agents have written, as a list of changes.
       *
       * Replaces rather than appends: the host sends the whole ledger each
       * time, because every entry carries whether it still matches the file on
       * disk and an edit to one file can make an older entry about the same
       * file untrue. Patching in only the new one would leave the pills behind.
       */
      case "deltas": {
        const held = message.payload?.deltas;
        if (Array.isArray(held)) ui.written = held as LedgerEntry[];
        return;
      }

      case "agentOutput": {
        const who = message.payload?.agent;
        if (typeof who !== "string") return;
        ui.transcripts[who] = (ui.transcripts[who] ?? "") + String(message.payload.chunk ?? "");
        return;
      }

      // The verdict landed. The forge's own copy of the review comes back with
      // it, so the page stops showing what was pending and starts showing what
      // was posted — done here rather than in the panel that sent it, because
      // every component reading the comments needs the same answer.
      case "reviewSubmitted":
        if (message.comments) model.current.comments = normalise(message.comments);
        return;

      // A file was pressed in the side bar. The list is a way around the
      // drawing rather than a way out of it, so this moves the camera and
      // opens nothing: the card's own button is where opening a file is asked
      // for.
      case "focus":
        if (typeof message.path === "string") travel.toFile?.(message.path);
        return;

      // The list was opened in full, so the one part of the change this drawing
      // hides on a setting of its own comes back. Never turned off from there:
      // folding the list is not a request to take anything out of the picture.
      case "showTests":
        settings.showTests = true;
        return;

      /*
       * A tour the host made or kept, and where the reader had got to in it.
       *
       * Progress only when it comes with one: a tour arriving again after a
       * rebuild is the same tour, and the reader is wherever they are now.
       */
      case "tour":
        if (message.tour && Array.isArray(message.tour.topics)) {
          tour.data = titled(message.tour);
          tour.status = "ready";
          tour.note = "";
          tour.stale = message.stale === true;
          const progress = message.progress;
          if (progress && typeof progress === "object") {
            const last = Math.max(0, message.tour.topics.length - 1);
            if (typeof progress.topic === "number") tour.topic = Math.min(Math.max(0, progress.topic), last);
            if (typeof progress.frame === "number") tour.frame = Math.max(0, progress.frame);
            if (Array.isArray(progress.watched)) {
              tour.watched = progress.watched.filter((id: unknown) => typeof id === "string");
            }
            if (progress.frames && typeof progress.frames === "object") {
              tour.frames = Object.fromEntries(
                Object.entries(progress.frames).filter(([, at]) => typeof at === "number" && at >= 0),
              ) as Record<string, number>;
            }
          }
        }
        return;

      /*
       * How making one is going. "none" with a tour already in hand is a
       * cancelled remake, and the tour the reader had is still theirs.
       */
      case "tourStatus": {
        const status = message.status;
        if (status === "making" || status === "failed") tour.status = status;
        else if (status === "none") tour.status = tour.data ? "ready" : "none";
        tour.note = typeof message.note === "string" ? message.note : "";
        return;
      }

      case "kokoroReady":
        settings.kokoroVoice = true;
        return;

      case "drive":
        void drive(message.step as DriveStep).then((done) => notify("driven", { id: message.id, done }));
        return;

      case "showUntouched":
        settings.showUntouched = message.value !== false;
        return;

      // One of the references under a file. It names where it lands rather than
      // which arrow it is, because that is what a row in the list knows — and
      // because the same three fields would open an editor at the same place.
      case "follow": {
        const edge = model.current.edges.find((one) => one.id === message.edgeId);
        const to = edge && model.current.nodes.find((node) => node.id === edge.to.nodeId);
        if (edge && to) travel.toLine?.(to.path, edge.to.line, edge.to.side);
        return;
      }

      case "line":
        if (typeof message.path === "string" && typeof message.line === "number") {
          travel.toLine?.(
            message.path,
            message.line,
            message.side === "base" ? "base" : "head",
          );
        }
        return;

      case "setViewed": {
        const paths: string[] = message.paths ?? [];
        const next = new Set(ui.viewed);
        for (const path of paths) {
          if (message.viewed === true) next.add(path);
          else next.delete(path);
        }
        ui.viewed = next;
        return;
      }

      case "setChanged":
        ui.changedSinceViewed = new Set<string>(message.paths ?? []);
        return;
    }
  });
}
