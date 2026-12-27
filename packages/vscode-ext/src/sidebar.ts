import {
  DARK_THEME,
  LIGHT_THEME,
  type ChangeGraph,
  type LocalBranch,
  type PullRequestSummary,
  type Theme,
} from "@odin/core";
import { fileIcons, withFolderIcons } from "./file-icons.js";
import {
  renderSidebar,
  sidebarTokens,
  type Query,
  type SidebarModel,
} from "@odin/webview";
import * as vscode from "vscode";

import { printsOf } from "./print.js";

import { changeView, partOf, pickerView } from "@odin/webview";
import type { SeenStore } from "./seen.js";
import type { SettingsStore } from "./settings.js";
import type { Fresh } from "./views.js";
import type { ViewedStore } from "./viewed.js";

/**
 * What the list is asking the forge for.
 *
 * Declared beside the components that draw the question, and re-exported here
 * because the extension asks it: the command that fetches pull requests takes
 * one of these, and it should be the same type the view sends.
 */
export type { Query };

/**
 * The change as a list, rendered as a webview rather than a tree.
 *
 * A tree item's description is plain text: the editor gives no way to colour
 * part of a row, and a file decoration can only tint the whole row one colour.
 * That is not enough here — the counts need the diff's green and red, and a
 * file nothing could read needs a warning beside counts that are not warnings.
 * A webview gives up the native tree's affordances to get that, and in exchange
 * the sidebar and the canvas end up drawn from the same palette.
 *
 * What this class does *not* do any more is build markup. It reads the
 * repository, answers what the view asks of the editor, and hands the view
 * everything it needs as one object; the drawing is the same Svelte components
 * the panel is built from, rendered here to text and woken up over there.
 */
export class ChangeSidebar implements vscode.WebviewViewProvider {
  static readonly viewType = "odin.changes";

  private view: vscode.WebviewView | undefined;
  private graph: ChangeGraph | undefined;
  private pulls: PullRequestSummary[] = [];
  private branch = "";
  /** Which repository the list belongs to, for looking up what was read. */
  private repo = "";
  /** Who is reading, so the list can lead with what is waiting on them. */
  private viewer = "";
  pick: (number: number, run: () => Promise<unknown>) => Promise<unknown> = (_number, run) => run();

  /** What the list last asked the forge for. */
  private asked: Query = { state: "open", author: "" };
  /** Whether the forge answered at all, as opposed to answering with nothing. */
  private reached = true;
  /** Something is being fetched, and the view says so rather than sitting blank. */
  private loading = false;
  /** The part of the change the panel is showing, when it is showing one. */
  private part: Set<string> | undefined;
  /**
   * The file the reader is standing on in the drawing, as the panel reports it.
   *
   * Kept here as well as sent across, because the reader has not moved on the
   * canvas while a reading is rebuilt — so nothing would follow to say where
   * they are, and a reading drawn without it would take the mark off the row
   * until they next panned.
   */
  private here = "";
  /** Files of the whole change that also moved in the narrower view. */
  private fresh: Fresh | undefined;
  /** Whether the list of pull requests is showing over the change list. */
  private chooser = false;
  /**
   * Whether the document in the view is up and listening.
   *
   * Which decides how a redraw is delivered, and that is the whole of why it is
   * here. A view that has not said `ready` yet cannot be sent anything — a
   * message posted at a webview that is still parsing is dropped, with no error
   * and no second chance — so until it does, a new reading is handed over as a
   * fresh document. Afterwards it is sent, and the page applies it to itself.
   *
   * Set to false by every rebuild, because a rebuild is a new document that has
   * not said anything yet.
   */
  private woken = false;
  /**
   * What this machine has for each branch the list mentions.
   *
   * Empty until the first refresh answers, which is the honest default: with
   * nothing known, every row offers the plain checkout it always did rather
   * than a fold that might be lying about what is underneath it.
   */
  private local = new Map<string, LocalBranch>();
  /** What this view subscribed to, let go of when the view goes. */
  private readonly disposables: vscode.Disposable[] = [];

  /** Told when the list shows or hides untouched files, for the drawings to follow. */
  onUntouched: ((on: boolean) => void) | undefined;

