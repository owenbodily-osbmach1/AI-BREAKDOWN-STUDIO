// usage: bun scripts/add-project.ts <project folder>    copy it in, build it once, and list it in the Studio. Run it again to add a version.
import { importProject } from "../server/engine/index.ts";
process.umask(0o077); // prompts and sources are private, as when the server writes them
const dir = process.argv[2]; if (!dir) { console.error("usage: bun scripts/add-project.ts <project folder>"); process.exit(2); }
const ac = new AbortController(); for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => ac.abort());
try {
  const m = await importProject(dir, (s, d) => console.log(d ? `${s}: ${d}` : s), ac.signal), v = m.versions.at(-1)!;
  console.log(`OK  "${m.title}" ${v.id}: ${m.frames} frames, ${m.components.length} parts, ${m.script.length} spoken lines, ${m.steps.length} AI steps (${m.visibility})`);
  for (const w of m.warnings) console.log(`Note: ${w}`);
  if (m.versions.length > 1) console.log(`If the Studio still shows an older version, open Versions and choose "Make current" on ${v.id}.`);
} catch (e) { console.error(`FAILED  ${(e as Error).message}`); process.exit(1); }
