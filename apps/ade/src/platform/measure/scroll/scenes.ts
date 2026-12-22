// The scroll scenes of the real window (ADE motion, "Conversation scroll"; pli_9713a311). They are
// the owner's own reports of the scroll, one part each, over the scripted core's plays
// (`session-host/examples/interface/plays.rs`). A scene only acts and writes down what it did when;
// `scripts/scroll-scenes.mjs` captures the window beside it and judges the painted frames.

import { invoke } from "@tauri-apps/api/core";

import { HISTORY, openWorkspace, replyField, type Report, startScreen, waitFor } from "../page";
import { fling, resize, say, scrollBy, write, writeIn } from "./gestures";
import { jumpButton, log, Recording, rows, sleep } from "./recording";
import { SEGMENT_PX, STRIP_PX, stripLeft } from "./strips";

/** The scripted core's empty conversation, which only a play fills. */
const SHORT = "Tidy the deploy checks";
/** The first turn of the conversation a scene starts. */
const FIRST_TURN = "play tools 1500";

/** Longer than any motion, so what follows starts from rest. */
const REST_MS = 900;
/** Longer than the last second of an arrival, in which the capture allows no movement. */
const SETTLED_MS = 2_000;
/** How long each play runs after its lead (`plays.rs`), with room for its last row to settle. */
const PLAY_MS = { arrivals: 5_500, tools: 5_000, growing: 6_000, burst: 2_500, many: 5_500 };
type PlayName = keyof typeof PLAY_MS;
/** The lead that lets a reader leave the end before the play's first row. */
const LEAD_MS = 3_000;

const play = (name: PlayName, lead: number) => say(`play ${name} ${String(lead)}`);
/** The window's size, and the smaller one it is dragged to. */
const WINDOW = [1_280, 800] as const;
const NARROW = [1_000, 640] as const;

const atEnd = () => log()?.dataset.live === "true";

/** The conversation opened from the sidebar, once its rows are placed. */
async function open(title: string): Promise<void> {
  await openWorkspace(title);
  await replyField();
  await placed();
}

const placed = () => waitFor(() => log()?.querySelector("[data-placed]") ?? null);

/** The short conversation with its first few rows: until a play fills it, it has none to place. */
async function openShort(): Promise<void> {
  await openWorkspace(SHORT);
  await replyField();
  await play("tools", 100);
  await placed();
  await sleep(PLAY_MS.tools);
}

/** Goes to the end the way a person does, or stays when already there. */
async function toEnd(): Promise<void> {
  jumpButton()?.click();
  await waitFor(() => (atEnd() ? true : null));
  await sleep(REST_MS);
}

/** 1 to 4: hands off at the end while everything a turn shows arrives. */
async function atTheEnd(recording: Recording): Promise<void> {
  const arrives = (scene: number, name: PlayName) =>
    recording.part(scene, name, "end", async () => {
      await play(name, 600);
      await sleep(600 + PLAY_MS[name]);
      return { saw: { atEnd: atEnd() } };
    });
  await arrives(1, "arrivals");
  await arrives(2, "tools");
  await arrives(3, "growing");
  await arrives(4, "burst");
}

/** 5 to 9: reading above the end. */
async function reading(recording: Recording): Promise<void> {
  const readsWhile = async (scene: number, name: PlayName) => {
    await toEnd();
    await play(name, LEAD_MS);
    await sleep(REST_MS);
    await scrollBy(recording, 12, 20);
    await sleep(REST_MS);
    await recording.part(scene, name, "still", () => sleep(LEAD_MS + PLAY_MS[name]));
  };
  await readsWhile(5, "many");
  await readsWhile(6, "growing");
  for (const push of [5, 15, 30]) {
    await toEnd();
    await recording.part(7, `${String(push)} px at rest`, "wheel", async () => {
      await scrollBy(recording, push / 5, 5);
      await sleep(REST_MS);
    });
  }
  await toEnd();
  await play("growing", 300);
  await sleep(1_500);
  await recording.part(7, "20 px while a reply grows", "wheel", async () => {
    await scrollBy(recording, 4, 5);
    await sleep(2_000);
  });
  await sleep(PLAY_MS.growing - 2_000);
  await toEnd();
  await scrollBy(recording, 10, 30);
  await sleep(REST_MS);
  await recording.part(8, "slowly up", "wheel", async () => {
    await scrollBy(recording, 80, 2, 40);
    await sleep(REST_MS);
  });
  await recording.part(8, "slowly down", "wheel", async () => {
    await scrollBy(recording, 80, -2, 40);
    await sleep(REST_MS);
  });
  await recording.part(9, "flung up", "wheel", async () => {
    for (let time = 0; time < 4; time += 1) await fling(recording, 60);
    await sleep(REST_MS);
  });
  await recording.part(9, "flung down", "wheel", async () => {
    // Fewer than went up, so the end does not stop them.
    for (let time = 0; time < 3; time += 1) await fling(recording, -60);
    await sleep(REST_MS);
  });
}

