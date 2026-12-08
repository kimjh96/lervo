// The catalog's entries for the small windows that hold a short form over Lervo, and for the one
// overlay motion they share with the image viewer and the menu.
import type { Entry } from "./entries";
import { ImageViewerDemo, PopoverMenuDemo, SheetDemo } from "./demos";

export const sheetEntries: readonly Entry[] = [
  {
    module: "Sheet",
    name: "Sheet",
    purpose: "A small glass window over Lervo with a heading, labeled fields, and its actions.",
    use: ["A short form the person fills in once, such as hiring an agent or a new project"],
    avoid: [
      "A choice a menu offers",
      "Anything the person reads while working, which belongs in a view",
    ],
    variants: [{ name: "Hire an Agent", render: () => <SheetDemo /> }],
  },
  {
    module: "Overlay",
    name: "Overlay",
    purpose:
      "The one opening and closing every overlay shares: a dialog's layer blurs the window under a veil, glass rises from its scale with its tint and blur, and opening plays the closing backwards over enter.",
    use: [
      "A new overlay inside @lervo/ui, which takes its layer, glass, and backdrop from here",
      "Checking that the sheet, the image viewer, and the menu still open and close alike",
    ],
    avoid: [
      "An overlay that animates its own opening or keeps its own copy of the blur",
      "Fading glass by its opacity, which drops its backdrop blur in WebKit",
    ],
    // Overlay holds no component a feature places by itself; each variant opens one that uses it.
    variants: [
      { name: "Dialog layer: a sheet", render: () => <SheetDemo /> },
      { name: "Image layer: the viewer", render: () => <ImageViewerDemo /> },
      { name: "Glass without a layer: a menu", render: () => <PopoverMenuDemo /> },
    ],
  },
];
