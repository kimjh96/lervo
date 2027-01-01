<!-- lervo-release package="@lervo/ade" version="0.27.39" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- A conversation stands still at its end when you push on with a trackpad. It no longer leaps up and comes back.
- A conversation that gets a question just as you open it no longer stays blank until you scroll.
- Build Lervo with the native compiler of TypeScript 7; the shipped JavaScript has the same bytes as before.
- Keep an open conversation from drawing again each time an agent in another conversation reports what it is doing
- Keep in the record of each scroll how long the conversation's own drawing took in each frame, so a frame that stands still can be told from other work of the page.
- Lervo's checks of its screens run beside each other and wait for the screen itself, so a release waits less for them. Nothing you see or do in the app changes.
- Lervo's own checks of its screens finish sooner before a release. Nothing you see or do in the app changes.
- Opening a long conversation peaks lower in memory than in 0.27.38, whose install its memory check stopped: a message that opens no longer moves the lines above it by parts of a pixel.
- What an agent writes as a conversation fades in now waits for the fade to end, so the messages no longer jump under it.
