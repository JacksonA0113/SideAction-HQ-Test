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
  const ownerId = 'f1000000-0000-4000-8000-000000000001';
  const bowlerId = 'f1000000-0000-4000-8000-000000000003';
  let user, role, profile, handler, complimentary = false, linked;
  const ok = data => Promise.resolve({data,error:null});
  return {
    auth:{
      onAuthStateChange(callback){handler=callback; callback('INITIAL_SESSION');},
      getUser(){return ok({user});},
      signInWithPassword({email}){
        role=email==='owner@example.test'?'owner':'none';
        user={id:role==='owner'?ownerId:bowlerId}; handler('SIGNED_IN'); return ok({});
      },
      signOut(){user=null; handler('SIGNED_OUT'); return ok({});}
    },
    from(){
      return {
        select(){return {eq(){return {maybeSingle(){return ok(role==='owner'?null:profile)}}}}},
        insert(p){profile=p; return ok(null);},
        update(p){return {eq(){profile=p; return ok(null)}};}
      };
    },
    rpc(name, args) {
      if(name==='sa_account_info')return ok({user_id:user.id,membership_kind:role,verified_usbc:null});
      if(name==='sa_my_registration_results')return ok(role==='none'&&linked?[linked]:[]);
      if(name==='sa_set_complimentary'){const changed=complimentary!==args.p_grant; complimentary=args.p_grant; return ok(changed);}
      if(name==='sa_record_registration_result'){
        linked={event_name:args.p_event_name,event_date:args.p_event_date,scratch_scores:args.p_scratch_scores};
        return ok('mock-result');
      }
      return ok(null);
    }
  };
}
"""


def login(page, email):
    page.get_by_label("Email", exact=True).fill(email)
    page.get_by_label("Password", exact=True).fill("mock-only-password")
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

            def intercept_sdk(route):
                sdk_requests.append(route.request.url)
                route.fulfill(status=200, content_type="application/javascript", body=FAKE_SDK,
                              headers={"access-control-allow-origin":"*"})

            page.route("https://cdn.jsdelivr.net/**", intercept_sdk)
            page.goto(url)
            expect(page.get_by_text("Staging is not configured. Sign-in and billing are off.")).to_be_visible()
            expect(page.get_by_role("button", name="Sign in", exact=True)).to_have_count(0)
            assert sdk_requests == []
            page.route("**/accounts-staging-config.mjs", lambda route: route.fulfill(
                status=200, content_type="application/javascript",
                body='export default {enabled:true,supabaseUrl:"https://mock.supabase.co",supabasePublishableKey:"sb_publishable_mock"};'))
            page.reload()
            login(page, "bowler@example.test")
            expect(page.get_by_text("No director membership")).to_be_visible()
            expect(page.get_by_role("heading", name="Owner controls")).to_have_count(0)
            page.get_by_label("Display name").fill("Mock Bowler")
            page.locator("#profile-form").get_by_label("USBC number (optional)", exact=True).fill("00-test0")
            page.get_by_label("Link future director-submitted results", exact=False).check()
            page.get_by_role("button", name="Save profile").click()
            expect(page.get_by_text("Profile saved.")).to_be_visible()
            expect(page.locator("#profile-form").get_by_label("USBC number (optional)", exact=True)).to_have_value("00-TEST0")
            page.get_by_role("button", name="Sign out").click()
            login(page, "owner@example.test")
            expect(page.get_by_role("heading", name="Owner controls")).to_be_visible()
            page.get_by_label("Account reference", exact=True).fill("f1000000-0000-4000-8000-000000000003")
            page.once("dialog", lambda dialog: dialog.accept())
            page.get_by_role("button", name="Grant complimentary lifetime access").click()
            expect(page.get_by_text("Complimentary access granted.")).to_be_visible()
            page.get_by_label("Event reference").fill("mock-event")
            page.get_by_label("Registration reference").fill("mock-entry")
            page.get_by_label("Event name").fill("Five-game mock")
            page.get_by_label("Event date").fill("2026-12-11")
            page.get_by_label("Scratch scores", exact=False).fill("185,199,203,214,220")
            page.locator("#result-form").get_by_label("USBC number (optional)").fill("00-TEST0")
            page.get_by_role("button", name="Record mock result").click()
            expect(page.get_by_text("Mock result recorded.")).to_be_visible()
            page.get_by_role("button", name="Sign out").click()
            login(page, "bowler@example.test")
            expect(page.get_by_text("2026-12-11 · Five-game mock: 185 / 199 / 203 / 214 / 220")).to_be_visible()
            assert not page.evaluate("document.documentElement.scrollWidth > innerWidth")
            assert not errors, errors
            assert len(sdk_requests) == 1, sdk_requests
            print("Passed: disabled-by-default, mobile profile, owner mock grant, five-game mock history.")
            browser.close()
    finally:
        server.shutdown()


if __name__ == "__main__":
    run()
