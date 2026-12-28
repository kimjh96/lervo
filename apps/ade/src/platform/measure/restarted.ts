// What a person had not sent, or had only just sent, after the page starts again (ADE craft rules,
// 17). The scene stages it and loads the page anew, as the interface's restart does; the page then
// runs the same scene, which reports what came back. The window, its process and its store, which a
// capture keeps in memory only, stay: a scene does not show what the end of the app itself keeps.

import { attach, cardAlert, cardHolds, press } from "./card";
import {
  atRest,
  HISTORY,
  openWorkspace,
  replyField,
  type Report,
  startScreenIn,
  type,
  waitFor,
  type WindowSize,
} from "./page";

const DRAFT = "Compare the two pictures, and keep the shorter title of the two.";
/** Works for a while before the core answers (`session-host/examples/interface/starts.rs`). */
const START = "Write the audit of the two pictures, and name what each of them lacks.";

/** Says that this window's page has started again since the scene staged its state. */
const RESTARTED = "lervo.measure.restarted";

/** Runs `stage`, then loads the page anew; answers in the page that loaded. */
async function afterRestart(stage: () => Promise<void>): Promise<void> {
  if (sessionStorage.getItem(RESTARTED) !== null) return;
  await stage();
  sessionStorage.setItem(RESTARTED, "yes");
  location.reload();
  await new Promise(() => undefined);
}

/** What the card holds in the page that started again. */
async function told(): Promise<Report> {
  await atRest();
  return { windowWidth: innerWidth, ...(await cardHolds()) };
}

/** A conversation's draft with two pictures and a file. */
export async function draftBack(size: WindowSize): Promise<Report> {
  await startScreenIn(size);
  await afterRestart(async () => {
    await openWorkspace(HISTORY);
    const field = await replyField();
    await attach();
    await type(field, DRAFT);
    await atRest();
  });
  await openWorkspace(HISTORY);
  await replyField();
  return told();
}

/** The start card after the page ended while the core still worked on the start. */
export async function startCutOff(size: WindowSize): Promise<Report> {
  await startScreenIn(size);
  await afterRestart(async () => {
    await attach();
    await press(START);
  });
  await waitFor(cardAlert);
  return told();
}
