// The questions check (Lervo ADE sessions, "Questions"; approved mockup "B", pli_bfbc69c6). It
// builds the page of `harness/questions`, opens it in a headless WebKit, and shows each scene of the
// mockup in light and dark: two agents asking at once, a question waiting two hours, a late answer,
// and a withdrawn question. The card must stand docked above the reply card, show one question at
// a time, send nothing until the last question's "Send answers", then send all of an agent's
// answers at once; and the conversation must keep one line where each agent asked. The reply card
// under it must stay open while the pointer presses its button with the caret in its field, so the
// press reaches stop, or send for an image alone (Orin, pli_c8cb2628). A reply sent from it must
// leave it at once, go out once, and never be lost (pli_fb1cfe3a).
//
//   PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright-core install webkit
//   node scripts/check-questions.mjs [--shots <directory>]
//
// With `--shots`, it writes each scene's capture, and the frames of the card as it changes asker,
// to the directory. Headless WebKit draws no backdrop blur, so the glass shows its tint only.
/* global document, getComputedStyle */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { assertGlass } from "./glass-on-page.mjs";
import { buildPage, openServed, serve, webkit } from "./harness-page.mjs";
import { settle, watchTimers } from "./page-settle.mjs";
import { replyCardChecks } from "./reply-card-checks.mjs";
import { replySendingChecks } from "./reply-sending-checks.mjs";

const at = process.argv.indexOf("--shots");
const shots = at === -1 ? null : resolve(process.argv[at + 1] ?? "questions-shots");
if (shots !== null) mkdirSync(shots, { recursive: true });

const CARD = 'section[aria-label^="Questions from"]';
/**
 * The card's row buttons, which `Button` marks with `data-row`, and of them the action that goes
 * forward: Back is the quiet one. The action that sends now takes the accent, `data-variant`
 * "primary"; class names are the stylesheet's own and say nothing (Bora, 2026-12-07).
 */
const ROW_BUTTONS = "button[data-row]";
const ACTION = `${ROW_BUTTONS}:not([data-variant="quiet"])`;
/** Whether the card's action is on the accent. */
const accented = async (page) =>
  (await card(page).locator(ACTION).getAttribute("data-variant")) === "primary";
const RESIZE_LOOP = "ResizeObserver loop completed with undelivered notifications";

const show = async (page, scene, theme) => {
  await page.evaluate(([shown, mode]) => globalThis.__questions.show(shown, mode), [scene, theme]);
  await settle(page);
};

/** Captures the page once its controls' color changes have run. */
const shoot = async (page, name, wait = 300) => {
  if (shots === null) return;
  await page.waitForTimeout(wait);
  await page.screenshot({ path: join(shots, `${name}.png`) });
};

/** Where the live card and the reply card stand. */
const places = (page) =>
  page.evaluate((card) => {
    const live = (selector) =>
      [...document.querySelectorAll(selector)].find(
        (element) => !element.closest("[data-leaving]"),
      );
    const box = (element) => {
      if (element === undefined) return null;
      const { top, bottom, left, right } = element.getBoundingClientRect();
      return { top, bottom, left, right };
    };
    return {
      card: box(live(card)),
      reply: box(live("textarea")?.closest("form")),
      sent: globalThis.__questions.sent.length,
      lines: [...document.querySelectorAll('[role="log"] button, [role="log"] span')]
        .map((element) => element.textContent)
        .filter((text) => /question|Answered|withdrew/u.test(text)),
    };
  }, CARD);

const card = (page) => page.locator(`${CARD}:not([data-leaving] *)`);

