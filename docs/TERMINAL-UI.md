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

## Input line

A glowing left bar and prompt symbol, with the placeholder "What would you like to do?" until you type. Readline still does all editing, history and Ctrl+C/Ctrl+D. The buttons and status sit under the input line on the first screen using plain ANSI cursor movement; when you press Enter the cursor moves below them. After `/clear` they are printed above the input instead.

## Fallbacks

- No Unicode (`ZG_ASCII=1`, old Windows consoles): ASCII borders and symbols, no block-letter title.
- No colour (`NO_COLOR`, mono theme): no escape codes in the layout.
- Narrow or short terminals: smaller layouts, text clipped to the width.

## Known limits

- The terminal cursor shape and blinking are the terminal's own; zg does not change them.
- Buttons are not mouse-clickable.
- The page was checked on Linux only (see the Phase report). Termux, Windows and macOS are unverified.
- If the terminal is resized while the first screen is still showing, the rows under the input may be misplaced until the next prompt.

## Code

`cli/src/ui/welcome/`: `index.ts` (layout, tiers, buttons, tips, status), `art.ts` (logo, block letters), `panel.ts` (boxes, widths), `dock.ts` (input prompt, placeholder, rows under the input).
