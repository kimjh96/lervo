/**
 * What a core names in `workspace.list`: every application command and core-link request that a
 * session host sends only to a core that names it. The base commands are not among them, since
 * every session host sends those unasked.
 */
import { applicationCommandNames, baseApplicationCommandNames } from "./application-results.js";
import { advertisedCoreRequestNames } from "./core-link.js";

/**
 * The names `commands` holds, and all it ever will. Session hosts through 0.27.24 refuse a workspace
 * list with more than {@link ADVERTISED_NAMES_FIRST_BOUND} of them, so their conversations would not
 * show, and these are that many. A name added to the contract is not added here: it goes to
 * `laterCommands`, which those hosts ignore. They could not send it anyway.
 */
const FIRST_NAMES: ReadonlySet<string> = new Set([
  "provider.list",
  "workspace.retire",
  "workspace.left",
  "workspace.restore",
  "workspace.rename",
  "workspace.pin",
  "project.add",
  "project.rename",
  "project.mark.set",
  "project.mark.clear",
  "project.mark.read",
  "project.unregister",
  "projects.location",
  "agents.list",
  "agent.hire",
  "agent.model",
  "agent.rename",
  "agent.status",
  "agent.mark.set",
  "agent.mark.clear",
  "agent.mark.read",
  "agent.context",
  "agent.role",
  "role.add",
  "role.edit",
  "role.remove",
  "room.join",
  "room.route",
  "room.answers",
  "work.read",
  "attention.read",
  "session.exited",
  "session.command_outgrew",
  "session.decoder",
  "decoder.session",
  "decoder.interrupt",
  "decoder.images",
  "workspace.participants",
  "decoder.deliveries",
  "decoder.questions",
  "decoder.peer_origin",
  "changes.watch",
  "turns.watch",
  "session.stopped",
  "turns.ended",
  "turns.unread",
  "turns.unwatch",
  "room.running",
  "room.interrupted",
  "session.background",
  "session.activity",
  "decoder.stop_input",
  "decoder.in_turn",
  "decoder.message_id",
  "decoder.pressed_at",
  "core.notices",
  "core.work_next",
  "message.read",
  "decoder.peer_sender",
  "work.read_people",
  "session.continues",
  "session.claimed",
  "transcript.resume",
  "decoder.held_answers",
]);

const names: readonly string[] = [
  ...applicationCommandNames.filter(
    (name) => !(baseApplicationCommandNames as readonly string[]).includes(name),
  ),
  ...advertisedCoreRequestNames,
];

/** What `workspace.list`'s `commands` names. */
export const advertisedNames = names.filter((name) => FIRST_NAMES.has(name));

/** What `workspace.list`'s `laterCommands` names: every name since. */
export const laterAdvertisedNames = names.filter((name) => !FIRST_NAMES.has(name));
