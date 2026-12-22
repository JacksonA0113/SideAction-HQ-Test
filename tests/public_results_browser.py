"""Exercise results.html in Chromium using mock data; never touches the production database."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import os
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
BOWLERS = [
    {"name":"Amber Test", "scores":["240","0","213","300","197"], "entries":["Blind Draw Doubles"]},
    {"name":"Bobby Test", "scores":["206","223","198","","201"], "entries":["Scratch Reverse Brackets"]},
]
MATCH = {"a":"Amber Test","b":"Bobby Test","sa":240,"sb":206,"w":"Amber Test","split":False}
FIXTURE = {
    "updated":"2026-12-11T00:00:00Z",
    "events":{
        "Scratch Brackets":{"brackets":[[[MATCH],[MATCH],[MATCH]], [[MATCH],[MATCH],[MATCH]]]},
        "Scratch Reverse Brackets":{"brackets":[[[MATCH],[MATCH],[MATCH]]]},
        "Blind Draw Doubles":{"teams":[{"names":["Amber Test", "Bobby Test"],"total":223}]},
        "Scratch High Game & Series":[[{"name":"Amber Test","score":240}],[{"name":"Bobby Test","score":223}],[],[{"name":"Bobby Test","score":627}]],
        "Scratch Eliminator":[[{"name":"Amber Test","score":240,"status":"Advances"}]],
    },
    "people": BOWLERS,
    "history":[{"date":"2026-12-10T00:00:00Z", "people":[
        {"id":"amber","name":"Amber Test","scores":[250,255,300,215,236],"wins":{"Scratch Brackets":2}},
        {"id":"bobby","name":"Bobby Test","scores":[206,223,198],"wins":{}},
    ]}],
    "tournament":{
        "name":"Mock Sweeper", "format":"sweeper","scoring":"handicap","qualifyingGames":5,
        "standings":[{"place":1,"name":"Amber Test","scores":[240,0,213,300,197],"total":1050,"scratch":950}],
        "matchRounds":[[{"a":"Amber Test","b":"Bobby Test","scoreA":240,"scoreB":206,"winner":"Amber Test"}]],
        "payouts":[{"place":1,"name":"Amber Test","amount":6050}],
    },
}

class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

def main():
    server = ThreadingHTTPServer(("127.0.0.1",0), partial(Quiet, directory=ROOT))
    Thread(target=server.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{server.server_port}"
    with sync_playwright() as pw:
        executable = os.environ.get("CHROMIUM")
        options = {"executable_path": executable, "args":["--disable-gpu","--single-process","--no-zygote"]} if executable else {}
        browser = pw.chromium.launch(**options, timeout=10000)
        context = browser.new_context(viewport={"width":390,"height":844}, is_mobile=True, has_touch=True)
        context.set_default_timeout(6000)
        errors, calls = [], []
        public_data = json.loads(json.dumps(FIXTURE))
        public_data["people"][0]["name"] = "Public Amber"
        adjusted = {**MATCH, "sa":210, "sb":195, "ha":225, "hb":235, "w":"Bobby Test"}
        public_data["events"]["Handicap Brackets"] = {"brackets":[[[adjusted],[MATCH],[MATCH]]]}
        public_data["events"]["Handicap Reverse Brackets"] = {"brackets":[[[adjusted],[MATCH],[MATCH]]]}
        def route_network(route):
            url = route.request.url
            if url.startswith(origin) or url.startswith("data:"):
                route.continue_()
            elif url.startswith("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"):
                calls.append("read stub")
                route.fulfill(content_type="application/javascript", body="""
                    window.supabase = {createClient() { return {from(table) {
                      if (table !== 'live_board') throw Error('Unexpected table: ' + table);
                      return {select(columns) {
                        if (columns !== 'payload') throw Error('Unexpected fields');
                        return {eq(key, id) {
                          if (key !== 'id' || id !== 1) throw Error('Unexpected filter');
                          return {maybeSingle() {return Promise.resolve({data:{payload:window.fixture},error:null});}};
                        }};
                      }};
                    }};}};
                """)
            else:
                calls.append("blocked: " + url)
                route.abort()
        context.route("**/*", route_network)
        context.add_init_script("window.fixture=" + json.dumps(public_data) + "; window.print=()=>{window.didPrint=true};")
        page = context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(origin + "/results.html?local=1")
        page.evaluate("(board) => localStorage.setItem('sideaction-v10-public', JSON.stringify(board))",FIXTURE)
        page.reload()
        expect(page.get_by_role("status")).to_have_text("Local preview · visible only in this browser")
        expect(page.get_by_role("heading",name="Live results")).to_be_visible()
        expect(page.get_by_role("heading",name="Mock Sweeper")).to_be_visible()
        expect(page.get_by_text("1. Amber Test · $60.50", exact=True)).to_be_visible()
        expect(page.get_by_text("Round 1 · Amber Test (240) vs Bobby Test (206) · Winner: Amber Test", exact=True)).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), "Mobile page scrolls horizontally"
        assert not calls, "The explicit local preview must not contact even the read-only backend"
        page.locator("#event").get_by_role("button", name="Scratch Reverse Brackets", exact=True).click()
        assert page.locator(".round h4").all_text_contents() == ["Game 3","Game 2","Game 1"]
        expect(page.locator(".match.won")).to_have_count(1)
        page.locator("#event").get_by_role("button", name="Scratch Brackets", exact=True).click()
        assert page.locator("details").count() == 2
        page.evaluate("dispatchEvent(new Event('beforeprint'))")
        assert page.locator("details[open]").count() == 2
        page.evaluate("dispatchEvent(new Event('afterprint'))")
        assert page.locator("details[open]").count() == 1
        page.locator("#event").get_by_role("button", name="Bowler scores", exact=True).click()
        page.get_by_role("searchbox").fill("Amber")
        expect(page.locator(".score-person")).to_have_count(1)
        assert page.locator(".game span").all_text_contents() == [f"Game {g}" for g in range(1,6)]
        assert page.locator(".game strong").all_text_contents() == ["240","0","213","300","197"]
        page.get_by_role("searchbox").fill("missing name")
        expect(page.get_by_text("No matching bowlers.",exact=True)).to_be_visible()
        page.get_by_role("searchbox").clear()
        expect(page.locator(".game strong").last).to_have_text("201")
        page.locator("#category").select_option("High series")
        page.get_by_role("button",name="1. Amber Test",exact=True).click()
        expect(page.get_by_text("800 Club",exact=True)).to_be_visible()
        expect(page.get_by_text("Achievements",exact=False)).to_be_visible()
        expect(page.get_by_text("Amber Test · 805 series",exact=False)).to_be_visible()
        page.get_by_role("button",name="Light mode").click()
        expect(page.locator("html")).to_have_class("light")
        page.emulate_media(media="print")
        expect(page.get_by_role("searchbox")).to_be_hidden()
        page.emulate_media(media="screen")
        updated = json.loads(json.dumps(FIXTURE))
        updated["people"][0]["scores"][4] = "211"
        writer = context.new_page()
        writer.goto(origin + "/results.html?local=1")
        writer.evaluate("(board) => localStorage.setItem('sideaction-v10-public', JSON.stringify(board))", updated)
        expect(page.locator(".score-person").first.locator(".game strong").last).to_have_text("211")
        filters = page.get_by_role("group", name="Filter results by event")
        reverse = filters.get_by_role("button", name="Scratch Reverse Brackets", exact=True)
        reverse.click()
        page.get_by_role("searchbox").fill("aMbEr")
        reverse.focus()
        updated["updated"] = "2026-12-22T01:00:00Z"
        writer.evaluate("(board) => localStorage.setItem('sideaction-v10-public', JSON.stringify(board))", updated)
        expect(reverse).to_be_focused()
        expect(reverse).to_have_attribute("aria-pressed", "true")
        del updated["events"]["Scratch Reverse Brackets"]
        writer.evaluate("(board) => localStorage.setItem('sideaction-v10-public', JSON.stringify(board))", updated)
        expect(reverse).to_have_count(0)
        all_events = filters.get_by_role("button", name="All events", exact=True)
        expect(all_events).to_have_attribute("aria-pressed", "true")
        expect(all_events).to_be_focused()
        expect(page.get_by_role("searchbox")).to_have_value("aMbEr")
        writer.evaluate("(board) => localStorage.setItem('sideaction-v10-public', JSON.stringify(board))", FIXTURE)
        writer.close()
        page.goto(origin + "/results.html")
        expect(page.get_by_role("status")).to_contain_text("Published results")
        for label, first_game in [("Handicap Brackets", "Game 1"), ("Handicap Reverse Brackets", "Game 3")]:
            page.locator("#event").get_by_role("button", name=label, exact=True).click()
            first = page.locator(".round").first
            expect(first.get_by_role("heading", name=first_game, exact=True)).to_be_visible()
            expect(first.locator(".match strong")).to_have_text(["225 handicap", "235 handicap"])
            expect(first.get_by_text("Winner: Bobby Test", exact=True)).to_be_visible()
            expect(page.locator(".round").nth(1).locator(".match strong")).to_have_text(["240 scratch", "206 scratch"])
        page.locator("#event").get_by_role("button", name="Bowler scores", exact=True).click()
        expect(page.locator(".score-person > strong").first).to_have_text("Public Amber")
        assert calls == ["read stub"], calls
        page.goto(origin + "/results.html?local=1&print=1")
        page.wait_for_function("window.didPrint")
        assert page.locator("details[open]").count() == 3
        page.set_viewport_size({"width":320,"height":800})
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), "Small mobile page scrolls horizontally"
        desktop = browser.new_page(viewport={"width":1280,"height":800})
        desktop.route("**/*", route_network)
        desktop.goto(origin + "/results.html?local=1")
        desktop.evaluate("(board) => localStorage.setItem('sideaction-v10-public', JSON.stringify(board))",FIXTURE)
        desktop.reload()
        expect(desktop.get_by_role("heading",name="Scratch Brackets",exact=True)).to_be_visible()
        assert desktop.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
        assert not errors, errors
        browser.close()
    server.shutdown()
    print("PASS: mobile (320px and 390px), desktop, brackets/reverse, five-game/zero score, filtering, preview/public separation, poll-free local updates, tournament, leaderboards, theme and print layout")

if __name__ == "__main__":
    main()
