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
import type { LentImages, LentRecord } from "./lent-images";

/** Why something pasted or dropped was not added, as the line under the card says. */
export type AttachmentNotice =
  "unsupported" | "tooMany" | ImageFailure["code"] | "tooManyFiles" | DraftImagesCode;

/**
 * What went wrong with the images kept for a card: fewer came back than waited there, those kept
 * could not be read, or those in it now could not be stored.
 */
export type DraftImagesCode =
  "draft_images_lost" | "draft_images_unreadable" | "draft_images_unkept";

/**
 * An image in a card: its preview, and the prepared image once it is ready. One without a preview
 * was kept from before and is being read.
 */
export interface WaitingImage {
  readonly id: number;
  readonly preview?: string;
  readonly image?: PreparedImage;
  /** Whether it is stored where the reply that brought it back kept it. */
  readonly lent?: boolean;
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
  /** Which replies' stored images are the card's; a card that takes no reply back has none. */
  readonly lent?: LentRecord;
  /** The part that adds, or null when it could not load, which the card's failure line says. */
  readonly adding: () => Promise<typeof Adding | null>;
}

export const nothing: Waiting = { images: [], files: [] };

/**
 * Where a card's number of images is kept, beside its words. It is stored at once and read at
 * once, so the card draws their places in its first frame and says when fewer come back.
 */
const countPlace = (key: string) => `${key}\u0000images`;

const isKept = (item: WaitingImage) => item.preview === undefined;

/**
 * A card's attachments. A pasted or dropped image shows at once, faint while it is prepared, and
 * then as the image that will be sent. Any other file waits as a chip and goes as its path, which
 * the agent reads itself; a dropped image goes as a path too when the session takes no images.
 * Everything belongs to the card's key: another key starts with the images kept under it, and work
 * that ends after the card turned to another key changes nothing. Images are kept under the key
 * until they are sent or removed, also when the app ends; files are not.
 */
export class Attachments {
  readonly store: StoreApi<AttachmentsState>;
  /** The key the card belongs to; null once the card is gone. */
  private current: string | undefined | null;
  private added = 0;
  private adding: Adding | null = null;
  /** The key whose stored images could not be read. They stay stored until the card changes. */
  private unread: string | null = null;

  constructor(
    private readonly ports: AttachmentPorts,
    initial: {
      key: string | undefined;
      images?: readonly PreparedImage[];
      files?: readonly AttachedFile[];
    },
  ) {
    this.current = initial.key;
    this.store = createStore<AttachmentsState>(() => ({
      key: initial.key,
      waiting: {
        images: [
          ...(initial.images ?? []).map((image) => this.ready(image)),
          ...this.places(initial.key),
        ],
        files: (initial.files ?? []).map((file) => ({ id: this.next(), file })),
      },
      notice: null,
    }));
  }

  /**
   * The card now belongs to `key`, such as after it moved to another conversation, and reads the
   * images kept under it. Returns the function that ends this when the card goes.
   */
  follow(key: string | undefined): () => void {
    this.current = key;
    void this.load(); // Ready before the first paste.
    if (this.store.getState().key !== key)
      this.store.setState({ key, waiting: { images: this.places(key), files: [] } });
    const { images } = this.held(key);
    if (key !== undefined && images.some(isKept))
      void Promise.all(
        [key, ...this.lent(key).map(({ place }) => place)].map((place) =>
          this.ports.drafts.readImages(place),
        ),
      ).then((kept) => this.fill(key, kept.includes(null) ? null : kept.flatMap((of) => of ?? [])));
    else if (images.length > 0) this.keep(key, images);
    return () => {
      this.current = null;
    };
  }

  /** What the card holds under `key`. */
  held(key: string | undefined): Waiting {
    const state = this.store.getState();
    return state.key === key ? state.waiting : nothing;
  }

