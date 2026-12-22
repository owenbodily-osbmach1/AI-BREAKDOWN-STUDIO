// Level 1 adapter: wraps one finished video, so you can watch it, take notes and lock ranges. It changes nothing yet.
// Put your file here as input.mp4 and name its parts in parts.json. Then replace the copy below with your real build, step by step (docs/ADAPT.md).
import fs from "node:fs";
fs.copyFileSync("input.mp4", "out/final.mp4");

const p = Bun.spawnSync(["ffprobe", "-v", "error", "-count_packets", "-select_streams", "v:0", "-show_entries", "stream=width,height,r_frame_rate,nb_read_packets", "-of", "json", "out/final.mp4"]);
if (p.exitCode) throw new Error(String(p.stderr));
const s = JSON.parse(String(p.stdout)).streams[0], [a, b] = s.r_frame_rate.split("/").map(Number), fps = a / b, frames = Number(s.nb_read_packets), f = (sec: number) => Math.min(frames, Math.round(sec * fps));
const { parts, script } = JSON.parse(fs.readFileSync("parts.json", "utf8"));
const at = ({ from, to, ...x }: any) => ({ ...x, f0: Math.min(f(from), frames - 1), f1: Math.max(f(from) + 1, f(to)) });
fs.writeFileSync("out/timeline.json", JSON.stringify({ fps, w: s.width, h: s.height, frames, script: script.map(at), components: parts.map((x: any) => ({ files: [{ path: "parts.json", role: "data" }], ...at(x) })) }));
