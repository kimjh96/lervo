// The places that show a change the core refused, and what the core could not read (ADE craft rules,
// 17). The scripted core refuses each change with a code the Lervo core gives it
// (`capture-window.mjs --core refusing`, `session-host/examples/interface/refusals.rs`), so each
// scene makes the change as a person does and holds the line that says it did not happen.

import {
  atRest,
  edges,
  HISTORY,
  openWorkspace,
  replyField,
  type Report,
  startScreenIn,
  switcher,
  turnToAnotherProject,
  waitFor,
  type WindowSize,
} from "./page";
import { words } from "./words";

/** The sidebar's team. */
const team = () => `nav section[aria-label="${words("agents.label")}"]`;
/** An agent of the scripted team, and a name no agent of it has. */
const AGENT = "Theo";
const NEW_NAME = "Bora";
/** The sidebar's rows that say they are what the main area shows. */
const CURRENT_ROW = 'nav [aria-current="page"]';
/** A role the scripted team lacks. */
const ROLE = "Researcher";

/** The line under a refused change, once it says `text`. */
const lineSaying = (text: string) =>
  waitFor(
    () =>
      [...document.querySelectorAll<HTMLElement>('[role="alert"], [role="status"]')].find((line) =>
        line.textContent?.includes(text),
      ) ?? null,
  );

/** What the line that shows the message `id` says and where it stands, at rest. */
async function told(id: string, unknown: Record<string, string> = { code: "" }): Promise<Report> {
  const text = words(id, unknown);
  await lineSaying(text);
  await atRest();
  const line = await lineSaying(text);
  return {
    windowWidth: innerWidth,
    line: edges(line),
    said: line.innerText,
    cut: line.scrollWidth > line.clientWidth,
  };
}

/** The button in `place` that reads `text`; an agent's row starts with the letter of its mark. */
const button = (text: string, place = "body") =>
  waitFor(
    () =>
      [...document.querySelectorAll<HTMLElement>(`${place} :is(button, [role="menuitem"])`)].find(
        (candidate) => candidate.textContent?.includes(text) && !candidate.closest("[inert]"),
      ) ?? null,
  );

/** Puts `text` into a one-line field the way React reads it. */
function write(field: HTMLInputElement, text: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Gives the name being edited `text`, and Return. */
async function rename(place: string, text: string): Promise<void> {
  const field = await waitFor(() => document.querySelector<HTMLInputElement>(`${place} input`));
  write(field, text);
  field.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
  );
}

/** The team of a project the core cannot read. */
export async function agentsUnread(size: WindowSize): Promise<Report> {
  await startScreenIn(size);
  await turnToAnotherProject();
  return told("agents.failed");
}

/** The hire sheet, whose name stays for another try. */
export async function hireRefused(size: WindowSize): Promise<Report> {
  await startScreenIn(size);
  const menu = await waitFor(() =>
    document.querySelector<HTMLElement>(`${team()} [aria-label="${words("agents.hire")}"]`),
  );
  menu.click();
  (await button(ROLE)).click();
  const name = await waitFor(() =>
    document.querySelector<HTMLInputElement>('[role="dialog"] input'),
  );
  await atRest();
  write(name, NEW_NAME);
  (await button(words("agents.sheet.hire.submit"), '[role="dialog"]')).click();
  return { ...(await told("agents.sheet.failed")), kept: name.value };
}

/** An agent's profile. */
export async function agentRenameRefused(size: WindowSize): Promise<Report> {
  await startScreenIn(size);
  (await button(AGENT, team())).click();
  (
    await waitFor(() =>
      document.querySelector<HTMLElement>(`main h1 [title="${words("agents.profile.rename")}"]`),
    )
  ).click();
  await rename("main h1", NEW_NAME);
  const current = [...document.querySelectorAll<HTMLElement>(CURRENT_ROW)];
  return {
    ...(await told("agents.profile.failed")),
    // Only the agent's own row may read as current while its profile shows.
    currentRows: current.map((row) => row.innerText).join(", "),
  };
}

/** The project switcher. */
export async function projectRenameRefused(size: WindowSize): Promise<Report> {
  await startScreenIn(size);
  const row = await waitFor(switcher);
  row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, detail: 2 }));
  await rename("nav", `${NEW_NAME}'s project`);
  return told("projects.failed");
}

/** The conversations' list, after a new title. */
export async function titleRefused(size: WindowSize): Promise<Report> {
  await startScreenIn(size);
  await openWorkspace(HISTORY);
  await replyField();
  (
    await waitFor(() =>
      document.querySelector<HTMLElement>(`main header [title="${words("workspaces.rename")}"]`),
    )
  ).click();
  await rename("main header", `${HISTORY} again`);
  return told("workspaces.changeFailed");
}

/** The footer's line about checks that did not finish, opened. */
export async function attentionUnread(size: WindowSize): Promise<Report> {
  await startScreenIn(size);
  const line = await waitFor(
    () =>
      [...document.querySelectorAll<HTMLElement>('nav [role="status"] button')].find((candidate) =>
        candidate.textContent?.includes(words("connection.notice.attentionUnread")),
      ) ?? null,
  );
  line.click();
  return told("connection.notice.attentionUnread.detail", { codes: "" });
}
