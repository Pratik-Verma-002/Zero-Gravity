# Custom commands and `zg run`

## Custom prompt commands

A Markdown file is a reusable prompt.

| File | Command |
| --- | --- |
| `<zg config folder>/commands/review.md` | `/review` (all projects) |
| `<project>/.zg/commands/team/release.md` | `/team/release` (this project; wins over a global one of the same name) |

```markdown
---
description: Fix a bug
---
Please fix this bug and explain the cause: $ARGUMENTS
```

Then `/fix the login redirect` sends the filled-in text to the AI as your message.

- `$ARGUMENTS` is everything typed after the name. `$1`..`$9` are words (quotes group words); the highest-numbered placeholder takes the rest. With no placeholder, typed text is added after a blank line. Text you type is never scanned for placeholders again.
- `/commands` lists them; `/commands reload` re-reads the files. Commands also appear in the `/` suggestion panel.
- Names: lower-case letters, digits, `-`, `_`, folders up to 3 deep. Built-in commands cannot be replaced. Files over 64 KB, empty files, links and more than 200 commands are skipped, and `/commands` says why.
- A command file is **never executed**: there is no shell injection and no file inclusion. The text is a prompt, and whatever the AI then wants to do still goes through the usual approvals.
- Sending is explicit: typing `/name` is your action. Unknown `/words` are still never sent as messages.

## `zg run`

`zg run "question"` sends one prompt and prints the reply; `cat file | zg run "summarize this"` adds piped text (up to 200 KB). Text only: no tools, no file changes, no screen control. `--model <name>` overrides the model for one run. Needs a provider (`zg provider setup`).

## `@file` mentions

Write `@src/app.ts` or `@src/app.ts#10-20` in a message (or in a custom command's arguments) and zg attaches that file, or those lines, for the AI.

- Files are read through zg's normal project rules: inside the project only, protected files (`.env`, keys) are refused, size limits apply. A refused path is reported and the message is still sent.
- At most 5 files and 100 KB in total per message. The files are fenced and labelled as data, not instructions.
- E-mail addresses and `@words` that are not paths are left alone.
- The attached text becomes part of the message, so it is also in the saved session if session saving is on.
- Not yet: `@` autocomplete in the input box.
