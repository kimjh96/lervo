// Each ADE check that names a file fails when the file is gone, so the design system's move
// (ADR-0742) cannot leave a check that stops checking without failing.
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error The control check is a plain build script without type declarations.
import { checkControls } from "../scripts/check-controls.mjs";
// @ts-expect-error The elevation check is a plain build script without type declarations.
import { checkElevation } from "../scripts/check-elevation.mjs";
// @ts-expect-error The focus check is a plain build script without type declarations.
import { checkFocus } from "../scripts/check-focus.mjs";
// @ts-expect-error The design value check is a plain build script without type declarations.
import { checkLiterals } from "../scripts/check-literals.mjs";
// @ts-expect-error The motion check is a plain build script without type declarations.
import { checkMotion } from "../scripts/check-motion.mjs";
// @ts-expect-error The settings check is a plain build script without type declarations.
import { checkSettings } from "../scripts/check-settings.mjs";
// @ts-expect-error The surface check is a plain build script without type declarations.
import { checkSurfaces } from "../scripts/check-surfaces.mjs";
// @ts-expect-error The truncation check is a plain build script without type declarations.
import { checkTruncation } from "../scripts/check-truncation.mjs";
import {
  CATALOG,
  INTERFACE_SOURCES,
  missingSource,
  REPOSITORY_ROOT,
  // @ts-expect-error The interface source list is a plain build script without type declarations.
} from "../scripts/interface-sources.mjs";
// @ts-expect-error The token file reader is a plain build script without type declarations.
import { readTokens, readTokensSync, TOKEN_FILE } from "../scripts/token-file.mjs";

const gone = (file: string, check: string) =>
  `${file}: named by the ${check} check but missing; move the check with it`;

/** A repository root with empty interface sources and catalog, where every file a check names is gone. */
async function emptyRoot() {
  const root = await mkdtemp(join(tmpdir(), "named-files-"));
  for (const directory of [...(INTERFACE_SOURCES as string[]), CATALOG as string])
    await mkdir(join(root, directory), { recursive: true });
  return root;
}

describe("a file an ADE check names", () => {
  it("reads the token file through the design token package", () => {
    expect(TOKEN_FILE).toBe("packages/design-tokens/tokens.json");
  });

  it("fails the control check when a control it lets pass is gone", async () => {
    expect(await checkControls(await emptyRoot())).toEqual([
      gone("packages/ui/src/AttachmentTray/AttachmentTray.module.css", "control"),
      gone("packages/ui/src/FileChip/FileChip.module.css", "control"),
      gone("packages/ui/src/SegmentedControl/SegmentedControl.module.css", "control"),
      gone("packages/ui/src/TextButton/TextButton.module.css", "control"),
    ]);
  });

  it("fails the focus check when a region or input card it names is gone", async () => {
    expect(await checkFocus(await emptyRoot())).toEqual([
      gone("apps/ade/src/features/workspaces/view/WorkspaceList.module.css", "focus"),
      gone("packages/ui/src/PopoverMenu/PopoverMenu.module.css", "focus"),
      gone("packages/ui/src/InputCard/InputCard.module.css", "focus"),
    ]);
  });

  it("fails the elevation check when a stylesheet it names is gone", async () => {
    expect(await checkElevation(await emptyRoot())).toEqual([
      gone("packages/ui/src/Sheet/Sheet.module.css", "elevation"),
      gone("packages/ui/src/ImageViewer/ImageViewer.module.css", "elevation"),
      gone("packages/ui/src/card-glass/card-glass.module.css", "elevation"),
      gone("packages/ui/src/InputCard/InputCard.module.css", "elevation"),
      gone("packages/ui/src/FloatingCard/FloatingCard.module.css", "elevation"),
      gone("packages/ui/src/Overlay/Overlay.module.css", "elevation"),
      gone("apps/ade/src/app/launch.css", "elevation"),
    ]);
  });

  it("fails the surface check when a stylesheet it names is gone", async () => {
    expect(await checkSurfaces(await emptyRoot())).toEqual([
      gone("apps/ade/src/app/launch.css", "surface"),
      gone("apps/ade/src/features/conversation/view/QuestionCard.module.css", "surface"),
    ]);
  });

  it("fails every check that walks the interface when a source directory is gone", async () => {
    for (const directory of [...(INTERFACE_SOURCES as string[]), CATALOG as string]) {
      const root = await mkdtemp(join(tmpdir(), "named-files-"));
      for (const other of [...(INTERFACE_SOURCES as string[]), CATALOG as string])
        if (other !== directory) await mkdir(join(root, other), { recursive: true });
      await mkdir(join(root, "packages/design-tokens"), { recursive: true });
      const tokens = await readFile(join(REPOSITORY_ROOT, TOKEN_FILE as string), "utf8");
      await writeFile(join(root, TOKEN_FILE as string), tokens);
      const checks =
        directory === CATALOG
          ? [checkLiterals]
          : [
              checkControls,
              checkElevation,
              checkFocus,
              checkLiterals,
              checkMotion,
              checkSettings,
              checkSurfaces,
              checkTruncation,
            ];
      for (const check of checks)
        await expect(check(root), `${check.name} without ${directory}`).rejects.toThrow(
          missingSource(directory),
        );
    }
  });

  it("fails the design value and settings checks when the token file is gone", async () => {
    const root = await emptyRoot();
    await expect(checkLiterals(root)).rejects.toThrow(gone(TOKEN_FILE, "design value"));
    await expect(checkSettings(root)).rejects.toThrow(gone(TOKEN_FILE, "settings"));
  });

  it("fails the views check and the motion rules as they load when the token file is gone", async () => {
    const root = await emptyRoot();
    expect(() => readTokensSync(root, "views")).toThrow(gone(TOKEN_FILE, "views"));
    expect(() => readTokensSync(root, "motion rules")).toThrow(gone(TOKEN_FILE, "motion rules"));
    await expect(readTokens(root, "views")).rejects.toThrow(gone(TOKEN_FILE, "views"));
  });

  it("is read through the token file module by every script that reads the tokens", async () => {
    const scripts = join(REPOSITORY_ROOT, "apps/ade/scripts");
    const readers = [];
    for (const name of await readdir(scripts))
      if (name !== "token-file.mjs" && /\.mjs$/u.test(name))
        if (/tokens\.json|["'`/]src\/design\//u.test(await readFile(join(scripts, name), "utf8")))
          readers.push(name);
    expect(readers).toEqual([]);
  });
});
