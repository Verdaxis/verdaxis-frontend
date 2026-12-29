// Checks for challenger 16, "Two Ports". Run: node proto/test16.mjs
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import path from 'path';
const { chromium } = createRequire('/opt/homebrew/lib/')('playwright');

const here = path.dirname(fileURLToPath(import.meta.url));
const page16 = `file://${here}/16.html`;
const shot = name => path.join(here, '../shots', `${name}.png`);
const DRAFT = 'What’s left at this price?';
const HOLD_MS = 350, MORPH_MS = 220;
const results = [];
const check = (name, pass, detail = '') => {
  results.push(!!pass);
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : `  (${detail})`}`);
};

const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
async function open(width, height, { query = '', ...context } = {}) {
  const tab = await browser.newContext({ viewport: { width, height }, ...context });
  const page = await tab.newPage();
  page.problems = [];
  page.on('pageerror', e => page.problems.push(e.message));
  page.on('request', r => { if (!/^(file|data):/.test(r.url())) page.problems.push(`network: ${r.url()}`); });
  await page.goto(page16 + query);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(150);
  return page;
}

// True when every sampled point of the element (or of its text) is inside the viewport and on top.
const clear = (page, selector, asText = false) => page.evaluate(([selector, asText]) => {
  let element = [...document.querySelectorAll(selector)].find(e => e.getClientRects().length);
  if (!element) return false;
  let boxes = [element.getBoundingClientRect()];
  if (asText) { const range = document.createRange(); range.selectNodeContents(element); boxes = [...range.getClientRects()].filter(b => b.width > 1); }
  // The browser does not hit the cut corner of a rounded shape, so sample just inside the curve.
  const radius = asText ? 0 : parseFloat(getComputedStyle(element).borderTopLeftRadius) * (getComputedStyle(element).borderTopLeftRadius.includes('%') ? boxes[0].width / 100 : 1);
  const inset = 2 + radius * (1 - Math.SQRT1_2);
  // The market reference is part of the reply; another check proves it does not cover the text.
  if (element.matches('.field')) element = element.closest('.reply');
  return boxes.length > 0 && boxes.every(b => [b.left + inset, (b.left + b.right) / 2, b.right - inset].every(x => [b.top + inset, (b.top + b.bottom) / 2, b.bottom - inset].every(y => {
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false;
    const top = document.elementFromPoint(x, y);
    return top && (element.contains(top) || (asText && top.contains(element) && top.closest('button') === element.closest('button')));
  })));
}, [selector, asText]);
const size = (page, selector) => page.$eval(selector, e => { const b = e.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; });
const bigEnough = async (page, selector) => { const [w, h] = await size(page, selector); return w >= 44 && h >= 44; };
const snapshot = page => page.evaluate(() => ({ scroll: app.thread.scrollTop, port: app.state.port, draft: app.field.value, market: app.state.draftMarket }));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const settle = page => page.waitForTimeout(600);
const turns = page => page.$$eval('.thread .turn', t => t.length);
const lastTurn = page => page.$eval('.thread .turn:last-child p', e => e.textContent);
// The reference sits before the text on the first line, or on its own line when the first word does not fit. It never covers or splits a word.
const refBesideText = page => page.evaluate(() => {
  const field = document.querySelector('.field'), ref = document.querySelector('.ref').getBoundingClientRect(), box = field.getBoundingClientRect(), style = getComputedStyle(field);
  const top = box.top + parseFloat(style.paddingTop), left = box.left + parseFloat(style.paddingLeft) + parseFloat(style.textIndent);
  const ruler = document.createElement('canvas').getContext('2d');
  ruler.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const word = ruler.measureText(field.value.split(' ')[0]).width;
  const nameBottom = document.querySelector('.ref-name').getBoundingClientRect().bottom;
  return (left >= ref.right - 1 || top >= nameBottom - 1) && left + word <= box.right - parseFloat(style.paddingRight);
});

// Outline of the visible mark, as the browser draws it now.
const outline = page => page.evaluate(() => {
  const mark = [...document.querySelectorAll('.mark')].find(m => m.getClientRects().length);
  const style = getComputedStyle(mark.querySelector('.blue'));
  const clean = d => d.replace(/[^\d.\- ]+/g, ' ').trim().split(/\s+/).map(Number).join(' ');
  return { now: clean(style.d), rest: clean(style.getPropertyValue('--rest-blue')), sail: clean(style.getPropertyValue('--sail-blue')) };
});
const shape = async page => { const o = await outline(page); return o.now === o.sail ? 'sails' : o.now === o.rest ? 'ribbons' : 'between'; };

async function callControls(page, label) {
  for (const [name, selector] of [['interrupt', '.hush'], ['mute', '.mute'], ['end call', '.end']]) {
    check(`${label} ${name} is on top and at least 44px`, await clear(page, selector) && await bigEnough(page, selector), (await size(page, selector)).join('x'));
  }
  const tops = await page.$$eval('.hush,.mute,.end', b => new Set(b.map(e => Math.round(e.getBoundingClientRect().top))).size);
  const fieldBottom = await page.evaluate(() => Math.abs(document.querySelector('.box').getBoundingClientRect().bottom - document.querySelector('.end').getBoundingClientRect().bottom));
  check(`${label} call controls share one row with the reply`, tops === 1 && fieldBottom < 8);
}

for (const [width, height, keyboardHeight] of [[390, 844, 336], [320, 568, 253]]) {
  const at = `${width}:`;
  const page = await open(width, height);
  // Reading the answer
  check(`${at} deadline is visible without scrolling`, await clear(page, '.head .left', true));
  check(`${at} price is visible without scrolling`, await clear(page, '.answer .price', true));
  check(`${at} 249.5 MT to price is visible without scrolling`, await clear(page, '.thread .need b', true) && await clear(page, '.thread .need em', true));
  check(`${at} 250.5 MT is labelled as available in the measure`, await clear(page, '.thread .have em', true) && /available/.test(await page.innerText('.thread .have')));
  check(`${at} page does not scroll sideways`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && app.thread.scrollWidth <= app.thread.clientWidth));
  await page.screenshot({ path: shot(`16-${width}-thread`) });

  // The price points to its source
  await page.click('.answer .price');
  check(`${at} a tap on the price marks its source in place`, await page.$eval('.thread .measure', e => e.classList.contains('lit')) && !(await page.evaluate(() => app.state.mapOpen)));

  // One tap on the port opens the map, and a lone Singapore row
  await page.evaluate(() => { app.thread.scrollTop += 7; });
  const before = await snapshot(page);
  await page.click('.answer .port-word');
  check(`${at} map opens in one tap on the port`, await page.isVisible('.map') && await page.evaluate(() => app.state.mapOpen));
  await settle(page);
  check(`${at} only Singapore has a row before comparing`, await page.isVisible('[data-row=Singapore]') && !(await page.isVisible('[data-row=Shanghai]')));
  check(`${at} the reply shows no market while there is no ambiguity`, !(await page.isVisible('.ref')));
  await page.click('.decision');
  await settle(page);
  check(`${at} one tap on the decision returns to the same scroll, port and reply`, same(before, await snapshot(page)) && !(await page.isVisible('.map')), JSON.stringify(await snapshot(page)));

  // Compare during a call
  await page.click('.ring');
  check(`${at} the call keeps the conversation on screen`, await page.isVisible('.thread .hero'));
  await page.evaluate(() => app.actions.look());
  await settle(page);
  const during = await snapshot(page);
  for (const port of ['Singapore', 'Shanghai']) {
    const whole = await clear(page, `.port[data-port=${port}] .pin`) && await clear(page, `.port[data-port=${port}] .name`, true) && await clear(page, `.port[data-port=${port}] .quote`, true);
    check(`${at} ${port} pin, name and quote are unobscured on the map`, whole);
    check(`${at} ${port} row is on top and at least 44px`, await clear(page, `[data-row=${port}] .cells`) && await bigEnough(page, `[data-row=${port}] .cells`));
  }
  check(`${at} decision line is whole and not cut`, await clear(page, '.decision .line', true) && await clear(page, '.decision .back .i'));
  check(`${at} port rows use the same columns`, await page.evaluate(() => { const x = s => Math.round(document.querySelector(s).getBoundingClientRect().left); return x('[data-row=Singapore] .where') === x('[data-row=Shanghai] .where') && x('[data-row=Singapore] .amount') === x('[data-row=Shanghai] .none'); }));
  check(`${at} each evidence row is one line`, await page.$$eval('.row-port .where,.row-port .amount,.row-port .rate,.row-port .none', c => c.filter(e => e.getClientRects().length).every(e => { const r = document.createRange(); r.selectNodeContents(e); return new Set([...r.getClientRects()].map(b => Math.round(b.bottom))).size === 1 && e.scrollWidth <= e.clientWidth + 1; })));
  check(`${at} Shanghai shows no price or amount`, !/\d/.test(await page.innerText('[data-row=Shanghai]')));
  await callControls(page, at);
  check(`${at} the reply is whole while the map is open`, await clear(page, '.field') && await page.$eval('.field', f => f.scrollHeight <= f.clientHeight + 1));
  check(`${at} comparing keeps the draft and its port`, during.draft === DRAFT && during.market === 'Singapore' && during.port === 'Shanghai');
  check(`${at} the reply names Singapore while Shanghai is highlighted`, (await page.innerText('.ref-name')) === 'Singapore' && await clear(page, '.ref-name', true));
  check(`${at} the market reference does not cover the text or split a word`, await refBesideText(page));
  await page.screenshot({ path: shot(`16-${width}-map`) });

  // Interrupt, mute, end
  await page.click('.hush');
  check(`${at} interrupt stops playback`, await page.evaluate(() => !app.state.playing && app.state.inCall));
  await page.click('.mute');
  check(`${at} mute works with the map open`, await page.evaluate(() => app.state.muted && app.state.mapOpen));
  await page.click('.end');
  check(`${at} end call works with the map open`, await page.evaluate(() => !app.state.inCall && app.state.mapOpen));
  const kept = await snapshot(page);
  await page.click('.decision');
  await settle(page);
  const after = await snapshot(page);
  check(`${at} return keeps Shanghai, scroll position and reply`, same(kept, after) && after.scroll === before.scroll && after.port === 'Shanghai' && after.draft === DRAFT, JSON.stringify(after));
  check(`${at} no script errors and no network`, page.problems.length === 0, page.problems.join('; '));
  await page.context().close();

  // Keyboard open
  const typing = await open(width, height, { query: '?keyboard' });
  const k = `${width} keyboard:`;
  await typing.click('.ring');
  await typing.evaluate(() => app.actions.look());
  await settle(typing);
  const mapBefore = (await size(typing, '.map'))[1];
  const rowsBefore = (await size(typing, '[data-row=Singapore]'))[1];
  await typing.click('.ref-name');
  check(`${k} a tap on the market name edits the text and does not remove it`, await typing.evaluate(() => document.activeElement === app.field && app.state.draftMarket === 'Singapore'));
  await settle(typing);
  const line = height - keyboardHeight;
  check(`${k} keyboard is ${keyboardHeight}px high`, (await size(typing, '.keyboard'))[1] === keyboardHeight);
  check(`${k} reply is whole and above the keyboard`, await clear(typing, '.field') && await typing.$eval('.field', (f, line) => f.getBoundingClientRect().bottom <= line && f.scrollHeight <= f.clientHeight + 1, line));
  check(`${k} reply still names Singapore`, await clear(typing, '.ref-name', true));
  check(`${k} remove-market target is at least 44px`, await bigEnough(typing, '.ref button'));
  for (const port of ['Singapore', 'Shanghai']) {
    check(`${k} ${port} row is on top and at least 44px`, await clear(typing, `[data-row=${port}] .cells`) && await bigEnough(typing, `[data-row=${port}] .cells`));
    check(`${k} ${port} pin and name are unobscured on the map`, await clear(typing, `.port[data-port=${port}] .pin`) && await clear(typing, `.port[data-port=${port}] .name`, true));
  }
  await callControls(typing, k);
  const mapAfter = (await size(typing, '.map'))[1], rowsAfter = (await size(typing, '[data-row=Singapore]'))[1];
  check(`${k} the map gives way first and the rows stay`, mapBefore - mapAfter > (rowsBefore - rowsAfter) * 5 && mapAfter > 0, `map ${mapBefore} to ${mapAfter}, row ${rowsBefore} to ${rowsAfter}`);
  check(`${k} decision line stays`, await clear(typing, '.decision .line', true));
  await typing.screenshot({ path: shot(`16-${width}-keyboard`) });
  await typing.context().close();
}

// Speech, draft and market
{
  const page = await open(390, 844);
  await page.click('.ring');
  await page.waitForTimeout(700);
  await page.click('.hush');
  const count = await turns(page);
  await page.waitForFunction(() => app.state.previewed, null, { timeout: 4000 });
  check('spoken: "What about Shanghai?" is heard after an interruption', (await page.$$eval('.ask', a => a.map(e => e.textContent))).includes('What about Shanghai?') && await turns(page) > count);
  check('spoken: asking about Shanghai leaves the draft and its port alone', same(await page.evaluate(() => [app.field.value, app.state.draftMarket]), [DRAFT, 'Singapore']));
  check('spoken: a spoken question does not open the map', !(await page.evaluate(() => app.state.mapOpen)));
  await page.waitForFunction(() => app.state.inCall && !document.querySelector('.hush:not(.hide)'), null, { timeout: 20000 });
  const place = await page.$eval('.send', e => { const b = e.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; });
  await page.mouse.click(...place);
  check('speech ending does not send the draft, even with a late tap on Interrupt', await page.evaluate(() => app.field.value) === DRAFT && !(await page.$$eval('.ask', a => a.map(e => e.textContent))).some(t => t.startsWith('What’s left')));
  await page.waitForTimeout(1000);
  await page.click('.send');
  check('send: the buyer turn carries Singapore', /What’s left at this price\?\s*Singapore/.test(await page.$$eval('.ask', a => a.at(-1).innerText)));
  await page.click('.end');
  await page.context().close();
}
{
  const page = await open(390, 844);
  await page.click('.next');
  await settle(page);
  await page.click('.send');
  check('send: Vela’s answer names Singapore while Shanghai is highlighted', /^In Singapore/.test(await lastTurn(page)) && await page.evaluate(() => app.state.port) === 'Shanghai', (await lastTurn(page)).replace(/\s+/g, ' '));
  await page.context().close();
}
{
  const page = await open(390, 844);
  await page.click('.next');
  await settle(page);
  await page.click('.ref button');
  check('market reference can be removed and the text stays', !(await page.isVisible('.ref')) && await page.inputValue('.field') === DRAFT);
  await page.keyboard.press('Enter');
  check('without a market, Vela asks which port instead of guessing', /Which port/.test(await lastTurn(page)));
  await page.context().close();
}
{
  const page = await open(390, 844);
  await page.fill('.field', 'What’s the price?');
  await page.keyboard.press('Enter');
  const plain = await page.$eval('.thread .turn:last-child', e => ({ text: e.innerText, extras: e.querySelectorAll('.measure,.next,svg').length }));
  check('a plain price question gets a plain answer without a card', /905\.25/.test(plain.text) && plain.extras === 0, plain.text.trim());
  check('no message says "short"', !/\bshort\b/i.test(await page.innerText('.tp')));
  await page.context().close();
}

// Incoming updates
for (const mapOpen of [false, true]) {
  const page = await open(390, 844);
  if (mapOpen) await page.click('.next');
  await settle(page);
  await page.focus('.field');
  await page.evaluate(() => app.field.setSelectionRange(6, 6));
  const read = () => page.evaluate(() => ({ scroll: app.thread.scrollTop, map: app.state.mapOpen, port: app.state.port, draft: app.field.value, caret: app.field.selectionStart, focus: document.activeElement === app.field,
    places: ['.hero', '.answer .price', '.field', '.decision', '.port[data-port=Singapore]'].map(s => { const b = document.querySelector(s).getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; }) }));
  const start = await read();
  await page.evaluate(() => { for (let i = 0; i < 6; i++) app.incoming('Still no offer in Shanghai.'); });
  await page.waitForTimeout(200);
  check(`incoming update with the ${mapOpen ? 'map' : 'thread'} open moves nothing the buyer reads or types`, same(start, await read()));
  if (!mapOpen) check('incoming update is announced by a quiet "New" control', await clear(page, '.below'));
  await page.context().close();
}

// Selection, follow, failed lookup and the chat-only answer, at both sizes
for (const [width, height] of [[390, 844], [320, 568]]) {
  const at = `${width}:`;
  {
    const page = await open(width, height, { query: '?keyboard' });
    await page.click('.ring');
    await page.fill('.field', 'What’s left at');
    await page.evaluate(() => app.field.setSelectionRange(7, 11));
    const read = () => page.evaluate(() => ({ text: app.field.value, start: app.field.selectionStart, end: app.field.selectionEnd, focus: document.activeElement === app.field, market: app.state.draftMarket, scroll: app.thread.scrollTop }));
    const start = await read();
    await page.evaluate(() => app.setMap(true));
    await settle(page);
    await page.click('.hush');
    await page.click('.port[data-port=Shanghai]');
    await settle(page);
    const compared = await page.evaluate(() => app.state.port);
    await page.click('.decision');
    await settle(page);
    const end = await read();
    check(`${at} interrupt, other port, return: text, selection, focus and market are the same`, same(start, end) && start.end - start.start === 4 && compared === 'Shanghai' && end.market === 'Singapore', JSON.stringify(end));
    await page.evaluate(() => app.setMap(true));
    await page.evaluate(() => { document.activeElement.blur(); app.setMap(false); });
    check(`${at} focus and selection come back even when the map took the focus`, same(start, await read()));
    await page.context().close();
  }
  {
    const page = await open(width, height);
    const follow = () => page.evaluate(() => app.state.follow);
    const ground = () => page.$eval('.ground', g => g.getAttribute('transform'));
    await page.click('.ring');
    await page.click('.answer .port-word');
    await settle(page);
    check(`${at} Follow is on, at least 44px, and clear of both ports`, await follow() && (await page.innerText('.follow')) === 'Following' && await clear(page, '.follow') && await bigEnough(page, '.follow') && await clear(page, '.port[data-port=Shanghai] .pin'));
    await page.evaluate(() => app.hear('What about Shanghai?'));
    check(`${at} following: Vela moves the open map to the port she talks about`, await page.evaluate(() => app.state.port) === 'Shanghai');
    await page.click('[data-row=Singapore] .cells');
    const box = await page.$eval('.map', m => { const b = m.getBoundingClientRect(); return [b.left + 30, b.bottom - 30]; });
    await page.mouse.move(...box); await page.mouse.down(); await page.mouse.move(box[0] + 24, box[1] - 12, { steps: 4 }); await page.mouse.up();
    check(`${at} dragging the map pauses Follow, and says so`, !(await follow()) && (await page.innerText('.follow')) === 'Follow');
    const byHand = await ground();
    await page.evaluate(() => app.hear('What about Shanghai?'));
    await settle(page);
    check(`${at} paused: Vela answers and leaves the map and port alone`, await ground() === byHand && await page.evaluate(() => app.state.port) === 'Singapore' && !(await follow()));
    await page.click('[data-row=Shanghai] .cells');
    check(`${at} paused: a direct tap on a port still works`, await page.evaluate(() => app.state.port) === 'Shanghai' && !(await follow()));
    await page.click('.decision');
    await settle(page);
    await page.click('.answer .price');
    check(`${at} paused: a direct tap on evidence still works`, await page.$eval('.thread .measure', e => e.classList.contains('lit')) && !(await follow()));
    await page.click('.answer .port-word');
    await settle(page);
    await page.click('.follow');
    check(`${at} only the Follow control resumes it`, await follow() && await clear(page, '.port[data-port=Shanghai] .pin') && await clear(page, '.port[data-port=Singapore] .pin'));
    await page.context().close();
  }
  {
    const signs = async (page, port) => page.evaluate(port => { const s = document.querySelector(`[data-row=${port}] .sign`), a = getComputedStyle(s, '::after'); return `${getComputedStyle(s).borderTopStyle} ${a.content}`; }, port);
    const none = await open(width, height), failed = await open(width, height, { query: '?fail' });
    for (const page of [none, failed]) { await page.evaluate(() => app.actions.look()); await settle(page); }
    const words = [await none.innerText('[data-row=Singapore] .rate'), await none.innerText('[data-row=Shanghai] .none'), await failed.innerText('[data-row=Shanghai] .none')];
    const shapes = [await signs(none, 'Singapore'), await signs(none, 'Shanghai'), await signs(failed, 'Shanghai')];
    check(`${at} offer, no offer and failed check differ in words and in shape`, new Set(words).size === 3 && new Set(shapes).size === 3, `${words.join(' | ')}; ${shapes.join(' | ')}`);
    const said = `${await failed.$eval('.port[data-port=Shanghai]', e => e.textContent)} ${await failed.innerText('[data-row=Shanghai]')} ${await lastTurn(failed)}`;
    check(`${at} a failed check never reads as nobody offering`, /couldn’t check/i.test(said) && !/no current offer|nobody/i.test(said));
    check(`${at} the failed row is on top and "Try again" is at least 44px`, await clear(failed, '[data-row=Shanghai] .none', true) && await clear(failed, '.watch') && await bigEnough(failed, '.watch'));
    await failed.screenshot({ path: shot(`16-${width}-failed`) });
    await none.context().close(); await failed.context().close();
  }
  {
    const page = await open(width, height);
    await page.click('.ring');
    await page.waitForTimeout(400);
    await page.click('.hush');
    await page.evaluate(() => app.hear('What about Shanghai?'));
    await page.waitForFunction(() => !document.querySelector('.hush:not(.hide)'), null, { timeout: 20000 });
    check(`${at} chat only: the whole answer is spoken`, await lastTurn(page) === 'Nobody is offering in Shanghai right now. Singapore still has 250.5 tonnes at 905.25. Shall I ask suppliers about the other 249.5?', await lastTurn(page));
    check(`${at} chat only: nothing opens`, !(await page.isVisible('.map')) && await page.evaluate(() => app.state.port) === 'Singapore' && await page.inputValue('.field') === DRAFT);
    await page.click('.turn:last-child .price');
    check(`${at} chat only: 905.25 marks the source and opens nothing`, await page.$eval('.thread .measure', e => e.classList.contains('lit')) && !(await page.isVisible('.map')));
    await settle(page);
    const count = await turns(page);
    await page.click('.turn:last-child .port-word');
    check(`${at} chat only: Shanghai opens the map without a second answer`, await page.isVisible('.map') && await page.evaluate(() => app.state.port) === 'Shanghai' && await turns(page) === count);
    await page.context().close();
  }
}

// The mark follows playback
{
  const page = await open(390, 844);
  check('mark at rest is the Verdaxis ribbons', await shape(page) === 'ribbons');
  await page.click('.ring');
  await page.waitForTimeout(MORPH_MS + 120);
  check('mark during playback is the Vela sails', await shape(page) === 'sails');
  await page.waitForFunction(() => app.state.inCall && !app.state.playing, null, { polling: 5, timeout: 5000 });
  await page.waitForTimeout(120);
  const stillPaused = await page.evaluate(() => !app.state.playing);
  check('mark stays as sails in a short pause', stillPaused && await shape(page) === 'sails');
  await page.waitForTimeout(600);
  await page.click('.next');
  await page.waitForTimeout(500);
  check('mark is the sails beside the map during playback', await shape(page) === 'sails');
  // Follow the mark frame by frame from the moment playback stops.
  const track = await page.evaluate(() => new Promise(done => {
    const blue = document.querySelector('.decision .mark .blue'), sail = getComputedStyle(blue).d, samples = [];
    document.querySelector('.hush').click();
    const start = performance.now();
    (function tick() {
      samples.push([performance.now() - start, getComputedStyle(blue).d === sail]);
      if (performance.now() - start < 900) requestAnimationFrame(tick); else done(samples);
    })();
  }));
  const leaves = track.find(s => !s[1])?.[0];
  check('mark holds the sails for 350 ms after playback stops', leaves >= HOLD_MS - 20 && leaves <= HOLD_MS + 60, `${Math.round(leaves)} ms`);
  check('mark returns to the ribbons', await shape(page) === 'ribbons');
  await page.context().close();
}
{
  const page = await open(390, 844, { reducedMotion: 'reduce' });
  await page.click('.ring');
  const immediately = await shape(page);
  check('reduced motion: the mark changes in one step', immediately === 'sails', immediately);
  await page.click('.next');
  check('reduced motion: no animation runs when the map opens', await page.evaluate(() => document.getAnimations().filter(a => !(a instanceof CSSTransition) || a.effect.getTiming().duration > 0).length) === 0);
  await page.click('.hush');
  await page.waitForTimeout(150);
  const held = await shape(page);
  await page.waitForTimeout(350);
  check('reduced motion: the hold stays and no shape is in between', held === 'sails' && await shape(page) === 'ribbons');
  await page.context().close();
}

// Desktop
{
  const page = await open(1440, 900);
  check('desktop: deadline, price and amount to price are visible', await clear(page, '.head .left', true) && await clear(page, '.answer .price', true) && await clear(page, '.work .need b', true));
  await page.click('.ring');
  await page.click('.next');
  await settle(page);
  for (const port of ['Singapore', 'Shanghai']) check(`desktop: ${port} pin, name and quote are unobscured`, await clear(page, `.port[data-port=${port}] .pin`) && await clear(page, `.port[data-port=${port}] .name`, true) && await clear(page, `.port[data-port=${port}] .quote`, true));
  check('desktop: conversation stays beside the map', await clear(page, '.hero .first', true) && await clear(page, '.field'));
  await callControls(page, 'desktop:');
  await page.screenshot({ path: shot('16-desktop') });
  await page.click('.answer .price');
  await settle(page);
  check('desktop: the price brings back only its own evidence', !(await page.isVisible('.map')) && await page.$eval('.work .measure', e => e.classList.contains('lit')) && await page.$eval('[data-row=Singapore]', e => e.classList.contains('lit')));
  check('desktop: no script errors', page.problems.length === 0, page.problems.join('; '));
  await page.context().close();
}

await browser.close();
const passed = results.filter(Boolean).length;
console.log(`\n${passed} PASS, ${results.length - passed} FAIL, ${results.length} checks`);
process.exitCode = passed === results.length ? 0 : 1;
