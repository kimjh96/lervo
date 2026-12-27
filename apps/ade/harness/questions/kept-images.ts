// The app's store of unsent images under a smaller bound than the app's, for the questions check to
// fill (Lervo ADE sessions, "Pasting").
import { databaseDraftImages } from "../../src/platform/storage/draft-images";
import type { PreparedImage } from "../../src/ports";

const image = (characters: number): PreparedImage => ({
  mediaType: "image/png",
  data: "A".repeat(characters),
  width: 1,
  height: 1,
});

/**
 * Stores one image of each size under its key, or none for a size of 0, in order, with room for `maxCharacters`. Answers the
 * keys whose images another start of the app still finds.
 */
export async function keptWithin(
  maxCharacters: number,
  writes: readonly (readonly [key: string, characters: number])[],
): Promise<string[]> {
  let written = 0;
  const store = databaseDraftImages({ maxCharacters, now: () => (written += 1) });
  for (const [key, characters] of writes)
    store.writeImages(key, characters === 0 ? [] : [image(characters)]);
  // A read waits for the writes before it.
  for (const [key] of writes) await store.readImages(key);
  const next = databaseDraftImages();
  const kept: string[] = [];
  for (const key of new Set(writes.map(([written]) => written)))
    if ((await next.readImages(key)).length > 0) kept.push(key);
  return kept;
}