/** Scrolls up until `pages` earlier pages have landed, and says how many did. */
async function throughPages(
  pages: number,
  limitMs: number,
  step: () => Promise<void>,
): Promise<{ saw: { pages: number } }> {
  let landed = 0;
  let height = log()?.scrollHeight ?? 0;
  const deadline = performance.now() + limitMs;
  while (landed < pages && performance.now() < deadline) {
    await step();
    const now = log()?.scrollHeight ?? 0;
    // A page is thousands of pixels; rows measured on the way change the height by far less.
    if (now - height > 2_000) landed += 1;
    height = now;
  }
  await sleep(REST_MS);
  return { saw: { pages: landed } };
}

/** 10 to 12: earlier pages, and a message sent from above the end. */
async function throughHistory(recording: Recording, late: boolean): Promise<void> {
  const how = late ? "late answers" : "prompt answers";
  await recording.part(10, `slowly, ${how}`, "wheel", () =>
    throughPages(late ? 1 : 2, 25_000, () => scrollBy(recording, 20, 30)),
  );
  await recording.part(10, `fast, ${how}`, "wheel", () =>
    throughPages(5, 75_000, () => fling(recording, 110)),
  );
  await throughPages(1, 10_000, () => fling(recording, 110));
  await recording.part(11, `after a page, ${how}`, "still", () => sleep(10_000));
  if (late) return;
  await sent(recording, "from several pages up");
  await sleep(2_000);
  await scrollBy(recording, 10, 30);
  await sleep(REST_MS);
  await sent(recording, "from a little up");
}

async function sent(recording: Recording, part: string): Promise<void> {
  await recording.part(12, part, "arrive", async () => {
    const text = `Sent ${part}`;
    await say(text);
    await sleep(2_500);
    const bubble = rows().findLast((row) => row.textContent?.includes(text) === true);
    const dock = log()?.nextElementSibling?.lastElementChild?.getBoundingClientRect().top ?? 0;
    const box = bubble?.getBoundingClientRect();
    return {
      saw: { atEnd: atEnd(), sentShows: box !== undefined && box.top > 0 && box.bottom <= dock },
    };
  });
}

/** 13 to 16: opening, switching, jumping, and a conversation that has just begun. */
async function opening(recording: Recording): Promise<void> {
  await recording.part(14, "first open", "opened", async () => {
    await open(HISTORY);
    await sleep(2_500);
    return { saw: { atEnd: atEnd(), jumpAsDue: jumpButton() === null } };
  });
  await openShort();
  await open(HISTORY);
  await sleep(REST_MS);
  for (const time of [1, 2, 3])
    for (const [length, title] of [
      ["short", SHORT],
      ["long", HISTORY],
    ] as const)
      await recording.part(15, `to the ${length} one, ${String(time)}`, "opened", async () => {
        await open(title);
        await sleep(REST_MS);
        return { saw: { atEnd: atEnd(), jumpAsDue: jumpButton() === null } };
      });
  await recording.part(13, "absent at the end", "still", async () => {
    await sleep(REST_MS);
    return { saw: { jumpAsDue: jumpButton() === null } };
  });
  await recording.part(13, "shows once above", "wheel", async () => {
    await scrollBy(recording, 20, 30);
    await sleep(REST_MS);
    return { saw: { jumpAsDue: jumpButton() !== null } };
  });
  await recording.part(13, "pressed", "arrive", async () => {
    jumpButton()?.click();
    await sleep(2_500);
    return { saw: { atEnd: atEnd(), jumpAsDue: jumpButton() === null } };
  });
  await startScreen();
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", metaKey: true, bubbles: true }));
  const field = await waitFor(() =>
    log() === null ? document.querySelector<HTMLTextAreaElement>("main textarea") : null,
  );
  await writeIn(field, FIRST_TURN);
  await waitFor(() =>
    document.querySelector<HTMLButtonElement>('main button[type="submit"]:not([disabled])'),
  ).then((button) => button.click());
  await waitFor(() => (rows().length > 0 ? true : null));
  await recording.part(16, "a first turn starts and ends", "end", () =>
    sleep(1_500 + PLAY_MS.tools + 2_000),
  );
}

