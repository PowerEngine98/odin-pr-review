import * as vscode from "vscode";

/**
 * Which files the reviewer has marked off, per repository and base.
 *
 * Kept out of the change graph on purpose: this is a note about the reader's
 * progress, not a fact about the change, and two people reviewing the same
 * branch have different answers. It is persisted per workspace so that closing
 * the panel — or the editor — does not lose a morning's reading.
 *
 * The key includes the base branch, since reviewing the same branch against a
 * different base is a different review.
 */
export class ViewedStore {
  private readonly memento: vscode.Memento;
  private readonly listeners = new Set<(paths: string[], viewed: boolean) => void>();
  private readonly staleListeners = new Set<(paths: string[]) => void>();

  private key = "";
  private marked = new Map<string, string>();
  private stale = new Set<string>();

  constructor(memento: vscode.Memento) {
    this.memento = memento;
  }

  open(repo: string, baseRef: string, headRef: string): void {
    this.key = `odin.viewed:${repo}:${baseRef}:${headRef}`;
    this.marked = readMarks(this.memento.get<unknown>(this.key));
    this.stale = new Set(this.memento.get<string[]>(`${this.key}:changed`, []));
  }

  has(path: string): boolean {
    return this.marked.has(path);
  }

  all(): string[] {
    return [...this.marked.keys()];
  }

  changed(): string[] {
    return [...this.stale];
  }

  set(paths: readonly string[], viewed: boolean, printOf?: (path: string) => string | undefined): void {
    let unstaled = false;
    for (const path of paths) {
      if (viewed) {
        this.marked.set(path, printOf?.(path) ?? "");
        if (this.stale.delete(path)) unstaled = true;
      } else {
        this.marked.delete(path);
      }
    }
    this.save();
    for (const listener of this.listeners) listener([...paths], viewed);
    if (unstaled) this.announceStale();
  }

  reconcile(printOf: (path: string) => string | undefined): string[] {
    const moved: string[] = [];
    let adopted = false;
    for (const [path, kept] of this.marked) {
      const now = printOf(path);
      if (now === undefined) continue;
      if (kept === "") {
        this.marked.set(path, now);
        adopted = true;
        continue;
      }
      if (kept === now) continue;
      this.marked.delete(path);
      this.stale.add(path);
      moved.push(path);
    }
    if (moved.length === 0 && !adopted) return moved;
    this.save();
    if (moved.length === 0) return moved;
    for (const listener of this.listeners) listener([...moved], false);
    this.announceStale();
    return moved;
  }

  onDidChange(listener: (paths: string[], viewed: boolean) => void): vscode.Disposable {
    this.listeners.add(listener);
    return new vscode.Disposable(() => this.listeners.delete(listener));
  }

  onDidChangeStale(listener: (paths: string[]) => void): vscode.Disposable {
    this.staleListeners.add(listener);
    return new vscode.Disposable(() => this.staleListeners.delete(listener));
  }

  private save(): void {
    void this.memento.update(this.key, Object.fromEntries(this.marked));
    void this.memento.update(`${this.key}:changed`, [...this.stale]);
  }

  private announceStale(): void {
    for (const listener of this.staleListeners) listener([...this.stale]);
  }
}

function readMarks(stored: unknown): Map<string, string> {
  if (Array.isArray(stored)) {
    return new Map(stored.filter((path): path is string => typeof path === "string").map((path) => [path, ""]));
  }
  if (stored && typeof stored === "object") {
    return new Map(
      Object.entries(stored as Record<string, unknown>).map(([path, print]) => [
        path,
        typeof print === "string" ? print : "",
      ]),
    );
  }
  return new Map();
}
