/** Closes what a failed opening had already opened, in order; one failed close never skips the next. */
export async function closeAfterFailedOpen(
  opened: readonly ({ close(): unknown } | null | undefined)[],
): Promise<unknown[]> {
  const failures: unknown[] = [];
  for (const each of opened) {
    try {
      await each?.close();
    } catch (error) {
      failures.push(error);
    }
  }
  return failures;
}
