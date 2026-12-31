/**
 * What `Promise.all` gives, except that of several failures it throws the one that stands first in
 * the list, not the one that ended first. The same files are then refused in the same words each
 * time, whoever asks. Every look has ended before this returns or throws.
 */
export async function allInOrder<T extends readonly unknown[] | []>(
  looks: T,
): Promise<{ -readonly [Index in keyof T]: Awaited<T[Index]> }> {
  await Promise.allSettled(looks);
  // All have ended, so `Promise.all` now meets them in the order of the list.
  return Promise.all(looks);
}
