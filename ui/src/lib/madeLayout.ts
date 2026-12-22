// The "What was made" board: where each card goes. Pure code (no React), so it can be checked on its own.
// Left to right: source data → program or model → what it made → shots → tracks → final video.
// Each card sits near the average height of the cards that feed it; cards never overlap. A very tall column wraps into side-by-side columns.
import type { MadeBoard, MadeEdge, MadeLayer, MadeNode } from "@shared/made";

export const LAYERS: MadeLayer[] = ["source", "process", "asset", "shot", "track", "final"];
export const LAYER_LABEL: Record<MadeLayer, string> = { source: "Source data", process: "Program or model", asset: "What it made", shot: "Shots", track: "Tracks", final: "Final video" };
export const LAYER_SUB: Record<MadeLayer, string> = { source: "what it started from", process: "what worked on it", asset: "pictures, 3D, sound, text", shot: "in time order", track: "as on the timeline", final: "the mp4" };

export interface MadeCard { id: string; n: MadeNode; x: number; y: number; w: number; h: number; col: number }
export interface MadeCol { layer: MadeLayer; x: number; w: number; label: string; sub: string }
export interface MadeGraph { nodes: MadeCard[]; edges: MadeEdge[]; cols: MadeCol[]; width: number; height: number }

export const COL_GAP = 96, SUB_GAP = 28, ROW_GAP = 22, MAX_SUBS = 5;
/** The picture area of a card: 16:9 of its width. */
export const thumbH = (w: number) => Math.round((w * 9) / 16);
export const ITEMS_SHOWN = 3;
const AUDIO_KINDS = new Set(["voice", "music", "sfx", "voiceRef", "musicLib", "sfxLib"]);
export const hasAudio = (n: MadeNode) => !!n.audio;
export const isGroup = (n: MadeNode) => (n.items?.length ?? 0) > 1;

/** Card size by layer and content. Text lines and the play button get a fixed room, so the size never depends on the font. */
export function sizeOf(n: MadeNode): { w: number; h: number } {
  const head = 66; // title + one line under it (far away: two lines of big title)
  switch (n.layer) {
    case "process": return { w: 264, h: 118 };
    case "track": return { w: 208, h: 56 };
    case "final": return { w: 420, h: thumbH(420) + 72 };
    case "shot": return { w: 288, h: thumbH(288) + head };
    default: {
      const w = 248, pic = n.thumb ? thumbH(w) : 0, spoken = n.kind === "voice" && (n.items?.[0]?.text || n.items?.[0]?.title) ? 34 : 0, items = isGroup(n) ? Math.min(ITEMS_SHOWN, n.items!.length) * 19 + 8 : 0, play = !n.thumb && (hasAudio(n) || AUDIO_KINDS.has(n.kind)) ? 6 : 0;
      return { w, h: pic + head + spoken + items + play };
    }
  }
}

