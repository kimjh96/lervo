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
  turnToAnotherProject,
  waitFor,
  type WindowSize,
} from "./page";

/** The words a scene presses, as a person reads them ("agents.hire"). */
const HIRE_MENU = "Hire an Agent";
/** The sheet's own button ("agents.sheet.hire.submit"). */
const HIRE = "Hire";
/** A name edited in place, by its tooltip ("workspaces.rename", "agents.profile.rename"). */
const RENAME = '[title="Rename"]';
/** The switcher's row ("projects.current"). */
const SWITCHER = '[aria-label$=", switch project"]';
/** The sidebar's team ("agents.label"). */
const TEAM = 'nav section[aria-label="Agents"]';
/** An agent of the scripted team, and a name no agent of it has. */
const AGENT = "Theo";
const NEW_NAME = "Bora";
/** The sidebar's rows that say they are what the main area shows. */
const CURRENT_ROW = 'nav [aria-current="page"]';
/** A role the scripted team lacks. */
const ROLE = "Researcher";

/** The line under a refused change, once it says `words`. */
const lineSaying = (words: string) =>
  waitFor(
    () =>
      [...document.querySelectorAll<HTMLElement>('[role="alert"], [role="status"]')].find((line) =>
        line.textContent?.includes(words),
      ) ?? null,
  );

/** What the line says and where it stands, at rest. */
async function told(words: string): Promise<Report> {
  await lineSaying(words);
  await atRest();
  const line = await lineSaying(words);
  return {
    windowWidth: innerWidth,
    line: edges(line),
    said: line.innerText,
    cut: line.scrollWidth > line.clientWidth,
  };
}

/** The button in `place` that reads `words`; an agent's row starts with the letter of its mark. */
const button = (words: string, place = "body") =>
  waitFor(
    () =>
      [...document.querySelectorAll<HTMLElement>(`${place} :is(button, [role="menuitem"])`)].find(
        (candidate) => candidate.textContent?.includes(words) && !candidate.closest("[inert]"),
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

/** The team of a project the core cannot read ("agents.failed"). */
export async function agentsUnread(size: WindowSize): Promise<Report> {
  await startScreenIn(size);
  await turnToAnotherProject();
  return told("could not list or hire the agents");
}

/** The hire sheet, whose name stays for another try ("agents.sheet.failed"). */
export async function hireRefused(size: WindowSize): Promise<Report> {
  await startScreenIn(size);
  const menu = await waitFor(() =>
    document.querySelector<HTMLElement>(`${TEAM} [aria-label="${HIRE_MENU}"]`),
  );
  menu.click();
  (await button(ROLE)).click();
  const name = await waitFor(() =>
    document.querySelector<HTMLInputElement>('[role="dialog"] input'),
  );
  await atRest();
  write(name, NEW_NAME);
  (await button(HIRE, '[role="dialog"]')).click();
  return { ...(await told("could not hire the agent")), kept: name.value };
}

/** An agent's profile ("agents.profile.failed"). */
export async function agentRenameRefused(size: WindowSize): Promise<Report> {
  await startScreenIn(size);
  (await button(AGENT, TEAM)).click();
  (await waitFor(() => document.querySelector<HTMLElement>(`main h1 ${RENAME}`))).click();
  await rename("main h1", NEW_NAME);
  const current = [...document.querySelectorAll<HTMLElement>(CURRENT_ROW)];
  return {
    ...(await told("could not change the agent")),
    // Only the agent's own row may read as current while its profile shows.
    currentRows: current.map((row) => row.innerText).join(", "),
  };
}

/** The project switcher ("projects.failed"). */
export async function projectRenameRefused(size: WindowSize): Promise<Report> {
  await startScreenIn(size);
  const row = await waitFor(() => document.querySelector<HTMLElement>(SWITCHER));
  row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, detail: 2 }));
  await rename("nav", `${NEW_NAME}'s project`);
  return told("could not change the project");
}

/** The conversations' list, after a new title ("workspaces.changeFailed"). */
export async function titleRefused(size: WindowSize): Promise<Report> {
  await startScreenIn(size);
  await openWorkspace(HISTORY);
  await replyField();
  (await waitFor(() => document.querySelector<HTMLElement>(`main header ${RENAME}`))).click();
  await rename("main header", `${HISTORY} again`);
  return told("could not change the conversation");
}

/** The footer's line about checks that did not finish, opened ("connection.notice.attentionUnread"). */
export async function attentionUnread(size: WindowSize): Promise<Report> {
  await startScreenIn(size);
  const line = await waitFor(
    () =>
      [...document.querySelectorAll<HTMLElement>('nav [role="status"] button')].find((candidate) =>
        candidate.textContent?.includes("could not check for problems"),
      ) ?? null,
  );
  line.click();
  return told("Whether something needs you is not known");
}
