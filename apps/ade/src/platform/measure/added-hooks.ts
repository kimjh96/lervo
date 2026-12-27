// What the start screen says after a folder was added (Lervo ADE projects, "Adding a project"). The
// scripted core without projects (`capture-window.mjs --core without-projects`) holds two folders and
// answers each with one of the contract's own examples (`session-host/examples/interface/projects.rs`).

import type { ApplicationCommands } from "../../ports/session-host";
import { firstRun } from "./first-run";
import { dragFolder } from "./folder-drag";
import { type Report, waitFor } from "./page";

/** Its hooks are installed, and can be undone. */
const INSTALLS = "argo";
/** Its hooks are kept out by a file Lervo cannot merge. */
const BLOCKED = "harbor";
/** Longer than any of the notice's motions and the moment its words stay to be read. */
const REST_MS = 2_000;
const rest = () => new Promise((resolve) => setTimeout(resolve, REST_MS));

/**
 * The notice's actions, in order: what the person can do about the hooks, then the one that closes
 * the notice. A file's button carries its path as a title, and an action has none.
 */
function actions(): HTMLElement[] | null {
  const found = document.querySelectorAll<HTMLElement>('main [role="status"] button:not([title])');
  return found.length === 0 ? null : [...found];
}

/** Drops the core's own `folder` on the welcome and answers the notice about its hooks, at rest. */
async function added(folder: string, commands: ApplicationCommands): Promise<HTMLElement> {
  await firstRun();
  const { path } = await commands.run("projects.location");
  await dragFolder("drop", `${path}/${folder}`);
  await waitFor(actions);
  await rest();
  const notice = actions()?.[0]?.closest<HTMLElement>('[role="status"]');
  if (notice === undefined || notice === null) throw new Error("measure_notice_left");
  return notice;
}

const report = (notice: HTMLElement): Report => ({
  said: notice.innerText,
  files: [...notice.querySelectorAll<HTMLElement>("[title]")].map((file) => file.title).join(" "),
});

/** The files Lervo changed, with Undo. */
export const hooksInstalled = async (commands: ApplicationCommands) =>
  report(await added(INSTALLS, commands));

/** The code and the file that kept the hooks out. */
export const hooksBlocked = async (commands: ApplicationCommands) =>
  report(await added(BLOCKED, commands));

/** What the notice says once Undo put the files back. */
export async function hooksUndone(commands: ApplicationCommands): Promise<Report> {
  const notice = await added(INSTALLS, commands);
  const undo = actions()?.[0];
  undo?.click();
  await waitFor(() => (undo?.isConnected === true ? null : actions()));
  await rest();
  return report(notice);
}
