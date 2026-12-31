import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { PRIVATE_STORE } from "../scripts/opened-shell.mjs";
import { environment } from "../scripts/scripted-core.mjs";

describe("the environment of a shell the harness opens", () => {
  let folder = "";
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "lervo-inserted-"));
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  const inserting = (...libraries: string[]) =>
    environment({ DYLD_INSERT_LIBRARIES: libraries.join(":") }, process.execPath);

  it("is refused while a library to insert is no file, so no shell ends at its start", () => {
    const there = join(folder, "drive.dylib");
    const missing = join(folder, "moved", "drive.dylib");
    const directory = join(folder, "folder.dylib");
    writeFileSync(there, "");
    mkdirSync(directory);

    expect(() => inserting(missing)).toThrow(missing);
    expect(() => inserting(there, missing)).toThrow(missing);
    expect(() => inserting(directory)).toThrow(directory);
    expect(inserting(there).DYLD_INSERT_LIBRARIES).toBe(there);
    expect(inserting(there, there).DYLD_INSERT_LIBRARIES).toBe(`${there}:${there}`);
  });

  it("asks for no library when none is inserted", () => {
    const asked = environment({ LERVO_SESSION_HOST_DIR: folder }, process.execPath);
    expect(asked.LERVO_SESSION_HOST_DIR).toBe(folder);
  });
});

describe("the storage of a shell the harness opens (pli_c340e86b)", () => {
  const measured = { LERVO_ADE_MEASURE: "start-light" };
  const { identifier } = JSON.parse(
    readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"),
  ) as { identifier: string };
  let folder = "";
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "lervo-shells-"));
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  /** An app's bundle in the folder, and the path of its program. */
  function bundle(folderName: string, list: string, bytes = PRIVATE_STORE) {
    const contents = join(folder, folderName, "Contents");
    mkdirSync(join(contents, "MacOS"), { recursive: true });
    writeFileSync(join(contents, "Info.plist"), list);
    const program = join(contents, "MacOS", "Lervo");
    writeFileSync(program, bytes);
    return program;
  }
  const line = (id: string) => `<key>CFBundleIdentifier</key>\n\t<string>${id}</string>`;
  const listing = (...lines: string[]) => `<plist><dict>\n\t${lines.join("\n\t")}\n</dict></plist>`;

  it("is refused for whatever carries the installed app's identifier, by any folder's name", () => {
    // The second is the name an install gives the app it replaced (`install-steps.mjs`).
    for (const name of ["Copy.app", "replaced-Lervo.app-2026-12-31T07-00-00", "Lervo-kept"]) {
      const copy = bundle(name, listing(line(identifier)));
      expect(() => environment({}, copy), name).toThrow("ade_shell_shares_storage");
      expect(() => environment({}, copy)).toThrow("Open a copy with an identifier of its own");
    }
    const capitals = bundle("Capitals.app", listing(line(identifier.toUpperCase())));
    expect(() => environment({}, capitals)).toThrow("ade_shell_shares_storage");
    const link = join(folder, "link");
    symlinkSync(join(folder, "Copy.app/Contents/MacOS/Lervo"), link);
    expect(() => environment({}, link)).toThrow("ade_shell_shares_storage");
  });

  it("is in memory for a measured window, unless the shell is older than that", () => {
    const shell = bundle("Lervo.app", listing(line(identifier)));
    const older = bundle("Older.app", listing(line(identifier)), "a shell from before");

    expect(environment(measured, shell)).toMatchObject(measured);
    expect(() => environment(measured, older)).toThrow("ade_shell_shares_storage");
  });

  it("is its own for a copy with another identifier and for a program outside a bundle", () => {
    const copy = bundle("Own.app", listing(line(`${identifier}.kept`)));
    const bare = join(folder, "Lervo");
    writeFileSync(bare, "");

    expect(environment({ LERVO_SESSION_HOST_DIR: folder }, copy).LERVO_SESSION_HOST_DIR).toBe(
      folder,
    );
    expect(environment({ LERVO_SESSION_HOST_DIR: folder }, bare).LERVO_SESSION_HOST_DIR).toBe(
      folder,
    );
  });

  it("is refused while the identifier cannot be read for sure or no program is named", () => {
    const other = line("dev.other");
    for (const [name, list] of [
      ["binary", "bplist00"],
      ["a line left in a comment", listing(`<!-- ${other} -->`, line(identifier))],
      ["an inner list first", listing(`<key>Inner</key><dict>${other}</dict>`, line(identifier))],
      ["a letter by its number", listing(line(identifier.replace(".", "&#46;")))],
    ] as const) {
      const unread = bundle(`${name}.app`, list);
      expect(() => environment({}, unread), name).toThrow("ade_shell_identifier_unread");
    }
    expect(() => environment({}, undefined as never)).toThrow("ade_shell_unnamed");
  });
});

/** The most a killed core may take to leave the process list; one left running sleeps far longer. */
const LEAVES_WITHIN_MS = 5_000;
/** How long the scene's core runs when nothing ends it. */
const LEFT_RUNNING_S = 30;
/** The most the whole scene may take: the script's start on a busy Mac, then the wait above. */
const SCENE_MS = 20_000;

describe("the scripted core of a script that fails", () => {
  it("ends with the script, and its state directory goes", { timeout: SCENE_MS }, async () => {
    const folder = mkdtempSync(join(tmpdir(), "lervo-failing-"));
    try {
      const core = join(folder, "core");
      const told = join(folder, "told");
      writeFileSync(
        core,
        `#!/bin/sh\necho "$$ $2" > "${told}"\n: > "$2/x.sock"\nexec sleep ${LEFT_RUNNING_S}\n`,
        {
          mode: 0o755,
        },
      );
      const script = `
        const { serveScriptedCore } = await import(process.argv[1]);
        await serveScriptedCore(process.argv[2]);
        throw new Error("the script fails");`;
      const starter = new URL("../scripts/scripted-core.mjs", import.meta.url).href;
      const ran = spawnSync(
        process.execPath,
        ["--input-type=module", "-e", script, starter, core],
        {
          encoding: "utf8",
        },
      );
      expect(ran.stderr).toContain("the script fails");

      const [pid, state] = readFileSync(told, "utf8").trim().split(" ");
      expect(existsSync(state ?? "")).toBe(false);
      // A killed process stays in the list while the system takes it apart, longer on a busy Mac, so
      // the first look can still find it.
      const listed = () => spawnSync("ps", ["-p", pid ?? ""]).status;
      await expect
        .poll(listed, { timeout: LEAVES_WITHIN_MS, message: "the core still runs" })
        .toBe(1);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
