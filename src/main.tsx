import React from "react";
import ReactDOM from "react-dom/client";
// Fonts are bundled, not fetched. They used to come from fonts.googleapis.com via
// <link> in index.html, which made the app reach out to Google on every launch —
// a usage-telemetry leak, a hard dependency on internet access (telco/OT networks
// are often closed), and remote content inside the renderer that holds the
// preload IPC bridge. Vite emits these .woff2 into dist/ and rewrites the URLs,
// so the packaged app is fully self-contained (see §33).
// Latin subset only — the UI is English/Indonesian, so shipping the cyrillic,
// greek and vietnamese subsets would quadruple the font payload for nothing.
import "@fontsource/ibm-plex-sans/latin-300.css";
import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-500.css";
import "@fontsource/ibm-plex-sans/latin-600.css";
import "@fontsource/ibm-plex-sans/latin-700.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import App from "./App";
import "./index.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
