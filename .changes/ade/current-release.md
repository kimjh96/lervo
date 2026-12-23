<!-- lervo-release package="@lervo/ade" version="0.27.15" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- An open conversation holds less graphics memory, since each message is drawn on its own instead of into one surface as wide as the window.
- Changing conversations holds less graphics memory, since neither the conversation's pane nor its bottom fade is drawn as a picture as large as the window while the views cross.
- Check the real app before installing while another app covers its window
