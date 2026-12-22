import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { EyeOff, Film, Hourglass, LoaderCircle } from "lucide-react";
import type { VideoSummary } from "@shared/types";
import { Button } from "@/components/ui/button";
import { Skel, useMedia, VIEW_ONLY } from "./bits";
import { api, ApiError, mediaUrl, stream } from "@/lib/api";
import { many, ts } from "@/lib/util";

/** A view-only video cannot be changed here, so it is watched, not reviewed. */
const act = (v: { state: string; editable: boolean }) => (v.state !== "done" ? "Open" : v.editable ? "Review" : "Watch");
const word = (s: string) => ({ done: "Ready to review", polish: "Being polished", building: "Being built" })[s] ?? s[0]?.toUpperCase() + s.slice(1);
type Row = VideoSummary & { waitingJobs?: number; aiJobs?: number; directJobs?: number };
export function Home() {
  const [list, set] = useState<Row[] | null>(null), [err, setErr] = useState<ApiError | null>(null), [ready, setReady] = useState<Record<string, number>>({}), phone = useMedia("(max-width: 699px)");
  const load = useCallback(() => api<Row[]>("/api/videos").then((v) => { set(v); setErr(null); }).catch(setErr), []);
  useEffect(() => { document.title = "AI Breakdown Studio"; void load(); return stream((e) => { if (e.type === "video" && (e.data as { media?: string } | undefined)?.media === "ready") setReady((r) => ({ ...r, [e.id]: (r[e.id] ?? 0) + 1 })); if (e.type !== "log") void load(); }, () => {}); }, [load]);
  const rows = list?.slice().sort((a, b) => Number(a.visibility === "private") - Number(b.visibility === "private") || Number(b.editable) - Number(a.editable));
  return (
    <main className="mx-auto min-h-dvh max-w-3xl px-4 py-8 sm:py-12">
      <p className="mb-3 text-xs font-medium text-sky-300">AI Breakdown Studio</p>
      <h1 className="text-lg font-semibold">Your videos</h1>
      <p className="mt-1 text-sm text-zinc-400">{list?.length === 0 ? "See how an AI made a video, part by part, and fix what is wrong." : phone ? "Pick one, watch it, and type a note when something is wrong." : "Pick one, watch it, and press N when something is wrong."}</p>
      <div className="mt-6">
        {err && <div role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm"><span>{err.message}</span><Button variant="outline" size="sm" onClick={load}>Try again</Button></div>}
        {!list && !err && <Skel rows={5} />}
        {list?.length === 0 && <div data-novideos className="space-y-4 rounded-lg border border-zinc-800 p-4 text-sm text-zinc-300">
          <p className="font-medium text-zinc-100">No videos yet</p>
          <div><p>To see how it works, add the demo. Run this in a terminal, in the folder of the Studio, then reload this page:</p><pre className="num mt-1.5 overflow-x-auto rounded-md bg-zinc-950 p-2.5 text-xs text-zinc-200">{"(cd examples/demo && bun install)\nbun scripts/add-project.ts examples/demo"}</pre></div>
          <div><p>To add your own video, open the folder of the Studio in your AI assistant and say:</p><pre className="num mt-1.5 rounded-md bg-zinc-950 p-2.5 text-xs whitespace-pre-wrap text-zinc-200">Read AGENTS.md. Then interview me about how I make videos, and adapt this Studio to my process.</pre></div>
        </div>}
        <ul className="divide-y divide-zinc-800/80">
          {rows?.map((v, i) => {
            const hidden = phone && v.visibility === "private";
            return (
              <li key={v.id} data-video={v.id} className="flex items-center gap-4 py-3">
                <Thumb v={v} hidden={v.visibility === "private"} again={ready[v.id] ?? 0} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-base font-medium">{v.title}</div>
                  <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-zinc-400">
                    <span>{v.current} · {ts(v.frames, v.fps)}</span><span data-status>{!v.editable && v.state === "done" ? "Ready to watch" : word(v.state)}</span>
                    {v.openNotes > 0 && <span className="text-rose-300">{many(v.openNotes, "open note")}</span>}
                    {(v.waitingJobs ?? 0) > 0 && <span data-runs="waiting" className="flex items-center gap-1 text-amber-300"><Hourglass className="size-3" />Waits for you</span>}
                    {(v.aiJobs ?? 0) > 0 && <span data-runs="ai" className="flex items-center gap-1 text-violet-300"><LoaderCircle className="size-3 animate-spin" />AI is working</span>}
                    {(v.directJobs ?? 0) > 0 && <span data-runs="working" className="flex items-center gap-1 text-violet-300"><LoaderCircle className="size-3 animate-spin" />A change is being built</span>}
                    {!v.editable && v.visibility === "public" && <span data-viewonly title={VIEW_ONLY}>View only · the Studio cannot rebuild it yet</span>}
                    {v.visibility === "private" && <span className="flex items-center gap-1"><EyeOff className="size-3" />Private</span>}
                  </div>
                </div>
                {hidden ? <span className="max-w-24 text-right text-xs text-zinc-500">Open on the computer</span> : <Button asChild variant={i === 0 ? "default" : "outline"} className="h-11 min-w-20 sm:h-8"><a href={`#/v/${encodeURIComponent(v.id)}`} aria-label={`${act(v)} ${v.title}`}>{act(v)}</a></Button>}
              </li>
            );
          })}
        </ul>
      </div>
    </main>
  );
}
/** The poster. At the first start the server still makes it: a spinner shows that, and the picture fills in by itself (retry, and again when the server says the media is ready). */
function Thumb({ v, hidden, again }: { v: VideoSummary; hidden: boolean; again: number }) {
  const [st, set] = useState<"wait" | "ok" | "bad">("wait"), [n, setN] = useState(0), tries = useRef(0);
  useEffect(() => { if (again) { tries.current = 0; set("wait"); setN((x) => x + 1); } }, [again]);
  useEffect(() => { if (st !== "bad" || tries.current >= 60) return; const t = setTimeout(() => { tries.current++; set("wait"); setN((x) => x + 1); }, 5000); return () => clearTimeout(t); }, [st]);
  const src = `${mediaUrl(v.id, v.current, "poster.jpg")}${n ? `?n=${n}` : ""}`;
  return <div data-thumb={st} title={st === "ok" ? undefined : st === "wait" ? "Preparing the picture" : "No picture yet"} className="relative flex h-16 w-9 shrink-0 items-center justify-center overflow-hidden rounded-md bg-zinc-800 text-zinc-500">{hidden ? <EyeOff className="size-4" /> : <>
    {st !== "ok" && (st === "bad" && tries.current >= 60 ? <Film className="size-4" /> : <LoaderCircle aria-label="Preparing the picture" className="size-4 animate-spin" />)}
    <img key={src} alt="" src={src} onLoad={() => set("ok")} onError={() => set("bad")} className={cn("absolute inset-0 size-full object-cover", st !== "ok" && "invisible")} /></>}</div>;
}
