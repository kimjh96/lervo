// The failure lines inside a conversation (ADE craft rules, 17): those its log holds, which the
// scripted core seeds (`capture-window.mjs --core refusing`,
// `session-host/examples/interface/notices.rs`), and the one under its reply card when the storage
// has no room for a draft.

import {
  atRest,
  DEPLOY,
  edges,
  LOG,
  openWorkspace,
  replyField,
  type Report,
  type ScriptedRoom,
  startScreenIn,
  STREAM,
  type,
  waitFor,
  type WindowSize,
} from "./page";
import { words } from "./words";

/** The log of `room` once it holds `code`, at rest. */
async function logged(room: ScriptedRoom, code: string, size: WindowSize): Promise<Report> {
  await startScreenIn(size);
  await openWorkspace(room.title, room.project);
  await replyField();
  const log = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(LOG);
    return found?.textContent?.includes(code) === true ? found : null;
  });
  await atRest();
  return {
    windowWidth: innerWidth,
    log: edges(log),
    said: log.innerText,
    cut: log.scrollWidth > log.clientWidth,
  };
}

/** What a room could not do: a message, a check of commitments, and two claims. */
export const roomLines = (size: WindowSize) =>
  logged(DEPLOY, "assignment_path_outside_responsibility", size);

/** What happened to an agent's turn: two that failed, a command, and a wait for memory. */
export const turnLines = (size: WindowSize) => logged(STREAM, "provider_turn_failed", size);

/** The key that fills this window's own storage, which a capture keeps in memory only. */
const FILLER = "lervo.measure.filler";
/** The first piece the storage is filled with; each refusal halves it. */
const FIRST_PIECE = 1 << 20;

/** Fills the storage until not one more character fits. */
function fillStorage(): void {
  for (let piece = FIRST_PIECE, count = 0; piece >= 1; count += 1) {
    try {
      localStorage.setItem(`${FILLER}.${count}`, "x".repeat(piece));
    } catch {
      piece = Math.floor(piece / 2);
    }
  }
}

/** A reply whose words the full storage cannot keep. */
export async function draftNotSaved(size: WindowSize): Promise<Report> {
  await startScreenIn(size);
  await openWorkspace(STREAM.title, STREAM.project);
  const field = await replyField();
  await atRest();
  fillStorage();
  await type(field, "Keep the first line of each check, and say which of them is new.");
  // A draft is saved when the page hides.
  document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  const notSaved = words("conversation.draft.notSaved", { code: "" });
  const line = await waitFor(
    () =>
      [...document.querySelectorAll<HTMLElement>('main [role="alert"], main [role="status"]')].find(
        (candidate) => candidate.textContent?.includes(notSaved),
      ) ?? null,
  );
  await atRest();
  return {
    windowWidth: innerWidth,
    line: edges(line),
    said: line.innerText,
    text: field.value,
  };
}
