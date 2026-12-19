<!-- lervo-release package="@lervo/ade" version="0.27.9" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A capture of the ADE window keeps a frame only when the shell reads, from the webview itself, that the page keeps its state in memory apart from your own window
- A conversation's formatting or image viewer that fails to load now shows plain text and one failure line with its code and Restart, instead of leaving the window blank.
- A window the ADE opens for a measurement or a capture keeps its page state in memory apart from your own window, and opens in the light or dark appearance its scenario names without changing the system appearance
- After an install, the session host moves to the installed build on its own once no agent's turn or other work is running, and the sidebar states that it restarted.
- On macOS, the first click on an inactive Lervo window now acts on what it lands on instead of only bringing the window forward.
- The start screen loads rarely used views on first use, 2,209 gzip bytes under its budget, and names where one could not load
