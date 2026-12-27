// A start that fails while the person looks at another view (ADE craft rules, 17). The scripted core
// lets a start work for a while and then fails it, by the words its instruction begins with
// (`session-host/examples/interface/starts.rs`), so a scene turns away first, as a person does, and
// shows the sidebar's line and the card its press opens. Lines left by an earlier run of the app are
// out of reach: a capture's window keeps its state in memory only.

import { isMac } from "../environment";
import { dragFolder } from "./folder-drag";
import { nextPaint, type Report, shownProject, startScreen, type, waitFor } from "./page";
import type { WindowSize } from "./removal";

/** Refused with `workspace_branch_exists`. */
const REFUSED = "Fix the login";
/** Refused with `provider_cli_unavailable`. */
const NO_PROVIDER = "Open the review and answer each comment with what changed.";
/** Never answered. */
const UNANSWERED = "Write the audit";
/** Never answered either, and as long as what a person writes. */
const LONG_UNANSWERED =
  "Rewrite the release notes for 0.27.29 so each line says what the person sees, " +
  "and check the two screenshots against the app.";

/** A file every Mac has. Only its path is attached, and nothing reads what it holds. */
const FILE = "/etc/hosts";
/** The sidebar's way to the start screen ("workspaces.new"). */
const NEW_WORK = "New work";
/** The project a scene turns to, and its place in the switcher. */
const ANOTHER_PROJECT = { name: "shiflo", key: "2" };

/** Longer than any motion, so what is read has come to rest. */
const REST_MS = 1_000;
const rest = () => new Promise((resolve) => setTimeout(resolve, REST_MS));

const card = () => waitFor(() => document.querySelector<HTMLTextAreaElement>("main textarea"));
/** What the card holds beside its words, in the one list that shows a drawn picture. */
const TRAY = "main ul:has(img)";
const pictures = () =>
  [...document.querySelectorAll<HTMLImageElement>(`${TRAY} img`)].filter(
    (image) => image.naturalWidth > 0,
  ).length;
const items = () => document.querySelectorAll(`${TRAY} > li`).length;
const line = () => document.querySelector<HTMLButtonElement>('nav [role="status"] button');

/** The start screen in a window of `size`. */
async function opened(size: WindowSize): Promise<void> {
  await startScreen();
  if (size === "smallest") {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("measure_smallest");
  }
}

/** A drawn picture, as a screenshot in the clipboard is. */
async function picture(name: string, color: string): Promise<File> {
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 400;
  const context = canvas.getContext("2d");
  if (context !== null) {
    context.fillStyle = color;
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  const drawn = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (drawn === null) throw new Error("measure_picture_not_drawn");
  return new File([drawn], name, { type: "image/png" });
}

/** Pastes `file` into the card's field, as a person's paste does. */
function paste(field: HTMLTextAreaElement, file: File): void {
  const clipboardData = new DataTransfer();
  clipboardData.items.add(file);
  const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData });
  // WebKit makes the event without the files it is given.
  if (event.clipboardData?.files.length !== 1)
    Object.defineProperty(event, "clipboardData", { value: clipboardData });
  field.dispatchEvent(event);
}

/** Attaches two pictures and a file to the card. */
async function attach(): Promise<void> {
  paste(await card(), await picture("before.png", "slategray"));
  await waitFor(() => (pictures() === 1 ? true : null));
  paste(await card(), await picture("after.png", "darkseagreen"));
  await waitFor(() => (pictures() === 2 ? true : null));
  await dragFolder("drop", FILE);
  await waitFor(() => (items() === 3 ? true : null));
  await rest();
}

/** Starts `words` from the card with Enter. */
async function press(words: string): Promise<void> {
  const field = await card();
  await type(field, words);
  field.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
  );
  await nextPaint();
}

/** Starts `words`, turns to a new card, and waits until the sidebar's line tells of the failure. */
async function failsAway(words: string): Promise<void> {
  const before = line()?.textContent ?? "";
  await press(words);
  const away = await waitFor(
    () =>
      [...document.querySelectorAll<HTMLButtonElement>("nav button")].find((button) =>
        (button.textContent ?? "").includes(NEW_WORK),
      ) ?? null,
  );
  away.click();
  await waitFor(() => ((line()?.textContent ?? "") === before ? null : true));
  await rest();
}

/** What the line and the card say, and what the card holds. */
async function told(): Promise<Report> {
  const field = await card();
  const refused = document.querySelector('main [role="alert"]');
  return {
    windowWidth: innerWidth,
    sidebarWidth: document.querySelector("nav")?.getBoundingClientRect().width ?? 0,
    project: shownProject(),
    line: line()?.textContent ?? "",
    said: refused?.textContent ?? "",
    text: field.value,
    pictures: pictures(),
    files: items() - pictures(),
  };
}

/** One start with no answer, at rest in the sidebar. */
export async function failedStart(size: WindowSize): Promise<Report> {
  await opened(size);
  await failsAway(LONG_UNANSWERED);
  return told();
}

/** Three failed starts: the newest in the line, and how many more there are. */
export async function failedStarts(size: WindowSize): Promise<Report> {
  await opened(size);
  for (const words of [REFUSED, UNANSWERED, LONG_UNANSWERED]) await failsAway(words);
  return told();
}

/** A failed start of another project than the selected one. */
export async function failedStartElsewhere(size: WindowSize): Promise<Report> {
  await opened(size);
  await failsAway(LONG_UNANSWERED);
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: ANOTHER_PROJECT.key,
      metaKey: isMac,
      ctrlKey: !isMac,
      bubbles: true,
    }),
  );
  await waitFor(() => (shownProject() === ANOTHER_PROJECT.name ? true : null));
  await rest();
  return told();
}

/** The card after a press on the line: its words, pictures and file are back, with the failure. */
async function openedAgain(size: WindowSize, words: string): Promise<Report> {
  await opened(size);
  await attach();
  await failsAway(words);
  line()?.click();
  await waitFor(() => document.querySelector('main [role="alert"]'));
  await rest();
  return told();
}

/** The card of a start with no answer, which may already exist. */
export const unansweredStartOpened = (size: WindowSize) => openedAgain(size, LONG_UNANSWERED);

/** The card of a start the core refused. */
export const refusedStartOpened = (size: WindowSize) => openedAgain(size, NO_PROVIDER);
