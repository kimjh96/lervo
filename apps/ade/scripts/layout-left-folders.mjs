// The layout check's folders a removal left (Lervo ADE sessions, "Retiring a workspace"): the note
// says why they stay, names each one inside its place with the whole path as its tooltip, opens the
// pressed one, and goes when the person dismisses it. When what a removal left could not be read, a
// note says so with the code, and offers another read only where one can answer.
/* global document -- handed to the page */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { goneOnceSettled } from "./page-settle.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const MESSAGES = read("../src/i18n/messages.en.json");
const DISMISS = MESSAGES["start.leftFolders.dismiss"].defaultMessage;
/** The start column at the smallest window, and wider than its most. */
const WIDTHS = [420, 1000];
/** Longer than any motion under reduced motion, so what is read has come to rest. */
const SETTLED_MS = 300;
/** How a close fails that the core never answered, and the longest the note about it may take. */
const UNANSWERED = "request_timeout";
const CLOSE_FAILS_WITHIN_MS = 5000;

const ONE = ["/Users/lervo/worktrees/web/fix-the-build"];
const MANY = [
  ...ONE,
  "/Users/lervo/worktrees/web/rename-the-settings-page-and-every-link-that-points-at-it",
  "/Volumes/work/web-docs",
];

const AGAIN = MESSAGES["start.unreadFolders.again"].defaultMessage;
const CHECKING = MESSAGES["start.unreadFolders.checking"].defaultMessage;
const unknown = (code) => [{ workspaceId: "wks_a", code }];

const show = async (page, paths, unread = []) => {
  await page.evaluate(
    ([paths, unread]) => globalThis.__layout.leftFolders(paths, unread),
    [paths, unread],
  );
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
    await goneOnceSettled(page, '[role="status"]', "it was dismissed");
  },
  "folders a removal may have left are said to be unknown, with the code, whole": async (page) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 700 });
      for (const [code, buttons] of [
        ["application_unavailable", [AGAIN, DISMISS]],
        ["worktrees_unreadable", [AGAIN, DISMISS]],
        ["workspace_members_unknown", [DISMISS]],
        ["workspace_not_found", [DISMISS]],
      ]) {
        await show(page, [], unknown(code));
        const seen = await note(page);
        const where = `${code} at ${String(width)} px`;
        const own = MESSAGES[`start.unreadFolders.${code}`] ?? MESSAGES["start.unreadFolders"];
        const words = own.defaultMessage.replace("{code}", code);
        assert.equal(seen.sentence, words, where);
        assert.equal(seen.cut, false, `${where}: the sentence is cut`);
        assert.equal(seen.outside, 0, `${where}: a button stands outside the note`);
        assert.deepEqual(await page.locator('[role="status"] button').allInnerTexts(), buttons);
      }
    }
  },
  "checking again names its wait, and an unknown note goes when dismissed": async (page) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await show(page, [], unknown("application_timeout"));
    await page.getByRole("button", { name: AGAIN, exact: true }).click();
    await page.getByText(CHECKING).first().waitFor({ timeout: 1500 });
    await page.getByRole("button", { name: AGAIN, exact: true }).waitFor({ state: "detached" });
    await show(page, [], unknown("workspace_not_found"));
    await page.getByRole("button", { name: DISMISS, exact: true }).click();
    await goneOnceSettled(page, '[role="status"]', "it was dismissed");
  },
  "finished conversations Lervo could not close are said to stay open, with the code, whole":
    async (page) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      const long = "Rename the settings page and every link that points at it, on all platforms";
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 700 });
        for (const [titles, says] of [
          [["Fix the build"], 'the finished conversation "Fix the build"'],
          [[long], `the finished conversation "${long}"`],
          [[null], 'the finished conversation "lervo/fix-the-build-1a2b3c"'],
          [["Fix the build", long], "2 finished conversations"],
        ]) {
          await page.evaluate(
            ([titles, code]) => globalThis.__layout.unclosed(titles, code),
            [titles, UNANSWERED],
          );
          const sentence = `Lervo could not close ${says} (${UNANSWERED}).`;
          await page.getByText(sentence).waitFor({ timeout: CLOSE_FAILS_WITHIN_MS });
          await page.waitForTimeout(SETTLED_MS);
          const seen = await note(page);
          const where = `${says} at ${String(width)} px`;
          assert.ok(seen.sentence.startsWith(sentence), seen.sentence);
          assert.equal(seen.cut, false, `${where}: the sentence is cut`);
          assert.equal(seen.outside, 0, `${where}: a button stands outside the note`);
        }
      }
      await page.getByRole("button", { name: DISMISS, exact: true }).click();
      await goneOnceSettled(page, '[role="status"]', "it was dismissed");
    },
};
