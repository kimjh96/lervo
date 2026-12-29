// The checks of images that were not sent when the app ended, in the questions harness (Lervo ADE
// sessions, "Pasting"). The harness keeps drafts as the app does, in the webview's own storage, so
// what comes back here went through a real database and a page that loaded again.
/* global document, indexedDB, IDBFactory, IDBObjectStore */
import assert from "node:assert/strict";

import { reloadServed } from "./harness-page.mjs";

const WORDS = "Look at these.";
const IMAGES = ["/Users/me/Pictures/a.png", "/Users/me/Pictures/b.png"];
const LOST = /draft_images_lost: Lervo could not keep every image you added/u;
const UNREADABLE = /draft_images_unreadable: Lervo could not read the images/u;
const UNKEPT = /draft_images_unkept: Lervo could not save these images/u;
const DRAFT_UNKEPT = /^draft_unkept: Lervo could not save this draft/u;

/** Fills the webview's storage of drafts to its last character, as many long drafts do. */
const fillDrafts = (page) =>
  page.evaluate(() => {
    let filled = "";
    for (let size = 2 ** 23; size >= 1; size /= 2)
      try {
        const more = filled + "x".repeat(size);
        localStorage.setItem("filled", more);
        filled = more;
      } catch {
        // This much does not fit; half of it may.
      }
  });

/** Saves the drafts as leaving the page does; the harness does not save after a pause in typing. */
const saveDrafts = (page) =>
  page.evaluate(() => void globalThis.dispatchEvent(new Event("visibilitychange")));

/** The webview refuses every image it is asked to store, as with a full disk, until it loads again. */
const refuseWrites = (page) =>
  page.evaluate(() => {
    IDBObjectStore.prototype.put = () => {
      throw new Error("full");
    };
  });

/** The webview cannot open its databases until it loads again. */
const refuseReads = (page) =>
  page.evaluate(() => {
    IDBFactory.prototype.open = () => {
      throw new Error("unreadable");
    };
  });

/**
 * Counts the records in the page's databases. With `empty`, it also empties them, as a webview that
 * made room for itself does.
 */
const records = (page, { empty }) =>
  page.evaluate(async (clear) => {
    let count = 0;
    const done = (request) =>
      new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    for (const { name } of await indexedDB.databases()) {
      const database = await done(indexedDB.open(name));
      const stores = [...database.objectStoreNames];
      const change = database.transaction(stores, "readwrite");
      for (const store of stores) {
        count += await done(change.objectStore(store).count());
        if (clear) await done(change.objectStore(store).clear());
      }
      database.close();
    }
    return count;
  }, empty);

export const loseImages = (page) => records(page, { empty: true });

/** The card's words, and the images in its tray that are read and can be removed. */
const card = (page) =>
  page.evaluate(() => {
    const form = document.querySelector("textarea").closest("form");
    return {
      words: form.querySelector("textarea").value,
      images: [...form.querySelectorAll("img")].filter(
        (image) => image.complete && image.naturalWidth > 0,
      ).length,
    };
  });

export const send = (page) => page.getByRole("button", { name: "Send", exact: true });

/** Types the words and drops the images on the window, until the card can send them. */
async function write(page, settle) {
  await page.locator("textarea").fill(WORDS);
  await page.evaluate((paths) => globalThis.__questions.drop(paths), IMAGES);
  await page.waitForFunction(
    (count) => document.querySelectorAll("form li:not([data-preparing]) img").length === count,
    IMAGES.length,
  );
  await settle(page);
}

/**
 * Ends the page and loads it again, as the app does when it ends and starts. `first` runs before the
 * card is there.
 */
export async function startAgain(page, theme, show, first = async () => {}) {
  await reloadServed(page);
  await page.waitForFunction(() => globalThis.__questions !== undefined);
  await first(page);
  await show(page, "L2", theme);
}

