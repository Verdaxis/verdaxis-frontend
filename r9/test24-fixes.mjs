/* Checks for the faults found in 19 and 20. Run: node proto/test24-fixes.mjs <project folder> <24> [webkit].  */
import {createRequire} from 'module';
const {chromium,webkit}=createRequire('/opt/homebrew/lib/')('playwright');
const [,,FOLDER,VERSION,ENGINE]=process.argv;
const QUESTION='What’s left at this price?';
const LONG='Please check the next available offer for the remaining 249.5 MT including barging, delivery and fees, and tell me if the seller can load both parts at the same berth before the vessel leaves on its next voyage.'.slice(0,205);
const CLOSE='.map .close,.ports [data-do=close],.panel .close';
const browser=ENGINE==='webkit'?await webkit.launch():await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
/* Every uncaught error and unhandled rejection, from every page, counts. */
const errors=[],plainPage=browser.newPage.bind(browser);
browser.newPage=async options=>{const page=await plainPage(options);page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.text().startsWith('UNHANDLED '))errors.push(m.text())});
 await page.addInitScript(()=>addEventListener('unhandledrejection',e=>console.error('UNHANDLED '+e.reason)));return page};
const groups={};
const check=(group,name,passed,detail='')=>{const g=groups[group]??={pass:0,fail:0};passed?g.pass++:g.fail++;if(!passed)console.log(`  FAIL ${group}: ${name} ${detail}`)};

async function open(width,height){
 const wide=width>1000,page=await browser.newPage({viewport:{width,height}});
 await page.goto(`file://${FOLDER}/pages/${wide?VERSION+'b.html#full-chat':VERSION+'.html#phone-1'}`);await page.waitForTimeout(250);
 const scope=(wide?`#c${VERSION}b`:'.phone.only')+' ',$=s=>page.locator(s.split(',').map(part=>scope+part).join(','));
 return{page,scope,$,wide,field:$('textarea'),wait:(ms=320)=>page.waitForTimeout(ms)};
}
const caret=field=>field.evaluate(e=>({text:e.value,start:e.selectionStart,end:e.selectionEnd,direction:e.selectionDirection,scroll:Math.round(e.scrollTop),focus:document.activeElement===e}));
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

/* 1. Cursor */
for(const [w,h] of [[320,568],[390,844],[1366,768]]){
 const {page,$,field,wait}=await open(w,h),size=`${w}x${h}`;
 await $('.ring').click();check('keyboard space',size+' starting a call does not focus the text',!(await caret(field)).focus);
 await field.fill('What about Shanghai?');await page.keyboard.press('Enter');await wait();
 await field.fill(QUESTION);await field.evaluate(e=>e.setSelectionRange(3,9));
 await $('.turn.new .a .place').click();await wait();await $('.mute').click();await $('.hush').click();
 await field.focus();await field.fill(LONG);await field.evaluate(e=>e.setSelectionRange(140,155,'backward'));await wait(60);
 const edited=await caret(field);await $(CLOSE).first().click();await wait();const after=await caret(field);
 check('cursor',size+' edit during the map, then close',same(edited,after),JSON.stringify({edited:{...edited,text:edited.text.length},after:{...after,text:after.text.length}}));
 /* The same text, selected backwards before the map opens */
 await field.focus();await field.evaluate(e=>e.setSelectionRange(3,9,'backward'));const first=await caret(field);
 await $('.turn.new .a .place').click();await wait();await $(CLOSE).first().click();await wait();const second=await caret(field);
 check('cursor',size+' unchanged text keeps a backwards selection',same({...first,scroll:0},{...second,scroll:0}),JSON.stringify([first,second].map(x=>[x.start,x.end,x.direction,x.focus])));
 await page.close();
}

/* 2. Keyboard space */
for(const w of [320,390])for(const h of [510,481,300,260]){
 const {page,scope,$,field,wait}=await open(w,844),size=`${w}x${h}`;
 await $('.ring').click();await field.fill(LONG);await $('.turn.new .a .place').click();await wait();await field.focus();await page.setViewportSize({width:w,height:h});await wait();
 const seen=await page.evaluate(scope=>{const all=s=>[...document.querySelectorAll(scope+s)],log=all('.log')[0],text=all('textarea')[0];
  const outside=all('.call button,.ref button,.send,.head .icon,textarea').filter(e=>e.checkVisibility()).filter(e=>{const r=e.getBoundingClientRect();return r.top<0||r.left<0||r.bottom>innerHeight||r.right>innerWidth}).map(e=>e.className||e.tagName);
  const reply=all('.turn.new .a')[0],reach=[];for(const end of ['start','end']){reply.scrollIntoView({block:end});const r=reply.getBoundingClientRect(),v=log.getBoundingClientRect();reach.push(end==='start'?r.top>=v.top-2&&r.top<v.bottom:r.bottom<=v.bottom+2&&r.bottom>v.top)}
  return{thread:log.clientHeight,outside,reach,lines:text.clientHeight/parseFloat(getComputedStyle(text).lineHeight)}},scope);
 check('keyboard space',size+' thread shows three lines',seen.thread>=78,seen.thread+'px');
 check('keyboard space',size+' every control is on screen',!seen.outside.length,seen.outside.join());
 check('keyboard space',size+' reply can be reached, draft has a line',seen.reach.every(Boolean)&&seen.lines>=1,JSON.stringify(seen));
 await page.close();
}

