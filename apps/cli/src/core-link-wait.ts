// A bounded wait for the core link's own reads, which never hold the link past their bound.

/**
 * How long a routed decoder's opening waits for its conversation before it answers without it.
 * The read took 35 to 87 ms on 2026-11-30; past the bound, a turn that ends first is routed late.
 */
export const DECODER_ROOM_WAIT_MS = 2_000;

/** How long the owner's words wait to be kept for their record before they go without it. */
export const KEEP_WAIT_MS = 2_000;

/**
 * How long the answer to an output that ends a turn waits for what the end does to the work
 * records before it goes without the turns that end starts. The session host gives up on a decoder
 * request after 30 seconds and then loses the output's events, the turn's finish among them, so it
 * would hold the idle session as working for as long as it runs (pli_809926fe). The work link
 * still writes the end in order however late, and gives the turns it starts to an app that watches.
 */
export const TURN_END_WAIT_MS = 10_000;

/** Waits for `work`, at most `milliseconds`; it never rejects. */
export async function within(work: Promise<unknown>, milliseconds: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, milliseconds);
  });
  try {
    await Promise.race([work.catch(() => undefined), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Answers with what `work` gives when it settles within `milliseconds`, and with nothing at the
 * bound, once either way; `late` says that the bound came first. Gives back the answer and `work`
 * itself, which goes on past the bound.
 */
export function answerWithin<T>(
  work: Promise<readonly T[]>,
  milliseconds: number,
  answer: (value: readonly T[], late: boolean) => void,
): readonly Promise<void>[] {
  let value: readonly T[] = [];
  let done = false;
  const settled = work
    .then(
      (given) => void (value = given),
      () => undefined,
    )
    .finally(() => void (done = true));
  return [settled, within(settled, milliseconds).then(() => answer(value, !done))];
}
