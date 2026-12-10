import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { ChangeGraph, FileNode } from "@odin/core";
import { changeView } from "@odin/webview";

import { changeModel, pickerOf } from "../../browser-ext/src/picker.js";
import { fileIcons, graphIcons, iconsFrom, withFolderIcons } from "../src/file-icons.js";

const packed = join(__dirname, "../dist/media/file-icons.json");
const read = (path: string) => readFileSync(join(__dirname, "..", "..", path), "utf8");

function file(path: string): FileNode {
  return {
    id: `n:${path}`,
    path,
    status: "modified",
    language: "typescript",
    binary: false,
    stats: { additions: 1, deletions: 0 },
    hunks: [],
    symbols: [],
  };
}

const graph: ChangeGraph = {
  schemaVersion: "0.1.0",
  meta: { baseRef: "main", headRef: "feature", generator: "test" },
  nodes: [file("src/orders/Order.ts"), file("src/orders/Order.test.ts"), file("test/fixtures/order.json"), file("README.md")],
  edges: [],
};

describe.skipIf(!existsSync(packed))("the browser's sidebar when it reads through VS Code", () => {
  iconsFrom(join(__dirname, ".."));

  it("has the same file and folder icons VS Code's own sidebar draws for the same change", () => {
    const icons = graphIcons(graph)!;
    const fromVsCode = fileIcons(graph.nodes.map((node) => node.path))!;
    const vsCodeTree = withFolderIcons(changeView(graph, () => false).tree, fromVsCode);

    const browser = changeModel(graph, new Set(), pickerOf([], "", { state: "open", author: "" }), icons);

    expect(browser.change!.tree).toEqual(vsCodeTree);
    expect(browser.fileIcons).toEqual(fromVsCode);
    expect(browser.fileIcons!.of["src/orders/Order.ts"]).toBe("typescript");
    expect(browser.change!.tree.folders.some((folder) => folder.icon?.startsWith("folder-"))).toBe(true);
  });

  it("draws as before when VS Code sent no icons", () => {
    const plain = changeModel(graph, new Set(), pickerOf([], "", { state: "open", author: "" }));
    expect(plain.fileIcons).toBeUndefined();
    expect(plain.change!.tree.folders.every((folder) => folder.icon === undefined)).toBe(true);
  });
});

describe("what VS Code sends the browser with a reading", () => {
  it("carries the icons only while the reader keeps file icons on", () => {
    const bridge = read("vscode-ext/src/bridge.ts");
    expect(bridge).toMatch(/return this\.iconsShown\(\) \? graphIcons\(graph\) : undefined;/);
    expect(bridge).toMatch(/return \{ type: "graph", graph, \.\.\.\(icons \? \{ icons \} : \{\}\) \};/);
    expect(bridge).not.toMatch(/sink\.send\(\{ type: "graph", graph: sentGraph \}\)/);
    expect(read("vscode-ext/src/extension.ts")).toMatch(/\(\) => GraphPanel\.settings\?\.read\(\)\?\.fileIcons !== false,/);
    expect(read("browser-ext/src/session.ts")).toMatch(/on\.graph\(event\.graph as ChangeGraph, event\.icons as SidebarIcons \| undefined\)/);
  });
});
