# Lervo ADE session-host protocol

Status: `proposed`
As of: 2026-11-30

This specification defines version 1 of the protocol between the ADE interface (the client) and the session host. `@lervo/session-host-contract` holds its JSON Schema. The TypeScript types and the Rust types are generated from that schema, and both sides decode the same fixtures in contract tests. The [sessions specification](ade-sessions.md) defines the sessions, events, and failure meanings this protocol carries.

## Transport

- The transport is an ordered, reliable byte stream that only the owning OS user can open: a Unix domain socket on macOS, Linux, and WSL, and a named pipe on Windows. Between a Windows interface and a WSL session host, it is a loopback TCP connection.
- A later remote transport carries the same frames. Nothing in the protocol depends on the transport.
- The client is the Tauri shell. The webview cannot open the socket, so the shell relays messages to it over Tauri's IPC:
  - The shell decodes and validates each control message and passes it to the webview as JSON. The webview therefore never parses MessagePack and never sees an unvalidated message, and it ships no validator.
  - Terminal frames reach the webview unchanged as `[channel: u32][sequence: u64][bytes]` over a binary IPC channel.
  - When the socket does not answer, the shell starts `lervo-session-host serve` detached, so it outlives the window, and connects again. It looks for the session host in `LERVO_SESSION_HOST` or beside its own executable, where a bundle built with `pnpm --filter @lervo/ade bundle` carries it, and passes on the login shell's `PATH`, because an application opened from the Dock inherits a minimal one.
  - After each handshake, the shell sends the webview `host.identified` with `hostVersion` from the session host's `welcome`, `appVersion`, its own version, `hostBuild`, the build of the session host it bundles, and `replaceable`, whether it knows the session host's process. The socket reports that process as its peer; the process ID never reaches the webview.
  - **Replacing an older session host.** The session host outlives the window, so a newer application can meet the session host an older one started. The session host's build is a digest of everything its binary is built from except the ADE's shared version: the session host crate and the crates it depends on by path (manifests, build scripts, and `src`, not `tests`), the protocol documents, the workspace manifest without its shared version line (its release profile, edition, and Rust version shape the binary), the lock file without the ADE crates' version lines, and the toolchain file (`session-host/build-digest.rs`). The session host names its own build as semver build metadata in its `welcome` version, such as `0.20.0+326829a1deaa1ab9`, which an older interface's version check ignores. When that build differs from `hostBuild`, the session host is not newer than the application, and it is replaceable, the sidebar footer offers to restart it with "Lervo updated · Restart", whose detail says that working agents' turns stop and conversations continue ([patterns](ade-design-patterns.md), "Sidebar footer notices"). It never restarts without the user's choice: the session host's sessions end with it, and nothing tells the interface when it has heard every running session's status. On the choice, the shell's `host_replace` sends the session host SIGTERM, which removes its socket and ends its providers as any shutdown does, and the next connection starts the session host beside the shell once the old one let go of its lock ([turns the core starts](ade-core-link/turns-the-core-starts.md#what-a-provider-started-when-its-session-ends)). A release that leaves the session host as it was, as 0.19.0 to 0.20.0 did, keeps the same build and offers no restart. A session host or shell that names no build is compared by version instead: an older `hostVersion` than `appVersion` offers the restart. An older application leaves a newer session host alone.
  - **Restarting for an outdated resident core.** The session host outlives CLI upgrades too, and its resident core can keep running the `lervo` from before one ([core link](ade-core-link.md), "Transport"). Every 15 seconds, the session host asks the core to move new work to the executable `lervo` names now, which it does by starting that executable beside the old one ([core link](ade-core-link.md), "Transport"). The core is outdated only while that start fails or the new process does not answer, so its process from before the upgrade still takes new work. The session host sends each `sessions.watch` connection the `notice` `core_outdated` with the boolean parameter `outdated`: on watching, only while the core is outdated, and then at each change. The interface then offers the same restart, for a session host of any version that is replaceable, on the same "Lervo updated" line with the same detail. The interface forgets the core's state when its connection ends, so only the session host the next connection reaches can offer or end it. During a restart, a notice from the session host that is shutting down never ends the restart; the next connection's identity does. An older interface ignores the notice, and an older session host never sends it. A core that cannot identify its executable, as on Windows, is never outdated.
  - `host_replace` fails with `host_replace_unavailable` when the live connection names no process, including a second call, and with `host_replace_failed` when the signal cannot be sent.
  - **Restarting into a newer application.** Installing a newer bundle replaces the files under a running window, and that window keeps running the old code. The shell's `app_versions` returns `running`, the running application's version, and `installed`, the `CFBundleShortVersionString` of the bundle whose `Contents/MacOS/` holds the shell's executable, read from its `Info.plist` on disk. `installed` is null outside a bundle, such as a development build, when the list names no version, and when the program the list's `CFBundleExecutable` names is missing or not executable. It is also null until `Info.plist` and every file in `Contents/MacOS/`, the session host included, have stood unchanged for 60 s by their status change time. An install that copies the bundle file by file therefore never shows a new list beside an old or partial program, and a copy that keeps modification times, such as `ditto`, still counts from the copy. The interface reads both versions at launch, when the window becomes visible, and every 60 s while it is visible; WebKit reports a covered window as hidden. When `installed` is newer than `running`, the sidebar footer shows "Lervo updated · Restart"; with no session host restart pending, its detail says that working agents keep working. Nothing restarts without the user's choice. Restart makes the offer leave and calls `app_restart`, which runs `open -n` on the bundle, so LaunchServices starts a new instance with its own session and process group. When `open` succeeds, the shell runs Tauri's exit cleanup and exits without answering, and the window closes before a wait could show, so none is shown. When `open` fails, the window keeps running, `app_restart` answers `app_restart_failed`, and the footer shows "Restart failed" with that code until the bundle names a different version. The session host runs in its own process group and outlives the window, so no session ends. The new window meets the running session host and offers its own restart when that session host is older. A failed read offers nothing.
  - **One restart for both.** When the application and the session host both have a restart pending, one Restart covers both. The interface calls `app_restart` with `restartHost`, and the shell runs `open -n` on the bundle with `--args --restart-host`, so the plan travels with the new process instead of with the old window's storage, which WebKit may not have written to disk when the process exits. The new shell reads the argument once at start and keeps it in the process: `app_planned_host_restart` answers whether it is set, and `app_clear_planned_host_restart` ends it. The relaunched window reads the plan first and restarts the session host the first time it offers that restart within 120 s, then clears the plan, so a remounted or reloaded page restarts nothing again. A window whose session host offers nothing in that time restarts nothing on its own. When `app_restart` answers, the window kept running and no plan exists; the footer shows "Restart failed". While a relaunch runs, Restart is gone and a second press does nothing.
  - **Trying again to start.** While the session host could not be started or reached, the footer shows "Lervo could not start · Try again", with `session_host_unavailable` in its detail. The interface keeps retrying with growing waits; Try again connects at once and starts the waits over.
  - The webview reconnects after each disconnection, waiting 0.5 s and then twice as long after each failure, up to 10 s. While connected, no timer runs.

