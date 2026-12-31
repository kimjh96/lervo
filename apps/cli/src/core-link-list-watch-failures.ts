import { messageText } from "@lervo/message-catalog";

/**
 * Writes why a watch of the interface's lists could not read or open what it watches, once per
 * code: a tree that stays unreadable is looked at again after each gap (ADR-1166), and its list
 * then changes only at the interface's next reload.
 */
export function listWatchFailures(write: (line: string) => void): (error: unknown) => void {
  const told = new Set<string>();
  return (error) => {
    const code = (error as NodeJS.ErrnoException | null)?.code ?? "unclassified_failure";
    if (told.has(code)) return;
    told.add(code);
    write(`list_change_watch_failed ${code}: ${messageText("coreLink.listWatch.failed")}\n`);
  };
}