/* 3. Contrast. Every visible text on its own background. Map words count on land and on sea. */
for(const [w,h] of [[390,844],[1366,768]])for(const state of ['chat','price','map','draft']){
 const {page,scope,$,field,wait}=await open(w,h);
 if(state==='price')await $('.turn.update .a .price').click();
 if(state==='map'){await $('.ring').click();await field.fill('What about Shanghai?');await page.keyboard.press('Enter');await field.fill(QUESTION);await $('.turn.new .a .place').click()}
 if(state==='draft'){await field.fill('Draft a bid for the 250.5 MT in Singapore');await page.keyboard.press('Enter')}
 await wait();
 const low=await page.evaluate(scope=>{
  const rgb=c=>c.match(/[\d.]+/g).map(Number),light=c=>{const [r,g,b]=c.map(v=>(v/=255)<=.04045?v/12.92:((v+.055)/1.055)**2.4);return .2126*r+.7152*g+.0722*b},ratio=(a,b)=>{const [x,y]=[light(a),light(b)].sort((p,q)=>q-p);return(x+.05)/(y+.05)};
  const root=document.querySelector(scope+'.vela'),backs=e=>{for(let x=e;x;x=x.parentElement){const c=rgb(getComputedStyle(x).backgroundColor);if(c.length===3||c[3]===1)return x.classList.contains('map')?[c.slice(0,3),[251,252,253]]:[c.slice(0,3)]}return[[255,255,255]]};
  const found=new Set(),walk=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  while(walk.nextNode()){const e=walk.currentNode.parentElement;if(!walk.currentNode.textContent.trim()||e.closest('.page,svg')||!e.checkVisibility({visibilityProperty:true}))continue;const c=rgb(getComputedStyle(e).color).slice(0,3),worst=Math.min(...backs(e).map(b=>ratio(c,b)));if(worst<4.5)found.add(e.textContent.trim().slice(0,24)+' '+worst.toFixed(2))}
  return[...found]},scope);
 check('contrast',`${w} ${state} all text 4.5:1`,!low.length,low.join(' | '));
 await page.close();
}

/* 4. Lifetime of the market reference */
for(const [w,h] of [[390,844],[1366,768]]){
 const {page,$,field,wait}=await open(w,h),row=()=>$('.ref').isVisible(),reply=()=>$('.turn.new .a').textContent();
 await $('.turn .a .place').click();await wait();check('context',w+' a map without a draft shows no market',!await row());
 await page.keyboard.press('Escape');await wait();await field.fill(QUESTION);check('context',w+' a clear draft shows no market',!await row());
 await $('.turn .a .place').click();await wait();check('context',w+' a draft that became unclear shows its market',await row()&&(await $('.ref').textContent()).includes('Singapore'));
 check('context',w+' opening a map keeps the pending request',(await caret(field)).text===QUESTION);
 await field.focus();await page.keyboard.press('Enter');await wait();check('context',w+' the pending request is answered for its market',(await reply()).includes('still offered'));
 check('context',w+' sending releases the market',!await row());await field.fill('Any news?');check('context',w+' the next draft has no old market',!await row());
 await page.close();
}
/* 5. The mark. The painted shape counts, not the attribute: the ribbons and the sails have different outlines. */
{const {page,$,field,wait}=await open(390,844),outline=()=>$('.ribbon').first().evaluate(e=>e.isPointInFill(new DOMPoint(20,9.5))?'ribbons':'sails');await wait(500);
 check('mark','ribbons at rest',await outline()==='ribbons',await outline());
 await $('.ring').click();await field.fill('What about Shanghai?');await page.keyboard.press('Enter');await wait(400);check('mark','sails while speaking',await outline()==='sails');
 await $('.hush').click();await field.fill('What about Shanghai?');await page.keyboard.press('Enter');await wait(900);check('mark','an old timer does not stop new sails',await outline()==='sails');
 await $('.hush').click();await wait(1200);check('mark','ribbons after the voice',await outline()==='ribbons');await page.close()}

