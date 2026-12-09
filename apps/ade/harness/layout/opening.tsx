// The layout harness's opening conversation (ADE design patterns, "Waiting"). It mounts the
// conversation pane's real wait over an empty place and shows the first page after `firstPageMs`,
// as the session host's first page arrives, so `scripts/layout-opening.mjs` reads in every frame
// whether the wait's words show and whether the wait still stands over the list (pli_1b46098c).
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import { OpeningWait } from "../../src/features/conversation/view/ConversationPane";

function Opening(props: { firstPageMs: number }) {
  const [opening, setOpening] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setOpening(false), props.firstPageMs);
    return () => clearTimeout(timer);
  }, [props.firstPageMs]);
  return (
    <div data-opening-scene="" style={{ position: "relative", width: "480px", height: "240px" }}>
      {opening ? null : <div data-first-page="" style={{ height: "120px" }} />}
      <OpeningWait opening={opening} />
    </div>
  );
}

/** Mounts a conversation that opens, its first page arriving after `firstPageMs`. */
export function opening(root: Root, intl: IntlShape, firstPageMs: number) {
  flushSync(() => root.render(null));
  flushSync(() =>
    root.render(
      <RawIntlProvider value={intl}>
        <Opening firstPageMs={firstPageMs} />
      </RawIntlProvider>,
    ),
  );
}
