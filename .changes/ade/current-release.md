<!-- lervo-release package="@lervo/ade" version="0.16.1" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A message another agent sent shows as that agent's, never as yours, including after Lervo restarted underneath the app
- A second session host no longer resumes a conversation another session host runs; the conversation says it runs elsewhere and opens once it stops there
- A shell command's tool line names its program and subcommand, such as git status, and opens to the whole command
- A sidebar row is as tall with its working marks as without, the ring stays whole while sub-conversations fold, and it sits as far from the pin and fold as the icons sit from each other
- A sub-conversation whose parent was closed shows under the nearest conversation above it that is still listed, instead of looking like a main conversation
- An agent that a teammate hires shows in the sidebar when that teammate's turn ends, without switching projects
- Darken three agent mark colors so white initials meet 4.5:1 contrast, and drop the unused scrim color.
- Describe lervo repository node move-history plan, apply, and restore as quiet lines in a conversation.
- Drop the tool-line message for lervo organization bind-runtime, which the CLI no longer has.
- Images and files in your own message start on the same line as its text, instead of sitting apart at the right end of a long message's bubble
- Images and files waiting in the reply card sit on their own line above your text, starting where it starts, instead of beside it on the left
- Opening a conversation follows a teammate's reopened session instead of failing with session_not_found, and says by name when a teammate has nothing to resume there
- The start card's participants chip keeps its pill shape after you switch projects, with its first mark centered in the chip's round end
- When agents pause at the exchange budget, the conversation says so above the reply card until you reply, instead of going quiet
- Working marks, participant marks, the parent conversation's name, and the sidebar's fold now move when they change instead of appearing or vanishing in one frame, and with reduced motion they change at once
