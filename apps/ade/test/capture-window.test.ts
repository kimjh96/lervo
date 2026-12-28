// `scripts/capture-window.mjs` opens a shell's window over the scripted core only when the shell
// keeps that window's page state apart from the user's window: an older shell measured in the
// user's own WebKit store (pli_bfbdb23e). The script finds the mark that `measure.rs` gives the
// page in the shell's bytes, so the two must name the same mark.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

const ade = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ade, "scripts/capture-window.mjs");
const directory = mkdtempSync(join(tmpdir(), "capture-window-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const capture = (...args: string[]) =>
  spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });

const markIn = (source: string, pattern: RegExp) => pattern.exec(source)?.[1];

describe("capture-window", () => {
  it("looks for the mark the shell gives a page it keeps apart", () => {
    const shell = markIn(
      readFileSync(join(ade, "src-tauri/src/measure.rs"), "utf8"),
      /const PRIVATE_STORE: &str = "([^"]+)";/u,
    );
    const script = markIn(readFileSync(SCRIPT, "utf8"), /const PRIVATE_STORE = "([^"]+)";/u);
    expect(shell).toBeDefined();
    expect(script).toBe(shell);
  });

  it("refuses a shell that would open the page in the user's own store", () => {
    const older = join(directory, "Lervo");
    writeFileSync(older, "a shell from before the separate store\n");
    const result = capture(
      "--theme",
      "light",
      "--out",
      join(directory, "frames"),
      "--shell",
      older,
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("predates captures kept apart from the user's window");
  });

  it("captures only in light or dark", () => {
    const result = capture("--theme", "sepia", "--out", join(directory, "frames"));
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--theme must be light or dark");
  });

  it("serves only the cores it names", () => {
    const frames = join(directory, "frames");
    const result = capture("--theme", "light", "--out", frames, "--core", "toString");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(
      "--core must be with-projects or without-projects or with-held-answer or refusing or with-team",
    );
  });
});
