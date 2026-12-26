// The focus checks of the questions card, which `check-questions.mjs` runs over its page: each way
// to another question or asker must leave the focus on what the person can answer next, and a card
// that arrives must not take it from the reply card.
/* global document */
import assert from "node:assert/strict";

/** The focused element: its role, whether it fades out, and the text of its row. */
const focused = (page) =>
  page.evaluate(() => {
    const element = document.activeElement;
    return {
      tag: element?.tagName,
      role: element?.getAttribute("role"),
      leaving: element?.closest("[data-leaving]") !== null,
      text: (element?.closest("[role=radiogroup],[role=group],[role=tablist]") ?? element)
        ?.textContent,
    };
  });

/** The checks in one theme, with the page's `show`, `settle`, and live `card`. */
export function questionFocusChecks(theme, { show, settle, card }) {
  const checks = {};
  checks[`"Answer below" moves the focus to another agent's options, in ${theme}`] = async (
    page,
  ) => {
    await show(page, "B", theme);
    await page.getByRole("button", { name: /3 questions · Answer below/u }).click();
    await settle(page);
    const at = await focused(page);
    assert.equal(at.role, "radio", `${theme}: the focus stayed on ${at.tag} ${at.role}`);
    assert.ok(!at.leaving, `${theme}: the focus went to the questions that fade out`);
    assert.ok(
      at.text.includes("지금 바로"),
      `${theme}: the focus went to other options: ${at.text}`,
    );
  };
  checks[`an arrow key moves to the next asker's tab and keeps the focus there, in ${theme}`] =
    async (page) => {
      await show(page, "B", theme);
      await card(page).getByRole("tab", { name: /Sena/u }).focus();
      await page.keyboard.press("ArrowRight");
      await settle(page);
      const at = await focused(page);
      assert.equal(at.role, "tab", `${theme}: the focus left the tabs for ${at.tag} ${at.role}`);
      assert.ok(!at.leaving, `${theme}: the focus stayed on a tab that fades out`);
      assert.equal(
        await card(page).getByRole("tab", { name: /Yuna/u }).getAttribute("aria-selected"),
        "true",
      );
    };
  for (const key of ["Enter", "Space"])
    checks[
      `"Back" by ${key} at the second question leaves the focus on the first's options, in ${theme}`
    ] = async (page) => {
      await show(page, "L1", theme);
      const shown = card(page);
      await shown.getByRole("radio", { name: /#1163 머지 뒤/u }).click();
      await shown.getByRole("button", { name: "Next" }).click();
      await settle(page);
      await shown.getByRole("button", { name: "Back" }).focus();
      await page.keyboard.press(key);
      await settle(page);
      const at = await focused(page);
      assert.equal(at.role, "radio", `${theme}: the focus went to ${at.tag} ${at.role}`);
      assert.ok(!at.leaving, `${theme}: the focus stayed on what fades out`);
      assert.ok(at.text.includes("지금 바로"), `${theme}: the focus went elsewhere: ${at.text}`);
    };
  checks[`a card that arrives leaves the focus in the reply card, in ${theme}`] = async (page) => {
    await show(page, "L1", theme);
    // An earlier ask to see questions must not move the focus when a later card arrives.
    await page.getByRole("button", { name: /3 questions · Answer below/u }).click();
    await page.evaluate(() => globalThis.__questions.settle("withdraw"));
    await settle(page);
    const field = page.locator("textarea");
    await field.click();
    await page.keyboard.type("ab");
    await page.evaluate(() => globalThis.__questions.ask());
    await page.keyboard.type("c");
    await settle(page);
    const at = await focused(page);
    assert.equal(at.tag, "TEXTAREA", `${theme}: the arriving card took the focus to ${at.role}`);
    assert.equal(await field.inputValue(), "abc", `${theme}: typing broke off`);
    assert.equal(await card(page).count(), 1, `${theme}: the new questions show no card`);
  };
  return checks;
}
