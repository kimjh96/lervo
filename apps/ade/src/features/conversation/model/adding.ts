// What the person pastes or drops becomes what waits in the card (Lervo ADE sessions, "Pasting"),
// and what waited there while the app was closed is checked ("Files in a message").
// It loads after the first screen, which can show a card but add nothing to it yet.
import { MAX_SENT_IMAGES } from "@lervo/session-host-contract";

import { type AttachedFile, ImageFailure } from "../../../ports";
import type { AttachmentNotice } from "./attachment-notice";
import { type AttachmentPorts, isGone, type Waiting } from "./attachments";
import { isAttachablePath, isImagePath } from "./file-kinds";
import { MAX_ATTACHED_FILES } from "./files";
import { dataUrl } from "./data-url";

/** The card that is added to; only it changes what it holds. */
interface Card {
  readonly held: (key: string | undefined) => Waiting;
  /** Changes what it holds under `key`, unless it has turned to another key. */
  readonly update: (key: string | undefined, change: (held: Waiting) => Waiting) => void;
  readonly notify: (notice: AttachmentNotice) => void;
  /** Says it once what the card already says is gone. */
  readonly tell: (notice: AttachmentNotice) => void;
  /** An ID no other item of the card has. */
  readonly next: () => number;
}

export class Adding {
  constructor(
    private readonly ports: AttachmentPorts,
    private readonly card: Card,
  ) {}

  /**
   * Files and images pasted together. Images without a file, such as a screenshot, go only as
   * images when the session takes them; otherwise the shell reads the clipboard's files, which
   * are what Finder copied.
   */
  paste(key: string | undefined, pasted: readonly File[], acceptsImages: boolean): void {
    const images = pasted.filter((file) => file.type.startsWith("image/"));
    const onlyImages = pasted.length === images.length;
    if (images.length > 0 && !acceptsImages && onlyImages) {
      void this.ports.files.pasted().then((described) => {
        if (described.length === 0) this.card.notify("unsupported");
        else this.addDescribed(key, described, new Set(), acceptsImages);
      });
      return;
    }
    if (acceptsImages) for (const image of images) this.addImage(key, image);
    if (onlyImages && acceptsImages) return;
    const named = new Set(acceptsImages ? images.map((image) => image.name) : []);
    void this.ports.files
      .pasted()
      .then((described) => this.addDescribed(key, described, named, acceptsImages));
  }

  /** Paths dropped on the window. */
  drop(key: string | undefined, paths: readonly string[], acceptsImages: boolean): void {
    void this.ports.files
      .describe(paths)
      .then((described) => this.addDescribed(key, described, new Set(), acceptsImages));
  }

  /**
   * Asks the Mac about the files the card holds, which may have moved since they were added. All
   * stay where they stand, and the card names those that are gone, or says that nobody could tell.
   */
  check(key: string | undefined): void {
    this.ports.files.describe(this.card.held(key).files.map(({ file }) => file.path)).then(
      (described) => {
        const gone = new Set(described.flatMap(({ path, exists }) => (exists ? [] : [path])));
        this.card.update(key, ({ images, files }) => ({
          images,
          files: files.map(({ id, file }) => ({
            id,
            file: { ...file, exists: !gone.has(file.path) },
          })),
        }));
        if (this.card.held(key).files.some(isGone)) this.card.tell("draft_files_gone");
      },
      (failure: unknown) => {
        console.warn("draft_files_unchecked", failure);
        if (this.card.held(key).files.length > 0) this.card.tell("draft_files_unchecked");
      },
    );
  }

  /** Files the shell describes: images go as images when the session takes them. */
  private addDescribed(
    key: string | undefined,
    described: readonly AttachedFile[],
    skipImages: ReadonlySet<string>,
    acceptsImages: boolean,
  ): void {
    for (const file of described) {
      if (!file.exists) continue;
      if (!file.directory && isImagePath(file.path) && acceptsImages) {
        if (!skipImages.has(file.name)) this.addImage(key, this.ports.files.readImage(file.path));
      } else this.addFile(key, file);
    }
  }

  private addImage(key: string | undefined, source: Blob | Promise<Blob>): void {
    Promise.resolve(source).then(
      (blob) => {
        if (this.card.held(key).images.length >= MAX_SENT_IMAGES) {
          this.card.notify("tooMany");
          return;
        }
        const id = this.card.next();
        const preview = this.ports.preview(blob);
        this.card.update(key, (held) => ({
          ...held,
          images: [...held.images, { id, preview: preview.url }],
        }));
        this.ports.images
          .prepare(blob)
          .then(
            (image) =>
              this.card.update(key, (held) => ({
                ...held,
                images: held.images.map((item) =>
                  item.id === id
                    ? { id, image, preview: dataUrl(image.mediaType, image.data) }
                    : item,
                ),
              })),
            (failure: unknown) => {
              this.card.update(key, (held) => ({
                ...held,
                images: held.images.filter((item) => item.id !== id),
              }));
              this.card.notify(failure instanceof ImageFailure ? failure.code : "image_unreadable");
            },
          )
          .finally(preview.release);
      },
      () => this.card.notify("image_unreadable"),
    );
  }

  private addFile(key: string | undefined, file: AttachedFile): void {
    const kept = this.card.held(key).files;
    if (!isAttachablePath(file.path)) return;
    if (kept.some((item) => item.file.path === file.path)) {
      // One that was gone is back at its path.
      this.card.update(key, (held) => ({
        ...held,
        files: held.files.map((item) => (item.file.path === file.path ? { ...item, file } : item)),
      }));
      return;
    }
    if (kept.length >= MAX_ATTACHED_FILES) {
      this.card.notify("tooManyFiles");
      return;
    }
    this.card.update(key, (held) => ({
      ...held,
      files: [...held.files, { id: this.card.next(), file }],
    }));
  }
}
