// Runs a program that may be missing a part, and so may do anything, where it can change nothing but
// one folder (ADR-1090). The system enforces it for the program and everything it starts, so no
// command, file, or way around is named here.
import { execFile as execFileCallback } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const execFile = promisify(execFileCallback);
const SANDBOX = "/usr/bin/sandbox-exec";
const SHELL = "/bin/sh";

/**
 * Reads stay open. A write reaches only the folder, which itself stays; a signal reaches only what
 * runs in here; a connection reaches only this computer's own ports and the folder's sockets. Other
 * programs' services cannot be asked to act instead, except the two that only answer: where a user's
 * folders are, without which Apple's `git` prints errors, and what the user is called.
 */
const PROFILE = `(version 1)
(allow default)
(deny signal)
(allow signal (target same-sandbox))
(deny file-write*)
(allow file-write* (subpath (param "FOLDER")) (literal "/dev/null"))
(deny file-write-unlink (literal (param "FOLDER")))
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*"))
(allow network-outbound (remote unix-socket (subpath (param "FOLDER"))))
(deny mach-lookup)
(allow mach-lookup
  (global-name "com.apple.bsd.dirhelper")
  (global-name "com.apple.system.opendirectoryd.libinfo"))`;

/** Succeeds only where a write to the first path works and one to the second does not. */
const PROBE = 'echo > "$1" && ! { echo > "$2"; } 2>/dev/null';

/**
 * How to start a program so that it writes only in `folder`: `launch` gives the command line, and
 * the program's temporary and home directories are in the folder. It refuses where the system does
 * not hold a program to that, after trying it with a write to `outside`, a path that does not exist.
 */
export async function confinedTo({ folder, outside, sandbox = SANDBOX }) {
  const home = join(folder, "home");
  await mkdir(home, { recursive: true });
  const launch = (file, args) => ({
    file: sandbox,
    args: ["-D", `FOLDER=${folder}`, "-p", PROFILE, file, ...args],
    env: { ...process.env, TMPDIR: folder, HOME: home },
  });
  const probe = launch(SHELL, ["-c", PROBE, "probe", join(folder, "probe"), outside]);
  try {
    await execFile(probe.file, probe.args, { env: probe.env });
  } catch (cause) {
    throw new Error(
      `untried_parts_not_confined: this system could not keep a trial from changing other files or programs, so nothing was tried. ${cause.message}`,
      { cause },
    );
  }
  return launch;
}
