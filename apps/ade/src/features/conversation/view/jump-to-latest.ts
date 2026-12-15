import { useEffect, useEffectEvent } from "react";

/**
 * The jump to the conversation's end: it shows the latest window and follows it. It also runs
 * each time `sends` grows, since a message the person sends lands at the end, so the view goes
 * there even when they had scrolled up to read (ADE motion, "Following the stream").
 */
export function useJumpToLatest(
  sends: number,
  showLatest: () => void,
  follow: () => void,
): () => void {
  const jump = () => {
    showLatest();
    follow();
  };
  const jumpToSent = useEffectEvent(jump);
  useEffect(() => {
    if (sends > 0) jumpToSent();
  }, [sends]);
  return jump;
}