/** Answers Yuna's three questions as the mockup does, one at a time. */
async function answerYuna(page, theme) {
  const shown = card(page);
  await shown.getByRole("tab", { name: /Yuna/u }).click();
  await settle(page);
  await shown.getByRole("radio", { name: /#1163 머지 뒤/u }).click();
  assert.equal((await places(page)).sent, 0, `${theme}: a choice sent an answer`);
  await shown.getByRole("button", { name: "Next" }).click();
  await settle(page);
  await shown
    .getByRole("textbox", { name: "Your own answer" })
    .fill("Sena가 알려 주면 제가 누를게요");
  await shown.getByRole("button", { name: "Next" }).click();
  await settle(page);
  assert.ok(!(await accented(page)), `${theme}: the action took the accent before it could send`);
  await shown.getByRole("checkbox", { name: "CLI 변경" }).click();
  await shown.getByRole("checkbox", { name: "ADE 변경" }).click();
  assert.equal((await places(page)).sent, 0, `${theme}: a question sent its answer alone`);
  assert.ok(await accented(page), `${theme}: the action that sends now is not on the accent`);
}

const checks = Object.fromEntries(
  ["light", "dark"].flatMap((theme) => [
    [
      `two agents ask at once, and one Send answers all of one agent's questions, in ${theme}`,
      async (page) => {
        await show(page, "B", theme);
        const before = await places(page);
        assert.ok(before.card !== null && before.reply !== null, `${theme}: no card shows`);
        assert.ok(
          before.card.bottom <= before.reply.top && before.reply.top - before.card.bottom < 16,
          `${theme}: the card stands at ${before.card.bottom}, the reply card at ${before.reply.top}`,
        );
        assert.equal(
          await card(page).getByRole("tab").count(),
          2,
          `${theme}: not one tab per asker`,
        );
        assert.ok(
          before.lines.some((line) => line.includes("3 questions · Answer below")) &&
            before.lines.some((line) => line.includes("1 question · Answer below")),
          `${theme}: the conversation keeps no line where each agent asked: ${before.lines}`,
        );
        await assertGlass(page, `a question card, ${theme}`, ["card", "card"]);
        await answerYuna(page, theme);
        await shoot(page, `B-${theme}`);
        // The row's buttons share one least width (ADE craft rules, 5; Orin, pli_5164fc3d).
        const least = await card(page).evaluate((section, selector) => {
          const widths = [...section.querySelectorAll(selector)]
            .filter((button) => button.closest("[data-leaving]") === null)
            .map((button) => button.getBoundingClientRect().width);
          const token = Number.parseFloat(
            getComputedStyle(document.documentElement).getPropertyValue(
              "--layout-button-min-width",
            ),
          );
          return { widths, token };
        }, ROW_BUTTONS);
        assert.equal(
          least.widths.length,
          2,
          `${theme}: the row holds ${least.widths.length} buttons`,
        );
        assert.ok(
          least.widths.every((width) => width >= least.token - 0.5),
          `${theme}: the row's buttons are ${least.widths} px, under ${least.token} px`,
        );
        // While the reply card holds text, its send takes the accent; the card's still acts.
        await page.locator("textarea").fill("잠깐만요");
        await page.waitForTimeout(100);
        assert.ok(!(await accented(page)), `${theme}: two accents while the reply card holds text`);
        await shoot(page, `B-writing-${theme}`);
        await page.locator("textarea").fill("");
        await card(page).getByRole("button", { name: "Send answers" }).click();
        // Until the session shows the answers, the card takes no second send.
        assert.ok(
          await card(page).getByRole("button", { name: "Send answers" }).isDisabled(),
          `${theme}: the sent questions could send again`,
        );
        const sent = await page.evaluate(() => globalThis.__questions.sent);
        assert.deepEqual(
          sent,
          [
            {
              itemId: sent[0]?.itemId,
              answers: {
                "묶음 출시를 언제 할까요?": "#1163 머지 뒤",
                "재시작은 언제가 좋으세요?": "Sena가 알려 주면 제가 누를게요",
                "출시 노트에 무엇을 넣을까요? 여러 개 골라도 돼요.": "CLI 변경, ADE 변경",
              },
            },
          ],
          `${theme}: the answers went out otherwise`,
        );
        // The session shows the answer: Yuna's tab closes, and Sena's question takes the card in
        // the same frame. Until it has arrived, its action takes no press.
        await page.evaluate(() => globalThis.__questions.settle("answer"));
        for (const ms of [0, 50, 100, 150, 250, 400]) {
          // Each layer the card shows, the leaving one included, holds one agent's tabs over that
          // agent's question; only the arriving layer takes presses.
          const layers = await card(page).evaluate(
            (section, action) =>
              [...section.querySelectorAll('[role="tablist"]')].map((tabs) => {
                const layer = tabs.parentElement.parentElement;
                return {
                  leaving: layer.closest("[data-leaving]") !== null,
                  tabs: tabs.textContent,
                  shown: layer.textContent,
                  // `null` when the layer holds no action, which fails below rather than passing.
                  send: layer.querySelector(action)?.disabled ?? null,
                };
              }),
            ACTION,
          );
          for (const layer of layers)
            assert.equal(
              layer.tabs.includes("Yuna"),
              layer.shown.includes("출시 노트에"),
              `${theme}, ${ms} ms: a tab stands over another agent's question: ${layer.shown}`,
            );
          const live = layers.filter((layer) => !layer.leaving);
          assert.equal(live.length, 1, `${theme}, ${ms} ms: ${live.length} live layers`);
          assert.ok(!live[0].tabs.includes("Yuna"), `${theme}, ${ms} ms: Yuna's tab stayed`);
          assert.notEqual(
            live[0].send,
            null,
            `${theme}, ${ms} ms: the arriving layer has no action`,
          );
          if (ms < 250)
            assert.ok(live[0].send, `${theme}, ${ms} ms: the arriving action took presses`);
          await shoot(page, `B-answered-${theme}-${String(ms).padStart(3, "0")}ms`, 0);
          await page.waitForTimeout(50);
        }
        const working = await page.evaluate(
          () => document.querySelector("[data-working-line]")?.textContent ?? "",
        );
        assert.ok(
          !working.includes("Sena"),
          `${theme}: the working line repeats the card: ${working}`,
        );
        await settle(page);
        assert.equal(await card(page).getByRole("tab").count(), 1, `${theme}: Yuna's tab stayed`);
        assert.equal(
          await card(page).getByRole("button", { name: "Send answer", exact: true }).count(),
          1,
          `${theme}: one question's action is not "Send answer"`,
        );
        await shoot(page, `B-answered-${theme}`);
      },
    ],
    [
      `a question that waits says how long ago it was asked, in ${theme}`,
      async (page) => {
        await show(page, "L1", theme);
        assert.equal(await card(page).getByText("Asked 2 hours ago").count(), 1);
        assert.equal(
          await card(page).getByRole("button", { name: "Back" }).count(),
          0,
          `${theme}: the first question offers Back`,
        );
        const line = await page.evaluate(
          () => document.querySelector("[data-working-line]")?.textContent ?? "",
        );
        assert.equal(line, "", `${theme}: the working line repeats the card: ${line}`);
        assert.equal(
          await card(page).locator('[aria-current="step"]').textContent(),
          "Release",
          `${theme}: the first question is not the shown step`,
        );
        await shoot(page, `L1-${theme}`);
      },
    ],
    [
      `a late answer quotes the questions it answers, in ${theme}`,
      async (page) => {
        await show(page, "L2", theme);
        const shown = await places(page);
        assert.equal(shown.card, null, `${theme}: a card shows with nothing waiting`);
        assert.ok(
          shown.lines.some((line) => line.includes("Answered 2 hours later")),
          `${theme}: ${shown.lines}`,
        );
        const quote = page.getByText(/Answers to Yuna · asked 2 hours earlier/u);
        assert.equal(await quote.count(), 1, `${theme}: the answer quotes no question`);
        await shoot(page, `L2-${theme}`);
      },
    ],
    [
      `a withdrawn question closes its card, in ${theme}`,
      async (page) => {
        await show(page, "L3", theme);
        const shown = await places(page);
        assert.equal(shown.card, null, `${theme}: the withdrawn question's card stayed`);
        assert.ok(
          shown.lines.some((line) => line.includes("Yuna withdrew the questions")),
          `${theme}: ${shown.lines}`,
        );
        await shoot(page, `L3-${theme}`);
      },
    ],
  ]),
);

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

for (const theme of ["light", "dark"]) {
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
  Object.assign(checks, replyCardChecks(theme, { show, settle }));
  Object.assign(checks, replySendingChecks(theme, { show, settle, shoot }));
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
}

const directory = mkdtempSync(join(tmpdir(), "lervo-questions-"));
let failed = 0;
try {
  await buildPage("questions", directory);
  const site = await serve(directory);
  const browser = await (await webkit()).launch();
  try {
    for (const [name, check] of Object.entries(checks)) {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: shots === null ? 1 : 2,
      });
      const errors = [];
      page.on("pageerror", (error) => {
        if (!String(error).includes(RESIZE_LOOP)) errors.push(String(error));
      });
      try {
        await watchTimers(page);
        await openServed(page, site);
        await page.waitForFunction(() => globalThis.__questions !== undefined);
        await check(page);
        assert.deepEqual(errors, []);
        process.stdout.write(`ok      ${name}\n`);
      } catch (error) {
        failed += 1;
        process.stdout.write(`FAILED  ${name}\n        ${error.message}\n`);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
    site.close();
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
process.exitCode = failed === 0 ? 0 : 1;
