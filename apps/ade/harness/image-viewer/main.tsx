// The image viewer harness's page (Lervo ADE sessions, "Images in a message"; ADE motion, rule 3).
// It mounts the real image viewer over three images, so a driver can move between them and sample
// each frame of the crossing. It also mounts the conversation's image provider, whose viewer loads
// as its own chunk, so a driver can open an image the way a message does, and messages whose images
// the session host cannot give. `scripts/check-image-viewer.mjs` drives it in WebKit through
// `__viewer`.
//
// It lives outside `src`, as the catalog does: the app's own bundle never includes it.
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { createIntl, type MessageFormatElement, RawIntlProvider } from "react-intl";

import { ImageViewer, startMotionsOnTheirFrame, type ViewedImage } from "@lervo/ui";
import { ConversationImagesProvider } from "../../src/features/conversation/view/ConversationImagesProvider/ConversationImagesProvider";
import { useOpenImages } from "../../src/features/conversation/view/ImageOpener/ImageOpener";
import { ConversationItemView } from "../../src/features/conversation/view/ConversationItemView/ConversationItemView";
import { RequestFailure } from "../../src/ports";
import { defaultLocale, messagesFor, withMessages } from "../../src/i18n/catalog";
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

const intl = createIntl({ locale: defaultLocale, messages: messagesFor(defaultLocale) });

/** A button that opens the second image through the provider, as a message's image does. */
function Opener() {
  const open = useOpenImages();
  return (
    // Wordless: only the check presses it.
    <button
      type="button"
      data-open=""
      style={{ width: "40px", height: "20px" }}
      onClick={() => open(IMAGES, 1)}
    />
  );
}

/** Mounts the conversation's image provider with nothing open. */
function conversation(): void {
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <ConversationImagesProvider read={() => Promise.resolve("")}>
          <Opener />
        </ConversationImagesProvider>
      </RawIntlProvider>,
    );
  });
}

/** An image the harness's messages name, by its identity, with its size in pixels. */
interface NamedImage {
  imageId: string;
  width: number;
  height: number;
}

/**
 * The failures the session host refuses each image with, by the image's identity, or by
 * `<lane>:<identity>` where one session answers otherwise than the rest.
 */
let failures: Readonly<Record<string, { code: string; reason?: string }>> = {};

/** How often each image was asked for since the page opened, by its identity. */
const asked: Record<string, number> = {};

/** One function for every mount, as a conversation has, so its provider stays. */
const refuse = (imageId: string, lane: string): Promise<string> => {
  asked[imageId] = (asked[imageId] ?? 0) + 1;
  const { code, reason } = failures[`${lane}:${imageId}`] ?? failures[imageId]!;
  return Promise.reject(new RequestFailure(code, reason === undefined ? {} : { reason }));
};

/** Resolves once the conversation's own words are loaded, which `refused` shows. */
const words = () => withMessages("conversation", () => Promise.resolve());

/**
 * Mounts a message of images for each list, on an opaque ground, whose images the session host
 * refuses as `answers` says. Mounted again, the conversation's provider stays. `sentence` stands
 * in for the words of an image it did not keep. `lanes` names the session of each message, the
 * lead's where it names none.
 */
function refused(
  messages: readonly (readonly NamedImage[])[],
  answers: typeof failures,
  sentence?: string,
  lanes: readonly string[] = [],
): void {
  failures = answers;
  const shown: Record<string, MessageFormatElement[]> = { ...messagesFor(defaultLocale) };
  if (sentence !== undefined) shown["conversation.images.unkept"] = [{ type: 0, value: sentence }];
  flushSync(() => {
    root.render(
      <RawIntlProvider value={createIntl({ locale: defaultLocale, messages: shown })}>
        <ConversationImagesProvider read={refuse}>
          <div style={{ background: "var(--color-surface-opaque)" }}>
            {messages.map((images, index) => (
              <div key={index} data-message="" style={{ display: "flex" }}>
                <ConversationItemView
                  item={{
                    kind: "user_message",
                    itemId: lanes[index] === undefined ? `i${index}` : `${lanes[index]}:i${index}`,
                    createdAtMs: 0,
                    state: "complete",
                    text: "",
                    images: images.map((image) => ({ mediaType: "image/png", ...image })),
                  }}
                />
              </div>
            ))}
          </div>
        </ConversationImagesProvider>
      </RawIntlProvider>,
    );
  });
}

const driven = { show, conversation, words, refused, asked };
(globalThis as { __viewer?: typeof driven }).__viewer = driven;
