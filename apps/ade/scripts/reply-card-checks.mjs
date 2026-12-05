// The reply card's checks in the questions harness (composer mockup v4 B): the card must stay open
// while the pointer presses its button with the caret in its field, so the press reaches stop, or
// send for an image alone. WebKit gives a pressed button no focus, so the focus left the card on the
// press, the card closed to its line, and the release landed beside the moved button (Orin,
// pli_c8cb2628). An overlay opened from the card, such as the image viewer, gives the caret back
// while React commits, so the card must follow native focus events and open again (Orin,
// pli_dcf40d1d).
/* global document */
import assert from "node:assert/strict";

/** The reply card's layout: `line` at rest, `open` while the person writes. */
const replyLayout = (page) =>
  page.evaluate(() => document.querySelector("textarea")?.closest("form")?.dataset.layout);

/**
 * Puts the caret in the empty reply card with the pointer, then presses its button with the pointer
 * and holds it past the card's closing motion.
 */
async function pressReplyButton(page, theme, name, settle) {
  await page.locator("textarea").click();
  await settle(page);
  assert.equal(
    await replyLayout(page),
    "open",
    `${theme}: the pressed field did not open the card`,
  );
  const card = page.locator("form").filter({ has: page.locator("textarea") });
  const box = await card.getByRole("button", { name, exact: true }).boundingBox();
  assert.ok(box !== null, `${theme}: the card shows no ${name}`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(400);
  assert.equal(await replyLayout(page), "open", `${theme}: the card closed under the press`);
  await page.mouse.up();
  await settle(page);
}

/** The reply card's checks in one theme, by name, over the harness's `show` and `settle`. */
export function replyCardChecks(theme, { show, settle }) {
  return {
    [`a press on stop with the caret in the reply card stops the turn, in ${theme}`]: async (
      page,
    ) => {
      await show(page, "L2", theme);
      await page.evaluate(() => globalThis.__questions.stoppable(true));
      await settle(page);
      await pressReplyButton(page, theme, "Stop", settle);
      const stops = await page.evaluate(() => globalThis.__questions.stops());
      assert.equal(stops, 1, `${theme}: the press did not stop the turn`);
    },
    [`a press on send with the caret and an image alone sends it, in ${theme}`]: async (page) => {
      await show(page, "L2", theme);
      await page.evaluate(() => globalThis.__questions.drop(["/Users/me/Pictures/a.png"]));
      await settle(page);
      await pressReplyButton(page, theme, "Send", settle);
      assert.deepEqual(
        await page.evaluate(() => globalThis.__questions.replies),
        [{ text: "", images: 1 }],
        `${theme}: the image did not go`,
      );
    },
    [`closing the image viewer gives the caret back and opens the card again, in ${theme}`]: async (
      page,
    ) => {
      await show(page, "L2", theme);
      await page.evaluate(() => globalThis.__questions.drop(["/Users/me/Pictures/a.png"]));
      await settle(page);
      await page.locator("textarea").click();
      await settle(page);
      const card = page.locator("form").filter({ has: page.locator("textarea") });
      await card.locator("li button").first().click();
      await settle(page);
      assert.equal(await page.getByRole("dialog").count(), 1, `${theme}: no image viewer`);
      await page.keyboard.press("Escape");
      await settle(page);
      const at = await page.evaluate(() => document.activeElement?.tagName);
      assert.equal(at, "TEXTAREA", `${theme}: the caret went to ${at}`);
      assert.equal(await replyLayout(page), "open", `${theme}: the card stayed on its line`);
    },
  };
}
