import { Presence } from "@lervo/ui";

import type { TurnEnd } from "../model/turns";
import { TurnSummaryLine } from "./TurnSummaryLine";

/**
 * A finished turn's line under its last item. It comes when the turn ends and goes if the turn
 * opens again, fading with its space. A row that mounts with it, or whose line a page or a
 * reconnect brings or takes at the window's end, shows it at once: the place starts again with
 * each end that did not join live (`useLaterPage`), so only a turn that ends or opens live moves.
 * A line a later page opened with its space grew its row outside any commit of the list: each of
 * the 11 strays of a scrollbar drag over later pages came where that row had grown by 1.3 to
 * 4.0 px (real window, drag-busy scene, 2026-12-15; pli_2d58d28f).
 */
export function TurnEndLine(props: { end: TurnEnd | undefined; later: string | undefined }) {
  const { end } = props;
  return (
    <Presence key={props.later} enterOnMount={false}>
      {end === undefined ? null : (
        <TurnSummaryLine turn={end.turn} window={end.window} elapsedMs={end.elapsedMs} />
      )}
    </Presence>
  );
}
