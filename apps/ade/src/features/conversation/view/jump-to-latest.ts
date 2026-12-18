import { useEffect, useEffectEvent } from "react";

/**
 * The jump to the conversation's end: it shows the latest window and follows it. It also runs
 * each time `sends` grows, since a message the person sends lands at the end, so the view goes
 * there even when they had scrolled up to read (ADE motion, "Following the stream"). The jump
 * waits on the read of the newest page, which resolves whether the window reaches the live end.
 */
export function useJumpToLatest(
  sends: number,
  showLatest: () => Promise<boolean>,
  follow: (read: Promise<boolean>) => void,
): () => void {
  const jump = () => {
    follow(showLatest());
  };
  const jumpToSent = useEffectEvent(jump);
  useEffect(() => {
    if (sends > 0) jumpToSent();
  }, [sends]);
  return jump;
}
