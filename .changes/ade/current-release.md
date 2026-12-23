<!-- lervo-release package="@lervo/ade" version="0.27.13" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- After removing a workspace, the ADE names each folder Lervo left on disk, or says it could not check. A finished sub-conversation closing by itself keeps the offer to restore your changes.
- Keep the conversation still at its end when a message, a tool line, or a growing reply arrives. Rows no longer rise too far and drop back.
- Say when removing a workspace took some of its folders and could not remove the rest
- Show what only a person can solve in the sidebar footer, with its code and the next step
- When Lervo cannot remove a workspace, the reason opens under the trash button and reads whole, so the header's title and buttons stay where they are in a narrow window.
