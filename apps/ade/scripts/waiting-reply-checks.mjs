// The check of a reply that waits in a room, which `check-main-area.mjs` runs: it says it waits until
// the agent it went to answers. The mark was decided from the room's timeline, where any agent's
// item counted as the answer, so a joined agent's line took it away before the lead had read the
// reply (pli_8bfa64e0).
import assert from "node:assert/strict";

import { settle } from "./page-settle.mjs";

const WAITS = "Queued · the agent reads it at its next step";

/** How many replies say they wait, as a reader sees them. */
const waiting = (page) => page.getByText(WAITS).filter({ visible: true }).count();

/** Each check by its name; `open` shows a conversation at rest, whose place the room takes. */
export const waitingReplyChecks = (theme, open) => [
  [
    `a reply in a room waits until the agent it went to answers, in ${theme}`,
    async (page) => {
      await open(page);
      await page.evaluate(() => globalThis.__mainArea.showWaitingReply());
      await settle(page);
      assert.equal(await waiting(page), 1, `${theme}: another agent's line ended the reply's wait`);
      await page.evaluate(() => globalThis.__mainArea.leadAnswers());
      await settle(page);
      assert.equal(await waiting(page), 0, `${theme}: the reply still waits after its answer`);
    },
  ],
];
