// Each ADE check that names a file fails when the file is gone, so the design system's move
// (ADR-0742) cannot leave a check that stops checking without failing.
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error The token build is a plain build script without type declarations.
import { buildTokens } from "../scripts/build-tokens.mjs";
// @ts-expect-error The control check is a plain build script without type declarations.
import { checkControls } from "../scripts/check-controls.mjs";
// @ts-expect-error The elevation check is a plain build script without type declarations.
import { checkElevation } from "../scripts/check-elevation.mjs";
// @ts-expect-error The focus check is a plain build script without type declarations.
import { checkFocus } from "../scripts/check-focus.mjs";
// @ts-expect-error The design value check is a plain build script without type declarations.
import { checkLiterals } from "../scripts/check-literals.mjs";
// @ts-expect-error The settings check is a plain build script without type declarations.
import { checkSettings } from "../scripts/check-settings.mjs";
// @ts-expect-error The surface check is a plain build script without type declarations.
import { checkSurfaces } from "../scripts/check-surfaces.mjs";
// @ts-expect-error The named-file helper is a plain build script without type declarations.
import { missingFiles } from "../scripts/named-files.mjs";
import {
  ADE_ROOT,
  readTokens,
  readTokensSync,
  TOKEN_FILE,
  TOKEN_OUTPUTS,
  // @ts-expect-error The token file reader is a plain build script without type declarations.
} from "../scripts/token-file.mjs";

const gone = (file: string, check: string) =>
  `${file}: named by the ${check} check but missing; move the check with it`;

/** An ADE root with an empty `src/`, where every file a check names is gone. */
async function emptyRoot() {
  const root = await mkdtemp(join(tmpdir(), "named-files-"));
  await mkdir(join(root, "src"));
  await mkdir(join(root, "catalog"));
  return root;
}

describe("a file an ADE check names", () => {
  it("is found for every check in the ADE as it stands", async () => {
    const named = [TOKEN_FILE, ...Object.values(TOKEN_OUTPUTS)];
    expect(await missingFiles(ADE_ROOT, named, "token build")).toEqual([]);
  });

  it("fails the control check when a control it lets pass is gone", async () => {
    expect(await checkControls(await emptyRoot())).toEqual([
      gone("src/features/conversation/view/renderers.module.css", "control"),
      gone("src/ui/AttachmentTray.module.css", "control"),
      gone("src/ui/FileChip.module.css", "control"),
      gone("src/ui/SegmentedControl.module.css", "control"),
    ]);
  });

  it("fails the focus check when a region or input card it names is gone", async () => {
    expect(await checkFocus(await emptyRoot())).toEqual([
      gone("src/features/workspaces/view/WorkspaceList.module.css", "focus"),
      gone("src/ui/PopoverMenu.module.css", "focus"),
      gone("src/ui/InputCard.module.css", "focus"),
    ]);
  });

  it("fails the elevation check when a stylesheet it names is gone", async () => {
    expect(await checkElevation(await emptyRoot())).toEqual([
      gone("src/ui/Sheet.module.css", "elevation"),
      gone("src/ui/ImageViewer.module.css", "elevation"),
      gone("src/ui/InputCard.module.css", "elevation"),
      gone("src/ui/FloatingCard.module.css", "elevation"),
      gone("src/app/launch.css", "elevation"),
    ]);
  });

  it("fails the surface check when the shared directory it names is gone", async () => {
    expect(await checkSurfaces(await emptyRoot())).toContain(gone("src/ui/", "surface"));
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

  it("fails the token build when the token file or an output it writes is gone", async () => {
    const root = await emptyRoot();
    await expect(buildTokens(root)).rejects.toThrow(gone(TOKEN_FILE, "token build"));
    await mkdir(dirname(join(root, TOKEN_FILE)), { recursive: true });
    await writeFile(join(root, TOKEN_FILE), await readFile(join(ADE_ROOT, TOKEN_FILE), "utf8"));
    await expect(buildTokens(root)).rejects.toThrow(gone(TOKEN_OUTPUTS.css, "token build"));
  });

  it("is read through the token file module by every script that reads the tokens", async () => {
    const scripts = join(ADE_ROOT, "scripts");
    const readers = [];
    for (const name of await readdir(scripts))
      if (name !== "token-file.mjs" && /\.mjs$/u.test(name))
        if (/["'`/]src\/design\//u.test(await readFile(join(scripts, name), "utf8")))
          readers.push(name);
    expect(readers).toEqual([]);
  });
});
