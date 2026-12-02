import { settings } from "../state.svelte.js";
import { narration } from "./narrator.svelte.js";
import { canSpeak, utter } from "./voices.js";

export const WAIT_FOR_NARRATION_MS = 120_000;

const queue: string[] = [];
let speaking = false;

function quiet(): Promise<void> {
  const until = Date.now() + WAIT_FOR_NARRATION_MS;
  return new Promise((resolve) => {
    const look = () => {
      if (!narration.current || Date.now() > until) resolve();
      else setTimeout(look, 500);
    };
    look();
  });
}

async function next(): Promise<void> {
  if (speaking) return;
  const text = queue.shift();
  if (text === undefined) return;
  speaking = true;
  await quiet();
  await new Promise<void>((resolve) => {
    const limit = setTimeout(resolve, 30_000);
    utter(
      text,
      () => undefined,
      () => {
        clearTimeout(limit);
        resolve();
      },
    );
  });
  speaking = false;
  void next();
}

export function announce(text: string): void {
  if (!settings.agentAnnouncements || !text.trim() || !canSpeak()) return;
  if (queue.includes(text)) return;
  queue.push(text);
  void next();
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("message", (event: MessageEvent) => {
    const message = event.data as { type?: string; text?: unknown };
    if (message?.type !== "announce" || typeof message.text !== "string") return;
    announce(message.text);
  });
}
