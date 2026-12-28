// The accessibility pass's contrast check (ADE design system, "Governance"): every text's
// contrast as WebKit drew it, from the pixels of its own words, in each section of the catalog.
/* global document, getComputedStyle, Image -- handed to the page */

/**
 * Every text of a section and its box, and how many it skips and why: a disabled control, which
 * WCAG exempts; a text below full opacity, which only a fade or a dimmed control draws; a text in
 * the fade at an edge that hides more (`--scroll-edge-top` and its like at the other three), which
 * dims a list's rows or a wide block's words on purpose; a text under another mask, such as a folded message's last line; and a hidden
 * one. A row of a scrolling list outside its fades is measured. A text node of marks alone, such as the
 * period after a link, is measured only when its element has no words to measure: its few pixels
 * never reach their full color, and the element's words take the same color (`marks`).
 */
const textsOf = (section) =>
  section.evaluate((root) => {
    const origin = root.getBoundingClientRect();
    const texts = [];
    const skipped = { disabled: 0, faint: 0, faded: 0, masked: 0, hidden: 0, marks: 0 };
    const EDGES = ["top", "bottom", "left", "right"];
    const HIDDEN = { top: "above", bottom: "below", left: "left", right: "right" };
    const hides = (list, side) => list.hasAttribute(`data-hidden-${HIDDEN[side]}`);
    /** Whether a box crosses the fade a scrolling region draws at an edge that hides more. */
    const inFade = (list, box) => {
      const style = getComputedStyle(list);
      const edge = list.getBoundingClientRect();
      return EDGES.some((side) => {
        const fade = Number.parseFloat(style.getPropertyValue(`--scroll-edge-${side}`)) || 0;
        if (!hides(list, side)) return false;
        return side === "top" || side === "left"
          ? box[side] < edge[side] + fade
          : box[side] > edge[side] - fade;
      });
    };
    for (const element of root.querySelectorAll("*")) {
      const own = [...element.childNodes].filter(
        (node) => node.nodeType === 3 && node.textContent.trim() !== "",
      );
      if (own.length === 0 || element.closest("svg")) continue;
      if (element.closest(":disabled, [aria-disabled='true']")) {
        skipped.disabled += 1;
        continue;
      }
      // Each text node's own lines, so nothing drawn between two of them, such as an icon or a
      // code chip's fill, is taken for the words' ink (Orin on #1130).
      const lines = own.flatMap((node) => {
        // The words alone: a node's spaces reach the element drawn beside it.
        const text = node.textContent;
        const range = document.createRange();
        range.setStart(node, text.length - text.trimStart().length);
        range.setEnd(node, text.trimEnd().length);
        return [...range.getClientRects()]
          .filter((rect) => rect.width >= 1 && rect.height >= 1)
          .map((rect) => ({ rect, words: node.textContent.trim() }));
      });
      const style = getComputedStyle(element);
      if (lines.length === 0 || style.visibility !== "visible") {
        skipped.hidden += 1;
        continue;
      }
      const box = {
        top: Math.min(...lines.map((line) => line.rect.top)),
        bottom: Math.max(...lines.map((line) => line.rect.bottom)),
        left: Math.min(...lines.map((line) => line.rect.left)),
        right: Math.max(...lines.map((line) => line.rect.right)),
      };
      let opacity = 1;
      let reason = null;
      for (let up = element; up !== null && up !== root.parentElement; up = up.parentElement) {
        const look = getComputedStyle(up);
        opacity *= Number(look.opacity);
        if (look.maskImage === "none" && look.webkitMaskImage === "none") continue;
        const scrolls = EDGES.some((side) => hides(up, side));
        const edges = look.getPropertyValue("--scroll-edge-top") !== "";
        if (scrolls || edges) {
          if (inFade(up, box)) reason ??= "faded";
        } else reason ??= "masked";
      }
      if (opacity < 0.99) reason ??= "faint";
      if (reason !== null) {
        skipped[reason] += 1;
        continue;
      }
      const size = Number.parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      // Rounded inward, so a box never takes in a column of what is drawn beside the words.
      const worded = lines.filter((line) => /[\p{L}\p{N}]/u.test(line.words));
      const measuredLines = worded.length > 0 ? worded : lines;
      skipped.marks += lines.length - measuredLines.length;
      for (const { rect, words } of measuredLines) {
        const x = Math.ceil(rect.left - origin.left);
        const y = Math.ceil(rect.top - origin.top);
        texts.push({
          words: words.slice(0, 40),
          large,
          x,
          y,
          width: Math.floor(rect.right - origin.left) - x,
          height: Math.floor(rect.bottom - origin.top) - y,
        });
      }
    }
    return { texts, skipped };
  });

