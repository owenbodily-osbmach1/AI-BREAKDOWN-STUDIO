# For the AI assistant

You are here to show one person how their AI made a video, step by step, in the AI Breakdown Studio. After that, you can connect their process so that they can review and fix videos here. Read this file first, then `docs/ADAPT.md`.

## What this is

An app that shows how a video was made, and then helps to review and edit it. It works on a video **project**: any folder with a `studio.json` that says how to build an mp4. The Studio knows nothing about the subject or the tools of the video. All of that belongs in the project folder.

## Your job, in order

1. Run the demo (commands in `README.md`), so you know what a working setup looks like.
2. Do the interview in `docs/ADAPT.md` and look for the record of what the AI did. Write the answers to `PROCESS.md` in this folder (git ignores it). Show it to the person and get a yes before you write code.
3. Connect their video at level 1: the finished mp4, its parts, and the AI steps with their prompts. Import it, check it, and let them see the breakdown. For many people this is the goal.
4. If they also want to change the video here, go up one level at a time. After each level, import again and check it.
5. For AI edits, set up `studio.config.json` for the models they have.

## Rules

- **Change the project, not the Studio.** Most needs are met by `studio.json`, `out/timeline.json` and the build script. Change `server/` or `ui/` only when the contract cannot express what they need, and say so first.
- Work on a copy of their project until they agree to change the original. A good place is `projects/<name>/` in this folder: git ignores it. Do not move or rename it later, because an id belongs to one folder.
- Never put a key in a file that git tracks. Keys go in `.env`. Only the variable *name* goes in `studio.json` (`sandbox.env`) or `studio.config.json` (`apiKeyEnv`).
- A new video is `"visibility": "private"` unless they say that a cloud model may see it. This setting controls the Studio, not you. If you run in the cloud, ask before you read private files or chat logs.
- Do not invent provenance. If you do not know which prompt or model made a part, leave it out. Never write a prompt from memory or from the result.
- Calls that cost money (video, image or voice APIs) need a cache in the project and a yes from the person. See "Paid steps" in `docs/ADAPT.md`.
- Never print the login link in a log or a chat. Let the person run `scripts/studio.sh url` in their own terminal.

## Commands

| Command | Use |
|---|---|
| `bun scripts/add-project.ts <folder>` | Import a project, or add a version after you changed its folder |
| `scripts/studio.sh start\|stop\|status\|url` | Run the Studio |
| `bun run typecheck`, `bun run test` | Check the server. `(cd ui && bun run typecheck)` checks the page. The tests build real videos and can take some minutes |
| `bun run ui` | Build the page again after a change in `ui/` |
| `bun run scan --history` | Look for keys and personal data before sharing |

Run these in the Studio folder. For experiments, use another data folder and port. Set both in the shell, so that every command uses the same ones:

```bash
export STUDIO_DATA=/tmp/try STUDIO_PORT=4599
```

## Check an import without a browser

The API needs the login token. This reads it from the file and does not print it. Replace `my-video` with the id in `studio.json`.

```bash
api() { curl -s -H "Authorization: Bearer $(cat "${STUDIO_DATA:-${XDG_DATA_HOME:-$HOME/.local/share}/ai-video-studio}/token")" "http://127.0.0.1:${STUDIO_PORT:-4481}$1"; }
api /api/videos                         # all videos
api /api/videos/my-video                # parts (components) with their stepIds, script lines, AI steps
api /api/steps/my-video-script          # one step with its full prompt and answer
api /api/videos/my-video/made           # the Board. "gaps" lists what is missing or left out
```

The Studio puts the video id in front of each step id: step `script` becomes `my-video-script`. Check that every part has the `stepIds` you gave it. The import prints a `Note:` line for a part that names an unknown step, and for a step without a `start`. Correct both.

## Where things are

| Path | What |
|---|---|
| `examples/demo/` | A complete project: every control, exact comparison, voice takes, stills. Copy ideas from here |
| `examples/starter/` | The smallest adapter: wraps one finished mp4. Start here |
| `server/engine/` | Reads the contract, runs builds in the sandbox, keeps versions, compares |
| `server/runner/` | AI jobs: prompts, edits, checks, locks. Prompt texts are in `templates/*.md` |
| `server/jobs.ts`, `server/server.ts` | The queue and the HTTP routes |
| `shared/types.ts` | The data types that everything uses |
| `ui/src/` | The page (React, Tailwind) |

## Done means

For the breakdown (level 1):

- The import ends with `OK`, and its counts of parts, spoken lines and AI steps are right.
- The page shows the video with its parts on the timeline. A click on a part shows its prompt, or says that no step is recorded.
- `PROCESS.md` matches what you built.

For editing (level 2 and up), also:

- One direct edit (for example a caption text) gives a new version where **only** the expected frames changed.
- One AI note on that video works from Send to Accept, if they want AI edits. This calls a model, so ask first.
