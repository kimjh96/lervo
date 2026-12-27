import { MAX_SENT_IMAGES } from "@lervo/session-host-contract";
import { type ClipboardEvent, useLayoutEffect, useState } from "react";
import { type IntlShape, type MessageDescriptor } from "react-intl";
import { useStore } from "zustand";
import type { TrayFile, TrayImage, ViewedImage } from "@lervo/ui";

import { useViewChunk } from "../../../chunks";
import {
  type AttachedFile,
  type PreparedImage,
  useDrafts,
  useFiles,
  useImages,
} from "../../../ports";
import {
  type AttachmentNotice,
  type AttachmentPorts,
  Attachments,
  DRAFT_IMAGES_LOST,
  nothing,
  type Waiting,
} from "../model/attachments";
import { MAX_ATTACHED_FILES } from "../model/files";
import { attachingChunk } from "./parts";

/** Each notice's words, as the line under the card says it. */
const notices = {
  unsupported: { id: "conversation.images.unsupported" },
  tooMany: { id: "conversation.images.tooMany" },
  image_unreadable: { id: "conversation.images.unreadable" },
  image_too_large: { id: "conversation.images.tooLarge" },
  image_drawing_unavailable: { id: "conversation.images.drawingUnavailable" },
  tooManyFiles: { id: "conversation.files.tooMany" },
  [DRAFT_IMAGES_LOST]: { id: "conversation.images.lost" },
} as const satisfies Record<AttachmentNotice, MessageDescriptor>;

/** The values every notice formats with: the limits and the code it names. */
export const attachmentNoticeValues = {
  count: MAX_SENT_IMAGES,
  files: MAX_ATTACHED_FILES,
  code: DRAFT_IMAGES_LOST,
};

/** An image's bytes as a webview address while it is prepared. */
const objectPreview: AttachmentPorts["preview"] = (blob) => {
  const url = URL.createObjectURL(blob);
  return { url, release: () => URL.revokeObjectURL(url) };
};

/** The part that adds; it also words the files, which only it brings into a card. */
const adding = () => attachingChunk.load().then((part) => part?.Adding ?? null);

/**
 * An input card's attachments (`model/attachments.ts`) as the card uses them: paste and drop,
 * what the tray shows, and the notice under the card. Everything belongs to the card's
 * `resetKey`, such as its conversation.
 */
export function useAttachments(options: {
  acceptsImages: boolean;
  resetKey: string | undefined;
  /** What the card starts with, such as what a failed start returned. */
  initialImages?: readonly PreparedImage[];
  initialFiles?: readonly AttachedFile[];
}) {
  const images = useImages();
  const files = useFiles();
  const drafts = useDrafts();
  const cardKey = options.resetKey;
  const { acceptsImages } = options;
  const [attachments] = useState(
    () =>
      new Attachments(
        { images, files, preview: objectPreview, drafts, adding },
        {
          key: cardKey,
          ...(options.initialImages === undefined ? {} : { images: options.initialImages }),
          ...(options.initialFiles === undefined ? {} : { files: options.initialFiles }),
        },
      ),
  );
  // Before the card is drawn, so the images kept for it have their places in its first frame.
  useLayoutEffect(() => attachments.follow(cardKey), [attachments, cardKey]);
  const state = useStore(attachments.store);
  const part = useViewChunk(attachingChunk, false);
  const waiting = state.key === cardKey ? state.waiting : nothing;

  const paste = (event: ClipboardEvent<HTMLElement>) => {
    const data = event.clipboardData;
    if (!data.types.includes("Files")) return;
    // A paste that carries files never means their names, or an image's address, as text.
    event.preventDefault();
    attachments.paste(cardKey, [...data.files], acceptsImages);
  };

  return {
    notice: state.notice === null ? null : notices[state.notice],
    clearNotice: () => attachments.notify(null),
    paste,
    drop: (paths: readonly string[]) => attachments.drop(cardKey, paths, acceptsImages),
    /** Whether any image is still being prepared, so the card waits to send. */
    preparing: waiting.images.some((item) => item.image === undefined),
    /** Whether anything is ready to go, so the card may send without text. */
    holds: waiting.images.some((item) => item.image !== undefined) || waiting.files.length > 0,
    remove: (key: string) => attachments.remove(cardKey, key),
    /** The path of the waiting file under `key`, which its chip shows in Finder. */
    pathOf: (key: string) => waiting.files.find((item) => `file-${item.id}` === key)?.file.path,
    /** Takes what is ready for sending; the card empties. */
    take: () => attachments.take(cardKey),
    /** Puts back what a failed send took. */
    restore: (taken: { images: readonly PreparedImage[]; files: readonly AttachedFile[] }) =>
      attachments.restore(cardKey, taken),
    /** What waits, as the card's tray shows it. */
    tray: (intl: IntlShape) =>
      trayOf(intl, waiting, part.kind === "loaded" ? part.view.trayFile : null),
  };
}

/** The tray's images that are read, as the full-size viewer takes them, and where `pressed` stands. */
export function viewable(
  images: readonly TrayImage[],
  pressed: number,
): [images: ViewedImage[], index: number] {
  const read = (shown: readonly TrayImage[]) =>
    shown.flatMap(({ src, alt }) => (src === undefined ? [] : [{ src, alt }]));
  return [read(images), read(images.slice(0, pressed)).length];
}

/**
 * What waits in a card as its tray shows it: images as their previews, then files as chips. A file
 * waits only once the part that adds has loaded, so `trayFile` is there whenever one does.
 */
export function trayOf(
  intl: IntlShape,
  waiting: Waiting,
  trayFile: ((intl: IntlShape, key: string, file: AttachedFile) => TrayFile) | null,
): { images: TrayImage[]; files: TrayFile[] } {
  return {
    images: waiting.images.map((item, index) => ({
      key: `image-${item.id}`,
      src: item.preview,
      preparing: item.image === undefined,
      removeLabel: intl.formatMessage({ id: "conversation.images.remove" }, { number: index + 1 }),
      alt:
        item.image === undefined
          ? intl.formatMessage({ id: "conversation.images.preparing" }, { number: index + 1 })
          : intl.formatMessage(
              { id: "conversation.images.attached" },
              { number: index + 1, width: item.image.width, height: item.image.height },
            ),
    })),
    files:
      trayFile === null
        ? []
        : waiting.files.map(({ id, file }) => trayFile(intl, `file-${id}`, file)),
  };
}