/* 6. Call controls with large text */
for(const w of [320,390,1366])for(const scale of [1,1.25,1.5,2]){
 const {page,scope,$,field,wait}=await open(w,w>1000?768:w===320?568:844),size=`${w} text ${scale*100}%`;
 /* 19 has fixed px sizes, so every text size and line height is scaled there. 20 and 21 follow the text size of the reader. */
 if(VERSION==='19')await page.addScriptTag({content:`for(const sheet of document.styleSheets){const walk=rules=>{for(const r of rules){if(r.style)for(const name of [...r.style])if(/^(font-size|line-height|--type)/.test(name))r.style.setProperty(name,r.style.getPropertyValue(name).replace(/([\\d.]+)px/g,(_,n)=>n*${scale}+'px'));if(r.cssRules)walk(r.cssRules)}};walk(sheet.cssRules)}`});
 else await page.evaluate(k=>document.documentElement.style.fontSize=k*100+'%',scale);
 await wait(200);await $('.ring').click();await field.fill('What about Shanghai?');await page.keyboard.press('Enter');await wait(200);
 for(const muted of [false,true]){if(muted)await $('.mute').evaluate(e=>e.click());
  const bad=await page.evaluate(scope=>[...document.querySelectorAll(scope+'.call button')].filter(e=>e.checkVisibility()).filter(e=>{const r=e.getBoundingClientRect(),words=document.createRange();words.selectNodeContents(e);const box=document.querySelector(scope+'.box').getBoundingClientRect(),hit=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);return r.left<box.left||r.right>box.right+.5||r.bottom>innerHeight||r.width<44||r.height<44||!e.contains(hit)||!e.textContent.trim()}).map(e=>e.textContent),scope);
  const count=await $('.call button:visible').count();check('large text',`${size}${muted?' muted':''}: Interrupt, ${muted?'Unmute':'Mute'} and End can be used`,!bad.length&&count===3,bad.join()+' '+count)}
 await page.close()}

/* 7. Keyboard */
for(const [w,h] of [[390,844],[1366,768]]){const {page,$,field,wait,scope}=await open(w,h),active=()=>page.evaluate(()=>{const e=document.activeElement;return(e.className||e.tagName)+(e.closest('.map,.offer,.ports')?' in evidence':'')});
 for(const [link,control] of [['.turn .a .place','price'],['.turn.update .a .price','view-offer']]){await $(link).focus();await page.keyboard.press('Enter');await wait();const inside=await active();check('keyboard',`${w} ${control} has the focus`,inside.includes(control)&&inside.includes('in evidence'),inside);
  await page.keyboard.press('Escape');await wait();check('keyboard',`${w} Escape returns to the link`,await $(link).evaluate(e=>e===document.activeElement&&e.getAttribute('aria-expanded')==='false'),await active())}
 await $('.ring').click();await field.fill('What about Shanghai?');await page.keyboard.press('Enter');await wait(100);await $('.hush').focus();await page.keyboard.press('Enter');await wait(60);check('keyboard',w+' Interrupt gives the focus to Mute',(await active()).includes('mute'),await active());
 await field.fill('What about Shanghai?');await page.keyboard.press('Enter');await wait(100);await field.fill('typing');await $('.hush').click();await wait(60);check('keyboard',w+' focus stays in the text while the buyer types',(await active())==='TEXTAREA',await active());
 await page.close()}
/* 8. Speakers and emphasis */
for(const [w,h] of [[320,568],[390,844],[1366,768]]){const {page,scope,$,field,wait}=await open(w,h);await wait(100);
 const large=await page.evaluate(scope=>[...document.querySelectorAll(scope+'.turn .a, '+scope+'.turn .a *')].filter(e=>parseFloat(getComputedStyle(e).fontSize)>18).map(e=>e.textContent).join('|'),scope);
 check('speakers',w+' only the deadline is large',large==='Two hours to book Aurora.',large);
 await field.fill(LONG);await page.keyboard.press('Enter');await wait();
 const sides=await page.evaluate(scope=>[...document.querySelectorAll(scope+'.turn')].filter(t=>t.querySelector('.q')).map(t=>{const box=e=>{const g=document.createRange();g.selectNodeContents(e);return g.getBoundingClientRect()},view=t.getBoundingClientRect(),q=t.querySelector('.q'),a=t.querySelector('.a'),s=getComputedStyle(q);return{gap:q.getBoundingClientRect().right-box(q).right,indent:q.getBoundingClientRect().left-view.left,share:q.getBoundingClientRect().width/view.width,right:view.right-q.getBoundingClientRect().right,reply:box(a).left-view.left,plain:s.backgroundColor==='rgba(0, 0, 0, 0)'&&s.textAlign!=='right'}}),scope);
 check('speakers',w+' buyer right, Vela left, no bubble',sides.every(s=>s.share<=.81&&s.right<=33&&s.gap<=3&&s.reply<=33&&s.indent>=s.reply+w*.04&&s.plain),JSON.stringify(sides.at(-1)));await page.close()}
