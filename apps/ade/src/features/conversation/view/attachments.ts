import { MAX_SENT_IMAGES } from "@lervo/session-host-contract";
import { type ClipboardEvent, useEffect, useState } from "react";
import type { MessageDescriptor } from "react-intl";
import { useStore } from "zustand";

import { type AttachedFile, type PreparedImage, useFiles, useImages } from "../../../ports";
import {
  type AttachmentNotice,
  type AttachmentPorts,
  Attachments,
  nothing,
} from "../model/attachments";
import { MAX_ATTACHED_FILES } from "../model/files";

/** Each notice's words, as the line under the card says it. */
const notices = {
  unsupported: { id: "conversation.images.unsupported" },
  tooMany: { id: "conversation.images.tooMany" },
  image_unreadable: { id: "conversation.images.unreadable" },
  image_too_large: { id: "conversation.images.tooLarge" },
  image_drawing_unavailable: { id: "conversation.images.drawingUnavailable" },
  tooManyFiles: { id: "conversation.files.tooMany" },
} as const satisfies Record<AttachmentNotice, MessageDescriptor>;

/** The values every notice formats with: the limits it names. */
export const attachmentNoticeValues = { count: MAX_SENT_IMAGES, files: MAX_ATTACHED_FILES };

/** An image's bytes as a webview address while it is prepared. */
const objectPreview: AttachmentPorts["preview"] = (blob) => {
  const url = URL.createObjectURL(blob);
  return { url, release: () => URL.revokeObjectURL(url) };
};

/**
 * An input card's attachments (`model/attachments.ts`) as the card uses them: paste and drop,
 * what waits for its tray (`WaitingTray`), and the notice under the card. Everything belongs to the card's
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
  const cardKey = options.resetKey;
  const { acceptsImages } = options;
  const [attachments] = useState(
    () =>
      new Attachments(
        { images, files, preview: objectPreview },
        {
          key: cardKey,
          ...(options.initialImages === undefined ? {} : { images: options.initialImages }),
          ...(options.initialFiles === undefined ? {} : { files: options.initialFiles }),
        },
      ),
  );
  useEffect(() => attachments.follow(cardKey), [attachments, cardKey]);
  const state = useStore(attachments.store);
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
    /** Takes what is ready for sending; the card empties. */
    take: () => attachments.take(cardKey),
    /** Puts back what a failed send took. */
    restore: (taken: { images: readonly PreparedImage[]; files: readonly AttachedFile[] }) =>
      attachments.restore(cardKey, taken),
    /** What waits, or null while nothing does, so the card opens no tray. */
    waiting: waiting.images.length === 0 && waiting.files.length === 0 ? null : waiting,
  };
}