  constructor(
    private readonly viewed: ViewedStore,
    private readonly seen?: SeenStore,
    private readonly settings?: SettingsStore,
  ) {}

  /** Whether the bar is on screen now. */
  shown(): boolean {
    return this.view?.visible === true;
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    // Said once at the start too, so the title bar is right before anything
    // has been opened rather than only after the first switch.
    this.announce();
    view.webview.options = { enableScripts: true, localResourceRoots: [] };

    view.webview.onDidReceiveMessage((message: {
      type: string;
      path?: string;
      edgeId?: string;
      paths?: string[];
      viewed?: boolean;
      number?: number;
      state?: string;
      author?: string;
      search?: string;
      where?: string;
    }) => {
      if (message.type === "open" && message.path) {
        void vscode.commands.executeCommand("odin.openFile", message.path);
        return;
      }
      if (message.type === "focus" && message.path) {
        void vscode.commands.executeCommand("odin.focusFile", message.path);
        return;
      }
      if (message.type === "follow" && message.edgeId) {
        const edge = this.graph?.edges.find((e) => e.id === message.edgeId);
        const target = this.graph?.nodes.find((n) => n.id === edge?.to.nodeId);
        if (!edge || !target) return;
        void vscode.commands.executeCommand("odin.followEdge", {
          toPath: target.path,
          toLine: edge.to.line,
          toSide: edge.to.side,
        });
        return;
      }
      if (message.type === "ready") {
        // The document is up, so from here on a redraw is a message rather than
        // another document.
        this.woken = true;
        void this.view?.webview.postMessage({ type: "loading", value: this.loading });
        return;
      }
      if (message.type === "setupGh") {
        void vscode.commands.executeCommand("odin.setupGitHubCli");
        return;
      }
      if (message.type === "review") {
        void vscode.commands.executeCommand("odin.review");
        return;
      }
      // The list was opened in full, and the drawing hides test files on a
      // setting of its own. Nothing is sent the other way: shutting the list is
      // not a request to take anything out of the picture.
      if (message.type === "showTests") {
        void vscode.commands.executeCommand("odin.showTests");
        return;
      }
      if (message.type === "showUntouched") {
        const on = message.value !== false;
        void this.settings?.merge({ showUntouched: on });
        this.onUntouched?.(on);
        return;
      }
      if (message.type === "viewed" && message.paths) {
        this.viewed.set(message.paths, message.viewed === true, this.graph ? printsOf(this.graph) : undefined);
        return;
      }
      // A different question for the forge, rather than a search of the answer.
      if (message.type === "asked") {
        this.asked = {
          state: (message.state ?? this.asked.state) as Query["state"],
          author: message.author ?? this.asked.author,
          search: message.search ?? this.asked.search ?? "",
        };
        this.render();
        void vscode.commands.executeCommand("odin.askForPulls", this.asked);
        return;
      }
      if (message.type === "checkout" && typeof message.number === "number") {
        void vscode.commands.executeCommand("odin.checkout", message.number);
        return;
      }
      // One of the two readings of a change whose local copy has moved. Neither
      // switches branches: reading is not the same act as taking the work over,
      // and a list press should not move a working tree.
      if (message.type === "checkoutLocal" && typeof message.number === "number") {
        const number = message.number;
        void this.pick(number, () => Promise.resolve(vscode.commands.executeCommand("odin.checkoutLocal", number)));
        return;
      }
      if (message.type === "read" && typeof message.number === "number") {
        const number = message.number;
        const command =
          message.where === "since"
            ? "odin.readSince"
            : message.where === "origin"
              ? "odin.readOrigin"
              : "odin.readLocal";
        void this.pick(number, () => Promise.resolve(vscode.commands.executeCommand(command, number)));
        return;
      }
      // Back to the chooser. The graph is only dropped from this view — the
      // panel keeps the one it is showing, so stepping back to look at the
      // list does not throw away the reading it took to get here.
      if (message.type === "chooser") {
        this.showChooser();
      }
    });

    /*
     * The palette, which is the one part of the document a redraw cannot carry.
     *
     * It is a stylesheet in the head rather than anything a component draws, so
     * a page kept alive across every reading would hold the theme it was built
     * in for as long as it lived. Sent as its own message for the same reason
     * the readings are: a reader's folds and filter are not something to spend
     * on a change of colour.
     */
    vscode.window.onDidChangeActiveColorTheme(() => {
      void this.view?.webview.postMessage({ type: "tokens", css: this.tokens() });
    }, undefined, this.disposables);
    view.onDidDispose?.(() => {
      for (const one of this.disposables) one.dispose();
      this.disposables.length = 0;
      this.woken = false;
    });

    this.rebuild();
  }