/** The checks of what waits in the card, by name. */
function waitingChecks(theme, { show, settle, shoot }) {
  return {
    [`images that wait in the card come back after the app ended, in ${theme}`]: async (page) => {
      await show(page, "L2", theme);
      await write(page, settle);
      await startAgain(page, theme, show);
      await send(page).waitFor();
      await settle(page);
      assert.deepEqual(await card(page), { words: WORDS, images: IMAGES.length }, theme);
      assert.equal(await page.getByRole("alert").count(), 0, theme);
      await shoot(page, `kept-images-${theme}`);
      await send(page).click();
      await settle(page);
      const sent = await page.evaluate(() => globalThis.__questions.replies.at(-1));
      assert.deepEqual([sent.text, sent.images], [WORDS, IMAGES.length], theme);
      await startAgain(page, theme, show);
      await settle(page);
      assert.deepEqual(await card(page), { words: "", images: 0 }, `${theme}: sent ones came back`);
    },
    [`images that could not be kept are named with their code, in ${theme}`]: async (page) => {
      await show(page, "L2", theme);
      await write(page, settle);
      await loseImages(page);
      await startAgain(page, theme, show);
      const line = page.getByText(LOST);
      await line.waitFor();
      await settle(page);
      assert.deepEqual(await card(page), { words: WORDS, images: 0 }, theme);
      await shoot(page, `kept-images-lost-${theme}`);
    },
    [`images that could not be read are named and come back with the next start, in ${theme}`]:
      async (page) => {
        await show(page, "L2", theme);
        await write(page, settle);
        await startAgain(page, theme, show, refuseReads);
        await page.getByText(UNREADABLE).waitFor();
        await settle(page);
        assert.deepEqual(await card(page), { words: WORDS, images: 0 }, theme);
        await shoot(page, `kept-images-unreadable-${theme}`);
        await startAgain(page, theme, show);
        await send(page).waitFor();
        await settle(page);
        assert.deepEqual(await card(page), { words: WORDS, images: IMAGES.length }, theme);
      },
    [`words that could not be saved are named until they are, in ${theme}`]: async (page) => {
      await show(page, "L2", theme);
      await fillDrafts(page);
      await page.locator("textarea").fill(WORDS);
      await saveDrafts(page);
      const line = page.getByText(DRAFT_UNKEPT);
      await line.waitFor();
      await settle(page);
      assert.deepEqual(await card(page), { words: WORDS, images: 0 }, theme);
      await shoot(page, `kept-words-unkept-${theme}`);
      await page.evaluate(() => localStorage.removeItem("filled"));
      await page.locator("textarea").fill(`${WORDS} Both.`);
      await saveDrafts(page);
      await line.waitFor({ state: "detached" });
      await startAgain(page, theme, show);
      await send(page).waitFor();
      assert.deepEqual(await card(page), { words: `${WORDS} Both.`, images: 0 }, theme);
    },
    [`images that could not be saved are named at once and still go, in ${theme}`]: async (
      page,
    ) => {
      await show(page, "L2", theme);
      await refuseWrites(page);
      await write(page, settle);
      await page.getByText(UNKEPT).waitFor();
      await settle(page);
      assert.deepEqual(await card(page), { words: WORDS, images: IMAGES.length }, theme);
      await shoot(page, `kept-images-unkept-${theme}`);
      await send(page).click();
      await settle(page);
      const sent = await page.evaluate(() => globalThis.__questions.replies.at(-1));
      assert.deepEqual([sent.text, sent.images], [WORDS, IMAGES.length], theme);
    },
  };
}

