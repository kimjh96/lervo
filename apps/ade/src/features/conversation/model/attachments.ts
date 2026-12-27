// What waits in an input card to go with its text (Lervo ADE sessions, "Images in a message" and
// "Files in a message").
import { createStore, type StoreApi } from "zustand";

import {
  type AttachedFile,
  type Drafts,
  type Files,
  type ImageFailure,
  type Images,
  type PreparedImage,
} from "../../../ports";
import type { Adding } from "./adding";
import { dataUrl } from "./data-url";
import { recordedFiles, recordFiles } from "./kept-files";
import { KeptImages, type LentImages, recordImages } from "./kept-images";
import { newMessageNumber } from "./message-number";

/** Why something pasted or dropped was not added, as the line under the card says. */
export type AttachmentNotice =
  | "unsupported"
  | "tooMany"
  | ImageFailure["code"]
  | "tooManyFiles"
  | DraftImagesCode
  | DraftFilesCode;

/**
 * What went wrong with the images kept for a card: fewer came back than waited there, those kept
 * could not be read, or those in it now could not be stored.
 */
export type DraftImagesCode =
  "draft_images_lost" | "draft_images_unreadable" | "draft_images_unkept";

/**
 * What went wrong with the files kept for a card: some are no longer where they were, or the Mac
 * could not say whether they are.
 */
export type DraftFilesCode = "draft_files_gone" | "draft_files_unchecked";

/**
 * An image in a card: its preview, and the prepared image once it is ready. One without a preview
 * was kept from before and is being read.
 */
export interface WaitingImage {
  readonly id: number;
  readonly preview?: string;
  readonly image?: PreparedImage;
}

export interface WaitingFile {
  readonly id: number;
  readonly file: AttachedFile;
}

export interface Waiting {
  readonly images: readonly WaitingImage[];
  readonly files: readonly WaitingFile[];
}

/** What a card holds under the key it belongs to, such as its conversation, and its notice. */
export interface AttachmentsState {
  readonly key: string | undefined;
  readonly waiting: Waiting;
  readonly notice: AttachmentNotice | null;
}

/** What a send takes from the card, and what a failed send puts back. */
export interface Taken {
  readonly images: readonly PreparedImage[];
  readonly files: readonly AttachedFile[];
}

/**
 * What the attachments need from the shell and the webview: the image and file ports, and a
 * preview of an image's bytes while it is prepared, released once it is.
 */
export interface AttachmentPorts {
  readonly images: Pick<Images, "prepare">;
  readonly files: Pick<Files, "pasted" | "describe" | "readImage">;
  readonly preview: (blob: Blob) => { readonly url: string; readonly release: () => void };
  readonly drafts: Drafts;
  /** The part that adds, or null when it could not load, which the card's failure line says. */
  readonly adding: () => Promise<typeof Adding | null>;
}

export const nothing: Waiting = { images: [], files: [] };

/** Whether the Mac found nothing at a waiting file's path. */
export const isGone = ({ file }: WaitingFile) => !file.exists;

const isKept = (item: WaitingImage) => item.preview === undefined;

/**
 * A card's attachments. A pasted or dropped image shows at once, faint while it is prepared, and
 * then as the image that will be sent. Any other file waits as a chip and goes as its path, which
 * the agent reads itself; a dropped image goes as a path too when the session takes no images.
 * Everything belongs to the card's key: another key starts with what is kept under it, and work
 * that ends after the card turned to another key changes nothing. Images, and the paths of files,
 * are kept under the key until they are sent or removed, also when the app ends.
 */
export class Attachments {
  readonly store: StoreApi<AttachmentsState>;
  /** The key the card belongs to; null once the card is gone. */
  private current: string | undefined | null;
  private added = 0;
  private adding: Adding | null = null;
  /** The key whose stored images could not be read. They stay stored until the card changes. */
  private unread: string | null = null;
  private readonly kept: KeptImages;
  /** What the card says once its notice is gone, so of those that come together none is missed. */
  private later: AttachmentNotice[] = [];

  constructor(
    private readonly ports: AttachmentPorts,
    initial: {
      key: string | undefined;
      images?: readonly PreparedImage[];
      files?: readonly AttachedFile[];
      /** Where `images` are stored. */
      lent?: readonly LentImages[];
    },
  ) {
    this.current = initial.key;
    this.kept = new KeptImages(ports.drafts, () => this.next(), newMessageNumber);
    const { images } = this.back(initial.images ?? [], initial.lent ?? []);
    this.store = createStore<AttachmentsState>(() => ({
      key: initial.key,
      waiting: {
        images: [...images, ...this.kept.others(this.places(initial.key), images)],
        files: this.joined(initial.files ?? [], this.files(initial.key)),
      },
      notice: null,
    }));
  }

