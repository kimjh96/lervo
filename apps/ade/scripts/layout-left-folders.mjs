// The layout check's folders a removal left (Lervo ADE sessions, "Retiring a workspace"): the note
// says why they stay, names each one inside its place with the whole path as its tooltip, opens the
// pressed one, and goes when the person dismisses it.
/* global document -- handed to the page */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const MESSAGES = read("../src/i18n/messages.en.json");
const DISMISS = MESSAGES["start.leftFolders.dismiss"].defaultMessage;
/** The start column at the smallest window, and wider than its most. */
const WIDTHS = [420, 1000];
/** Longer than any motion under reduced motion, so what is read has come to rest. */
const SETTLED_MS = 300;

const ONE = ["/Users/lervo/worktrees/web/fix-the-build"];
const MANY = [
  ...ONE,
  "/Users/lervo/worktrees/web/rename-the-settings-page-and-every-link-that-points-at-it",
  "/Volumes/work/web-docs",
];

const show = async (page, paths) => {
  await page.evaluate((paths) => globalThis.__layout.leftFolders(paths), paths);
  await page.waitForTimeout(SETTLED_MS);
};

/** What the note says, each folder it names, and what stands outside the note or is cut. */
const note = (page) =>
  page.evaluate(() => {
    const notice = document.querySelector('[role="status"]');
    const place = notice.getBoundingClientRect();
    const sentence = notice.firstElementChild;
    const folders = [...notice.querySelectorAll("[title]")];
    return {
      sentence: sentence.textContent,
      cut: sentence.scrollWidth > sentence.clientWidth + 1,
      paths: folders.map((folder) => folder.title),
      words: folders.map((folder) => folder.innerText.split("\n")),
      outside: [...notice.querySelectorAll("button")].filter((button) => {
        const box = button.getBoundingClientRect();
        return box.left < place.left || box.right > place.right || box.bottom > place.bottom;
      }).length,
    };
  });

/** The checks; each opens the layout page itself. */
export const leftFoldersChecks = {
  "the folders a removal left are each named inside the note, with the whole path": async (
    page,
  ) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 700 });
      for (const paths of [ONE, MANY]) {
        await show(page, paths);
        const seen = await note(page);
        const where = `${String(paths.length)} at ${String(width)} px`;
        assert.match(seen.sentence, paths.length === 1 ? /this folder/u : /these folders/u, where);
        assert.equal(seen.cut, false, `${where}: the sentence is cut`);
        assert.deepEqual(seen.paths, paths, where);
        assert.deepEqual(
          seen.words,
          paths.map((path) => path.split("/").slice(-2).reverse()),
          where,
        );
        assert.equal(seen.outside, 0, `${where}: a button stands outside the note`);
      }
    }
  },
  "a folder a removal left opens when pressed, and the note goes when dismissed": async (page) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await show(page, MANY);
    await page.click(`[title="${MANY[2]}"]`);
    assert.deepEqual(await page.evaluate(() => globalThis.__layout.openedFolders), [MANY[2]]);
    await page.getByRole("button", { name: DISMISS, exact: true }).click();
    await page.waitForSelector('[role="status"]', { state: "detached", timeout: 1500 });
  },
};
