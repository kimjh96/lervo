// The numbers this app gives what the owner sends, and where it stores what waits to be sent.

/** A number for a message of the owner's: `msg_` and 24 hex digits. */
export function newMessageNumber(
  random: (bytes: Uint8Array<ArrayBuffer>) => void = (bytes) => crypto.getRandomValues(bytes),
): string {
  const bytes = new Uint8Array(12);
  random(bytes);
  return `msg_${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