/* 9. The way back through a chain of evidence: reply without a price, its map, the price on that map, close */
for(const [w,h] of [[320,568],[390,844],[1366,768]])for(const typing of [false,true]){const {page,$,field,wait}=await open(w,h),size=`${w}${typing?' while typing':''}`;
 await field.fill('How long is delivery from Shanghai?');await page.keyboard.press('Enter');await wait(500);check('way back',size+' the reply has a port and no price',await $('.turn.new .a .place').count()===1&&await $('.turn.new .a .price').count()===0);
 await field.fill('What about the');await field.evaluate(e=>e.setSelectionRange(5,10,'backward'));if(!typing)await field.evaluate(e=>e.blur());
 const thread=()=>$('.log').evaluate(e=>Math.round(e.scrollTop)),draft=async()=>({...await caret(field),focus:0}),scroll=await thread(),text=await draft();
 await $('.turn.new .a .place').click();await wait(400);await $('.map .price,.ports .price').first().click();await wait(400);check('way back',size+' the offer is open',await $('.offer').count()===1);
 await $('.offer [data-do=close]').first().click();await wait(400);
 const focus=await page.evaluate(()=>document.activeElement.className||document.activeElement.tagName),home=typing?(await caret(field)).focus:await $('.turn.new .a .place').evaluate(e=>e===document.activeElement);
 check('way back',size+' focus returns to '+(typing?'the text':'the first link'),home,focus);check('way back',size+' one close ends the evidence',await $('.offer:visible,.map:visible,.ports:visible').count()===0);
 check('way back',size+' thread stays',Math.abs(await thread()-scroll)<2,scroll+' to '+await thread());check('way back',size+' draft and selection stay',same(await draft(),text),JSON.stringify(await draft()));await page.close()}
/* 10. Focus and Escape after a tap on the map's price */
for(const [w,h] of [[320,568],[390,844],[1366,768]])for(const typing of [false,true]){const {page,$,field,wait}=await open(w,h),size=`${w}${typing?' while typing':''}`,inText=async()=>(await caret(field)).focus;
 if(typing){await field.fill('What about the');await field.evaluate(e=>e.setSelectionRange(5,10,'backward'))}
 await $('.turn.new .a .place').click();await wait(400);if(typing)await field.focus();const text={...await caret(field),scroll:0};
 await $('.map .price,.ports .price').first().click();await wait(400);
 const now=await page.evaluate(()=>{const e=document.activeElement,s=getComputedStyle(e);return{close:e.matches('.offer [data-do=close]'),ring:s.outlineStyle!=='none'&&parseFloat(s.outlineWidth)>0,name:e.className||e.tagName}});
 if(typing)check('focus after a tap',size+' focus stays in the text',await inText(),now.name);else{check('focus after a tap',size+' focus is on the close button',now.close,now.name);check('focus after a tap',size+' no focus ring',!now.ring)}
 await page.keyboard.press('Escape');await wait(400);check('focus after a tap',size+' Escape closes the offer',await $('.offer:visible').count()===0);
 if(typing)check('focus after a tap',size+' draft, selection and focus stay',same({...await caret(field),scroll:0},text),JSON.stringify(await caret(field)));
 else check('focus after a tap',size+' focus is back on the first link',await $('.turn.new .a .place').evaluate(e=>e===document.activeElement));
 await page.close()}
/* 11. The Shanghai reply repeats the quote only when the buyer cannot see it just above */
const SHORT='Nothing listed in Shanghai. Want me to check other ports for the rest?',FULL='Nothing listed in Shanghai. Singapore still has 250.5\u00a0MT at $905.25/MT. Want me to check other ports for the rest?';
for(const [w,h] of [[320,568],[390,844],[1366,768]]){const {page,$,field,wait}=await open(w,h),last=()=>$('.turn.new .a').textContent(),ask=async()=>{await field.fill('What about Shanghai?');await page.keyboard.press('Enter');await wait(400)};
 check('quote',w+' quote directly before: short',await last()===SHORT);await ask();check('quote',w+' quote further back: full',await last()===FULL,await last());
 await ask();check('quote',w+' quote directly before again: short',await last()===SHORT,await last());await ask();
 const sent=await $('.a').allTextContents();await $('.log').evaluate(e=>e.scrollTop=0);await wait(60);
 const seen=await $('.turn.new .a .price').evaluate(e=>{const a=e.getBoundingClientRect(),b=e.closest('.log').getBoundingClientRect();return a.top>=b.top&&a.bottom<=b.bottom});await ask();check('quote',`${w} quote ${seen?'in':'out of'} view: ${seen?'short':'full'}`,await last()===(seen?SHORT:FULL),await last());
 check('quote',w+' sent replies do not change',same((await $('.a').allTextContents()).slice(0,sent.length),sent));
 await $('.turn.update .a .price').click();await wait(400);check('quote',w+' price opens under its own message',w>1000?await $('.panel .offer').count()===1:await $('.turn.update .offer').count()===1);await page.close()}