/** The checks of a reply on its way, by name. */
function sentChecks(theme, { show, settle, shoot }) {
  const post = async (page, agentIds) => {
    await show(page, "L2", theme);
    await write(page, settle);
    await page.evaluate((ids) => globalThis.__questions.hold(ids), agentIds);
    await page.locator("textarea").press("Enter");
    await settle(page);
  };
  return {
    [`a reply that was not sent comes back with its images, in ${theme}`]: async (page) => {
      await post(page, []);
      assert.deepEqual(await card(page), { words: "", images: 0 }, theme);
      await page.evaluate(() => globalThis.__questions.restart("absent"));
      await send(page).waitFor();
      await settle(page);
      assert.deepEqual(await card(page), { words: WORDS, images: IMAGES.length }, theme);
      assert.equal(await page.getByRole("alert").count(), 0, theme);
      await shoot(page, `kept-reply-images-${theme}`);
    },
    [`a reply that came back keeps its images though the app cannot save, in ${theme}`]: async (
      page,
    ) => {
      await post(page, []);
      await refuseWrites(page);
      await page.evaluate(() => globalThis.__questions.restart("absent"));
      await send(page).waitFor();
      await settle(page);
      await startAgain(page, theme, show);
      await send(page).waitFor();
      await settle(page);
      assert.deepEqual(await card(page), { words: WORDS, images: IMAGES.length }, theme);
      assert.equal(await page.getByRole("alert").count(), 0, theme);
      await page.getByRole("img", { name: "Image 1" }).hover(); // Its remove button shows on hover.
      await page.getByRole("button", { name: "Remove image 1" }).click();
      await settle(page);
      await startAgain(page, theme, show);
      await send(page).waitFor();
      await settle(page);
      assert.deepEqual(await card(page), { words: WORDS, images: 1 }, `${theme}: one removed`);
    },
    [`a reply whose images could not be read gets them back with the next start, in ${theme}`]:
      async (page) => {
        await post(page, []);
        await startAgain(page, theme, show, async (started) => {
          await refuseReads(started);
          await started.evaluate(() => globalThis.__questions.restartUnshown("absent"));
        });
        await page.getByText(UNREADABLE).waitFor();
        await settle(page);
        // They come back, so nothing may call them gone.
        assert.equal(await page.getByText(/could not bring back/u).count(), 0, theme);
        assert.deepEqual(await card(page), { words: WORDS, images: 0 }, theme);
        await shoot(page, `kept-reply-images-unreadable-${theme}`);
        await startAgain(page, theme, show);
        await send(page).waitFor();
        await settle(page);
        assert.deepEqual(await card(page), { words: WORDS, images: IMAGES.length }, theme);
        assert.equal(await page.getByRole("alert").count(), 0, theme);
      },
    [`a reply on its way says that its images could not be saved, in ${theme}`]: async (page) => {
      await show(page, "L2", theme);
      await refuseWrites(page);
      await write(page, settle);
      await page.evaluate(() => globalThis.__questions.hold([]));
      await page.locator("textarea").press("Enter");
      await page.getByText(UNKEPT).waitFor();
      await settle(page);
      assert.deepEqual(await card(page), { words: "", images: 0 }, theme);
      await shoot(page, `kept-reply-images-unkept-${theme}`);
      await page.evaluate(() => globalThis.__questions.answer());
      await page.getByText(UNKEPT).waitFor({ state: "detached" });
    },
    [`a reply keeps the images its card had saved though the app cannot save, in ${theme}`]: async (
      page,
    ) => {
      await show(page, "L2", theme);
      await write(page, settle);
      await page.evaluate(() => globalThis.__questions.hold([]));
      await refuseWrites(page);
      await page.locator("textarea").press("Enter");
      await settle(page);
      assert.deepEqual(await card(page), { words: "", images: 0 }, theme);
      assert.equal(await page.getByRole("alert").count(), 0, theme);
      await startAgain(page, theme, show, (started) =>
        started.evaluate(() => globalThis.__questions.restartUnshown("absent")),
      );
      await send(page).waitFor();
      await settle(page);
      assert.deepEqual(await card(page), { words: WORDS, images: IMAGES.length }, theme);
      assert.equal(await page.getByRole("alert").count(), 0, theme);
    },
    [`a reply that only some agents took goes on with its images, in ${theme}`]: async (page) => {
      await post(page, ["agt_yuna", "agt_sena"]);
      await page.evaluate(() => {
        globalThis.__questions.land();
        globalThis.__questions.refuse();
      });
      await settle(page);
      await page.evaluate(() => globalThis.__questions.restart("absent"));
      await settle(page);
      const alert = page.getByRole("alert");
      assert.doesNotMatch(await alert.textContent(), /bring back/u, theme);
      await alert.getByRole("button", { name: "Try again" }).click();
      await settle(page);
      const sent = await page.evaluate(() =>
        globalThis.__questions.replies.map(({ images, has }) => ({ images, has })),
      );
      assert.deepEqual(
        sent,
        [
          { images: IMAGES.length, has: [] },
          { images: IMAGES.length, has: ["agt_yuna"] },
        ],
        theme,
      );
    },
  };
}

/** The checks of images kept over the app's end in one theme, by name. */
export function keptImageChecks(theme, tools) {
  return {
    ...waitingChecks(theme, tools),
    ...sentChecks(theme, tools),
    // The store has no look, so one theme says it.
    ...(theme === "light"
      ? {
          "kept images stay within their bound, and the ones written longest ago go first": async (
            page,
          ) => {
            const kept = (writes) =>
              page.evaluate((all) => globalThis.__questions.keptWithin(100, all), writes);
            assert.deepEqual(
              await kept([
                ["a", 40],
                ["b", 40],
                ["c", 40],
              ]),
              ["b", "c"],
            );
            await loseImages(page);
            assert.deepEqual(
              await kept([
                ["a", 40],
                ["b", 40],
                ["a", 40],
                ["c", 40],
              ]),
              ["a", "c"],
            );
            await loseImages(page);
            assert.deepEqual(
              await kept([
                ["a", 40],
                ["b", 140],
              ]),
              ["b"],
            );
            await loseImages(page);
            assert.deepEqual(
              await kept([
                ["a", 40],
                ["a", 0],
              ]),
              [],
            );
            assert.equal(await records(page, { empty: false }), 0, "a draft without images");
          },
        }
      : {}),
  };
}
