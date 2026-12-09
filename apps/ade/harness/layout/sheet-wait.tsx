// The layout harness's sheet wait (ADE design patterns, "Waiting"). It mounts a sheet's actions as
// the hire sheet lays them out, with the wait in a `Presence` that keeps the default dwell, and
// ends the work after `endsMs`, so `scripts/layout-waits.mjs` reads in every frame whether the
// wait's words show and whether the wait still stands once the work has ended (pli_7a148077).
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { FormattedMessage, type IntlShape, RawIntlProvider, useIntl } from "react-intl";
import { Presence, SheetActions, SheetButton, Waiting } from "@lervo/ui";

/** The buttons press nothing: the scene reads only the wait. */
const ignore = () => {};

function SheetWait(props: { endsMs: number }) {
  const intl = useIntl();
  const [working, setWorking] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setWorking(false), props.endsMs);
    return () => clearTimeout(timer);
  }, [props.endsMs]);
  return (
    <div data-wait-scene="" style={{ width: "480px" }}>
      {working ? null : <div data-ended="" />}
      <SheetActions>
        <Presence as="span">
          {working ? (
            <Waiting label={intl.formatMessage({ id: "agents.sheet.hire.hiring" })} />
          ) : null}
        </Presence>
        <SheetButton variant="secondary" onClick={ignore}>
          <FormattedMessage id="agents.sheet.cancel" />
        </SheetButton>
        <SheetButton variant="primary" disabled={working} onClick={ignore}>
          <FormattedMessage id="agents.sheet.hire.submit" />
        </SheetButton>
      </SheetActions>
    </div>
  );
}

/** Mounts a sheet whose work, under way at the mount, ends after `endsMs`. */
export function sheetWait(root: Root, intl: IntlShape, endsMs: number) {
  flushSync(() => root.render(null));
  flushSync(() =>
    root.render(
      <RawIntlProvider value={intl}>
        <SheetWait endsMs={endsMs} />
      </RawIntlProvider>,
    ),
  );
}
