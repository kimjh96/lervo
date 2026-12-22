// What a person does in a scroll scene: the trackpad, whose events the shell gives the web view
// (`src-tauri/src/measure/wheel.rs`), the reply card, and the window's size.

import { invoke } from "@tauri-apps/api/core";

import { nextPaint, replyField, type as typeInto } from "../page";
import { type Recording, sleep } from "./recording";

interface WheelStep {
  readonly delta: number;
  readonly phase: number;
  readonly momentum: number;
  readonly waitMs: number;
}

/** Core Graphics' scroll phases, and its momentum phases. */
const PHASE = { none: 0, began: 1, changed: 2, ended: 4, mayBegin: 128 } as const;
const MOMENTUM = { none: 0, began: 1, changed: 2, ended: 3 } as const;
/** A trackpad reports about once a frame. */
const STEP_MS = 16;
/** The finger's steps before it leaves the trackpad, and how momentum fades after it. */
const FINGER_STEPS = 8;
const MOMENTUM_KEPT = 0.95;
const MOMENTUM_STOPS = 0.6;

/** Turns fractional pixels into whole ones and carries the rest, as a trackpad's driver does. */
function whole(steps: readonly WheelStep[]): WheelStep[] {
  let carried = 0;
  return steps.map((step) => {
    carried += step.delta;
    const delta = Math.trunc(carried);
    carried -= delta;
    return { ...step, delta };
  });
}

/** Two fingers dragged at one speed, then lifted at rest, so nothing glides on. */
function drag(steps: number, delta: number, waitMs: number): WheelStep[] {
  return [
    { delta: 0, phase: PHASE.mayBegin, momentum: MOMENTUM.none, waitMs: 0 },
    ...Array.from({ length: steps }, (_, at) => ({
      delta,
      phase: at === 0 ? PHASE.began : PHASE.changed,
      momentum: MOMENTUM.none,
      waitMs,
    })),
    { delta: 0, phase: PHASE.ended, momentum: MOMENTUM.none, waitMs: STEP_MS },
  ];
}

/** A swipe at `speed` pixels a step, then its momentum. A positive speed reads up. */
function swipe(speed: number): WheelStep[] {
  const finger = Array.from({ length: FINGER_STEPS }, (_, at) => ({
    delta: (speed * (at + 1)) / FINGER_STEPS,
    phase: at === 0 ? PHASE.began : PHASE.changed,
    momentum: MOMENTUM.none,
    waitMs: STEP_MS,
  }));
  const glide: WheelStep[] = [];
  for (let left = speed; Math.abs(left) > MOMENTUM_STOPS; left *= MOMENTUM_KEPT)
    glide.push({
      delta: left,
      phase: PHASE.none,
      momentum: glide.length === 0 ? MOMENTUM.began : MOMENTUM.changed,
      waitMs: STEP_MS,
    });
  return [
    { delta: 0, phase: PHASE.mayBegin, momentum: MOMENTUM.none, waitMs: 0 },
    ...finger,
    { delta: 0, phase: PHASE.ended, momentum: MOMENTUM.none, waitMs: 0 },
    ...glide,
    { delta: 0, phase: PHASE.none, momentum: MOMENTUM.ended, waitMs: STEP_MS },
  ];
}

async function send(recording: Recording, steps: readonly WheelStep[]): Promise<void> {
  recording.wheel(await invoke<[number, number][]>("measure_wheel", { steps: whole(steps) }));
}

export const scrollBy = (recording: Recording, steps: number, delta: number, waitMs = STEP_MS) =>
  send(recording, drag(steps, delta, waitMs));

export const fling = (recording: Recording, speed: number) => send(recording, swipe(speed));

/** Writes in `field` without sending. */
export async function writeIn(field: HTMLTextAreaElement, text: string): Promise<void> {
  field.focus({ preventScroll: true });
  await typeInto(field, text);
}

/**
 * Writes a reply and sends it with Enter. The key comes in a task of its own, as the system's does.
 * Pressed inside the frame that painted the text, it scrolled the list after that frame had told
 * its scroll events, and the list showed no rows until the next one.
 */
export async function say(text: string): Promise<void> {
  const field = await replyField();
  await writeIn(field, text);
  await sleep(0);
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await nextPaint();
}

/** Writes in the reply card without sending. */
export async function write(text: string): Promise<void> {
  await writeIn(await replyField(), text);
}

export const resize = (width: number, height: number) =>
  invoke<void>("measure_resize", { width, height });
