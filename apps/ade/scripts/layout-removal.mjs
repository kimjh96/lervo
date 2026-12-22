// The layout check's removal refusal (Lervo ADE sessions, "Retiring a workspace"): in the window as
// it opens and at its smallest, every refusal reads whole and moves neither the title nor the trash
// button. Until 2026-12-22 the refusal stood on the header's one line, which neither wraps nor
// shrinks: at 960 px the longest cut the title to its first letter, pushed the trash button 113 px
// out of the window, and lost its own end (pli_69ff4eff).
/* global document, innerHeight, innerWidth -- handed to the page */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const MESSAGES = read("../src/i18n/messages.en.json");
const [WINDOW] = read("../src-tauri/tauri.conf.json").app.windows;
const SIZES = [
  { width: WINDOW.width, height: WINDOW.height },
  { width: WINDOW.minWidth, height: WINDOW.minHeight },
];

const say = (id) => MESSAGES[id].defaultMessage;
const FAILED = "workspace.retire.failed.";
/** Every refusal with words of its own, and one without, which the generic words name. */
const UNNAMED = "git_failed";
const REFUSALS = Object.keys(MESSAGES)
  .filter((id) => id.startsWith(FAILED))
  .map((id) => id.slice(FAILED.length))
  .map((code) =>
    code === "other"
      ? { code: UNNAMED, words: say(`${FAILED}other`).replace("{code}", UNNAMED) }
      : { code, words: say(FAILED + code) },
  );

const TRASH = `header [aria-label="${say("workspace.retire.action")}"]`;
const ALERT = '[role="alert"]';
const button = (page, id) => page.getByRole("button", { name: say(id), exact: true });
/** Longer than any motion under reduced motion, so what is read has come to rest. */
const SETTLED_MS = 300;
/** How far a part may stand from where it was: rounding only. */
const STILL_PX = 0.5;

/** The edges of the title's words and of the trash button. */
const places = (page) =>
  page.evaluate((trash) => {
    const edges = (element) => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      return [left, right, top, bottom];
    };
    return {
      title: edges(document.querySelector("header h1")),
      trash: edges(document.querySelector(trash)),
    };
  }, TRASH);

/** How a person presses a button: with the pointer, or with a key on the focused button. */
const click = (target) => target.click();
const key = (name) => async (target) => {
  await target.focus();
  await target.press(name);
};
const PRESSES = { "a click": click, Enter: key("Enter"), Space: key("Space") };

/** Removes the workspace against `code`, and answers where the header's parts stood before. */
async function refused(page, code, press = click) {
  await page.evaluate((code) => globalThis.__layout.removal(code), code);
  await page.waitForTimeout(SETTLED_MS);
  const before = await places(page);
  await press(page.locator(TRASH));
  await press(button(page, "workspace.retire.confirm"));
  await page.waitForSelector(ALERT, { state: "visible" });
  await page.waitForTimeout(SETTLED_MS);
  return before;
}

/** What the refusal says, and whether all of it is inside the window and its own box. */
const sentence = (page) =>
  page.evaluate((alert) => {
    const shown = document.querySelector(alert);
    const { left, right, top, bottom } = shown.getBoundingClientRect();
    return {
      words: shown.textContent,
      whole:
        left >= 0 &&
        top >= 0 &&
        right <= innerWidth &&
        bottom <= innerHeight &&
        shown.scrollWidth <= shown.clientWidth,
      edges: [left, right, top, bottom],
    };
  }, ALERT);

const gone = (page, how) =>
  page
    .waitForSelector(ALERT, { state: "detached", timeout: 1500 })
    .catch(() => assert.fail(`the refusal stayed after ${how}`));

const onTrash = (page) =>
  page.evaluate((trash) => document.activeElement === document.querySelector(trash), TRASH);

/** The checks; each opens the layout page itself. */
export const removalChecks = {
  "a removal's refusal reads whole and moves nothing in the header": async (page) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const wrong = [];
    for (const size of SIZES) {
      await page.setViewportSize(size);
      for (const { code, words } of REFUSALS) {
        const before = await refused(page, code);
        const after = await places(page);
        const said = await sentence(page);
        const where = `${code} at ${String(size.width)} px`;
        for (const part of ["title", "trash"])
          if (before[part].some((edge, index) => Math.abs(edge - after[part][index]) > STILL_PX))
            wrong.push(`${where}: the ${part} moved ${before[part]} -> ${after[part]}`);
        if (said.words !== words) wrong.push(`${where}: it says "${said.words}"`);
        if (!said.whole) wrong.push(`${where}: the sentence is cut (${said.edges})`);
      }
    }
    assert.deepEqual(wrong, []);
  },
  // The core refuses at once here, while the pressed Remove still holds the focus as it fades out.
  "a removal's refusal takes the focus its question held, and Escape gives it to the trash button":
    async (page) => {
      const wrong = [];
      for (const reducedMotion of ["reduce", "no-preference"]) {
        await page.emulateMedia({ reducedMotion });
        for (const [how, press] of Object.entries(PRESSES)) {
          const where = `${how}, reduced motion ${reducedMotion}`;
          await refused(page, "workspace_has_changes", press);
          if (!(await page.evaluate(() => document.activeElement.matches('[role="dialog"]'))))
            wrong.push(`${where}: the refusal did not take the focus`);
          await page.keyboard.press("Escape");
          await gone(page, "Escape");
          if (!(await onTrash(page))) wrong.push(`${where}: Escape left it off the trash button`);
        }
      }
      assert.deepEqual(wrong, []);
    },
  "a removal's refusal closes on a press elsewhere, and offers its changes": async (page) => {
    await refused(page, "workspace_has_changes");
    await page.click("[data-elsewhere]");
    await gone(page, "a press elsewhere");

    await refused(page, "workspace_has_changes");
    await button(page, "workspace.retire.withChanges").click();
    await gone(page, "Remove with changes");
    await page.getByText(say("workspace.retire.questionWithChanges")).waitFor();
  },
};
