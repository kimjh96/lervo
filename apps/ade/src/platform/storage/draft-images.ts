// The images of what the person has not sent, in the webview's IndexedDB. Local storage holds the
// words; its few megabytes would not hold the images as well.
import type { DraftImages } from "../../ports/drafts";
import type { PreparedImage } from "../../ports/images";

const DATABASE = "lervo.draft-images";
/** Each key's images. */
const IMAGES = "images";
/** Each key's size and when it was written, so making room reads no image. */
const SIZES = "sizes";
/**
 * Base64 characters kept at most over all drafts, which is room for 50 of the largest images. The
 * images written longest ago go first.
 */
const MAX_CHARACTERS = 12_000_000;
/** The longest a card waits for its images before it says that they are gone. */
const READS_WITHIN_MS = 5_000;

interface Size {
  readonly writtenAt: number;
  readonly characters: number;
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

/** Forgets the images written longest ago, never those under `key`, until the rest fit. */
function makeRoom(change: IDBTransaction, key: string, maxCharacters: number): void {
  const kept: { key: IDBValidKey; size: Size }[] = [];
  const walk = change.objectStore(SIZES).openCursor();
  walk.onsuccess = () => {
    const cursor = walk.result;
    if (cursor !== null) {
      kept.push({ key: cursor.key, size: cursor.value as Size });
      cursor.continue();
      return;
    }
    let total = kept.reduce((sum, { size }) => sum + size.characters, 0);
    kept.sort((left, right) => left.size.writtenAt - right.size.writtenAt);
    for (const { key: other, size } of kept) {
      if (total <= maxCharacters) return;
      if (other === key) continue;
      forget(change, other);
      total -= size.characters;
    }
  };
}

/**
 * Images by draft key. Calls take effect in the order they are made. A write the webview refuses,
 * for example because the disk is full, forgets the key, so images the person removed never come
 * back; whoever counted them finds fewer and says so.
 */
export function databaseDraftImages(
  options: { readonly maxCharacters?: number; readonly now?: () => number } = {},
): DraftImages {
  const { maxCharacters = MAX_CHARACTERS, now = Date.now } = options;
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
    return transact(open, (change) => {
      change.objectStore(IMAGES).put(images, key);
      change.objectStore(SIZES).put({ writtenAt: now(), characters } satisfies Size, key);
      makeRoom(change, key, maxCharacters);
    }).catch(() => transact(open, (change) => forget(change, key)));
  };

  return {
    readImages: (key) =>
      Promise.race([
        read(key).catch(() => []),
        new Promise<readonly PreparedImage[]>((resolve) =>
          setTimeout(() => resolve([]), READS_WITHIN_MS),
        ),
      ]),
    writeImages(key, images) {
      // The count kept beside the words says what is missing when the images are read again.
      write(key, images).catch(() => undefined);
    },
  };
}