const toolLine = (row: Element) => row.querySelector<HTMLElement>('[role="button"][aria-expanded]');

/** 17 and 18: what changes the list's own room. */
async function reshaped(recording: Recording): Promise<void> {
  await play("tools", 500);
  await sleep(500 + PLAY_MS.tools);
  const toggles = async (part: string, owes: "still" | "value", pick: () => HTMLElement) => {
    const row = pick();
    const id = recording.strips.idOf(row);
    for (const change of ["opened", "closed"]) {
      await recording.part(17, `${change} ${part}`, owes, async () => {
        const before = row.getBoundingClientRect().top;
        toolLine(row)?.click();
        await sleep(REST_MS);
        return { row: id, saw: { rowMovedPx: row.getBoundingClientRect().top - before } };
      });
    }
  };
  await toggles("at the end", "value", () => lastOf(rows().filter((row) => toolLine(row))));
  await toEnd();
  const lines = "\none\ntwo\nthree\nfour\nfive";
  const inputGrows = (part: string, owes: "still" | "arrive") =>
    recording.part(18, `input grows and shrinks ${part}`, owes, async () => {
      await write(lines);
      await sleep(REST_MS);
      await write("");
      await sleep(SETTLED_MS);
      return { saw: { atEnd: atEnd() } };
    });
  const windowChanges = (part: string, owes: "value" | "arrive") =>
    recording.part(18, `window narrows and widens ${part}`, owes, async () => {
      await resize(...NARROW);
      await sleep(1_500);
      await resize(...WINDOW);
      await sleep(SETTLED_MS);
      return { saw: { atEnd: atEnd() } };
    });
  await inputGrows("at the end", "arrive");
  await windowChanges("at the end", "arrive");
  await scrollBy(recording, 30, 40);
  await sleep(REST_MS);
  await toggles("in the middle", "still", () => {
    const view = log()?.getBoundingClientRect();
    const middle = view === undefined ? 0 : (view.top + view.bottom) / 2;
    return lastOf(
      rows().filter((row) => toolLine(row) && row.getBoundingClientRect().bottom < middle),
    );
  });
  await inputGrows("in the middle", "still");
  await windowChanges("in the middle", "value");
}

function lastOf(found: readonly HTMLElement[]): HTMLElement {
  const last = found.at(-1);
  if (last === undefined) throw new Error("measure_no_tool_line");
  return last;
}

/**
 * Runs one group of scenes in the conversation `open` opens. The runner waits for the first report, which
 * says the rows are marked, before it captures, and for the second, which ends the scene.
 */
function group(
  name: string,
  open: () => Promise<void>,
  run: (recording: Recording) => Promise<void>,
): (appearance: string) => Promise<Report> {
  return async (appearance) => {
    await startScreen();
    await invoke("measure_front");
    await resize(...WINDOW);
    await open();
    const recording = new Recording();
    await sleep(REST_MS);
    await invoke("measure_report", {
      report: JSON.stringify({
        stage: "recording",
        stripLeft: stripLeft(),
        stripPx: STRIP_PX,
        segmentPx: SEGMENT_PX,
      }),
    });
    await sleep(REST_MS);
    await run(recording);
    return { group: name, appearance, ...recording.end() };
  };
}

const openLong = () => open(HISTORY);

const groups = {
  "scroll-end-long": group("scroll-end-long", openLong, atTheEnd),
  "scroll-end-short": group("scroll-end-short", openShort, atTheEnd),
  "scroll-read": group("scroll-read", openLong, reading),
  "scroll-pages": group("scroll-pages", openLong, (recording) => throughHistory(recording, false)),
  "scroll-late": group("scroll-late", openLong, (recording) => throughHistory(recording, true)),
  "scroll-open": group("scroll-open", () => Promise.resolve(), opening),
  "scroll-shape": group("scroll-shape", openLong, reshaped),
};

/** Each group in each appearance, by the scenario name the shell's window opens with. */
export const scrollScenes: Record<string, () => Promise<Report>> = Object.fromEntries(
  Object.entries(groups).flatMap(([name, run]) =>
    ["light", "dark"].map((appearance) => [`${name}-${appearance}`, () => run(appearance)]),
  ),
);
