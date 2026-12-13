import {createHash, createHmac, randomBytes} from "node:crypto";
import {isIP} from "node:net";
import {serviceConfig, boundedBody} from "./usbc-sign-in.mjs";

export const BOWLER_SIGNUP_PATH = "/api/sideaction/bowler-signup";
const sha = value => createHash("sha256").update(value).digest("hex");
const generic = "Could not start signup. Check the fields and try again.";
const headers = {"Cache-Control":"no-store", "Referrer-Policy":"no-referrer", "X-Content-Type-Options":"nosniff"};
const reply = (status,body) => Response.json(body,{status,headers});

export function createBowlerSignupHandler(options) {
  const settings = serviceConfig(options);
  const send = options.fetchImpl ?? fetch;
  const legacy = !options.serverKey.startsWith("sb_secret_");
  return async function handle(request,{clientAddress}={}) {
    const url = new URL(request.url);
    const fetchSite = request.headers.get("sec-fetch-site");
    if (url.origin!==settings.origin || url.pathname!==BOWLER_SIGNUP_PATH || url.search ||
        request.method!=="POST" || request.headers.get("origin")!==settings.origin ||
        (fetchSite && fetchSite!=="same-origin")) return reply(404,{ok:false});
    try {
      const fields = await boundedBody(request);
      if (!fields || !isIP(clientAddress||"") || Object.keys(fields).sort().join(",")!=="email,fullName,usbc") return reply(400,{ok:false,error:generic});
      const email = typeof fields.email==="string" ? fields.email.trim().toLowerCase() : "";
      const fullName = typeof fields.fullName==="string" ? fields.fullName.trim() : "";
      const usbc = typeof fields.usbc==="string" ? fields.usbc.trim().toUpperCase() : "";
      if (email.length>254 || !/^[\x21-\x3f\x41-\x7e]+@[a-z0-9.-]+\.[a-z0-9-]+$/i.test(email) ||
          !fullName || fullName.length>80 || /[\u0000-\u001f\u007f]/.test(fullName) ||
          !/^[A-Z0-9][A-Z0-9-]{2,31}$/.test(usbc)) return reply(400,{ok:false,error:generic});
      const draft = randomBytes(32).toString("hex");
      const hmac = (...values) => createHmac("sha256",options.rateKey).update(values.join("\0")).digest("hex");
      const resp = await send(settings.api+"/rest/v1/rpc/sa_prepare_bowler_signup",{
        method:"POST",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(2500),
        headers:{"Content-Type":"application/json",apikey:options.serverKey,
          ...(legacy?{Authorization:"Bearer "+options.serverKey}:{})},
        body:JSON.stringify({p_draft_hash:sha(draft),p_email_hash:sha(email),p_full_name:fullName,
          p_usbc:usbc,p_global_hash:hmac("signup","global"),p_address_hash:hmac("signup","address",clientAddress),
          p_email_limit_hash:hmac("signup","email",email)}),
      });
      if (!resp.ok || await resp.json()!==true) return reply(429,{ok:false,error:generic});
      // The browser gives Auth only an opaque marker, not profile data or an authorization decision.
      return reply(202,{ok:true,draft});
    } catch {
      return reply(400,{ok:false,error:generic});
    }
  };
}
