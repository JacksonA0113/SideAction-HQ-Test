"""Test the disabled default and configured staging UI with mocked auth/RPC calls."""
import functools
import os
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
FAKE_SDK = """
export function createClient() {
  const ids = {
    'owner@example.test': 'f1000000-0000-4000-8000-000000000001',
    'bowler@example.test': 'f1000000-0000-4000-8000-000000000003',
    'other@example.test': 'f1000000-0000-4000-8000-000000000004',
  };
  const profiles = new Map(), verified = new Map();
  const mockCode = '265b43bb-3000-42e8-a88e-45d11b9d91a7';
  let user, role, handler, complimentary = false, entry, claimant;
  const ok = data => Promise.resolve({data,error:null});
  return {
    auth:{
      onAuthStateChange(callback){handler=callback; callback('INITIAL_SESSION');},
      getUser(){return ok({user});},
      signUp(){return ok({user:null,session:null});},
      resetPasswordForEmail(){return ok({});},
      signInWithPassword({email}){
        role=email==='owner@example.test'?'owner':'none';
        user={id:ids[email]}; handler('SIGNED_IN', {user}); return ok({});
      },
      setSession(tokens){
        if(tokens.access_token!=='mock-access' || tokens.refresh_token!=='mock-refresh')return Promise.resolve({error:{message:'bad fixture token'}});
        role='none'; user={id:ids['bowler@example.test']}; handler('SIGNED_IN', {user}); return ok({});
      },
      signOut(){user=null; handler('SIGNED_OUT'); return ok({});}
    },
    from(){
      return {
        select(){return {eq(){return {maybeSingle(){return ok(profiles.get(user.id))}}}}},
        insert(p){profiles.set(user.id,p); return ok(null);},
        update(p){return {eq(){profiles.set(user.id,p); return ok(null)}};}
      };
    },
    rpc(name, args) {
      if(name==='sa_account_info')return ok({user_id:user.id,membership_kind:role,verified_usbc:verified.get(user.id)||null});
      if(name==='sa_set_verified_usbc'){verified.set(args.p_user_id,args.p_usbc_number); return ok(null);}
      if(name==='sa_my_bowler_history')return ok(user.id===claimant&&entry?[entry]:[]);
      if(name==='sa_set_complimentary'){const changed=complimentary!==args.p_grant; complimentary=args.p_grant; return ok(changed);}
      if(name==='sa_prepare_bowler_result'){
        entry={event_name:args.p_event_name,event_date:args.p_event_date,scratch_scores:args.p_scratch_scores,prize_cents:args.p_prize_cents};
        return ok({status:'ready',code:mockCode,expires_at:'2027-01-10T00:00:00Z'});
      }
      if(name==='sa_claim_bowler_result'){
        if (!entry || claimant || args.p_code !== mockCode) return ok(false);
        claimant=user.id; return ok(true);
      }
      return ok(null);
    }
  };
}
"""


def login(page, email):
    page.locator("#auth-form").get_by_label("Email", exact=True).fill(email)
    page.locator("#auth-form").get_by_label("Password", exact=True).fill("mock-only-password")
    page.get_by_role("button", name="Sign in", exact=True).click()
    expect(page.get_by_role("heading", name="Your profile")).to_be_visible()


