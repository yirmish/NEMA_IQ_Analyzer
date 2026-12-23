// Checks the results link (?link=<token>, see "Use from another program" in README.md) in headless Chromium (Playwright).
// The analyzer is served at its public address from the local files; no network is used. The opening page is once a local
// file (a QA program opened from disk) and once a web page. Usage: node tests/link_check.js
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), { pathToFileURL } = require('url');
const { chromium } = require('playwright');
const ROOT = path.join(__dirname, '..'), SITE = 'https://yirmish.github.io/NEMA_IQ_Analyzer/', OTHER = 'https://qa.example/opener.html';
const VERSION = /N\.VERSION = '([^']+)'/.exec(fs.readFileSync(path.join(ROOT, 'src', 'core.js'), 'utf8'))[1];
const OPENER = `<!DOCTYPE html><title>opener</title><script>
  var got = [], win = null, answer = true, sendToken = null;
  addEventListener('message', function (e) {
    if (e.source !== win) return;
    got.push({ origin: e.origin, data: e.data });
    if (e.data.type === 'nema-iq/ready') win.postMessage({ type: 'nema-iq/connect', token: sendToken || e.data.token }, '${new URL(SITE).origin}');
    if (e.data.type === 'nema-iq/results' && answer) win.postMessage({ type: 'nema-iq/received', token: e.data.token, ok: answer === true, message: answer }, '${new URL(SITE).origin}');
  });
</script>`;
let failed = 0;
const check = (name, ok, detail) => { if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : '  :: ' + JSON.stringify(detail))); };

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nema_link_')), file = path.join(tmp, 'opener.html');
  fs.writeFileSync(file, OPENER);
  const browser = await chromium.launch(), ctx = await browser.newContext(), errors = [];
  ctx.on('page', p => p.on('pageerror', e => errors.push(e.message)));
  await ctx.route('**/*', r => {
    const u = r.request().url().split(/[?#]/)[0];
    if (u === OTHER) return r.fulfill({ contentType: 'text/html', body: OPENER });
    if (u.startsWith(SITE)) return r.fulfill({ path: path.join(ROOT, u.slice(SITE.length)) });
    return u.startsWith('file:') ? r.continue() : r.abort();
  });
  const open = async (from, query, set) => {
    const op = await ctx.newPage(); await op.goto(from);
    const [an] = await Promise.all([ctx.waitForEvent('page'), op.evaluate(([u, s]) => { Object.assign(window, s); win = window.open(u); }, [SITE + 'NEMA_IQ_Analyzer.html' + query, set || {}])]);
    await an.waitForLoadState('load');
    return { op, an, got: () => op.evaluate(() => got), info: () => an.textContent('#linkInfo') };
  };
  const analyse = async an => {
    await an.check('input[name=std][value="2012"]');
    await an.setInputFiles('#fileInput', path.join(ROOT, 'demo', 'NEMA_IQ_demo_digital_phantom.zip'));
    await an.waitForFunction(() => !document.getElementById('runBtn').disabled, null, { timeout: 120000 });
    await an.click('#runBtn');
    await an.waitForFunction(() => document.body.dataset.done, null, { timeout: 300000 });
  };

  for (const [name, from, who] of [['local file', pathToFileURL(file).href, /a local file/], ['web page', OTHER, /https:\/\/qa\.example/]]) {
    const L = await open(from, '?link=T1');
    await L.an.waitForSelector('#sendBtn:not([hidden])', { state: 'attached', timeout: 10000 });
    check(name + ': linked, the notice names the opener', who.test(await L.info()), await L.info());
    await analyse(L.an);
    let m = await L.got();
    check(name + ': before the click only "ready" with the version was sent', m.length === 1 && m[0].data.type === 'nema-iq/ready' && m[0].data.version === VERSION && !m[0].data.files, m.map(x => x.data.type));
    await L.an.click('#sendBtn');
    await L.an.waitForFunction(() => /received/i.test(document.getElementById('linkInfo').textContent), null, { timeout: 10000 }).catch(() => {});
    m = await L.got(); const r = m[1] && m[1].data, f = r ? Object.fromEntries(r.files.map(x => [x.key, x])) : {};
    check(name + ': one results message from the site, with the token', m.length === 2 && r.type === 'nema-iq/results' && r.token === 'T1' && m[1].origin === new URL(SITE).origin, m.map(x => [x.origin, x.data.type]));
    const j = f.json ? JSON.parse(f.json.text) : {};
    check(name + ': JSON, CSV and report of the analysis', j.software === 'NEMA IQ Analyzer v' + VERSION && j.replicates.length === 3 && /^diameter_mm,/m.test(f.csv.text) && /^<!DOCTYPE html>/.test(f.report.text) && f.report.text.length > 20000 && /^NEMA_IQ_results_.*\.json$/.test(f.json.name), r && r.files.map(x => [x.key, x.name, x.text.length]));
    check(name + ': confirmation shown', /^Results received/.test(await L.info()), await L.info());
    if (name === 'local file') {   // refusal and no answer, with the same results
      await L.op.evaluate(() => { answer = 'no database is open'; }); await L.an.click('#sendBtn');
      await L.an.waitForFunction(() => /not accepted/.test(document.getElementById('linkInfo').textContent), null, { timeout: 5000 }).catch(() => {});
      check('refusal of the opener is shown with its reason', /not accepted: no database is open/.test(await L.info()), await L.info());
      await L.op.evaluate(() => { answer = false; }); await L.an.click('#sendBtn');
      await L.an.waitForFunction(() => /does not answer/.test(document.getElementById('linkInfo').textContent), null, { timeout: 8000 }).catch(() => {});
      check('no answer: the user is told to save the JSON', /does not answer.*Full results JSON/.test(await L.info()), await L.info());
      await L.op.close(); await L.an.click('#sendBtn'); await L.an.waitForTimeout(200);
      check('opener closed: same advice, no error', /does not answer/.test(await L.info()), await L.info());
    }
  }
  const W = await open(OTHER, '?link=T2', { sendToken: 'other' }); await W.an.waitForTimeout(500);
  check('a connect message with another token is ignored', await W.an.evaluate(() => document.getElementById('sendBtn').hidden && document.getElementById('linkInfo').hidden));
  const N = await open(OTHER, ''); await N.an.waitForTimeout(500);
  check('opened without ?link: no message, no button', (await N.got()).length === 0 && await N.an.evaluate(() => document.getElementById('sendBtn').hidden && document.getElementById('linkInfo').hidden), await N.got());
  const D = await ctx.newPage(); await D.goto(SITE + 'NEMA_IQ_Analyzer.html?link=T3'); await D.waitForTimeout(300);
  check('?link without an opener: the page works as usual', await D.evaluate(() => document.getElementById('sendBtn').hidden && document.getElementById('linkInfo').hidden));
  check('no page errors', !errors.length, errors);
  await browser.close(); fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? failed + ' check(s) failed' : 'all checks passed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
