import { useState } from "react";

/**
 * The room the list keeps below its last item for the dock. At the live end it is the dock's
 * height, so the conversation's end sits on the dock as the reply's text grows it. Away from the
 * live end it stays as it was: the list lays out from its end, so room that changed below the
 * reader would move their rows, as when the dock grows by the jump to the latest that shows once
 * they leave the end.
 */
export function useDockRoom(height: number, live: boolean): number {
  const [room, setRoom] = useState(height);
  if (live && room !== height) setRoom(height);
  return live ? height : room;
}
