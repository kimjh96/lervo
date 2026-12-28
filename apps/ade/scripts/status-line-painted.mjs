// What the status line paints, read from pictures (ADE motion, "Working status" and "Waiting").
// `check-status-line.mjs` reads styles, and two defects showed only in the picture: the copies that
// draw highlighted words faded with the words that left, though every layer's own opacity was right
// (pli_145a766b), and WebKit drew an ellipsis over the first letter of a highlighted clause.
/* global document, createImageBitmap, OffscreenCanvas -- handed to the page */
import { openServed } from "./harness-page.mjs";

/** The scene whose first change crosses one highlighted clause into another. */
const CROSSING = "burst-50";
/** When the crossing is read, in milliseconds after it starts: `enter` ends it at 200. */
const MOMENTS_MS = [48, 96, 144, 176];
/**
 * The least ink a crossing may show, against the fainter of the line before it and after it. Two
 * plain texts whose opacities add up to one show 0.92 at the least; the defect showed 0.50 half way
 * and 0.05 near the end.
 */
const LEAST_INK = 0.8;
/**
 * The rooms read about each form's width, in pixels wider than it: from `from` down to `to`. A
 * step is finer than the part of a pixel a rounded width hides.
 */
const SPARE_PX = { from: 0.5, to: -1, step: 1 / 16 };
/** How long the shown line settles, in virtual milliseconds, and the page's clock when it starts. */
const SETTLE_MS = 2000;
const STEP_MS = 16;
const START_MS = 10 * 60 * 1000;
/** Past every letter's edge, so a letter that leans out of its box is in the picture. */
const AROUND_PX = 4;

async function openLine(browser, site, scheme, reducedMotion) {
  const page = await browser.newPage({
    viewport: { width: 760, height: 200 },
    deviceScaleFactor: 2,
    colorScheme: scheme,
    reducedMotion,
  });
  await page.clock.install({ time: 0 });
  await openServed(page, site);
  await page.waitForFunction(() => globalThis.__line !== undefined);
  await page.clock.pauseAt(START_MS);
  await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), scheme);
  let now = 0;
  const run = async (ms) => {
    for (const end = now + ms; now < end;) {
      await page.clock.runFor(STEP_MS);
      now += STEP_MS;
      await page.evaluate((at) => globalThis.__line.tick(at), now);
    }
  };
  return { page, run };
}

/** A picture of the line's place, past its edges. */
async function picture(page) {
  const box = await page.locator('[data-place=""]').boundingBox();
  return page.screenshot({
    clip: {
      x: Math.floor(box.x) - AROUND_PX,
      y: Math.floor(box.y) - AROUND_PX,
      width: Math.ceil(box.width) + 2 * AROUND_PX,
      height: Math.ceil(box.height) + 2 * AROUND_PX,
    },
  });
}

/** How far a picture's pixels are from those of `blank`, summed. */
const inkOf = (page, blank, shown) =>
  page.evaluate(
    async (pictures) => {
      const [empty, drawn] = await Promise.all(
        pictures.map(async (base64) => {
          const bytes = Uint8Array.from(atob(base64), (each) => each.charCodeAt(0));
          const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
          const surface = new OffscreenCanvas(image.width, image.height).getContext("2d");
          surface.drawImage(image, 0, 0);
          return surface.getImageData(0, 0, image.width, image.height).data;
        }),
      );
      return drawn.reduce((sum, value, at) => sum + Math.abs(value - empty[at]), 0);
    },
    [blank.toString("base64"), shown.toString("base64")],
  );

/** The line's place with nothing drawn in it, against which its ink is read. */
async function blankPicture(page) {
  const place = page.locator('[data-place=""]');
  await place.evaluate((element) => (element.style.visibility = "hidden"));
  const blank = await picture(page);
  await place.evaluate((element) => (element.style.visibility = ""));
  return blank;
}

/** The moments at which the words that cross thin out together. */
async function thinCrossings(browser, site, scheme) {
  const { page, run } = await openLine(browser, site, scheme, "no-preference");
  try {
    const show = (step) =>
      page.evaluate(([scene, at]) => globalThis.__line.show(scene, at), [CROSSING, step]);
    // The dot breathes on its own, so only the sentence is read.
    await page.addStyleTag({ content: "[data-tone] { visibility: hidden }" });
    await show(-1);
    await run(SETTLE_MS);
    const blank = await blankPicture(page);
    const ink = async () => inkOf(page, blank, await picture(page));
    const before = await ink();
    await show(0);
    await run(0);
    const crossing = [];
    let now = 0;
    for (const moment of MOMENTS_MS) {
      await run(moment - now);
      now = moment;
      crossing.push([moment, await ink()]);
    }
    await run(SETTLE_MS);
    const whole = Math.min(before, await ink());
    if (whole === 0) throw new Error(`${CROSSING} painted no words`);
    return crossing
      .filter(([, shown]) => shown / whole < LEAST_INK)
      .map(
        ([moment, shown]) =>
          `thin at ${moment}: the words that cross show ${(shown / whole).toFixed(2)} of a whole line, below ${LEAST_INK}`,
      );
  } finally {
    await page.close();
  }
}

/**
 * The rooms in which an ellipsis stands over a letter, or the edge cuts one. Whether an ellipsis is
 * drawn is read by drawing the sentence with none: the pictures differ only where it was. It may
 * stand only on words that stand still, which it shortens, so the sweep must be off. Reduced motion
 * stops the sweep itself and keeps the highlighted clause's box, so two pictures of one room are
 * the same to the byte.
 */
async function lostLetters(browser, site, scheme) {
  const { page, run } = await openLine(browser, site, scheme, "reduce");
  try {
    const rooms = (name, ...given) =>
      page.evaluate(([call, values]) => globalThis.__line.rooms[call](...values), [name, given]);
    const forms = await rooms("forms");
    const found = [];
    let shortened = 0;
    let moving = 0;
    for (let form = 0; form < forms; form += 1)
      for (let spare = SPARE_PX.from; spare >= SPARE_PX.to; spare -= SPARE_PX.step) {
        await rooms("show", form, spare);
        await run(STEP_MS);
        const drawn = await picture(page);
        await rooms("bare", true);
        const bare = await picture(page);
        await rooms("bare", false);
        const { cut, over, room, sweeps, text } = await rooms("read");
        const ellipsis = !drawn.equals(bare);
        if (sweeps) moving += 1;
        if (ellipsis && !sweeps) shortened += 1;
        if (ellipsis && sweeps)
          found.push(`covered at ${room.toFixed(2)} px: an ellipsis stands over "${text}"`);
        if (sweeps && cut)
          found.push(`cut at ${room.toFixed(2)} px: "${text}" runs ${over.toFixed(2)} px past it`);
      }
    // Rooms that showed only one kind of sentence proved nothing about the other.
    if (moving === 0) throw new Error("no room showed a highlighted clause");
    if (shortened === 0) throw new Error("no room showed an ellipsis on words that stand still");
    return found;
  } finally {
    await page.close();
  }
}

/** What a person would see wrong in the line's pictures, in one color scheme. */
export async function paintedFindings(browser, site, scheme) {
  const [thin, lost] = await Promise.all([
    thinCrossings(browser, site, scheme),
    lostLetters(browser, site, scheme),
  ]);
  return [...thin, ...lost];
}