/* 12. Targets and lines. Every link in a reply owns 44px over its full width, and no link lies on another. */
for(const [w,h] of [[320,568],[390,844],[1366,768]]){const {page,scope,$,field,wait}=await open(w,h);await field.fill('What about Shanghai?');await page.keyboard.press('Enter');await wait(400);
 const links=await page.evaluate(scope=>[...document.querySelectorAll(scope+'.a .link')].map(e=>{const log=e.closest('.log');log.scrollTop+=e.getBoundingClientRect().top-log.getBoundingClientRect().top-log.clientHeight/2;const r=e.getBoundingClientRect(),y=(r.top+r.bottom)/2,own=(x,d)=>document.elementFromPoint(x,y+d)?.closest('.link')===e;let free=0;for(let d=-40;d<=40;d++)if(own(r.left+2,d)&&own(r.right-2,d))free++;return[e.textContent,free]}),scope);
 check('links',w+' every target is 44px',links.length===4&&links.every(([,free])=>free>=43),links.join(' | '));
 const lines=await page.evaluate(scope=>[...document.querySelectorAll(scope+'.a')].filter(a=>a.querySelector('.link')).map(a=>{const tops=new Set();for(const n of a.childNodes)if(n.nodeType===3){const g=document.createRange();g.selectNodeContents(n);for(const r of g.getClientRects())if(r.width>1)tops.add(Math.round(r.top*2)/2)}const t=[...tops].sort((x,y)=>x-y),price=a.querySelector('.price')?.getBoundingClientRect(),below=price&&t.find(y=>y>price.top+12);return{steps:t.slice(1).map((y,i)=>y-t[i]),gap:below?below-price.bottom:null}}),scope);
 check('links',w+' lines are even and have room',lines.every(l=>l.steps.every(s=>Math.abs(s-30)<=.5)),JSON.stringify(lines));check('links',w+' ruler is clear of the next line',lines.every(l=>l.gap===null||l.gap>=2),JSON.stringify(lines.map(l=>l.gap)));await page.close()}
/* 13. The deadline is in the header only while the headline is out of view, and nothing moves when it comes or goes */
for(const [w,h] of [[320,568],[390,844],[1366,768]]){const {page,scope,$,field,wait}=await open(w,h);
 const state=()=>page.evaluate(scope=>{const a=document.querySelector(scope+'.update .lead').getBoundingClientRect(),v=document.querySelector(scope+'.log').getBoundingClientRect(),due=document.querySelector(scope+'.due');return{headline:a.top>=v.top-1&&a.bottom<=v.bottom+1,header:due.checkVisibility({visibilityProperty:true}),height:document.querySelector(scope+'.head').offsetHeight}},scope);
 const first=await state();check('deadline',w+' headline in view: header is quiet',first.headline&&!first.header,JSON.stringify(first));
 for(let i=0;i<4;i++){await field.fill('What about Shanghai?');await page.keyboard.press('Enter');await wait(300)}await $('.log').evaluate(e=>e.scrollTop=1e6);await wait(80);
 const later=await state();check('deadline',w+' headline out of view: header has it',!later.headline&&later.header&&later.height===first.height,JSON.stringify(later));
 await $('.log').evaluate(e=>e.scrollTop=0);await wait(80);const back=await state();check('deadline',w+' it follows the scroll',back.headline!==back.header,JSON.stringify(back));await page.close()}

/* 14. The market reference says what it is */
for(const [w,h] of [[390,844],[1366,768]]){const {page,$,field,wait}=await open(w,h);await field.fill(QUESTION);await $('.turn .a .place').click();await wait();
 check('reference',w+' has its name and arrow',await page.getByRole('group',{name:'Replying about Singapore'}).count()===1&&await $('.ref .reply svg').isVisible());await page.close()}
/* 15. The map is filled from edge to edge, and what it says can be read and used */
for(const [w,h] of [[320,568],[390,844],[768,1024],[1366,768],[1920,1080]]){const {page,scope,$,wait}=await open(w,h);await $('.turn .a .place').click();await wait(400);
 const seen=await page.evaluate(scope=>{const map=document.querySelector(scope+'.map');if(!map)return null;const m=map.getBoundingClientRect(),land=map.querySelector('.land').getBoundingClientRect(),parts=[...map.querySelectorAll('.label,.close,.pin')].map(e=>e.getBoundingClientRect());
  return{edges:[m.left-land.left,land.right-m.right,m.top-land.top,land.bottom-m.bottom].map(Math.round),inside:parts.every(r=>r.left>=m.left&&r.right<=m.right&&r.top>=m.top&&r.bottom<=m.bottom),apart:parts.every((a,i)=>parts.slice(i+1).every(b=>a.right<=b.left||b.right<=a.left||a.bottom<=b.top||b.bottom<=a.top))}},scope);
 check('map edge',w+' no cut edge inside the map',!!seen&&seen.edges.every(x=>x>=5),JSON.stringify(seen));check('map edge',w+' labels are whole and apart',!!seen&&seen.inside&&seen.apart);
 await $('.map .price').click();await wait();check('map edge',w+' the price on the map opens its offer',await $('.offer').count()===1);await page.close()}
