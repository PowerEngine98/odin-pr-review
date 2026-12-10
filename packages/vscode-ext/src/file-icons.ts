import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { ChangeGraph } from "@odin/core";
import {
  addIcon,
  changeView,
  folderLabels,
  fileIconsFor,
  folderIconNamesFor,
  withFolderIcons as sharedFolderIcons,
  type FileIcons,
  type FolderIcons,
  type FolderView,
  type IconTable,
  type SidebarIcons,
} from "@odin/webview";

let table: IconTable | undefined;
let from: string | undefined;

export function iconsFrom(extension: string): void {
  from = join(extension, "dist", "media", "file-icons.json");
  table = undefined;
}

function loaded(): IconTable | undefined {
  if (table || !from) return table;
  try {
    table = JSON.parse(readFileSync(from, "utf8")) as IconTable;
  } catch {
    from = undefined;
  }
  return table;
}

export function fileIcons(paths: Iterable<string>): FileIcons | undefined {
  return fileIconsFor(paths, loaded());
}

function folderIconsOf(label: string, icons: FileIcons, known: IconTable): FolderIcons {
  const names = folderIconNamesFor(label, known);
  return {
    ...(addIcon(icons, names.closed, known) ? { closed: names.closed } : {}),
    ...(addIcon(icons, names.open, known) ? { open: names.open } : {}),
  };
}

export function withFolderIcons(tree: FolderView, icons: FileIcons | undefined): FolderView {
  const known = loaded();
  if (!known || !icons) return tree;
  return sharedFolderIcons(tree, (label) => folderIconsOf(label, icons, known));
}

export function sidebarIcons(paths: Iterable<string>, labels: Iterable<string>): SidebarIcons | undefined {
  const known = loaded();
  const icons = fileIcons(paths);
  if (!known || !icons) return undefined;
  const folders: Record<string, FolderIcons> = {};
  for (const label of labels) folders[label] = folderIconsOf(label, icons, known);
  return { fileIcons: icons, folders };
}

export function graphIcons(graph: ChangeGraph): SidebarIcons | undefined {
  if (!loaded() || !Array.isArray(graph.nodes)) return undefined;
  return sidebarIcons(
    graph.nodes.map((node) => node.path),
    folderLabels(changeView(graph, () => false).tree),
  );
}

export function iconUri(name: string): string | undefined {
  const svg = loaded()?.svgs[name];
  return svg ? `data:image/svg+xml,${encodeURIComponent(svg)}` : undefined;
}
