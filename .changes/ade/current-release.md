<!-- lervo-release package="@lervo/ade" version="0.27.21" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- A conversation says in a quiet line when an agent checked decision differences or kept two decisions as they are.
- A measuring run whose report is too large ends at once with that reason, instead of waiting as if the app never finished
- Opening a conversation with several agents shows what they said together, which takes far less memory than showing each one as it arrived.
- Opening the app draws the Lervo mark in a picture of the mark's size instead of the window's, so the interface's memory peaks lower at launch; the mark looks and fades as before.
- Say in the diagnostics log whether an installed session host did not start, refused, or did not answer
- Show a notice when Lervo kept an older save of a file, with the place it is kept
- Start the core link's test programs from files no other test holds open; the app itself is unchanged.
- The workers of a test run that was cut off now end with it, also while the AI keeps a helper program of its own running.
- Use less processor time and memory while an agent works, by drawing its breathing ring apart from the rest of the window
