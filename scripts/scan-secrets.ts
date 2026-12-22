// usage: bun scripts/scan-secrets.ts [folder] [--history]    looks for keys, addresses and home folders before you share this folder
// Your own words (names, places, project names): one per line in .scan-words (not in git). Exit code 1 = something was found.
import fs from "node:fs";
import path from "node:path";
import { mask } from "../server/ingest/mask.ts";
const args = process.argv.slice(2), root = path.resolve(args.find((a) => !a.startsWith("--")) ?? path.join(import.meta.dir, "..")), wf = path.join(root, ".scan-words");
const words = fs.existsSync(wf) ? fs.readFileSync(wf, "utf8").split("\n").map((w) => w.trim()).filter(Boolean) : [];
// a word of up to 3 letters counts only at the start of a word, else it is found by chance inside other words
const own = words.length ? new RegExp(words.map((w) => (w.length < 4 ? "(?<![a-z0-9])" : "") + w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "i") : null;
const RULES: [string, RegExp][] = [
  ["key or token", /\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|xox[abprs]-[\w-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[\w-]{30,}|hf_[A-Za-z0-9]{20,}|glpat-[\w-]{16,}|gsk_\w{20,}|(?:sk|rk|pk)_live_\w{16,}|npm_[A-Za-z0-9]{30,}|tskey-[\w-]{16,}|(?:xai|pplx)-[A-Za-z0-9]{20,}|\d{8,10}:AA[\w-]{25,}|SG\.[\w-]{16,}\.[\w-]{16,})/],
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/], ["login token", /\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{5,}/],
  ["password in an address", /\b[a-z][a-z0-9+.-]*:\/\/[^\s:\/@"'`]*:[^\s@\/"'`$]{3,}@(?![\w.-]*\.test\b)/i], ["password or key", /\b[A-Z0-9_]*(?:PASSWORD|SECRET|TOKEN|API_KEY)=["']?(?![$<{\/])(?=[^\s"']*\d)[^\s"'`;&|)]{8,}/],
  // the part after "@" is a host name; not name@2x.png, not a package version, not the reserved example names
  ["email address", /\b[\w.+-]+@(?!example\.|localhost|[\w.-]+\.(?:test|example|invalid)\b|\d)(?:[\w-]+\.)+(?!(?:png|jpe?g|webp|gif|svg)\b)[a-z]{2,}\b/i],
  ["home folder", /(?:\/home|\/Users|[A-Z]:\\{1,2}Users)[\/\\]{1,2}(?!user\b|\[)[a-z][\w.-]+|(?<=[\/"'\s])-(?:home|Users)-(?!user\b)[a-z][\w-]+/i], ["private network address", /\b(?:10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+)\b/], ["private host name", /\b[\w-]+\.ts\.net\b|:\/\/[\w-]+\.(?:local|lan|internal|home)\b/i],
];
let found = 0, looked = 0; const say = (where: string, what: string, line: string) => { found++; console.log(`${where}  ${what}: ${mask(line.trim()).slice(0, 140)}`); };
function look(where: string, text: string) {
  looked++; text.split("\n").forEach((x, i) => { const l = x.replace(/sha\d{3}-[\w+/]{40,}=*/g, ""); // the checksums in a lock file are random letters
    for (const [what, re] of RULES) if (re.test(l)) say(`${where}:${i + 1}`, what, l); if (own?.test(l)) say(`${where}:${i + 1}`, "one of your words", l); });
}
const git = (...a: string[]) => { const p = Bun.spawnSync(["git", "-C", root, ...a], { maxBuffer: 1e9 }); if (p.exitCode) throw new Error(`git ${a[0]}: ${p.stderr}`); return p.stdout.toString(); };
// what git would share: tracked files and new files that .gitignore does not leave out
for (const f of git("ls-files", "-co", "--exclude-standard", "-z").split("\0").filter(Boolean)) {
  const p = path.join(root, f); if (f === ".scan-words") { say(f, "your private word list would be shared", "take it out of git: git rm --cached .scan-words"); continue; } if (own?.test(f)) say(f, "file name", f);
  const st = fs.lstatSync(p, { throwIfNoEntry: false }); if (st?.isSymbolicLink()) { look(f, fs.readlinkSync(p)); continue; } if (!st?.isFile()) continue; // git shares only the target text of a link
  const b = fs.readFileSync(p); if (b.subarray(0, 8000).includes(0)) { // the readable text inside a picture, sound or other binary file: runs of 6 characters or more, also when each one is followed by a zero byte
    const s = b.toString("latin1"), runs = (x: string) => x.match(/[\x20-\x7e]{6,}/g) ?? [], text = [...runs(s), ...runs(s.replace(/([\x20-\x7e])\0/g, "$1"))].join("\n"); looked++;
    for (const [what, re] of RULES) if (re.test(text)) say(f, `${what} inside a binary file`, text.match(re)![0]);
    const w = words.find((w) => w.length > 4 && text.toLowerCase().includes(w.toLowerCase())); if (w) say(f, "one of your words inside a binary file", w); continue;
  }
  look(f, b.toString("utf8"));
}
if (args.includes("--history")) look("history", git("log", "--all", "-p", "--format=commit %H%nauthor %an <%ae>%ncommitter %cn <%ce>%n%B"));
console.log(found ? `${found} found in ${looked} files. Check each line.` : `OK: nothing found in ${looked} files${words.length ? ` (${words.length} of your own words checked too)` : ". Add your own names to .scan-words to check those too"}.`);
process.exit(found ? 1 : 0);
