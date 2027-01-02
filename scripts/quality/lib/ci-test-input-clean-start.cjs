"use strict";

const { existsSync, mkdirSync, renameSync, writeFileSync } = require("node:fs");
const { resolve } = require("node:path");

const { entries, parse, processObject, stringify } = require("./ci-test-input-intrinsics.cjs");

const load = require;

/**
 * How a Node process that a test starts with a clean environment still gets the recorder
 * (ADR-1229). Its starter adds two variables: `NODE_OPTIONS` loads a small file of the ledger
 * directory, and `LERVO_CI_TEST_STARTER` says what the caller had asked for. The child takes both
 * away before any other code runs, so its program sees the environment its caller gave it.
 *
 * The ledger directory is not a variable of the child: the loaded file's own place says it. A
 * thread gets the options its process was started with, so it finds the directory the same way,
 * after the variables are gone.
 */
const STARTER = "LERVO_CI_TEST_STARTER";
const RECORDER = "ci-test-input-recorder.cjs";
const PRELOAD = "ci-test-clean-start.cjs";
/** The value of the ledger's switch that refuses a recorder. */
const REFUSED = "off";

/** The variables that decide whether a child already has a recorder, or refuses one. */
const recorderVariables = [
  "NODE_OPTIONS",
  "LERVO_CI_TEST_LEDGER",
  "LERVO_CI_TEST_LEDGER_DIRECTORY",
];

const refusesRecorder = (values) => values.LERVO_CI_TEST_LEDGER === REFUSED;

/** Whether these variables already give a Node process the recorder. */
const carriesRecorder = (values) =>
  !refusesRecorder(values) &&
  typeof values.LERVO_CI_TEST_LEDGER_DIRECTORY === "string" &&
  (values.NODE_OPTIONS ?? "").includes(RECORDER);

/** An environment that names a recorder, a ledger of its own, or `off` has decided for itself. */
const decidesItself = (values, directory) =>
  refusesRecorder(values) ||
  (values.LERVO_CI_TEST_LEDGER_DIRECTORY ?? directory) !== directory ||
  (values.NODE_OPTIONS ?? "").includes(RECORDER);

/** The file that loads the recorder, written once into the ledger directory. */
function preloadFile(directory) {
  const file = resolve(directory, PRELOAD);
  if (existsSync(file)) return file;
  mkdirSync(directory, { recursive: true });
  const temporary = `${file}.${processObject.pid}`;
  writeFileSync(temporary, `require(${stringify(__filename)}).startClean(__dirname);\n`);
  renameSync(temporary, file);
  return file;
}

/** The pairs with the recorder added, or `null` when the environment decides for itself. */
function withRecorder(pairs, values, { directory, file }) {
  if (decidesItself(values, directory)) return null;
  const asked = values.NODE_OPTIONS;
  const option = `NODE_OPTIONS=${asked ? `${asked} ` : ""}--require=${stringify(preloadFile(directory))}`;
  const starter = `${STARTER}=${stringify({ file, nodeOptions: asked ?? null })}`;
  const kept = pairs.map((pair) => (pair.startsWith("NODE_OPTIONS=") ? option : pair));
  return asked === undefined ? [...kept, option, starter] : [...kept, starter];
}

/** Gives the environment these values, without those that are `undefined`. */
function setVariables(environment, values) {
  for (const [name, value] of entries(values))
    if (value === undefined) delete environment[name];
    else environment[name] = value;
}

/**
 * Runs first in such a process and in each of its threads, which has no starter to read. The
 * recorder takes its place from the variables while it loads, and keeps nothing of them afterwards.
 */
function startClean(directory) {
  const environment = processObject.env;
  const { LERVO_CI_TEST_LEDGER_DIRECTORY, LERVO_CI_TEST_FILE, NODE_OPTIONS } = environment;
  const starter = environment[STARTER];
  const { file, nodeOptions } =
    starter === undefined ? { file: null, nodeOptions: NODE_OPTIONS } : parse(starter);
  setVariables(environment, {
    [STARTER]: undefined,
    NODE_OPTIONS: nodeOptions ?? undefined,
    LERVO_CI_TEST_LEDGER_DIRECTORY: directory,
    LERVO_CI_TEST_FILE: file ?? undefined,
  });
  load(`./${RECORDER}`);
  setVariables(environment, { LERVO_CI_TEST_LEDGER_DIRECTORY, LERVO_CI_TEST_FILE });
}

module.exports = {
  carriesRecorder,
  recorderVariables,
  refusesRecorder,
  startClean,
  withRecorder,
};
