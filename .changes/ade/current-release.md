<!-- lervo-release package="@lervo/ade" version="0.27.16" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- A conversation that messages keep arriving in holds less graphics memory, since a new message no longer has the whole window drawn again and nothing is drawn around the window ahead of a scroll it never makes.
- Keep an agent's older conversation when stored conversations reach their size limit, and record every stored conversation the limit removes.
- The window takes the session host's messages as data, so WebKit no longer keeps a script for each message and memory grows less.
