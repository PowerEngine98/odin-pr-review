import { notify, settings, ui } from "../state.svelte.js";
import { levelAfterPlan, type Rung } from "./planning.js";

function levelOf(agent: string): Rung {
  return settings.agency?.[agent] ?? "edits";
}

export function setLevel(agent: string, level: Rung): void {
  settings.agency = { ...(settings.agency ?? {}), [agent]: level };
}

export function choose(agent: string, level: Rung): void {
  forget(agent);
  setLevel(agent, level);
}

export function startPlanning(agent: string): void {
  const now = levelOf(agent);
  if (now !== "read" && now !== "ask" && !settings.agencyBeforePlan?.[agent]) {
    settings.agencyBeforePlan = { ...(settings.agencyBeforePlan ?? {}), [agent]: now };
  }
  if ((ui.rungs[agent] ?? []).includes("read")) setLevel(agent, "read");
}

function forget(agent: string): void {
  if (!settings.agencyBeforePlan?.[agent]) return;
  const { [agent]: _gone, ...rest } = settings.agencyBeforePlan;
  settings.agencyBeforePlan = rest;
}

export function answerApproval(id: string, yes: boolean, tool: string | undefined, agent: string | undefined): void {
  if (yes && tool === "ExitPlanMode" && agent) {
    const rungs = new Set(ui.rungs[agent] ?? ["ask"]);
    const now = rungs.has(levelOf(agent)) ? levelOf(agent) : "ask";
    const next = levelAfterPlan(settings.agencyBeforePlan?.[agent], now, rungs);
    forget(agent);
    if (next !== levelOf(agent)) setLevel(agent, next);
  }
  notify("answerApproval", { id, allow: yes });
}
