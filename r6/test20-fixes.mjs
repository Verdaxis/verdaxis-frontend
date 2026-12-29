/* Checks for the four faults found in 19 and for its second list. Run: node proto/test20-fixes.mjs <project folder> <19|20> [webkit]. 19 must fail in every group, 20 must pass. */
import {createRequire} from 'module';
const {chromium,webkit}=createRequire('/opt/homebrew/lib/')('playwright');
const [,,FOLDER,VERSION,ENGINE]=process.argv;
const QUESTION='What’s left at this price?';
const LONG='Please check the next available offer for the remaining 249.5 MT including barging, delivery and fees, and tell me if the seller can load both parts at the same berth before the vessel leaves on its next voyage.'.slice(0,205);
const CLOSE='.map .close,.ports [data-do=close],.panel .close';
const browser=ENGINE==='webkit'?await webkit.launch():await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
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
 if(state==='price')await $('.turn.new .a .price').click();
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
 /* 19 has fixed px sizes, so every text size and line height is scaled there. 20 follows the text size of the reader. */
 if(VERSION==='19')await page.addScriptTag({content:`for(const sheet of document.styleSheets){const walk=rules=>{for(const r of rules){if(r.style)for(const name of [...r.style])if(/^(font-size|line-height|--type)/.test(name))r.style.setProperty(name,r.style.getPropertyValue(name).replace(/([\\d.]+)px/g,(_,n)=>n*${scale}+'px'));if(r.cssRules)walk(r.cssRules)}};walk(sheet.cssRules)}`});
 else await page.evaluate(k=>document.documentElement.style.fontSize=k*100+'%',scale);
 await wait(200);await $('.ring').click();await field.fill('What about Shanghai?');await page.keyboard.press('Enter');await wait(200);
 for(const muted of [false,true]){if(muted)await $('.mute').evaluate(e=>e.click());
  const bad=await page.evaluate(scope=>[...document.querySelectorAll(scope+'.call button')].filter(e=>e.checkVisibility()).filter(e=>{const r=e.getBoundingClientRect(),words=document.createRange();words.selectNodeContents(e);const box=document.querySelector(scope+'.box').getBoundingClientRect(),hit=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);return r.left<box.left||r.right>box.right+.5||r.bottom>innerHeight||r.width<44||r.height<44||!e.contains(hit)||!e.textContent.trim()}).map(e=>e.textContent),scope);
  const count=await $('.call button:visible').count();check('large text',`${size}${muted?' muted':''}: Interrupt, ${muted?'Unmute':'Mute'} and End can be used`,!bad.length&&count===3,bad.join()+' '+count)}
 await page.close()}

/* 7. Keyboard */
for(const [w,h] of [[390,844],[1366,768]]){const {page,$,field,wait,scope}=await open(w,h),active=()=>page.evaluate(()=>{const e=document.activeElement;return(e.className||e.tagName)+(e.closest('.map,.offer,.ports')?' in evidence':'')});
 for(const [link,control] of [['.turn .a .place','price'],['.turn.new .a .price','view-offer']]){await $(link).focus();await page.keyboard.press('Enter');await wait();const inside=await active();check('keyboard',`${w} ${control} has the focus`,inside.includes(control)&&inside.includes('in evidence'),inside);
  await page.keyboard.press('Escape');await wait();check('keyboard',`${w} Escape returns to the link`,await $(link).evaluate(e=>e===document.activeElement&&e.getAttribute('aria-expanded')==='false'),await active())}
 await $('.ring').click();await field.fill('What about Shanghai?');await page.keyboard.press('Enter');await wait(100);await $('.hush').focus();await page.keyboard.press('Enter');await wait(60);check('keyboard',w+' Interrupt gives the focus to Mute',(await active()).includes('mute'),await active());
 await field.fill('What about Shanghai?');await page.keyboard.press('Enter');await wait(100);await field.fill('typing');await $('.hush').click();await wait(60);check('keyboard',w+' focus stays in the text while the buyer types',(await active())==='TEXTAREA',await active());
 await page.close()}
/* 8. Speakers and emphasis */
for(const [w,h] of [[320,568],[390,844],[1366,768]]){const {page,scope,$,field,wait}=await open(w,h);await wait(100);
 const large=await page.evaluate(scope=>[...document.querySelectorAll(scope+'.turn .a, '+scope+'.turn .a *')].filter(e=>parseFloat(getComputedStyle(e).fontSize)>18).map(e=>e.textContent).join('|'),scope);
 check('speakers',w+' only the deadline is large',large==='Two hours to book Aurora.',large);
 await field.fill(LONG);await page.keyboard.press('Enter');await wait();
 const sides=await page.evaluate(scope=>[...document.querySelectorAll(scope+'.turn')].map(t=>{const box=e=>{const g=document.createRange();g.selectNodeContents(e);return g.getBoundingClientRect()},view=t.getBoundingClientRect(),q=t.querySelector('.q'),a=t.querySelector('.a'),s=getComputedStyle(q);return{gap:q.getBoundingClientRect().right-box(q).right,indent:q.getBoundingClientRect().left-view.left,share:q.getBoundingClientRect().width/view.width,right:view.right-q.getBoundingClientRect().right,reply:box(a).left-view.left,plain:s.backgroundColor==='rgba(0, 0, 0, 0)'&&s.textAlign!=='right'}}),scope);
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
for(const [name,g] of Object.entries(groups))console.log(`${VERSION} ${name}: ${g.pass} pass, ${g.fail} fail`);
await browser.close();
