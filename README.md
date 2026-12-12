> [!NOTE]
> This is not associated with Mojang


# Minecraft Bedrock Command Simulator

A web-based simulator that recreates the **Minecraft Bedrock Edition command interface** —
dark translucent chat overlay, Minecraft-style fonts, live autocomplete and command
validation — powered entirely by the [`mojang-commands.json`](mojang-commands.json) file
in this repository.

> This is a simulator: commands are validated and previewed, never executed in a real
> Minecraft world. It runs fully static — no backend — so it works on **GitHub Pages**.

> Command data is updated for **Minecraft Bedrock Edition 1.26.70.23 Preview**.

## Disclaimer

This is an **unofficial, fan-made** project for educational and entertainment purposes.
It is **not** associated with, endorsed by, or affiliated with **Mojang Studios** or
**Microsoft** in any way. *Minecraft* is a trademark of Mojang Studios; references to
Minecraft and Mojang are used here for identification purposes only. This project ships
no Mojang assets — the pixel font is [Monocraft](https://github.com/IdreesInc/Monocraft)
(OFL-1.1) and the backdrop is AI-generated artwork.

## Features

- **In-game look & feel** — translucent chat over a voxel world backdrop, Monocraft
  pixel font, Minecraft-style buttons, green `Successful` / red syntax errors.
- **Command database** — `mojang-commands.json` is the *single source of truth*.
  It is fetched and parsed at runtime; command names, aliases, descriptions, overloads,
  arguments and enum values all come from the file. Nothing is hardcoded or invented.
- **Command input** — `/`-prefixed input with a Send button, Enter to send, and the
  submitted command preserved verbatim in every chat-history entry.
- **Execution feedback** — valid commands show **Successful** in green next to the exact
  submitted command; invalid commands get a Minecraft-style red error
  (`Syntax error at "x": expected <itemName: Item>.`, `Unknown command: "x"`, …)
  together with a usage line derived from the file.
- **Advanced autocomplete** — real-time suggestions while typing: commands, aliases,
  subcommands, enum keywords and target selectors, every row clickable.
  Clicking inserts at the correct cursor position (replace the current word, or append
  the next argument when the word is already complete) for sequential command building:
  `/give` → click `@p` → `/give @p` → item suggestions appear → click `apple` → …
  Matching follows the in-game suggestion box: values also match on their word parts, so
  `eg` suggests `egg` *and* `spawn_egg`, `skele` suggests `skeleton` *and*
  `wither_skeleton` (direct prefixes rank first).
  Nested `execute … run <command>` chains autocomplete recursively.
- **Ghost template** — like the in-game input, grey `<player> <itemName> [amount] …`
  template text shows what the current command expects next.
- **Chat history** — every submission is its own clearly separated entry, auto-scrolled,
  fully text-selectable and copyable (selection is never disabled anywhere).
- **Clear Chat** — visible button with a confirmation dialog (`Cancel` / `Clear`).
  `Clear` empties the history but never touches the command input.
- **Keyboard controls** — `Enter` send · `↑`/`↓` autocomplete selection, or command
  history (sticky once started) · `Tab` complete the selected suggestion ·
  `Esc` close autocomplete. Normal cursor movement/editing always works.
- **Mobile friendly** — responsive layout, tap-to-complete suggestions, `enterkeyhint`
  send key, no zoom on focus.

## Using the command database

`mojang-commands.json` has this shape:

```jsonc
{
  "name": "mojang-commands",
  "module_type": "commands",
  "command_enums": [
    { "name": "Item", "values": [ { "value": "apple" }, … ] },   // 229 enums
    …
  ],
  "commands": [
    {
      "name": "give",
      "aliases": [ { "name": "tp" }, … ],
      "description": "Gives an item to a player.",
      "permission_level": 1,
      "requires_cheats": true,
      "overloads": [
        { "name": "1", "params": [
            { "name": "player",   "type": { "name": "SELECTION" }, "is_optional": false },
            { "name": "itemName", "type": { "name": "ITEM" },      "is_optional": false },
            { "name": "amount",   "type": { "name": "INT" },       "is_optional": true  },
            …
        ] }
      ]
    },
    …
  ]
}
```

A parameter type that matches a `command_enums` name (case-insensitively) is a
constrained literal — only values listed in the file are suggested and accepted
(identifiers with/without the `minecraft:` prefix are treated as equal).
Types with no matching enum are builtin free-form types (`INT`, `VAL`, `POSITION`,
`RAWTEXT`, `JSON_OBJECT`, …): they accept any syntactically plausible value and are
never given fabricated suggestions — only the selectors `@p @a @s @e @r` (target
arguments, as in the in-game UI), scoreboard operator symbols, and the literal `run`
keyword (the file's own `Option_Run` enum) are offered, since those are fixed parts of
the command grammar. Enums with an empty value list (`ScoreboardObjectives`,
`GameTestName`, `GameTestTag`, `TagValues`) hold runtime-defined names, so they accept
any single word.

`POSITION` / `POSITION_FLOAT` are matched as exactly three coordinate tokens
(`x y z`, each accepting `1`, `~-1`, `^0.5`, …); `RAWTEXT` / `MESSAGE_ROOT` consume the
rest of the line; `JSON_OBJECT` and `BLOCK_STATE_ARRAY` consume a balanced `{ … }` /
`[ … ]` group. Optional parameters may be omitted; overloads are disambiguated by their
literal keywords (e.g. `time` → `add` | `set` | `query` | `pause` | `resume` | `of`).

Missing, malformed or unsupported data degrades gracefully: broken entries are skipped,
an empty enum behaves as free text, and if the file cannot be fetched at all the UI
explains the problem in chat and disables validation instead of crashing.

## Running locally

Any static file server works — the app must be served over HTTP(S) so
`mojang-commands.json` can be fetched (opening `index.html` via `file://` will not work):

```bash
python3 -m http.server 8080
# then open http://localhost:8080
```

For **GitHub Pages**: push this repository and enable Pages on the default branch —
the site is plain HTML/CSS/JS with relative paths and needs no build step.

## Project structure

```
index.html            page shell (chat screen, input bar, dialog)
css/style.css         Minecraft-style interface styles
js/main.js            boot: load database, start UI, graceful failure handling
js/command-db.js      fetch + parse + normalize mojang-commands.json
js/engine.js          tokenizer, overload matcher, validator, suggestions
js/ui.js              chat log, autocomplete panel, ghost text, keyboard, dialog
mojang-commands.json  command database (single source of truth)
assets/bg.jpg         voxel world backdrop
fonts/                Monocraft (OFL-1.1) + license
```

## Testing

The engine and UI were tested against the real database: validation samples for all
**280 overloads** of every command, plus DOM-level tests covering clickable
suggestions and sequential building (`/give` → `@p` → `apple`), Tab/↑/↓/Esc keyboard
controls, history navigation, error and success entries, and the Clear Chat dialog.

## Credits

- Command data: `mojang-commands.json` (Minecraft Bedrock Edition command definitions).
- Font: [Monocraft](https://github.com/IdreesInc/Monocraft) by IdreesInc, SIL Open Font
  License 1.1 (see `fonts/Monocraft-LICENSE.txt`).
- Backdrop image is AI-generated artwork in a voxel style, not a Minecraft screenshot.
