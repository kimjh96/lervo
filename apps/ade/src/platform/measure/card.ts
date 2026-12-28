// The card a person writes in, over a new work or under a conversation, as the capture scenes fill
// it, send it, and read what it holds.

import { dragFolder } from "./folder-drag";
import { atRest, nextPaint, type Report, type, waitFor } from "./page";

/** A file every Mac has. Only its path is attached, and nothing reads what it holds. */
const FILE = "/etc/hosts";

/** The one card the view shows, over a new work or a conversation. */
const card = () => waitFor(() => document.querySelector<HTMLTextAreaElement>("main textarea"));
/** What the card holds beside its words, in the one list that shows a drawn picture. */
const TRAY = "main ul:has(img)";
const pictures = () =>
  [...document.querySelectorAll<HTMLImageElement>(`${TRAY} img`)].filter(
    (image) => image.naturalWidth > 0,
  ).length;
const items = () => document.querySelectorAll(`${TRAY} > li`).length;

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
export async function attach(): Promise<void> {
  paste(await card(), await picture("before.png", "slategray"));
  await waitFor(() => (pictures() === 1 ? true : null));
  paste(await card(), await picture("after.png", "darkseagreen"));
  await waitFor(() => (pictures() === 2 ? true : null));
  await dragFolder("drop", FILE);
  await waitFor(() => (items() === 3 ? true : null));
  await atRest();
}

/** Sends `words` from the card with Enter. */
export async function press(words: string): Promise<void> {
  const field = await card();
  await type(field, words);
  field.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
  );
  await nextPaint();
}

/** What the view says failed. */
export const cardAlert = () => document.querySelector<HTMLElement>('main [role="alert"]');

/** What the card holds, and what the view says failed. */
export async function cardHolds(): Promise<Report> {
  const field = await card();
  return {
    said: cardAlert()?.innerText ?? "",
    text: field.value,
    pictures: pictures(),
    files: items() - pictures(),
  };
}
