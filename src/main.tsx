import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { MiniView } from "./components/MiniView";
import "./styles/globals.css";

const isMiniWindow =
  typeof window !== "undefined" && window.location.search.includes("mini");

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {isMiniWindow ? <MiniView /> : <App />}
  </React.StrictMode>
);
