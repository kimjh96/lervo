// The layout check's added project (Lervo ADE projects, "Adding a project"): the notice names the
// files Lervo changed or the code and reason it changed none, whole and inside its place, undoes
// them with a named wait, and says what an undo or its refusal left.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { goneOnceSettled, settle } from "./page-settle.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const MESSAGES = read("../src/i18n/messages.en.json");
const words = (name) => MESSAGES[`start.addedHooks.${name}`].defaultMessage;
const said = (name, code) => words(name).replace("{code}", code);
/** The core's answers, as the contract's own fixtures give them. */
const FIXTURES = "../../../packages/session-host-contract/test/fixtures/core-link/results/";
const INSTALLED = read(`${FIXTURES}project-add-hooks-installed.json`);
const NOT_INSTALLED = read(`${FIXTURES}project-add-hooks-not-installed.json`);
const { ownerRelease } = read(`${FIXTURES}project-hooks-undo.json`);
/** The start column at the smallest window, and wider than its most. */
const WIDTHS = [420, 1000];
/** The notice; the wait inside it is a status of its own. */
const NOTICE =
  '#root [role="status"]:has(button:not([title])), #root [role="status"]:has([role="status"])';

const show = async (page, shown) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate((shown) => globalThis.__layout.addedHooks(shown), shown);
  await page.locator(NOTICE).waitFor();
  await settle(page);
};
const press = async (page, name) => {
  await page.getByRole("button", { name: words(name), exact: true }).click();
  await settle(page);
};
/** Waits until the notice says `sentence`; words a person has just seen stay a moment first. */
const says = async (page, sentence) => {
  await page.locator(NOTICE).getByText(sentence).waitFor({ timeout: 3000 });
  await settle(page);
};
const copied = (page) => page.evaluate(() => globalThis.__layout.copiedCommands);

/** What the notice says, the files it names, its named buttons, and what stands outside it. */
const notice = (page) =>
  page.locator(NOTICE).evaluate((element) => {
    const place = element.getBoundingClientRect();
    const files = [...element.querySelectorAll("[title]")];
    const inside = (box) =>
      box.left >= place.left - 1 && box.right <= place.right + 1 && box.bottom <= place.bottom + 1;
    return {
      text: element.innerText,
      files: files.map((file) => file.title),
      buttons: [...element.querySelectorAll("button:not([title])")].map((item) => item.innerText),
      cut: [...element.querySelectorAll("p")].filter(
        (line) => line.scrollWidth > line.clientWidth + 1,
      ).length,
      outside: [...element.querySelectorAll("button, p")].filter(
        (item) => !inside(item.getBoundingClientRect()),
      ).length,
    };
  });

