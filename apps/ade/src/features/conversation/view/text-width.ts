import type { Face, TextWidth } from "./wrapped-lines";

/** Each face by the design tokens that draw it. */
const FACES: Readonly<Record<Face, { weight: string; size: string; family: string }>> = {
  body: {
    weight: "--type-body-weight",
    size: "--type-body-size",
    family: "--font-family-interface",
  },
  // The browser's own weight for `strong`, which the style sheets leave as it is.
  strong: { weight: "bold", size: "--type-body-size", family: "--font-family-interface" },
  heading: {
    weight: "--font-weight-medium",
    size: "--type-body-size",
    family: "--font-family-interface",
  },
  title: {
    weight: "--font-weight-semibold",
    size: "--type-body-size",
    family: "--font-family-interface",
  },
  code: { weight: "--type-body-weight", size: "--type-meta-size", family: "--font-family-mono" },
  cell: {
    weight: "--type-body-weight",
    size: "--type-meta-size",
    family: "--font-family-interface",
  },
  cellHead: {
    weight: "--font-weight-medium",
    size: "--type-meta-size",
    family: "--font-family-interface",
  },
};

/** How many widths are kept. A conversation repeats most of its words. */
const KEPT_WIDTHS = 20_000;

/** Measures text as the page draws it, without laying anything out, and keeps what it measured. */
export function pageTextWidth(): TextWidth {
  const context = document.createElement("canvas").getContext("2d");
  const fonts = new Map<Face, string>();
  const widths = new Map<string, number>();
  let drawing: Face | undefined;
  return (text, face) => {
    const key = `${face} ${text}`;
    const kept = widths.get(key);
    if (kept !== undefined) return kept;
    // A page that draws nothing, as a unit test's, has no width to tell.
    if (context === null) return 0;
    if (drawing !== face) {
      const font = fonts.get(face) ?? fontOf(face);
      fonts.set(face, font);
      context.font = font;
      drawing = face;
    }
    const { width } = context.measureText(text);
    if (widths.size >= KEPT_WIDTHS) widths.clear();
    widths.set(key, width);
    return width;
  };
}

function fontOf(face: Face): string {
  const tokens = getComputedStyle(document.documentElement);
  const value = (name: string) =>
    name.startsWith("--") ? tokens.getPropertyValue(name).trim() : name;
  const { weight, size, family } = FACES[face];
  return `${value(weight)} ${value(size)} ${value(family)}`;
}
