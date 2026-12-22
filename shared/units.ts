import type { Change, Job } from "./types";
/** Changes that can only be kept or dropped together. In a notes job that is one note (one commit); in every other job it is the whole job. */
export const unitOf = (j: Pick<Job, "kind" | "changes">, c: Change): string => (j.kind === "notes" && j.changes.every((x) => x.noteId) ? c.noteId! : "all");
export const mates = (j: Pick<Job, "kind" | "changes">, c: Change): Change[] => j.changes.filter((x) => unitOf(j, x) === unitOf(j, c));
