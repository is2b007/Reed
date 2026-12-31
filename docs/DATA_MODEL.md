# Reed data model

## Ownership

`Project → Level? → Scene → Conversation → DialogueNode`

- A project owns an ordered set of IETF BCP 47 language tags, a default writing language, cast, declared variables, database partitions, review baselines, and global version history. Reed ships an offline game-language catalog but permits custom and private-use tags.
- A level is an optional organizational container.
- A scene freezes its slug-derived Line-ID prefix and stores an external `beatRef`: the path of its story note in the writer's notes folder, without the `.md` ending.
- Story notes themselves are not in the database or the project. They are the writer's own Markdown files, such as an Obsidian vault, and stay the only copy. The desktop editor reads and writes those files through `@reed/core` (`notes.ts`), which refuses anything that is not a Markdown file inside the chosen folder. The folder is a setting of each computer. MCP, the CLI, and Remote Agent Access do not reach it.
- Saving a note compares it with the file first. Changes to different paragraphs are put together; when both sides changed the same paragraph, the file is left alone, the writer's version is kept, and the editor asks. Replaced versions are kept in the application's own data folder. Everything that was not edited stays the same byte for byte.
- A conversation maps one-to-one to a Pixel Crushers conversation and is an optimistic-concurrency aggregate.
- A node is `start`, `line`, `choice`, or `group`. Text is stored separately per language so graph structure and content can change independently.
- Links can target another conversation and store an explicit priority.
- A scene may also own a storyboard: an ordered list of shots, which are watched, and play blocks, which are played.

## Permanent identifiers

- Every non-START line receives an immutable `{scene-prefix}-{10 hex characters}` Line ID.
- Every character and declared variable receives a permanent numeric ID.
- Every conversation receives a permanent numeric ID inside its persisted database partition.
- Every entry receives a permanent numeric ID inside its conversation; START is always entry `0`.
- Export never recomputes these mappings. This protects localization, audio filenames, cross-links, and Unity saved-game references.

## Storyboards

Every storyboard item belongs to one scene and one named part of it. Items of the same part always stay together. A label such as `B4` or `P2` is unique inside its scene and is the name people use for a shot.

- `seconds` is the length of a shot. For a play block it is an estimate, and exports mark it as one. Empty means the item takes no time of its own.
- `lineIds` holds permanent Line IDs in speaking order. Validation reports `STORYBOARD_LINE_MISSING` when a line has left the script.
- A `|` in a line's text marks where a long subtitle changes to its next piece. The storyboard hides the mark, and its film shows the pieces one after the other. Exports keep the text as written.
- An item has two picture slots, `picture` and `drawing`, and remembers which one to show. Images are copied into `storyboard/<scene>/` inside the project, named by content, and never overwritten. The database stores only the relative path.
- Drawings made on a tablet arrive through the Git branch `reed-drawings` and fill the drawing slot. See [Android architecture](ANDROID_ARCHITECTURE.md#storyboard-drawings).
- The export contains the `storyboard` field only when at least one item exists, so projects without storyboards still open in Reed 0.2.3 and older. Those versions refuse a project that has one.

## Faces

A line and a storyboard item can each hold `faces`: who changes their face, to which one, and how many seconds after the line or shot begins. The face stays until that person's next one. Lines carry the faces that go with words, so they move with the voice; shots carry those of silent moments.

- A face is one lower-case word. Reed offers eleven to start with (`neutral`, `happy`, `laugh`, `sad`, `grief`, `angry`, `afraid`, `surprised`, `determined`, `worried`, `tender`); any other name works too.
- Pictures of faces live in `storyboard/faces/<character ID>/`, one for each face, and show up wherever a face is chosen. Add them with `reed add-faces`.
- The export contains `faces` only where a face changes, so projects without them still open in older versions. Those versions refuse a project that has them.

## Production states

Text: `placeholder → draft → polished → edited → final`, plus `rework`.

Voice: `none → placeholder → recorded → processed → final`, plus `rework`.

Agents may author only through Polished. Edited and Final are human states. Final text and links require explicit force to reopen. Editing text at Recorded or later sets voice to Rework, and so does editing the spoken language of a line with a placeholder voice; changing Final dialogue sets line status to Rework.

## Concurrency and history

SQLite uses WAL, foreign keys, full synchronization, short immediate transactions, and a busy timeout. Every mutation increments its project or conversation version and appends the before/after change to `mutation_log`. Passing `expectedVersion` makes a stale write fail with the mutations since that version instead of overwriting newer work.

The editor polls the change sequence and reloads external MCP/CLI changes. Review approval creates a named SQLite snapshot and records the mutation sequence as the next review baseline.

## Project JSON

`exports/reed-project.json` is a stable, sorted representation for Git review and interchange. It is not a parallel writable store. SQLite remains canonical.
