import { settings } from "../state.svelte.js";
import { mark } from "../sidebar/state.svelte.js";
import { fileAt, leftFile } from "./playhead.js";
import { tour } from "./state.svelte.js";

function reading(): string | null {
  if (!tour.active) return null;
  const frames = tour.data?.topics[tour.topic]?.frames;
  return frames ? fileAt(frames, tour.frame) : null;
}

let before: string | null = null;

$effect.root(() => {
  $effect(() => {
    const now = reading();
    const left = leftFile(before, now, settings.tourAutoView);
    before = now;
    if (left) mark(left, true);
  });
});
