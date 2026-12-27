// The checks of the images in a conversation's messages in the questions harness (Lervo ADE
// sessions, "Images in a message"). Each session keeps the images of its own messages, so a joined
// agent's bubble that read the lead's session showed no image (Bora, pli_e70194ee).
import assert from "node:assert/strict";

/** The checks of the messages' images in one theme, by name. */
export function messageImageChecks(theme, { show, settle, shoot }) {
  return {
    [`each agent's message shows the image its own session keeps, in ${theme}`]: async (page) => {
      await show(page, "L2", theme);
      await page.evaluate(() => globalThis.__questions.picture());
      await settle(page);
      for (const name of ["Yuna", "Sena"]) {
        const row = page
          .locator('[role="log"] [data-index]')
          .filter({ hasText: `${name}, this one is for you.` });
        assert.equal(await row.count(), 1, `${theme}: ${name}'s message does not show once`);
        const drawn = await row
          .locator("img")
          .evaluateAll((images) => images.map((image) => image.naturalWidth > 0));
        assert.deepEqual(drawn, [true], `${theme}: ${name}'s message shows no image`);
      }
      await shoot(page, `message-images-${theme}`);
    },
  };
}