/**
 * The contrast of each text as WebKit drew it: the background is the most common color in the
 * text's own box, and the text the drawn color farthest from it, so anti-aliased edges never lower
 * the ratio.
 */
const renderedRatios = (page, png, texts) =>
  page.evaluate(
    async ([source, boxes]) => {
      const image = new Image();
      image.src = `data:image/png;base64,${source}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(image, 0, 0);
      const channel = (value) => {
        const c = value / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      };
      const luminance = (r, g, b) =>
        0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
      return boxes.map((box) => {
        // The text's own box: a wider one could take in an edge or an icon darker than the words.
        const x = Math.max(0, box.x);
        const y = Math.max(0, box.y);
        const width = Math.min(canvas.width - x, box.width);
        const height = Math.min(canvas.height - y, box.height);
        if (width < 1 || height < 1) return { ...box, ratio: null };
        const { data } = context.getImageData(x, y, width, height);
        const counts = new Map();
        for (let index = 0; index < data.length; index += 4) {
          const key = (data[index] << 16) | (data[index + 1] << 8) | data[index + 2];
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        const background = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
        const back = luminance(background >> 16, (background >> 8) & 255, background & 255);
        let ratio = 1;
        for (const key of counts.keys()) {
          const ink = luminance(key >> 16, (key >> 8) & 255, key & 255);
          ratio = Math.max(ratio, (Math.max(ink, back) + 0.05) / (Math.min(ink, back) + 0.05));
        }
        return { ...box, ratio };
      });
    },
    [png.toString("base64"), texts],
  );

/** How many texts the contrast check measured in both modes, and how many it skipped, by why. */
export const measured = {
  texts: 0,
  skipped: { disabled: 0, faint: 0, faded: 0, masked: 0, hidden: 0, marks: 0 },
};

/**
 * Proves the contrast check sees its own failure: grey words on white, 2.8:1, around a black
 * chip. A box over both words took the chip's black for their ink and passed them (Orin on #1130).
 */
export async function contrastSelfCheck(page) {
  await page.evaluate(() => {
    const section = document.createElement("section");
    section.id = "contrast-self-check";
    section.style.cssText = "background:#fff;color:#999;padding:8px;font:14px sans-serif";
    const chip = '<span style="background:#000;color:#000;padding:0 4px">chip</span>';
    section.innerHTML = `<p style="margin:0">Pale words ${chip} beside it</p>`;
    document.body.prepend(section);
  });
  const section = page.locator("#contrast-self-check");
  const { texts } = await textsOf(section);
  const ratios = await renderedRatios(page, await section.screenshot(), texts);
  await page.evaluate(() => document.querySelector("#contrast-self-check")?.remove());
  const pale = ratios.filter((text) => text.words !== "chip");
  if (pale.length === 0 || pale.some((text) => text.ratio === null || text.ratio >= 4.5))
    throw new Error(
      `The contrast check passed pale words beside a dark chip: ${JSON.stringify(pale)}`,
    );
}

/** Every text under 4.5:1, or 3:1 for large text, as rendered in each section. */
export async function contrastFailures(page) {
  const failures = [];
  for (const section of await page.locator("section").all()) {
    const { texts, skipped } = await textsOf(section);
    measured.texts += texts.length;
    for (const [reason, count] of Object.entries(skipped)) measured.skipped[reason] += count;
    if (texts.length === 0) continue;
    const name = await section.getAttribute("id");
    const png = await section.screenshot({ animations: "disabled" });
    for (const text of await renderedRatios(page, png, texts)) {
      const minimum = text.large ? 3 : 4.5;
      if (text.ratio !== null && text.ratio < minimum)
        failures.push(
          `contrast ${name}: "${text.words}" ${text.ratio.toFixed(2)}:1 < ${minimum}:1`,
        );
    }
  }
  return failures;
}
