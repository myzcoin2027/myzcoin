import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { resolveConfig } from "./deployments";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App config={resolveConfig(import.meta.env as Record<string, string | undefined>)} />
  </StrictMode>,
);
