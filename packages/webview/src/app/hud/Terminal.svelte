<!--
  One agent's session, as it prints.

  Read-only, and that is a rule rather than an omission. Every message to an
  agent goes through the comment composer, so that every instruction it was ever
  given is in a thread somebody can audit later. A box here that accepted typing
  would be a second channel with no record of itself, and the conversation would
  stop being the whole story the moment anybody used it.

  What is shown is the log, not the message: the reply an agent settled on is in
  the thread, and this is the working-out — tool calls, warnings, and whatever
  it printed on the way past.
-->
<script lang="ts">
  import { tick } from "svelte";

  import { markOf } from "@odin/core/agents/marks.js";
  import { stepOf, tidy } from "./steps.js";
  import { showRemark } from "../canvas/camera.svelte.js";
  import { sideOf } from "../marks/marks.js";
  import Editor from "../panels/Editor.svelte";
  import { initialsOf, threadsOf } from "../panels/Thread.svelte";
  import { clockOf } from "@odin/core/agents/deltas.js";
  import { nameOf, picturesNamed, saidOf } from "../pictures.js";
  import { pictured } from "../pictured.svelte.js";
  import { model, notify, settings, ui } from "../state.svelte.js";
  import Cli from "./Cli.svelte";
  import "./announcer.svelte.js";
  import { askCommands, isCommand, slash, suggestions, typingCommand } from "./slash.svelte.js";
  import Ledger from "./Ledger.svelte";
  import Narrated from "./Narrated.svelte";
  import Lessons from "../tour/Lessons.svelte";
  import { tourPanel } from "../tour/panel.svelte.js";
  import { tour } from "../tour/state.svelte.js";
  import { reflectPrompt } from "../tour/reflect.js";
  import { placeOf, withFrame } from "../tour/attached.js";
  import { grouped, shownAs } from "./models.js";
  import { narration } from "./narrator.svelte.js";
  import { showPicture } from "./picture.svelte.js";
  import Proc from "./Proc.svelte";
  import { procs, shortCommand, usageOf } from "./processes.svelte.js";
  import { undock } from "./undock.svelte.js";

  let {
    id,
    name,
    cramped = false,
    cap,
  }: {
    id: string;
    name: string;
    /**
     * There is not enough of the column left to give this one a readable log.
     *
     * Folded rather than squeezed: a second agent used to be handed whatever
     * the first had not taken, which on a short window is eleven pixels of log
     * under a title nobody can read. A bar says the same thing honestly — this
     * agent is here, press to read it — and the reader's own folding setting is
     * left alone, so the log opens by itself when there is room again.
     */
    cramped?: boolean;
    /**
     * The tallest this one may be, which is the column's share rather than its
     * own preference.
     *
     * Without it the first log takes the height it wants and the ones under it
     * take what is left, which on a short window is nothing at all.
     */
    cap?: number;
  } = $props();

  const mark = markOf(id);

  /**
   * How long the log may lag the process.
   *
   * Long enough that a burst of output is one redraw rather than fifty, short
   * enough that it still reads as watching something happen.
   */
  const SETTLE = 250;
  const text = $derived(ui.transcripts[id] ?? "");

  /**
   * The transcript as the reader sees it, a few times a second rather than a
   * few hundred.
   *
   * What draws this is the same component that draws a comment: markdown, with
   * fenced code sent to the host to be coloured by the grammars the cards are
   * drawn with. That is what makes an agent's output readable — these tools
   * write markdown, and a wall of asterisks and backticks is what it looks like
   * unparsed.
   *
   * It is also why this cannot follow the stream directly. Every chunk that
   * arrives would re-parse the whole log and ask the host to colour every code
   * block in it again, and chunks arrive by the hundred. A trailing beat costs
   * a fifth of a second of freshness on a log that takes minutes.
   */
  let shown = $state("");
  let settling: ReturnType<typeof setTimeout> | undefined;

  $effect(() => {
    const latest = text;
    if (settling) return;
    // The first chunk lands immediately; the ones behind it wait for the beat.
    if (shown === "") {
      shown = latest;
      return;
    }
    settling = setTimeout(() => {
      settling = undefined;
      shown = ui.transcripts[id] ?? "";
    }, SETTLE);
  });

  $effect(() => () => {
    if (settling) clearTimeout(settling);
  });
  const working = $derived(ui.busyAgents.has(id));

  /**
   * What is written and waiting, as far as this terminal is concerned.
   *
   * A message addressed to an agent can only be taken by that agent, so it
   * belongs in that agent's terminal and nowhere else. One addressed to nobody
   * goes to whoever is free first, which is not knowable until it happens — so
   * it is shown in every terminal, because every one of them might be the one
   * that takes it. Showing it in none was the state before this, and the reader
   * had nowhere at all to see that four questions were stacked up behind the
   * one they were watching.
   */
  const waiting = $derived(
    ui.queued.filter((ask) => ask.addressee === undefined || ask.addressee === id),
  );

  /**
   * The session so far, asked for once when the terminal appears.
   *
   * A terminal opened halfway through a turn — or after a window reload — has
   * whatever streamed in since it opened, which is the middle of a sentence.
   * The host has the whole of it.
   */
  let asked = $state(false);
  $effect(() => {
    if (asked) return;
    asked = true;
    notify("agentTranscript", { agent: id });
  });

  /**
   * Following the output, unless the reader has scrolled away from it.
   *
   * A log that jumps to the bottom while somebody is reading further up is a
   * log that cannot be read at all — which is the state it is in for exactly as
   * long as the turn it is showing, and that is the whole time anybody wants to
   * look at it.
   */
  let pane = $state<HTMLElement | null>(null);

  /* This agent is the one making the sound: a block of its log read aloud, or the tour it plays. */
  const sounding = $derived(
    Boolean(narration.current && pane?.contains(narration.current)) ||
      (tour.speaking && (settings.terminals ?? [])[0] === id),
  );
  let following = $state(true);

  function scrolled(): void {
    if (!pane) return;
    const room = pane.scrollHeight - pane.scrollTop - pane.clientHeight;
    following = room < 24;
  }

  $effect(() => {
    // Read so the effect runs when more is drawn. What matters here is what
    // the box actually holds, which is the settled copy rather than the stream.
    shown.length;
    if (!pane || !following) return;

    /*
     * Straight away, and not inside an animation frame.
     *
     * An effect already runs after the document has been updated, so the box
     * is its full height by the time this reads it. Deferring to a frame looked
     * more careful and was less reliable: a frame is only guaranteed before a
     * paint, and a view nobody is looking at — a hidden tab, a window behind
     * another — may not paint for minutes. The log then sat wherever it was
     * when the reader last looked at it, which is indistinguishable from an
     * agent that has stopped printing.
     */
    pane.scrollTop = pane.scrollHeight;
  });

  /**
   * How much this agent may do without being asked.
   *
   * Per agent, and here rather than in the list, because this is the window
   * where somebody is watching what it actually does — which is the moment the
   * question "should it be allowed to do that" comes up.
   */
  const LADDER: { level: string; label: string; why: string }[] = [
    { level: "read", label: "Read", why: "Looks and reports. Changes nothing." },
    { level: "ask", label: "Ask", why: "Stops for approval — which has nowhere to go here." },
    { level: "edits", label: "Edit", why: "Writes files in this checkout. Asks before running commands." },
    { level: "full", label: "Full", why: "Writes files and runs commands. No sandbox, no confirmation." },
  ];

  /** Only the rungs this tool has a word for. */
  const rungs = $derived(new Set(ui.rungs[id] ?? ["ask"]));
  const wanted = $derived(settings.agency?.[id] ?? "edits");

  /**
   * Which of this agent's two records is showing.
   *
   * Not a setting. Which of these a reader wants is a question about the minute
   * they are in — watching a turn, or checking what came out of one — and a
   * choice that survived a reload would put them back on a ledger when what
   * they opened the window for was to see whether anything is happening.
   */
  let tab = $state<"log" | "ledger" | "tour" | "cli" | `proc:${number}`>("log");
  const mine = $derived(procs.lists[id] ?? []);
  const opened = $derived(tab.startsWith("proc:") ? mine.find((one) => `proc:${one.pid}` === tab) : undefined);

  $effect(() => {
    notify("procWatch");
  });

  $effect(() => {
    if (tab.startsWith("proc:") && !opened) tab = "log";
  });

  $effect(() => {
    const swapped = (event: MessageEvent) => {
      const message = event.data as { type?: string; agent?: string; from?: number; to?: number };
      if (message?.type === "procReplaced" && message.agent === id && tab === `proc:${message.from}`) tab = `proc:${message.to}`;
    };
    window.addEventListener("message", swapped);
    return () => window.removeEventListener("message", swapped);
  });

  function removeProc(pid: number): void {
    if (tab === `proc:${pid}`) tab = "log";
    notify("procRemove", { pid });
  }

  const askedInCli = $derived(ui.cliAsking.includes(id));

  $effect(() => {
    if (askedInCli) tab = "cli";
  });

  /*
   * Turned to the Tour tab when somewhere else asked for it for this agent —
   * the bar's "Give me a tour" — and the ask is taken off the board so it is
   * answered once.
   */
  $effect(() => {
    if (tourPanel.wanted !== id) return;
    tab = "tour";
    tourPanel.wanted = null;
  });

  /* A frame attached from the player: the log opened on it, the box ready to answer it. */
  $effect(() => {
    if (tourPanel.discussing !== id) return;
    tourPanel.discussing = null;
    touring = false;
    tab = "log";
    queueMicrotask(() => askBox?.focus());
  });

  /**
   * Everything that has changed in this checkout, which is what the tab counts.
   *
   * Every change rather than this agent's, because that is what the list holds:
   * it is built from the file watcher, which sees an agent, a formatter and the
   * reader's own hands identically. A count of one tool's admitted edits beside
   * a list of every edit would be two different facts under one number.
   */
  const wrote = $derived(ui.written);

  /**
   * What this agent is actually on, which is not always what was asked for.
   *
   * A tool with no word for a rung is passed no flag for it and behaves as it
   * does by default, which is to ask. Showing the asked-for rung as though it
   * had taken would be a control that reads as set and is not — and the whole
   * reason this is per agent is that the tools differ.
   */
  const level = $derived(rungs.has(wanted) ? wanted : "ask");

  function allow(next: string): void {
    settings.agency = { ...(settings.agency ?? {}), [id]: next as never };
  }

  /**
   * What this agent is stopped on, asked here as well as in its thread: the
   * console is where the reader is watching it, and an approval only the
   * thread can answer is an agent that looks frozen.
   */
  const pending = $derived(
    (model.current.comments ?? []).filter(
      (comment) => comment.local && comment.agent === id && comment.approval?.state === "waiting",
    ),
  );

  function decide(approvalId: string, yes: boolean, tool: string | undefined): void {
    if (yes && tool === "ExitPlanMode" && rungs.has("edits") && (level === "read" || level === "ask")) {
      allow("edits");
    }
    notify("answerApproval", { id: approvalId, allow: yes });
  }

  /** The agent critiques its own change through the tour, read-only, and stops at a plan. */
  function reflect(): void {
    if (!tour.data) return;
    if (rungs.has("read")) allow("read");
    tab = "log";
    const said = reflectPrompt(tour.data);
    notify("askAgents", { body: said, to: id, self: { name, label: "Self reflect based on the tour" } });
  }

  /**
   * Which model this agent runs on.
   *
   * Beside the rungs, because it is the same kind of decision and the same
   * person makes it: what this agent may do, and what it is. The tools differ
   * about what they will accept, so what is offered comes from the host —
   * what the tool itself printed when asked, or the aliases it publishes — and
   * a tool that cannot be told at all is offered nothing rather than a control
   * that sets something it never hears.
   */
  const offered = $derived(ui.models[id] ?? []);
  const runsOn = $derived(settings.model?.[id] ?? "");
  const inUse = $derived(ui.modelsInUse[id]);

  /**
   * What the dropdown holds, which is not only what the tool published.
   *
   * The name the reader is on comes first among the names even when the tool
   * never offered it: two of these tools publish no names at all and take
   * whatever they are given, so a choice typed in last week would otherwise
   * vanish from the list that is meant to be showing it.
   */
  const choices = $derived(
    runsOn && !offered.includes(runsOn) ? [runsOn, ...offered] : offered,
  );

  /** Typing a name the tool never published, which is how most of them work. */
  let naming = $state(false);
  let typed = $state("");

  /** The marker for that entry. Not a model name, and could not be one. */
  const OTHER = "\u0000other";

  function runOn(name: string): void {
    settings.model = { ...(settings.model ?? {}), [id]: name };
  }

  function picked(name: string): void {
    if (name === OTHER) {
      typed = runsOn;
      naming = true;
      return;
    }
    naming = false;
    runOn(name);
  }

  /** The typed name, taken as a name: trimmed, and nothing else done to it. */
  function takeTyped(): void {
    runOn(typed.trim());
    naming = false;
  }

  /** The conversation this agent is carrying here, when it is carrying one. */
  const conversation = $derived(ui.sessions[id] ?? "");
  const named = $derived(ui.labels[id] ?? "");

  /** Renaming, which is Odin's name for it rather than the tool's. */
  let renaming = $state(false);
  let draft = $state("");

  function startRename(): void {
    draft = named;
    renaming = true;
  }

  function commit(): void {
    renaming = false;
    notify("renameSession", { agent: id, name: draft });
  }

  /* ---------------------------------------------------- asking about it all */

  /**
   * A question with no line under it.
   *
   * Architecture, naming, where a thing belongs, whether two files should be
   * one: real questions about a change that no passage in it is the right place
   * for. This is the box for those, and it does exactly what a comment does —
   * the text is written into the conversation as a remark first, and the agent
   * is handed the remark. Nothing reaches an agent that is not in the record.
   */
  let prompt = $state("");

  /**
   * The box is as tall as what is written in it.
   *
   * It was one row with a cap, which is two different failures at once: a
   * question of three lines was read through a slot two lines high, and the
   * slot scrolled — so the line somebody was in the middle of typing sat half
   * cut off against the top edge. A textarea has no opinion about its own
   * content height, so it is measured and set.
   *
   * Reset to `auto` before measuring, because `scrollHeight` on an element with
   * a height already set is that height, not the height it needs: without it
   * the box grows and never shrinks again.
   */
  const TALLEST = 132;
  let askBox = $state<HTMLTextAreaElement | null>(null);

  function grow(): void {
    const box = askBox;
    if (!box) return;
    box.style.height = "auto";
    /*
     * The content, plus the border the content is measured without.
     *
     * `scrollHeight` is the padding box: it counts the text and the padding and
     * stops at the border. The box is `border-box`, so a height taken straight
     * from it is two pixels short of holding what it was measured from — and a
     * box two pixels short of its own content scrolls, which puts a line half
     * behind the top edge exactly as somebody is typing it. Measured: `clipped`
     * went from 2 at every size to 0.
     *
     * Rounded up for the same reason: a fractional height leaves the last line
     * a fraction short, and the browser makes that up by scrolling.
     */
    const edges = box.offsetHeight - box.clientHeight;
    const needed = Math.ceil(box.scrollHeight) + edges;
    box.style.height = `${Math.min(needed, TALLEST)}px`;
    // Past the cap it scrolls, and only then: a box that always scrolls hides
    // the first line of everything ever written in it.
    box.style.overflowY = needed > TALLEST ? "auto" : "hidden";
  }

  // Sizes on every change of the text, including the one that empties it after
  // a message is sent — a box left three lines tall with nothing in it reads as
  // a box that has swallowed something.
  $effect(() => {
    prompt;
    grow();
  });

  /**
   * Pictures on their way to the agent, shown while they are on their way.
   *
   * A screenshot is the fastest way to say what is wrong with something drawn
   * — a layout that is off, a chart that is unreadable, an error dialog — and
   * every one of these tools can look at one. Pasting into the box did nothing
   * at all before this: a textarea takes the text on the clipboard and drops
   * the rest without a word, so the reader pasted, saw an empty box, and had
   * no way to tell whether it had failed or whether nothing had been copied.
   *
   * Held as data URIs because that is what the page can draw. They travel to
   * the host on send and become files there, since an agent takes a path.
   */
  let pasted = $state<{ id: number; url: string; name: string }[]>([]);
  let nextImage = 0;

  /** One picture, read into something the page can draw. */
  function keep(file: File): void {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result ?? "");
      if (!url.startsWith("data:image/")) return;
      pasted = [...pasted, { id: ++nextImage, url, name: file.name || "pasted" }];
    };
    reader.readAsDataURL(file);
  }

  function paste(event: ClipboardEvent): void {
    const items = [...(event.clipboardData?.items ?? [])].filter((item) =>
      item.type.startsWith("image/"),
    );
    if (items.length === 0) return;

    /*
     * The pictures are taken and the text is left alone.
     *
     * Copying from a browser puts both on the clipboard, and this used to call
     * `preventDefault` the moment it saw a picture — which stopped the box
     * receiving the words that came with it. The comment beside it said the
     * text must still be pasted; the line under the comment stopped it. So
     * nothing is prevented: the box takes the text the way it always does, and
     * the pictures are lifted out alongside.
     */
    for (const item of items) {
      const file = item.getAsFile();
      if (file) keep(file);
    }
  }

  /**
   * Control-V, which on this machine is not the paste key and is used as one
   * anyway.
   *
   * A reader who has spent the afternoon in a terminal reaches for control-V
   * out of habit, and everything else they talk to takes it. macOS does not:
   * the key is command-V, and control-V produces no paste event at all, so the
   * box did nothing and there was nothing on screen to say why.
   *
   * Read from the clipboard directly, since there is no event carrying it.
   * Both the pictures and the text, because nothing else is going to put them
   * in — this is the whole of the paste rather than a supplement to one.
   */
  async function pasteByHand(): Promise<void> {
    try {
      const items = await navigator.clipboard.read();
      let said = "";
      for (const item of items) {
        const picture = item.types.find((type) => type.startsWith("image/"));
        if (picture) {
          const blob = await item.getType(picture);
          keep(new File([blob], "pasted", { type: picture }));
          continue;
        }
        if (item.types.includes("text/plain")) {
          said += await (await item.getType("text/plain")).text();
        }
      }
      if (said) insert(said);
    } catch {
      /*
       * Refused, or nothing on it.
       *
       * A webview may be denied the clipboard outright, and there is nothing to
       * be done about that from here — command-V still works, because that one
       * the browser handles itself.
       */
    }
  }

  /** Text put in at the caret, the way a paste would have put it. */
  function insert(said: string): void {
    const box = askBox;
    if (!box) {
      prompt += said;
      return;
    }
    const from = box.selectionStart ?? prompt.length;
    const to = box.selectionEnd ?? from;
    prompt = prompt.slice(0, from) + said + prompt.slice(to);
    const caret = from + said.length;
    // After the value has been written back, or the selection is set on a box
    // that is about to be re-rendered with the old text and thrown away.
    void tick().then(() => {
      box.focus();
      box.selectionStart = caret;
      box.selectionEnd = caret;
    });
  }

  /** Named for what it does to the picture, not the pointer: `drop` is taken
      by the end of a resize drag, a few hundred lines down. */
  let lifting = $state<number | null>(null);
  let dropBefore = $state<number | null>(null);

  function dropQueued(target: number): void {
    const from = lifting;
    lifting = null;
    dropBefore = null;
    if (from === null || from === target) return;
    const ids = waiting.map((one) => one.id).filter((one) => one !== from);
    ids.splice(ids.indexOf(target), 0, from);
    const byId = new Map(ui.queued.map((one) => [one.id, one]));
    const rest = ui.queued.filter((one) => !ids.includes(one.id));
    ui.queued = [...ids.map((one) => byId.get(one)!).filter(Boolean), ...rest];
    notify("reorderQueue", { ids });
  }

  function editQueued(ask: { id: number; body: string }): void {
    let text = ask.body;
    const back: { id: number; url: string; name: string }[] = [];
    for (const path of picturesNamed(ask.body)) {
      const url = pictured(path);
      if (!url) continue;
      const written = new RegExp(`!\\[[^\\]]*\\]\\(${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\)`, "g");
      text = text.replace(written, "");
      back.push({ id: ++nextImage, url, name: nameOf(path) });
    }
    notify("cancelAsk", { id: ask.id });
    const said = text.trim();
    prompt = prompt.trim() ? `${prompt.trimEnd()}\n\n${said}` : said;
    pasted = [...pasted, ...back];
    askBox?.focus();
  }

  function unpaste(id: number): void {
    pasted = pasted.filter((one) => one.id !== id);
  }

  const commandQuery = $derived(typingCommand(prompt));
  const commandChoices = $derived(
    commandQuery === undefined ? [] : suggestions(slash.commands[id] ?? [], commandQuery),
  );
  let commandAt = $state(0);
  let commandsShut = $state(false);
  const choosingCommand = $derived(commandChoices.length > 0 && !commandsShut);

  $effect(() => {
    if (commandQuery !== undefined) askCommands(id);
    commandAt = 0;
    commandsShut = false;
  });

  function runCommand(text: string): void {
    prompt = "";
    tab = "cli";
    notify("cliSend", { agent: id, text });
  }

  function send(): void {
    let said = prompt.trim();
    if (isCommand(said) && pasted.length === 0 && !tour.attached) {
      runCommand(said);
      return;
    }
    // A picture on its own is a message: "look at this" is the whole of what a
    // reader usually means by pasting one.
    if (!said && pasted.length === 0) return;
    const frame = tour.attached;
    if (frame) said = withFrame(said, frame);
    tour.attached = null;
    const images = pasted.map((one) => ({ name: one.name, data: one.url }));
    pasted = [];
    prompt = "";
    /*
     * No path and no line, and addressed to this agent.
     *
     * The address is the box itself: somebody typing into Claude's terminal is
     * talking to Claude, and writing `@Codex` in the text still overrules it —
     * that is the reader saying so in as many words, and the words win.
     */
    notify("askAgents", {
      body: said,
      to: id,
      ...(frame?.file && frame.start
        ? {
            path: frame.file,
            line: frame.end ?? frame.start,
            startLine: frame.start,
            side: frame.side === "base" ? "LEFT" : "RIGHT",
          }
        : {}),
      ...(images.length > 0 ? { images } : {}),
    });
  }

  /* ------------------------------------------------------------ its size */

  /**
   * How much room a log needs, which is not something to decide for somebody.
   *
   * The box is anchored to the bottom right, so the two edges that face the
   * drawing are the ones that move: pulling the left edge left widens it,
   * pulling the top edge up makes it taller. The other two are against the
   * window and have nothing to give.
   *
   * One size for every terminal, because they stack in a column against one
   * edge and differing widths would be a ragged line down the side of the
   * picture.
   */
  const LEAST = { width: 240, height: 140 };

  let dragging = $state<{
    edge: "left" | "top" | "corner";
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>(null);

  function grab(edge: "left" | "top" | "corner", event: PointerEvent): void {
    event.preventDefault();
    event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    dragging = {
      edge,
      x: event.clientX,
      y: event.clientY,
      width: settings.terminalWidth ?? 360,
      height: settings.terminalHeight ?? 320,
    };
  }

  function drag(event: PointerEvent): void {
    if (!dragging) return;
    const held = dragging;
    // Away from the anchored corner is bigger, which is why both are negated:
    // the box grows leftwards and upwards because it is pinned bottom-right.
    if (held.edge !== "top") {
      settings.terminalWidth = Math.max(
        LEAST.width,
        Math.min(held.width - (event.clientX - held.x), Math.round(window.innerWidth * 0.8)),
      );
    }
    if (held.edge !== "left") {
      settings.terminalHeight = Math.max(
        LEAST.height,
        Math.min(held.height - (event.clientY - held.y), Math.round(window.innerHeight * 0.9)),
      );
    }
  }

  function drop(event: PointerEvent): void {
    if (!dragging) return;
    dragging = null;
    (event.currentTarget as HTMLElement).releasePointerCapture?.(event.pointerId);
  }

  /**
   * The log, split into what the agent said and what Odin noted.
   *
   * Odin's own lines — the invocation, a conversation that could not be
   * resumed — were going through the markdown renderer along with everything
   * else, and markdown joins adjacent lines into one paragraph. So a note
   * landed mid-sentence in the agent's prose, in the same weight and the same
   * colour, reading as something the agent had said.
   *
   * Kept in order and kept in the log: they are the answer to "what was this
   * actually run with", which is the question they exist for. They are simply
   * not the agent talking, and are not drawn as though they were.
   */
  const ASKED = /^\[odin:ask (-?\d+)\] ?/;
  const STAMPED = /^\[odin:at ([^\]]+)\]$/;

  /**
   * The agent working, as opposed to the agent answering.
   *
   * Two marks, both put there by the reader of the stream: `…` for what it was
   * thinking and `→` for a tool it called. Everything else on standard output
   * is the agent talking.
   */
  const WORKING = /^\s*(…|→) /;

  const blocks = $derived.by(() => {
    const out: {
      kind: "note" | "asked" | "said" | "work";
      text: string;
      thread?: number;
      at?: string;
    }[] = [];
    let stamp: string | undefined;
    for (const line of shown.split("\n")) {
      const stamped = STAMPED.exec(line);
      if (stamped) {
        stamp = stamped[1];
        continue;
      }
      const asked = ASKED.exec(line);
      const kind = asked
        ? "asked"
        : line.startsWith("[odin]")
          ? "note"
          : WORKING.test(line)
            ? "work"
            : "said";
      const text = asked ? line.slice(asked[0].length) : line;
      const thread = asked ? Number(asked[1]) : undefined;

      const last = out[out.length - 1];
      if (last && last.kind === kind && last.thread === thread) {
        last.text += `\n${text}`;
      } else {
        out.push({ kind, text, ...(thread !== undefined ? { thread } : {}), ...(stamp ? { at: stamp } : {}) });
        stamp = undefined;
      }
    }
    return out
      // An invocation Odin used to write into the log. The host takes these out
      // on the way in now, but a page can be older than the host it is talking
      // to, and a line of flags in the middle of a conversation is noise either
      // way.
      .filter((block) => !(block.kind === "note" && /^\[odin\] \S+ --/m.test(block.text)))
      .filter((block) => block.text.trim().length > 0);
  });

  /** Where the reader last asked something, so only what answers it is news. */
  const lastAsked = $derived(blocks.findLastIndex((block) => block.kind === "asked"));

  /**
   * Back to the conversation this came from.
   *
   * Two halves, and I had only written the second. Naming the thread opens it
   * where its mark already is; the camera has to be asked separately to go
   * there, which is exactly what the list of threads does before it names one.
   * Without the flight, pressing a question in a log about a file on the far
   * side of the drawing opened a conversation nobody could see.
   *
   * The flight first, so the panel waits for it to land and appears where the
   * mark finally is rather than where it was as the drawing set off.
   */
  /** Who wrote the remark this block is quoting, and their face. */
  function asker(thread: number | undefined): { name: string; avatar: string; self: boolean } {
    const root = (model.current.comments ?? []).find(
      (comment) => Number(comment.id) === thread,
    );
    if (root?.selfAsked) return { name: root.author || name, avatar: "", self: true };
    return {
      name: root?.author || model.current.viewer || "",
      avatar: root?.avatar || model.current.viewerFace || "",
      self: false,
    };
  }

  /**
   * Whether a press landed on something inside the quote that presses itself.
   *
   * The same question the bar asks when it is folded, and for the same reason:
   * a block that is a button all over cannot also hold buttons unless it lets
   * theirs go first. What made it necessary here is the picture — a screenshot
   * in a quoted question is drawn as a button that opens the viewer, and
   * without this it opened the viewer *and* went to the conversation.
   */
  function its(event: Event): boolean {
    // Falsy when there is no `closest` to ask — a target that is not an element
    // is not a control, and a quote that answered "yes" to that would stop
    // responding to presses altogether.
    return Boolean((event.target as Element).closest?.("button, input"));
  }

  /** The remark a block is quoting, if the page still holds it. */
  function remarkOf(thread: number | undefined) {
    return (model.current.comments ?? []).find(
      (comment) => Number(comment.id) === thread,
    );
  }

  /**
   * Whether the turn this question asked for ever finished.
   *
   * `stopped` is something ending it from outside — the window went away
   * mid-turn. `failed` is the tool coming back with nothing. Both leave a
   * question standing with no answer under it, which is the only state here
   * worth offering to do something about.
   */
  function unfinished(thread: number | undefined): boolean {
    const task = remarkOf(thread)?.task;
    return task === "stopped" || task === "failed";
  }

  /**
   * Asks it again, as a new remark rather than by rerunning the old one.
   *
   * The thread is the record: a question asked twice was asked twice, and a
   * silent re-run would leave a conversation where an answer appeared under a
   * question that had already been marked as having failed to get one.
   */
  function again(thread: number | undefined): void {
    const root = remarkOf(thread);
    if (!root) return;
    notify("askAgents", {
      path: root.path,
      line: root.line,
      ...(root.startLine !== undefined && root.startLine < root.line
        ? { startLine: root.startLine }
        : {}),
      side: root.side,
      body: root.body,
      inReplyTo: Number(root.id),
    });
  }

  /**
   * Back to the conversation a line of the log came from.
   *
   * What is opened is the conversation, not the remark: a log writes the id of
   * the message it was given, which is often a reply somebody added to a thread
   * that started further up. The mark in the margin belongs to the root, and
   * the mark is what the panel hangs off.
   *
   * That is also where this was wrong. The id arrives from `[odin:ask -1]` as a
   * number and went into the page's "which conversation is open" slot as one,
   * while the mark holds the id the host sent — so `one.id === thread.id` was
   * comparing a number against whatever the host's id happens to be, the mark
   * never handed over its rectangle, and a conversation without a rectangle
   * does not open. The camera flew to the line and nothing appeared.
   *
   * Taking the id off the thread's own root means it is the same value by
   * construction, whatever its type.
   */
  function goTo(asked: number): void {
    const conversation = threadsOf(model.current.comments ?? []).find((one) =>
      one.comments.some((comment) => Number(comment.id) === asked),
    );
    if (!conversation) return;

    const root = conversation.root;
    showRemark(root.path, root.line, sideOf(root.side), root.wholeFile === true);
    ui.thread = { id: root.id, anchor: null };
  }

  /**
   * Folded to its head, rather than closed.
   *
   * Closing throws away the one thing worth keeping: that this agent is here,
   * what it may do, and what its conversation is called. A reader reading the
   * code an agent is changing wants all of that and none of the log.
   */
  /*
   * Folded while the drawing is still being built, whatever the setting says.
   *
   * A console opens to whatever height its log needs, and during the first
   * build that meant a wall of text growing over a page the reader has been
   * told is not ready — under a cover that is there to say exactly that. The
   * setting is not touched: this is about when the log unfolds, not about
   * whether the reader wants it folded, so it opens by itself the moment the
   * cover lifts.
   */
  /*
   * Folded for the length of a tour, without touching the setting.
   *
   * The tour is the thing being watched, and a log open beside it is a second
   * text competing with the subtitles. Unfolding by hand during the tour is
   * honoured until the tour ends; the next one folds it again.
   */
  let touring = $state(false);
  $effect(() => {
    touring = tour.active;
  });

  /* Playing again folds it again: the console opened during a pause gives the screen back. */
  $effect(() => {
    if (tour.active && tour.playing) touring = true;
  });

  const folded = $derived(
    ui.settling || cramped || touring || (settings.terminalsFolded ?? []).includes(id),
  );

  function fold(): void {
    if (touring) {
      touring = false;
      return;
    }
    /*
     * A console folded because there is no room for it opens by taking the
     * room, rather than by arguing with the arithmetic.
     *
     * The column keeps as many logs open as it can show properly and folds the
     * rest, so toggling this one's own setting would do nothing visible and
     * read as a dead bar. Moving it to the front of the column makes it one of
     * the ones that fit, and whichever was last folds in its place — which is
     * what a reader pressing it is asking for.
     */
    if (cramped) {
      const held = settings.terminals ?? [];
      settings.terminals = [id, ...held.filter((one) => one !== id)];
      settings.terminalsFolded = (settings.terminalsFolded ?? []).filter((one) => one !== id);
      return;
    }

    const held = [...(settings.terminalsFolded ?? [])];
    const at = held.indexOf(id);
    if (at >= 0) held.splice(at, 1);
    else held.push(id);
    settings.terminalsFolded = held;
  }

  function close(): void {
    if (undock.as === id) {
      notify("dock", { agent: id });
      return;
    }
    settings.terminals = (settings.terminals ?? []).filter((held) => held !== id);
  }
