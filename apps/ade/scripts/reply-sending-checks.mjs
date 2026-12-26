// The checks of a reply on its way in the questions harness (ADE design patterns, "Sending"). Its
// words stayed in the card until the agent's answer had been drawn, so on a busy Mac they seemed
// not to go, and Enter pressed again sent them twice (owner, 2026-12-26; pli_fb1cfe3a).
/* global document */
import assert from "node:assert/strict";

const WORDS = "Ship it once.";
const PARTLY = /Lervo could not confirm that every agent you mentioned has your message/u;
/** The smallest a control may be to press (WCAG 2.2, 2.5.8). */
const MIN_TARGET_PX = 24;
/** How long the page's thread is blocked at a time, and how long Enter is pressed meanwhile. */
const BLOCKED_MS = 100;
const PRESSED_MS = 800;
/** How long the line under the card stands before it is pressed, and between two presses on it. */
const READ_MS = 250;
const GAPS_MS = [0, 150];
const IMAGE = "/Users/me/Pictures/a.png";

/** The card's words, how often the conversation shows `WORDS`, and what the session received. */
const state = (page) =>
  page.evaluate(
    (words) => ({
      card: document.querySelector("textarea")?.value,
      rows: [...document.querySelectorAll('[role="log"] [data-index]')].filter((row) =>
        row.textContent.includes(words),
      ).length,
      sent: globalThis.__questions.replies.map((reply) => reply.text),
    }),
    WORDS,
  );

/** Types the reply and sends it with Enter to a session that does not answer yet. */
async function sendHeld(page, theme, { show, settle }) {
  await show(page, "L2", theme);
  await page.evaluate(() => globalThis.__questions.hold());
  await page.locator("textarea").fill(WORDS);
  await page.locator("textarea").press("Enter");
  await settle(page);
}

/** Drops images on the window, and waits until the card can send them. */
async function attach(page, images, settle) {
  if (images.length === 0) return;
  await page.evaluate((paths) => globalThis.__questions.drop(paths), images);
  await page.getByRole("button", { name: "Send", exact: true }).waitFor();
  await settle(page);
}

/** Sends a reply that the first of two agents takes and the second does not. */
async function sendPartly(page, theme, { show, settle, images = [] }) {
  await show(page, "L2", theme);
  await attach(page, images, settle);
  await page.evaluate(() => globalThis.__questions.hold(["agt_yuna", "agt_sena"]));
  await page.locator("textarea").fill(WORDS);
  await page.locator("textarea").press("Enter");
  await page.evaluate(() => {
    globalThis.__questions.land();
    globalThis.__questions.refuse();
  });
  await settle(page);
}

/** The checks of a reply that only some of its agents took in one theme, by name. */
function partlyChecks(theme, { show, settle, shoot }) {
  return {
    [`a reply that only some agents took says so and goes to the others alone, in ${theme}`]:
      async (page) => {
        await sendPartly(page, theme, { show, settle });
        assert.deepEqual(await state(page), { card: "", rows: 1, sent: [WORDS] }, theme);
        const alert = page.getByRole("alert");
        assert.match(await alert.textContent(), PARTLY, theme);
        for (const name of ["Try again", "Dismiss"]) {
          const box = await alert.getByRole("button", { name }).boundingBox();
          assert.ok(
            Math.min(box.width, box.height) >= MIN_TARGET_PX,
            `${theme}: ${name} is ${box.width} × ${box.height} px`,
          );
        }
        await shoot(page, `sending-partly-${theme}`);
        await alert.getByRole("button", { name: "Try again" }).click();
        await page.evaluate(() => globalThis.__questions.answer());
        await settle(page);
        assert.equal(await alert.count(), 0, `${theme}: the line stayed after every agent had it`);
        assert.equal((await state(page)).rows, 1, `${theme}: the retry shows the reply twice`);
        const has = await page.evaluate(() =>
          globalThis.__questions.replies.map((sent) => sent.has),
        );
        assert.deepEqual(has, [[], ["agt_yuna"]], theme);
      },
    ...Object.fromEntries(
      GAPS_MS.map((gap) => [
        `Try again pressed twice, ${gap} ms apart, sends once, in ${theme}`,
        async (page) => {
          await sendPartly(page, theme, { show, settle });
          const again = page.getByRole("alert").getByRole("button", { name: "Try again" });
          await page.waitForTimeout(READ_MS);
          const { x, y, width, height } = await again.boundingBox();
          const at = [x + width / 2, y + height / 2];
          await page.mouse.click(...at);
          await page.waitForTimeout(gap);
          await page.mouse.click(...at);
          await settle(page);
          const has = await page.evaluate(() =>
            globalThis.__questions.replies.map((sent) => sent.has),
          );
          assert.deepEqual(has, [[], ["agt_yuna"]], theme);
        },
      ]),
    ),
    [`a reply whose images are gone says so before it goes again, in ${theme}`]: async (page) => {
      await sendPartly(page, theme, { show, settle, images: [IMAGE, IMAGE] });
      await page.evaluate(() => globalThis.__questions.restart("absent"));
      await settle(page);
      const alert = page.getByRole("alert");
      assert.match(await alert.textContent(), PARTLY, theme);
      assert.match(await alert.textContent(), /its 2 images are no longer here/u, theme);
      assert.equal((await state(page)).rows, 1, `${theme}: the reply stands beside its own copy`);
      await shoot(page, `sending-partly-images-${theme}`);
    },
    [`a reply that only some agents took is left as it is when dismissed, in ${theme}`]: async (
      page,
    ) => {
      await sendPartly(page, theme, { show, settle });
      await page.getByRole("alert").getByRole("button", { name: "Dismiss" }).click();
      await settle(page);
      assert.equal(await page.getByRole("alert").count(), 0, theme);
      assert.deepEqual(await state(page), { card: "", rows: 1, sent: [WORDS] }, theme);
    },
  };
}

