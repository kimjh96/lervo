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

import { requireOwnStorage } from "../scripts/opened-shell.mjs";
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
  function bundle(name: string, list: string) {
    const contents = join(folder, `${name}.app`, "Contents");
    mkdirSync(join(contents, "MacOS"), { recursive: true });
    writeFileSync(join(contents, "Info.plist"), list);
    const program = join(contents, "MacOS", "Lervo");
    writeFileSync(program, "");
    return program;
  }
  const naming = (id: string) =>
    `<plist><dict>\n\t<key>CFBundleIdentifier</key>\n\t<string>${id}</string>\n</dict></plist>`;

  it("is refused for a copy that carries the installed app's identifier, measured or not", () => {
    const copy = bundle("Copy", naming(identifier));
    const link = join(folder, "link");
    symlinkSync(copy, link);

    expect(() => environment({}, copy)).toThrow("ade_shell_shares_identifier");
    expect(() => environment(measured, copy)).toThrow("ade_shell_shares_identifier");
    expect(() => environment({}, link)).toThrow("ade_shell_shares_identifier");
    expect(() => environment({}, copy)).toThrow("Give the copy an identifier of its own");
  });

  it("is given to a copy with an identifier of its own and to a program outside a bundle", () => {
    const copy = bundle("Own", naming(`${identifier}.kept`));
    const bare = join(folder, "Lervo");
    writeFileSync(bare, "");

    expect(environment(measured, copy)).toMatchObject(measured);
    expect(environment(measured, bare)).toMatchObject(measured);
  });

  it("lets the installed app open for a measured window only", () => {
    const installed = bundle("Installed", naming(identifier));

    expect(() => requireOwnStorage(installed, measured, installed)).not.toThrow();
    expect(() => requireOwnStorage(installed, {}, installed)).toThrow(
      "ade_shell_installed_unmeasured",
    );
  });

  it("is refused while the identifier cannot be read or no program is named", () => {
    const unread = bundle("Binary", "bplist00");

    expect(() => environment(measured, unread)).toThrow("ade_shell_identifier_unread");
    expect(() => environment(measured, undefined as never)).toThrow("ade_shell_unnamed");
  });
});

describe("the scripted core of a script that fails", () => {
  it("ends with the script, and its state directory goes", () => {
    const folder = mkdtempSync(join(tmpdir(), "lervo-failing-"));
    try {
      const core = join(folder, "core");
      const told = join(folder, "told");
      writeFileSync(core, `#!/bin/sh\necho "$$ $2" > "${told}"\n: > "$2/x.sock"\nexec sleep 30\n`, {
        mode: 0o755,
      });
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
      expect(spawnSync("ps", ["-p", pid ?? ""]).status).toBe(1);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
