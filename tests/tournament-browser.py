"""Smoke-test the tournament module in Chromium with synthetic bowlers and no remote services."""
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import shutil
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = '''<!doctype html>
<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body><main id="tournament" style="max-width:100%"></main><script src="/tournament.js"></script>
<script>
  const people = [
    {name:'April', hc:2, scores:['210','209','211','207','223']},
    {name:'Ben', hc:6, scores:['201','199','199','199','202']},
    {name:'Clara', hc:10, scores:['190','191','180','194','191']},
    {name:'Darien', hc:12, scores:['176','180','170','174','184']},
    {name:'Elsie', hc:20, scores:['168','165','170','171','167']},
  ];
  const fixture = {
    people,
    state: JSON.parse(localStorage.getItem('fixture') || 'null'),
    gameCount: 5,
    scoreAt(p,g) { return p.scores[g]; },
    onChange(next) {
      fixture.state = next;
      localStorage.setItem('fixture', JSON.stringify(next));
      render();
    },
  };
  function render() { Tournament.render(document.querySelector('main'), fixture); }
  render();
</script></body></html>'''


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == '/tournament.js':
            payload, mime = (ROOT / 'tournament.js').read_bytes(), 'text/javascript; charset=utf-8'
        elif self.path == '/':
            payload, mime = FIXTURE.encode(), 'text/html; charset=utf-8'
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header('Content-Type', mime)
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *_):
        pass


def main():
    with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        origin = f'http://127.0.0.1:{server.server_port}/'
        try:
            with sync_playwright() as browser_api:
                chromium = os.environ.get('CHROMIUM_PATH') or shutil.which('chromium') or shutil.which('chromium-browser')
                browser = browser_api.chromium.launch(executable_path=chromium, args=['--no-sandbox'])
                page = browser.new_page(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
                errors = []
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.goto(origin)
                expect(page.get_by_text('Side action only.', exact=False)).to_be_visible()
                page.get_by_role('button', name='Enable tournament mode').click()
                page.get_by_label('Tournament name').fill('Friday Five')
                page.get_by_label('Format').select_option('match')
                page.get_by_label('Scoring').select_option('handicap')
                page.get_by_label('Qualifying games').fill('5')
                page.get_by_label('Match play cut').select_option('2')
                page.get_by_label('Prize amounts by place ($)').fill('100, 60')
                page.get_by_role('button', name='Save tournament setup').click()
                expect(page.get_by_text('5 games · 5/5 complete', exact=False)).to_be_visible()
                expect(page.get_by_text('1070', exact=True)).to_be_visible()
                page.get_by_role('button', name='Seed match play').click()
                expect(page.get_by_role('heading', name='Final', exact=True)).to_be_visible()
                page.get_by_label('April scratch score').fill('200')
                page.get_by_label('Ben scratch score').fill('196')
                page.get_by_role('button', name='Record match result').click()
                expect(page.get_by_text('This match is tied. Record the roll-off winner.')).to_be_visible()
                page.get_by_label('Roll-off winner').select_option('ben')
                page.get_by_role('button', name='Record match result').click()
                expect(page.get_by_text('202–202 · Ben advances on roll-off.')).to_be_visible()
                expect(page.get_by_role('row', name='1 Ben $100.00')).to_be_visible()
                expect(page.get_by_role('row', name='2 April $60.00')).to_be_visible()
                page.reload()
                expect(page.get_by_label('Tournament name')).to_have_value('Friday Five')
                expect(page.get_by_text('202–202 · Ben advances on roll-off.')).to_be_visible()
                page.get_by_role('button', name='Switch to side action only').click()
                expect(page.get_by_role('heading', name='Match play')).to_have_count(0)
                assert page.evaluate('Tournament.publicResults(fixture)') is None
                page.get_by_role('button', name='Enable tournament mode').click()
                expect(page.get_by_text('202–202 · Ben advances on roll-off.')).to_be_visible()
                assert not errors, errors
                browser.close()
        finally:
            server.shutdown()
    print('PASS: mobile tournament setup, five-game qualifying, match play, roll-off, payouts, reload, and side-action isolation.')


if __name__ == '__main__':
    main()
