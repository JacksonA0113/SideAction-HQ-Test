"""Two mobile directors publish separate results, then two clean guest browsers read them.
The browser Supabase SDK is a fictional network adapter; SQL isolation is tested separately.
"""
from functools import partial
from http.server import ThreadingHTTPServer
import json
import re
from threading import Thread
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from test_score_entry import ROOT, BROWSER, SilentHandler, set_score

STAGE = """export default {enabled:true,enableEventBoards:true,supabaseUrl:'https://fictionalstage.supabase.co',
supabasePublishableKey:'sb_publishable_fictional'};"""
SDK = """export function createClient(url,key,options) {
  if (!url.includes('fictionalstage')) throw Error('Not the test stage');
  const id = window.__testActor || null;
  const director = id && id!==window.__plainBowler;
  const isolatedGuest = id===null && options.auth.persistSession===false &&
    options.auth.autoRefreshToken===false && options.auth.detectSessionInUrl===false;
  return {auth:{
    getUser: async()=>({data:{user:id?{id}:null}}),
    onAuthStateChange:()=>({}),
  },rpc:async(name,args)=>{
    if (name==='sa_account_info') return {data:{user_id:id,membership_kind:director?'complimentary':'none'}};
    if (name==='sa_publish_event_board' && !director) return {error:{code:'42501'}};
    if (name==='sa_read_event_board' && !isolatedGuest) throw Error('Guest reader must not use a session');
    if (!['sa_publish_event_board','sa_read_event_board'].includes(name)) throw Error('Unexpected call '+name);
    const response = await fetch('/_fictional_event_db',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({name,args,id})});
    return response.json();
  }};
}"""

A='e1120000-0000-4000-8000-000000000001'
B='e1120000-0000-4000-8000-000000000002'
Bowler='e1120000-0000-4000-8000-000000000003'