  /**
   * Narrows the list to one part of the change.
   *
   * The panel splits a large change into the pieces that do not reach each
   * other, and a list showing forty files while the drawing shows five is two
   * answers to the same question. Undefined means all of it again.
   */
  setPart(paths: string[] | undefined): void {
    this.part = paths ? new Set(paths) : undefined;
    if (this.graph) this.render();
  }

  /** The orange dots, which arrive after the graph when the forge is asked. */
  setFresh(fresh: Fresh | undefined): void {
    this.fresh = fresh;
    if (this.graph && !this.chooser) this.render();
  }

  setGraph(graph: ChangeGraph | undefined): void {
    this.graph = graph;
    // A new graph is a new set of parts, so whatever was open is gone.
    this.part = undefined;
    // A graph that has just arrived is the thing to look at.
    if (graph) this.chooser = false;
    this.announce();
    this.render();
  }

  /**
   * Back to the list of pull requests, from the view's own title bar.
   *
   * The change list is set aside rather than thrown away: stepping over to see
   * what else is open should not cost the reading it took to get here, and the
   * way back is one press.
   */
  showChooser(): void {
    this.chooser = true;
    this.announce();
    this.render();
  }

  /**
   * The change this list was of has been closed, and there is no other.
   *
   * Deliberately not `showChooser`, which sets the change aside and keeps the
   * way back: here there is nothing to go back to. A reader who closes a review
   * has decided they are done with it, and a bar that goes on listing its
   * files, its references and its progress is describing a reading that exists
   * nowhere else in the window — with rows that open files of a change nobody
   * is looking at, and a button back to a drawing that has been shut.
   *
   * So the change is dropped rather than put down, and what is left is the pull
   * requests to choose from, which is what the bar holds before anything has
   * been opened.
   */
  forgetChange(): void {
    this.graph = undefined;
    this.part = undefined;
    this.chooser = true;
    this.announce();
    this.render();
  }

  /** And back again, to the change list that is still there. */
  showChanges(): void {
    if (!this.graph) return;
    this.chooser = false;
    this.announce();
    this.render();
  }

  /**
   * What the title bar is allowed to offer.
   *
   * Two facts, because the bar needs both: whether there is a change list to
   * go back to at all, and whether the reader is currently looking at it.
   */
  private announce(): void {
    void vscode.commands.executeCommand(
      "setContext", "odin.hasGraph", Boolean(this.graph),
    );
    void vscode.commands.executeCommand(
      "setContext", "odin.onChooser", this.chooser || !this.graph,
    );
  }

  /** The pull requests to choose from before a graph has been built. */
  setPullRequests(
    pulls: PullRequestSummary[],
    branch: string,
    repo = "",
    viewer = "",
    reached = true,
    local: Map<string, LocalBranch> = new Map(),
  ): void {
    this.local = local;
    this.reached = reached;
    this.pulls = pulls;
    this.branch = branch;
    this.repo = repo;
    this.viewer = viewer;
    if (!this.graph || this.chooser) this.render();
  }

  /**
   * Whether a fetch is in flight.
   *
   * Its own message rather than a redraw: the list under it is still the last
   * good one, and there is nothing to work out again for a bar that is either
   * running or not. Kept on the instance too, so a view resolved mid-fetch
   * comes up with the bar already running.
   */
  setLoading(on: boolean): void {
    this.loading = on;
    void this.view?.webview.postMessage({ type: "loading", value: on });
  }

