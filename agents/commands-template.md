<!-- cairnboard-skill {{version}} -->
# Cairnboard commands

`cairn` stands for the full command under "How to run" in `SKILL.md`. Optional flags: `cairn help <command>`.

Placeholders are single arguments: `<card-id>`, `<project-id>`, `<note-id>`, `<research-id>`, `<date>` (YYYY-MM-DD),
`<text>`, `<query>`, `<column>`, `<n>` (one-based), `<path>`, `<revision>` and `<trash-id>` (from trash list). Replace
them with actual values and keep the single quotes. A value that starts with `-` needs the joined form,
`--title='-1 bug'`; a comment that starts with `-` goes through `--body -`. Restore requires an existing trash item;
undo requires an undoable history record.

{{reference}}
