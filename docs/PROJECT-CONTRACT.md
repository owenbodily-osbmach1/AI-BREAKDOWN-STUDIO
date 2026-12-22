# The project contract

A project is a folder with a `studio.json`, in any language. The Studio copies the folder, runs `commands.build` inside the copy, and reads `out/final.mp4` and `out/timeline.json`. `examples/demo` uses most of this page.

## studio.json

```jsonc
{
  "schema": 1,
  "id": "my-video",                 // lower case, digits, "-". Permanent
  "title": "My video",
  "visibility": "private",          // private (default): never sent to a cloud model. public: any model
  "editable": true,                 // false: watch and take notes only
  "fonts": ["Inter Bold"],          // caption fonts that the build knows; empty hides the font control
  "commands": {
    "build":  ["bun", "src/build.ts"],                     // needed
    "plan":   ["bun", "src/build.ts", "--plan"],           // optional
    "stills": ["bun", "src/build.ts", "--stills", "{frames}", "--out", "{out}"],
    "takes":  ["bun", "src/voice.ts", "--line", "{line}", "--n", "{n}", "--text", "{text}", "--engine", "{engine}", "--out", "{out}"]
  },
  "output": { "video": "out/final.mp4", "timeline": "out/timeline.json" },
  "link": ["footage"],              // big folders: linked, not copied. An AI edit cannot change them
  "ignore": ["drafts/**"],          // not copied
  "slow": ["scenes/**"],            // a change here shows stills and asks before the long render
  "estimateS": 60,                  // build time to show before the first build
  "compare": { "picture": 12, "sound": 0.01 },   // tolerance when there are no hashes
  "sandbox": { "network": false, "env": [] }     // env: NAMES of variables the build needs
}
```

(Real JSON has no comments.)

- Commands are lists of words. No shell runs them. `{name}` is replaced. An unset `{engine}` is removed together with the `--flag` before it.
- The `node_modules` at the top of the project is always linked. `out/`, `.git` and `.env*` are never copied.
- A command writes only inside its folder. A line `studio: some words` on stdout shows as progress.
- Exit code 0 means it worked. The last lines of output are shown when it did not.

## What the Studio writes into the copy

Read these files in the build. They may be missing or `{}`. An AI edit cannot change them directly.

**`overrides.json`**: what the person set with the direct controls. Support what makes sense and ignore the rest.

```ts
{
  captions?: { font?, sizePx?, color?, keyColor?, y? /* 0 to 1 */, animation? /* pop | none | fade */, text?: { [captionId]: string } },
  graphics?: { [graphicId]: { text?, dx?, dy?, scale?, color?, hide? } },
  music?:    { file? /* inside the project */, gain?, startS? },
  gaps?:     { [line]: seconds before the line },
  lines?:    { [line]: new spoken words },
  takes?:    { [line]: take id },            // the file is in studio-takes.json
  grade?:    { brightness?, contrast?, saturation? /* 1 = no change */, warmth? /* -1 to 1 */ }
}
```

**`studio-takes.json`**: `{ "2": { "id": "t2-1-ab12cd", "file": "studio-takes/t2-1-ab12cd.wav" } }`.

A control that the build ignores looks broken to the person. Remove it from the part with `"controls": []`.

## out/timeline.json

Times are whole frames. `f1` is the first frame after the part. Paths are relative to the project.

```jsonc
{
  "fps": 30, "w": 1080, "h": 1920, "frames": 900,
  "script": [
    { "n": 1, "spoken": "The words.", "f0": 9, "f1": 60, "wav": "voice/line-1.wav",
      "words": [{ "w": "The", "s": 0.3, "e": 0.5 }],                      // optional, seconds from the start of the VIDEO
      "takes": [{ "id": "line1", "file": "voice/line-1.wav", "chosen": true }] }   // optional
  ],
  "components": [
    { "id": "shot:opening", "kind": "shot", "label": "Opening", "f0": 0, "f1": 76,
      "files": [{ "path": "src/draw.ts", "line": 21, "role": "code" }],
      "props": { "camera": "slow push in" }, "stepIds": ["picture"] }
  ],
  "recipe": [{ "key": "voice", "label": "Voice", "value": "Read by me" }],   // optional summary rows
  "facts": [{ "id": "f1", "claim": "...", "source": "...", "lines": [1] }],   // optional
  "frameHashes": ["..."], "soundHashes": ["..."]                             // optional, one text per frame
}
```

| `kind` | Use for | Direct controls (default) |
|---|---|---|
| `shot` | The main picture: a clip, a scene, a drawing | none |
| `model` | A 3D object inside a shot | none |
| `graphic` | Text or a drawing on top of the picture | text, size, colour, position |
| `caption` | The spoken words on screen | text, style |
| `voice` | One spoken line (`line` = its number) | take, words, pause before |
| `music` | A song | file, level, start |
| `sfx` | A sound effect | none |

- **Ids are permanent.** Notes, locks and settings use them. Take them from the meaning (`shot:opening`), not from a counter that moves.
- `files` with a `line` is what lets the AI go to the right place. It is the most useful optional field.
- A `props` value can be plain, or `{ "v": 40, "how": "file", "src": { "path": "...", "line": 3 } }`. `how` is `file`, `ai`, `logged` or `missing`.
- `props.gapBeforeS` on a voice part gives the pause control its present value.
- Voice files must be outside `out/`, because `out/` is made new in each build.
- `recipe` keys: idea, hook, voice, captions, font, animation, lighting, render, music, sfx, models3d, data, checks, lead.

