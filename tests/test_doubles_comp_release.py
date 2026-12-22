"""Mobile regression against a loopback-only site, with cloud writes disabled."""
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ROOT=Path(__file__).resolve().parents[1]
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args): pass

with ThreadingHTTPServer(("127.0.0.1",0),partial(Quiet,directory=ROOT)) as server:
    Thread(target=server.serve_forever,daemon=True).start()
    base=f"http://127.0.0.1:{server.server_port}"
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"),args=["--no-sandbox"])
        ctx=browser.new_context(viewport={"width":390,"height":844},has_touch=True,is_mobile=True)
        def mock(route):
            url=route.request.url
            if url.startswith(base+'/'):return route.continue_()
            if '@supabase/supabase-js' in url:
                return route.fulfill(content_type='application/javascript',body="""window.supabase={createClient:()=>({auth:{getUser:async()=>({data:{user:null}})},from:()=>{throw Error('Unexpected cloud request')}})};""")
            return route.abort()
        ctx.route('**/*',mock)
        page=ctx.new_page()
        errors=[]
        page.on('pageerror',lambda e:errors.append(str(e)))
        page.on('dialog',lambda d:d.accept())
        page.goto(base+'/')
        page.wait_for_function('ready()')
        comp=page.get_by_role('spinbutton',name='Complimentary Doubles partners')
        expect(comp).to_be_hidden()
        for i in range(4):
            page.locator('#rn').fill('Fixture '+str(i+1))
            page.locator('#rh').fill('10')
            if i==0:
                page.locator('#checkb').check()
                expect(comp).to_be_hidden()
            page.locator('#checkd').check()
            if i==0:
                paid = page.get_by_role('spinbutton',name='Paid Doubles partners')
                paid.fill('0')
                assert 'paid or complimentary' in paid.evaluate('(el)=>el.validationMessage')
                comp.fill('1')
                assert paid.evaluate('(el)=>el.checkValidity()')
                comp.fill('4')
                paid.fill('1')
                assert 'four' in paid.evaluate('(el)=>el.validationMessage')
                paid.fill('0')
                comp.fill('1')
            page.get_by_role('button',name='Save bowler').click()
        expect(page.locator('#registration')).to_contain_text('1 (1 comp)')
        page.locator('#p').click()
        fee=page.get_by_role('spinbutton',name='Doubles fee per partner ($)')
        fee.fill('5')
        fee.press('Tab')
        expect(page.locator('#totals')).to_contain_text('Charges $18.00')
        row=page.locator('#payments tr').filter(has=page.get_by_role('cell',name='Fixture 1',exact=True))
        expect(row.get_by_role('cell',name='$3.00',exact=True)).to_have_count(2)
        page.locator('#c').click()
        page.locator('[data-game11="1"]').click()
        for i,value in enumerate([290,220,180,120]):
            score=page.locator(f'#quickRows input[data-i="{i}"]')
            score.fill(str(value))
            score.blur()
        page.locator('#d').click()
        frame=page.frame_locator('#doubles')
        frame.locator("[data-tab='bowlers']").click()
        frame.locator('#drawBtn').click()
        teams=page.evaluate("() => $('doubles').contentWindow.financial().teams")
        assert len(teams)==2 and any('Fixture 1' in row['names'] for row in teams),teams
        page.locator('#w').click()
        prize=page.get_by_role('spinbutton',name='Doubles total prize before comps ($)')
        prize.fill('18')
        prize.press('Tab')
        expect(page.locator('#payouts')).to_contain_text('Adjusted Doubles prize: $13.00')
        amounts=page.evaluate('finance()')
        assert (amounts['prize'],amounts['host'],amounts['totals']['win'])==(1300,200,1300),amounts
        assert next(row for _,row in amounts['rows'] if row['name']=='Fixture 1')['byEvent']['d']==650
        page.reload()
        page.wait_for_function('ready()')
        page.locator('#w').click()
        expect(page.locator('#payouts')).to_contain_text('Adjusted Doubles prize: $13.00')
        page.locator('#payouts tr').filter(has=page.get_by_role('cell',name='Fixture 1',exact=True)).get_by_role('button',name='Mark paid').click()
        page.locator('#r').click()
        page.locator('#registration tr').filter(has=page.get_by_role('cell',name='Fixture 1',exact=True)).get_by_role('button',name='Edit').click()
        expect(comp).to_be_disabled()
        expect(page.get_by_role('spinbutton',name='Paid Doubles partners')).to_have_value('0')
        expect(comp).to_have_value('1')
        assert not errors,errors
        browser.close()
    server.shutdown()
print('PASS: one comp stayed eligible and won, kept its regular bracket charge, reduced the Doubles prize by $5, and survived reload.')
