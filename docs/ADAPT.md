# Break a video into steps and connect it

Goal: find out how a video was made, write it down as small steps with clear inputs and outputs, and show those steps in the Studio. The video does not have to be rebuilt for this. Editing comes later, if the person wants it.

## 1. Interview

Ask one or two questions at a time. Ask to see a real finished video and its folder: files answer more than words do. Skip what the files already tell you.

**The video**
1. What do you make, for whom, and where does it go? (length, shape, how often)
2. Show me one that you are happy with. What makes it good?
3. What do you fix most often after the first version? *(This decides which controls matter first.)*

**The process**, from the first idea to the finished file
4. What starts a video: an idea, a product, footage, data?
5. What happens next? Ask "and then?" until the file is posted.
6. For each step: which tool or model, by hand or by code, how long, what does it cost?
7. Which files does each step leave behind, and where?
8. Where do you decide something by eye or ear? *(These become review points in the Studio. Do not automate them away.)*

**Limits**
9. What must never change? (logo, voice, facts, legal text)
10. May a cloud AI see this video? Which models and keys do you have?
11. Which steps cost money or take longer than a few minutes?

### Find the record of what the AI did

Look for the real prompts, models and times. Ask before you open chat logs: they can hold private things. Take only what belongs to this video.

| Where to look | What it can hold |
|---|---|
| Prompt files, notes, logs and JSON files in the project folder | Prompts, model names, seeds |
| The git history of the project | Which step wrote which file, and when |
| Claude Code sessions: `~/.claude/projects/<folder path with dashes>/*.jsonl` | Prompts, answers, model, times, files written. One JSON object per line. The format can change between versions |
| Exported chats, and the history page of a video, image or voice service | Prompts, model, settings. The person exports or copies them |
| PNG files from ComfyUI | The workflow is usually inside the file's metadata |

If a prompt is lost, say so. Do not write a likely one.

## 2. Write PROCESS.md

One row per step. Use the person's own words for the names. Most videos fit this frame. Remove rows that do not apply and add what is missing.

| Step | Input | Tool | Output file | By hand? | Time, cost | How to change one part |
|---|---|---|---|---|---|---|
| Idea | | | | | | |
| Script | | | `data/script.json` | | | edit one line |
| Voice | script | | one file per line | | | new take of one line |
| Pictures or clips | script | | one file per shot | | | new version of one shot |
| Captions | voice times | | drawn in the build | | | text or style |
| Music and sound | | | `audio/` | | | file, level, start |
| Assembly | all above | | `out/final.mp4` | | | the build script |

Then answer three questions below the table:

- **What are the parts?** List what the person would point at: "that shot", "that caption", "the third line".
- **Which steps are repeatable?** A step is repeatable when the same input gives the same file.
- **Which steps are not?** AI clips, hand-made edits and downloads. Keep their *result* in the project as a source file. The build then uses the file and never makes it again.

Show the table and get a yes. Fix the process on paper first: it is the cheapest place.

## 3. Connect it, level by level

Each level is useful alone. Stop at the level that is enough.

| Level | What to do | What the person gets |
|---|---|---|
| 1. See | Copy `examples/starter`, put in the mp4, name the parts, write `ai-steps.json` | The breakdown: which step and prompt made which part. Also notes and locks |
| 2. Build | `commands.build` really makes the mp4 from sources | AI notes that change the video, versions, compare |
| 3. Parts | The build writes all parts with file and line | Click a part, see its values, the AI finds the right code |
| 4. Controls | The build reads `overrides.json` | Text, colours, music and pauses with no AI |
| 5. Voice | A `takes` command | New takes of one line, new words |
| 6. Exact | A `plan` command with frame hashes | The exact changed frames before a build, fewer lock questions |

At level 1 the starter's build only copies the mp4. AI notes cannot change the picture yet. Say this to the person.

### Level 1, step by step

1. In the Studio folder, copy the starter and the video:

   ```bash
   mkdir -p projects
   cp -r examples/starter projects/tea
   cp /path/to/finished.mp4 projects/tea/input.mp4
   ```

2. In `projects/tea/studio.json`, set `id` and `title`. The id is permanent.
3. Copy the files that the steps made (script, prompts, code) into the folder, so that the breakdown can show them.
4. In `parts.json`, name what the person would point at. Times are seconds. `stepIds` says which steps made the part.

   ```json
   {
     "script": [
       { "n": 1, "spoken": "A kettle heats the water.", "from": 0.2, "to": 1.8 }
     ],
     "parts": [
       { "id": "shot:kettle", "kind": "shot", "label": "Kettle", "from": 0, "to": 2, "stepIds": ["kettle"],
         "files": [{ "path": "data/shots.json", "line": 1, "role": "data" }] },
       { "id": "voice:1", "kind": "voice", "label": "Line 1", "line": 1, "from": 0.2, "to": 1.8, "stepIds": ["script"], "controls": [] }
     ]
   }
   ```

