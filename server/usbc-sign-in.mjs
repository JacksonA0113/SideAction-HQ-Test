import {createHmac,randomInt} from "node:crypto";
import {isIP} from "node:net";

export const USBC_SIGN_IN_PATH="/api/sideaction/usbc-sign-in";
const productionHost="aupgeqambqpxmuhdmadb.supabase.co";
const publicKeyPattern=/^sb_publishable_[a-z0-9_-]+$/i;
const secretKeyPattern=/^sb_secret_[a-z0-9_-]+$/i;
const legacyKeyPattern=/^[\w-]+\.[\w-]+\.[\w-]+$/;
const numberPattern=/^[A-Z0-9][A-Z0-9-]{2,31}$/;
const accountPattern=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const responseHeaders={
  "Content-Type":"application/json; charset=utf-8", "Cache-Control":"no-store, max-age=0",
  "Pragma":"no-cache", "X-Content-Type-Options":"nosniff", "Referrer-Policy":"no-referrer",
};
const denied=()=>Response.json({ok:false,error:"Could not sign in with that number and password."},{status:401,headers:responseHeaders});
const wrongRoute=()=>Response.json({ok:false},{status:404,headers:responseHeaders});
const loopback=url=>url.protocol==="http:"&&["localhost","127.0.0.1","[::1]"].includes(url.hostname);
const plainOrigin=url=>url.pathname==="/"&&!url.search&&!url.hash&&!url.username&&!url.password;
const digest=(key,scope,value)=>createHmac("sha256",key).update(scope).update("\0").update(value).digest("hex");

export function serviceConfig({origin,supabaseUrl,publishableKey,serverKey,rateKey}) {
  const browserOrigin=new URL(origin), api=new URL(supabaseUrl);
  const stagingHost=api.protocol==="https:"&&/^[a-z0-9]+\.supabase\.co$/.test(api.hostname)&&api.hostname!==productionHost;
  if ((!loopback(browserOrigin)&&browserOrigin.protocol!=="https:") || !plainOrigin(browserOrigin) ||
      (!loopback(api)&&!stagingHost) || !plainOrigin(api) ||
      !publicKeyPattern.test(publishableKey) ||
      (!secretKeyPattern.test(serverKey)&&!(loopback(api)&&legacyKeyPattern.test(serverKey))) ||
      typeof rateKey!=="string" || Buffer.byteLength(rateKey)<32) {
    throw Error("USBC sign-in requires an isolated review Auth API and server-only configuration.");
  }
  return {origin:browserOrigin.origin,api:api.origin};
}

export async function boundedBody(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type")||"") ||
      Number(request.headers.get("content-length"))>1024 || !request.body) return null;
  const reader=request.body.getReader(), decoder=new TextDecoder("utf-8",{fatal:true});
  let size=0,contents="";
  while(true) {
    const {done,value}=await reader.read();
    if(done) break;
    size+=value.byteLength;
    if(size>1024) { void reader.cancel().catch(()=>{}); return null; }
    contents+=decoder.decode(value,{stream:true});
  }
  return JSON.parse(contents+decoder.decode());
}

const asAuth=(response)=>typeof response?.access_token==="string"&&response.access_token.length>0&&response.access_token.length<16384 &&
  typeof response?.refresh_token==="string"&&response.refresh_token.length>0&&response.refresh_token.length<1024;

// Provide a server SDK where HTTP is mounted on the same trusted staging origin as
// accounts.html. An ingress association supplies clientAddress; never accept it from
// the browser's request body or a raw X-Forwarded-For header.
export function createUsbcLoginHandler(options, runtime={}) {
  const settings=serviceConfig(options);
  const send=options.fetchImpl||fetch;
  const now=runtime.now||performance.now.bind(performance);
  const pause=runtime.pause||(ms=>new Promise(resolve=>setTimeout(resolve,ms)));
  const jitter=runtime.jitter||(()=>randomInt(0,151));
  const makeHeaders=(key,legacy=false,forwardAddress=null)=>({
    apikey:key,"Content-Type":"application/json",
    ...(legacy ? {Authorization:"Bearer "+key} : {}),
    ...(forwardAddress ? {"Sb-Forwarded-For":forwardAddress} : {}),
  });
  const legacyServerKey=!secretKeyPattern.test(options.serverKey);
  async function call(path,headers,body,signal) {
    const resp=await send(settings.api+path,{
      method:"POST",headers,body:JSON.stringify(body),
      redirect:"error",cache:"no-store",signal,
    });
    if (!resp.ok) return null;
    return resp.json();
  }
  const rpc=(name,args,signal)=>call("/rest/v1/rpc/"+name,makeHeaders(options.serverKey,legacyServerKey),args,signal);

  return async function handle(request,{clientAddress}={}) {
    const url=new URL(request.url);
    const fetchSite=request.headers.get("sec-fetch-site");
    if (request.method!=="POST" || url.pathname!==USBC_SIGN_IN_PATH || url.search ||
        url.origin!==settings.origin || request.headers.get("origin")!==settings.origin ||
        (fetchSite && fetchSite!=="same-origin")) return wrongRoute();
    // The Auth and lookup calls share a deadline shorter than the fixed response
    // floor. A slow or unavailable provider must not change the denial shape.
    const started=now(), waitMs=2050+jitter(), signal=AbortSignal.timeout(1800);
    let success=null;
    try {
      const fields=await boundedBody(request);
      const number=typeof fields?.number==="string"&&fields.number.length<=40 ? fields.number.trim().toUpperCase() : "";
      const password=fields?.password;
      if (numberPattern.test(number) && typeof password==="string" && password.length>0 &&
          password.length<=256 && isIP(clientAddress||"")) {
        const found=await rpc("sa_resolve_usbc_login",{
          p_number:number, p_number_hash:digest(options.rateKey,"number",number),
          p_address_hash:digest(options.rateKey,"address",clientAddress),
        },signal);
        const account=found&&accountPattern.test(found.account_id||"")&&
          typeof found.recovery_email==="string"&&found.recovery_email.length>0&&found.recovery_email.length<=254 ? found : null;
        if (account) {
          // The password is sent only to the existing Auth service, once. Never
          // disclose the lookup, propagate provider errors, or log this request.
          const authKey=options.forwardTrustedAddress===true&&!legacyServerKey?options.serverKey:options.publishableKey;
          const forwarded=authKey===options.serverKey ? clientAddress : null;
          const auth=await call("/auth/v1/token?grant_type=password",makeHeaders(authKey,false,forwarded),{
            email:account.recovery_email,password,
          },signal);
          if(asAuth(auth)&&auth.user?.id===account.account_id&&await rpc("sa_usbc_login_still_matches",{
            p_number:number,p_account_id:account.account_id,p_recovery_email:account.recovery_email,
          },signal)===true) {
            // Return only the two session values Supabase JS requires, not its
            // Auth response with the user's email, identities or metadata.
            success={ok:true,access_token:auth.access_token,refresh_token:auth.refresh_token};
          }
        }
      }
    } catch {
      // This endpoint is intentionally fail-closed and does not log input or upstream payloads.
    }
    await pause(Math.max(0,waitMs-(now()-started)));
    return success?Response.json(success,{headers:responseHeaders}):denied();
  };
}
