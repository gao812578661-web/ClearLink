import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { MiniView } from "./components/MiniView";
import "./styles/globals.css";

const winKind = (window as unknown as { __SR_WINDOW_KIND__?: string }).__SR_WINDOW_KIND__;
const tauriLabel = (
  window as unknown as {
    __TAURI_INTERNALS__?: { metadata?: { currentWindow?: { label?: string } } };
  }
).__TAURI_INTERNALS__?.metadata?.currentWindow?.label;

const isMiniWindow =
  typeof window !== "undefined" &&
  (winKind === "mini" ||
    tauriLabel === "mini" ||
    window.location.search.includes("mini"));

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {isMiniWindow ? <MiniView /> : <App />}
  </React.StrictMode>
);
