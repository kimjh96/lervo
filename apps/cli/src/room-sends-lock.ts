// The one writer of the pending sends file at a time (ADR-0670), through the private file lock
// the hosted launch records share. `room-sends.ts` imports it by this name until it moves to
// `withPrivateFileLock` itself.
export { withPrivateFileLock as withRoomSendsLock } from "./private-file-lock.js";
