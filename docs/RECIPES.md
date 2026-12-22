# Recipes for common tools

Starting points, not tested adapters. Only `examples/demo` and `examples/starter` are run by the tests or by hand in this repository. Check the current documentation of each tool.

The pattern is always the same: **make expensive things once and keep the files. Build the video from the files.**

## AI clips from a video API

- `data/shots.json`: one entry per shot with prompt, model, seed, length and the chosen clip file.
- `clips/`: the downloaded clips, in git-ignored storage and in `"link"`.
- `scripts/make-clip.ts <shot>`: the only code that calls the API. The person runs it.
- Build: trim each clip and join them with ffmpeg, then draw captions and titles on top.
- Show the prompt in `props` of each shot, with `files` at its line in `data/shots.json`.
- "Make this shot darker" can be a grade in the build, which is free. "Another camera angle" needs a new clip: the AI changes the prompt, and the person runs the script.

## Remotion or another React renderer

- Build: a small script that runs the renderer's command with `overrides.json` as input props, then writes `out/timeline.json` from the same data that the composition uses.
- Put scene times in one data file. Both the composition and the timeline read it.
- The renderer starts a browser and a local server. The sandbox blocks TCP, so set `"network": true` for this project and read the security part of `ARCHITECTURE.md`.
- Stills: the renderer's single-frame command.

## Blender

- Render each shot to a folder of frames or a lossless file. Key it by a hash of the scene file and the camera settings, so an unchanged shot is not rendered again.
- Put scene files in `"slow"`: the person then sees stills before the long render.
- Python scripts that set up the scene are easier for an AI to change than a `.blend` file.

## ComfyUI

- Keep the workflow JSON in the project, with prompt and seed in a data file.
- A separate script sends the workflow and stores the result, as with a video API.
- Record model names, versions and seeds in `props`.

## Python (MoviePy, OpenCV, manim)

- `"build": ["python3", "build.py"]`. Use the full command of a virtual environment through a link inside the project, for example `"link": [".venv"]` and `[".venv/bin/python", "build.py"]`.
- Write `timeline.json` at the end of the same script that places the clips.

## Text-to-speech

- One file per script line. The `takes` command makes new ones and never overwrites the old.
- Word times: from the voice tool if it gives them, else from speech recognition with timestamps.
- A cloned voice needs the permission of the person who owns it.

## Footage and talking head

- `"link"` the raw footage. Keep the cuts as a list: file, start, end.
- Each cut is a `shot`. The transcript gives `script`, with the original sound as `wav`.

## An editor export (Premiere, Resolve, CapCut)

- Start at level 1 (see `ADAPT.md`) with the exported file. If the editor can export markers or an edit list, turn it into `parts.json`.
