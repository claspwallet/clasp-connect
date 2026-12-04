import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

// No <StrictMode> here on purpose: the example fetches a one-time sign-in challenge on
// mount, and StrictMode's double mount would fetch (and cookie) two of them.
createRoot(document.getElementById("root")!).render(<App />);
