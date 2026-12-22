# How it works inside

```
project folder ──import──▶ engine ──▶ data folder ◀── server ◀──▶ page
                             ▲                          │
                             └────── AI runner ◀── queue┘
```

- **Server** (`server/server.ts`): Bun, SQLite (`bun:sqlite`), JSON over HTTP, one event stream (`/api/stream`). The routes are the `on(...)` lines in that file.
- **Queue** (`server/jobs.ts`): one running job per video. States: queued, working, rendering, needs_owner, ready, accepted, rejected, failed, cancelled. Stop ends every process of the job (`server/proc.ts`).
- **Engine** (`server/engine/`): the only code that knows the project contract. The server uses it through the `Engine` interface in `server/modules.ts`.
- **Runner** (`server/runner/`): turns notes into edits. All model calls go through `runStep()` in `recorder.ts`, so every call is recorded.
- **Page** (`ui/`): React. State is in `ui/src/lib/store.ts`.

## One note, from Send to Accept

1. The engine makes a private copy of the version (`work/<job>/`) with its own git repository.
2. The prompt gets the note, the frame, the part, its code lines, the rules and the locks. Settings are the first choice, code the second.
3. An agent model edits files in the copy. Other models answer with exact replacements. Neither can run commands.
4. Checks: only code and data files changed, not too much, no new code that starts programs, uses the network or leaves the folder, no new type errors.
5. If a lock may be reached, the person is asked before the build.
6. The project is built in the sandbox. The result is compared with the version before.
7. Each change is tied to its note. A change outside the note's range is marked "not asked for".
8. Accept makes the version current. Reject keeps the reason and sends it with the next try. In a mixed answer the kept notes are built again alone.

## Data folder

`STUDIO_DATA`, or `~/.local/share/ai-video-studio`.

| Path | What |
|---|---|
| `studio.db` | Notes, locks, jobs, versions, rules, scores |
| `token` | The login token. Secret |
| `manifests/<id>.json` | What the Home page and the timeline show |
| `videos/<id>/tree/vN/`, `files/vN.mp4`, `versions/vN.json` | Source, video and settings of each version |
| `videos/<id>/work/` | Private copies of jobs. Safe to delete when no job is open; a mixed answer on an old job then cannot be built |
| `steps/` | Full prompts and answers |
| `made/<id>.json` | The map for "What was made", from `studio-board.json` |
| `cache/` | Small pictures, waveforms and proxies. Made again when missing |

The breakdown of a video is in `manifests/`, `steps/` and `made/`. Each version keeps a full copy of the source that is not linked, so link big folders. The Studio never deletes old versions by itself.

## Settings

Put these in `.env` in the Studio folder, and run the commands from that folder. `.env.example` is a start.

| Variable | Use |
|---|---|
| `STUDIO_PORT` | The port. Default 4481 |
| `STUDIO_DATA` | The data folder |
| `STUDIO_PUBLIC_URL` | The address that `scripts/studio.sh url` prints |
| `STUDIO_CONFIG` | Another path for `studio.config.json` |
| `STUDIO_WHISPER_PY` | Python for dictation |
| `STUDIO_NO_SANDBOX` | 1 = build without the sandbox |
| `STUDIO_ROOTS` | Extra folders with media that the page may use, separated by ":" |
| Names from `apiKeyEnv` and `sandbox.env` | Your keys |

A variable that you set in the shell wins over `.env`. `scripts/studio.sh start` uses a clean environment: from the shell it passes on only the port, the data folder and `PATH`. The systemd unit takes nothing from your shell.

Dictation (hold V) needs a Python environment with `faster-whisper` and its `small.en` model already downloaded. It runs offline on the CPU.

`scripts/ai-video-studio.service` is a systemd user unit. It expects the repository in `~/ai-video-studio`. If your folder has another name, change the two paths in the file before you install it.

## Security

The build runs code that an AI may have changed. These are the fences, and where they end:

- **Writing**: the kernel (Landlock) lets a build write only in its own copy and in `/dev`, which includes the shared memory folder `/dev/shm`.
- **Network**: TCP is blocked unless `studio.json` says `"network": true`. UDP and Unix sockets are not blocked. Through a Unix socket a build can reach services on your computer, such as Docker or systemd, and these can run programs outside the sandbox. **The sandbox stops mistakes, not hostile code.**
- **Reading is not limited.** A build can read any file that you can read. With `"network": true`, or through UDP or a Unix socket, it could send them away. Switch the network on only for a project you trust, and read the diff of AI edits in it.
- **Variables**: a build gets PATH, HOME, LANG, TMPDIR and the names in `sandbox.env`. Nothing else.
- **The text checks** in `server/runner/guards.ts` stop common risky code. They are a second net, not a wall.
- **Importing a project runs its build.** Import only projects you trust.
- The sandbox needs Linux 6.7 or later with Landlock switched on, and glibc. Without it, builds and imports stop with an error. `STUDIO_NO_SANDBOX=1` runs them with all your rights.
- Other systems are not tested. `scripts/studio.sh` and the code that stops a job also use Linux tools and `/proc`. A Linux virtual machine with a new kernel is the safe way.
- **Private videos**: the Studio checks the `where` mark of the model before each AI job. Voice takes use only a voice that `studio.config.json` marks as `local`. If no voice is named and the project has no network, the project uses its own voice. The Studio does not check what your project's own `build` and `takes` commands do with the network.
- The page needs the login token and listens on `127.0.0.1`. To use it from a phone, put a proxy with HTTPS in front, on a private network, and set `STUDIO_PUBLIC_URL`. Do not put it on the open internet.
- Prompts are masked for known key shapes before they are sent and stored. Files that Claude Code opens itself are not masked. Masking can miss a key, so keep keys out of projects.

## Tests

`bun run test`. The engine tests build real small videos. The demo test runs only after `bun install` in `examples/demo`. No test calls a real model.
