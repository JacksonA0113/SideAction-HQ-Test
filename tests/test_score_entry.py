"""Local browser regression: python tests/test_score_entry.py (requires Playwright and Chromium)."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
import os

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
BROWSER = os.environ.get("CHROMIUM_PATH", "/usr/bin/chromium")


class SilentHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def set_score(page, name, game, number, advance=True):
    field = page.get_by_role("spinbutton", name=f"{name} Game {game} scratch score")
    field.fill(str(number))
    if advance:
        field.press("Tab")
    return field


def run(base):
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=BROWSER, headless=True, args=["--no-sandbox"])
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True,
                                  device_scale_factor=2, accept_downloads=True)
        blocked = []

        def route(r):
            url = r.request.url
            if url.startswith(base + "/"):
                r.continue_()
            elif "@supabase/supabase-js" in url:
                r.fulfill(content_type="application/javascript", body="""window.supabase={
                  createClient: () => ({
                    auth:{getUser:async()=>({data:{user:null}})},
                    from:()=>{throw Error('No cloud access in isolated browser test')}
                  })
                };""")
            else:
                blocked.append(url)
                r.abort()

        ctx.route("**/*", route)
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("dialog", lambda d: d.accept() if d.type == "confirm" else d.dismiss())
        page.goto(base + "/")
        page.wait_for_function("ready()")
        names = ["Mock Ada", "Mock Ben", "Mock Cam", "Mock Dev", "Mock Eli", "Mock Fran", "Mock Gia", "Mock Hal"]
        for i, name in enumerate(names):
            page.locator("#rn").fill(name)
            page.locator("#rh").fill(str(24 + i))
            page.get_by_label("Lane number").fill(str(i % 2 + 7))
            for event in "bsuvdhqxy":
                page.locator(f"#check{event}").check()
            page.get_by_role("button", name="Save bowler").click()
        assert page.evaluate("data.people.length") == 8

        page.locator("#c").click()
        expect(page.get_by_role("group", name="Games").get_by_role("button")).to_have_count(3)
        page.locator("#laneCount").fill("8")
        page.locator("#laneCount").press("Tab")
        expect(page.get_by_role("group", name="Lanes").get_by_role("button")).to_have_count(10)
        expect(page.locator("[data-lane='7'] small")).to_have_text("0/4")
        expect(page.locator("[data-lane='8'] small")).to_have_text("0/4")
        page.locator("#sessionGameCount").fill("5")
        page.get_by_role("button", name="Set game count").click()
        expect(page.get_by_role("group", name="Games").get_by_role("button")).to_have_count(5)

        page.locator("#n").click()
        page.get_by_role("button", name="Enable tournament mode").click()
        page.get_by_label("Tournament name").fill("Mock Five-Game Sweeper")
        page.get_by_label("Scoring").select_option("handicap")
        page.get_by_label("Qualifying games").fill("5")
        page.get_by_label("Prize amounts by place ($)").fill("100,60,40")
        page.get_by_role("button", name="Save tournament setup").click()
        expect(page.get_by_text("5 games · 0/8 complete")).to_be_visible()
        page.locator("#c").click()

        page.locator("#sessionGameCount").fill("4")
        page.get_by_role("button", name="Set game count").click()
        expect(page.locator("#gameCountMessage")).to_contain_text("Reduce the qualifying game count")

        # Blur of an edited score must not destroy the lane button being tapped.
        page.get_by_role("button", name="Game 4", exact=True).click()
        page.locator("[data-lane='7']").tap()
        expect(page.locator("#progress11")).to_contain_text("0 / 4")
        set_score(page, "Mock Ada", 4, 210, advance=False)
        page.locator("[data-lane='8']").tap()
        expect(page.get_by_role("spinbutton", name="Mock Ada Game 4 scratch score")).to_have_count(0)
        expect(page.get_by_role("spinbutton", name="Mock Ben Game 4 scratch score")).to_be_visible()
        expect(page.locator("[data-lane='7'] small")).to_have_text("1/4")
        page.locator("[data-lane='7']").tap()
        expect(page.locator("#quickRows tr").filter(has_text="Mock Ada").locator("td").last).to_have_text("234")
        page.locator("#missing11").check()
        expect(page.get_by_role("spinbutton", name="Mock Ada Game 4 scratch score")).to_have_count(0)
        set_score(page, "Mock Cam", 4, 0)
        expect(page.get_by_role("spinbutton", name="Mock Cam Game 4 scratch score")).to_have_count(0)
        expect(page.locator("#progress11")).to_contain_text("2 / 4")
        page.get_by_role("button", name="Undo last score change").click()
        expect(page.get_by_role("spinbutton", name="Mock Cam Game 4 scratch score")).to_have_value("")
        page.locator("#missing11").uncheck()

        page.locator("#sessionGameCount").fill("3")
        page.get_by_role("button", name="Set game count").click()
        expect(page.locator("#gameCountMessage")).to_contain_text("Cannot remove games with saved scores")
        assert page.evaluate("sessionGameCount()") == 5

        # Generate each mock draw using the actual embedded pages.
        for k in "bsuvd":
            page.evaluate("k => show(k)", k)
            f = page.frame_locator("#" + {"b":"brackets","s":"scratch","u":"reversehand","v":"reversescratch","d":"doubles"}[k])
            f.locator("#drawBtn" if k == "d" else "#draw").click()
        page.locator("#c").click()
        page.locator("[data-lane='all']").tap()
        for game, first in enumerate([180, 190, 200], 1):
            page.get_by_role("button", name=f"Game {game}", exact=True).click()
            for i, name in enumerate(names):
                set_score(page, name, game, first - i * 6)

        # Strictly three side-event games, regardless of incomplete longer tournament.
        page.wait_for_function("publicData()?.events?.['Blind Draw Doubles']?.teams?.length > 0")
        side_before = page.evaluate("""() => ({
            events: publicData().events, finance: finance(),
            scores: publicData().people.find(p=>p.name==='Mock Ada').scores
        })""")
        assert page.evaluate("publicData().tournament.standings.every(x=>x.total===null)")
        assert page.evaluate("publicData().tournament.payouts.length") == 0
        assert side_before["scores"] == ["180", "190", "200", "210", ""]
        assert side_before["events"]["Handicap High Game & Series"][3][0]["score"] == 642
        assert side_before["events"]["Scratch High Game & Series"][3][0]["score"] == 570
        assert len(side_before["events"]["Scratch Eliminator"]) == 3
        for title in ["Handicap Brackets", "Scratch Brackets", "Handicap Reverse Brackets", "Scratch Reverse Brackets"]:
            assert len(side_before["events"][title]["brackets"][0]) == 3
            assert side_before["events"][title]["brackets"][0][-1][0]["w"], title
        game2 = {name: 190 - i * 6 + 24 + i for i, name in enumerate(names)}
        for team in side_before["events"]["Blind Draw Doubles"]["teams"]:
            assert team["total"] == sum(game2[name] for name in team["names"]), team

        for game, first in [(4, 210), (5, 220)]:
            page.get_by_role("button", name=f"Game {game}", exact=True).click()
            for i, name in enumerate(names):
                set_score(page, name, game, first - i * 6)
        after = page.evaluate("() => ({events:publicData().events, finance:finance(),scores:publicData().people[0].scores})")
        assert after["events"] == side_before["events"], "Games 4–5 changed side-event results"
        assert after["finance"] == side_before["finance"], "Games 4–5 changed side-event fees or payouts"
        assert after["scores"] == ["180", "190", "200", "210", "220"]
        mock_tournament = page.evaluate("() => publicProjection(publicData()).tournament")
        assert mock_tournament["standings"][0]["scratch"] == 1000
        assert mock_tournament["standings"][0]["total"] == 1120
        assert mock_tournament["payouts"][0] == {"place":1,"name":"Mock Ada","amount":10000}
        assert not any("id" in r or "hc" in r for r in mock_tournament["standings"])
        entry_id = page.evaluate("data.people[0].claimEntryId")
        assert entry_id
        page.locator("#r").click()
        ada = page.locator("#registration tr").filter(has_text="Mock Ada")
        expect(ada.locator("td").nth(1)).to_have_text("7")
        ada.get_by_role("button", name="Edit").click()
        expect(page.get_by_label("Lane number")).to_have_value("7")
        page.get_by_label("Lane number").fill("8")
        page.get_by_role("button", name="Save bowler").click()
        expect(ada.locator("td").nth(1)).to_have_text("8")
        assert page.evaluate("data.people[0].claimEntryId") == entry_id
        assert page.evaluate("data.people[0].scores") == after["scores"]
        assert page.evaluate("publicData().events") == after["events"]
        assert page.evaluate("finance()") == after["finance"]
        page.locator("#n").click()
        expect(page.get_by_role("region", name="Tournament standings")).to_contain_text("1120")
        page.locator("#v10tools").click()
        with ctx.expect_page() as preview:
            page.get_by_role("button", name="Open results").click()
        board = preview.value
        expect(board.get_by_role("heading", name="Mock Five-Game Sweeper", exact=True)).to_be_visible()
        expect(board.locator("#out")).to_contain_text("1120")
        captures = os.environ.get("SIDEACTION_REVIEW_CAPTURES")
        if captures:
            directory = Path(captures)
            directory.mkdir(parents=True, exist_ok=True)
            board.screenshot(path=directory / "SideAction HQ - Mobile Results.png", full_page=False)
            page.locator("#c").click()
            page.get_by_role("button", name="Game 5", exact=True).click()
            page.locator("[data-lane='7']").tap()
            page.locator("#gameButtons").scroll_into_view_if_needed()
            page.screenshot(path=directory / "SideAction HQ - Five-Game Score Entry.png", full_page=False)
        board.close()

        # Settings, scores and lane assignments survive reconnecting the same browser.
        page.reload()
        page.wait_for_function("ready()")
        page.locator("#c").click()
        expect(page.get_by_role("button", name="Game 5", exact=True)).to_be_visible()
        page.get_by_role("button", name="Game 5", exact=True).click()
        page.locator("[data-lane='8']").tap()
        expect(page.get_by_role("spinbutton", name="Mock Ada Game 5 scratch score")).to_have_value("220")
        expect(page.locator("#progress11")).to_contain_text("5 / 5")
        set_score(page, "Mock Ada", 5, 301)
        expect(page.get_by_role("spinbutton", name="Mock Ada Game 5 scratch score")).to_have_value("220")
        assert page.evaluate("data.people[0].lane") == 8
        assert not errors, errors
        assert not any("supabase.co" in url for url in blocked), blocked
        print("PASS: eight mock bowlers × five games; registration lanes 7 and 8, lane move kept ID, scores, draws and payouts, touch switching, filters, undo, bounds, reload")
        print("PASS: all side-event results and finance unchanged by Games 4–5; Game 2 doubles verified")
        print("PASS: 1000 scratch / 1120 five-game handicap fixture; 570 / 642 separate side-event series")
        print("PASS: no live data or publication requests")
        browser.close()


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(SilentHandler, directory=str(ROOT)))
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        run(f"http://127.0.0.1:{server.server_port}")
    finally:
        server.shutdown()
