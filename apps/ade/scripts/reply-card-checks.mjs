// The reply card's checks in the questions harness (composer mockup v4 B): the card must stay open
// while the pointer presses its button with the caret in its field, so the press reaches stop, or
// send for an image alone. WebKit gives a pressed button no focus, so the focus left the card on the
// press, the card closed to its line, and the release landed beside the moved button (Orin,
// pli_c8cb2628). An overlay opened from the card, such as the image viewer, gives the caret back
// while React commits, so the card must follow native focus events and open again (Orin,
// pli_dcf40d1d).
/* global document, innerWidth */
import assert from "node:assert/strict";

/** The reply card's height, which only its text's wrapping and breaks may change. */
const replyHeight = (page) =>
  page.evaluate(
    () => document.querySelector("textarea")?.closest("form")?.getBoundingClientRect().height,
  );

/**
 * Drops images on the page and waits until the card shows each. An image arrives after a read, which
 * on a busy machine outlasts the harness's fixed pause, so a height taken after that pause alone may
 * be the card's height without the image.
 */
async function dropImages(page, paths, settle) {
  await page.evaluate((dropped) => globalThis.__questions.drop(dropped), paths);
  const card = page.locator("form").filter({ has: page.locator("textarea") });
  await card
    .locator("li button")
    .nth(paths.length - 1)
    .waitFor();
  await settle(page);
}

/**
 * Puts the caret in the empty reply card with the pointer, then presses its button with the pointer
 * and holds it past the card's closing motion.
 */
async function pressReplyButton(page, theme, name, settle) {
  const rest = await replyHeight(page);
  await page.locator("textarea").click();
  await settle(page);
  assert.equal(
    await replyHeight(page),
    rest,
    `${theme}: the pressed field changed the card's height`,
  );
  const card = page.locator("form").filter({ has: page.locator("textarea") });
  const box = await card.getByRole("button", { name, exact: true }).boundingBox();
  assert.ok(box !== null, `${theme}: the card shows no ${name}`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(400);
  assert.equal(await replyHeight(page), rest, `${theme}: the card moved under the press`);
  await page.mouse.up();
  await settle(page);
}

/**
 * Adds a line at the end of the reply card's text, and answers how far its field and the marked copy
 * behind it reach past the space they have in the first frame, above and below.
 */
const addLine = (page) =>
  page.evaluate(async () => {
    const field = document.querySelector("textarea");
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
    document.execCommand("insertText", false, "\nthree");
    await new Promise((painted) => globalThis.requestAnimationFrame(painted));
    const words = field.parentElement;
    const space = words.parentElement.getBoundingClientRect();
    return [...words.children]
      .filter((part) => part === field || part.nextElementSibling === field)
      .map((part) => part.getBoundingClientRect())
      .map(({ top, bottom }) => ({ above: space.top - top, below: bottom - space.bottom }));
  });

/**
 * Types a line's first letters while its space opens, and answers, after each, how long that opening
 * had run: a move begun again for a letter counts from nothing.
 */
const typeWhileOpening = (page) =>
  page.evaluate(async () => {
    const field = document.querySelector("textarea");
    const box = field.parentElement.parentElement;
    const painted = () => new Promise((done) => globalThis.requestAnimationFrame(done));
    const write = (text) => document.execCommand("insertText", false, text);
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
    write("\n");
    await painted();
    const [opening] = box.getAnimations();
    // Held halfway, so the machine's speed does not decide how much of it the letters see.
    opening.pause();
    opening.currentTime = Number(opening.effect.getTiming().duration) / 2;
    const half = opening.currentTime;
    const ran = [];
    for (const letter of "abc") {
      write(letter);
      await painted();
      ran.push(Number(box.getAnimations()[0]?.currentTime ?? 0) / half);
    }
    return ran;
  });

/** The reply card's checks in one theme, by name, over the harness's `show` and `settle`. */
export function replyCardChecks(theme, { show, settle }) {
  return {
    [`a line added to a reply shows whole while its space opens, in ${theme}`]: async (page) => {
      await show(page, "L2", theme);
      await page.locator("textarea").fill("one\ntwo");
      await settle(page);
      for (const { above, below } of await addLine(page)) {
        assert.ok(above > 10, `${theme}: the space had opened by the first frame (${above} px)`);
        assert.ok(below < 1, `${theme}: the new line stood ${below} px below its space`);
      }
    },
    [`letters typed while a reply's space opens do not begin it again, in ${theme}`]: async (
      page,
    ) => {
      await show(page, "L2", theme);
      await page.locator("textarea").fill("one\ntwo");
      await settle(page);
      const ran = await typeWhileOpening(page);
      assert.ok(
        ran.every((part) => part >= 1),
        `${theme}: the opening went back to ${ran.join(", ")} of where it was`,
      );
    },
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
      await dropImages(page, ["/Users/me/Pictures/a.png"], settle);
      await pressReplyButton(page, theme, "Send", settle);
      assert.deepEqual(
        await page.evaluate(() => globalThis.__questions.replies),
        [{ text: "", images: 1, has: [] }],
        `${theme}: the image did not go`,
      );
    },
    [`closing the image viewer gives the caret back to the reply card, in ${theme}`]: async (
      page,
    ) => {
      await show(page, "L2", theme);
      await dropImages(page, ["/Users/me/Pictures/a.png"], settle);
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
    },
    // The viewer's controls are no flex box, so the count holds its own center; moved under the
    // shared overlay, it fell to the window's left edge (pli_003f024e).
    [`the image viewer centers its count under the image, in ${theme}`]: async (page) => {
      await show(page, "L2", theme);
      await dropImages(page, ["/Users/me/Pictures/a.png", "/Users/me/Pictures/b.png"], settle);
      const card = page.locator("form").filter({ has: page.locator("textarea") });
      await card.locator("li button").first().click();
      await settle(page);
      const off = await page.evaluate(() => {
        const count = document.querySelector('[role="dialog"] p')?.getBoundingClientRect();
        return count === undefined
          ? null
          : Math.abs((count.left + count.right) / 2 - innerWidth / 2);
      });
      assert.notEqual(off, null, `${theme}: the viewer shows no count for two images`);
      assert.ok(off <= 1, `${theme}: the count sits ${off} px off the window's center`);
      await page.keyboard.press("Escape");
      await settle(page);
    },
    [`the reply card stays one line, without send until text, and grows at a break, in ${theme}`]:
      async (page) => {
        await show(page, "L2", theme);
        const rest = await replyHeight(page);
        await page.locator("textarea").click();
        await settle(page);
        // A press on the empty card moves nothing: no button takes room from the field.
        const card = page.locator("form").filter({ has: page.locator("textarea") });
        const buttons = await card.getByRole("button", { name: "Send", exact: true }).count();
        assert.equal(buttons, 0, `${theme}: the pressed empty card shows send`);
        await page.keyboard.type("Looks right.");
        await settle(page);
        assert.equal(await replyHeight(page), rest, `${theme}: typing one line grew the card`);
        await page.keyboard.press("Shift+Enter");
        await page.keyboard.type("Ship it.");
        await settle(page);
        const broken = await replyHeight(page);
        assert.ok(broken > rest, `${theme}: a new line left the card at ${broken} px`);
      },
  };
}
