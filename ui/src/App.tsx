import { useEffect, useState } from "react";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Home } from "@/components/Home";
import { useMedia } from "@/components/bits";
import { Editor } from "@/components/Editor";
import { useSlot } from "@/lib/slot";

const read = () => { const m = location.hash.match(/^#\/v\/([^/?]+)/); return m ? decodeURIComponent(m[1]) : null; };
export function App() {
  const [id, set] = useState(read);
  useEffect(() => { const f = () => set(read()); addEventListener("hashchange", f); return () => removeEventListener("hashchange", f); }, []);
  const phone = useMedia("(max-width: 699px)"), slot = useSlot(), bar = !!id && !phone && !!slot && slot.width >= 240; // in the editor: one short toast in the top bar
  return (<TooltipProvider delayDuration={350}>{id ? <Editor key={id} id={id} /> : <Home />}{bar ? <Toaster key="bar" position="top-left" offset={{ top: 5, left: slot!.left + 8 }} visibleToasts={1} duration={4500} style={{ "--width": `${Math.min(440, slot!.width - 16)}px` } as React.CSSProperties} toastOptions={{ classNames: { toast: "cn-toast !min-h-0 !py-1 !pr-1.5 !pl-3 !gap-2", content: "!flex-row !items-baseline !gap-2 min-w-0 flex-1", title: "shrink-0 whitespace-nowrap", description: "truncate !text-xs" } }} />
    : <Toaster key="free" position={phone ? "top-center" : "bottom-right"} offset={{ bottom: 24, right: 16 }} mobileOffset={{ top: 52 }} duration={phone ? 2500 : 4500} />}</TooltipProvider>);
}
