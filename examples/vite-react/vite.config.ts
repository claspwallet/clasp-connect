import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { claspExampleServer } from "./dev-server.ts";

export default defineConfig({
  plugins: [react(), claspExampleServer()],
  // The port is part of the origin your sign-in proof is made for, so it must not drift.
  server: { port: 5173, strictPort: true },
  // clasp-connect is linked from the folder above ("file:../.."), which has its own React.
  // One copy of React has to serve both; in your own project (installed from npm) you
  // don't need this line.
  resolve: { dedupe: ["react", "react-dom"] },
});
