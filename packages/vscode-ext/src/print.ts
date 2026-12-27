import { createHash } from "node:crypto";

import type { ChangeGraph, FileNode } from "@odin/core";

export function printOfNode(node: FileNode): string {
  const hash = createHash("sha1");
  hash.update(`${node.status}\u0000${node.prevPath ?? ""}\u0000${node.binary ? 1 : 0}\u0000`);
  for (const hunk of node.hunks) {
    for (const line of hunk.lines) {
      if (line.kind === "ctx") continue;
      hash.update(`${line.kind}\u0000${line.text}\u0001`);
    }
  }
  return hash.digest("hex");
}

export function printsOf(graph: ChangeGraph): (path: string) => string | undefined {
  const byPath = new Map(graph.nodes.map((node) => [node.path, node]));
  const cache = new Map<string, string>();
  return (path) => {
    const node = byPath.get(path);
    if (!node) return undefined;
    let print = cache.get(path);
    if (print === undefined) {
      print = printOfNode(node);
      cache.set(path, print);
    }
    return print;
  };
}
