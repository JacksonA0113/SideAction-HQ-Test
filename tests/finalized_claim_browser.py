"""Isolated host mobile rehearsal. No production host, payout, publication, or Supabase requests."""
from functools import partial
from http.server import ThreadingHTTPServer
from threading import Thread

from playwright.sync_api import expect, sync_playwright
from test_score_entry import ROOT, BROWSER, SilentHandler, set_score

STAGING = """export default {enabled:true,supabaseUrl:'https://fictionalstage.supabase.co',
supabasePublishableKey:'sb_publishable_fictional'};"""
SDK = """export function createClient(url,key,options) {
  if (!url.includes('fictionalstage') || options.auth.storageKey!=='sideaction-hq-staging-auth-v1') throw Error('Wrong staging auth');
  const actor = '11111111-0000-0000-0000-000000000111';
  const code = '22222222-0000-0000-0000-000000000222';
  window.__claims = [];
  return {auth:{
    getUser:async()=>({data:{user:{id:actor}}}),
    onAuthStateChange:()=>({}),
  }, rpc:async(name,p)=>{
    if (name==='sa_account_info') return {data:{user_id:actor,membership_kind:window.__hostGuest?'none':'owner'}};
    if (name==='sa_prepare_finalized_bowler_result') {
      window.__claims.push(p);
      return {data:p.p_revision===1?{status:'ready',code}:{status:'updated'}};
    }
    throw Error('Unexpected staging call '+name);
  }};
}"""


