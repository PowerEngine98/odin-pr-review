import { notify, settings, ui } from "../state.svelte.js";
import { fileAt, leftFile } from "./playhead.js";
import { tour } from "./state.svelte.js";

function reading(): string | null {
  if (!tour.active) return null;
  const frames = tour.data?.topics[tour.topic]?.frames;
  return frames ? fileAt(frames, tour.frame) : null;
}

function markViewed(path: string): void {
  if (ui.viewed.has(path)) return;
  const next = new Set(ui.viewed);
  next.add(path);
  ui.viewed = next;
  notify("viewed", { path, viewed: true });
}

let before: string | null = null;

$effect.root(() => {
  $effect(() => {
    const now = reading();
    const left = leftFile(before, now, settings.tourAutoView);
    before = now;
    if (left) markViewed(left);
  });
});
