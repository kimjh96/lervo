import { AsyncLocalStorage } from "node:async_hooks";
import type { ChildProcess } from "node:child_process";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { performance } from "node:perf_hooks";

import { inOneOrder } from "@lervo/name-order-contract";

import { gitSubcommand, isGit } from "./process-cost-git-command.js";
import {
  createTally,
  MAXIMUM_SCOPES,
  OVERFLOW,
  type CostTally,
  type OpenScopeRun,
  type ProcessCostSnapshot,
  type ProcessCostSoFar,
} from "./process-cost-tally.js";

/** A measured run's cost: its own Git processes, plus wall time and the process's CPU. */
export interface ProcessCostMeasurement extends ProcessCostSnapshot {
  wallMilliseconds: number;
  cpuMicroseconds: number;
  /** As for a scope: how long the main thread had work while the run was measured. */
  loopActiveMilliseconds: number;
}

/** Hears which scope a run is in; `open` holds its open scopes in the order they started. */
interface ScopeFollower {
  open: { readonly scope: string }[];
  moved: (scope: string | null) => void;
}

interface CostContext {
  /** Empty at a measurement's root. */
  scope: string;
  tallies: readonly CostTally[];
  followers: readonly ScopeFollower[];
}

const UNSCOPED = "unscoped";
const MAXIMUM_SCOPE_DEPTH = 5;
const SCOPE_NAME = /^[a-z][a-z0-9_.-]{0,47}$/u;

/** A scope that started and has not settled, for a process that must say what it waits for. */
export interface OpenProcessCostScope {
  scope: string;
  /** How many runs of the scope are open. */
  count: number;
  /** How long the oldest of them has run. */
  ageMilliseconds: number;
}

const contexts = new AsyncLocalStorage<CostContext>();
const processObservers = new Set<CostTally>();
/** Start times of each open scope's runs, kept only while something watches them. */
const openScopes = new Map<string, Set<{ readonly startedAt: number }>>();
let activeMeasurements = 0;
let openScopeWatchers = 0;
let activeFollowers = 0;
let subscribed = false;

/** Whether anything tallies cost: wall, CPU, and Git processes per scope. */
function counting(): boolean {
  return processObservers.size > 0 || activeMeasurements > 0;
}

/** Whether a scope is more than a plain call: it is tallied, watched while open, or followed. */
function observing(): boolean {
  return counting() || openScopeWatchers > 0 || activeFollowers > 0;
}

function recordGit(args: readonly string[]): void {
  const context = contexts.getStore();
  const subcommand = gitSubcommand(args);
  const scope = context?.scope || UNSCOPED;
  for (const tally of context?.tallies ?? []) tally.gitProcess(scope, subcommand);
  for (const tally of processObservers) tally.gitProcess(scope, subcommand);
}

// Every asynchronous spawn publishes its ChildProcess before `spawn` assigns its arguments; the
// arguments are readable once the synchronous spawn call returns.
function onChildProcess(message: unknown): void {
  const child = (message as { process?: ChildProcess }).process;
  if (child === undefined) return;
  // A microtask runs in the async context that queued it.
  queueMicrotask(() => {
    if (isGit(child.spawnfile)) recordGit(child.spawnargs.slice(1));
  });
}

function updateSubscription(): void {
  if (counting() && !subscribed) {
    subscribe("child_process", onChildProcess);
    subscribed = true;
  } else if (!counting() && subscribed) {
    unsubscribe("child_process", onChildProcess);
    subscribed = false;
  }
}

/**
 * Synchronous spawns publish no child-process diagnostics, so each synchronous Git call site
 * records its arguments here before it runs.
 */
export function recordSynchronousGitProcess(args: readonly string[]): void {
  if (counting()) recordGit(args);
}

/**
 * Runs `run` under a named scope nested in the current one. When nothing observes process cost
 * this is a plain call, so production paths pay nothing for their labels.
 */
export function withProcessCostScope<T>(name: string, run: () => T): T {
  if (!observing()) return run();
  const label = SCOPE_NAME.test(name) ? name : OVERFLOW;
  const parent = contexts.getStore();
  const parentScope = parent?.scope ?? "";
  const scope =
    parentScope === ""
      ? label
      : parentScope.split("/").length >= MAXIMUM_SCOPE_DEPTH
        ? parentScope
        : `${parentScope}/${label}`;
  const tallies = parent?.tallies ?? [];
  const followers = parent?.followers ?? [];
  const startedAt = performance.now();
  const cpuBefore = process.cpuUsage();
  const loopBefore = performance.eventLoopUtilization();
  const left = followers.map((follower) => enterScope(follower, scope));
  const open = openScopeWatchers > 0 ? openRun(scope, startedAt) : null;
  const measured: OpenScopeRun = { scope, startedAt, cpuBefore, loopBefore };
  for (const tally of tallies) tally.open(measured);
  const settle = () => {
    open?.();
    for (const leave of left) leave();
    if (tallies.length === 0 && processObservers.size === 0) return;
    const cpu = process.cpuUsage(cpuBefore);
    const cost = {
      wallMilliseconds: performance.now() - startedAt,
      cpuMicroseconds: cpu.user + cpu.system,
      loopActiveMilliseconds: performance.eventLoopUtilization(loopBefore).active,
    };
    for (const tally of [...tallies, ...processObservers]) tally.settle(measured, cost);
  };
  let result: T;
  try {
    result = contexts.run({ scope, tallies, followers }, run);
  } catch (error) {
    settle();
    throw error;
  }
  // The caller receives the very promise `run` returned, with any properties it carries; the
  // settlement branch handles a rejection itself, so it can never be reported as unhandled.
  if (result instanceof Promise) result.then(settle, settle);
  else settle();
  return result;
}

