import { useSyncExternalStore } from "react";
/** The empty middle of the editor's top bar. Toasts are shown there, so they never cover the script, the video or a control. */
let rect: { left: number; width: number } | null = null;
const subs = new Set<() => void>();
export function setSlot(r: { left: number; width: number } | null) { if (r?.left === rect?.left && r?.width === rect?.width) return; rect = r; subs.forEach((s) => s()); }
export const useSlot = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => rect);