## Contract and validation

- The schemas live in `packages/session-host-contract/src/`, one module per concern. `pnpm --filter @lervo/session-host-contract build` writes them as one JSON Schema document to `packages/session-host-contract/generated/session-host-protocol.schema.json`. A contract test fails when the committed document is stale.
- The Rust crate `lervo-session-protocol` generates its types from that document with `typify` at build time and embeds the document for validation.
- Each side validates every received control message against the document before it uses the message: AJV in TypeScript, `jsonschema` in Rust. Validation errors name the location and the rule, never the value.
- `packages/session-host-contract/test/fixtures/` holds valid client messages, valid host messages, and invalid messages. Both sides must accept, round-trip, and reject the same fixtures.

## Frames

Every frame is `[length: u32, big-endian][kind: u8][payload]`. The length counts the kind byte and the payload, and a frame is at most 1 MiB. Larger content is split across frames.

| Kind | Name     | Payload                                                                                              |
| ---- | -------- | ---------------------------------------------------------------------------------------------------- |
| 1    | Control  | One MessagePack-encoded message that validates against the protocol schema                           |
| 2    | Terminal | `[channel: u32][sequence: u64][bytes]`, raw PTY bytes for the channel that `session.opened` assigned |

Terminal bytes travel as raw frames, so they are never base64-encoded or copied into a message. The client sends keystrokes for the CLI conversation as terminal frames in the other direction. A frame of unknown kind closes the connection with `frame_kind_unknown`.

## Handshake

1. The client sends `hello` with the protocol versions it supports, its name and version, and the connection token.
2. The session host replies `welcome` with the chosen protocol version and its own identity, or `rejected` with `protocol_unsupported` or `token_invalid` and then closes the connection.
3. Before `welcome`, the session host accepts no other message.

The session host writes a new 256-bit token at each start to an owner-only file in its host state directory, and the interface reads it there. A remote transport later replaces where the token comes from, not the handshake.

## Host state directory

One session host runs per OS user. Its owner-only directory is `~/Library/Application Support/dev.lervo.ade` on macOS and `$XDG_STATE_HOME/lervo-ade` (or `~/.local/state/lervo-ade`) on Linux and WSL. `LERVO_SESSION_HOST_DIR` names another directory, so an isolated session host can serve beside the user's own, as tests and the interface harness do. The shell and the session host both read it, so a shell started with it reaches, and when needed starts, that session host. It holds:

- `session-host.lock`, an exclusive lock held while the session host serves. A second instance finds it held and exits successfully, so the client can start the session host without first checking for one;
- `session-host.sock`, the socket, at mode 0600. A socket file left by a session host that no longer runs is replaced at start;
- `connection-token`, the token, at mode 0600;
- `conversations/`, one conversation index per native session;
- `diagnostics.log` and `diagnostics.log.1`, the diagnostics log at mode 0600 (see "Privacy and failure");
- `core-stderr.log` and `core-stderr.log.1`, the resident core's standard error at mode 0600 (see "Privacy and failure");
- `turns.json`, at mode 0600, the turns the core may not have heard about and the sessions the owner stopped ([turns the core starts](ade-core-link/turns-the-core-starts.md)), at most 1,024 of each. An unreadable file is moved to `turns.unreadable`, and the diagnostics log records `turns.unreadable`;
- `session-claims/`, at mode 0700, the claims of provider sessions (below). Only the platform default directory holds it.

The session host removes the socket and the token when it shuts down. Its sessions end with it.

### Session claims