/** The checks; each opens the layout page itself. */
export const addedHooksChecks = {
  "an added project names every hook file Lervo changed, with Undo": async (page) => {
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 700 });
      await show(page, { added: INSTALLED });
      const seen = await notice(page);
      const { changedPaths, activation } = INSTALLED.terminalHooks;
      const where = `at ${String(width)} px`;
      assert.deepEqual(
        seen.files,
        changedPaths.map((path) => `${INSTALLED.root}/${path}`),
        where,
      );
      assert.ok(seen.text.includes(INSTALLED.displayName), where);
      assert.ok(seen.text.includes(activation.requiredOnce.instruction), where);
      assert.deepEqual(seen.buttons, [words("undo"), words("dismiss")], where);
      assert.deepEqual([seen.cut, seen.outside], [0, 0], `${where}: cut, outside`);
    }
    await page.locator(`${NOTICE} [title]`).first().click();
    assert.equal((await page.evaluate(() => globalThis.__layout.openedFolders)).length, 1);
  },
  "hooks that were not added say the code, the files, and the command to run": async (page) => {
    const { code, blockers, ownerRelease: release, retry } = NOT_INSTALLED.terminalHooks;
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 700 });
      await show(page, { added: NOT_INSTALLED });
      const seen = await notice(page);
      const where = `at ${String(width)} px`;
      assert.ok(seen.text.includes(`(${code})`), where);
      assert.deepEqual(
        seen.files,
        blockers.map(({ path }) => `${NOT_INSTALLED.root}/${path}`),
        where,
      );
      assert.deepEqual(seen.buttons, [words("copyAdd"), words("dismiss")], where);
      assert.deepEqual([seen.cut, seen.outside], [0, 0], `${where}: cut, outside`);
    }
    await press(page, "copyAdd");
    assert.deepEqual(await copied(page), [release === null ? retry : `${release} && ${retry}`]);
  },
  "hooks whose check failed offer no command, because the same change would fail again": async (
    page,
  ) => {
    const terminalHooks = {
      ...NOT_INSTALLED.terminalHooks,
      code: "verification_failed_restored",
      blockers: [],
      retry: null,
    };
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 700 });
      await show(page, { added: { ...NOT_INSTALLED, terminalHooks } });
      const seen = await notice(page);
      const where = `at ${String(width)} px`;
      assert.ok(seen.text.includes(`(${terminalHooks.code})`), where);
      assert.ok(seen.text.includes(words("nextDifferent")), where);
      assert.deepEqual(seen.buttons, [words("dismiss")], where);
      assert.deepEqual([seen.cut, seen.outside], [0, 0], `${where}: cut, outside`);
    }
  },
  "an undo names its wait, then says what holds and how to allow the hooks": async (page) => {
    await show(page, { added: INSTALLED });
    await press(page, "undo");
    await page.getByText(words("undoing")).first().waitFor({ timeout: 1500 });
    assert.deepEqual((await notice(page)).buttons, [], "a button stays beside the wait");
    await show(page, { added: INSTALLED, undo: { ownerRelease } });
    await press(page, "undo");
    await says(page, words("undone").replace("{name}", INSTALLED.displayName));
    await says(page, words("held"));
    const seen = await notice(page);
    assert.deepEqual(seen.files, []);
    await press(page, "copyRelease");
    assert.deepEqual(await copied(page), [ownerRelease]);
    await press(page, "dismiss");
    await goneOnceSettled(page, NOTICE, "it was dismissed");
  },
  "a refused undo names its code and offers Undo only when it can work": async (page) => {
    for (const [coreCode, sentence, buttons] of [
      ["restore_conflict", "undoConflict", ["dismiss"]],
      ["backup_already_restored", "undoFinished", ["dismiss"]],
      ["backup_missing", "undoImpossible", ["dismiss"]],
      ["store_busy", "undoFailed", ["undo", "dismiss"]],
    ]) {
      await show(page, { added: INSTALLED, undo: { coreCode } });
      await press(page, "undo");
      await says(page, said(sentence, coreCode));
      const seen = await notice(page);
      assert.deepEqual(seen.buttons, buttons.map(words), coreCode);
    }
  },
  "Undo from the keyboard keeps the focus in the notice, and Dismiss asks for the instruction":
    async (page) => {
      const focused = () => page.evaluate(() => globalThis.document.activeElement?.innerText ?? "");
      const enter = async (name) => {
        await page.getByRole("button", { name: words(name), exact: true }).focus();
        await page.keyboard.press("Enter");
      };
      for (const [undo, sentence, next] of [
        [{ ownerRelease }, "held", "copyRelease"],
        [{ coreCode: "restore_conflict" }, "undoConflict", "dismiss"],
        [{ coreCode: "store_busy" }, "undoFailed", "undo"],
      ]) {
        await show(page, { added: INSTALLED, undo });
        await enter("undo");
        await says(page, said(sentence, undo.coreCode));
        assert.equal(await focused(), words(next), sentence);
      }
      // Refused with the same code again: the same buttons come back, and so does the focus.
      await enter("undo");
      await settle(page);
      assert.equal(await focused(), words("undo"), "a second refusal");
      // The person moves the focus on while the core undoes: it stays where they put it.
      await show(page, { added: INSTALLED, undo: { ownerRelease } });
      await page.getByRole("button", { name: words("undo"), exact: true }).evaluate((button) => {
        const elsewhere = globalThis.document.body.appendChild(
          globalThis.document.createElement("textarea"),
        );
        button.focus();
        button.click();
        elsewhere.focus();
      });
      await says(page, words("held"));
      assert.equal(
        await page.evaluate(() => globalThis.document.activeElement?.tagName),
        "TEXTAREA",
      );
      const asked = () => page.evaluate(() => globalThis.__layout.newWorkRequests());
      const before = await asked();
      await enter("dismiss");
      await goneOnceSettled(page, NOTICE, "it was dismissed");
      assert.equal(await asked(), before + 1);
    },
  "a core that cannot undo gives the command, and a refused copy says so": async (page) => {
    await show(page, { added: INSTALLED, undoes: false });
    await press(page, "copyUndo");
    assert.deepEqual(await copied(page), [INSTALLED.terminalHooks.undo]);
    await show(page, { added: INSTALLED, undoes: false, noClipboard: true });
    await press(page, "copyUndo");
    const seen = await notice(page);
    const [before, after] = words("copyFailed").split("{code}");
    const code = seen.text.split(before)[1]?.split(after)[0] ?? "";
    assert.match(code, /^[a-z_]+$/u);
    assert.equal(seen.outside, 0);
  },
};
