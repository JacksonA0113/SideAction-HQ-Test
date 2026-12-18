"""Isolated mobile check: CHROMIUM_PATH=/path/to/chromium python tests/doubles_payouts_browser.py."""
from functools import partial
from http.server import ThreadingHTTPServer
from threading import Thread

from playwright.sync_api import expect, sync_playwright
from test_score_entry import ROOT, BROWSER, SilentHandler, set_score

def multi_partner_reconciliation(page, show):
    # Start with a fresh fictional roster. Neither browser run can reach the live backend.
    names = [f"Slip bowler {letter}" for letter in "ABCDEFGHI"]
    counts = [4, 4, 2, 2, 1]
    for i, name in enumerate(names):
        page.locator("#rn").fill(name)
        page.locator("#rh").fill("10")
        page.get_by_label("Lane number").fill(str(7+i%2))
        page.locator("#checkb").check()
        if i < len(counts):
            page.locator("#checkd").check()
            page.locator("#countd").fill(str(counts[i]))
        page.get_by_role("button", name="Save bowler").click()
    page.get_by_role("button", name="Lock registration").click()
    show("p")
    fee = page.get_by_role("spinbutton", name="Doubles fee per partner ($)")
    fee.fill("5")
    fee.press("Tab")
    show("b")
    page.frame_locator("#brackets").locator("#draw").click()
    show("c")
    page.locator("#sessionGameCount").fill("5")
    page.get_by_role("button", name="Set game count").click()
    page.locator("[data-lane='all']").tap()
    second_game = [230,220,190,170,160,150,140,130,120]
    for game in (1, 2, 3, 4, 5):
        page.get_by_role("button", name=f"Game {game}", exact=True).click()
        for i,name in enumerate(names):
            score = second_game[i] if game == 2 else 120 + 15*i + game
            set_score(page, name, game, score)

    bracket = page.evaluate("() => $('brackets').contentWindow.financial()")
    assert sorted(win["amount"] for win in bracket["wins"]) == [6, 15]
    assert bracket["host"] == 3
    doubles = page.frame_locator("#doubles")

    def draw():
        show("d")
        doubles.locator("[data-tab='bowlers']").click()
        doubles.locator("#drawBtn").click()

    def try_invalid(message, expected_gross):
        draw()
        expect(doubles.locator("#message")).to_contain_text(message)
        show("w")
        expect(page.get_by_role("status")).to_contain_text("Generate the Blind Draw Doubles partner draw")
        assert page.evaluate("() => $('brackets').contentWindow.financial()") == bracket
        assert page.evaluate("() => $('doubles').contentWindow.financial().drawn") is False
        f = page.evaluate("finance()")
        assert [f["totals"][k] for k in ("gross","refund","win")] == [expected_gross,300,2100], f
        assert f["host"] == 300 and not f["doubles"]["awards"]
        assert all(r["byEvent"].get("d",0)==0 for _,r in f["rows"])

    def partner_changes(edits):
        show("r")
        page.get_by_role("button", name="Unlock registration").click()
        for index,partners in edits:
            row=page.locator("#registration tr").filter(has=page.get_by_role("cell",name=names[index],exact=True))
            row.get_by_role("button",name="Edit").click()
            page.locator("#countd").fill(str(partners))
            page.get_by_role("button",name="Save bowler").click()
        page.get_by_role("button", name="Lock registration").click()

    try_invalid("total of all partner counts must be even", 9200)
    partner_changes([(3,1)])
    try_invalid("cannot be matched without duplicate partnerships", 8700)
    partner_changes([(3,2),(4,2)])

    draw()
    expect(doubles.locator("#message")).to_contain_text("7 unique partnerships")
    teams = page.evaluate("() => $('doubles').contentWindow.financial().teams")
    assert len({tuple(sorted(t["names"])) for t in teams}) == 7
    ranked = sorted(teams,key=lambda t:t["total"],reverse=True)
    assert [t["total"] for t in ranked[:2]] == [470,440]
    assert [set(t["names"]) for t in ranked[:2]] == [{names[0],names[1]},{names[0],names[2]}]
    show("w")
    f = page.evaluate("finance()")
    assert [f["totals"][k] for k in ("gross","refund","win")] == [9700,300,8400], f
    assert f["host"] == 1000 and f["doubles"]["host"] == 700
    assert page.evaluate("() => $('brackets').contentWindow.financial()") == bracket
    expected = [3150,2100,1050,0,0,0,0,0,0]
    by_name = {r["name"]:r for _,r in f["rows"]}
    assert [by_name[name]["byEvent"].get("d",0) for name in names] == expected
    row = page.locator("#payouts tr").filter(has=page.get_by_role("cell",name=names[0],exact=True))
    expect(row).to_have_count(1)
    expect(row.get_by_text("Blind Draw Doubles: 31.50",exact=True)).to_be_visible()
    print("Multi-partner mobile rehearsal passed: two impossible draws held Doubles only; seven-team draw and $97 combined ledger reconciled.")