def run():
    handler = functools.partial(SimpleHTTPRequestHandler, directory=str(ROOT))
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=os.getenv("CHROMIUM_BIN", "/usr/bin/chromium"), args=["--no-sandbox"])
            page = browser.new_page(viewport={"width":390,"height":844}, is_mobile=True, has_touch=True)
            errors = []
            page.on("pageerror", lambda err: errors.append(str(err)))
            url = f"http://127.0.0.1:{server.server_port}/accounts.html"
            sdk_requests = []
            number_attempts = []
            reviewed = False

            def intercept_number_login(route):
                payload = route.request.post_data_json
                number_attempts.append(payload)
                if reviewed and payload == {"number":"00-TEST0","password":"mock-only-password"}:
                    route.fulfill(status=200, json={"ok":True,"access_token":"mock-access","refresh_token":"mock-refresh"})
                else:
                    route.fulfill(status=401,json={"ok":False,"error":"Could not sign in with that number and password."})

            page.route("**/api/sideaction/usbc-sign-in",intercept_number_login)
            public_url = f"http://127.0.0.1:{server.server_port}/results.html?local=1"

            def intercept_sdk(route):
                sdk_requests.append(route.request.url)
                route.fulfill(status=200, content_type="application/javascript", body=FAKE_SDK,
                              headers={"access-control-allow-origin":"*"})

            page.route("https://cdn.jsdelivr.net/**", intercept_sdk)
            page.goto(public_url)
            expect(page.get_by_role("link", name="Bowler account (optional)")).to_have_count(0)
            page.goto(url)
            expect(page.get_by_role("link", name="Continue to public results as a guest")).to_be_visible()
            expect(page.get_by_text("Staging is not configured. Sign-in and billing are off.")).to_be_visible()
            expect(page.get_by_role("button", name="Sign in", exact=True)).to_have_count(0)
            expect(page.get_by_role("button", name="Sign in with USBC number")).to_have_count(0)
            assert sdk_requests == []
            page.route("**/accounts-staging-config.mjs", lambda route: route.fulfill(
                status=200, content_type="application/javascript",
                body='export default {enabled:true,supabaseUrl:"https://mock.supabase.co",supabasePublishableKey:"sb_publishable_mock",enableUsbcSignIn:true};'))
            page.goto(public_url)
            page.get_by_role("link", name="Bowler account (optional)").click()
            page.locator("#auth-form").get_by_label("Email", exact=True).fill("new-bowler@example.test")
            page.locator("#auth-form").get_by_label("Password", exact=True).fill("mock-only-password")
            page.get_by_role("button", name="Create an account").click()
            expect(page.get_by_text("If registration is available for this address, check your email before signing in.")).to_be_visible()
            page.get_by_role("button", name="Reset password").click()
            expect(page.get_by_text("If the address has an account, a reset email will arrive.")).to_be_visible()
            login(page, "bowler@example.test")
            expect(page.get_by_text("No director membership")).to_be_visible()
            expect(page.get_by_role("heading", name="Owner controls")).to_have_count(0)
            page.get_by_label("Display name").fill("Mock Bowler")
            expect(page.get_by_text("Add your USBC number to finish setup", exact=False)).to_be_visible()
            expect(page.get_by_role("button", name="Link my result")).to_have_count(0)
            usbc = page.locator("#profile-form").get_by_label("USBC number (required)", exact=True)
            expect(usbc).to_have_attribute("required", "")
            page.get_by_role("button", name="Save profile").click()
            assert usbc.evaluate("(input) => input.validity.valueMissing")
            target = os.getenv("BOWLER_REQUIRED_SCREENSHOT")
            if target:
                page.locator("#account-panel").screenshot(path=target, animations="disabled")
            page.locator("#profile-form").get_by_label("USBC number (required)", exact=True).fill("00-test0")
            page.get_by_role("button", name="Save profile").click()
            expect(page.get_by_text("Profile saved.")).to_be_visible()
            expect(page.locator("#profile-form").get_by_label("USBC number (required)", exact=True)).to_have_value("00-TEST0")
            page.get_by_role("button", name="Sign out").click()
            page.locator("#usbc-login-form").get_by_label("USBC number", exact=True).fill("00-test0")
            page.get_by_label("Bowler password").fill("mock-only-password")
            page.get_by_role("button", name="Sign in with USBC number").click()
            expect(page.get_by_text("Could not sign in with that number and password.", exact=False)).to_be_visible()
            expect(page.get_by_label("Bowler password")).to_have_value("")
            login(page, "owner@example.test")
            expect(page.get_by_role("heading", name="Owner controls")).to_be_visible()
            expect(page.get_by_text("Director access is ready. If you also bowl", exact=False)).to_be_visible()
            page.get_by_label("Account reference to review").fill("f1000000-0000-4000-8000-000000000003")
            page.get_by_label("Externally checked number").fill("00-TEST0")
            page.once("dialog", lambda dialog: dialog.accept())
            page.get_by_role("button", name="Mark reviewed").click()
            expect(page.get_by_text("Review recorded.")).to_be_visible()
            reviewed = True
            page.get_by_label("Account reference", exact=True).fill("f1000000-0000-4000-8000-000000000003")
            page.once("dialog", lambda dialog: dialog.accept())
            page.get_by_role("button", name="Grant complimentary lifetime access").click()
            expect(page.get_by_text("Complimentary access granted.")).to_be_visible()
            page.get_by_label("Event reference").fill("mock-event")
            page.get_by_label("Registration reference").fill("mock-entry")
            page.get_by_label("Event name").fill("Five-game mock")
            page.get_by_label("Event date").fill("2026-12-11")
            page.get_by_label("Scratch scores", exact=False).fill("180,190,200,210,220")
            page.get_by_label("Prize winnings", exact=False).fill("25.50")
            page.get_by_role("button", name="Save result and create code").click()
            expect(page.get_by_text("Result saved. Give the code only to this bowler.")).to_be_visible()
            code = page.locator("#issued-code").inner_text()
            assert len(code) == 36
            page.get_by_role("button", name="Sign out").click()
            expect(page.locator("#issued-code")).to_have_text("")
            page.locator("#usbc-login-form").get_by_label("USBC number", exact=True).fill("00-test0")
            page.get_by_label("Bowler password").fill("mock-only-password")
            page.get_by_role("button", name="Sign in with USBC number").click()
            expect(page.get_by_role("heading", name="Your profile")).to_be_visible()
            expect(page.get_by_text("Your verified USBC number can sign in to SideAction HQ.")).to_be_visible()
            expect(page.get_by_text("No linked results yet.")).to_be_visible()
            page.get_by_label("Result code").fill(code)
            page.get_by_role("button", name="Link my result").click()
            expect(page.get_by_text("Result linked to your private history.")).to_be_visible()
            expect(page.get_by_text("2026-12-11 · Five-game mock: 180 / 190 / 200 / 210 / 220 · Prize $25.50")).to_be_visible()
            expect(page.locator("#history-summary")).to_contain_text("200.0")
            expect(page.locator("#history-summary")).to_contain_text("$25.50")
            page.get_by_role("button", name="Sign out").click()
            login(page, "other@example.test")
            expect(page.get_by_role("heading", name="My linked results")).to_have_count(0)
            page.get_by_label("Display name").fill("Mock Other")
            page.locator("#profile-form").get_by_label("USBC number (required)", exact=True).fill("00-TEST1")
            page.get_by_role("button", name="Save profile").click()
            expect(page.get_by_text("No linked results yet.")).to_be_visible()
            expect(page.locator("#history")).not_to_contain_text("$25.50")
            page.get_by_label("Result code").fill(code)
            page.get_by_role("button", name="Link my result").click()
            expect(page.get_by_text("This code could not be linked.", exact=False)).to_be_visible()
            assert not page.evaluate("document.documentElement.scrollWidth > innerWidth")
            assert not errors, errors
            assert len(sdk_requests) == 1, sdk_requests
            assert number_attempts == [{"number":"00-TEST0","password":"mock-only-password"}]*2
            print("Passed: guest path, director email without USBC, unverified USBC denial, reviewed-number login, signup/reset, private five-game scores and prizes, no code reuse or account cross-over.")
            browser.close()
    finally:
        server.shutdown()


if __name__ == "__main__":
    run()