## The optional commands

**`plan`** writes the same `out/timeline.json` with `frameHashes` and `soundHashes`, but makes no video. A hash must change when, and only when, that frame changes. Hash the raw pixels, or everything that decides them. `build` must write the same hashes. If a hash is wrong, a change is hidden from the person, so leave hashes out when you are not sure. Without them the Studio compares the decoded videos, and asks about every lock before an AI edit.

**`stills`** writes `{out}/<frame>.jpg` for each number in `{frames}` (`0,45,90`).

**`takes`** writes `{n}` sound files into `{out}` and a `takes.json`: `[{ "file": "take-1.wav", "engine": "my-voice", "seed": 7, "ok": true, "lenS": 2.1 }]`. Set `ok` to false when a check, for example speech recognition, hears other words.

## Optional files

**`ai-steps.json`**: how the video was made, one entry per AI call or agent run. This is the source of the breakdown. Known key shapes are masked at import, but check the file yourself too.

```json
[{ "id": "script", "role": "script", "title": "Write the script", "model": "model-id", "harness": "chat",
   "start": "2026-01-05T10:00:00Z", "end": "2026-01-05T10:01:00Z", "ms": 60000,
   "promptText": "...", "outputText": "...", "filesRead": [], "filesWritten": ["data/script.json"], "parentId": "other-id" }]
```

Almost nothing in this file is checked, so read the result after the import. A part points at its steps with `stepIds`. An unknown id there is left out, and the import prints a `Note:` about it.

| Field | Meaning |
|---|---|
| `id` | Letters, digits, `.`, `_`, `:`, `-`. The Studio puts `<video id>-` in front of it |
| `role` | script, research, voice, 3d, code, edit, review, fix, other |
| `scope` | How specific the prompt was: `video` (default), `file` or `part`. A part shows its most specific step first |
| `model`, `harness` | The model, and the tool that ran it. "not recorded" if missing |
| `start`, `end` | ISO times. **Always give `start`**: without it the page shows the time of the import, which is wrong. The import prints a `Note:` |
| `ms`, `tokens` | Work time, and `{ "in", "out", "cacheRead", "cacheWrite" }`. Leave out what you do not know |
| `promptText`, `systemText`, `outputText` | The exact texts. An empty answer gets a red mark, "The answer is empty". For a picture or a clip, name the file that came out |
| `promptState` | Leave out when the prompt is exact. Else `cut`, `template`, `rebuilt` or `missing`: the page then warns about it |
| `status` | ok (default), failed, cancelled |
| `parentId` | The step that started this one |
| `edits` | Code changes: `[{ "file", "before", "after", "componentIds": ["shot:opening"] }]` |

"Cloud" or "own computer" is shown for a model that is in `studio.config.json`. Other models show "not recorded", except names with "claude", which count as cloud.

**`studio-board.json`**: the "What was made" map: sources, programs and the lines between them. The parts, tracks and final video are added by the Studio. Copy the demo's file, or start with this:

```json
{ "schema": 1, "videoId": "my-video",
  "nodes": [
    { "id": "src:script", "layer": "source", "kind": "script", "title": "Script", "what": "The spoken lines.",
      "files": [{ "path": "data/script.json", "role": "data" }] },
    { "id": "proc:clips", "layer": "process", "kind": "llm", "title": "Video model", "what": "Made the clips from prompts.",
      "stepIds": ["kettle"] }
  ],
  "edges": [{ "source": "src:script", "target": "proc:clips", "kind": "feeds" }, { "source": "proc:clips", "target": "shot:kettle", "kind": "makes" }],
  "assets": { "@voice": { "how": "Read by me." } },
  "gaps": ["The music source was not recorded."] }
```

- `schema`, `videoId`, `nodes` and `edges` are needed. Every node needs `id`, `layer`, `kind`, `title` and `what`.
- `layer`: source, process or asset.
- `kind` of a source: imagery, mapData, facts, script, voiceRef, musicLib, sfxLib, font. Of a process: blender, render3d, overlay, tts, mix, mux, count, llm, code. Of an asset: model3d, mapLayer, voice, music, sfx, text, captions, frames. For any AI model that is not a voice, use `llm`.
- `stepIds` are the ids from `ai-steps.json`.
- `edges` go from source to process (`feeds`) and from process to what it made (`makes`). A line to a node that does not exist is left out and named under `gaps` in the API answer.
- `assets` describes parts that the Studio adds: `@voice`, `@music`, `@sfx`, `@captions`, `@text`, or the id of one part.

All fields: `Recipe` in `server/made.ts`. Shot pictures are made at import. For a picture of another box, put `<id with "-" for other characters>.jpg` in the data folder under `cache/made/<video id>/`.

**`ACTIONS.jsonl`**: a live log for long AI work, shown on the Board under "AI actions". The Studio reads it from your own project folder (or a folder inside it), not from the copy, and does not mask it. `examples/demo/ACTIONS.jsonl` is a small example. One JSON object per line: `ts` (ISO time), `phase`, `actor` (a model id), `action`, `input`, `output`, `files` (list), `ok`, `ms`.

## Import

`bun scripts/add-project.ts <folder>` copies, builds and lists the project. Run it again after you edit the folder yourself: that adds a version. If the current version was made in the Studio, open Versions and choose "Make current" to see the new one. One id belongs to one folder: if you move the folder, the import is refused. Changes made in the Studio stay in the Studio. The source of version N is in the data folder at `videos/<id>/tree/vN/`; copy it from there when you want it back in your own folder.
