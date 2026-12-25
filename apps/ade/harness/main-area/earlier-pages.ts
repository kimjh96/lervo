// The page before the oldest item shown, which the conversation asks for as the reader nears its top.
// Whatever history a driver shows says here how its earlier pages come.

/** Brings the page before the oldest item shown; there is none until a history is shown. */
let bringEarlier: (() => void) | null = null;

/** From now on, `next` brings the page before the oldest item shown. */
export function bringsEarlier(next: () => void): void {
  bringEarlier = next;
}

/** Asks for the page before the oldest item shown. */
export const loadEarlier = (): void => bringEarlier?.();
