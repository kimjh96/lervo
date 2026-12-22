// A removal the core refuses, in the conversation's header (ADE craft rules, 17). The scripted core
// refuses every removal with `workspace_holds_only_copy`, whose sentence is the header's longest,
// so this scene shows whether it reads whole and whether the title and the marks beside it stay.

import {
  HISTORY,
  openWorkspace,
  replyField,
  type Report,
  rounded,
  startScreen,
  waitFor,
} from "./page";

/** The header's words, as a person reads them ("workspace.retire.action", "…confirm"). */
const REMOVE = '[aria-label="Remove workspace"]';
const CONFIRM = "Remove";

const header = () => document.querySelector<HTMLElement>("main header");

/** Longer than any motion, so what is read has come to rest. */
const REST_MS = 1_000;
const rest = () => new Promise((resolve) => setTimeout(resolve, REST_MS));

/** An element's edges in the window, as `left-right/top-bottom`. */
function edges(element: Element | null | undefined): string {
  if (element === null || element === undefined) return "absent";
  const box = element.getBoundingClientRect();
  return `${rounded(box.left)}-${rounded(box.right)}/${rounded(box.top)}-${rounded(box.bottom)}`;
}

/** Presses Remove, answers the question, and reports where the header's parts stand before and after. */
export async function removalRefused(size: "opened" | "smallest"): Promise<Report> {
  await startScreen();
  if (size === "smallest") {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("measure_smallest");
  }
  await openWorkspace(HISTORY);
  await replyField();
  const remove = await waitFor(() => header()?.querySelector<HTMLElement>(REMOVE) ?? null);
  await rest();
  const title = () => header()?.querySelector("h1");
  const before = { title: edges(title()), remove: edges(remove) };
  remove.click();
  const confirm = await waitFor(
    () =>
      [...(header()?.querySelectorAll("button") ?? [])].find(
        (button) => button.textContent?.trim() === CONFIRM,
      ) ?? null,
  );
  confirm.click();
  const alert = await waitFor(() => document.querySelector<HTMLElement>('main [role="alert"]'));
  await rest();
  return {
    windowWidth: innerWidth,
    header: edges(header()),
    titleBefore: before.title,
    titleAfter: edges(title()),
    removeBefore: before.remove,
    removeAfter: edges(document.querySelector(REMOVE)),
    alert: edges(alert),
    said: alert.textContent ?? "",
  };
}
