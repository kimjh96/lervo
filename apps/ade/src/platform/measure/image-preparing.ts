// An image on its way into the reply card, in the real window (ADE sessions, "Pasting"). The card
// shows the image from its own bytes while it is prepared, at an address the window's content
// security policy has to allow; only the real window holds that policy (pli_8ed48fc0).

import { HISTORY, nextPaint, openWorkspace, replyField, type Report, waitFor } from "./page";

/** The staged picture's side, in pixels: far more than its tile shows. */
const PICTURE_PX = 480;

/** A picture of one disc in the page's text color, so its tile shows in light and dark. */
async function picture(): Promise<File> {
  const canvas = document.createElement("canvas");
  canvas.width = PICTURE_PX;
  canvas.height = PICTURE_PX;
  const context = canvas.getContext("2d");
  if (context === null) throw new Error("measure_picture_not_drawn");
  context.fillStyle = getComputedStyle(document.body).color;
  context.arc(PICTURE_PX / 2, PICTURE_PX / 2, PICTURE_PX / 3, 0, 2 * Math.PI);
  context.fill();
  const drawn = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve);
  });
  if (drawn === null) throw new Error("measure_picture_not_drawn");
  return new File([drawn], "disc.png", { type: drawn.type });
}

/** Keeps every image in preparation: the webview never finishes encoding one. */
function holdPreparation(): void {
  OffscreenCanvas.prototype.convertToBlob = () => new Promise(() => undefined);
}

/**
 * Pastes a picture into the seeded conversation's reply card and holds its preparation. It reports
 * whether the card's tile shows the picture, and the addresses the window's policy refused.
 */
export async function imagePreparing(): Promise<Report> {
  const refused: string[] = [];
  document.addEventListener("securitypolicyviolation", (event) => {
    refused.push(`${event.effectiveDirective} ${event.blockedURI}`);
  });
  holdPreparation();
  await openWorkspace(HISTORY);
  const field = await replyField();
  const pasted = new DataTransfer();
  pasted.items.add(await picture());
  field.dispatchEvent(
    new ClipboardEvent("paste", { clipboardData: pasted, bubbles: true, cancelable: true }),
  );
  const image = await waitFor(() => {
    const tile = document.querySelector<HTMLImageElement>("main li[data-preparing] img");
    return tile?.complete === true ? tile : null;
  });
  await nextPaint();
  return { shows: image.naturalWidth === PICTURE_PX, refused: refused.join(", ") };
}
