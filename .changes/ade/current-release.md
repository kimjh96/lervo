<!-- lervo-release package="@lervo/ade" version="0.27.27" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- Draw the status line's press, its meta words, and its scrolling list with shared interface components, and the question line's dot with the shared status dot; nothing looks different.
- Opening a long conversation and scrolling up at once no longer pulls the rows back when you reach the top.
- Scrolling a conversation takes less work: the rows already in view are no longer drawn again at each step
