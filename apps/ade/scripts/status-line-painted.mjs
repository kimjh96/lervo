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
/**
 * The sentences that follow each other, and the page width each is given at: what a person reads
 * stays as it was until the new sentence shows, but for a room that changes under it.
 */
const FOLLOWS = [
  { name: "cut, then one that fits", from: ["long", "short"], to: ["short", "short"], cut: true },
  { name: "whole, then one cut", from: ["short", "short"], to: ["long", "short"], cut: false },
  {
    name: "whole, then a narrower room",
    from: ["long", "both"],
    to: ["short", "short"],
    cut: true,
  },
];
/** When the old sentence is read after the records change: it stays for `dwell`, 800 ms. */
const HELD_MS = [0, 16, 400, 720];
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
    await page.addStyleTag({ content: "[data-strength] { visibility: hidden }" });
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

/** What the line shows now, and whether an ellipsis is drawn: drawing it with none tells. */
async function seenIn(page) {
  const rooms = (name, given) =>
    page.evaluate(([call, value]) => globalThis.__line.rooms[call](value), [name, given]);
  const drawn = await picture(page);
  await rooms("bare", true);
  const bare = await picture(page);
  await rooms("bare", false);
  return { ...(await rooms("read")), ellipsis: !drawn.equals(bare) };
}

/**
 * The sentences whose ellipsis or sweep changes before their words do. The words stay for a while
 * after the records change, so what is measured for the new ones says nothing about them.
 */
async function changedEarly(browser, site, scheme) {
  const { page, run } = await openLine(browser, site, scheme, "reduce");
  try {
    const widths = await page.evaluate(() => globalThis.__line.rooms.widths());
    const say = ([which, room]) =>
      page.evaluate(
        ([words, width]) => globalThis.__line.rooms.say(words, width),
        [which, widths[room]],
      );
    const found = [];
    for (const { name, from, to, cut } of FOLLOWS) {
      await page.evaluate(() => globalThis.__line.clear());
      await run(SETTLE_MS);
      await say(from);
      // Read again and again from the moment it shows, the old sentence has its whole stay ahead.
      const { text } = await seenIn(page);
      await say(to);
      let now = 0;
      for (const moment of HELD_MS) {
        await run(moment - now);
        now = moment;
        const seen = await seenIn(page);
        if (seen.text !== text) throw new Error(`${name}: "${text}" left at ${moment} ms`);
        if (seen.ellipsis !== cut || seen.sweeps === cut)
          found.push(
            `early at ${moment} ms (${name}): "${text}" ${seen.ellipsis ? "has" : "lacks"} its ellipsis and ${seen.sweeps ? "sweeps" : "stands still"}`,
          );
      }
      await run(SETTLE_MS);
      if ((await seenIn(page)).text === text) throw new Error(`${name}: "${text}" never left`);
    }
    return found;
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
        const { cut, ellipsis, over, room, sweeps, text } = await seenIn(page);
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
  const findings = await Promise.all(
    [thinCrossings, lostLetters, changedEarly].map((read) => read(browser, site, scheme)),
  );
  return findings.flat();
}
