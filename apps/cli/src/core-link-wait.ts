// A bounded wait for the core link's own reads, which never hold the link past their bound.

/** How long the link waits for the room's routing state before it serves without it. */
export const ROOM_RESTORE_WAIT_MS = 2_000;
/**
 * How long a routed decoder's opening waits for its conversation before it answers without it.
 * The read took 35 to 87 ms on 2026-11-30; past the bound, a turn that ends first is routed late.
 */
export const DECODER_ROOM_WAIT_MS = 2_000;

/** How long the owner's words wait to be kept for their record before they go without it. */
export const KEEP_WAIT_MS = 2_000;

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
