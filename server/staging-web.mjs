import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {fileURLToPath, pathToFileURL} from "node:url";
import {extname} from "node:path";
import {createNodeBowlerSignupRoute} from "./bowler-signup-node.mjs";
import {createNodeUsbcLoginRoute} from "./usbc-sign-in-node.mjs";

const STATIC = new Set([
  "index.html", "accounts.html", "results.html",
  "accounts.mjs", "accounts-config.mjs", "bowler-account-link.mjs", "bowler-history.mjs",
  "host-page-start.mjs", "event-boards.mjs", "event-board-qr.mjs",
  "doubles-payouts.js", "finalized-claim-evidence.js", "score-entry.js", "tournament.js",
  "tournament-entry.js", "results.js", "score-entry.css", "results.css",
  "sideaction-hq-brand.png", "logo.webp",
]);
const TYPES = {".html":"text/html; charset=utf-8",".mjs":"text/javascript; charset=utf-8",
  ".js":"text/javascript; charset=utf-8",".css":"text/css; charset=utf-8",
  ".png":"image/png",".webp":"image/webp"};
const headers = {"Cache-Control":"no-store","X-Content-Type-Options":"nosniff",
  "Referrer-Policy":"no-referrer","X-Frame-Options":"DENY"};

export function stageSettings(env) {
  // Existing route factories also independently refuse the live project.
  const settings = {
    origin: env.SA_STAGE_ORIGIN, supabaseUrl: env.SA_STAGE_SUPABASE_URL,
    publishableKey: env.SA_STAGE_SUPABASE_PUBLISHABLE_KEY,
    serverKey: env.SA_STAGE_SUPABASE_SERVER_KEY, rateKey: env.SA_STAGE_RATE_KEY,
  };
  return Object.freeze(settings);
}

export function createStagingServer(settings, {
  webRoot = new URL("../", import.meta.url), enableEventBoards = false,
} = {}) {
  // Instantiate both routes at boot: missing secrets or a live backend fail closed.
  const signup = createNodeBowlerSignupRoute(settings);
  const login = createNodeUsbcLoginRoute(settings);
  const origin = new URL(settings.origin);
  const publicConfig = Object.freeze({
    enabled: true, enableBowlerSignup: true, enableUsbcSignIn: true,
    enableEventBoards: Boolean(enableEventBoards),
    supabaseUrl: new URL(settings.supabaseUrl).origin, supabasePublishableKey: settings.publishableKey,
  });
  const configModule = "export default Object.freeze(" + JSON.stringify(publicConfig) + ");\n";
  return createServer({requestTimeout:8000, headersTimeout:8000}, async (req,res) => {
    function reply(code, type, body) {
      res.writeHead(code,{...headers,"Content-Type":type});
      res.end(req.method === "HEAD" ? undefined : body);
    }
    try {
      // Preserve the original Host at the HTTPS terminator. No X-Forwarded-* trust.
      if (req.headers.host !== origin.host || !req.url?.startsWith("/") || req.url.startsWith("//"))
        return reply(404,"text/plain; charset=utf-8","Not found.");
      const url = new URL(req.url, origin);
      if (url.origin !== origin.origin)
        return reply(404,"text/plain; charset=utf-8","Not found.");
      if (await signup(req,res) || await login(req,res)) return;
      if (!["GET","HEAD"].includes(req.method))
        return reply(405,"text/plain; charset=utf-8","Method not allowed.");
      if (url.pathname === "/healthz")
        return reply(200,"application/json; charset=utf-8",'{"status":"ok","mode":"isolated-staging"}');
      if (url.pathname === "/accounts-staging-config.mjs")
        return reply(200,TYPES[".mjs"],configModule);
      const path = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      if (!STATIC.has(path))
        return reply(404,"text/plain; charset=utf-8","Not found.");
      let content;
      try { content = await readFile(new URL(path,webRoot)); }
      catch (error) {
        if (error?.code === "ENOENT") return reply(404,"text/plain; charset=utf-8","Not found.");
        throw error;
      }
      return reply(200,TYPES[extname(path)],content);
    } catch {
      if (!res.headersSent && !res.destroyed)
        reply(500,"text/plain; charset=utf-8","Staging is temporarily unavailable.");
      else if (!res.writableEnded) res.destroy();
    }
  });
}

function run() {
  const port = Number(process.env.SA_STAGE_PORT || 8080);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw Error("Set SA_STAGE_PORT to a local port between 1024 and 65535.");
  const server = createStagingServer(stageSettings(process.env), {
    enableEventBoards: process.env.SA_STAGE_EVENT_BOARDS === "true",
  });
  // The process itself is never a public HTTP listener. Put an HTTPS terminator in front.
  server.listen(port,"127.0.0.1",() => console.log("SideAction HQ staging is listening on loopback."));
}
if (process.argv[1] && fileURLToPath(import.meta.url) === fileURLToPath(pathToFileURL(process.argv[1]))) {
  try { run(); }
  catch { console.error("Invalid isolated staging configuration. Check the documented environment variable names."); process.exitCode=1; }
}
