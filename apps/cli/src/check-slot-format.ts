// What a waiting session and `lervo host check-slots status` read (ADR-0717): counts, places, and
// durations, never a command.
import type { CheckSlotCap, CheckSlotSnapshot } from "@lervo/node-work-admission";

const seconds = (milliseconds: number) => `${Math.round(milliseconds / 1000)}s`;

function ordinal(place: number): string {
  const tens = place % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : (["th", "st", "nd", "rd"][place % 10] ?? "th");
  return `${place}${suffix}`;
}

function capSource(cap: CheckSlotCap): string {
  return cap.source === "auto"
    ? `the default for ${cap.parallelism} CPUs`
    : "set for this host with `lervo host check-slots cap`";
}

export interface CheckSlotLine {
  readonly holding: number;
  readonly place: number;
  readonly cap: CheckSlotCap;
}

export function checkSlotWaitingText(line: CheckSlotLine, maxWaitSeconds: number): string {
  return `Lervo: waiting for a host check slot. ${line.holding} of ${line.cap.cap} slots are held by other heavy checks, and this command is ${ordinal(line.place)} in line (${line.cap.cap} slots is ${capSource(line.cap)}). It waits up to ${maxWaitSeconds}s.\n`;
}

export function checkSlotStillWaitingText(line: CheckSlotLine, waitedMs: number): string {
  return `Lervo: still waiting for a host check slot after ${seconds(waitedMs)}: ${ordinal(line.place)} in line, ${line.holding} of ${line.cap.cap} held.\n`;
}

export function checkSlotTakenText(waitedMs: number): string {
  return `Lervo: took a host check slot after ${seconds(waitedMs)}.\n`;
}

/** A wait past its limit; `line` is null when the slot database stayed busy the whole time. */
export function checkSlotGaveUpText(line: CheckSlotLine | null, waitedMs: number): string {
  const why =
    line === null
      ? "the slot database stayed busy"
      : `${line.holding} of ${line.cap.cap} held, ${ordinal(line.place)} in line`;
  return `check_slot_wait_gave_up: Lervo gave up after ${seconds(waitedMs)} waiting for a host check slot (${why}). The command did not run. Run it again, or give the call a longer timeout.\n`;
}

export function checkSlotStoppedText(signal: string, waitedMs: number): string {
  return `check_slot_wait_stopped: Lervo was stopped by ${signal} after ${seconds(waitedMs)} waiting for a host check slot. The command did not run.\n`;
}

export function checkSlotUnavailableText(reason: string): string {
  return `check_slots_unavailable: Lervo could not use the host check slots (${reason}), so this command runs without a slot.\n`;
}

export function formatCheckSlotStatus(snapshot: CheckSlotSnapshot): string {
  const { lastHour } = snapshot;
  const lines = [
    `Host check slots: ${snapshot.cap.cap} (${capSource(snapshot.cap)})`,
    `Now: ${snapshot.holding} holding, ${snapshot.waiting} waiting${snapshot.waiting === 0 ? "" : `, longest wait ${seconds(snapshot.longestCurrentWaitMs)}`}`,
    lastHour.waited === 0
      ? "Last hour: no command waited"
      : `Last hour: ${lastHour.waited} waited, longest ${seconds(lastHour.longestWaitMs)}, ${lastHour.gaveUp} gave up, ${lastHour.abandoned} abandoned`,
  ];
  return `${lines.join("\n")}\n`;
}