def run(base):
    boards, index, requests, unexpected, errors = {}, {}, [], [], []
    with sync_playwright() as api:
        browser = api.chromium.launch(executable_path=BROWSER,args=["--no-sandbox"])
        def proxy(r):
            u=r.request.url
            if u==base+"/accounts-staging-config.mjs":
                return r.fulfill(body=STAGE,content_type="application/javascript")
            if u==base+"/_fictional_event_db":
                request=r.request.post_data_json
                requests.append(request)
                args=request["args"]
                if request["name"]=="sa_publish_event_board":
                    lookup=(request["id"],args["p_session_ref"])
                    key=index.setdefault(lookup,str(uuid4()))
                    boards[key]={**args["p_payload"],"updated":"2026-12-14T00:00:00Z"}
                    response=key
                else:
                    assert request["id"] is None
                    response=boards.get(args["p_board_id"])
                return r.fulfill(body=json.dumps({"data":response}),content_type="application/json")
            if u.startswith(base+"/") and not (u.endswith("/cloud.js") or u.endswith("/host.js")):
                return r.continue_()
            if "supabase-js@2.120.0/+esm" in u:
                return r.fulfill(body=SDK,content_type="application/javascript",headers={"Access-Control-Allow-Origin":"*"})
            unexpected.append(u)
            return r.abort()
        def new_page(actor=None):
            ctx=browser.new_context(viewport={"width":390,"height":844},is_mobile=True,has_touch=True)
            ctx.add_init_script("window.__testActor="+json.dumps(actor)+";window.__plainBowler="+json.dumps(Bowler))
            ctx.route("**/*",proxy)
            page=ctx.new_page()
            page.on("dialog",lambda d:d.accept() if d.type=="confirm" else d.dismiss())
            page.on("pageerror",lambda e:errors.append(str(e)))
            return page
        def add_bowler(page,name):
            page.locator("#rn").fill(name)
            page.locator("#rh").fill("15")
            page.get_by_label("Lane number").fill("7")
            page.locator("#checkq").check()
            page.get_by_role("button",name="Save bowler").click()
        def entry(page,name,score):
            add_bowler(page,name)
            page.locator("#c").click()
            page.get_by_role("button",name="Game 1",exact=True).click()
            set_score(page,name,1,score)
        def publish(page,title):
            page.locator("#v10tools").click()
            field=page.locator("#event-board-publish")
            expect(field).to_be_visible()
            field.get_by_label("Public event title").fill(title)
            field.get_by_role("button",name="Publish this event").click()
            expect(field.get_by_role("status")).to_contain_text("Published this event.")
            url=field.get_by_label("Public event results link").input_value()
            assert url.startswith(base+"/results.html?board=") and len(parse_qs(urlsplit(url).query)["board"][0])==36
            qr=field.get_by_role("img",name="Scan this QR code for this event’s public results")
            expect(qr).to_be_visible()
            assert qr.evaluate("(img) => img.complete && img.naturalWidth >= 192")
            expect(field.get_by_role("link",name="Download printable event QR")).to_have_attribute("href",re.compile(r"^data:image/gif;base64,"))
            return url
        host_a=new_page(A)
        host_a.goto(base+"/")
        expect(host_a.locator("html")).to_have_attribute("data-host-access","allowed")
        host_a.wait_for_function("ready()")
        entry(host_a,"Fictional Bowler A",210)
        url_a=publish(host_a,"Fictional Event A")
        guest_a=new_page()
        guest_a.goto(url_a)
        expect(guest_a.get_by_role("heading",name="Fictional Event A",exact=True)).to_be_visible()
        expect(guest_a.locator("#status")).to_contain_text("Published event results")
        expect(guest_a.locator(".score-person").get_by_text("210",exact=True)).to_be_visible()
        expect(guest_a.get_by_role("button",name="Publish this event")).to_have_count(0)
        assert guest_a.evaluate("Object.keys(localStorage).length")==0

        host_b=new_page(B)
        host_b.goto(base+"/")
        expect(host_b.locator("html")).to_have_attribute("data-host-access","allowed")
        host_b.wait_for_function("ready()")
        entry(host_b,"Fictional Bowler B",195)
        url_b=publish(host_b,"Fictional Event B")
        assert url_b!=url_a
        guest_b=new_page()
        guest_b.goto(url_b)
        expect(guest_b.get_by_role("heading",name="Fictional Event B",exact=True)).to_be_visible()
        expect(guest_b.locator(".score-person").get_by_text("195",exact=True)).to_be_visible()
        expect(guest_b.get_by_text("Fictional Bowler A",exact=True)).to_have_count(0)

        entry_id = host_a.evaluate("data.people[0].claimEntryId")
        host_a.locator("#r").click()
        host_a.locator("#registration tr").filter(has_text="Fictional Bowler A").get_by_role("button", name="Edit").click()
        host_a.get_by_label("Lane number").fill("8")
        host_a.get_by_role("button", name="Save bowler").click()
        assert host_a.evaluate("data.people[0].claimEntryId") == entry_id and entry_id
        host_a.locator("#c").click()
        host_a.locator("[data-lane='7']").tap()
        expect(host_a.get_by_role("spinbutton", name="Fictional Bowler A Game 1 scratch score")).to_have_count(0)
        host_a.locator("[data-lane='8']").tap()
        expect(host_a.get_by_role("spinbutton", name="Fictional Bowler A Game 1 scratch score")).to_have_value("210")
        set_score(host_a,"Fictional Bowler A",1,211)
        assert publish(host_a,"Fictional Event A")==url_a
        expect(guest_a.locator(".score-person").get_by_text("211",exact=True)).to_be_visible(timeout=8000)
        expect(guest_b.locator(".score-person").get_by_text("195",exact=True)).to_be_visible()
        host_a.reload()
        expect(host_a.locator("html")).to_have_attribute("data-host-access","allowed")
        host_a.wait_for_function("ready()")
        assert publish(host_a,"Fictional Event A")==url_a

        # Rehearse a director changing devices while guests keep the original QR.
        with host_a.expect_download() as backup:
            host_a.get_by_role("button",name="Download private backup").click()
        restored = new_page(A)
        restored.goto(base+"/")
        expect(restored.locator("html")).to_have_attribute("data-host-access","allowed")
        restored.wait_for_function("ready()")
        restored.locator("#v10tools").click()
        with restored.expect_navigation(wait_until="domcontentloaded"):
            restored.locator("#restore10").set_input_files({
                "name": "private-fixture-backup.json", "mimeType": "application/json",
                "buffer": backup.value.path().read_bytes(),
            })
        expect(restored.locator("html")).to_have_attribute("data-host-access","allowed")
        restored.wait_for_function("ready()")
        restored.locator("#c").click()
        restored.get_by_role("button",name="Game 1",exact=True).click()
        set_score(restored,"Fictional Bowler A",1,212)
        assert publish(restored,"Fictional Event A")==url_a
        expect(guest_a.locator(".score-person").get_by_text("212",exact=True)).to_be_visible(timeout=8000)
        expect(guest_b.locator(".score-person").get_by_text("195",exact=True)).to_be_visible()
        print("PASS: restored private backup in a fresh director browser and updated the original guest link, without affecting the other event.")

        host_a.locator("#t").click()
        host_a.get_by_role("button",name="Start New Session").click()
        expect(host_a.locator("html")).to_have_attribute("data-host-access","allowed")
        entry(host_a,"Fictional Bowler C",230)
        assert publish(host_a,"Fictional Event C") not in (url_a,url_b)
        expect(guest_a.get_by_role("heading",name="Fictional Event A",exact=True)).to_be_visible()
        expect(guest_b.get_by_role("heading",name="Fictional Event B",exact=True)).to_be_visible()

        ordinary=new_page(Bowler)
        ordinary.goto(base+"/")
        expect(ordinary.locator("html")).to_have_attribute("data-host-access","blocked")
        expect(ordinary.locator("#c")).to_be_hidden()
        expect(ordinary.get_by_role("button",name="Publish this event")).to_have_count(0)
        guest_b.goto(base+"/results.html?board=not-a-board&local=1")
        expect(guest_b.locator("#status")).to_contain_text("not valid")
        guest_b.goto(base+"/results.html")
        expect(guest_b.locator("#status")).to_contain_text("Open an event results link")
        assert len(boards)==3
        private=re.compile(r'claimEntryId|email|usbc|history|ledger|director_id|"lane"')
        assert not any(private.search(json.dumps(board)) for board in boards.values())
        assert not unexpected, unexpected
        assert not errors, errors
        print("PASS: two separate signed-out mobile guest boards, unchanged second event after correction; same first link after reload and new ID after reset. No private data or production calls.")
        browser.close()

if __name__=="__main__":
    server=ThreadingHTTPServer(("127.0.0.1",0),partial(SilentHandler,directory=ROOT))
    Thread(target=server.serve_forever,daemon=True).start()
    try:
        run(f"http://127.0.0.1:{server.server_port}")
    finally:
        server.shutdown()