/* A very wide and low map would show the end of the coastline, so there are rows. */
{const {page,$,wait}=await open(990,520);await $('.turn .a .place').click();await wait(400);check('map edge','wide and low: rows',await $('.ports').count()===1&&await $('.map').count()===0);await page.close()}
/* 16. The words claim only what this offer shows */
for(const [w,h] of [[320,568],[390,844],[1366,768]]){const {page,scope,$,wait}=await open(w,h);await $('.turn.update .a .price').click();await wait(400);
 check('wording',w+' first message',(await $('.turn.update .a').textContent()).includes('I found 250.5\u00a0MT in Singapore at $905.25/MT. This offer is 249.5\u00a0MT less than Aurora needs.')&&same(await $('.turn.update .a b').allTextContents(),['250.5\u00a0MT','249.5\u00a0MT']));
 const fit=await page.evaluate(scope=>{const label=document.querySelector(scope+'.rest-name span'),g=document.createRange();g.selectNodeContents(label);const r=g.getBoundingClientRect(),b=document.querySelector(scope+'.offer .bars').getBoundingClientRect();return{text:label.textContent,inside:r.left>=b.left-1&&r.right<=b.right+1}},scope);
 check('wording',w+' bracket label, inside the chart',fit.text==='249.5 MT not in this offer'&&fit.inside,JSON.stringify(fit));check('wording',w+' the old word is gone',!/unquoted/i.test(await page.content()));await page.close()}
/* At 200% text the label still comes directly below its bracket. */
for(const w of [320,390]){const {page,scope,$,wait}=await open(w,844);await page.addStyleTag({content:'html{font-size:200%!important}'});await wait(400);await $('.turn.update .a .price').click();await wait(400);
 const order=await page.evaluate(scope=>{const top=q=>document.querySelector(scope+q).getBoundingClientRect().top;return top('.rest-name span')<top('.rest-name small')},scope);check('wording',w+' text 200%: label is next to its bracket',order);await page.close()}
/* 17. What the sample answers. Only the matching request opens the draft. */
const TRY='This sample cannot answer that. Try one of these.',EXAMPLES=['What about Shanghai?','What’s left in Singapore?','Draft a bid for 250.5 MT'];
const DRAFTS=['Draft a bid for the 250.5 MT in Singapore.','Draft a bid for the 250.5 MT in Singapore','draft a  bid','Make a bid!','Prepare a bid.','DRAFT A BID FOR 250.5 MT','Draft a bid for 250.5 MT in Singapore at $905.25'];
/* Each complete prompt and the start of its reply */
const ANSWERS=[['What about Shanghai?','Nothing listed in Shanghai'],['how about  shanghai','Nothing listed in Shanghai'],['What’s left at this price?','All 250.5'],["What's left at this price?",'All 250.5'],['What’s left in Singapore?','All 250.5'],['What is the freight?','I don’t know that yet.']];
const NOT_DRAFTS=['Draft a bid for one MT in Singapore','Draft a bid at 250.5','What about delivery from Singapore?','Draft a bid for 250.5 MT in Singapore and Shanghai','Draft a bid for 250.5','Draft a bid.x','constructor','Don’t draft a bid',"Don't draft a bid",'Do not make a bid','Do not draft a bid for 250.5 MT in Singapore','Draft a bid for 250.5 MT in Singapore at $890','Never prepare a bid for 250.5 MT','Draft a bid for 100 MT in Shanghai','Draft a bid for 100 MT','Draft a bid for 1,250.5 MT','Draft a bid for 250.5 MT in Shanghai','Draft a bid in Busan','Draft a bid for 250.5 MT at $900','Draft no bid','Cancel the bid','Buy 250.5 MT','Place a bid','I will not buy','Post a bid in Singapore'];
const NO_ANSWER=['What is the price in Rotterdam?','Is there an offer for 100 MT in Singapore?','Is Singapore not available?','Hello','Yes','ok','No'];
for(const [w,h] of [[320,568],[390,844],[1366,768]]){const {page,$,field,wait}=await open(w,h);await page.emulateMedia({reducedMotion:'reduce'});
 const say=async words=>{await field.fill(words);await page.keyboard.press('Enter');await wait(40);return $('.turn').last().locator('.a').evaluate(e=>e.firstChild.nodeType===3?e.firstChild.textContent:e.textContent)},drafts=()=>$('.draft').count();
 for(const words of [...NOT_DRAFTS,...NO_ANSWER]){const reply=await say(words);check('request',`${w} "${words}" gets the examples, no draft`,reply===TRY&&await drafts()===0,reply)}
 check('request',w+' the examples are the three that work',same(await $('.turn').last().locator('.example').allTextContents(),EXAMPLES));
 const shanghai='Nothing listed in Shanghai.';
 for(const [words,expected] of [['Yes','Nothing listed in Busan or Dalian either.'],['Yes please','Nothing listed in Busan or Dalian either.'],['Yes, please.','Nothing listed in Busan or Dalian either.'],['ok','Nothing listed in Busan or Dalian either.'],['Sure','Nothing listed in Busan or Dalian either.'],['No','All right.']]){
  await say('What about Shanghai?');const asked=await $('.turn').last().locator('.a').textContent(),reply=await say(words);check('request',`${w} "${words}" after Shanghai`,asked.startsWith(shanghai)&&asked.endsWith('Want me to check other ports for the rest?')&&reply===expected,reply);
  check('request',`${w} "${words}" again is not an answer`,await say(words)===TRY)}
 for(const [words,start] of ANSWERS){await say('Hello');await say(words);const text=(await $('.turn').last().locator('.a').textContent()).replace(/\u00a0/g,' ');check('request',`${w} "${words}" gets its reply`,text.startsWith(start),text)}
 {await say('What is the freight?');const last=$('.turn').last();check('request',w+' freight has a place link and no price',await last.locator('.a .place').count()===1&&await last.locator('.a .price').count()===0&&!/\$/.test(await last.locator('.a').textContent()))}
 for(const words of DRAFTS){await say('Hello');await say(words);check('request',`${w} "${words}" opens the draft`,await $('.turn').last().locator('.draft').count()===1&&await drafts()===1)}
 await page.close()}
