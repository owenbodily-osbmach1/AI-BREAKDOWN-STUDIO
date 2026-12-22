# AI Breakdown Studio

See how your AI made a video, step by step. Then review it and fix it.

A finished AI video hides its own story: which prompt wrote the script, which model made a shot, which file holds a caption. This local web app puts the video next to that record. Click a part of the video and see the prompt, the model, the files and the settings behind it. Then write a note where something is wrong. An AI can change the project in a private copy, and you accept or reject the result.

**It does not make videos, and it cannot guess how a video was made.** You bring the video and what you still have: prompts, chat logs, scripts, code. Your AI assistant helps you to put them in order. What nobody recorded shows as "not recorded".

## Try the demo

You need:

- Linux with kernel 6.7 or later (check with `uname -r`) and glibc, as in Ubuntu, Debian or Fedora
- [Bun](https://bun.sh) (tested with 1.3)
- git, curl, and ffmpeg with ffprobe and the libx264 encoder

The demo has a synthetic picture, voice and music. It needs no AI model and no account.

```bash
git clone https://github.com/owenbodily-osbmach1/AI-BREAKDOWN-STUDIO.git
cd AI-BREAKDOWN-STUDIO
bun install
bun run ui                              # builds the web page
(cd examples/demo && bun install)
bun scripts/add-project.ts examples/demo
scripts/studio.sh start
scripts/studio.sh url                   # the login link: treat it like a password
```

The import ends with a line that starts with `OK`. Open the login link in a browser on the same computer and choose the demo. Then:

1. Open **Board**. "What was made" shows what the video is built from. "Who made it" shows the AI steps and their prompts.
2. Click a part on the timeline and open **Inspect**. "How the AI made it" shows the step behind that part. The demo's two steps are example data.
3. Change a caption in **Inspect** and compare the old and the new version. This uses no AI.

`scripts/studio.sh stop` stops the Studio.

## Break down your own video

Open this folder in Claude Code or a similar AI assistant and say:

> Read AGENTS.md. Then interview me about how I made my video, and show me its breakdown in the Studio.

The assistant asks you some questions, collects the prompts and files that still exist, and connects your video. A finished mp4 is enough to start. To change the video from the Studio, you also need a script that builds it from its sources. The assistant can help you to write one later.

Your assistant reads your project to do this. If it runs in the cloud, what it reads goes to its provider. The Studio's "private" setting does not control your assistant.

To do it by hand, follow [docs/ADAPT.md](docs/ADAPT.md).

## What it does

| Part | What you get | Needs an AI model? |
|---|---|---|
| Board | A map of sources, tools, AI steps, parts and the final video | No |
| Inspect | For each part: its prompt, model, values, and code line | No |
| Notes and locks | Mark a moment, a part or a box. Lock what is right | No |
| Direct controls | Text, captions, colours, music level, pauses, voice takes | No, but the project must support each control |
| Versions and Compare | Old and new side by side, at the frames that changed | No |
| AI edits | An AI does what your note says. It asks first if it may reach a locked part | Yes |
| Model tests | Two models or prompts on the same job, without names until you pick | Yes |

## Where your data goes

The Studio has no account and no tracking. It listens on `127.0.0.1` only and keeps its data on your computer. It sends project data to an AI model only when you start an AI job: when you send notes, run a step again, rewrite a line or start a model test.

- An AI job can send the note, a frame of the video, the script, values, your rules, and code or data files of the project. Claude Code can read any text file in the private copy.
- The job uses the model that you choose from `studio.config.json`. Without that file, the Studio uses the list in `studio.config.example.json`, which has Claude models first.
- A video is **private** unless its `studio.json` says `"visibility": "public"`. The Studio does not send a private video to a model that is marked `cloud`. "Public" only means that a cloud model may see it. Nothing is published.
- You mark each model as `cloud` or `local`. The Studio trusts that mark.
- The project's own commands are your code. If you give them network access, they can send data, also for a private video. Without it, TCP is blocked, but UDP and Unix sockets are not.

AI edits use Claude Code with your own login, or any server with an OpenAI-style API. See [docs/ADAPT.md](docs/ADAPT.md#4-models).

## Limits

- Tested on Linux only. The build sandbox uses the Linux kernel. On macOS and Windows, builds and imports are refused by default. See [Security](docs/ARCHITECTURE.md#security).
- An import runs the project's build command, and an AI edit can change that code. The build sandbox stops mistakes, not hostile code: a build can read your files, and it can reach services on your computer, such as Docker or systemd, that run programs outside the sandbox. Import only projects that you trust, and read the diff of AI edits.
- Before you share your own copy, run `bun run scan --history`. It finds common keys and personal data, but not all.

## Documents

- [AGENTS.md](AGENTS.md): where an AI assistant starts
- [docs/ADAPT.md](docs/ADAPT.md): break a video into steps and connect it
- [docs/PROJECT-CONTRACT.md](docs/PROJECT-CONTRACT.md): the files a video project must have
- [docs/RECIPES.md](docs/RECIPES.md): Remotion, Blender, ComfyUI, video APIs, Python
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the Studio works inside

MIT licence.
