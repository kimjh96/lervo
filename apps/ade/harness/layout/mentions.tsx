// The layout harness's reply card (Lervo ADE rooms, "Mentions"). It mounts the real `Composer`
// with three agents to mention, low in a window-wide column with a button beside it to take the
// focus, so `scripts/layout-mentions.mjs` types `@`, closes the suggestions each way a person
// does, and sees whether the list leaves.
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import { Composer } from "../../src/features/conversation/view/Composer/Composer";
import { ConversationImagesProvider } from "../../src/features/conversation/view/ConversationImagesProvider/ConversationImagesProvider";
import type { Mentionable } from "../../src/features/conversation/model/mentionables";
import { outboxFor } from "../../src/features/conversation/model/outboxes";
import { type Adapters, AdaptersProvider } from "../../src/ports/context";

/**
 * Adapters that do nothing: the harness sends nothing anywhere. What they answer can be called
 * again, as a subscription's end is, and reads as empty text.
 */
const quiet: unknown = new Proxy(() => undefined, {
  get: (_target, key) =>
    key === "then" ? undefined : key === Symbol.toPrimitive ? () => "" : quiet,
  apply: () => quiet,
});
const ADAPTERS = new Proxy({} as Adapters, { get: () => quiet });
const OUTBOX = outboxFor(ADAPTERS.drafts, undefined);

const MENTIONABLES: readonly Mentionable[] = [
  { agentId: "agt_Ada", displayName: "Ada", roleName: "Lead", participant: true },
  { agentId: "agt_Ben", displayName: "Ben", roleName: "Reviewer", participant: true },
  { agentId: "agt_Cleo", displayName: "Cleo", roleName: "Designer", participant: false },
];

/** Shows an empty reply card, mounted afresh, with a button outside it to take the focus. */
export function mentions(root: Root, intl: IntlShape): void {
  flushSync(() => root.render(null));
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <AdaptersProvider adapters={ADAPTERS}>
          <div style={{ width: "640px", paddingBlockStart: "60vh" }}>
            <ConversationImagesProvider read={() => Promise.resolve("")}>
              <Composer outbox={OUTBOX} mentionables={MENTIONABLES} />
            </ConversationImagesProvider>
            {/* Wordless: only the check presses it. */}
            <button type="button" data-elsewhere="" style={{ width: "40px", height: "20px" }} />
          </div>
        </AdaptersProvider>
      </RawIntlProvider>,
    );
  });
}
