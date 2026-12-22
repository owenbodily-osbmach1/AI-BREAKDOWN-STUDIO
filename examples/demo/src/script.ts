import fs from "node:fs";
import path from "node:path";
export const root = path.resolve(import.meta.dir, "..");
export const S = JSON.parse(fs.readFileSync(path.join(root, "data/script.json"), "utf8"));
