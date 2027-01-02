"use strict";

const {
  arrayFrom,
  getOwnPropertyDescriptor,
  hasOwn,
  isArray,
  isProxy,
} = require("./ci-test-input-intrinsics.cjs");
const { observeCalls, ownData, pathText } = require("./ci-test-input-transparent-call.cjs");

/**
 * Translates child process creation into observations (ADR-0565). Every asynchronous API reaches
 * `ChildProcess.prototype.spawn`, and every synchronous one reaches `spawn` of Node's own
 * `spawn_sync` binding (ADR-1229), so both give the started program, its directory, its environment
 * and its PID in one form. Arguments and environment pairs are read without running user code,
 * because a caller can hand its own objects to the first of them. A value that would need a getter,
 * a Proxy trap or a string conversion is reported as unknown.
 *
 * `prepare(entry)` may answer other environment pairs for the child. They stand in the options only
 * while the original runs.
 */

/** Elements of a non-Proxy array through own data properties; others are `undefined`. */
function elements(values) {
  if (!isArray(values) || isProxy(values)) return null;
  const length = ownData(values, "length");
  return typeof length === "number"
    ? arrayFrom({ length }, (_, index) => ownData(values, index))
    : null;
}

/** The environment pairs, or `null` when one of them cannot be read. */
function environmentPairs(pairs) {
  const list = elements(pairs);
  return list === null || list.some((pair) => typeof pair !== "string") ? null : list;
}

/** String elements of a non-Proxy array; any other element is shown, never converted. */
function argumentList(values) {
  return (elements(values) ?? []).map((value) => (typeof value === "string" ? value : "<unread>"));
}

/** `options` is the object Node built in `normalizeSpawnArguments`, or a caller's own. */
function describe(options) {
  const file = ownData(options, "file");
  const cwd = ownData(options, "cwd");
  return {
    file: typeof file === "string" ? file : "<unread>",
    args: argumentList(ownData(options, "args")).slice(1),
    // `undefined` runs in this process's directory; `null` is a directory the hook cannot read.
    cwd: cwd == null ? undefined : pathText(cwd),
    pairs: environmentPairs(ownData(options, "envPairs")),
  };
}

/** Puts `pairs` into the options and answers how to take them out again. */
function replacePairs(options, pairs) {
  const descriptor = getOwnPropertyDescriptor(options, "envPairs");
  if (!hasOwn(descriptor, "value") || !descriptor.writable) return null;
  options.envPairs = pairs;
  return () => {
    options.envPairs = descriptor.value;
  };
}

function observeStarts(original, { prepare, observe, startedPid }) {
  const finish = (start, pid) => {
    start.restore?.();
    observe({ ...start.entry, pid, failed: pid === undefined });
  };
  return observeCalls(original, {
    before([options]) {
      const entry = describe(options);
      const { inherited, idle, pairs } = prepare(entry);
      const restore = pairs === null ? undefined : replacePairs(options, pairs);
      return { entry: { ...entry, idle, inherited: inherited && restore !== null }, restore };
    },
    after: (start, result, self) => finish(start, startedPid(result, self)),
    // Node refused the options before it started anything.
    thrown: (start) => finish(start, undefined),
  });
}

function installChildProcessObserver({ childProcess, synchronous, prepare, observe }) {
  const { prototype } = childProcess.ChildProcess;
  prototype.spawn = observeStarts(prototype.spawn, {
    prepare,
    observe,
    startedPid: (_, child) => ownData(child, "pid"),
  });
  synchronous.spawn = observeStarts(synchronous.spawn, {
    prepare,
    observe,
    startedPid: (result) => ownData(result, "pid") || undefined,
  });
}

module.exports = { installChildProcessObserver };