  /**
   * The card now belongs to `key`, such as after it moved to another conversation, and reads the
   * images and checks the files kept under it. Returns the function that ends this when the card goes.
   */
  follow(key: string | undefined): () => void {
    this.current = key;
    void this.load(); // Ready before the first paste.
    if (this.store.getState().key !== key) {
      this.later = [];
      const waiting = { images: this.places(key), files: this.files(key) };
      this.store.setState({ key, waiting, notice: null });
    }
    const { images, files } = this.held(key);
    const recorded = this.recordFiles(key, files);
    this.check(key);
    if (images.length > 0) this.keep(key, images);
    else if (recorded) this.ports.drafts.save();
    this.read(key, images);
    return () => {
      this.current = null;
    };
  }

  /** What the card holds under `key`. */
  held(key: string | undefined): Waiting {
    const state = this.store.getState();
    return state.key === key ? state.waiting : nothing;
  }

  /** Says `notice` now; null ends what the card says, and says what waited behind it. */
  notify(notice: AttachmentNotice | null): void {
    this.store.setState({ notice: notice ?? this.later.shift() ?? null });
  }

  /** Says what happened to something kept, once what the card already says is gone. */
  private tell(notice: AttachmentNotice): void {
    const said = this.store.getState().notice;
    if (said === null) this.notify(notice);
    else if (said !== notice && !this.later.includes(notice)) this.later.push(notice);
  }

  /** Ends what the card says of files that it no longer holds, or that are back. */
  private untell(files: readonly WaitingFile[]): void {
    const over = (notice: AttachmentNotice | null) =>
      (notice === "draft_files_gone" && !files.some(isGone)) ||
      (notice === "draft_files_unchecked" && files.length === 0);
    this.later = this.later.filter((notice) => !over(notice));
    if (over(this.store.getState().notice)) this.notify(null);
  }

  /** Files and images pasted together, as `Adding` takes them. */
  paste(key: string | undefined, pasted: readonly File[], acceptsImages: boolean): void {
    this.add((adding) => adding.paste(key, pasted, acceptsImages));
  }

  /** Paths dropped on the window. */
  drop(key: string | undefined, paths: readonly string[], acceptsImages: boolean): void {
    this.add((adding) => adding.drop(key, paths, acceptsImages));
  }

  remove(key: string | undefined, itemKey: string): void {
    this.update(key, (held) => ({
      images: held.images.filter((item) => `image-${item.id}` !== itemKey),
      files: held.files.filter((item) => `file-${item.id}` !== itemKey),
    }));
  }

  /**
   * Takes what is ready for sending; the card empties. The images stay stored at `lent`, and whoever
   * takes them records them there in the same press and forgets them once they arrived.
   */
  take(key: string | undefined): Taken & { readonly lent: LentImages } {
    const held = this.held(key);
    const ready = held.images.filter(({ image }) => image !== undefined);
    const lent = this.kept.lend(key, ready);
    this.update(key, () => nothing, true);
    // The card names none of it from the save on that stores the message. Images that could not be
    // read are not in the message, so `update` forgets those.
    if (key !== undefined && this.unread !== key) {
      recordImages(this.ports.drafts, key, []);
      recordFiles(this.ports.drafts, key, []);
    }
    return {
      images: ready.flatMap(({ image }) => image ?? []),
      files: held.files.map((item) => item.file),
      lent,
    };
  }

  /**
   * Puts back what a failed send took, before what was added since. Its images stay stored at `lent`.
   * While some could not be read, the record still names those, so the next start reads them again.
   */
  restore(key: string | undefined, taken: Taken, lent: readonly LentImages[] = []): void {
    if (key !== this.current) return;
    const { images, named } = this.back(taken.images, lent);
    const back = (held: Waiting): Waiting => ({
      images: [...images, ...this.kept.others(held.images, images)],
      files: this.joined(taken.files, held.files),
    });
    const unread = lent.filter((reply) => reply.unread);
    if (key === undefined || (this.unread !== key && unread.length === 0)) {
      this.update(key, back);
      this.read(key, named);
    } else {
      // Those only named wait with the ones that could not be read.
      if (named.length > 0) unread.push(...lent.map((reply) => ({ ...reply, unread: true })));
      this.leaveUnread(key, back(this.held(key)));
      this.recordFiles(key, this.held(key).files);
      this.keepWith(key, this.held(key).images, unread);
    }
    this.check(key);
  }

  /** What comes back to the card: the images it was handed, then those only `named`, to be read. */
  private back(handed: readonly PreparedImage[], lent: readonly LentImages[]) {
    const ready = handed.map((image) => this.ready(image));
    const named: WaitingImage[] = this.kept.take(ready, lent).map((id) => ({ id }));
    return { images: [...ready, ...named], named };
  }

  /** Reads those of `images` that are only places yet, and puts them there. */
  private read(key: string | undefined, images: readonly WaitingImage[]): void {
    const reading = images.filter(isKept).map(({ id }) => id);
    if (key !== undefined && reading.length > 0)
      void this.kept.read(reading).then((kept) => this.fill(key, kept));
  }

