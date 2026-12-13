"""Fictional mobile staging walkthrough; no upstream calls or real sign-ins."""
from functools import partial
import os
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
DIRECTOR_A = "89000000-0000-4000-8000-000000000002"
FAKE_SDK = """
export function createClient() {
 const ids = {
   'owner@example.test':'89000000-0000-4000-8000-000000000001',
   'director-a@example.test':'89000000-0000-4000-8000-000000000002',
   'director-b@example.test':'89000000-0000-4000-8000-000000000003',
   'bowler@example.test':'89000000-0000-4000-8000-000000000004',
 };
 const comp = new Set([ids['director-b@example.test']]);
 let user = null, authChange;
 const calls = [];
 window.fixtureCalls = calls;
 const ok = data => Promise.resolve({data,error:null});
 const deny = message => Promise.resolve({data:null,error:{message}});
 const membership = () => user?.id === ids['owner@example.test'] ? 'owner' : comp.has(user?.id) ? 'complimentary' : 'none';
 return {
   auth:{
     onAuthStateChange(fn){authChange=fn;fn('INITIAL_SESSION');},
     getUser(){return ok({user});},
     signInWithPassword({email,password}) {
       if (password !== 'mock-password-only' || !ids[email]) return deny('Bad credentials');
       user={id:ids[email]}; authChange('SIGNED_IN',{user}); return ok({user});
     },
     signOut(){user=null; authChange('SIGNED_OUT'); return ok({});}
   },
   from(table) {
      if (table !== 'sa_bowler_profile') throw Error('Unexpected table '+table);
      return {select(){return {eq(){return {maybeSingle(){return ok(null)}}}}}};
   },
   rpc(name,args){
      calls.push({name,args,actor:user?.id});
      if(name==='sa_account_info')return ok({user_id:user.id,membership_kind:membership(),verified_usbc:null});
      if(name==='sa_set_complimentary'){
        if(membership()!=='owner')return deny('Owner role required');
        const changed=comp.has(args.p_user_id)!==args.p_grant;
        if(args.p_grant)comp.add(args.p_user_id); else comp.delete(args.p_user_id);
        return ok(changed);
      }
      if(name==='sa_prepare_bowler_result'){
        if(!['owner','complimentary'].includes(membership()))return deny('Director role required');
        return ok({status:'ready',code:'265b43bb-3000-42e8-a88e-45d11b9d91a7',expires_at:'2027-01-10T00:00:00Z'});
      }
      return deny('Unexpected RPC '+name);
   }
 };
}
"""


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def run(base):
    with sync_playwright() as p:
        browser = p.chromium.launch(
            executable_path=os.environ.get("CHROMIUM_PATH", "/usr/bin/chromium"),
            headless=True,
            args=["--no-sandbox"],
        )
        context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        unexpected = []

        def route(r):
            request = r.request.url
            if request == base + "/accounts-staging-config.mjs":
                r.fulfill(status=200, content_type="application/javascript",
                          body='export default {enabled:true,supabaseUrl:"https://mock.supabase.co",supabasePublishableKey:"sb_publishable_mock"};')
            elif request.startswith(base + "/"):
                r.continue_()
            elif request.startswith("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@"):
                r.fulfill(status=200, content_type="application/javascript", body=FAKE_SDK,
                          headers={"Access-Control-Allow-Origin": "*"})
            else:
                unexpected.append(request)
                r.abort()

        context.route("**/*", route)
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(base + "/accounts.html")
        alert = page.get_by_role("status")
        director = page.get_by_role("heading", name="Record a mock result")
        owner = page.get_by_role("heading", name="Owner controls")
        plan_info = page.get_by_text("Billing is not activated in this preview.", exact=False)

        def login(email):
            page.locator("#auth-form").get_by_label("Email", exact=True).fill(email)
            page.locator("#auth-form").get_by_label("Password", exact=True).fill("mock-password-only")
            page.get_by_role("button", name="Sign in", exact=True).click()
            expect(page.get_by_role("heading", name="Your profile")).to_be_visible()

        def logout():
            page.get_by_role("button", name="Sign out", exact=True).click()
            expect(page.get_by_role("button", name="Sign in", exact=True)).to_be_visible()
            expect(page.locator("#issued-code")).to_have_text("")

        def grant_or_revoke(grant):
            page.get_by_label("Account reference", exact=True).fill(DIRECTOR_A)
            page.once("dialog", lambda dialog: dialog.accept())
            name = "Grant complimentary lifetime access" if grant else "Revoke complimentary access"
            page.get_by_role("button", name=name, exact=True).click()
            expect(alert).to_have_text("Complimentary access granted." if grant else "Complimentary access revoked.")

        def assert_no_checkout():
            expect(plan_info).to_contain_text("does not require a card")
            expect(page.get_by_role("button", name="Checkout", exact=False)).to_have_count(0)
            expect(page.get_by_role("link", name="Checkout", exact=False)).to_have_count(0)
            expect(page.locator("input[autocomplete^='cc-']")).to_have_count(0)

        expect(director).to_have_count(0)
        expect(owner).to_have_count(0)
        expect(page.get_by_role("link", name="Continue to public results as a guest")).to_be_visible()
        assert_no_checkout()
        login("bowler@example.test")
        expect(director).to_have_count(0)
        expect(owner).to_have_count(0)
        logout()

        login("director-a@example.test")
        expect(page.locator("#membership")).to_have_text("No director membership")
        expect(director).to_have_count(0)
        logout()
        login("owner@example.test")
        expect(director).to_be_visible()
        expect(owner).to_be_visible()
        grant_or_revoke(True)
        logout()

        login("director-a@example.test")
        expect(page.locator("#membership")).to_have_text("Complimentary lifetime director")
        expect(director).to_be_visible()
        expect(owner).to_have_count(0)
        assert_no_checkout()
        page.get_by_label("Event reference").fill("director-a-event")
        page.get_by_label("Registration reference").fill("fixture-entry")
        page.get_by_label("Event name").fill("Fictional five-game event")
        page.get_by_label("Event date").fill("2026-12-13")
        page.get_by_label("Scratch scores", exact=False).fill("180,190,200,210,220")
        page.get_by_label("Prize winnings", exact=False).fill("27.00")
        page.get_by_role("button", name="Save result and create code").click()
        expect(alert).to_contain_text("Result saved")
        expect(page.locator("#issued-code")).to_have_text("265b43bb-3000-42e8-a88e-45d11b9d91a7")
        assert page.evaluate("""() => {
          const result = fixtureCalls.find(c=>c.name==='sa_prepare_bowler_result');
          return result.actor === '89000000-0000-4000-8000-000000000002'
            && result.args.p_prize_cents === 2700 && !('p_usbc_number' in result.args);
        }""")
        logout()

        login("director-b@example.test")
        expect(director).to_be_visible()
        expect(owner).to_have_count(0)
        expect(page.get_by_label("Event reference")).to_have_value("")
        expect(page.locator("#issued-code")).to_have_text("")
        logout()

        login("owner@example.test")
        grant_or_revoke(False)
        logout()
        login("director-a@example.test")
        expect(page.locator("#membership")).to_have_text("No director membership")
        expect(director).to_have_count(0)
        logout()
        login("director-b@example.test")
        expect(page.locator("#membership")).to_have_text("Complimentary lifetime director")
        expect(director).to_be_visible()
        assert_no_checkout()
        assert page.evaluate("fixtureCalls.every(c=>c.name!=='sa_my_bowler_history')")
        assert not page.evaluate("document.documentElement.scrollWidth > innerWidth")
        assert not errors, errors
        assert not unexpected, unexpected
        print("Mobile staging director walkthrough passed: owner-only grant/revoke, no USBC or card, fictional result/prize, separate directors and no payment traffic.")
        browser.close()


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=str(ROOT)))
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        run(f"http://127.0.0.1:{server.server_port}")
    finally:
        server.shutdown()
