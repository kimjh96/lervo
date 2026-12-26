// The conversations one look of the work room reads (pli_d9f2fa68). A look asked for the conversation
// of each call it looked at, once or more for each call, and loading one reads the project's team.
// Calls held back stay due, so the look's cost grew with the calls waiting, not with what changed: on
// 12-19, 124 calls in 5 conversations took 6.4 to 10.5 s to load, and the 5 conversations once took
// 0.3 to 1.2 s. A look now loads each conversation once, and the next look loads it again.
import type { RoomContext } from "./room-delivery.js";
import { ReadOnce } from "./work-look-once.js";

/** The conversations one look loaded, by workspace. */
export class LookContexts extends ReadOnce<string, RoomContext | null> {}
