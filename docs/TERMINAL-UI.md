# Terminal welcome screen

What `zg` shows when you start an interactive chat, and how it is built. Written after the reference-image task; it only describes what exists.

## Layouts

| Layout | When | What you get |
| --- | --- | --- |
| full | 76+ columns and 26+ rows (or rows unknown) | left sidebar with three icons, logo, big block-letter title, tagline, gold-to-blue rule, welcome panel, features and Quick Tips side by side |
| medium | 40+ columns and 20+ rows | one-line title, welcome panel, features (two columns if wide enough, one line if short), Quick Tips |
| compact | below that | the plain startup text, wrapped to fit |

All layouts end with the input line, five buttons and a status line. Piped input (not a terminal) always gets the plain startup text.

## Buttons

A terminal that reads lines cannot be clicked, so each button shows the command it stands for. Type the command:

| Button | Action |
| --- | --- |
| Ask AI | just type your question |
| Manage Project | `/project` |
| Run Command | `/exec` |
| Explore Features | `/help` |
| View Docs | `/links` |

Quick Tips lists only commands that exist: `/help`, `/provider`, `/project`, `/links`. A test checks every tip and button against the real command list.

## Status line

Driven by the real provider state: connected, failed, not yet checked, missing key (names the environment variable), or no provider yet.

## Composer (the input box)

On a terminal, input is a bordered box with the provider and model at the top right and the shortcuts under it. It is a small raw-mode editor in `cli/src/ui/composer/`; piped input still uses plain readline.

| Key | Action |
| --- | --- |
| Enter | send |
| Ctrl+J or Alt+Enter | new line (a trailing `\` plus Enter also continues the message) |
| paste | kept as text with its line breaks (bracketed paste); escape codes are dropped |
| Up / Down | move between lines; at the first or last line they recall earlier messages |
| Left / Right, Home / End, Ctrl+A / Ctrl+E | move |
| Ctrl+Left / Right or Alt+B / Alt+F | move by word |
| Backspace, Delete, Ctrl+W, Ctrl+U, Ctrl+K | delete character, word, to line start, to line end |
| Ctrl+C | cancel a running request; otherwise clear the box; on an empty box, exit |
| Ctrl+D | exit when the box is empty |

### Slash command suggestions

Typing `/` opens a panel above the box listing the commands with their descriptions. It filters as you type (`/d` lists the commands that start with d; aliases such as `/new` and `/quit` match too), highlights the matched letters, and shows "No matching commands" when nothing fits. Up/Down choose, Tab completes the name and adds a space, Enter on a suggestion fills it in (Enter again runs it), Esc closes the panel. After a space the panel hides, because you are typing arguments.

Other commands that fit the same flow: `/model`, `/connect`, `/provider`, `/clear` (also `/new`), `/compact`, `/sessions`, `/settings` (read-only), `/exit`.

A sent message stays on screen as a quiet copy of the box. The buttons and status shown on the first screen sit under the box until the first message is sent.

## Fallbacks

- No Unicode (`ZG_ASCII=1`, old Windows consoles): ASCII borders and symbols, no block-letter title.
- No colour (`NO_COLOR`, mono theme): no escape codes in the layout.
- Narrow or short terminals: smaller layouts, text clipped to the width.

## Known limits

- The terminal cursor shape and blinking are the terminal's own; zg does not change them.
- Buttons are not mouse-clickable.
- The page was checked on Linux only (see the Phase report). Termux, Windows and macOS are unverified.
- If the terminal is resized while the box is showing, the box is redrawn at the new width; lines that already wrapped above it may look cut.
- Shift+Enter cannot be told apart from Enter in most terminals, so use Ctrl+J or Alt+Enter for a new line.
- Wide characters (for example CJK) can make the box border look uneven; the box counts every character as one column.

## Code

`cli/src/ui/welcome/`: `index.ts` (layout, tiers, buttons, tips, status), `art.ts` (logo, block letters), `panel.ts` (boxes, widths), and `composer/` (`buffer.ts` editing, `suggest.ts` slash filtering, `render.ts` the box and panel, `composer.ts` keys and redraw).
