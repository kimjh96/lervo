// The checks of a room's failed reads, which `check-main-area.mjs` runs: a read that fails says so
// with its code where it failed, whoever spoke first or last in the room. Both failures were compared
// with the room's timeline, which starts and ends at other items than the lead's window the reads
// ask from, so a failed "Jump to latest" said nothing in a team's room (pli_49250145). The cards that
// say so, and the jump they stand over, are glass that never fades by an opacity (pli_c4408859).
/* global document -- handed to the page */
import assert from "node:assert/strict";

import { assertGlass } from "./glass-on-page.mjs";
import { assertGlassNeverFades, assertGlassStays } from "./glass-midway.mjs";
import { settle } from "./page-settle.mjs";

/** The code the room's reads are refused with (`test/harness/main-area/team-room.ts`). */
const CODE = "request_timeout";

/** The failures shown, as a reader gets them. */
const alerts = (page) => page.locator('[role="alert"]:visible').allTextContents();

/** Scrolls the conversation to the last message it holds. */
const scrollToEnd = (page) =>
  page.evaluate(() => {
    const list = document.querySelector('[role="log"]');
    list.scrollTop = list.scrollHeight;
  });

/** Scrolls the conversation to its first message. */
const scrollToStart = (page) =>
  page.evaluate(() => {
    document.querySelector('[role="log"]').scrollTop = 0;
  });

/** How far the failure's card stands from the middle of the jump it belongs to, in px. */
const cardOffCenter = (page) =>
  page.evaluate(() => {
    const middle = (element) => {
      const box = element.getBoundingClientRect();
      return box.left + box.width / 2;
    };
    const jump = [...document.querySelectorAll("button")].find(
      (button) => button.textContent.trim() === "Jump to latest",
    );
    const alert = [...document.querySelectorAll('[role="alert"]')].find((candidate) =>
      candidate.textContent.includes("latest messages"),
    );
    return Math.abs(middle(alert.parentElement) - middle(jump));
  });

/** Each check by its name; `open` shows a conversation at rest, whose place the room takes. */
export const failedReadChecks = (theme, open) => [
  [
    `a room says why its earlier page and its jump to the latest failed, in ${theme}`,
    async (page) => {
      await open(page);
      await page.evaluate(() => globalThis.__mainArea.showTeamRoom());
      await settle(page);
      await page.getByRole("button", { name: "Jump to latest" }).click();
      await settle(page);
      const latest = `${CODE}: Lervo could not show the latest messages.`;
      assert.deepEqual(
        (await alerts(page)).filter((text) => text === latest),
        [latest],
        `${theme}: the failed jump says nothing`,
      );
      const off = await cardOffCenter(page);
      assert.ok(off <= 1, `${theme}: the card stands ${off} px off the middle of its jump`);
      // The failure's card, the jump below it with no pointer on it, and the reply card.
      await page.mouse.move(0, 0);
      await settle(page);
      await assertGlass(page, `a failed jump, ${theme}`, ["card", "pill", "card"]);
      await scrollToStart(page);
      await settle(page);
      const start = await page.locator('[role="log"] [role="alert"]').allTextContents();
      assert.equal(start.length, 1, `${theme}: the failed earlier page says nothing`);
      assert.ok(start[0].startsWith(`${CODE}: `), `${theme}: the earlier page says ${start[0]}`);
    },
  ],
  [
    `a failure's card and the jump come and go by their glass, never by an opacity, in ${theme}`,
    async (page) => {
      const wholeGlass = (names, scene, act) =>
        assertGlassNeverFades(page, names, `${theme}, ${scene}`, act);
      const run = (change, ...given) =>
        page.evaluate(([name, args]) => globalThis.__mainArea[name](...args), [change, given]);
      const jump = "Jump to latest";
      const latest = "latest messages";
      await open(page);
      await wholeGlass([jump], "the live end left", () => scrollToStart(page));
      // A room opened anew shows what it holds without motion.
      await run("showTeamRoom");
      await settle(page);
      await wholeGlass([latest], "a jump that failed", () =>
        page.getByRole("button", { name: jump }).click(),
      );
      // At the end of what is loaded the jump still stands, and the last page takes it away.
      await scrollToEnd(page);
      await settle(page);
      await wholeGlass([latest, jump], "the live end reached", () => run("readRoomToItsEnd"));
      await wholeGlass([CODE], "an open that failed", () => run("failOpen", true));
      // An open tried again and refused at once takes the card away and brings it back in one task.
      await assertGlassStays(page, CODE, `${theme}, an open refused again at once`, () =>
        page.evaluate(() => {
          globalThis.__mainArea.failOpen(false);
          globalThis.__mainArea.failOpen(true);
        }),
      );
      await wholeGlass([CODE], "an open that works again", () => run("failOpen", false));
    },
  ],
];
