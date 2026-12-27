// The images of what the person has not sent, in the webview's IndexedDB. Local storage holds the
// words; its few megabytes would not hold the images as well.
import type { GivesUpImages, KeptImages } from "../../ports/drafts";
import type { PreparedImage } from "../../ports/images";

const DATABASE = "lervo.draft-images";
/** Each key's images. */
const IMAGES = "images";
/** Each key's size and when it was written, so making room reads no image. */
const SIZES = "sizes";
/** The longest a card waits for its images before it says that they could not be read. */
const READS_WITHIN_MS = 5_000;

type Size = Omit<KeptImages, "key">;

/** Images by draft key, as the webview keeps them. A call it cannot carry out rejects with why. */
export interface DraftImageStore {
  read(key: string): Promise<readonly PreparedImage[]>;
  write(key: string, images: readonly PreparedImage[]): Promise<void>;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(IMAGES);
      request.result.createObjectStore(SIZES);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("draft_images_unavailable"));
  });
}

/** Runs `work` in one transaction over both stores, and answers once it is on disk or refused. */
function transact(database: IDBDatabase, work: (change: IDBTransaction) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const change = database.transaction([IMAGES, SIZES], "readwrite");
    change.oncomplete = () => resolve();
    change.onabort = () => reject(change.error ?? new Error("draft_images_refused"));
    work(change);
  });
}

function forget(change: IDBTransaction, key: IDBValidKey): void {
  change.objectStore(IMAGES).delete(key);
  change.objectStore(SIZES).delete(key);
}

/** Forgets the images of the drafts that `givesUp` names, in the write that stored `written`. */
function makeRoom(change: IDBTransaction, written: string, givesUp: GivesUpImages): void {
  const kept: KeptImages[] = [];
  const walk = change.objectStore(SIZES).openCursor();
  walk.onsuccess = () => {
    const cursor = walk.result;
    if (cursor !== null) {
      kept.push({ key: String(cursor.key), ...(cursor.value as Size) });
      cursor.continue();
      return;
    }
    for (const key of givesUp(kept, written)) forget(change, key);
  };
}

/** Rejects once a read took too long, as when another process holds the database. */
const tooLate = (): Promise<never> =>
  new Promise((_resolve, reject) =>
    setTimeout(() => reject(new Error("draft_images_late")), READS_WITHIN_MS),
  );

/**
 * Images by draft key. Calls take effect in the order they are made. A write the webview refuses,
 * for example because the disk is full, forgets the key, so images the person removed never come
 * back.
 */
export function databaseDraftImages(
  givesUp: GivesUpImages,
  now: () => number = Date.now,
): DraftImageStore {
  let opened: Promise<IDBDatabase> | null = null;
  const database = () =>
    (opened ??= openDatabase().then(
      (open) => {
        open.onclose = () => (opened = null);
        return open;
      },
      (failure: unknown) => {
        opened = null;
        throw failure;
      },
    ));

  const read = async (key: string): Promise<readonly PreparedImage[]> => {
    const open = await database();
    return new Promise((resolve, reject) => {
      const request = open.transaction(IMAGES).objectStore(IMAGES).get(key);
      request.onsuccess = () => resolve((request.result as PreparedImage[] | undefined) ?? []);
      request.onerror = () => reject(request.error ?? new Error("draft_images_unreadable"));
    });
  };
  const write = async (key: string, images: readonly PreparedImage[]): Promise<void> => {
    const open = await database();
    if (images.length === 0) return transact(open, (change) => forget(change, key));
    const characters = images.reduce((sum, image) => sum + image.data.length, 0);
    try {
      await transact(open, (change) => {
        change.objectStore(IMAGES).put(images, key);
        change.objectStore(SIZES).put({ writtenAt: now(), characters } satisfies Size, key);
        makeRoom(change, key, givesUp);
      });
    } catch (refusal) {
      await transact(open, (change) => forget(change, key));
      throw refusal;
    }
  };

  return { read: (key) => Promise.race([read(key), tooLate()]), write };
}
