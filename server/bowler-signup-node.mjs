import {Readable} from "node:stream";
import {BOWLER_SIGNUP_PATH,createBowlerSignupHandler} from "./bowler-signup.mjs";

export function createNodeBowlerSignupRoute(settings, {clientAddress = request=>request.socket.remoteAddress} = {}) {
  const handle = createBowlerSignupHandler(settings);
  const origin = new URL(settings.origin).origin;
  return async function route(request,response) {
    const url = new URL(request.url,origin);
    if(url.pathname!==BOWLER_SIGNUP_PATH)return false;
    request.setTimeout(5000,()=>request.destroy());
    try {
      const hasBody=!["GET","HEAD"].includes(request.method);
      const result=await handle(new Request(url,{method:request.method,headers:request.headers,
        ...(hasBody?{body:Readable.toWeb(request),duplex:"half"}:{})}),{clientAddress:clientAddress(request)});
      if(!response.destroyed){
        response.writeHead(result.status,Object.fromEntries(result.headers));
        response.end(Buffer.from(await result.arrayBuffer()));
      }
    } catch {
      if(!response.headersSent&&!response.destroyed){
        response.writeHead(400,{"Content-Type":"application/json","Cache-Control":"no-store"});
        response.end(JSON.stringify({ok:false,error:"Could not start signup. Check the fields and try again."}));
      } else if(!response.writableEnded)response.destroy();
    }
    return true;
  };
}