/** The checks of a reply on its way in one theme, by name. */
export function replySendingChecks(theme, { show, settle, shoot }) {
  const send = (page) => sendHeld(page, theme, { show, settle });
  return {
    ...partlyChecks(theme, { show, settle, shoot }),
    [`Enter pressed again and again on a busy thread sends once, in ${theme}`]: async (page) => {
      await show(page, "L2", theme);
      await page.evaluate(() => globalThis.__questions.hold());
      const field = page.locator("textarea");
      await field.fill(WORDS);
      await field.focus();
      await page.evaluate((ms) => {
        globalThis.__busy = setInterval(() => {
          const until = performance.now() + ms;
          while (performance.now() < until);
          // The answer arrives while the thread is blocked, before React draws again.
          globalThis.__questions.answer();
        }, ms + 10);
      }, BLOCKED_MS);
      const presses = [];
      for (const until = Date.now() + PRESSED_MS; Date.now() < until;) {
        presses.push(page.keyboard.press("Enter"));
        await page.waitForTimeout(30);
      }
      await Promise.all(presses);
      await page.evaluate(() => clearInterval(globalThis.__busy));
      await settle(page);
      assert.deepEqual(
        await state(page),
        { card: "", rows: 1, sent: [WORDS] },
        `${theme}: ${presses.length} presses`,
      );
    },
    [`a sent reply moves from the card into the conversation at once, in ${theme}`]: async (
      page,
    ) => {
      await send(page);
      assert.deepEqual(await state(page), { card: "", rows: 1, sent: [WORDS] }, theme);
      await shoot(page, `sending-${theme}`);
      // The session's own copy takes the same row: nothing leaves, arrives, or moves.
      await page.evaluate((words) => {
        globalThis.__row = [...document.querySelectorAll('[role="log"] [data-index]')].find((row) =>
          row.textContent.includes(words),
        );
        globalThis.__top = globalThis.__row.getBoundingClientRect().top;
        globalThis.__questions.land();
        globalThis.__questions.answer();
      }, WORDS);
      await settle(page);
      assert.equal((await state(page)).rows, 1, `${theme}: the copy stands beside the reply`);
      const kept = await page.evaluate(() => ({
        same: globalThis.__row.isConnected,
        moved: globalThis.__row.getBoundingClientRect().top - globalThis.__top,
      }));
      assert.deepEqual(kept, { same: true, moved: 0 }, `${theme}: the row changed as it landed`);
    },
    [`a reply that fails comes back to the card with what was typed since, in ${theme}`]: async (
      page,
    ) => {
      await send(page);
      await page.locator("textarea").fill("And then rest.");
      await page.evaluate(() => globalThis.__questions.refuse());
      await settle(page);
      const after = await state(page);
      assert.equal(after.card, `${WORDS}\n\nAnd then rest.`, `${theme}: words were lost`);
      assert.equal(after.rows, 0, `${theme}: the failed reply stayed in the conversation`);
      const alert = await page.getByRole("alert").textContent();
      assert.match(alert, /Your message did not reach the agent/u, theme);
      await shoot(page, `sending-failed-${theme}`);
    },
    ...Object.fromEntries(
      [
        ["absent", /was not sent, and Lervo could not keep its image/u],
        ["unknown", /does not know if the agent got this message, and could not keep its image/u],
      ].map(([outcome, says]) => [
        `a reply back without its image says so, ${outcome}, in ${theme}`,
        async (page) => {
          await show(page, "L2", theme);
          await attach(page, [IMAGE], settle);
          await page.evaluate(() => globalThis.__questions.hold());
          await page.locator("textarea").fill(WORDS);
          await page.locator("textarea").press("Enter");
          await page.evaluate((next) => globalThis.__questions.restart(next), outcome);
          await settle(page);
          assert.equal((await state(page)).card, WORDS, theme);
          assert.match(await page.getByRole("alert").textContent(), says, theme);
          await shoot(page, `sending-images-${outcome}-${theme}`);
        },
      ]),
    ),
    [`a reply on its way when the app ends is still there, and is not sent again, in ${theme}`]:
      async (page) => {
        await send(page);
        await page.evaluate(() => globalThis.__questions.restart("absent"));
        await settle(page);
        assert.deepEqual(await state(page), { card: WORDS, rows: 0, sent: [WORDS] }, theme);
      },
  };
}