/** Tells `follower` that `scope` started; the returned call tells it which scope is left. */
function enterScope(follower: ScopeFollower, scope: string): () => void {
  const entry = { scope };
  follower.open.push(entry);
  follower.moved(scope);
  return () => {
    follower.open.splice(follower.open.indexOf(entry), 1);
    follower.moved(follower.open.at(-1)?.scope ?? null);
  };
}

/**
 * Tells `moved` the scope `run` is in each time one starts or ends: the last one started that is
 * still open, or null when none is. Only scopes of `run`'s own async context are heard, so a process that hosts several
 * runs at once can say where each of them is. `moved` must not throw; it hears labels only.
 */
export async function followProcessCostScopes<T>(
  moved: (scope: string | null) => void,
  run: () => Promise<T>,
): Promise<T> {
  const parent = contexts.getStore();
  activeFollowers += 1;
  try {
    return await contexts.run(
      {
        scope: parent?.scope ?? "",
        tallies: parent?.tallies ?? [],
        followers: [...(parent?.followers ?? []), { open: [], moved }],
      },
      run,
    );
  } finally {
    activeFollowers -= 1;
  }
}

/** Registers one run of `scope` as open; the returned call removes it. */
function openRun(scope: string, startedAt: number): () => void {
  const key = openScopes.has(scope) || openScopes.size < MAXIMUM_SCOPES ? scope : OVERFLOW;
  let runs = openScopes.get(key);
  if (runs === undefined) {
    runs = new Set();
    openScopes.set(key, runs);
  }
  const run = { startedAt };
  runs.add(run);
  return () => {
    runs.delete(run);
    if (runs.size === 0 && openScopes.get(key) === runs) openScopes.delete(key);
  };
}

/**
 * Keeps the scopes that start from now on readable while they run, until the returned call. A
 * process that may have to exit with work still running watches them, so it can say which scope
 * that work waits in; scopes are labels only, so this keeps no path or argument.
 */
export function watchOpenProcessCostScopes(): () => void {
  openScopeWatchers += 1;
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    openScopeWatchers -= 1;
    if (openScopeWatchers === 0) openScopes.clear();
  };
}

/**
 * The scopes with open runs, the longest-running first, at most `limit` of them. A scope nested in
 * another is listed with its full path, and its parents are open as well.
 */
export function openProcessCostScopes(
  limit = 16,
  now = performance.now(),
): { scopes: OpenProcessCostScope[]; omitted: number } {
  const all = [...openScopes].map(([scope, runs]) => {
    let oldest = now;
    for (const run of runs) oldest = Math.min(oldest, run.startedAt);
    return { scope, count: runs.size, ageMilliseconds: Math.round(now - oldest) };
  });
  all.sort((a, b) => b.ageMilliseconds - a.ageMilliseconds || inOneOrder(a.scope, b.scope));
  return { scopes: all.slice(0, limit), omitted: Math.max(0, all.length - limit) };
}

/** Process-wide observation for tests and measurement harnesses; `close` stops counting. */
export function observeProcessCost(): { snapshot(): ProcessCostSnapshot; close(): void } {
  const tally = createTally();
  processObservers.add(tally);
  updateSubscription();
  return {
    snapshot: () => tally.snapshot(),
    close() {
      processObservers.delete(tally);
      updateSubscription();
    },
  };
}

/**
 * The cost of `run` alone: Git processes are attributed through its async context, so concurrent
 * work elsewhere in the process is not counted, while CPU is the whole process's. `run` receives a
 * reader of its cost so far, for a run whose answer goes out before the run settles.
 */
export async function measureProcessCost<T>(
  run: (soFar: () => ProcessCostSoFar) => Promise<T>,
): Promise<{ value: T; cost: ProcessCostMeasurement }> {
  const tally = createTally();
  const parent = contexts.getStore();
  activeMeasurements += 1;
  updateSubscription();
  const startedAt = performance.now();
  const cpuBefore = process.cpuUsage();
  const loopBefore = performance.eventLoopUtilization();
  const soFar = (): ProcessCostSoFar => {
    const cpu = process.cpuUsage(cpuBefore);
    return {
      wallMicroseconds: Math.round((performance.now() - startedAt) * 1_000),
      cpuMicroseconds: cpu.user + cpu.system,
      ...tally.soFar(),
    };
  };
  try {
    const value = await contexts.run(
      {
        scope: parent?.scope ?? "",
        tallies: [...(parent?.tallies ?? []), tally],
        followers: parent?.followers ?? [],
      },
      () => run(soFar),
    );
    const cpu = process.cpuUsage(cpuBefore);
    return {
      value,
      cost: {
        ...tally.snapshot(),
        wallMilliseconds: Math.round(performance.now() - startedAt),
        cpuMicroseconds: cpu.user + cpu.system,
        loopActiveMilliseconds: Math.round(performance.eventLoopUtilization(loopBefore).active),
      },
    };
  } finally {
    activeMeasurements -= 1;
    updateSubscription();
  }
}
