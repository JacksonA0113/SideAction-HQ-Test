"""Release regression with fictional scores and a mocked cloud login; no live data."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
import os
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
STUB = """window.supabase={createClient:()=>({
  auth:{
    getUser:async()=>({data:{user:window.testUser||null},error:null}),
    signInWithPassword:async({email,password})=>{
      if(password!=='fixture-pass')return {error:{message:'Invalid login credentials'}};
      window.testUser={id:email==='director@example.invalid'?'director':'guest'};
      return {data:{user:window.testUser},error:null}
    },
    signOut:async()=>{window.testUser=null;return {error:null}}
  },
  from:(table)=>{
    if(!['host_accounts','host_state_v15'].includes(table))throw Error('Unexpected cloud table '+table);
    return {select:()=>({eq:()=>({maybeSingle:async()=>({
      data:table==='host_accounts'?(window.testUser?.id==='director'?{user_id:'director'}:null):
      {revision:1,payload:window.testSnapshot},error:null
    })})})}
  }
})};"""

def run(base):
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=['--no-sandbox'])
        ctx = browser.new_context()
        blocked=[]
        def route(r):
            u=r.request.url
            if u.startswith(base+'/'): r.continue_()
            elif '@supabase/supabase-js' in u: r.fulfill(content_type='application/javascript',body=STUB)
            else: blocked.append(u);r.abort()
        ctx.route('**/*',route)
        page=ctx.new_page()
        errors=[];confirmations=[]
        page.on('pageerror', lambda e:errors.append(str(e)))
        def dialog(d):
            confirmations.append(d.message)
            d.accept()
        page.on('dialog',dialog)
        page.goto(base+'/index.html')
        page.wait_for_function('ready()')
        status=page.locator('#cloudStatus')
        expect(status).to_contain_text('Not signed in')
        expect(page.locator('#cloudPublish')).to_be_disabled()
        def login(email,pw):
            page.locator('#cloudEmail').fill(email)
            page.locator('#cloudPass').fill(pw)
            page.locator('#cloudLogin').click()
        login('director@example.invalid','bad')
        expect(status).to_contain_text('Invalid login credentials')
        login('guest@example.invalid','fixture-pass')
        expect(status).to_contain_text('Host access unavailable')
        expect(page.locator('#cloudPublish')).to_be_disabled()
        page.evaluate("window.testSnapshot=Object.fromEntries([...new Set(keys)].sort().map(k=>[k,localStorage.getItem(k)]))")
        login('director@example.invalid','fixture-pass')
        expect(status).to_contain_text('Cloud synchronized')
        expect(page.locator('#cloudPublish')).to_be_enabled()
        page.locator('#cloudLogout').click()
        expect(status).to_contain_text('Not signed in')
        expect(page.locator('#cloudPublish')).to_be_disabled()
        def add(i, both):
            page.locator('#rn').fill(f'Fixture {i}')
            page.locator('#rh').fill(str(i%10))
            page.locator('#rlane').fill(str(1+i%4))
            page.locator('#checkx').check()
            if both: page.locator('#checky').check()
            page.get_by_role('button',name='Save bowler',exact=True).click()
            page.wait_for_function('data.people.length===%d'%(i+1))
        for i in range(5):add(i,True)
        page.locator('#e').click()
        expect(page.locator('#eliminator')).to_contain_text('Minimum six entries required')
        page.locator('#r').click()
        page.locator('#lockreg').click()
        assert 'fewer than six' in confirmations[-1], confirmations
        page.locator('#e').click()
        assert page.locator('#eliminator').inner_text().count('Cancelled — $10 refund per entry')==2
        assert page.evaluate('finance().totals.refund')==10000
        page.locator('#r').click()
        page.locator('#lockreg').click()
        for i in range(5,18):add(i,False)
        page.locator('#lockreg').click()
        page.locator('#c').click()
        for g in range(3):
            page.locator(f'[data-game11="{g}"]').click()
            for i in range(18):
                inp=page.locator(f'#quickRows input[data-i="{i}"]')
                inp.fill(str(290-i-g));inp.blur()
        page.locator('#e').click()
        expect(page.locator('#eliminator')).to_contain_text('3 paid places')
        expect(page.locator('#eliminator')).to_contain_text('Cancelled — $10 refund per entry')
        actual=page.evaluate('''() => {const f=finance();return {prize:f.prize,host:f.host,refund:f.totals.refund,wins:f.totals.win,gross:f.totals.gross}}''')
        assert actual==dict(prize=16200,host=1800,refund=5000,wins=16200,gross=23000),actual
        assert not errors, errors
        assert not any('supabase.co' in u for u in blocked),blocked
        browser.close()
        print('PASS: mock director login, guest denied, invalid login, logout; actual browser registration, lane scoring, refunds, and 1:6 payout reconciliation. No live cloud writes.')

if __name__=='__main__':
    server=ThreadingHTTPServer(('127.0.0.1',0),partial(SimpleHTTPRequestHandler,directory=str(ROOT)))
    Thread(target=server.serve_forever,daemon=True).start()
    try:run(f'http://127.0.0.1:{server.server_port}')
    finally:server.shutdown()
