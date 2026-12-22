import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { setModels, setTimeZone } from "@shared/models";
import { App } from "./App";

// Names and places of the models come first, so no label changes after the first draw
await fetch("/api/config", { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null)).then((c) => { if (c) { setModels(c.models); setTimeZone(c.timeZone); } }).catch(() => {});
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