def run(base):
    with sync_playwright() as api:
        browser = api.chromium.launch(executable_path=BROWSER, args=["--no-sandbox"])
        ctx = browser.new_context(viewport={"width":390,"height":844}, is_mobile=True, has_touch=True)
        unexpected = []
        errors = []

        def route(r):
            u = r.request.url
            if u == base + "/accounts-staging-config.mjs":
                r.fulfill(body=STAGING,content_type="application/javascript")
            elif "@supabase/supabase-js@2.120.0/+esm" in u:
                r.fulfill(body=SDK,content_type="application/javascript",headers={"Access-Control-Allow-Origin":"*"})
            elif u.startswith(base + "/") and not (u.endswith("/host.js") or u.endswith("/cloud.js")):
                r.continue_()
            else:
                unexpected.append(u)
                r.abort()
        guest_ctx = browser.new_context(viewport={"width":390,"height":844},is_mobile=True,has_touch=True)
        guest_ctx.add_init_script("window.__hostGuest = true")
        guest_ctx.route("**/*",route)
        guest = guest_ctx.new_page()
        guest.goto(base + "/")
        expect(guest.get_by_text("Only confirmed directors can register bowlers or enter scores.",exact=False)).to_be_visible()
        expect(guest.locator("#rn")).to_be_hidden()
        expect(guest.locator("#c")).to_be_hidden()
        expect(guest.get_by_role("link",name="View public results")).to_be_visible()
        guest_ctx.close()
        ctx.route("**/*",route)
        page = ctx.new_page()
        page.on("pageerror",lambda e: errors.append(str(e)))
        page.on("dialog",lambda d: d.accept() if d.type=="confirm" else d.dismiss())
        page.goto(base + "/")
        page.wait_for_function("ready()")
        expect(page.get_by_text("The live host cloud is disabled",exact=False)).to_be_visible()
        names = ["Mock Fictional A","Mock Fictional B"]
        for name in names:
            page.locator("#rn").fill(name)
            page.locator("#rh").fill("10")
            page.locator("#checkq").check()
            page.get_by_role("button",name="Save bowler").click()
        ids = page.evaluate("data.people.map(p=>p.claimEntryId)")
        assert all(ids) and len(set(ids))==2

        # Editing a local entry keeps its opaque identity; no signup or account ID was used to bowl.
        page.locator("[data-edit='0']").click()
        page.locator("#rh").fill("20")
        page.get_by_role("button",name="Save bowler").click()
        assert page.evaluate("data.people.map(p=>p.claimEntryId)")==ids
        page.get_by_role("button",name="Lock registration").click()
        page.locator("#c").click()
        page.locator("#sessionGameCount").fill("5")
        page.get_by_role("button",name="Set game count").click()
        page.get_by_text("Assign or change bowler lanes").click()
        page.locator("[data-lane-person='0']").fill("1")
        page.locator("[data-lane-person='0']").press("Tab")
        page.locator("[data-lane-person='1']").fill("2")
        page.locator("[data-lane-person='1']").press("Tab")
        for g in range(1,6):
            page.get_by_role("button",name=f"Game {g}",exact=True).click()
            for i,name in enumerate(names):
                if g==5 and i==1:
                    continue
                page.locator(f"[data-lane='{i+1}']").click()
                set_score(page,name,g,180+g*5-i*20)

        stats = page.get_by_role("button",name="Statistics & Leaderboard")
        finalize = page.get_by_role("button",name="Finalize / update current session")
        issue = page.get_by_role("button",name="Prepare private result")
        pane = page.locator("#private-handoff12")
        stats.click()
        expect(pane).to_contain_text("Finalize or update")
        finalize.click()  # Missing entry charges and cash payout records.
        expect(issue).to_have_count(0)
        assert page.evaluate("window.__claims.length")==0

        # Record fictional paid entry charges and confirmed awards, then block the incomplete fifth game.
        page.locator("#p").click()
        for _ in names:
            page.locator("#payments [data-set]:enabled").first.click()
        page.locator("#w").click()
        for _ in names:
            page.locator("#payouts [data-pay]:enabled").first.click()
        stats.click()
        finalize.click()
        expect(pane).to_contain_text("Enter every session game")
        assert page.evaluate("window.__claims.length")==0
        page.locator("#c").click()
        page.get_by_role("button",name="Game 5",exact=True).click()
        page.locator("[data-lane='2']").click()
        set_score(page,names[1],5,185)
        stats.click()
        finalize.click()
        pick = pane.get_by_label("Registered bowler")
        pick.select_option(label=names[0])
        expect(pane).to_contain_text("Scratch: 185 / 190 / 195 / 200 / 205")
        expect(pane).to_contain_text("Settled side-action prizes: $24.00")
        issue.click()
        expect(pane.locator("output")).to_have_text("22222222-0000-0000-0000-000000000222")
        first = page.evaluate("window.__claims[0]")
        assert first["p_revision"]==1 and first["p_entry_id"]==ids[0]
        assert first["p_prize_cents"]==2400 and first["p_scratch_scores"]==[185,190,195,200,205]
        p = page.evaluate("JSON.stringify(publishLocal())")
        for secret in [*ids,first["p_session_id"],"22222222-0000-0000-0000-000000000222","prize_cents","privateClaim","claimEntryId","11111111-0000-0000-0000-000000000111"]:
            assert secret not in p,secret

        page.locator("#v10tools").click()
        with ctx.expect_page() as opened:
            page.get_by_role("button",name="Open results").click()
        board=opened.value
        expect(board.get_by_text(names[0],exact=True).first).to_be_visible()
        expect(board.get_by_text("22222222-0000-0000-0000-000000000222",exact=True)).to_have_count(0)
        board.close()

        page.locator("#c").click()
        page.get_by_role("button",name="Game 5",exact=True).click()
        page.locator("[data-lane='1']").click()
        set_score(page,names[0],5,215)
        stats.click()
        expect(pane).to_contain_text("changed after finalization")
        expect(issue).to_have_count(0)
        finalize.click()
        pick.select_option(label=names[0])
        issue.click()
        expect(pane).to_contain_text("The same linked result was updated")
        expect(pane.locator("output")).to_be_hidden()
        correction = page.evaluate("window.__claims[1]")
        assert correction=={**first,"p_revision":2,"p_scratch_scores":[185,190,195,200,215]}
        assert not unexpected, unexpected
        assert not errors, errors
        browser.close()
        print("PASS: mobile guest registration, two lanes, public scores, finalized settlement, blocked incomplete/dirty entries, and correction using the same private registration.")


if __name__=="__main__":
    server=ThreadingHTTPServer(("127.0.0.1",0),partial(SilentHandler,directory=str(ROOT)))
    Thread(target=server.serve_forever,daemon=True).start()
    try:
        run(f"http://127.0.0.1:{server.server_port}")
    finally:
        server.shutdown()
