<!-- lervo-release package="@lervo/ade" version="0.27.32" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- A refused start shows its code and the words that explain it at once, in one line that never changes afterwards, because those words load before a start can be refused.
- An agent that never rests has its provider started again between two turns when it still runs on outdated settings, such as a fixed compaction window, with the same conversation and every waiting message kept
- Keep a start's words, images, and files until Lervo has answered, so an app that ends meanwhile brings them back and says that the work may already exist, and keep a sent reply's images in the same case
- Keep every unsent draft whole, however many or long they are, and say on the card, with its code, when the app has no room to save it.
- Keep saying that a work may already exist when a refused start is opened into a card whose own start was cut off or got no answer.
- Keep saying, after Lervo restarts, that a start which got no answer may already exist, until the draft in the start card is sent or changed.
- Keep the words, images, and files of a sent reply or start when the app ends while they move between the card and the message on its way, also in a storage too full to hold them twice.
- Name a start that failed while another view was open under New work, with its code, and open it with its words, images, and files, also after a restart. Say that work may exist when no answer came.
- Open every message about work that could not start with its code, and say in each one what Lervo could not do.
- Say what a Lervo command did in words that also hold when it changed nothing
- Say what the agent did when it decided again when an owner rule is shown
- Show the code first in every failure text that names one, also when a conversation could not be removed, and say plainly that a draft is not saved.
- The app keeps a record of each time Jump to latest shows and for how long, so a blink at the end of a conversation can be counted on this Mac.
- The record of a scroll holds where the page stood just before each frame was due, so a hitch on screen can be told from a late reading.
