<!-- lervo-release package="@lervo/ade" version="0.27.19" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- An installed session host takes over while agents work, without cutting a running turn.
- Every part of the app names the same version again, so the next release can be prepared. Nothing in the app behaves differently.
- Old conversations take less disk: Lervo compresses what an agent's conversation carried from earlier sessions and keeps it within 512 MiB. Every message stays; only past that limit is the oldest tool output dropped.
- The app keeps a bounded local record of conversation view moves that no reader made, with numbers only and no conversation text
- The record of a conversation view that moved by itself no longer waits without end for another Lervo app that stopped while writing it, and a line cut short no longer spoils the next one.
