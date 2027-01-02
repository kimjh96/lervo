"use strict";

const {
  accessSync,
  closeSync,
  constants,
  openSync,
  readSync,
  realpathSync,
  statSync,
} = require("node:fs");
const { basename, resolve } = require("node:path");

const { allocate, SafeSet } = require("./ci-test-input-intrinsics.cjs");

/**
 * Says whether a started program is this process's own Node (ADR-1229), which then loads the
 * recorder it is given. The program is found as the operating system finds it: a name on the
 * `PATH` the child gets, a path from the child's directory, and a script by its first line. Only
 * captured filesystem functions are used, so asking is no observation.
 */

/** Linux reads this much of a script's first line; macOS reads 512 bytes. */
const firstLineBytes = 256;

function isExecutable(path) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** The file that a command names, or `null`. */
function executable(command, { directory, path }) {
  if (command.includes("/")) {
    const file = resolve(directory, command);
    return isExecutable(file) ? file : null;
  }
  // Without a `PATH` the system has a default of its own, which is not guessed here.
  if (typeof path !== "string") return null;
  for (const folder of path.split(":")) {
    const file = resolve(directory, folder, command);
    if (isExecutable(file)) return file;
  }
  return null;
}

function firstLine(file) {
  const descriptor = openSync(file, "r");
  try {
    const bytes = allocate(firstLineBytes);
    const text = bytes.latin1Slice(0, readSync(descriptor, bytes, 0, firstLineBytes, 0));
    const end = text.indexOf("\n");
    return end < 0 ? text : text.slice(0, end);
  } finally {
    closeSync(descriptor);
  }
}

/** The program that runs a script: the one its first line names, by itself or through `env`. */
function interpreter(file) {
  const line = firstLine(file);
  if (!line.startsWith("#!")) return null;
  const [program, ...words] = line.slice(2).trim().split(/\s+/u);
  if (basename(program) !== "env") return program;
  return (words[0] === "-S" ? words[1] : words[0]) ?? null;
}

/** Answers `false` for every program it cannot find or read. */
function startsNode(command, place) {
  try {
    const own = realpathSync(place.node);
    const file = executable(command, place);
    if (file === null) return false;
    if (realpathSync(file) === own) return true;
    const program = interpreter(file);
    const runs = program === null ? null : executable(program, place);
    return runs !== null && realpathSync(runs) === own;
  } catch {
    return false;
  }
}

/**
 * The options with which Node answers from itself and ends, before it runs any JavaScript. Such a
 * process loads no recorder, and reads nothing but the toolchain.
 */
const answeredByNode = new SafeSet(["-v", "--version", "--v8-options", "--completion-bash"]);

/** Whether Node, started with these arguments, runs no program at all. */
const runsNoProgram = (args) => answeredByNode.has(args[0]);

module.exports = { runsNoProgram, startsNode };
