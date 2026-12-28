import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@mantine/core/styles.css";
import "./styles/deepLink.css";
import "./styles/findingMarks.css";
import "./styles/messageLooks.css";
import App from "./App";
import { connectArchiveStore } from "./storage";
import { useLibraryStore } from "./store/libraryStore";

// Whether there is a server library is settled before anything is shown, so the app never
// starts as one thing and turns into the other. Without a server this is one quick request
// that finds nothing.
connectArchiveStore(`${import.meta.env.BASE_URL}api/`).then((store) => {
  useLibraryStore.setState({ available: store.kind === "server" });
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
