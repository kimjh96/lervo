/**
 * What a speaker line's place last saw: the first item of its window, which changes as an earlier
 * page lands, whether its line shows, and how many times a page started the place again.
 */
export interface SpeakerSeen {
  readonly history: string | undefined;
  readonly speaks: boolean;
  readonly starts: number;
}

/**
 * The place's next sight of its line. It starts again only when a page lands and changes whether
 * the line shows, so that change shows at once: history appears without motion. A change while no
 * page lands moves, and a page that leaves the line as it was keeps the place, so the line is never
 * drawn anew under the reader (pli_a6c47ffe). The same sight returns as it was.
 */
export function speakerSeen(
  seen: SpeakerSeen,
  history: string | undefined,
  speaks: boolean,
): SpeakerSeen {
  if (seen.history === history && seen.speaks === speaks) return seen;
  const landed = seen.history !== history && seen.speaks !== speaks;
  return { history, speaks, starts: landed ? seen.starts + 1 : seen.starts };
}