/** `view`: the size of the screen area (px). Tall columns wrap so the whole board fits it as big as it can. */
export function layoutMade(b: MadeBoard, view: { w: number; h: number } = { w: 1400, h: 640 }): MadeGraph {
  const known = new Set(b.nodes.map((n) => n.id)), edges = b.edges.filter((e) => known.has(e.source) && known.has(e.target) && e.source !== e.target);
  const layerIx = (l: MadeLayer) => LAYERS.indexOf(l), byId = new Map(b.nodes.map((n) => [n.id, n]));
  const preds = new Map<string, string[]>(), succs = new Map<string, string[]>();
  for (const e of edges) { preds.set(e.target, [...(preds.get(e.target) ?? []), e.source]); succs.set(e.source, [...(succs.get(e.source) ?? []), e.target]); }
  const size = new Map(b.nodes.map((n) => [n.id, sizeOf(n)]));
  // lines inside one layer (a program that feeds another program): the fed one goes in a sub-column further right.
  // depth = longest chain of same-layer cards before it, height = after it (a loop is cut off after a few steps)
  const same = edges.filter((e) => byId.get(e.source)!.layer === byId.get(e.target)!.layer);
  const chain = (id: string, next: (id: string) => string[], seen: Set<string> = new Set()): number => { if (seen.has(id) || seen.size > 8) return 0; seen.add(id); const ns = next(id); const d = ns.length ? 1 + Math.max(...ns.map((x) => chain(x, next, new Set(seen)))) : 0; return d; };
  const inPreds = (id: string) => same.filter((e) => e.target === id).map((e) => e.source), inSuccs = (id: string) => same.filter((e) => e.source === id).map((e) => e.target);
  const depth = new Map(b.nodes.map((n) => [n.id, chain(n.id, inPreds)])), below = new Map(b.nodes.map((n) => [n.id, chain(n.id, inSuccs)]));
  const layers = LAYERS.map((l) => b.nodes.filter((n) => n.layer === l));
  const total = (ns: MadeNode[]) => ns.reduce((a, n) => a + size.get(n.id)!.h + ROW_GAP, 0) - (ns.length ? ROW_GAP : 0);
  // the height a column may have before it wraps: the tallest column of the other layers (a tall "What it made" column wraps, the rest set the pace)
  // how tall a column may be before it wraps: try some heights and keep the one that gives the biggest zoom at "fit"
  const totals = layers.map(total), widths = layers.map((ns) => Math.max(0, ...ns.map((n) => size.get(n.id)!.w))), tallest = layers.map((ns) => Math.max(0, ...ns.map((n) => size.get(n.id)!.h)));
  const minSubs = layers.map((ns) => 1 + Math.max(0, ...ns.map((n) => depth.get(n.id)!)));
  const subsFor = (T: number) => totals.map((t, i) => Math.max(minSubs[i], t > T * 1.15 ? Math.min(MAX_SUBS, Math.ceil(t / T)) : 1));
  const zoomFor = (T: number) => { const k = subsFor(T); let W = 0, H = 0; layers.forEach((ns, i) => { if (!ns.length) return; W += k[i] * widths[i] + (k[i] - 1) * SUB_GAP + COL_GAP; H = Math.max(H, totals[i] / k[i] + (k[i] > 1 ? tallest[i] : 0)); }); return Math.min(view.w / Math.max(1, W - COL_GAP), view.h / Math.max(1, H)); };
  let T = Math.max(...totals, 1); for (let t = Math.max(...tallest, 200); t < Math.max(...totals); t += 40) if (zoomFor(t) > zoomFor(T) * 1.01) T = t;
  const subs = subsFor(T);

  // x of each (sub-)column
  const colX: number[][] = []; let x = 0;
  layers.forEach((ns, i) => { const w = Math.max(0, ...ns.map((n) => size.get(n.id)!.w)); const xs: number[] = []; for (let k = 0; k < subs[i]; k++) { xs.push(x); x += w + (k < subs[i] - 1 ? SUB_GAP : 0); } colX.push(xs); if (ns.length) x += COL_GAP; });

  let srcOrder = layers[0].map((n) => n.id);
  let out: MadeCard[] = [];
  for (let pass = 0; pass < 2; pass++) {
    const yOf = new Map<string, number>(); out = [];
    layers.forEach((ns, li) => {
      if (!ns.length) return;
      const items = li === 0 ? srcOrder.map((id) => byId.get(id)!) : ns;
      // where each card wants to be: level with the cards that feed it (only those to its left)
      const want = items.map((n, i) => { const ps = (preds.get(n.id) ?? []).filter((p) => yOf.has(p) && layerIx(byId.get(p)!.layer) < li); return { n, i, c: ps.length ? ps.reduce((a, p) => a + yOf.get(p)!, 0) / ps.length - size.get(n.id)!.h / 2 : NaN }; });
      const keepOrder = li === 0 || items[0].layer === "shot" || items[0].layer === "track";
      if (items[0].layer === "shot") want.sort((a, b) => (a.n.f0 ?? 0) - (b.n.f0 ?? 0) || a.i - b.i);
      else if (!keepOrder) { let last = 0; for (const w of want) { if (Number.isNaN(w.c)) w.c = last; last = w.c; } want.sort((a, b) => a.c - b.c || a.i - b.i); }
      for (const w of want) if (Number.isNaN(w.c)) w.c = 0;
      // share the cards out over the sub-columns: each goes to the one that is least full, so the order top to bottom stays
      const cols: (typeof want)[] = Array.from({ length: subs[li] }, () => []), fill = new Array(subs[li]).fill(0), subOf = new Map<string, number>();
      const order = [...want].sort((a, b) => depth.get(a.n.id)! - depth.get(b.n.id)!);
      for (const w of order) {
        const lo = Math.max(0, ...inPreds(w.n.id).filter((p) => subOf.has(p)).map((p) => subOf.get(p)! + 1)), hi = Math.max(lo, subs[li] - 1 - below.get(w.n.id)!);
        let k = Math.min(lo, subs[li] - 1); for (let j = k + 1; j <= Math.min(hi, subs[li] - 1); j++) if (fill[j] < fill[k] - 1) k = j;
        cols[k].push(w); subOf.set(w.n.id, k); fill[k] += size.get(w.n.id)!.h + ROW_GAP;
      }
      cols.forEach((col, k) => {
        if (!col.length) return;
        // a card fed by a card in a sub-column on its left wants to be level with it too
        if (k > 0) { for (const w of col) { const ps = [...(preds.get(w.n.id) ?? [])].filter((p) => yOf.has(p) && (layerIx(byId.get(p)!.layer) < li || (subOf.get(p) ?? k) < k)); if (ps.length) w.c = ps.reduce((a, p) => a + yOf.get(p)!, 0) / ps.length - size.get(w.n.id)!.h / 2; } }
        if (!keepOrder) col.sort((a, b) => a.c - b.c || a.i - b.i); else col.sort((a, b) => want.indexOf(a) - want.indexOf(b));
        // one stack, no gaps: its top is where the cards, on average, want it (least squares), never above 0
        const off: number[] = []; let o = 0; for (const w of col) { off.push(o); o += size.get(w.n.id)!.h + ROW_GAP; }
        const top0 = li === 0 ? 0 : Math.max(0, col.reduce((a, w, i) => a + w.c - off[i], 0) / col.length);
        col.forEach((w, i) => { const s = size.get(w.n.id)!, y = top0 + off[i]; out.push({ id: w.n.id, n: w.n, x: colX[li][k], y, w: s.w, h: s.h, col: li }); yOf.set(w.n.id, y + s.h / 2); });
      });
    });
    // the source data goes in the order of the programs it feeds, so its lines cross less
    const avg = (id: string) => { const ss = (succs.get(id) ?? []).filter((s) => yOf.has(s)); return ss.length ? ss.reduce((a, s) => a + yOf.get(s)!, 0) / ss.length : Infinity; };
    srcOrder = [...srcOrder].sort((a, b) => avg(a) - avg(b));
  }
  // the final video sits in the middle of the tracks
  const fin = out.filter((c) => c.n.layer === "final"), tracks = out.filter((c) => c.n.layer === "track");
  if (fin.length === 1 && tracks.length) { const mid = (Math.min(...tracks.map((t) => t.y)) + Math.max(...tracks.map((t) => t.y + t.h))) / 2; fin[0].y = Math.max(0, mid - fin[0].h / 2); }

  const cols: MadeCol[] = [];
  layers.forEach((ns, li) => { if (!ns.length) return; const w = Math.max(...ns.map((n) => size.get(n.id)!.w)), xs = colX[li]; cols.push({ layer: LAYERS[li], x: xs[0], w: xs[xs.length - 1] + w - xs[0], label: LAYER_LABEL[LAYERS[li]], sub: LAYER_SUB[LAYERS[li]] }); });
  return { nodes: out, edges, cols, width: x, height: Math.max(0, ...out.map((c) => c.y + c.h)) };
}

/** The cards that stay bright when one is picked. An asset: the shots it is in and the tracks it goes onto (and what made it).
 *  A shot: what is in it and its track. Anything else: its direct neighbours. */
export function related(b: Pick<MadeBoard, "nodes" | "edges">, id: string): Set<string> {
  const n = b.nodes.find((x) => x.id === id), s = new Set([id]);
  if (!n) return s;
  for (const e of b.edges) {
    if (n.layer === "asset") { if (e.source === id && (e.kind === "in" || e.kind === "onto")) s.add(e.target); if (e.target === id && e.kind === "makes") s.add(e.source); }
    else if (e.source === id || e.target === id) s.add(e.source === id ? e.target : e.source);
  }
  return s;
}

/** Frames to "2.3–12.7 s". */
export const secText = (f0: number, f1: number, fps: number) => `${(f0 / fps).toFixed(1)}–${(f1 / fps).toFixed(1)} s`;