  notify(notice: AttachmentNotice | null): void {
    this.store.setState({ notice });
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

  /** Takes what is ready for sending; the card empties. */
  take(key: string | undefined): Taken {
    const held = this.held(key);
    this.update(key, () => nothing);
    return {
      images: held.images.flatMap((item) => (item.image === undefined ? [] : [item.image])),
      files: held.files.map((item) => item.file),
    };
  }

  /**
   * Puts back what a failed send took, before what was added since. Its images are stored at `lent`
   * until the card has stored them as its own. While some could not be read, all stay where they
   * are, so the next start reads them again.
   */
  restore(key: string | undefined, taken: Taken, lent: readonly LentImages[] = []): void {
    if (key !== this.current) return;
    if (key !== undefined && lent.length > 0)
      this.ports.lent?.write(this.ports.drafts, key, [...this.lent(key), ...lent]);
    const back = (held: Waiting): Waiting => ({
      images: [
        ...taken.images.map((image) => ({ ...this.ready(image), lent: true })),
        ...held.images,
      ],
      files: [...taken.files.map((file) => ({ id: this.next(), file })), ...held.files],
    });
    if (key === undefined || (this.unread !== key && !lent.some(({ unread }) => unread)))
      return this.update(key, back);
    this.leaveUnread(key, back(this.held(key)));
    this.ports.drafts.save();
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
      next: () => this.next(),
    }));
  }

  /** Changes what the card holds under `key`, unless the card has turned to another key. */
  private update(key: string | undefined, change: (held: Waiting) => Waiting): void {
    if (key !== this.current) return;
    const before = this.held(key);
    const waiting = change(before);
    this.store.setState({ key, waiting });
    // A send stores its images as the reply's own before the card forgets them.
    if (before.images.length > 0 || waiting.images.length > 0 || this.unread === key)
      queueMicrotask(() => this.keep(key, waiting.images));
  }

  /** A place for each image kept under `key`, until it is read. */
  private places(key: string | undefined): WaitingImage[] {
    if (key === undefined) return [];
    const place = (count: number, lent: boolean) =>
      Array.from({ length: count }, () => ({ id: this.next(), lent }));
    return [
      ...place(Number(this.ports.drafts.read(countPlace(key))), false),
      ...this.lent(key).flatMap(({ images }) => place(images, true)),
    ];
  }

  /** The replies' stored images that are the card's now. */
  private lent(key: string): ReturnType<LentRecord["read"]> {
    return this.ports.lent?.read(this.ports.drafts, key) ?? [];
  }

  /** Puts the images read under `key` in their places, and says when some are gone. */
  private fill(key: string, kept: readonly PreparedImage[] | null): void {
    const { images, files } = this.held(key);
    if (!images.some(isKept)) return;
    if (kept === null) {
      const added = this.leaveUnread(key, { images, files });
      if (added.some((item) => item.lent !== true)) this.keep(key, added);
      return;
    }
    const left = [...kept];
    let lost = false;
    this.update(key, (held) => ({
      ...held,
      images: held.images.flatMap((item) => {
        if (!isKept(item)) return [item];
        const image = left.shift();
        lost ||= image === undefined;
        return image === undefined ? [] : [{ ...this.ready(image), id: item.id }];
      }),
    }));
    if (lost) this.notify("draft_images_lost");
  }

  /** Shows `held` without the images that could not be read, which stay stored, and says so. */
  private leaveUnread(key: string, held: Waiting): readonly WaitingImage[] {
    this.unread = key;
    const images = held.images.filter((item) => !isKept(item));
    this.store.setState({
      key,
      waiting: { images, files: held.files },
      notice: "draft_images_unreadable",
    });
    return images;
  }

  /**
   * Stores the card's images and how many they are, those still being prepared too. While some are
   * being read the stored ones stay as they are; after that, those of replies are forgotten once the
   * card has stored its own. Images that could not be stored still go with the
   * message, and the card says that they would not outlast the app.
   */
  private keep(key: string | undefined, images: readonly WaitingImage[]): void {
    if (key === undefined) return;
    const { drafts } = this.ports;
    const reading = images.some(isKept);
    const own = reading ? images.filter((item) => item.lent !== true) : images;
    drafts.write(countPlace(key), own.length === 0 ? "" : String(own.length));
    const lent = reading ? [] : this.lent(key);
    if (lent.length > 0) this.ports.lent?.write(drafts, key, []);
    drafts.save();
    if (reading) return;
    if (this.unread === key) this.unread = null;
    const ready = images.flatMap((item) => item.image ?? []);
    void drafts.writeImages(key, ready).then((kept) => {
      for (const { place } of lent) void drafts.writeImages(place, []);
      if (!kept && ready.length > 0 && key === this.current && this.held(key).images.length > 0)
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
