<!-- lervo-release package="@lervo/ade" version="0.27.29" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- A conversation no longer jumps to its end when the list becomes shorter just as the reader stands where it now ends.
- An image Lervo could not save says so in its message, with the code and the reason, instead of a blank tile.
- Count tool output and commands, not only message text, toward the 8 MB of closed conversations the app keeps, so they no longer hold about ten times that.
- Draw the rows a scroll brings after its frame, so a dying flick stands still less often
- Images that wait in an unsent reply or draft, or in a reply on its way, come back after the app ends.
- Leave the notification plugin and the zbus releases RUSTSEC-2026-0724 names; macOS notifications are unchanged.
- On Linux, end a notification its server does not answer within 10 seconds, so the next ones still go out.
- Read the commands a newer core names in a list of their own, so that the app can use every command the core has
- Show which provider hook files adding a project changed, with Undo, or the code and reason none did, and never cut a file badge's extension.
- The window capture tool can show the first run, at rest and with a folder held over the window.