/* Every example works by tap, and leaves the typed text alone. */
for(const [w,h] of [[320,568],[390,844],[1366,768]])for(const typing of [false,true])for(const [i,start] of [['0','Nothing listed in Shanghai.'],['1','All 250.5'],['2','This is a limit bid.']]){const {page,$,field,wait}=await open(w,h);
 await field.fill('Hello');await page.keyboard.press('Enter');await wait();const kept=typing?'half a question':'';await field.fill(kept);if(typing)await field.evaluate(e=>e.setSelectionRange(2,6));else await field.evaluate(e=>e.blur());const before=await caret(field);
 const rows=await $('.turn').last().locator('.example').evaluateAll(l=>{const v=l[0].closest('.log').getBoundingClientRect();return l.map(e=>{const r=e.getBoundingClientRect();return[r.top,r.bottom,r.top>=v.top&&r.bottom<=v.bottom&&r.left>=v.left&&r.right<=v.right]})});
 check('examples',`${w} rows are 44px, apart and in view`,rows.every(([a,b,seen],n)=>b-a>=44&&seen&&(!n||a>=rows[n-1][1]-.1)),JSON.stringify(rows));
 await $('.turn').last().locator('.example').nth(+i).click();await wait();const turn=$('.turn').last(),after=await caret(field);
 check('examples',`${w} ${EXAMPLES[i]}${typing?' while typing':''}`,await turn.locator('.q').textContent()===EXAMPLES[i]&&(await turn.locator('.a').textContent()).startsWith(start)&&same({...before,scroll:0},{...after,scroll:0}),JSON.stringify([before,after]));await page.close()}

/* 18. While an input method composes text, Escape and Enter do nothing here */
for(const [w,h] of [[390,844],[1366,768]]){const {page,$,field,wait}=await open(w,h);await $('.turn .a .place').click();await wait();await field.fill('上海');const turns=await $('.turn').count();
 const key=(name,how)=>field.evaluate((e,[key,how])=>{const event=new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,isComposing:how==='isComposing'});if(how==='229')Object.defineProperty(event,'keyCode',{value:229});e.dispatchEvent(event)},[name,how]);
 for(const how of ['isComposing','229']){await key('Escape',how);await key('Enter',how);await wait(60);check('composing',`${w} ${how}: evidence and text stay, nothing is sent`,await $('.map').count()===1&&await field.inputValue()==='上海'&&await $('.turn').count()===turns)}
 await key('Escape','');await wait();check('composing',w+' then Escape closes',await $('.link[aria-expanded=true]').count()===0);await key('Enter','');await wait();check('composing',w+' then Enter sends',await $('.turn').count()===turns+1);await page.close()}
