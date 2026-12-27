import type { ReactNode } from "react";

import { useViewChunk } from "../../../../chunks";
import type { Waiting } from "../../model/attachments";
import { trayChunk } from "../parts";

/**
 * The tray of what waits in a card, from its chunk, or undefined while nothing waits or the chunk
 * loads, so the card opens its space only for a tray it can draw. After a failed load the place
 * that shows the card's failures names it (`usePartFailure`), and what waits still goes.
 */
export function useWaitingTray(
  waiting: Waiting | null,
  onRemove: (key: string) => void,
): ReactNode {
  const tray = useViewChunk(trayChunk, false);
  if (waiting === null || tray.kind !== "loaded") return undefined;
  const Tray = tray.view;
  return <Tray waiting={waiting} onRemove={onRemove} />;
}