def run(base):
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=BROWSER, args=["--no-sandbox"], headless=True)
        ctx = browser.new_context(viewport={"width":390,"height":844}, is_mobile=True, has_touch=True)
        def route(req):
            if req.request.url.startswith(base + "/"):
                req.continue_()
            elif "@supabase/supabase-js" in req.request.url:
                req.fulfill(content_type="application/javascript", body="""window.supabase={createClient:()=>({
                    auth:{getUser:async()=>({data:{user:null}})},
                    from:()=>{throw Error('Unexpected cloud access in test')}
                })};""")
            else:
                req.abort()
        ctx.route("**/*", route)
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("dialog", lambda d: d.accept() if d.type == "confirm" else d.dismiss())
        page.goto(base + "/")
        page.wait_for_function("ready()")

        def show(tab):
            page.evaluate("tab => show(tab)",tab)

        for i in range(9):
            page.locator("#rn").fill(f"Test bowler {i+1}")
            page.locator("#rh").fill("10")
            page.locator("#checkb").check()
            if i<8:
                page.locator("#checkd").check()
            page.get_by_role("button",name="Save bowler").click()
        page.get_by_role("button",name="Lock registration").click()
        show("p")
        fee = page.get_by_role("spinbutton",name="Doubles fee per partner ($)")
        fee.fill("5")
        fee.press("Tab")
        show("b")
        page.frame_locator("#brackets").locator("#draw").click()
        show("d")
        page.frame_locator("#doubles").locator("#drawBtn").click()
        teams = page.evaluate("() => $('doubles').contentWindow.financial().teams.map(t=>t.names)")
        assert len(teams)==4

        show("w")
        expect(page.get_by_role("status")).to_contain_text("Enter Game 2 scores")
        expect(page.get_by_text("Doubles entries $40.00")).to_contain_text("Host $4.00")
        expect(page.get_by_role("button",name="Mark paid").first).to_be_disabled()
        show("c")
        page.locator("[data-lane='all']").tap()
        for g in [1,2,3]:
            page.get_by_role("button",name=f"Game {g}",exact=True).click()
            for t,names in enumerate(teams):
                for j,name in enumerate(names):
                    score = 220-t*10+j if g==2 else 160+t*10+j
                    set_score(page,name,g,score)
            set_score(page,"Test bowler 9",g,120)
        show("w")

        def verify(first, second, payout=1200, runner=600):
            f = page.evaluate("finance()")
            assert [f["totals"][k] for k in ["gross","refund","win"]]==[6700,300,5700], f
            assert [f["host"],f["prize"]]==[700,5700], f
            rows = {r["name"]:r for _,r in f["rows"]}
            for t,names in enumerate(teams):
                expected=payout if t==first else runner if t==second else 0
                for name in names:
                    assert rows[name]["byEvent"]["d"]==expected, rows[name]
                    line=page.locator("#payouts tr").filter(has=page.get_by_role("cell",name=name,exact=True))
                    expect(line.get_by_text(f"Blind Draw Doubles: {expected/100:.2f}",exact=True)).to_be_visible()
            assert sorted(r["byEvent"].get("b",0) for r in rows.values())==[0]*7+[600,1500]

        verify(0,1)
        # Reject an invalid split and recalculate on a valid split without changing bracket payouts.
        host=page.get_by_role("spinbutton",name="Host %",exact=True)
        host.fill("11")
        page.get_by_role("button",name="Save doubles split").click()
        expect(page.get_by_role("alert")).to_contain_text("add to 100")
        host.fill("10")
        page.get_by_role("spinbutton",name="First place %",exact=True).fill("70")
        page.get_by_role("spinbutton",name="Second place %",exact=True).fill("20")
        page.get_by_role("button",name="Save doubles split").click()
        verify(0,1,1400,400)

        show("c")
        page.locator("[data-lane='all']").tap()
        page.get_by_role("button",name="Game 2",exact=True).click()
        set_score(page,teams[2][0],2,290)
        show("w")
        verify(2,0,1400,400)
        page.reload()
        page.wait_for_function("ready()")
        show("w")
        expect(page.get_by_role("spinbutton",name="Second place %",exact=True)).to_have_value("20")
        verify(2,0,1400,400)
        paid_row=page.locator("#payouts tr").filter(has=page.get_by_role("cell",name=teams[2][0],exact=True))
        paid_row.get_by_role("button",name="Mark paid").click()
        expect(page.get_by_role("button",name="Save doubles split")).to_be_disabled()
        show("p")
        expect(page.get_by_role("spinbutton",name="Doubles fee per partner ($)")).to_be_disabled()

        # Simulate opening a stored session written by the old winner-takes-all UI.
        page.evaluate("""() => { let s=JSON.parse(localStorage.getItem('sideaction-v9'));
            delete s.doublesSplit; s.dp='36'; localStorage.setItem('sideaction-v9',JSON.stringify(s)); }""")
        page.reload()
        page.wait_for_function("ready()")
        show("w")
        expect(page.get_by_role("status")).to_contain_text("Confirm the Blind Draw Doubles payout percentages")
        assert page.evaluate("finance().totals.win")==2100
        assert not errors, errors
        page.evaluate("localStorage.clear()")
        page.reload()
        page.wait_for_function("ready()")
        multi_partner_reconciliation(page, show)
        assert not errors, errors
        browser.close()

if __name__ == "__main__":
    server=ThreadingHTTPServer(("127.0.0.1",0),partial(SilentHandler,directory=str(ROOT)))
    Thread(target=server.serve_forever,daemon=True).start()
    try:
        run(f"http://127.0.0.1:{server.server_port}")
        print("Mobile host reconciliation passed: Game 2, per-bowler awards, $3 refund, correction, reload, and older session hold.")
    finally:
        server.shutdown()
