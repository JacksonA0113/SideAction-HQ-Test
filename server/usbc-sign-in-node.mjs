import {Readable} from "node:stream";
import {createUsbcLoginHandler,USBC_SIGN_IN_PATH} from "./usbc-sign-in.mjs";

// Mount before the review static-file route. When using an external reverse
// proxy, keep this default socket only or pass a separately authenticated
// address resolver. A raw request header is not such a resolver.
export function createNodeUsbcLoginRoute(settings, {clientAddress = request=>request.socket.remoteAddress} = {}) {
  const handle=createUsbcLoginHandler(settings);
  const origin=new URL(settings.origin).origin;
  return async function route(request,response) {
    let url;
    try { url=new URL(request.url,origin); } catch { return false; }
    if (url.pathname!==USBC_SIGN_IN_PATH) return false;
    request.setTimeout(5000,()=>request.destroy());
    try {
      const hasBody=!["GET","HEAD"].includes(request.method);
      const reply=await handle(new Request(url,{
        method:request.method,headers:request.headers,
        ...(hasBody?{body:Readable.toWeb(request),duplex:"half"}:{}),
      }),{clientAddress:clientAddress(request)});
      if (!response.destroyed) {
        response.writeHead(reply.status,Object.fromEntries(reply.headers));
        response.end(Buffer.from(await reply.arrayBuffer()));
      }
    } catch {
      if (!response.headersSent&&!response.destroyed) {
        response.writeHead(401,{"Content-Type":"application/json","Cache-Control":"no-store"});
        response.end(JSON.stringify({ok:false,error:"Could not sign in with that number and password."}));
      } else if (!response.writableEnded) response.destroy();
    }
    return true;
  };
}