5. Write `ai-steps.json`, one entry per AI call or agent run:

   ```json
   [
     { "id": "script", "role": "script", "title": "Write the script", "model": "text-model-a",
       "start": "2026-02-01T10:00:00Z", "promptText": "The exact prompt.", "outputText": "The exact answer.",
       "filesWritten": ["data/script.json"] },
     { "id": "kettle", "role": "other", "title": "Make the kettle clip", "model": "video-model-b", "parentId": "script",
       "start": "2026-02-01T10:05:00Z", "promptText": "The exact prompt.", "outputText": "Saved clips/kettle.mp4", "scope": "part" }
   ]
   ```

6. Import, and start the Studio if it does not run:

   ```bash
   bun scripts/add-project.ts projects/tea
   scripts/studio.sh start
   ```

7. Check the result as in "Check an import without a browser" in `AGENTS.md`. In the page, "Who made it" on the **Board** shows the steps, and a click on a part opens its prompt under **Inspect**.
8. For the map under "What was made", add a `studio-board.json`. It shows sources and tools that are not parts of the video. Without it, the Board shows only the parts.

All fields are in [PROJECT-CONTRACT.md](PROJECT-CONTRACT.md). After a change in the folder, import again.

### How to move an existing pipeline to level 2

1. Collect everything the video needs in one folder. Big media can stay a link (`"link"` in `studio.json`).
2. Write one build script that goes from those files to `out/final.mp4` with no questions and no clicks.
3. Remove absolute paths. The build runs in a copy of the folder.
4. Move values that are typed into code (words, colours, times) to one data file.
5. Run the build twice. If the two results differ, find out why. Common causes: random numbers without a seed, the date, and model calls inside the build.

### If the final edit is made by hand

Use the exported file at level 1. For the parts that repeat each time (captions, titles, end card), offer to move only those into a build that draws on top of the export. That gives level 4 for those parts, and the hand edit stays as it is.

## Paid steps

A build can run many times. It must never pay twice for the same thing.

1. Keep each paid result as a file in the project, named by a hash of its request (model, prompt, seed, size).
2. The build looks for that file first. If it is missing, the build **stops** with a message that names the shot.
3. A separate script, run by the person, makes missing results.

The sandbox blocks TCP by default, so a forgotten API call fails instead of costing money. Do not switch the network on only to make an error go away.

## 4. Models

Copy `studio.config.example.json` to `studio.config.json` and keep only what the person has.

- `claude-cli`: Claude Code with its own login. It edits files itself. This is the best choice for code changes.
- `openai`: any `/v1/chat/completions` server, local or in the cloud. It gets the file text and answers with edits.
- `voice`: a name that your `takes` command understands.
- `where` decides if private videos may use it. A server on your own network is `local`. A paid API is `cloud`, even when its address looks local through a proxy. The Studio cannot check this.

Fields of an `openai` model: `url` (the address without `/v1`), `served` (the model name to send, if it is not the `id`), `apiKeyEnv` (the name of the variable with the key), `images` (true if it can see pictures), `parallel` (requests at the same time, default 1).

```json
{ "id": "my-model", "label": "My model", "kind": "openai", "where": "cloud", "url": "https://api.example.com", "apiKeyEnv": "MY_MODEL_API_KEY", "images": true }
```

Put the key in `.env` in the Studio folder. The first model in the list that a video may use and that answers is the usual one. Restart the Studio after a change: `scripts/studio.sh stop`, then `start`. `api /api/models` (see `AGENTS.md`) shows which models answer, and why not.

The Studio starts Claude Code with the flags `--restricted` and `--safe-mode`. If a job fails because of an unknown option, update Claude Code.

## 5. Make it theirs

- Prompts for AI edits: `server/runner/templates/*.md`. Parts between `@part` lines are left out when a value is missing.
- House rules ("no exclamation marks", "logo stays top left"): the person adds them in the app under Rules. They go into every AI prompt.
- Names and colours of the page: `ui/src/index.css`, `ui/index.html`.
- A part that fits no kind: use the nearest one (`graphic` for anything drawn on top, `shot` for anything below) before you add a new kind in `shared/types.ts`.
