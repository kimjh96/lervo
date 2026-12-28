//! The request and argument names a resident process advertises in `workspace.list`. The session
//! host sends a request, or an argument of one, only to a process that advertised its name, because
//! an older process ends the link on a request it cannot validate.

/// Commands every resident process answers: those from before the core advertised its commands
/// (the contract's `baseApplicationCommandNames`). Any other command goes only to a process that
/// advertised it, because an older one ends the link on a request it cannot validate.
pub(crate) const BASE_COMMANDS: [&str; 3] =
    ["workspace.start", "workspace.list", "repository.list"];
/// The session host's exit report, a core-link request that a resident process advertises in
/// `workspace.list` beside its application commands.
pub(crate) const SESSION_EXITED: &str = "session.exited";
/// The session host's report that it ended a command because of the memory it took, a core-link
/// request that a resident process advertises.
pub(crate) const SESSION_COMMAND_OUTGREW: &str = "session.command_outgrew";
/// `session.exited`'s `decoderId`, which a resident process advertises beside `session.exited`.
/// It names the decoder of the run that ended; no other process hears the field.
pub(crate) const SESSION_DECODER: &str = "session.decoder";
/// `decoder.open`'s `sessionId`, which a resident process advertises the same way. With it, the
/// process records the usage of the session's turns.
pub(crate) const DECODER_SESSION: &str = "decoder.session";
/// `decoder.open`'s `deliveries`, `decoder.send`'s `deliveryId`, and the deliveries a decoded
/// answer carries (Lervo ADE rooms). Without it, a session's mentions reach no other agent.
pub(crate) const DECODER_DELIVERIES: &str = "decoder.deliveries";
/// `decoder.open`'s and `transcript.read`'s `peerOrigin`, after which a peer message that crossed
/// from another conversation names it (ADR-0670). No other process hears the field.
pub(crate) const DECODER_PEER_ORIGIN: &str = "decoder.peer_origin";
/// `decoder.open`'s and `transcript.read`'s `peerSender`, after which a peer message that Lervo
/// delivered names its sending agent from the core's own record (pli_79b5ffe8). No other process
/// hears the field.
pub(crate) const DECODER_PEER_SENDER: &str = "decoder.peer_sender";
/// `decoder.open`'s and `transcript.read`'s `heldAnswers`, after which the core marks an answer
/// that a provider's hook held with the `answer_held` notice (ADR-0985). No other process hears
/// the field.
pub(crate) const DECODER_HELD_ANSWERS: &str = "decoder.held_answers";
/// `decoder.interrupt`, which stops a native session's running turn. An older resident process
/// ends the link on a request it cannot validate, so only one that advertised it hears it.
pub(crate) const DECODER_INTERRUPT: &str = "decoder.interrupt";
/// A core that advertises it closes a turn whose end it never saw as interrupted, without
/// routing it. Every resident process answers `decoder.close`, but only such a core hears it
/// when a session ends: any other would send the turn's last message as its answer.
pub(crate) const ROOM_INTERRUPTED: &str = "room.interrupted";
/// `decoder.send`'s `images`, which carry pictures in the user's message. An older resident
/// process rejects the request, so only one that advertised it hears it.
pub(crate) const DECODER_IMAGES: &str = "decoder.images";
/// A core that advertises it shows the agents' questions with choices and answers them through
/// `decoder.answer`, so this session host asks it to launch native sessions that ask that way.
pub(crate) const DECODER_QUESTIONS: &str = "decoder.questions";
/// `decoder.open`'s `background` and `session.exited`'s `backgroundTasks`: the work the provider
/// left running, which a decoded answer then carries apart from its events.
pub(crate) const SESSION_BACKGROUND: &str = "session.background";
/// `decoder.open`'s `activity`: what the turn does between its items, which a decoded answer then
/// carries apart from its events.
pub(crate) const SESSION_ACTIVITY: &str = "session.activity";
/// `turns.watch`, after which a resident process sends the turns to start on its own and takes
/// `turns.report` about each. No other process hears either.
pub(crate) const TURNS_WATCH: &str = "turns.watch";
/// `session.stopped`, with which a resident process saves the owner's stop. No other process
/// hears it; an older one takes `decoder.interrupt` for the stop.
pub(crate) const SESSION_STOPPED: &str = "session.stopped";
/// `turns.ended`, with which the process that sends turns hears that a turn it was told of in
/// `turns.watch` ended on a process it replaced. No other process hears it.
pub(crate) const TURNS_ENDED: &str = "turns.ended";
/// `turns.ended`'s `unread`: no process read the turn's end, so the one that sends turns judges
/// also a turn it gave the session itself. No other process hears the field.
pub(crate) const TURNS_UNREAD: &str = "turns.unread";
/// `turns.unwatch`, with which a process asked for its turns before hears that another one is
/// asked now: it stops looking and gives no turn, not even with a decoded answer. No other
/// process hears it.
pub(crate) const TURNS_UNWATCH: &str = "turns.unwatch";
/// `decoder.send`'s `messageId`, the number of a message of the owner's, and `turns.watch`'s
/// `messageIds`. No other process hears either.
pub(crate) const DECODER_MESSAGE_ID: &str = "decoder.message_id";
/// `decoder.send`'s `pressedAtMs`, when the owner sent the message. No other process hears it.
pub(crate) const DECODER_PRESSED_AT: &str = "decoder.pressed_at";
/// `turns.watch`'s `notices`, after which a process says lines for quiet conversations by itself.
pub(crate) const CORE_NOTICES: &str = "core.notices";
/// `transcript.read`'s `resume` and `after` (ADR-0824): a core that advertises it marks a read's
/// last page with the point a later read may start after, and reads from such a mark.
pub(crate) const TRANSCRIPT_RESUME: &str = "transcript.resume";
/// `message.read`, which answers the whole of a message of the owner's that the core keeps.
pub(crate) const MESSAGE_READ: &str = "message.read";
/// `decoder.open`'s `stopInput`: the bytes that stop a turn, with the opening's answer.
pub(crate) const DECODER_STOP_INPUT: &str = "decoder.stop_input";
/// `decoder.open`'s `inTurn`: the decoder opens inside a running turn, as one that moved off a
/// replaced process at a line boundary does, so the new process stops the turn and judges its end.
pub(crate) const DECODER_IN_TURN: &str = "decoder.in_turn";
/// A core that advertises it reads `room.join`'s `runningSessionIds` and continues the agent's
/// session that runs. No other core hears the argument.
pub(crate) const ROOM_RUNNING: &str = "room.running";
/// A core that advertises it reads `core.open`'s and `room.join`'s `carriesContinues` and may then
/// start a session that continues another (ADR-0821). No other core hears the argument.
pub(crate) const SESSION_CONTINUES: &str = "session.continues";
/// A core that advertises it reads `core.open`'s and `room.join`'s `claimedSessionDigests` and
/// counts those sessions as running. No other core hears the argument.
pub(crate) const SESSION_CLAIMED: &str = "session.claimed";
/// A core that advertises it answers `decoder.open`'s `renews` with whether the session runs on
/// outdated settings, and `room.join`'s `renewsSessionId` with the launch that starts a running
/// session again (ADR-1065). No other core hears either.
pub(crate) const SESSION_RENEWS: &str = "session.renews";
