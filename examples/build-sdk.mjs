// The examples point at the SDK in the folder above them ("clasp-connect": "file:../.."),
// so that what you run is always what is checked in beside it. That folder has to be built
// once. This does it, and does nothing when it is already built.
//
// In your own project you won't need this: install clasp-connect from npm instead.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const sdk = fileURLToPath(new URL("..", import.meta.url));

if (!existsSync(`${sdk}dist/index.js`)) {
  console.log("Building clasp-connect once, from the folder above this one...");
  const opts = { cwd: sdk, stdio: "inherit", shell: process.platform === "win32" };
  execFileSync("npm", ["install", "--no-audit", "--no-fund"], opts);
  execFileSync("npm", ["run", "build"], opts);
}
