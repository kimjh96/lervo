// Finds `gh` by absolute path for a resident a service manager started. launchd and systemd start
// it without a login shell, so its `PATH` often lacks the directory a package manager put `gh` in
// (on this Mac, `/opt/homebrew/bin`), and a bare `gh` would read as "no `gh`" (ADR-0695).
import { homedir } from "node:os";
import { delimiter, isAbsolute, resolve } from "node:path";

import { isExecutableFile } from "./service-tool-directories.js";

/** Where package managers install `gh` when the process `PATH` does not name the directory. */
export function ghDirectories(home: string): string[] {
  return [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/home/linuxbrew/.linuxbrew/bin",
    resolve(home, ".linuxbrew/bin"),
    resolve(home, ".local/bin"),
    resolve(home, "bin"),
  ];
}

/** The absolute path of `gh`: the process `PATH` first, then the usual install directories. */
export async function locateGh(
  options: {
    searchPath?: string | undefined;
    home?: string;
    isExecutable?: (path: string) => Promise<boolean>;
  } = {},
): Promise<string | null> {
  const isExecutable = options.isExecutable ?? isExecutableFile;
  const fromPath = (options.searchPath ?? process.env.PATH ?? "")
    .split(delimiter)
    .filter((entry) => isAbsolute(entry) && resolve(entry) === entry);
  for (const directory of new Set([...fromPath, ...ghDirectories(options.home ?? homedir())])) {
    const candidate = resolve(directory, "gh");
    if (await isExecutable(candidate)) return candidate;
  }
  return null;
}