</script>

<div
  class="terminal"
  class:sizing={dragging !== null}
  class:folded
  class:filling={tab === "cli" && !folded}
  style={undock.as === id
    ? undefined
    : `width:${settings.terminalWidth ?? 360}px;max-height:${Math.min(settings.terminalHeight ?? 320, cap ?? Number.POSITIVE_INFINITY)}px`}
>
  <!--
    The two edges that face the drawing. The other two are against the window
    and have nothing to give.

    Wider than they look: an edge exactly as wide as its own line is a target
    nobody can hit, so each strip reaches a few pixels either side of the
    border it draws.
  -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="grip left"
    onpointerdown={(event) => grab("left", event)}
    onpointermove={drag}
    onpointerup={drop}
    onpointercancel={drop}
  ></div>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="grip top"
    onpointerdown={(event) => grab("top", event)}
    onpointermove={drag}
    onpointerup={drop}
    onpointercancel={drop}
  ></div>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="grip corner"
    onpointerdown={(event) => grab("corner", event)}
    onpointermove={drag}
    onpointerup={drop}
    onpointercancel={drop}
  ></div>

  <!--
    Folded, the whole bar opens it.

    All that is left on screen is this strip, so it is what a reader aims at —
    and asking them to find a ten-pixel chevron on it to get their log back is
    a target the size of the thing itself, minus everything else.

    Only while it is folded. Open, the bar carries a name that can be renamed
    and buttons that mean other things, and a click anywhere on it collapsing
    the log would be a trap.
  -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div
    class="terminal-head"
    class:pressable={folded}
    onclick={(event) => {
      if (!folded) return;
      // The controls on the bar are their own presses — the cross especially,
      // which would otherwise close and reopen in one gesture.
      if ((event.target as Element).closest?.("button, input")) return;
      fold();
    }}
  >
    <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
      <rect width="24" height="24" rx="12" fill={mark.color} />
      {#if mark.stroke}
        <path d={mark.path} fill="none" stroke={mark.ink} stroke-width="2" stroke-linecap="round" />
      {:else}
        <path d={mark.path} fill={mark.ink} />
      {/if}
    </svg>
    <span class="terminal-name">{name}</span>
    {#if sounding}
      <span class="sounding" title="{name} is narrating" aria-label="{name} is narrating">
        <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
          <path d="M2 6.2v3.6h2.2L11 13V3L4.2 6.2z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
          <path d="M4.4 9.8l1 3.2h1.8l-.9-2.9" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
          <path d="M13 6.2a2.4 2.4 0 0 1 0 3.6" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
        </svg>
      </span>
    {/if}
    {#if named && !renaming}
      <span class="terminal-label" title="What you call this conversation">{named}</span>
    {/if}
    <!--
      Everything after this goes to the far end.

      The controls used to be pushed right by whichever badge happened to be
      there — so with no turn running and nothing to follow, the minimize and
      close buttons sat against the conversation's name in the middle of the
      bar, moving every time an agent started or stopped.
    -->
    <span class="head-gap"></span>

    {#if working}
      <span class="terminal-state">working</span>
    {/if}
    {#if !following}
      <!-- Only while it is actually behind. A button offering to do what is
           already happening teaches nothing. -->
      <button
        class="terminal-follow"
        title="Follow the output again"
        onclick={() => {
          following = true;
          if (pane) pane.scrollTop = pane.scrollHeight;
        }}
      >follow</button>
    {/if}
    <!-- Before the cross, and the cross stays last: the one that ends things is
         the one that should be hardest to hit by accident. -->
    {#if undock.as === id}
      <button
        class="terminal-close"
        title="Dock {name}'s console back into the drawing"
        aria-label="Dock {name}'s console back"
        onclick={() => notify("dock", { agent: id })}
      >
        <svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true">
          <path d="M3 3h10v10H3z M3 9h6v4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
        </svg>
      </button>
    {:else}
      <button
        class="terminal-close"
        title="Undock {name}'s console into a window of its own"
        aria-label="Undock {name}'s console"
        onclick={() => notify("undock", { agent: id, name })}
      >
        <svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true">
          <path d="M9 3h4v4M13 3 8 8M11 9.5V13H3V5h3.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>
    {/if}
    {#if undock.as !== id}
    <button
      class="terminal-close"
      title={folded ? "Show the log" : "Fold the log away"}
      aria-label={folded ? "Show the log" : "Fold the log away"}
      aria-expanded={!folded}
      onclick={fold}
    >
      {#if folded}
        <!-- Up, because a chevron says where the press goes and not where the
             box currently is. Folded, the press opens the log upwards; pointing
             down at a bar with nothing under it read as "there is more below",
             and there is nothing below. -->
        <svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true">
          <path d="M4 10 8 6 12 10" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      {:else}
        <svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true">
          <path d="M4 10h8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" />
        </svg>
      {/if}
    </button>
    {/if}
    <button
      class="terminal-close"
      title="Close {name}'s terminal"
      aria-label="Close {name}'s terminal"
      onclick={close}
    >
      <svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true">
        <path d="M4.2 4.2 11.8 11.8M11.8 4.2 4.2 11.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
      </svg>
    </button>
  </div>

  {#if !folded}
  <!--
    What this agent is allowed, and what its conversation is called.

    Under the head rather than in it: the head is a name and the controls that
    close things, and a row of switches wedged into it made both hard to find.
  -->
  <div class="terminal-bar">
    <span class="rungs" role="group" aria-label="What {name} may do">
      {#each LADDER as rung}
        {#if rungs.has(rung.level)}
          <button
            class="rung"
            class:set={level === rung.level}
            class:loud={rung.level === "full" && level === "full"}
            aria-pressed={level === rung.level}
            title={rung.why}
            onclick={() => allow(rung.level)}
          >{rung.label}</button>
        {/if}
      {/each}
    </span>

    <!--
      What it runs on.

      A dropdown rather than a row of buttons like the rungs beside it: the
      rungs are four and they are the same four everywhere, where the models
      are however many that tool can run — thirty-odd for one of them — and a
      strip of thirty buttons is not a control. Absent entirely for a tool with
      no way of being told, which is an honest blank rather than a dead one.

      "Default" is first and is a real answer: it passes no flag at all, so the
      agent runs on whatever that tool is set to everywhere else.
    -->
    {#if offered.length > 0 || ui.models[id]}
      <select
        class="model"
        aria-label="Which model {name} runs on"
        title={inUse ? `${name} is answering on ${inUse}` : runsOn ? `${name} runs on ${runsOn}` : `${name} runs on its own default`}
        value={runsOn}
        onchange={(event) => picked(event.currentTarget.value)}
      >
        <option value="">{runsOn === "" ? shownAs("", inUse) : "Default"}</option>
        {#each grouped(choices) as group (group.family)}
          <optgroup label={group.family}>
            {#each group.models as one (one)}
              <option value={one}>{runsOn === one ? shownAs(one, inUse) : one}</option>
            {/each}
          </optgroup>
        {/each}
        <!-- Two of these tools publish no names and take whatever they are
             given, so the list is never the whole of what can be asked for. -->
        <option value={OTHER}>Other…</option>
      </select>
    {/if}

    <!--
      The two records this agent leaves, as two tabs.

      Beside the rungs rather than above the log, because they are the same kind
      of control — what this agent is doing, and what it has done. The count is
      on the tab because it is the whole reason to look: a turn that says it
      changed three files and left nine entries is the discrepancy this list
      exists to show, and it should be visible without opening it.
    -->
    <span class="records" role="group" aria-label="What to show for {name}">
      <button
        class="record"
        class:set={tab === "log"}
        aria-pressed={tab === "log"}
        title="What it printed as it worked"
        onclick={() => (tab = "log")}
      >Log</button>
      <button
        class="record"
        class:set={tab === "ledger"}
        aria-pressed={tab === "ledger"}
        title="Every change to this checkout since the reading opened, with what it replaced"
        onclick={() => (tab = "ledger")}
      >Changes{#if wrote.length > 0}<span class="record-count">{wrote.length}</span>{/if}</button>
      <button
        class="record tour"
        class:set={tab === "tour"}
        aria-pressed={tab === "tour"}
        title="A guided tour of the change, made by an agent and played over the drawing"
        onclick={() => (tab = "tour")}
      ><svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
          <path d="M2.5 13.5l7-7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
          <path d="M10 1.5l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z" fill="currentColor" />
          <path d="M13.5 6l.4.9.9.4-.9.4-.4.9-.4-.9-.9-.4.9-.4z" fill="currentColor" />
          <path d="M5.5 2l.4.9.9.4-.9.4-.4.9-.4-.9-.9-.4.9-.4z" fill="currentColor" />
        </svg>Tour{#if tour.status === "making"}<span class="record-count">…</span>{/if}</button>
      <button
        class="record"
        class:set={tab === "cli"}
        aria-pressed={tab === "cli"}
        title="The {name} CLI itself, interactive: slash commands, /mcp and everything else it offers"
        onclick={() => (tab = "cli")}
      ><svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
          <path d="M3 4.5l3.5 3.5L3 11.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
          <path d="M8 12h5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
        </svg>CLI</button>
    </span>

    {#if conversation}
      <!-- Odin's name for the conversation, not the tool's: a tool that lets a
           session be named takes that name when the session is made and cannot
           change it after, so a rename that had to reach the tool would work
           exactly once. -->
      <button
        class="terminal-act"
        title={named ? "Rename this conversation" : "Name this conversation"}
        aria-label="Name this conversation"
        onclick={startRename}
      >
        <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
          <path d="M11.4 2.6a1.6 1.6 0 0 1 2.3 2.3L6 12.5l-3 .7.7-3z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
        </svg>
      </button>
      <button
        class="terminal-act"
        title="Copy the conversation id — {conversation}"
        aria-label="Copy the conversation id"
        onclick={() => notify("copySession", { agent: id })}
      >
        <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
          <rect x="5.4" y="5.4" width="8.2" height="8.2" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4" />
          <path d="M10.6 3.4A1.5 1.5 0 0 0 9.1 2.4H3.9a1.5 1.5 0 0 0-1.5 1.5v5.2a1.5 1.5 0 0 0 1 1.4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
        </svg>
      </button>
      <button
        class="terminal-act"
        title="New conversation: {name} forgets this one and starts fresh on its next turn. The messages stay."
        aria-label="Start a new conversation with {name}"
        onclick={() => notify("newConversation", { agent: id })}
      >
        <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
          <path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
        </svg>
      </button>
    {/if}
  </div>

  {#if !folded && (mine.length > 0 || tab === "cli")}
    <div class="procs" role="group" aria-label="Processes {name} started">
      {#each mine as proc (proc.pid)}
        <span class="proc" class:set={tab === `proc:${proc.pid}`}>
          <button
            class="proc-open"
            title="{proc.command}&#10;PID {proc.pid} · {proc.status}{proc.ports.length ? ` · port ${proc.ports.join(", ")}` : ""}&#10;{usageOf(proc)}"
            aria-label="{shortCommand(proc.command)}, {proc.status}"
            onclick={() => (tab = `proc:${proc.pid}`)}
          >
            <span class="proc-avatar">
              <span class="proc-face">
                {#if procs.icons[proc.icon]}
                  <img src={procs.icons[proc.icon]} alt="" draggable="false" />
                {/if}
              </span>
              {#key proc.beat}
                <span class="proc-badge {proc.status}" class:pulse={proc.beat > 0 && proc.status !== "terminated"}></span>
              {/key}
            </span>
            <span class="proc-label">
              <span class="proc-name">{shortCommand(proc.command)}</span>
              {#each proc.ports as port (port)}
                <span class="proc-port">:{port}</span>
              {/each}
            </span>
          </button>
          <button
            class="proc-x"
            title={proc.status === "terminated" ? "Remove from the list" : "Kill and remove from the list"}
            aria-label="Kill and remove {shortCommand(proc.command)}"
            onclick={() => removeProc(proc.pid)}
          >×</button>
        </span>
      {/each}
      <span class="procs-fill"></span>
      {#if tab === "cli"}
        <button class="terminal-act procs-stop" title="End the CLI session" onclick={() => notify("cliClose", { agent: id })}>Stop</button>
      {/if}
    </div>
  {/if}

  {#if naming}
    <!-- A model name the tool never published. It goes on a command line as a
         single argument and nowhere else; the tool itself is what decides
         whether it means anything. -->
    <div class="terminal-rename">
      <input
        class="rename-box"
        value={typed}
        placeholder="The model name this tool expects"
        oninput={(event) => (typed = event.currentTarget.value)}
        onkeydown={(event) => {
          if (event.key === "Enter") takeTyped();
          if (event.key === "Escape") naming = false;
        }}
      />
      <button class="terminal-act" title="Use it" aria-label="Use this model" onclick={takeTyped}>done</button>
    </div>
  {/if}

  {#if renaming}
    <!-- A name rather than an instruction: it never leaves this side and no
         agent is ever shown it. -->
    <div class="terminal-rename">
      <input
        class="rename-box"
        value={draft}
        placeholder="What to call this conversation"
        oninput={(event) => (draft = event.currentTarget.value)}
        onkeydown={(event) => {
          if (event.key === "Enter") commit();
          if (event.key === "Escape") renaming = false;
        }}
      />
      <button class="terminal-act" title="Save" aria-label="Save the name" onclick={commit}>done</button>
    </div>
  {/if}

  <!--
    The same decision, where the reader is already watching.

    Answering here and answering in the thread are the same act — the thread
    keeps the record either way. Both exist because the moment a permission
    question matters is the moment somebody is staring at the log wondering why
    nothing is happening.
  -->
  {#each ui.pending as asked (asked.id)}
    <div class="asked">
      <span class="asked-what">May I {asked.what}?</span>
      <button class="approve" onclick={() => notify("answerApproval", { id: asked.id, allow: true })}>Allow</button>
      <button class="refuse" onclick={() => notify("answerApproval", { id: asked.id, allow: false })}>Deny</button>
    </div>
  {/each}

  <!--
    Drawn by the same component that draws a comment, and safe for the same
    reason: it parses markdown into elements and prints every leaf as text, so
    nothing an agent writes can become markup in this page. There is no `@html`
    anywhere under it — an agent quoting markup out of the branch it is reading
    stays quoted.

    Which also buys the colours. A fenced block goes to the host and comes back
    tokenised by the grammars the cards are drawn with, so SQL an agent quotes
    at you looks like the SQL in the file beside it.
  -->
  {#if tab === "ledger"}
    <!-- The other record, in the same box. Mounted only while it is showing:
         it asks the host for the ledger when it appears, and a component kept
         alive behind a tab nobody is looking at would ask on every rebuild. -->
    <Ledger agent={id} />
  {:else if tab === "tour"}
    <Lessons onReflect={reflect} />
  {:else if tab === "cli"}
    <Cli agent={id} {name} />
  {:else if opened}
    {#key opened.pid}
      <Proc agent={id} proc={opened} />
    {/key}
  {:else}
  <div class="terminal-body" bind:this={pane} onscroll={scrolled}>
    {#if shown}
      {#each blocks as block, at (at)}
        {#if block.at}
          <span class="block-time">{clockOf(Date.parse(block.at))}</span>
        {/if}
        {#if block.kind === "note"}
          <p class="note">{block.text}</p>
        {:else if block.kind === "work"}
          <!--
            The working-out: what it was thinking, and what it ran.

            Drawn as a machine's own record rather than as prose — dim,
            monospace, against a rail. It was rendered as markdown beside the
            answer, in the same face at the same size, so a page of a turn read
            as one long statement in which "Bash(cd /Users/…)" was a sentence.
            The two are not the same kind of thing: one is how it got there and
            the other is what it says.

            Deliberately not rendered as markdown. This is a transcript of
            commands and half-formed reasoning; passing it through a parser
            turns an underscore in a path into emphasis.
          -->
          <div class="work">
            {#each block.text.split("\n") as line, n (n)}
              {@const act = stepOf(line)}
              {#if act}
                <!--
                  What kind of act it was, said in a glyph and a colour.

                  A page of a turn is forty lines in one colour, and the three
                  questions somebody watching has — is it still reading, has it
                  started writing, is it running something — were answerable
                  only by reading every line. The name carries the colour and
                  nothing else does: what a tool was handed stays the log's own
                  grey, because it is a path or a command rather than a
                  category, and colouring it too turns the whole box into a
                  highlight.
                -->
                <!-- The line as it was written, one hover away. Two files
                     called `index.ts` are two lines that read the same, and the
                     path is the only thing that tells them apart. -->
                <p class="step step-act" title={line.trim()}>
                  <span class="act act-{act.kind}" title={act.tool}>
                    {#if act.kind === "read"}
                      <svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true">
                        <path d="M8 4.4C6.8 3.3 5.2 3 3.2 3.1v8C5.2 11 6.8 11.3 8 12.4c1.2-1.1 2.8-1.4 4.8-1.3v-8C10.8 3 9.2 3.3 8 4.4z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
                        <path d="M8 4.6v7.6" fill="none" stroke="currentColor" stroke-width="1.2" />
                      </svg>
                    {:else if act.kind === "write"}
                      <svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true">
                        <path d="M11.3 2.4a1.6 1.6 0 0 1 2.3 2.3L5.9 12.4l-3 .7.7-3z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
                        <path d="M10.2 3.6 12.4 5.8" fill="none" stroke="currentColor" stroke-width="1.3" />
                      </svg>
                    {:else if act.kind === "run"}
                      <svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true">
                        <rect x="1.9" y="2.7" width="12.2" height="10.6" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.2" />
                        <path d="M4.6 6.2 6.7 8l-2.1 1.8" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
                        <path d="M8.4 10.2h3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
                      </svg>
                    {/if}<span class="act-name">{act.tool}</span></span>{tidy(act.rest)}
                </p>
              {:else}
                <p class="step">{line.replace(/^\s*/, "")}</p>
              {/if}
              <!--
                The picture a step names, under the step that names it.

                A tool that has been handed a screenshot writes down what it
                opened — `Read(/var/folders/qz/T/odin-pasted-3f/pasted-1.png)`
                — and that path is the one thing in the log a reader cannot
                act on: it is a temporary directory they never chose, holding
                the picture they pasted a minute ago and can no longer see.

                Under it rather than instead of it, because the line is the
                record of what actually ran and is worth keeping. Nothing at
                all when the host will not serve the file, since the line
                already says what it is and a placeholder would be the same
                filename twice.
              -->
              {#each picturesNamed(line) as path (path)}
                {#if pictured(path)}
                  <button
                    class="step-shot"
                    type="button"
                    title="{path} — press to see it full size"
                    onclick={() => showPicture(pictured(path)!, nameOf(path))}
                  >
                    <img src={pictured(path)} alt={nameOf(path)} />
                  </button>
                {/if}
              {/each}
            {/each}
          </div>
        {:else if block.kind === "asked"}
          {@const wrote = asker(block.thread)}
          <!--
            What the reader asked, with their face on it.

            A log that opens with an invocation and runs to eight paragraphs of
            answer is missing the question — and the question is the one thing
            in it they wrote. Pressing it goes back to the conversation, the way
            pressing a row in the list of threads does.
          -->
          <!--
            The question and what to do about it, on one line.

            The retry used to hang below the quote as a row of its own, which
            read as a third thing in the log rather than as part of the
            question — and left a gap under every unfinished turn. It belongs
            to the ask, so it sits in the ask's row, against the far end.
          -->
          <div class="ask-row">
          <!--
            The rail says how the turn went.

            Blue-green is Odin's "this is a thing you can press" colour and it
            was on every question in the log, finished or not — so a turn that
            was stopped halfway looked exactly like one that answered. Red for a
            turn that never finished, which is the state a reader is scanning a
            log to find.
          -->
          <!-- svelte-ignore a11y_no_noninteractive_element_to_interactive_role -->
          <div
            class="quoted"
            class:unfinished={unfinished(block.thread)}
            role="button"
            tabindex="0"
            title="Go to this conversation"
            onkeydown={(event) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              if (its(event)) return;
              event.preventDefault();
              if (block.thread !== undefined) goTo(block.thread);
            }}
            onclick={(event) => {
              /*
               * Opening a conversation must not also be the click that closes
               * it. The page puts an open thread away on any click that did not
               * land inside it, from a listener on the document — which sees
               * this one too, a moment after the thread has opened. Without
               * this the panel appeared and vanished inside one gesture, and
               * pressing a question in the log looked like a button that flew
               * the camera somewhere and did nothing else.
               *
               * Stopped for every press on the quote, including the ones this
               * block does not act on: a picture inside it opens a viewer over
               * the whole window, and a thread quietly closing behind that is a
               * thread the reader loses on the way back.
               */
              event.stopPropagation();
              // A control inside the quote is its own press. The renderer draws
              // a picture as a button, and pressing one to read it also flew
              // the camera across the drawing and opened a thread behind the
              // viewer — so closing the picture left the reader somewhere else.
              if (its(event)) return;
              if (block.thread !== undefined) goTo(block.thread);
            }}
          >
            <!--
              Whoever asked, and something recognisable when the forge has not
              said who that is. An empty grey circle reads as an image that
              failed rather than as a person without a picture.
            -->
            <!--
              The face the remark itself carries, before the page's idea of who
              is reading. They are usually the same, and when they are not the
              remark is right: it was signed when it was written, and the page's
              copy is whatever the forge had last said by the time it was built.
            -->
            {#if wrote.self}
              <svg class="quoted-face self" viewBox="0 0 24 24" aria-label={wrote.name}>
                <rect width="24" height="24" rx="12" fill={mark.color} />
                {#if mark.stroke}
                  <path d={mark.path} fill="none" stroke={mark.ink} stroke-width="2" stroke-linecap="round" />
                {:else}
                  <path d={mark.path} fill={mark.ink} />
                {/if}
              </svg>
            {:else if wrote.avatar}
              <img class="quoted-face" src={wrote.avatar} alt={wrote.name} />
            {:else if wrote.name}
              <span class="quoted-face initials">{initialsOf(wrote.name)}</span>
            {:else}
              <span class="quoted-face initials" title="You">
                <svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true">
                  <circle cx="8" cy="5.4" r="2.8" fill="currentColor" />
                  <path d="M2.6 14.2a5.4 5.4 0 0 1 10.8 0z" fill="currentColor" />
                </svg>
              </span>
            {/if}
            <!--
              Drawn the way the composer draws it, rather than as the markdown
              it is written in.

              A question that carries a suggestion is mostly the suggestion, and
              in a log it arrived as a fenced block with the backticks showing —
              the one thing in the conversation the reader is most likely to be
              checking, printed as source. Same renderer as the answer below it
              and as the preview the reader wrote it in, so a suggestion looks
              like a change everywhere it appears.
            -->
            <div class="quoted-what"><Editor readonly value={block.text} /></div>
          </div>
          <!--
            A turn that never finished.

            Stopped means something ended it from outside — the window went
            away mid-turn, or the reading was closed. Failed means the tool
            came back with nothing. Either way the question still stands and
            the conversation is intact, so asking again carries on from where
            it stopped rather than starting over.
          -->
          <!--
            The mark alone, with the words in the tooltip.

            A log is narrow and its questions are long; a button spelling "Ask
            again" beside one took a third of the row and pushed the question
            into a second line. The same circle-and-arrow every tool uses for
            "go round again" says it in eleven pixels, and what it does in full
            is a hover away.
          -->
          {#if unfinished(block.thread)}
            <button
              class="quoted-again"
              title="Ask again. The conversation is intact, so this carries on from where it stopped."
              aria-label="Ask again"
              onclick={() => again(block.thread)}
            >
              <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                <path d="M13 8a5 5 0 1 1-1.6-3.7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
                <path d="M13.2 1.9v3h-3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
          {/if}
          </div>
        {:else}
          <Narrated live={working && at > lastAsked} text={block.text}>
            <Editor readonly value={block.text} />
          </Narrated>
        {/if}
      {/each}
      <!--
        Something is still happening, said at the end of the log where the next
        line will appear.

        Without it a turn that has printed its first line and is thinking looks
        exactly like a turn that has stopped — the log is a page of text either
        way, and the only difference is whether anything more is coming.
      -->
      {#if working}
        <p class="still">
          <svg class="still-face" viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
            <rect width="24" height="24" rx="12" fill={mark.color} />
            {#if mark.stroke}
              <path d={mark.path} fill="none" stroke={mark.ink} stroke-width="2" stroke-linecap="round" />
            {:else}
              <path d={mark.path} fill={mark.ink} />
            {/if}
          </svg>
          <span class="still-what">working</span>
        </p>
      {/if}
      {@render queue()}
    {:else}
      <!--
        Three different nothings, said as three different things.

        A conversation with no log is not the same as no conversation, and
        telling a reader "ask something from a comment" when they already have
        is how a tool teaches them not to read it.
      -->
      {@render queue()}
      <p class="terminal-empty">
        {#if working}
          Starting…
        {:else if ui.carrying.has(id)}
          This conversation carries on from earlier, but nothing of that session
          was written down. Whatever happens next will be.
        {:else}
          Nothing yet. Ask about a line from its comment, or about the change
          from the box below.
        {/if}
      </p>
    {/if}
  </div>
  {/if}

  <!--
    A question about the change rather than about a line.

    Everything else an agent is told is written against a passage, which is
    right for "this loop is wrong" and impossible for "these two files should be
    one" — the question is about the shape of the thing, and there is no line to
    hang it off. Those went unasked, or were smuggled into a remark on a line
    that had nothing to do with them.

    It is not a second channel. What is typed here becomes a remark in the
    conversation before any agent sees it, exactly as a comment does: same
    record, same thread, same audit. What it lacks is a file and a line, so it
    leaves no mark in any margin — which is the truth about it.
  -->
  {#if tab !== "cli" && !tab.startsWith("proc:")}
  <form
    class="terminal-ask"
    onsubmit={(event) => {
      event.preventDefault();
      send();
    }}
  >
    <!--
      What has been pasted and not yet sent.

      The picture itself rather than a filename, because the reader is checking
      that the right thing is on its way — half the time a clipboard holds the
      screenshot before last, and a chip saying "pasted.png" cannot tell them
      that. Above the box, where an attachment goes, and gone the moment it is
      sent.
    -->
    {#each pending as waiting (waiting.id)}
      {@const plan = waiting.approval?.tool === "ExitPlanMode"}
      <div class="approval" role="alert">
        <span class="approval-what">
          {name} {plan ? "has a plan ready. Carry it out?" : `asks: may I ${waiting.approval?.what}?`}
          {#if plan}<span class="approval-note">Approving also moves it to Edit, so it can write the files.</span>{/if}
        </span>
        <button class="approval-yes" type="button" onclick={() => decide(waiting.approval!.id, true, waiting.approval?.tool)}>
          {plan ? "Approve plan" : "Allow"}
        </button>
        <button class="approval-no" type="button" onclick={() => decide(waiting.approval!.id, false, waiting.approval?.tool)}>
          {plan ? "Keep planning" : "Deny"}
        </button>
      </div>
    {/each}
    {#if tour.attached}
      <div class="attached" title={tour.attached.say}>
        <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
          <path d="M10.5 4.5 5.6 9.4a1.6 1.6 0 0 0 2.3 2.3l5-5a3 3 0 0 0-4.3-4.3L3.4 7.6a4.4 4.4 0 0 0 6.2 6.2l3.4-3.4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
        </svg>
        <span class="attached-what">
          <span class="attached-head">Attached to the context · frame {tour.attached.frame} of “{tour.attached.topicTitle}”{#if placeOf(tour.attached)} · {placeOf(tour.attached)}{/if}</span>
          <span class="attached-say">{tour.attached.say}</span>
        </span>
        <button
          class="pasted-drop attached-drop"
          type="button"
          title="Do not attach this frame"
          aria-label="Remove the attached frame"
          onclick={() => (tour.attached = null)}
        >
          <svg viewBox="0 0 16 16" width="9" height="9" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
          </svg>
        </button>
      </div>
    {/if}
    {#if pasted.length > 0}
      <ul class="pasted">
        {#each pasted as image (image.id)}
          <li>
            <!-- The thumbnail is a button: it is a hundred pixels of a
                 screenshot, and checking that the right thing is on its way is
                 exactly what it is for. -->
            <button
              class="pasted-open"
              type="button"
              title="See this picture full size"
              onclick={() => showPicture(image.url, image.name)}
            >
              <img src={image.url} alt={image.name} />
            </button>
            <button
              class="pasted-drop"
              type="button"
              title="Do not send this picture"
              aria-label="Remove this picture"
              onclick={() => unpaste(image.id)}
            >
              <svg viewBox="0 0 16 16" width="9" height="9" aria-hidden="true">
                <path
                  d="M4 4l8 8M12 4l-8 8"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                />
              </svg>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
    {#if choosingCommand}
      <ul class="commands" role="listbox" aria-label="{name} commands">
        {#each commandChoices as command, at (command)}
          <li>
            <button
              type="button"
              class="command"
              class:on={at === commandAt}
              role="option"
              aria-selected={at === commandAt}
              onmouseenter={() => (commandAt = at)}
              onmousedown={(event) => event.preventDefault()}
              onclick={() => runCommand(`/${command}`)}
            >/{command}</button>
          </li>
        {/each}
        <li class="commands-note">Runs in the {name} CLI tab · Tab completes · Enter runs</li>
      </ul>
    {/if}
    <textarea
      class="ask-box"
      bind:this={askBox}
      bind:value={prompt}
      rows="1"
      placeholder="Ask {name} about the change, or type / for its commands…"
      onpaste={paste}
      onkeydown={(event) => {
        if (choosingCommand) {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const step = event.key === "ArrowDown" ? 1 : -1;
            commandAt = (commandAt + step + commandChoices.length) % commandChoices.length;
            return;
          }
          if (event.key === "Tab") {
            event.preventDefault();
            prompt = `/${commandChoices[commandAt]} `;
            return;
          }
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            runCommand(`/${commandChoices[commandAt]}`);
            return;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            commandsShut = true;
            return;
          }
        }
        // Enter sends, because this is a message rather than a document. A
        // newline is still available for somebody laying out a list.
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          send();
          return;
        }
        // Control-V means paste here too, whatever the platform says.
        if (event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "v") {
          event.preventDefault();
          void pasteByHand();
        }
      }}
    ></textarea>
    <!--
      Ending a turn, next to starting one.
      
      Only while there is one to end. A stop button on an idle agent is a
      control that does nothing, and a reader who has pressed it once and seen
      nothing happen will not trust it when it matters — which is three minutes
      into work they have just changed their mind about.
    -->
    {#if working}
      <button
        class="ask-stop"
        type="button"
        title="Stop {name}. What it has printed stays, and the question can be asked again."
        aria-label="Stop {name}"
        onclick={() => notify("stopAgent", { agent: id })}
      >
        <svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true">
          <rect x="4" y="4" width="8" height="8" rx="1.4" fill="currentColor" />
        </svg>
      </button>
    {/if}
    <button class="ask-send" type="submit" disabled={!prompt.trim()} title="Ask {name}">
      <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
        <path d="M2.5 13.5 14 8 2.5 2.5l2.2 5.5z" fill="currentColor" />
      </svg>
    </button>
  </form>
  {/if}
  {/if}
</div>

<!--
  What is stacked up behind whatever is running.

  At the foot of the log, under the line that says something is still happening,
  because that is the reader's answer to "what now" — first what is running,
  then what is waiting, in the order it will be taken.

  The same face as everywhere else, on yellow: this is the agent that will do
  the work, and yellow is what this page already uses for work that has not
  started. A face in the agent's own colour would say it was under way.
-->
{#snippet queue()}
  {#if waiting.length > 0}
    <ul class="queue">
      {#each waiting as ask (ask.id)}
        <li
          class="queued"
          class:lifted={lifting === ask.id}
          class:landing={dropBefore === ask.id && lifting !== ask.id}
          draggable={waiting.length > 1}
          title={waiting.length > 1 ? "Drag to change the order these are taken in" : undefined}
          ondragstart={(event) => {
            lifting = ask.id;
            event.dataTransfer?.setData("text/plain", String(ask.id));
            if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
          }}
          ondragover={(event) => {
            if (lifting === null) return;
            event.preventDefault();
            dropBefore = ask.id;
          }}
          ondrop={(event) => {
            event.preventDefault();
            dropQueued(ask.id);
          }}
          ondragend={() => {
            lifting = null;
            dropBefore = null;
          }}
        >
          <svg class="queued-face" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
            <rect width="24" height="24" rx="12" fill="var(--warning)" />
            {#if mark.stroke}
              <path d={mark.path} fill="none" stroke="var(--bg)" stroke-width="2" stroke-linecap="round" />
            {:else}
              <path d={mark.path} fill="var(--bg)" />
            {/if}
          </svg>
          <!--
            What is waiting, when what is waiting is a picture.

            A question can be a screenshot and nothing else — "look at this" is
            usually the whole of what somebody means by pasting one — and such a
            row had a path in it where its summary should have been. Small,
            because a queued row is one line high and the picture is here to say
            which screenshot rather than to be read.
          -->
          {#each picturesNamed(ask.body) as path (path)}
            {#if pictured(path)}
              <button
                class="queued-shot"
                type="button"
                title="{nameOf(path)} — press to see it full size"
                onclick={() => showPicture(pictured(path)!, nameOf(path))}
              >
                <img src={pictured(path)} alt={nameOf(path)} />
              </button>
            {/if}
          {/each}
          <span class="queued-what">{saidOf(ask.body)}</span>
          <button
            class="queued-now"
            type="button"
            title="Send this now: {name} stops what it is doing and takes this next, in the same conversation."
            onclick={() => notify("sendNow", { id: ask.id, agent: id })}
          >Send now</button>
          <button
            class="queued-now"
            type="button"
            title="Take this back into the box below to change it. It leaves the queue until you send it again."
            onclick={() => editQueued(ask)}
          >Edit</button>
          <button
            class="queued-drop"
            title="Take this back. Nothing has run, and it can be asked again."
            aria-label="Cancel this queued message"
            onclick={() => notify("cancelAsk", { id: ask.id })}
          >
            <svg viewBox="0 0 16 16" width="9" height="9" aria-hidden="true">
              <path
                d="M4 4l8 8M12 4l-8 8"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
              />
            </svg>
          </button>
        </li>
      {/each}
    </ul>
  {/if}
{/snippet}

<style>
  /* Folded, it is its own head and nothing else — so the height it was dragged
     to must not hold a box open around it. */
  .terminal.folded {
    max-height: none;
  }

  .terminal {
    position: relative;
    display: flex;
    flex-direction: column;
    /* Never squeezed below what the column allowed it. The dock is a flex
       column, so without this a console with a long log takes the height it
       wants and the one under it is shrunk to a strip — which is what the
       reader saw: a second agent present, unreadable, and easy to mistake for
       a rendering fault. */
    flex: 0 0 auto;
    /* Both are set on the element from the reader's own answer; these are what
       a page rendered with no browser to drag in gets. */
    width: 360px;
    max-height: 320px;
    border-radius: 6px;
    /* Solid, not a wash over the drawing.
       Code showed through it — a log about code, over code, in the same
       monospace at nearly the same weight — and the two read as one column of
       nonsense. The composer sits on the same opaque mix for the same reason. */
    background: var(--panel);
    border: 1px solid color-mix(in srgb, var(--text) 12%, transparent);
    overflow: hidden;
  }

  .terminal.filling {
    height: 100vh;
  }

  .grip {
    position: absolute;
    z-index: 2;
    /* Nothing drawn until the pointer is on it: a box with visible handles on
       two sides reads as a control rather than as a log. */
    background: transparent;
  }

  .grip.left {
    top: 0;
    bottom: 0;
    left: -3px;
    width: 7px;
    cursor: ew-resize;
  }

  .grip.top {
    left: 0;
    right: 0;
    top: -3px;
    height: 7px;
    cursor: ns-resize;
  }

  .grip.corner {
    top: -3px;
    left: -3px;
    width: 13px;
    height: 13px;
    cursor: nwse-resize;
  }

  /* Grey, not the accent. The accent means "this is the thing to press" all
     over this page, and an edge being dragged is not a thing being chosen — it
     is a border saying where it currently is. A green line down the side of a
     log reads as a status, and there is no status here. */
  .grip:hover,
  .terminal.sizing .grip {
    background: color-mix(in srgb, var(--text) 32%, transparent);
  }

  /* Nothing selects while an edge is being pulled: a drag that starts on a
     border and wanders across the log would otherwise highlight half of it. */
  .terminal.sizing {
    user-select: none;
  }

  .terminal-head {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: 0 0 auto;
    padding: 5px 6px 5px 8px;
    border-bottom: 1px solid color-mix(in srgb, var(--text) 10%, transparent);
    color: var(--muted);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }

  /* Folded, the bar is the control. Said with the cursor as well, or it is a
     thing that happens to work rather than a thing that offers to. */
  .terminal-head.pressable {
    cursor: pointer;
  }

  .terminal-head.pressable:hover {
    background: color-mix(in srgb, var(--text) 6%, transparent);
  }

  .terminal-name {
    margin-right: 2px;
    color: var(--text);
    letter-spacing: 0;
    text-transform: none;
    font-size: 11px;
  }

  .terminal-state {
    color: var(--warning, #e2b341);
    animation: terminal-breathing 1.6s ease-in-out infinite;
  }

  @keyframes terminal-breathing {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.45; }
  }

  .terminal-follow {
    padding: 1px 6px;
    border: 1px solid color-mix(in srgb, var(--text) 22%, transparent);
    border-radius: 8px;
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-size: 9px;
    text-transform: uppercase;
    cursor: pointer;
  }

  .terminal-follow:hover { color: var(--text); }

  .head-gap { flex: 1 1 auto; }

  .terminal-close {
    display: inline-flex;
    padding: 2px;
    border: 0;
    border-radius: 3px;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }

  .terminal-close:hover {
    color: var(--text);
    background: color-mix(in srgb, var(--text) 10%, transparent);
  }

  .terminal-bar {
    display: flex;
    align-items: center;
    gap: 4px;
    flex: 0 0 auto;
    padding: 4px 6px;
    border-bottom: 1px solid color-mix(in srgb, var(--text) 10%, transparent);
  }

  .rungs {
    display: inline-flex;
    border: 1px solid color-mix(in srgb, var(--text) 16%, transparent);
    border-radius: 4px;
    overflow: hidden;
  }

  /* What it runs on.

     Narrow on purpose, and allowed to shrink: the names are long — one tool's
     are a provider and a model joined by a slash — and a bar that widened to
     fit `anthropic/claude-haiku-4-5` would push the tabs beside it off the end
     of a terminal somebody has dragged narrow. The whole name is in the title
     and in the list; what is on show is enough to tell one from another. */
  .sounding {
    display: inline-flex;
    color: var(--vscode-focusBorder, #0a84ff);
    animation: sounding 1.1s ease-in-out infinite;
  }
  @keyframes sounding {
    0%, 100% { opacity: 0.45; transform: scale(0.92); }
    50% { opacity: 1; transform: scale(1.12); }
  }

  .model {
    appearance: none;
    -webkit-appearance: none;
    max-width: 168px;
    min-width: 0;
    padding: 1px 16px 1px 5px;
    border: 1px solid color-mix(in srgb, var(--text) 16%, transparent);
    border-radius: 4px;
    background-color: transparent;
    /* Its own chevron, in room kept for it, so a long name ends before it rather than under it. */
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'%3E%3Cpath d='M2 3.5l3 3 3-3' fill='none' stroke='%23999' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
    background-repeat: no-repeat;
    background-position: right 4px center;
    background-size: 9px 9px;
    color: var(--muted);
    font: inherit;
    font-size: 10px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: pointer;
  }

  .model:hover { color: var(--text); }

  /* The list itself is drawn by the editor rather than by this page, and it
     inherits nothing: left alone, a dark theme gets white-on-white options. */
  .model option {
    background: var(--panel);
    color: var(--text);
  }

  /* The gap that used to hang off the rungs. It belongs to whatever is last on
     the left, and that is now the tabs. */
  :global(:root) {
    --proc-running: #3fb950;
    --proc-idle: #d29922;
    --proc-stopped: #58a6ff;
    --proc-terminated: #f85149;
  }
  .procs {
    display: flex;
    flex: 0 0 auto;
    align-items: center;
    gap: 8px;
    min-height: 40px;
    padding: 5px 8px;
    border-bottom: 1px solid color-mix(in srgb, var(--text) 12%, transparent);
    overflow-x: auto;
    overflow-y: hidden;
    font-size: 10px;
  }
  .procs-fill {
    flex: 1;
  }
  .proc {
    position: relative;
    display: inline-flex;
    flex: 0 0 auto;
  }
  .proc-open {
    display: inline-flex;
    align-items: center;
    gap: 0;
    padding: 0;
    border: 0;
    border-radius: 999px;
    background: transparent;
    color: var(--text);
    font: inherit;
    cursor: pointer;
    transition:
      background-color 0.2s ease,
      padding 0.25s ease,
      gap 0.25s ease;
  }
  .proc-label {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 0;
    overflow: hidden;
    opacity: 0;
    white-space: nowrap;
    transition:
      max-width 0.25s ease,
      opacity 0.2s ease;
  }
  .proc:hover .proc-open,
  .proc:focus-within .proc-open {
    gap: 6px;
    padding-right: 10px;
    background: color-mix(in srgb, var(--text) 10%, transparent);
  }
  .proc:hover .proc-label,
  .proc:focus-within .proc-label {
    max-width: 260px;
    opacity: 1;
  }
  .proc-name {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .proc-port {
    padding: 0 4px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--proc-running) 18%, transparent);
    color: var(--proc-running);
    font-variant-numeric: tabular-nums;
  }
  .proc-avatar {
    position: relative;
    display: inline-flex;
    flex: 0 0 auto;
    width: 28px;
    height: 28px;
  }
  .proc-face {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 100%;
    overflow: hidden;
    border-radius: 50%;
    background: color-mix(in srgb, var(--text) 10%, transparent);
  }
  .proc.set .proc-face {
    box-shadow: 0 0 0 2px var(--vscode-focusBorder, #1f6feb);
  }
  .proc-face img {
    width: 18px;
    height: 18px;
    border-radius: 3px;
  }
  .proc-badge {
    position: absolute;
    right: -2px;
    bottom: -2px;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    border: 2px solid var(--bg);
  }
  .proc-badge.running { background: var(--proc-running); }
  .proc-badge.idle { background: var(--proc-idle); }
  .proc-badge.stopped { background: var(--proc-stopped); }
  .proc-badge.terminated { background: var(--proc-terminated); }
  .proc-badge.pulse {
    animation: proc-pulse 0.9s ease-out;
  }
  @keyframes proc-pulse {
    0% { box-shadow: 0 0 0 0 var(--proc-running); transform: scale(1.35); }
    100% { box-shadow: 0 0 0 6px transparent; transform: scale(1); }
  }
  .proc-x {
    position: absolute;
    top: -4px;
    right: -5px;
    display: none;
    width: 12px;
    height: 12px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: var(--proc-terminated);
    color: #fff;
    font: inherit;
    font-size: 10px;
    line-height: 12px;
    cursor: pointer;
  }
  .proc:hover .proc-x,
  .proc:focus-within .proc-x {
    display: inline-block;
  }
  .records {
    display: inline-flex;
    margin-right: auto;
    margin-left: 6px;
    border: 1px solid color-mix(in srgb, var(--text) 16%, transparent);
    border-radius: 4px;
    overflow: hidden;
  }

  .record {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 1px 7px;
    border: 0;
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-size: 10px;
    cursor: pointer;
  }

  .record:hover { color: var(--text); }

  .record:last-child { padding-right: 9px; }

  .commands {
    position: absolute;
    bottom: calc(100% - 4px);
    left: 8px;
    right: 8px;
    z-index: 3;
    display: flex;
    flex-direction: column;
    max-height: 240px;
    margin: 0;
    padding: 4px;
    overflow-y: auto;
    list-style: none;
    border: 1px solid color-mix(in srgb, var(--text) 18%, transparent);
    border-radius: 6px;
    background: color-mix(in srgb, var(--bg) 92%, var(--text) 8%);
    box-shadow: 0 6px 18px color-mix(in srgb, #000 40%, transparent);
  }

  .command {
    display: flex;
    width: 100%;
    padding: 3px 8px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 11px;
    text-align: left;
    cursor: pointer;
  }

  .command.on {
    background: color-mix(in srgb, var(--text) 14%, transparent);
  }

  .commands-note {
    padding: 4px 8px 2px;
    color: var(--muted);
    font-size: 10px;
  }

  .record.set {
    background: color-mix(in srgb, var(--text) 14%, transparent);
    color: var(--text);
  }

  .record.tour { color: var(--box-set); }

  .record.tour.set {
    background: color-mix(in srgb, var(--box-set) 22%, transparent);
    color: var(--box-set);
  }

  .block-time {
    display: block;
    margin: 6px 0 2px;
    color: var(--muted);
    font-size: 10px;
    font-variant-numeric: tabular-nums;
  }
  .record-count {
    padding: 0 4px;
    border-radius: 999px;
    background: var(--warning);
    color: var(--bg);
    font-size: 9px;
    line-height: 13px;
    font-variant-numeric: tabular-nums;
  }

  .rung {
    padding: 1px 7px;
    border: 0;
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-size: 10px;
    cursor: pointer;
  }

  .rung:hover { color: var(--text); }

  .rung.set {
    background: color-mix(in srgb, var(--text) 14%, transparent);
    color: var(--text);
  }

  /* The top rung, marked as what it is. Every other level is a preference;
     this one hands a program the ability to run anything in this checkout, and
     the reader should be able to see which one is on from across the room. */
  .rung.loud {
    background: color-mix(in srgb, var(--warning, #e2b341) 26%, transparent);
    color: var(--warning, #e2b341);
  }

  .terminal-act {
    display: inline-flex;
    align-items: center;
    padding: 2px 4px;
    border: 0;
    border-radius: 3px;
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-size: 10px;
    cursor: pointer;
  }

  .terminal-act:hover {
    color: var(--text);
    background: color-mix(in srgb, var(--text) 10%, transparent);
  }

  .terminal-label {
    padding: 1px 7px;
    border-radius: 8px;
    background: color-mix(in srgb, var(--text) 10%, transparent);
    color: var(--muted);
    letter-spacing: 0;
    text-transform: none;
    font-size: 10px;
  }

  .terminal-rename {
    display: flex;
    gap: 4px;
    flex: 0 0 auto;
    padding: 5px 6px;
    border-bottom: 1px solid color-mix(in srgb, var(--text) 10%, transparent);
  }

  .rename-box {
    flex: 1 1 auto;
    min-width: 0;
    padding: 2px 6px;
    border: 1px solid color-mix(in srgb, var(--text) 22%, transparent);
    border-radius: 3px;
    background: var(--bg);
    color: var(--text);
    font: inherit;
    font-size: 11px;
  }

  .asked {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: 0 0 auto;
    padding: 5px 7px;
    border-bottom: 1px solid color-mix(in srgb, var(--text) 10%, transparent);
    background: color-mix(in srgb, var(--warning, #e2b341) 12%, transparent);
    font-size: 10.5px;
  }

  .asked-what {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text);
  }

  .approve,
  .refuse {
    flex: 0 0 auto;
    padding: 1px 8px;
    border-radius: 3px;
    border: 1px solid color-mix(in srgb, var(--text) 22%, transparent);
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: 10px;
    cursor: pointer;
  }

  .approve {
    border-color: transparent;
    background: var(--action, #0a84ff);
    color: var(--action-ink, #fff);
  }

  /* Against the foot of the box, out of the log's scroll: a log that scrolled
     its own input away would hide the thing somebody came to type in. */
  .terminal-ask {
    position: relative;
    flex: 0 0 auto;
    display: flex;
    align-items: flex-end;
    /* So the pictures take a line of their own above the box rather than
       standing in the row beside it, squeezing the thing being typed in. */
    flex-wrap: wrap;
    gap: 6px;
    padding: 6px;
    border-top: 1px solid color-mix(in srgb, var(--text) 10%, transparent);
  }

  /* What has been pasted and not yet sent. Small enough to be a row of
     attachments and large enough to tell one screenshot from another, which is
     the entire question a reader has about it. */
  .approval {
    flex: 1 0 100%;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 6px;
    border-radius: 4px;
    border-left: 2px solid var(--warning, #e2b341);
    background: color-mix(in srgb, var(--warning, #e2b341) 14%, transparent);
  }
  .approval-what {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    overflow-wrap: anywhere;
  }
  .approval-note { color: var(--muted); }
  .approval-yes,
  .approval-no {
    flex: 0 0 auto;
    padding: 2px 10px;
    border-radius: 4px;
    font: inherit;
    cursor: pointer;
  }
  .approval-yes {
    border: 0;
    background: var(--vscode-button-background, #0a84ff);
    color: var(--vscode-button-foreground, #fff);
  }
  .approval-no {
    border: 1px solid color-mix(in srgb, var(--text) 18%, transparent);
    background: transparent;
    color: var(--text);
  }

  .attached {
    flex: 1 0 100%;
    box-sizing: border-box;
    display: flex;
    align-items: flex-start;
    gap: 6px;
    padding: 4px 6px;
    border-radius: 4px;
    border-left: 2px solid var(--status-renamed);
    background: color-mix(in srgb, var(--status-renamed) 12%, transparent);
    color: var(--status-renamed);
  }
  .attached > svg { flex: 0 0 auto; margin-top: 2px; }
  .attached-what {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .attached-head { font-weight: 600; }
  .attached-say {
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .attached-drop {
    position: static;
    flex: 0 0 auto;
  }

  .pasted {
    flex: 1 0 100%;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .pasted li {
    position: relative;
    line-height: 0;
  }
  .pasted img {
    max-width: 96px;
    max-height: 64px;
    border-radius: 4px;
    border: 1px solid color-mix(in srgb, var(--text) 20%, transparent);
    /* A screenshot of a dark window on a dark panel needs an edge to be a
       thing rather than a hole. */
    background: color-mix(in srgb, var(--text) 6%, transparent);
    object-fit: cover;
  }
  .pasted-open {
    display: block;
    padding: 0;
    border: 0;
    background: none;
    line-height: 0;
    cursor: zoom-in;
  }
  .pasted-open:hover img {
    border-color: color-mix(in srgb, var(--text) 45%, transparent);
  }
  .pasted-open:focus-visible {
    outline: 2px solid var(--action, #007C36);
    outline-offset: 2px;
  }
  .pasted-drop {
    position: absolute;
    top: -5px;
    right: -5px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    padding: 0;
    border: 1px solid var(--panel-edge);
    border-radius: 50%;
    background: var(--bg);
    color: var(--muted);
    cursor: pointer;
  }
  .pasted-drop:hover { color: var(--removed); }

  .ask-box {
    flex: 1 1 auto;
    min-width: 0;
    /* Grows with what is written, to a point: a paragraph is a fair thing to
       ask and half the window is not. The height itself is set from the
       content; this is the ceiling that measurement is clamped to. */
    max-height: 132px;
    padding: 4px 6px;
    border: 1px solid color-mix(in srgb, var(--text) 18%, transparent);
    border-radius: 4px;
    background: color-mix(in srgb, var(--text) 5%, transparent);
    color: var(--text);
    font: inherit;
    font-size: 11px;
    line-height: 1.45;
    /* Nothing to drag: it is already the size of what is in it, and a handle
       that fights the measurement is a handle that loses on the next keystroke. */
    resize: none;
    /* Set by the measurement above; here so the first paint has one. */
    overflow-y: hidden;
  }

  /* Grey, not the action colour. That colour is the same green this page uses
     for "added" and for the button that posts a review, and a box wearing it
     reads as a thing that has been approved rather than a thing being typed
     in. Focus is about where the cursor is, which is not a verdict. */
  .ask-box:focus {
    outline: none;
    border-color: color-mix(in srgb, var(--text) 45%, transparent);
  }

  .ask-send {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    padding: 0;
    border: 1px solid color-mix(in srgb, var(--text) 18%, transparent);
    border-radius: 4px;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }

  /* The same square as the send, in the colour of a thing that interrupts. */
  .ask-stop {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    padding: 0;
    border: 1px solid color-mix(in srgb, var(--removed, #f85149) 45%, transparent);
    border-radius: 4px;
    background: transparent;
    color: var(--removed, #f85149);
    cursor: pointer;
  }

  .ask-stop:hover {
    background: color-mix(in srgb, var(--removed, #f85149) 14%, transparent);
  }

  .ask-send:hover:not(:disabled) {
    color: var(--text);
    background: color-mix(in srgb, var(--text) 10%, transparent);
  }

  /* Nothing written yet, said plainly rather than by a button that looks
     pressable and does nothing. */
  .ask-send:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .terminal-body {
    flex: 1 1 auto;
    min-height: 0;
    padding: 7px 8px;
    /*
     * Down, and only down.
     *
     * `auto` gave the box a sideways axis as well, and the blocks inside it
     * clip rather than scroll — so dragging right moved the prose and the notes
     * while the code stayed exactly where it was, and stopped dead against
     * whichever block was widest. One direction is one context.
     */
    overflow-y: auto;
    overflow-x: hidden;
    /* No compositing hint. One was added to chase a tearing report and never
       demonstrated to help; a hint that promotes this box to its own layer is
       not free, and an unverified fix for an unreproduced bug is a guess left
       in the code. */
    /* Wrapped rather than scrolled sideways. A log is read by scanning down it,
       and a horizontal scrollbar means every long line is a second gesture. */
    overflow-wrap: anywhere;
    color: var(--text);
    /* Selectable, because copying a stack trace out of here is the whole
       reason to have it open. */
    user-select: text;
  }

  /* Smaller than a comment, because this is a log beside the code rather than
     a remark about it — and a terminal that takes a comment's leading shows
     half as much of what an agent is doing. */
  .terminal-body :global(.rendered) {
    font-size: 11px;
    line-height: 1.45;
  }

  /*
    One thing that scrolls, and it scrolls one way.

    A comment renders each fenced block in its own horizontal scroller, which is
    right there: a suggestion is code, and code read beside code has to keep its
    columns. A log is not that. Stacked, those scrollers turned a session into
    three independent horizontal contexts with unscrollable prose wedged between
    them — dragging one sideways left the next where it was, and the reader had
    to find and drag each in turn to read one wide line.

    So the code wraps here and nothing scrolls sideways. What is lost is the
    alignment of a long line; what is gained is a log that is read by scanning
    down it, once.
  */
  /*
    No `overflow` here, and that is the point.

    Declaring `overflow-x: hidden` makes an element a scroll container — the
    spec forces the other axis to `auto` alongside it — so every block in the
    log became its own scrollable box, clipped at top and bottom, scrolling
    independently of the one above it. What was meant to stop sideways
    scrolling created a scroller per answer.

    Wrapping is enough on its own: content that cannot exceed the width has
    nothing to scroll, and an element with no `overflow` of its own is not a
    container to begin with.
  */
  .terminal-body :global(.rendered pre) {
    font-size: 10px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  /*
    Everything inside the rendered log wraps, whatever it is.
    
    A comment sets `pre` on a suggestion's cells and `nowrap` on its line
    numbers, both for good reasons over there — source does not reflow, and a
    three-digit number must not break across two rows. Neither reason survives
    in a box a quarter the width with no room to scroll: what does not wrap here
    simply leaves.
  */
  .terminal-body :global(.rendered td),
  .terminal-body :global(.rendered code),
  .terminal-body :global(.rendered span) {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  /*
    A table is as wide as its widest cell unless it is told otherwise.
    
    Wrapping the cells is not enough on its own: the default layout sizes
    columns to their content first and only then honours the box, so a
    suggestion stayed wider than the terminal however its text was allowed to
    break. Fixed layout makes the box the authority and the columns fit inside
    it, which is the whole point of a log that does not scroll sideways.
  */
  .terminal-body :global(.suggestion table) {
    table-layout: fixed;
    width: 100%;
  }

  /* A suggestion's own cells set `pre` at a specificity of their own. */
  .terminal-body :global(.suggestion td),
  .terminal-body :global(.suggestion th),
  .terminal-body :global(.suggestion pre),
  .terminal-body :global(.suggestion code) {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  /*
    Except the two columns beside a suggestion, which are not prose.

    Given widths rather than left to `width: 1%`: fixed layout takes that
    literally, and a column one per cent wide is narrower than the character in
    it — so the marker spilled past its own cell by a pixel or two and the box
    counted as overflowing.
  */
  .terminal-body :global(.rendered .n),
  .terminal-body :global(.rendered .m) {
    white-space: nowrap;
  }

  .terminal-body :global(.suggestion .n) { width: 3.4em; }
  .terminal-body :global(.suggestion .m) { width: 1.6em; }

  /*
    Every box a comment gives its own sideways scroller.
    
    There are several — the fenced block, the suggestion table, the wrapper
    around them — and each one is a place the log stops moving while everything
    around it keeps going. Named rather than swept up with a wildcard: setting
    `overflow-x` on everything forces an `overflow-y` alongside it, which would
    hand a scrollbar to every paragraph in the log.
  */
  /*
    The cap that made every answer its own window.

    A comment renders inside a box capped at a fraction of the viewport with
    its own scrollbar — right there, where one long remark must not swallow the
    thread it sits in. In a log it is the whole complaint: each answer became a
    scrollable window of its own, clipped at top and bottom, scrolling
    independently of the one above it.

    A log has one box and it is the terminal.
  */
  .terminal-body :global(.rendered) {
    max-height: none;
    overflow: visible;
  }

  /*
    Everything else left alone, deliberately.
    
    Setting `overflow: visible` here took away the block formatting context
    these boxes rely on for their own height, and blocks began painting on top
    of one another — which is worse than any scrollbar. And setting
    `overflow-x: hidden` makes them scroll containers, which is what created a
    scroller per answer.
    
    Neither is needed. With the content wrapped there is nothing to scroll
    sideways, so the box the comment renderer already declares never becomes a
    scrollbar and never clips anything.
  */

  .terminal-body :global(.rendered > *:first-child) {
    margin-top: 0;
  }

  .still {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 4px 0 0;
    color: var(--warning, #e2b341);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }

  /* The messages waiting behind the one being worked on.

     A stack rather than a count: four questions asked in a row are four things
     the reader may want to take back, and "3 queued" is a number they would
     have to go and decode somewhere else. */
  .queue {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 6px 0 0;
    padding: 0;
    list-style: none;
  }
  .queued {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    padding: 3px 4px;
    border-radius: 4px;
    background: color-mix(in srgb, var(--warning) 10%, transparent);
    color: var(--muted);
    font-size: 11px;
  }
  .queued-face {
    flex: 0 0 auto;
    /* Waiting, not running: the same shape everywhere else in the page draws
       for this agent, on the colour this page already uses for work that has
       not started. */
    opacity: 0.9;
  }
  /* Smaller than the one under a step, because this sits in a row one line
     high: the row must stay the height of its text, or the queue grows a
     ragged edge every time somebody pastes something. */
  .queued-shot {
    flex: 0 0 auto;
    display: block;
    padding: 0;
    border: 0;
    background: none;
    line-height: 0;
    cursor: zoom-in;
  }
  .queued-shot img {
    width: 64px;
    height: 44px;
    border-radius: 3px;
    border: 1px solid color-mix(in srgb, var(--text) 20%, transparent);
    background: color-mix(in srgb, var(--text) 6%, transparent);
    object-fit: cover;
  }
  .queued-shot:hover img {
    border-color: color-mix(in srgb, var(--text) 45%, transparent);
  }
  .queued-shot:focus-visible {
    outline: 2px solid var(--action, #007C36);
    outline-offset: 2px;
  }
  .queued-what {
    flex: 1 1 auto;
    min-width: 0;
    max-height: 160px;
    overflow-y: auto;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .queued[draggable="true"] {
    cursor: grab;
  }
  .queued.lifted {
    opacity: 0.45;
  }
  .queued.landing {
    box-shadow: inset 0 2px 0 0 var(--warning);
  }
  .queued-now {
    flex: 0 0 auto;
    padding: 1px 8px;
    border: 1px solid color-mix(in srgb, var(--warning) 60%, transparent);
    border-radius: 4px;
    background: transparent;
    color: var(--text);
    font: inherit;
    cursor: pointer;
  }
  .queued-now:hover {
    background: color-mix(in srgb, var(--warning) 18%, transparent);
  }
  /* Only the row it belongs to. A cross that acts on the queue rather than on
     one message would be a control nobody presses twice. */
  .queued-drop {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    padding: 0;
    border: 0;
    border-radius: 3px;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }
  .queued-drop:hover {
    color: var(--removed);
    background: color-mix(in srgb, var(--removed) 16%, transparent);
  }

  .still-what {
    animation: still-breathing 1.7s ease-in-out infinite;
  }

  /* The agent itself, breathing while it works. */
  .still-face {
    flex: 0 0 auto;
    vertical-align: -2px;
    animation: still-face 1.3s ease-in-out infinite;
  }

  @keyframes still-face {
    0%, 100% { opacity: 0.55; transform: scale(0.88); }
    50% { opacity: 1; transform: scale(1.08); }
  }

  @keyframes still-breathing {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.45; }
  }

  /* Odin talking about the agent, rather than the agent talking. Dim, narrow
     and monospace, so it reads as a machine's note in the margin of a
     conversation — which is what it is. */
  .note {
    margin: 6px 0;
    padding: 3px 6px;
    border-left: 2px solid color-mix(in srgb, var(--text) 18%, transparent);
    color: var(--muted);
    font-family: var(--mono);
    font-size: 9.5px;
    line-height: 1.4;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  /*
    How it got there, kept apart from what it says.

    Against a rail and set back, so a reader skimming for the answer can run
    their eye down the left edge and skip it — and a reader who wants to know
    what it actually ran has it in order, in a face that does not pretend a
    shell command is a sentence.

    Dimmer than the note beside it, because Odin's own remarks are about the
    conversation and this is the agent muttering.
  */
  .work {
    margin: 6px 0;
    padding: 2px 0 2px 8px;
    /* Neutral on purpose: the drawing's action colour is the same green that
       means "added" all over this page, and a rail in it reads as a verdict on
       work that has not finished. */
    border-left: 2px dotted color-mix(in srgb, var(--text) 26%, transparent);
  }

  .step {
    margin: 1px 0;
    color: color-mix(in srgb, var(--muted) 85%, transparent);
    font-family: var(--mono);
    font-size: 10px;
    line-height: 1.45;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  /*
   * The act, and only the act.
   *
   * The colour is on the name and the glyph. What follows stays the log's own
   * grey — it is a path or a command, and a line coloured end to end is a line
   * that reads as an alert rather than as a record.
   */
  .act {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    vertical-align: -1px;
  }

  .act-name { font-weight: 600; }

  /* Unchanged: reading is what an agent does most, and the thing a reader is
     least interested in. It should recede. */
  .act-read { color: var(--muted); }

  /* Writing is the one that changes their branch. */
  .act-write { color: var(--warning, #e2b341); }

  /* And running something is the one that can do anything at all. Green
     because that is what a terminal has always been. */
  .act-run { color: var(--added, #3fb950); }

  .act-other { color: var(--muted); }

  /* The thinking and the tool calls read differently and are marked
     differently: one is the agent talking to itself, the other is something it
     did to the checkout. */
  .step:first-letter {
    color: color-mix(in srgb, var(--text) 55%, transparent);
  }

  /* A picture a step names, drawn small against the rail the step is set
     against — it belongs to the working-out and should not out-shout the
     answer beside it. The same size as the row of attachments above the ask
     box, because it is usually the very same screenshot. */
  .step-shot {
    display: block;
    margin: 2px 0 4px;
    padding: 0;
    border: 0;
    background: none;
    line-height: 0;
    cursor: zoom-in;
  }

  .step-shot img {
    max-width: 96px;
    max-height: 64px;
    border-radius: 4px;
    border: 1px solid color-mix(in srgb, var(--text) 20%, transparent);
    /* A screenshot of a dark window on a dark panel needs an edge to be a
       thing rather than a hole. */
    background: color-mix(in srgb, var(--text) 6%, transparent);
    object-fit: cover;
  }

  .step-shot:hover img {
    border-color: color-mix(in srgb, var(--text) 45%, transparent);
  }

  .step-shot:focus-visible {
    outline: 2px solid var(--action, #007C36);
    outline-offset: 2px;
  }

  /*
    The reader's own question, said back to them.

    A button because it goes somewhere, and drawn as a quote because that is
    what it is: the thing that started this, sitting above the answer to it.
  */
  /* The quote takes the room, the retry takes what it needs at the end. */
  .ask-row {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 8px 0 6px;
  }

  /*
   * A question quoted in the log.
   *
   * Named for itself rather than sharing `.asked` with the permission row above
   * — they are two different things that happened to be called the same, and
   * the row's own rules reached in here: its `nowrap` and its ellipsis, which
   * are right for one line of "May I …?" and wrong for a question of any
   * length. What that looked like was a prompt running off the right edge of
   * the console with no way to read the end of it.
   */
  .quoted {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    flex: 1 1 auto;
    min-width: 0;
    margin: 0;
    padding: 5px 7px;
    border: 0;
    border-left: 2px solid var(--action, #0a84ff);
    border-radius: 0 4px 4px 0;
    background: color-mix(in srgb, var(--text) 7%, transparent);
    color: var(--text);
    font: inherit;
    font-size: 11px;
    text-align: left;
    cursor: pointer;
  }

  .quoted:hover {
    background: color-mix(in srgb, var(--text) 12%, transparent);
  }

  .quoted.unfinished {
    border-left-color: var(--removed, #f85149);
  }

  /* Square, because it holds a mark rather than a word. */
  .quoted-again {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    width: 22px;
    height: 22px;
    margin: 0;
    padding: 0;
    border: 1px solid color-mix(in srgb, var(--text) 22%, transparent);
    border-radius: 4px;
    background: transparent;
    color: var(--muted);
    font: inherit;
    cursor: pointer;
  }

  .quoted-again:hover {
    color: var(--text);
    background: color-mix(in srgb, var(--text) 10%, transparent);
  }

  .quoted-face {
    flex: 0 0 auto;
    width: 15px;
    height: 15px;
    border-radius: 50%;
  }

  .quoted-face.initials {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: color-mix(in srgb, var(--text) 20%, transparent);
    font-size: 8px;
    font-weight: 700;
  }

  .quoted-what {
    flex: 1 1 auto;
    min-width: 0;
    /* Wrapped, and said here rather than left to be inherited: `white-space`
       comes down from whatever is above, and a question is as long as somebody
       felt like making it. The renderer inside brings its own paragraphs, so
       this is `normal` rather than `pre-wrap` — a `pre-wrap` around it would
       put the markdown's own newlines back on top of the paragraphs it has
       already made. */
    white-space: normal;
    overflow-wrap: anywhere;
    line-height: 1.4;
    text-align: left;
  }
  /* A quoted question is a line or two of a log, so what is inside it sits
     tighter than an answer does: no margin above the first thing in it, and
     none below the last. */
  .quoted-what :global(.rendered > *:first-child) { margin-top: 0; }
  .quoted-what :global(.rendered > *:last-child) { margin-bottom: 0; }

  .terminal-empty {
    margin: 0;
    color: var(--muted);
    font-size: 10.5px;
  }
</style>