A session host serving from another state directory has its own lock, so the lock alone lets two session hosts run beside each other on one core store. Both can then resume the same provider session, and the second provider's `SessionStart` ends the first one's running turn early. On 2026-11-29, a session host serving from `/tmp` ran a session. The owner then opened that conversation in the app, and the app's session host started a second `claude --resume` of it.

- **The claim.** Before it runs a provider process, a session host claims the provider session. The claim is an exclusive lock on `session-claims/<SHA-256 of the session ID>.lock` in the platform default state directory. Every `lervo-session-host serve` uses that directory, whatever `--state-dir` or `LERVO_SESSION_HOST_DIR` names. Tests that call the host library with their own layout keep their claims inside it.
- **Holding and releasing.** The claim lasts until that process ends, not until the ended session's 10 minutes of retention end. The session host then removes the file and unlocks it. A mode switch starts the session's next process under the claim it already holds. The OS drops a claim when its session host exits, however it exits. At start, a session host removes the files of claims that no session host holds, so the directory holds no more files than there are running sessions.
- **Refusing.** A session that another session host has claimed does not start. Every start path refuses it the same way: `session.open`, `workspace.start`, and an agent joining a room. The session host answers `session_start_failed` with the `reason` parameter `session_held_elsewhere`, which is an existing code. An older interface therefore still accepts the answer and shows the code. The core has already prepared the launch by then, so its record and its `terminal.session.launch_prepared` event remain, and no `terminal.session.launched` follows. A room mention that reaches such a session fails with `room_delivery_failed` and the code `session_held_elsewhere`.
- **Processes without a claim.** A claim cannot see a terminal's `claude --resume` or a session host from before claims. So after the claim succeeds, the session host also reads the process table (`ps -axww -o pid=,ppid=,args=`). A process of the same program file name that names the provider session as a whole argument holds it. The session host's own children are left out, so a session it just stopped, on a reopen or a mode switch, never counts. A holder gets the session host's 8 s stop grace to end. A holder that remains releases the new claim and refuses with the same `session_held_elsewhere`, plus `process`, the holder's ID. A process table that cannot be read refuses nothing.
- **When the claim cannot be recorded.** If the system cannot record the claim, for example because the directory cannot be written, the start goes on as it did before claims existed, and the diagnostics log records `claim.unavailable`. Refusing every session would cost more than the rare second session host does.

## Sequencing and resumption

- Every session message that changes state carries a per-session `sequence`, a positive integer that only grows.
- One counter per session orders its status changes, conversation messages, and terminal frames.
- A client records the last sequence it applied. After a reconnection, `session.attach` with `afterSequence` makes the session host send what the client missed, then the current status:
  - for the CLI conversation, the scrollback after that sequence that it still holds;
  - for the native conversation, the item that is still streaming, if any. The client loads the items it missed with `conversation.range` after its last item. Clients keep items by `itemId`, so an item that arrives twice replaces itself.
- `session.open` returns the workspace's running session, with its terminal channel, when the session runs in the requested mode or no mode is named. When it runs in the other mode, the session host stops it, waits up to 5 seconds for the provider to exit, and asks the core for a launch in the requested mode. For a provider that resumes, that launch continues the same session. Only then does it ask the core, so one provider process serves each workspace.
- `session.attach` with `follows: true` subscribes a client that shows the session beside the one it attends, as a room shows its agents' lanes. It receives the same messages, but it does not keep a resting session's provider running ([Lervo ADE sessions](ade-sessions.md), "Idle sessions"). Session hosts before 0.22.0 refuse the field, so the interface sends it only to a session host from that release.
- `session.stop` asks the session to end its provider. A session that has not ended 8 seconds later has its provider ended without it, as a session host that shuts down does: the session may be waiting for the core to read its output, which a loaded core answers late, and a stop waited behind that (pli_fb018db9).
- `sessions.watch` makes the session host send the latest `session.status` of every session it holds, and then each status change, to that connection until it closes. The workspace list uses it, so it shows live status without receiving any session's output.
- `session.status` carries what the session's turn does and the work its provider left running, for a core that reports them ([ADE core link](ade-core-link.md), "Requests and responses"). `activity` is the core's turn activity: `working`, `thinking`, `waiting`, `compacting`, or `retrying` with `attempt`, and `maxAttempts` and `delayMs` when the provider names them. It shows only while the status is `working`, or as `compacting` while a compaction runs outside a turn, because a resting session's last activity stays `working`. `background` is `{ tasks }`, every task the provider reported last, each with `id`, `kind`, `description`, and `startedAtMs`, and `unconfirmed: true` once output may have been lost since that report. Each changes the status again, with a new sequence, when what it carries changes. When the decoder opens again on a resident process that knows nothing of the last one, the activity is forgotten and the work stays, unconfirmed when a partial line was lost or output failed to decode. A session that ended carries neither, and one whose core reports neither never carries them. The task descriptions are the provider's words: they go to the interface and are never written to an index or a record.
- An ended session still answers `session.attach` and `conversation.range` for 10 minutes, keeping the last 256 KiB of its CLI output. At most 32 ended sessions are kept at once: opening a session releases the oldest beyond that. After either, `session.open` starts the session again.
- A session the host does not hold answers `conversation.range` from the index it left, read only, with `stored: true` on the `conversation.page`. A session that left no index answers `session_not_found`. `session.attach` still fails for it, so a client opens the session before it expects items to stream ([Lervo ADE sessions](ade-sessions.md), "Reopening a conversation").
- Consecutive deltas of one item merge into one `conversation.delta` of at most 64 KiB, so a fast stream sends few messages.
- The session host buffers at most 4 MiB per client and session. When a client falls further behind, the session host drops that client's terminal frames for the session and sends `session.resync_required`. The client then attaches again: the native conversation reloads its newest page, and the CLI conversation attaches after the last sequence it wrote.