/* 19. The buyer's own page behind Vela, on desktop */
for(const [w,h] of [[1366,768],[1440,900],[1920,1080]]){const {page,scope,$,wait}=await open(w,h),size=`${w}x${h}`,isInert=()=>$('.page').evaluate(e=>e.inert);
 const ask=(await $('.page .offered-now dd').allTextContents()).join(' '),reply=(await $('.turn.update .a').textContent()).replace(/\u00a0/g,' ');
 check('market page',size+' best ask is the offer that Vela reports',ask==='$905.25 250.5 MT'&&reply.includes('250.5 MT in Singapore at $905.25/MT')&&await $('.page .asks .spot').textContent()==='905.25',ask);
 check('market page',size+' product and port agree, the old sample is gone',/Bio Methanol.*Singapore/.test(await $('.page .product').textContent())&&!/UCOME/.test(await $('.page').textContent()));
 const fit=await page.evaluate(scope=>{const p=document.querySelector(scope+'.page'),t=p.querySelector('.prices'),b=p.getBoundingClientRect();return{down:p.scrollHeight-p.clientHeight,across:p.scrollWidth-p.clientWidth,table:t.scrollWidth-t.clientWidth,outside:[...p.querySelectorAll('.curve *')].filter(e=>{const r=e.getBoundingClientRect();return r.width&&(r.left<b.left||r.right>b.right+.5||r.bottom>b.bottom+.5)}).length,lines:Math.abs(p.querySelector('.page-head').getBoundingClientRect().bottom-document.querySelector(scope+'.head').getBoundingClientRect().bottom)}},scope);
 check('market page',size+' no overflow, header lines meet',fit.down<=0&&fit.across<=0&&fit.table<=0&&!fit.outside&&fit.lines<.6,JSON.stringify(fit));
 const low=await page.evaluate(scope=>{const rgb=c=>c.match(/[\d.]+/g).map(Number),light=c=>{const [r,g,b]=c.map(v=>(v/=255)<=.04045?v/12.92:((v+.055)/1.055)**2.4);return .2126*r+.7152*g+.0722*b},back=e=>{for(let x=e;x;x=x.parentElement){const c=rgb(getComputedStyle(x).backgroundColor);if(c.length===3||c[3]===1)return c.slice(0,3)}},texts=[...document.querySelectorAll(scope+'.page *')].filter(e=>[...e.childNodes].some(n=>n.nodeType===3&&n.textContent.trim()));
  return{count:texts.length,low:texts.map(e=>{const s=getComputedStyle(e),a=light(rgb(e.closest('svg')?s.fill:s.color).slice(0,3)),b=light(back(e));return[e.textContent.trim(),(Math.max(a,b)+.05)/(Math.min(a,b)+.05),parseFloat(s.fontSize)]}).filter(([,ratio,px])=>ratio<4.5||px<13)}},scope);
 check('market page',size+' text is 4.5:1 and 13px or more',low.count>40&&!low.low.length,JSON.stringify(low));
 for(const link of ['.turn.update .a .price','.turn .a .place']){const before=await isInert();await $(link).first().click();await wait();const during=await isInert(),takesFocus=await $('.page').evaluate(e=>{const was=e.getAttribute('tabindex');e.tabIndex=0;e.focus();const got=document.activeElement===e;if(was===null)e.removeAttribute('tabindex');return got});await $('.panel [data-do=close]').click();await wait();check('market page',`${size} ${link} inert only while open`,!before&&during&&!takesFocus&&!await isInert())}
 await page.close()}
/* The page keeps its scroll when evidence covers it, and when the window changes. */
for(const [w,h,scale] of [[1366,600,1],[1366,768,2]]){const {page,$,wait}=await open(w,h),size=`${w}x${h} text ${scale*100}%`;if(scale>1){await page.addStyleTag({content:'html{font-size:200%!important}'});await wait(400)}
 const place=()=>$('.page').evaluate(e=>Math.round(e.scrollTop));await $('.page').evaluate(e=>e.scrollTop=90);const before=await place();
 for(const [name,close] of [['Forward Curve',()=>$('.panel [data-do=close]').click()],['Escape',()=>page.keyboard.press('Escape')]]){await $('.turn.update .a .price').click();await wait();await close();await wait();check('market page',`${size} ${name} returns to the same scroll`,before===90&&await place()===before,String([before,await place()]))}
 await $('.turn.update .a .price').click();await wait();await page.setViewportSize({width:w,height:h-20});await wait();await $('.panel [data-do=close]').click();await wait();check('market page',size+' scroll stays after a resize',await place()===before);await page.close()}
/* 20. Speakers. The browser's own accessibility tree in Chrome, and the computed roles and names in both. */
for(const [w,h] of [[390,844],[1366,768]]){const {page,scope,$,field,wait}=await open(w,h);await field.fill('What is the freight?');await page.keyboard.press('Enter');await wait();
 const expected=['You: Watch Singapore','Vela: I’ll flag the','Vela: Two hours to','You: What about Shanghai?','Vela: Nothing listed in','You: What is the','Vela: I don’t know'];
 const spoken=await $('.log').getByRole('group',{name:/^(You|Vela)$/}).evaluateAll(l=>l.map(e=>e.getAttribute('aria-label')+': '+e.textContent.replace(/\u00a0/g,' ')));
 check('voices',w+' every message has its speaker',spoken.length===expected.length&&expected.every((start,i)=>spoken[i].startsWith(start)),JSON.stringify(spoken));
 const outline=await $('.log').ariaSnapshot();check('voices',w+' order in the tree',same([...outline.matchAll(/group "(You|Vela)"/g)].map(m=>m[1]),expected.map(e=>e.split(':')[0])),outline);
 check('voices',w+' the names are not visible',!/^(You|Vela)$/m.test(await $('.log').innerText()));
 if(ENGINE!=='webkit'){const session=await page.context().newCDPSession(page),{nodes}=await session.send('Accessibility.getFullAXTree');const groups=nodes.filter(n=>!n.ignored&&n.role?.value==='group'&&/^(You|Vela)$/.test(n.name?.value));check('voices',w+' Chrome exposes the groups',groups.length>=expected.length,String(groups.length))}
 await page.close()}
check('page errors','no uncaught error or rejection',!errors.length,[...new Set(errors)].join(' | ')+' x'+errors.length);
for(const [name,g] of Object.entries(groups))console.log(`${VERSION} ${name}: ${g.pass} pass, ${g.fail} fail`);
await browser.close();
