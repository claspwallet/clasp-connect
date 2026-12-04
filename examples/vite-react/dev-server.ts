// This file plays "your server" while you run `npm run dev`. It is the same two steps as the
// README's "Verify on your server": hand the page a fresh challenge in an HttpOnly cookie,
// then check the proof against that cookie when the page posts what Clasp returned.
// Copy the two handlers into your own backend; nothing else in this folder needs them.
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { SignInError, verifySignIn } from "clasp-connect/server";
import type { Plugin } from "vite";

// The origins your site is served from. A proof made for any other origin is refused.
const ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173", "http://localhost:4173"];
const COOKIE = "clasp_challenge";

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown, cookie?: string) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  // Single use: the cookie is cleared as soon as it has been read. (Add `Secure` over https.)
  if (cookie) res.setHeader("Set-Cookie", cookie);
  res.end(JSON.stringify(body));
}

function handlers() {
  return {
    challenge(_req: IncomingMessage, res: ServerResponse) {
      const nonce = randomUUID();
      send(res, 200, { challenge: nonce }, `${COOKIE}=${nonce}; HttpOnly; SameSite=Strict; Path=/; Max-Age=300`);
    },
    async login(req: IncomingMessage, res: ServerResponse) {
      const nonce = new RegExp(`(?:^|; )${COOKIE}=([^;]+)`).exec(req.headers.cookie ?? "")?.[1];
      const forget = `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
      try {
        const { address } = await verifySignIn(JSON.parse(await readBody(req)), {
          origin: ORIGINS,
          challenge: nonce ?? "",
        });
        send(res, 200, { address }, forget); // start your session for `address` here
      } catch (e) {
        if (e instanceof SignInError || e instanceof SyntaxError) {
          send(res, 401, { error: "Sign-in failed" }, forget);
        } else {
          throw e;
        }
      }
    },
  };
}

export function claspExampleServer(): Plugin {
  const { challenge, login } = handlers();
  const mount = (server: { middlewares: { use: (path: string, fn: (req: IncomingMessage, res: ServerResponse) => void) => void } }) => {
    server.middlewares.use("/api/challenge", challenge);
    server.middlewares.use("/api/login", (req, res) => void login(req, res));
  };
  return { name: "clasp-example-server", configureServer: mount, configurePreviewServer: mount };
}
