import { describe, expect, it } from "vitest";

import type { FileNode } from "@odin/core";

import { printOfNode } from "../src/print.js";
import { ViewedStore } from "../src/viewed.js";

function memento(seed: Record<string, unknown> = {}) {
  const held: Record<string, unknown> = { ...seed };
  return {
    held,
    keys: () => Object.keys(held),
    get: <T>(key: string, fallback?: T) => (key in held ? (held[key] as T) : fallback),
    update: (key: string, value: unknown) => {
      held[key] = value;
      return Promise.resolve();
    },
  };
}

function node(path: string, added: string[], context: string[] = [], start = 1): FileNode {
  return {
    id: path,
    path,
    status: "modified",
    language: "kotlin",
    binary: false,
    stats: { additions: added.length, deletions: 0 },
    symbols: [],
    hunks: [
      {
        header: "",
        oldStart: start,
        oldLines: context.length,
        newStart: start,
        newLines: context.length + added.length,
        lines: [
          ...context.map((text) => ({ kind: "ctx" as const, text })),
          ...added.map((text) => ({ kind: "add" as const, text })),
        ],
      },
    ],
  };
}

const prints = (nodes: FileNode[]) => {
  const byPath = new Map(nodes.map((one) => [one.path, printOfNode(one)]));
  return (path: string) => byPath.get(path);
};

function opened(seed?: Record<string, unknown>) {
  const backing = memento(seed);
  const store = new ViewedStore(backing as never);
  store.open("/work/app", "main", "feature");
  return { store, backing };
}

describe("printOfNode", () => {
  it("ignores context and where the hunk sits", () => {
    const one = printOfNode(node("Order.kt", ["val total = 1"], ["class Order"], 1));
    const moved = printOfNode(node("Order.kt", ["val total = 1"], ["class Order {", "}"], 40));
    expect(moved).toBe(one);
  });

  it("changes when the changed lines change", () => {
    expect(printOfNode(node("Order.kt", ["val total = 2"]))).not.toBe(printOfNode(node("Order.kt", ["val total = 1"])));
  });
});

describe("a viewed file whose diff moves on", () => {
  it("is unmarked and listed as changed since viewed", () => {
    const { store } = opened();
    const before = [node("Order.kt", ["val total = 1"]), node("Main.kt", ["fun main() {}"])];
    store.set(["Order.kt", "Main.kt"], true, prints(before));
    const heard: [string[], boolean][] = [];
    const stale: string[][] = [];
    store.onDidChange((paths, viewed) => heard.push([paths, viewed]));
    store.onDidChangeStale((paths) => stale.push(paths));

    const after = [node("Order.kt", ["val total = 2"]), node("Main.kt", ["fun main() {}"])];
    expect(store.reconcile(prints(after))).toEqual(["Order.kt"]);

    expect(store.has("Order.kt")).toBe(false);
    expect(store.has("Main.kt")).toBe(true);
    expect(store.changed()).toEqual(["Order.kt"]);
    expect(heard).toEqual([[["Order.kt"], false]]);
    expect(stale).toEqual([["Order.kt"]]);
  });

  it("stops being changed once it is viewed again", () => {
    const { store } = opened();
    store.set(["Order.kt"], true, prints([node("Order.kt", ["a"])]));
    store.reconcile(prints([node("Order.kt", ["b"])]));
    const stale: string[][] = [];
    store.onDidChangeStale((paths) => stale.push(paths));

    store.set(["Order.kt"], true, prints([node("Order.kt", ["b"])]));

    expect(store.has("Order.kt")).toBe(true);
    expect(store.changed()).toEqual([]);
    expect(stale).toEqual([[]]);
    expect(store.reconcile(prints([node("Order.kt", ["b"])]))).toEqual([]);
  });

  it("leaves files that are not in the reading alone", () => {
    const { store } = opened();
    store.set(["Order.kt"], true, prints([node("Order.kt", ["a"])]));
    expect(store.reconcile(prints([]))).toEqual([]);
    expect(store.has("Order.kt")).toBe(true);
  });

  it("adopts the current diff for marks saved before prints existed", () => {
    const { store } = opened({ "odin.viewed:/work/app:main:feature": ["Order.kt"] });
    expect(store.has("Order.kt")).toBe(true);
    expect(store.reconcile(prints([node("Order.kt", ["a"])]))).toEqual([]);
    expect(store.reconcile(prints([node("Order.kt", ["b"])]))).toEqual(["Order.kt"]);
  });

  it("keeps the changed list across a reload", () => {
    const { store, backing } = opened();
    store.set(["Order.kt"], true, prints([node("Order.kt", ["a"])]));
    store.reconcile(prints([node("Order.kt", ["b"])]));

    const again = new ViewedStore(backing as never);
    again.open("/work/app", "main", "feature");
    expect(again.changed()).toEqual(["Order.kt"]);
    expect(again.has("Order.kt")).toBe(false);
  });
});