## Messages from the client

| Message               | Purpose                                                                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hello`               | Opens the connection.                                                                                                                             |
| `application.command` | Forwards a Lervo application command, such as `workspace.start`, to the resident Lervo process.                                                   |
| `session.open`        | Starts or returns the agent session of an existing workspace, optionally in a conversation mode.                                                  |
| `session.attach`      | Subscribes to a session from a sequence.                                                                                                          |
| `session.detach`      | Ends the subscription. The session keeps running.                                                                                                 |
| `sessions.watch`      | Subscribes to the status of every session, without output.                                                                                        |
| `session.send`        | Sends the user's message, text and up to three images, to the native conversation; `session.sent` or `request.failed` answers it.                 |
| `image.read`          | Asks for the bytes of an image a session's message carried, by its identity; `image.data` or `request.failed` answers it.                         |
| `message.read`        | Asks for the whole of a message of the owner's by the number its `work_message_unsure` line names; `message.text` or `request.failed` answers it. |
| `message.check`       | Asks what became of a message the interface numbered with `session.send`'s `messageId`; `message.checked` answers it once the session host knows. |
| `session.interrupt`   | Stops the native conversation's running turn and keeps the session; `session.interrupted` or `request.failed` answers it.                         |
| `session.answer`      | Answers an agent's question with choices by its `questionId`; `session.sent` or `request.failed` answers it.                                      |
| `session.resize`      | Sets the CLI conversation's terminal size.                                                                                                        |
| `session.stop`        | Stops the agent session.                                                                                                                          |
| `conversation.range`  | Requests older or newer conversation items, at most 200 per request.                                                                              |

A session host from before `session.interrupt` closes the connection on it, so the interface sends it only to a session host at least as new as itself, and only while the core advertises `decoder.interrupt` ([core link](ade-core-link.md)). `session.answer` follows the same rule with `decoder.questions` ([Lervo ADE sessions](ade-sessions.md), "Questions").

The interface never names a path or a launch descriptor. `workspace.start` and `session.open` make the session host ask the Lervo core for a launch descriptor and run it, so the interface handles only opaque identifiers.

## Messages from the session host

| Message                   | Purpose                                                                                                          |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `welcome`, `rejected`     | Answer `hello`.                                                                                                  |
| `application.result`      | Returns the result of an application command.                                                                    |
| `request.failed`          | Reports that a request failed, with a code and parameters.                                                       |
| `session.opened`          | Confirms a session, its conversation mode, and its terminal channel.                                             |
| `image.data`              | The bytes of an image, as Base64, answering `image.read`.                                                        |
| `message.text`            | The whole of a message of the owner's, answering `message.read`.                                                 |
| `message.checked`         | What became of the message: `written`, `returned`, `unknown`, or `absent`.                                       |
| `session.sent`            | Confirms that the text of a `session.send` reached the provider.                                                 |
| `session.interrupted`     | Confirms that the turn a `session.interrupt` stopped ended, or that no turn ran.                                 |
| `session.status`          | Reports `starting`, `working`, `needs_user`, `idle`, or `ended`, with `activity` and `background` when observed. |
| `conversation.appended`   | Appends live conversation items, or replaces an item with the same `itemId`.                                     |
| `conversation.delta`      | Appends streamed text to one conversation item.                                                                  |
| `conversation.page`       | Answers `conversation.range`; `stored` marks a page from a stopped session.                                      |
| `session.resync_required` | Tells a client that fell behind to attach again.                                                                 |
| `notice`                  | Reports a condition that is notice-only, such as `provider_login_unavailable`.                                   |

A `notice` also carries states that a `sessions.watch` connection follows: `core_unreachable` with the boolean `unreachable` ([turns the core starts](ade-core-link/turns-the-core-starts.md)), `core_outdated` ("Restarting for an outdated resident core") and `lists_changed` (below).

## Lists that change outside the interface

The interface loads its lists when it connects and after its own actions. A change made elsewhere reached it only at its next load: the CLI, another session, or Lervo itself retires a conversation, hires an agent, or edits a role. On 2026-11-30 `lervo workspace retire` removed four sub-conversations, and the owner's sidebar still listed them; on 2026-11-29 an agent hired with `lervo agent hire` showed only after the owner switched projects and back.

- **The message.** The session host sends each `sessions.watch` connection the `notice` `lists_changed` when a list may differ from the one the interface loaded. It travels as a notice because an interface from before it ignores a notice code it does not know, while a new message kind would end that interface's connection with `message_invalid`.
- **Fields.** `list` names the list: `workspaces` for the conversations and the projects (`workspace.list` and `repository.list`), or `agents` for a project's agents and the roles it can hire (`agents.list`). `projectId` names the one project whose agents changed; without it, every project's may have. An interface ignores a `list` it does not know, so a later list needs no negotiation.
- **Who decides.** The resident core watches most of what its own answers read, as the [core link](ade-core-link.md) lists under "What is watched", and reports each change over the [core link](ade-core-link.md) (`changes.watch`); the session host only passes it on. It also sends both lists, without a `projectId`, in three cases where what the interface loaded may be stale or missing:
  - a resident process starts watching, since a change before that went unseen;
  - a process that had watched for at least 60 s ends. A process that ends sooner is not reported: the report makes the interface load, which starts the next process, which watches again, so a core that cannot stay up would otherwise be restarted by its own ends. Nothing is then watched until the next `workspace.list` reaches a new process;
  - the core answers again after a command found it unreachable (below).
- **What the interface does.** It loads the named list again. Loads run one at a time, and every notice that arrives during a load is followed by one more load, so a burst of changes costs two loads and an older answer never replaces a newer one. The team list reloads only for the project it shows; another project's team is asked for when it shows. Nothing is polled: no timer runs in the interface for this, and none in the core while nothing changes.
- **A load that fails because the core is unreachable.** On 2026-11-30 the first list after a session host restart failed with `application_unavailable` while the resident core was starting, and nothing asked again. The session host now asks the core again by itself after an application command fails that way: after 1, 2, and 4 seconds, until the core answers its `workspace.list`. The interface then hears `lists_changed` for both lists and loads them, so the failure leaves the sidebar. One such revival runs at a time, and none starts within 60 s of one that reached the core, so a core that the interface's own loads end is not started in a loop. A core that never answers leaves the failure on screen, as before.
- **Privacy.** The notice carries the list's name and a project ID, never a path, an agent, a conversation, or what changed. The diagnostics log records nothing for it.
- **Failure meaning.** The notice is a hint, never the list itself. A notice that is lost, or a core or session host from before the watch, leaves the interface as it was before this message: its next load shows the change. A notice for a list that did not change costs one load and changes nothing on screen. Nothing is kept for a later watcher, which loads its lists when it connects.

## Conversation items

A conversation item has an opaque `itemId`, a `kind`, a creation time, and a `state` of `streaming` or `complete`. A streaming item becomes complete when `conversation.appended` repeats it with the state `complete`.

| Kind            | Content                                                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `user_message`  | The user's text, and a mark for each image it carried: its format, size, and identity, the SHA-256 of its bytes, never the bytes           |
| `agent_message` | The agent's text, streamed through `conversation.delta`                                                                                    |
| `tool_activity` | The tool name, a status, a count of calls, and an optional tool detail                                                                     |
| `question`      | The agent's question to the user, with `choices` when the user can answer it in the interface                                              |
| `lervo_notice`  | A Lervo code with parameters, such as `knowledge_lint_passed`                                                                              |
| `peer_message`  | A message another agent session sent this one: the sender's session name, the text, and `origin` when it crossed from another conversation |

A Lervo notice carries a code, and the interface renders it from its message catalog. Conversation text from the user and the agent passes through unchanged.

### A notice's sentence

The CLI and the ADE release apart, so a core can send a code the interface does not know. A notice can therefore also carry a sentence, as its parameter `sentence`.

- **When it shows.** Only for a code the catalog does not hold. A known code always reads from the catalog, whatever the sentence says. Without a sentence the interface can show, the notice reads as the interface's own plain sentence. Either one opens to the code ([patterns](ade-design-patterns.md), "Notifications and notices").
- **What it holds.** One line of plain English text of at most 256 characters, counted as Unicode code points with any space around it. It names what happened and what continues, as the catalog would, in 160 characters or fewer where it can. It names a person or uses they. The interface shows it as text: no markup, no links, and no ICU arguments. It shows none that has no visible letter or digit, or that holds a line break, a control character, half of a surrogate pair, or a mark that reorders text.
- **Why a parameter.** A notice's properties are closed, so a session host from before a new property refuses the whole message and lets the core go. Its parameters are open names, and every session host and interface since 0.18.0 carries this one unchanged and keeps it in the conversation index. A session host therefore needs no update, and an older interface ignores the sentence and shows what it showed before.
- **Privacy.** It holds what the notice's other parameters may hold, such as an agent's name or a count, and never a message's text or a path. The diagnostics log does not record it.
- **Failure meaning.** A core breaks the protocol when its sentence is longer than 256 characters or holds half of a surrogate pair, or when the notice has more than 16 parameters with the sentence among them: the session host refuses the response and lets that core go, as for any invalid message. The core therefore cuts a sentence to fit before it sends it, by code points and between words, with an ellipsis that counts toward the 256.

### Tool detail

A tool call's `detail` says what the call acted on and what it showed, bounded so a page of tool lines stays well within one frame. The provider's transcript keeps the full input and output.

| Field     | Content                                                                                                                                                                                                                                                                                               |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `subject` | What the call acted on: a `path` relative to the workspace or `~/…`, a `command`, a `pattern`, a `query`, a `url`, or `text`; at most 512 characters                                                                                                                                                  |
| `counts`  | Optional `lines`, `startLine`, `totalLines`, `matches`, `files`, `complete`, `kind`, `width`, `height`, `cells`, `added`, and `removed`, as the next table defines them                                                                                                                               |
| `lervo`   | The Lervo command a shell call ran: its `command` path, empty for `lervo --version` or `lervo --help`, an optional `help` or `version` `flag`, its first quoted positional argument as `subject`, and for a knowledge search the count it `found` and up to 10 `hits` with title, path, and freshness |
| `preview` | The `output` or `diff` lines the line opens to: at most 24 lines of 240 characters and 1,536 characters in all. `omittedLines` lines were left out before the line at index `omittedAt`                                                                                                               |

The `counts` fields carry only what the provider's structured result reported. An adapter leaves out a count it does not know; it never sends 0 for one.

| Count              | Meaning                                                                                                    | When it is absent or unknown                                                                                |
| ------------------ | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `lines`            | The lines a call read or showed. With `startLine`, the lines a file read returned from that line on        | The line shows no count. A reported 0 reads "Empty", or "Nothing past line" and the length with `startLine` |
| `startLine`        | The 1-based line a file read started at, sent only with `totalLines` when the read returned part of a file | The read covered the whole file, or the provider gave no range                                              |
| `totalLines`       | The file's length for a partial file read, or all the output lines when a limit or an offset cut a search  | The call showed everything it found, or the provider reported no total                                      |
| `matches`          | The matches a count search counted, or 0 when a content search matched nothing                             | The call was not a count search, or the provider gave no count                                              |
| `files`            | The files a search or a file pattern found                                                                 | The provider gave no count. A reported 0 reads "No files"                                                   |
| `complete`         | `false` when `files` counts only the files the provider listed, because it cut the list and gave no total  | `files` is complete                                                                                         |
| `kind`             | A file read that returned no text lines: `image`, `pdf`, `notebook`, or `unchanged` (not read again)       | The read returned text lines, or the provider did not say what it returned                                  |
| `width`, `height`  | An image's size in pixels, sent together                                                                   | The provider did not report the size, and the line reads "Image"                                            |
| `cells`            | A notebook's cells                                                                                         | The provider did not report them, and the line reads "Notebook"                                             |
| `added`, `removed` | Lines a change added and removed                                                                           | The call changed no lines, or it was not a change                                                           |

A count that is not a non-negative integer, a `startLine` below 1, or a `kind` outside the list makes the detail invalid, so the session host drops the detail and the line still shows the call.

- An output keeps its first six lines and as many of its last as fit, where errors and summaries appear. A diff keeps its start.
- A failed call previews its error. A call whose input names nothing to show, such as a task list, has no detail.
- **Counts state what the provider reported, in the unit of what the call read.** The adapter takes a count from the provider's structured result. When the result has none, the line shows no count; it never shows 0 for a count it does not know. A zero shows only when the provider reported it, and it reads in words, such as "No files" or "No matches". The owner saw an image read as "0 lines" (2026-11-30).
  - **A text file:** the lines read. A read of part of the file, through an offset, a limit, or the provider's size cap, names the range and the file's length, such as "Lines 37–41 of 68". A file with no lines reads "Empty". A read of one line names it, such as "Line 37 of 68". A read that starts past the end reads nothing and names the file's length, such as "Nothing past line 167".
  - **An image:** "Image", with its size in pixels when the provider reports it, such as "Image, 2000 × 2000".
  - **A PDF:** "PDF", with its page count only when the provider reports one. Claude Code reports none today.
  - **A notebook:** its cell count when the provider reports one, or "Notebook".
  - **A file the provider did not read again because it had not changed:** "Unchanged". Its stub message is not a line count.
  - **A file search (`files_with_matches`):** every file that matched, even when a limit cut the list. The preview shows the files the result listed.
  - **A content search:** "lines", never "matches", since its output counts context lines too. When a limit or an offset cut the output, it reads "12 of 601 lines".
  - **A count search:** the matches and the files they are in.
  - **A file pattern (`Glob`):** every file it found when the provider's count is complete, or the files it listed with "+", such as "100+ files", when the provider cut the list and gave no complete count.
  - When no structured result exists, a count from the output's lines leaves out the provider's notices, such as "No files found", "No matches found", or a skipped read's message.
- Claude Code's own machinery adds no line.
  - The Claude adapter leaves out `Yield`, which only pauses the agent until its background work reports. The agent's own words say what it waits for, and the working status shows the turn goes on.
  - It also leaves out `ToolSearch`, which only loads the definitions of tools the agent then calls; those calls show.
  - A `Monitor` call names its description, and a `SendMessage` call names its recipient.
  - A call that names nothing shows the tool's name in the same row as every other tool line: in the caret's place, in the tool name's face.
- A closed line names a `command` subject by its program and subcommand, such as `git status` for `cd /repo && git status --short | head`. It leaves out `cd` steps, variable assignments, prefixes such as `sudo`, flags, paths, quoted arguments, pipes, and redirections, and keeps two subcommands for programs that group them, such as `gh pr view` and `lervo workstream update`. Opening the line shows the whole command above its output (owner, 2026-11-29: the raw command read as clutter).
- The adapter builds the detail; the session host drops one that is not valid or that exceeds 6 KiB, and the line still shows the call. A line stored before details existed shows the tool and its status.
- The core adds `lervo`, never a provider adapter. A shell call is Lervo's when it runs a `lervo` command. Its first one is the call. These belong to the call: input piped into it, such as a here-document; the filters its output is piped into; later calls; messages such as a separator; and a directory change or compound-command syntax around it, such as a loop's header. A here-document's lines are input, never commands. A command group alone, such as `lervo role`, prints its usage and reads as a help lookup. A line that also runs other commands still carries the call, and the interface reads those commands, as the line spells them, by the same rule: `readLervoShellLine` in the contract. A knowledge search on such a line keeps its output's preview, since the other commands' output is mixed in. The command path is the longest one in the CLI's command catalog (ADR-0562). A newer command keeps its first word.
- A knowledge search's count and hits come from the lines `lervo knowledge query` prints, which the CLI formats and reads in one module. The adapter passes a shell call's output, at most 64 KiB, and each call's provider ID to the core within the resident process; the core link removes both before the session host receives the item. The core joins the ID to the claim Lervo made for the call. The hits stand in for the output's preview; a search that found nothing keeps its preview, which says why.
- `lervoCommandIds` in the contract lists every command path. The CLI's tests keep it equal to the catalog of its usage text, and the ADE's tests require a sentence for each, so every command reads as what Lervo did.
- The conversation index stores what the provider's transcript already holds, under the same owner-only state directory. Logs and Lervo events never hold tool inputs or outputs.

## Limits

- A control message is at most 1 MiB, and one `conversation.delta` appends at most 64 KiB of text.
- `conversation.range` returns at most 200 items.
- Identifiers are opaque strings of at most 64 characters.

## Privacy and failure

- Conversation text crosses only the owner-only local channel. Logs on either side record message kinds, identifiers, and sizes, never message bodies or terminal bytes.
- **The diagnostics log.** The session host writes `diagnostics.log` in its state directory, one JSON line per event.
  - Events: `host.started`, `accept.failed`, `connection.opened`, `connection.ended` with the code it ended with, `request.failed` with its code, its `reason`, the command's name as `command` when the request was an `application.command`, and, for a failure the core reported, the core's `coreCode` and `stage` (codes, never text; [core link](ade-core-link.md), "Failure meaning"), `session.started` with the session, its mode, and its channel, `session.refused` with the session and the reason `session_held_elsewhere`, `claim.unavailable` with the session ("Session claims"), for a room's deliveries `room.joined` with the session, `room.delivery_failed` with the code, and `room.delivery_repeated` with the `deliveryId` of a delivery that arrived again after the session host gave it to a session, and was ignored ([Lervo ADE rooms](ade-rooms.md), "The core link and the session host"), and `decoder.unrouted`, `decoder.rerouted`, and `core.exited`, defined below.
  - Before 2026-11-30 a `request.failed` entry did not name its command, so the log could not say whether a failed request was `room.route`, `room.join`, or `room.answers`.
  - **`decoder.unrouted`.** A native session's stream decoder opened without the session's ID or without routing its conversation ([core link](ade-core-link.md), "Failure meaning").
    - Fields: `session`, the session's ID; `generation`, which start of the resident process the decoder opened on, counting from 1 since the session host started; `named`, 1 when that process heard the session's ID and 0 when it did not; and `reason`.
    - `reason` is one of four codes. `session_unadvertised`: the process's `workspace.list` did not name `decoder.session`, as a release before 0.50.0 does not. `deliveries_unadvertised`: it named `decoder.session` but not `decoder.deliveries`, as a release before 0.61.0 does not. `advertisement_unknown`: the process did not give a valid `workspace.list` within the decoder deadline, so the session host could not tell. `process_replaced`: the process ended, or another became current, twice while the decoder opened.
    - Privacy: identifiers, numbers, and codes only. The entry holds no message text and no delivery.
    - Failure meaning: from this entry until a `decoder.rerouted` for the same session, the session's finished turns deliver no mention and no answer to another agent, a turn delivered to it is stored as the owner's message, and with `named` 0 its usage is not recorded. The first two reasons last as long as that process serves the session and mean an older CLI. The last two mean a resident process that was slow or restarting. The session host repairs such a decoder at the decoder's own next request after the process's `workspace.list` is recorded, which the session host asks for again every 15 seconds. What follows depends on the process. On one that names `decoder.deliveries`, a `decoder.rerouted` follows. On one that names `decoder.session` alone, a second `decoder.unrouted` with `deliveries_unadvertised` follows at the next turn, and no `decoder.rerouted` ever does. A session that sends no output and no message gets neither until it does. A defect to report is narrower: the process names `decoder.deliveries`, the session produced output after the list was recorded, and no `decoder.rerouted` followed.
  - **`decoder.rerouted`.** The session host named a decoder that an earlier `decoder.unrouted` reported, to a process that routes: it sent `decoder.open` with the session's ID and `deliveries: true`, and the process answered. Fields: `session` and `generation`, that process. It carries the same privacy. The entry records the session host's side only. The core answers that open once it has loaded the conversation, at most 2 seconds later ([core link](ade-core-link.md), "When the core starts routing"), so an answer after this entry is routed unless the load took longer. A turn that ended before the entry stays undelivered.
  - Values: numbers, and strings that look like codes or identifiers. Anything else is written as `redacted`, so no message body, file path, or terminal byte can reach the log.
  - **`core.exited`.** A resident core process ended ([core link](ade-core-link.md), "Transport").
    - Required fields: `generation`, which start of the resident process it was, counting from 1 since the session host started; `uptimeMs`, how long it ran; `inFlight`, the number of requests that waited for its answer and failed with it; and `cause`.
    - Fields present when the system gave the value: `pid`, the process's ID on the host; `exitCode`, the status it exited with; and `signal`, the number of the signal that ended it. A process has an `exitCode` or a `signal`, never both. An entry with neither means the session host could not observe the end.
    - `cause` is one of four codes. `exited`: the process ended while the session host still used it. `released`: the session host let it go, by closing its input, while the link to it worked. That is the end of a process that drained after a CLI upgrade, or of a new one that never became current. `killed`: a process the session host let go did not end within 10 seconds and was killed. `link_broken`: the process sent a message that failed validation or a line beyond 16 MiB, so the session host stopped reading it and let it go.
    - Privacy: numbers and codes only. A process ID names no person and no path.
    - Failure meaning: `released` is routine and loses nothing. `exited` is a lost process: every request counted in `inFlight` failed with `application_unavailable`, and the next request started a new process. Each stream decoder request among them lost the output or the message it carried, which shows as the `core_link_unavailable` notice in its conversation, and the core lost what it held in memory. `exitCode` 1 with `core_link_message_invalid` in `core-stderr.log` means the session host sent a request the core could not validate. A `signal` means something outside the core ended it, such as the system under memory pressure or a person. `killed` and `link_broken` are defects to report with the entry and the lines of `core-stderr.log` at that time.
    - A session host that shuts down ends its resident processes with it and records nothing for them; the next `host.started` marks that.
  - Bounds: the file rotates to `diagnostics.log.1` at 512 KiB, so the log holds at most 1 MiB.
  - Writing: a writer thread owns the file, and an entry that finds its queue full is dropped, so the log never delays the host.
- **The resident core's standard error.** The session host writes what each resident core process says on standard error to `core-stderr.log` in its state directory. Before 2026-11-30 it was discarded, so a core that ended left no reason.
  - Content: the core's own text, unchanged, in chunks of at most 8 KiB. A line `# atMs=<ms> generation=<n>` precedes each chunk, so a chunk can be matched to a `core.exited` entry by generation and time.
  - Privacy: the text can name file paths and anything else the core chose to print. It therefore stays in this file, at mode 0600 inside the owner-only state directory. No protocol message carries it, the interface never reads or shows it, and the diagnostics log never quotes it.
  - Bounds: the file rotates to `core-stderr.log.1` at 256 KiB, so the log holds at most 512 KiB.
  - Writing: a writer thread owns the file, and a chunk that finds its queue full is dropped, so the log never delays the core link. A log that cannot open keeps nothing, and the session host serves as before.
  - A session host that is killed leaves the pipe without a reader. A resident process that writes to standard error after that ends on the write; one that does not write ends when its input closes, as before.
