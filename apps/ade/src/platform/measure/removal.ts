// A removal, and what the interface says after it (ADE craft rules, 17). The scripted core answers
// each workspace's removal in its own way (`session-host/examples/interface/core.rs`): a refusal
// shows whether it reads whole under the header and whether the title and trash button stay, and a
// removal that leaves a folder shows how the start screen names it.

import {
  atRest,
  DEPLOY,
  edges,
  HISTORY,
  openWorkspace,
  replyField,
  type Report,
  type ScriptedRoom,
  startScreenIn,
  STREAM,
  turnToNewWork,
  waitFor,
  type WindowSize,
} from "./page";

/** The header's words, as a person reads them ("workspace.retire.action", "…confirm"). */
const REMOVE = '[aria-label="Remove workspace"]';
const CONFIRM = "Remove";
/** The note's retry ("start.unreadFolders.again"). */
const CHECK_AGAIN = "Check again";

const header = () => document.querySelector<HTMLElement>("main header");

/** The workspace a scene removes. */
interface Removed extends ScriptedRoom {
  /** It opens in the terminal, which has no reply field to wait for. */
  readonly terminal?: true;
}

/** Refused with `workspace_holds_only_copy`, the longest refusal. */
export const HOLDS_ONLY_COPY: Removed = { title: HISTORY };
/** Refused with `workspace_partly_removed`. */
export const PARTLY_REMOVED: Removed = STREAM;
/** Removed, with a folder left. */
const LEAVES_A_FOLDER: Removed = DEPLOY;

/**
 * Refused first with `worktrees_unreadable`, then removed without its work handed on. The first
 * read of what it left fails with `worktrees_unreadable`, the next `workspace_members_unknown`.
 */
export const UNREADABLE: Removed = { title: "Echo in the terminal", terminal: true };

/** Opens `workspace` in a window of `size`, and answers its trash button at rest. */
async function opened(workspace: Removed, size: WindowSize): Promise<HTMLElement> {
  await startScreenIn(size);
  await openWorkspace(workspace.title, workspace.project);
  if (workspace.terminal !== true) await replyField();
  const remove = await waitFor(() => header()?.querySelector<HTMLElement>(REMOVE) ?? null);
  await atRest();
  return remove;
}

/** Presses the trash button and answers its question. */
async function confirmed(remove: HTMLElement): Promise<void> {
  remove.click();
  const confirm = await waitFor(
    () =>
      [...(header()?.querySelectorAll("button") ?? [])].find(
        (button) => button.textContent?.trim() === CONFIRM,
      ) ?? null,
  );
  confirm.click();
}

/** Removes a workspace against a refusal, and reports where the header's parts stand around it. */
export async function removalRefused(workspace: Removed, size: WindowSize): Promise<Report> {
  const remove = await opened(workspace, size);
  const title = () => header()?.querySelector("h1");
  const before = { title: edges(title()), remove: edges(remove) };
  await confirmed(remove);
  const alert = await waitFor(() => document.querySelector<HTMLElement>('[role="alert"]'));
  await atRest();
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

/** Removes a workspace whose folder stays, and reports the start screen's note about it. */
export async function folderLeft(size: WindowSize): Promise<Report> {
  await confirmed(await opened(LEAVES_A_FOLDER, size));
  const note = await waitFor(() => document.querySelector<HTMLElement>('[role="status"] [title]'));
  await atRest();
  const notice = note.closest('[role="status"]');
  return {
    windowWidth: innerWidth,
    notice: edges(notice),
    folder: edges(note),
    path: note.title,
    said: notice?.textContent ?? "",
  };
}

/** A button of the start screen's note, by its words. */
const noteButton = (words: string) =>
  [...document.querySelectorAll<HTMLElement>('main [role="status"] button')].find(
    (button) => button.textContent?.trim() === words,
  ) ?? null;

/**
 * Removes a workspace whose folders could not be read at first, on the second try, and reports the
 * start screen's note about what that left. `again` presses the note's Check again first.
 */
export async function foldersUnread(size: WindowSize, again = false): Promise<Report> {
  const remove = await opened(UNREADABLE, size);
  await confirmed(remove);
  const refusal = (code: string) =>
    waitFor(
      () =>
        [...document.querySelectorAll<HTMLElement>('[role="alert"]')].find((alert) =>
          alert.textContent?.includes(code),
        ) ?? null,
    );
  await refusal("worktrees_unreadable");
  await atRest();
  await confirmed(await waitFor(() => header()?.querySelector<HTMLElement>(REMOVE) ?? null));
  await refusal("work_not_handed_on");
  await atRest();
  turnToNewWork();
  // The view that is leaving still holds its own empty status, so the note is told by its actions.
  const notice = await waitFor(() =>
    document.querySelector<HTMLElement>('main [role="status"]:has(button)'),
  );
  await atRest();
  if (again) {
    const check = await waitFor(() => noteButton(CHECK_AGAIN));
    check.click();
    await waitFor(() =>
      notice.textContent?.includes("workspace_members_unknown") ? notice : null,
    );
    await atRest();
  }
  return {
    windowWidth: innerWidth,
    notice: edges(notice),
    said: notice.textContent ?? "",
  };
}
