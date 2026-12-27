// The line under an answer a hook held (ADR-0985), in the real window. The scripted core served
// `with-held-answer` ends its conversation with such a turn. Each scene opens that conversation and
// reports where the answer and its line stand; the ones that press the line read both in every frame
// until they rest, so a jump between two still pictures shows as a number.

import { HISTORY, LOG, nextPaint, openWorkspace, type Report, rounded, waitFor } from "./page";

/** The held answer's first words, and the first of the words behind its line (`held.rs`). */
const ANSWER = "The flaky test is fixed.";
const BEHIND = "Next I read the record this fix belongs to.";
/** Longer than any motion of the line, so the last frames read are at rest. */
const WATCH_MS = 1_000;

const paragraph = (text: string): HTMLElement | null =>
  [...document.querySelectorAll<HTMLElement>(`${LOG} p`)].find((said) =>
    said.textContent.includes(text),
  ) ?? null;

/**
 * The line: the one button after the answer that opens something. The tool calls `held.rs` puts
 * there have nothing to open. Two such buttons would leave the line unnamed, so none is answered.
 */
const line = (): HTMLButtonElement | null => {
  const answer = paragraph(ANSWER);
  if (answer === null) return null;
  const [found, ...others] = [
    ...document.querySelectorAll<HTMLButtonElement>(`${LOG} button[aria-expanded]`),
  ].filter(
    (button) => (answer.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
  );
  return found !== undefined && others.length === 0 ? found : null;
};

const topOf = (element: HTMLElement | null): number =>
  element?.getBoundingClientRect().top ?? Number.NaN;

/** Reads the answer's and the line's place in each frame until `WATCH_MS` has passed. */
async function watched(): Promise<{ answer: number[]; line: number[] }> {
  const tops = { answer: [] as number[], line: [] as number[] };
  const until = performance.now() + WATCH_MS;
  do {
    tops.answer.push(topOf(paragraph(ANSWER)));
    tops.line.push(topOf(line()));
  } while ((await nextPaint()) < until);
  return tops;
}

/** The furthest one frame moved from the frame before it, in px; NaN once a frame lacked it. */
const largestStep = (tops: readonly number[]): number =>
  rounded(Math.max(0, ...tops.slice(1).map((top, at) => Math.abs(top - (tops[at] ?? Number.NaN)))));

const moved = (tops: readonly number[]): number =>
  rounded((tops.at(-1) ?? Number.NaN) - (tops[0] ?? Number.NaN));

/** Presses the line and reports how the answer and the line moved until they rested. */
async function pressed(name: "opening" | "closing"): Promise<Report> {
  const button = await waitFor(line);
  const frames = watched();
  button.click();
  const { answer, line: lineTops } = await frames;
  return {
    [`${name}Frames`]: answer.length,
    [`${name}AnswerMovedPx`]: moved(answer),
    [`${name}AnswerLargestStepPx`]: largestStep(answer),
    [`${name}LineMovedPx`]: moved(lineTops),
    [`${name}LineLargestStepPx`]: largestStep(lineTops),
  };
}

const atRest = (): Report => ({
  line: line()?.textContent.trim() ?? "none",
  wordsShown: paragraph(BEHIND) !== null,
  lineBelowAnswer: topOf(line()) > topOf(paragraph(ANSWER)),
});

/** The held turn as it opens: its answer, with one closed line under it. */
export async function heldAnswer(): Promise<Report> {
  await openWorkspace(HISTORY);
  await waitFor(line);
  const opening = await watched();
  return { ...atRest(), settlingLargestStepPx: largestStep(opening.line) };
}

/** The line pressed once, with the words behind it shown. */
export async function heldAnswerOpened(): Promise<Report> {
  await heldAnswer();
  return { ...(await pressed("opening")), ...atRest() };
}

/** The line pressed twice, so it is closed again. */
export async function heldAnswerClosed(): Promise<Report> {
  await heldAnswer();
  return { ...(await pressed("opening")), ...(await pressed("closing")), ...atRest() };
}
