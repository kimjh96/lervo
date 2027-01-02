"use strict";

const { basename } = require("node:path");

const {
  carriesRecorder,
  recorderVariables,
  withRecorder,
} = require("./ci-test-input-clean-start.cjs");
const { runsNoProgram, startsNode } = require("./ci-test-input-program.cjs");

/**
 * What a child gets before it starts (ADR-1229). `inherited` says whether it will have a recorder,
 * `idle` whether it runs no program at all, and `pairs` are the environment pairs that give it a
 * recorder when its own do not, or `null`. Only Node loads the recorder. Another program is left
 * alone, because it could show its environment to the test.
 */
const UNPREPARED = { inherited: false, idle: false, pairs: null };

/** The recorder's own variables among environment pairs, and the `PATH`. */
function namedValues(pairs) {
  const values = {};
  for (const pair of pairs) {
    const separator = pair.indexOf("=");
    const name = pair.slice(0, separator);
    if (recorderVariables.includes(name) || name === "PATH")
      values[name] = pair.slice(separator + 1);
  }
  return values;
}

/** `node` is the program of this process, and `cwd()` its directory now. */
const createChildPreparation =
  ({ directory, node, cwd }) =>
  ({ file, args, cwd: requested, pairs }, testFile) => {
    const childDirectory = requested === undefined ? cwd() : requested;
    if (pairs === null || childDirectory === null) return UNPREPARED;
    const { PATH: path, ...values } = namedValues(pairs);
    if (!startsNode(file, { directory: childDirectory, path, node })) return UNPREPARED;
    if (basename(file) === basename(node) && runsNoProgram(args))
      return { ...UNPREPARED, idle: true };
    if (carriesRecorder(values)) return { ...UNPREPARED, inherited: true };
    const given = withRecorder(pairs, values, { directory, file: testFile });
    return { ...UNPREPARED, inherited: given !== null, pairs: given };
  };

module.exports = { createChildPreparation, UNPREPARED };