  /** Adds to the card, at once when the part that does it is loaded. */
  private add(run: (adding: Adding) => void): void {
    this.notify(null);
    if (this.adding !== null) run(this.adding);
    else void this.load().then((adding) => adding !== null && run(adding));
  }

  /** Loads the part that adds; the first screen is drawn without it. */
  private async load(): Promise<Adding | null> {
    const Part = await this.ports.adding();
    if (Part === null) return null;
    return (this.adding ??= new Part(this.ports, {
      held: (key) => this.held(key),
      update: (key, change) => this.update(key, change),
      notify: (notice) => this.notify(notice),
      tell: (notice) => this.tell(notice),
      next: () => this.next(),
    }));
  }

  /**
   * Changes what the card holds under `key`, unless the card has turned to another key. `sent` says
   * that all of it left, also the images that could not be read.
   */
  private update(key: string | undefined, change: (held: Waiting) => Waiting, sent = false): void {
    if (key !== this.current) return;
    const before = this.held(key);
    const waiting = change(before);
    this.store.setState({ key, waiting });
    this.untell(waiting.files);
    // Images that could not be read stay stored until the card's images change.
    const changed =
      waiting.images.length !== before.images.length ||
      waiting.images.some((item, at) => item !== before.images[at]);
    // A send records what it takes as its own before the card no longer does, and what comes back is
    // recorded whole before the one save that forgets where it was.
    queueMicrotask(() => {
      const recorded = this.recordFiles(key, waiting.files);
      if (changed || (sent && this.unread === key)) this.keep(key, waiting.images);
      else if (recorded || sent) this.ports.drafts.save();
    });
  }

  /** The files kept under `key`, as they were when the card last held them. */
  private files(key: string | undefined): WaitingFile[] {
    return key === undefined ? [] : this.joined(recordedFiles(this.ports.drafts, key), []);
  }

  /** `files` before those of `held`, each path once. */
  private joined(files: readonly AttachedFile[], held: readonly WaitingFile[]): WaitingFile[] {
    const paths = new Set(files.map(({ path }) => path));
    return [
      ...files.map((file) => ({ id: this.next(), file })),
      ...held.filter(({ file }) => !paths.has(file.path)),
    ];
  }

  /** Has the card's files checked, by the part that adds. */
  private check(key: string | undefined): void {
    if (this.held(key).files.length > 0) void this.load().then((adding) => adding?.check(key));
  }

  /** A place for each image kept under `key`, until it is read. */
  private places(key: string | undefined): WaitingImage[] {
    if (key === undefined) return [];
    return this.kept.recorded(key).map((id) => ({ id }));
  }

  /** Puts the images read under `key` in their places, and says when some are gone. */
  private fill(key: string, kept: Awaited<ReturnType<KeptImages["read"]>>): void {
    const held = this.held(key);
    if (!held.images.some(isKept)) return;
    if (kept === null) return this.leaveUnread(key, held);
    let lost = false;
    this.update(key, ({ images, files }) => ({
      files,
      images: images.flatMap((item) => {
        const image = isKept(item) ? kept.get(item.id) : undefined;
        if (image === undefined) return [item];
        lost ||= image === null;
        return image === null ? [] : [{ ...this.ready(image), id: item.id }];
      }),
    }));
    if (lost) this.tell("draft_images_lost");
  }

  /** Shows `held` without the images that could not be read, which stay stored, and says so. */
  private leaveUnread(key: string, held: Waiting): void {
    this.unread = key;
    this.store.setState({
      key,
      waiting: { images: held.images.filter((item) => !isKept(item)), files: held.files },
    });
    this.tell("draft_images_unreadable");
  }

  /** Records the paths of the card's files, and no others; answers whether that is new to save. */
  private recordFiles(key: string | undefined, files: readonly WaitingFile[]): boolean {
    if (key === undefined) return false;
    const held = files.map(({ file }) => file);
    return recordFiles(this.ports.drafts, key, held);
  }

  /** Keeps the card's images, also those still prepared or read, and no others, and saves. */
  private keep(key: string | undefined, images: readonly WaitingImage[]): void {
    if (key === undefined) return;
    if (this.unread === key) this.unread = null;
    this.keepWith(key, images);
  }

  /**
   * Stores the images. Those that could not be stored still go with the message, and the card says
   * that they would not outlast the app.
   */
  private keepWith(
    key: string,
    images: readonly WaitingImage[],
    unread?: readonly LentImages[],
  ): void {
    void this.kept.keep(key, images, unread).then((refused) => {
      if (key === this.current && this.held(key).images.some(({ id }) => refused.includes(id)))
        this.notify("draft_images_unkept");
    });
  }

  private ready(image: PreparedImage): WaitingImage {
    return { id: this.next(), image, preview: dataUrl(image.mediaType, image.data) };
  }

  private next(): number {
    this.added += 1;
    return this.added;
  }
}