  setFileIcons(): void {
    this.render();
  }

  /** Untouched files shown or hidden from a drawing, without redrawing the list. */
  setUntouched(on: boolean): void {
    void this.view?.webview.postMessage({ type: "showUntouched", value: on });
  }

  /** Reflects a change made elsewhere, without redrawing the list. */
  apply(paths: string[], viewed: boolean): void {
    void this.view?.webview.postMessage({ type: "setViewed", paths, viewed });
  }

  /**
   * Where the reader has got to in the drawing, so the list can mark the row.
   *
   * Its own message rather than a redraw, because of how often it changes: every
   * time a card passes under the middle of the canvas. Sending the whole reading
   * for each would be the list rebuilt several times a gesture, to move one
   * mark.
   */
  setHere(path: string): void {
    if (path === this.here) return;
    this.here = path;
    void this.view?.webview.postMessage({ type: "here", path });
  }

  /**
   * The change as the list should show it: all of it, or one part.
   *
   * An edge is kept only when both of its ends are in the part, so the
   * references under a file are the ones the reader can actually follow from
   * where they are.
   */
  private showing(): ChangeGraph | undefined {
    if (!this.graph || this.chooser) return undefined;
    return partOf(this.graph, this.part ? [...this.part] : undefined);
  }

  /** Everything the view is drawn from, as one object it can be handed. */
  private model(): SidebarModel {
    const graph = this.showing();
    const shown = this.settings?.read()?.fileIcons !== false;
    const icons = graph && shown ? fileIcons(graph.nodes.map((node) => node.path)) : undefined;
    const change = graph ? changeView(graph, (path) => this.viewed.has(path), this.here, this.fresh) : undefined;
    return {
      ...(icons ? { fileIcons: icons } : {}),
      loading: this.loading,
      showUntouched: this.settings?.read()?.showUntouched !== false,
      ...(change ? { change: { ...change, tree: withFolderIcons(change.tree, icons) } } : {}),
      picker: pickerView(
        this.pulls,
        this.branch,
        (pr) => this.seen?.movedOn(this.repo, pr.number, pr.headSha) === true,
        this.viewer,
        this.asked,
        this.reached,
        (pr) => this.local.get(pr.branch),
      ),
    };
  }

  /**
   * The list redrawn, in place wherever there is a page to redraw in place.
   *
   * A reading is rebuilt on every watched save, and each rebuild used to assign
   * a new document to the view: the components came back as text, the bundle
   * woke up again, and everything the reader had arranged in the strip went
   * with the old document — the references they had unfolded under a file, how
   * far down the list they had scrolled, what they had typed in the filter. On
   * a live reading that is a strip that resets itself every few seconds, which
   * is most of a change the reader cannot keep their place in.
   *
   * So the model is sent instead and the page applies it to itself. The
   * components are already drawn from one object and watching it, which is what
   * makes this a message rather than a rewrite: the rows that changed redraw,
   * the rest are left exactly as they are, and nothing that is not in the model
   * is touched at all.
   *
   * A fresh document is still the answer when there is no live one to send to —
   * the view has just resolved, or the editor has rebuilt it — because a
   * message posted at a document that is not listening is dropped silently.
   */
  private render(): void {
    if (!this.view) return;
    if (!this.woken) {
      this.rebuild();
      return;
    }
    void this.view.webview.postMessage({ type: "model", model: this.model() });
  }

  /** A whole new document, which is what the view is first given. */
  private rebuild(): void {
    if (!this.view) return;
    // Whatever it had said about itself belongs to the document being replaced.
    this.woken = false;
    this.view.webview.html = renderSidebar(this.model(), this.theme());
  }

  private theme(): Theme {
    const dark =
      vscode.window.activeColorTheme.kind === vscode.ColorThemeKind.Dark ||
      vscode.window.activeColorTheme.kind === vscode.ColorThemeKind.HighContrast;
    return dark ? DARK_THEME : LIGHT_THEME;
  }

  /** The palette as a stylesheet, for a page that is staying where it is. */
  private tokens(): string {
    return sidebarTokens(this.theme());
  }
}

export { changeView, pickerView };