- A message that fails schema validation closes the connection with `message_invalid` on the receiving side. The sender learns of it from the closed connection and reconnects.
- `request.failed` carries one of these codes:
  - `workspace_start_failed`, `provider_cli_unavailable`, and `provider_login_unavailable`, as the sessions specification defines them;
  - `session_not_found`: no session has that identifier, or its ended session is no longer retained;
  - `session_ended`: the provider process exited, so `session.send` cannot reach it;
  - `range_invalid`: the anchor is not in the conversation, or the limit is out of bounds;
  - `conversation_mode_unsupported`: the request does not apply to the session's conversation mode, such as `session.send` to the CLI conversation;
  - `conversation_index_corrupt`: the conversation index could not open, store, or read items. Live items keep flowing, and the index is rebuilt from the provider's transcript;
  - `workspace_not_found`: `session.open` named a workspace that the core has no launch record or worktree for;
  - `launch_intent_invalid`: the provider's adapter refused the launch, for example a resume it cannot perform;
  - `application_failed`: the resident Lervo process reported a failure that the session host has no name for;
  - `application_unavailable`: the resident Lervo process is not running or not reachable;
  - `application_timeout`: the resident Lervo process did not answer within the request's deadline;
  - `session_start_failed`: the provider's CLI exists, but its process could not start, for example because the system refused a PTY or a process. The `reason` parameter names the error kind. The reason `session_held_elsewhere` means that another session host runs the provider session, so nothing started ("Session claims"). The reason `working_directory_unavailable` means that the launch's working directory is missing or is not a directory. The session host checks it before it starts the process and never creates it. Without the check, a PTY would start in the home directory, and a structured-stream process would be reported as a missing CLI;
  - `session_stop_timeout`: a conversation mode switch or a `session.interrupt` could not stop the running provider process in time. The session keeps running in its current mode.
  - `message_empty`: a `session.send` carried neither text nor images;
  - `image_not_found`: the session host keeps no image with the identity `image.read` named;
  - `images_unsupported`: the session cannot carry images. A resident process may not advertise `decoder.images`, and a provider's decoder may not offer it. Nothing was sent;
  - `interrupt_unsupported`: the CLI conversation stops a turn in its terminal. The turn goes on;
  - `question_not_open`: the question a `session.answer` named no longer waits: it was answered, the user replied in a message, its turn ended, or the session cannot answer questions this way. Nothing was sent.
- A failure that the core reported carries the core's own code in the `coreCode` parameter and, for `workspace.start`, the failed stage in the `stage` parameter. The [core link](ade-core-link.md) defines how the session host reaches the core.
