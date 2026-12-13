// The image viewer harness's page (Lervo ADE sessions, "Images in a message"; ADE motion, rule 3).
// It mounts the real image viewer over three images, so a driver can move between them and sample
// each frame of the crossing. `scripts/check-image-viewer.mjs` drives it in WebKit through
// `__viewer`.
//
// It lives outside `src`, as the catalog does: the app's own bundle never includes it.
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

import { ImageViewer, startMotionsOnTheirFrame, type ViewedImage } from "@lervo/ui";
import "../../src/app/global.css";
import "@lervo/ui/motion.css";

/** An image of one flat color, drawn inline, so the page loads nothing over the network. */
const flat = (color: string): string =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="${color}"/></svg>`,
  )}`;

const IMAGES: readonly ViewedImage[] = [
  { src: flat("#3a6ea5"), alt: "First image" },
  { src: flat("#a5563a"), alt: "Second image" },
  { src: flat("#3aa56e"), alt: "Third image" },
];

/** The words the harness shows; a harness has no message catalog. */
const LABELS = {
  dialog: "Image",
  close: "Close",
  previous: "Previous image",
  next: "Next image",
};

startMotionsOnTheirFrame(document);
const root = createRoot(document.getElementById("root")!);

/** Shows the image at an index at once, as an arrow press or an arrow key would. */
function show(index: number): void {
  flushSync(() => {
    root.render(
      <ImageViewer
        images={IMAGES}
        index={index}
        labels={{ ...LABELS, count: `${index + 1} of ${IMAGES.length}` }}
        onIndex={show}
        onClose={() => {}}
      />,
    );
  });
}

(globalThis as { __viewer?: { show: typeof show } }).__viewer = { show };
