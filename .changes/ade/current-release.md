<!-- lervo-release package="@lervo/ade" version="0.17.0" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A streaming reply closes emphasis past strikethrough that never closed, as the finished reply does
- A streaming reply flows in by whole words, draws Markdown that has not closed yet as closed instead of flashing its raw marks, fades each new block in, and reads only its last block each frame
- After Lervo restarts underneath the app, a session asks for its mention route again when its decoder next opens, a mention sent right after the restart no longer fails as unsupported, and the diagnostics log says when a session opened without a route
- An agent's output, and the end of its turn, is read again instead of dropped when Lervo restarts underneath the app while that output is being read
- Answer a base command from the current resident core while another request waits for an upgraded Lervo CLI to answer
- Keep a sidebar row's working ring on the marks that stay: a mark that comes back while it leaves takes its place again, and a quick fold and unfold no longer leaves sub-conversations shut.
- Send a room command to a resident core that started after the one whose commands were recorded, give an agent a delivery once when the core offers it again, ask the mention check again before the lead gets the turn alone, and name the failed command in the diagnostics log
- Show bold, italic, and strikethrough that a Korean, Japanese, or Chinese word follows directly, and render Markdown in a question's choices
- The session host keeps what Lervo's resident process writes when it fails, in an owner-only bounded log, and records how each one ended, so a restart underneath the app can be explained
- The start screen's Restore brings a removed workspace's kept changes back as a new workspace and opens it, and the conversation names a restore it ran
