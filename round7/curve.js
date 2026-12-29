 function drawPage(){
  /* Sample curve the buyer already has open. The Vela update never changes the selection. */
  const page=$('.page');page.classList.add('fwd');page.tabIndex=0;
  const saved=page.scrollTop,left=page.querySelector('.x-scroll')?.scrollLeft||0;
  const w=Math.round(page.clientWidth-2*Math.min(52,Math.max(22,page.clientWidth*.042)));
  const width=Math.max(262,Math.min(1356,w)),scale=textSize()/16;
  const height=Math.round(Math.max(205,170*scale,Math.min(430,page.clientHeight*.295)));
  // Same sample periods and order book as the embedded platform chart.
  const tick=new Date(),m=tick.getUTCMonth(),yyyy=tick.getUTCFullYear();
  const periods=['Spot'],q=Math.floor(m/3);
  for(let k=m;k<3*(q+1);k++){
    periods.push(new Intl.DateTimeFormat('en',{month:'short',timeZone:'UTC'}).format(new Date(Date.UTC(yyyy,k,1)))+' '+String(yyyy).slice(-2))
  }
  for(let j=q+1;periods.length<12;j++)periods.push('Q'+(1+j%4)+' '+String(yyyy+Math.floor(j/4)).slice(-2))
  const mid=[904,906,908.25,907.25,910.5,914.75,913,918.75,921,920.75,926,928]
  const side=i=>i?1.5+i*.25:1.25,bid=mid.map((v,i)=>v-side(i)),ask=mid.map((v,i)=>v+side(i)),spread=mid.map((_,i)=>side(i)*2);
  const a=47*scale,b=31*scale,y0=17*scale,y1=height-42*scale;
  const y=p=>y1-(p-900)*(y1-y0)/35,x=i=>a+(width-a-b)*i/(periods.length-1);
  const n=width/scale<500?[0,1,2]:[0,1,2,3,4];
  const skip=width/scale>811?1:width/scale>438?2:width/scale>236?4:12;
  const steps=width/scale>610?[900,905,910,915,920,925,930,935]:[900,910,920,930];
  const line='M'+mid.map((p,i)=>x(i).toFixed(2)+' '+y(p).toFixed(2)).join('L');
  page.innerHTML=`<section class="curve" aria-label="Selected market, illustrative data">
   <div class="sectioncap"><h2>Forward Curve</h2><small>Sample market · 14:00 SGT</small></div>
   <div class="quote-row"><div class="product">Bio Methanol<span>Singapore · Spot</span></div>
   <dl><div><dt>Best bid</dt><dd>$902.75</dd><dd>400 MT</dd></div><div><dt>Best ask</dt><dd>$905.25</dd><dd>250.5 MT</dd></div><div><dt>Midpoint</dt><dd>$904.00</dd><dd>Spread $2.50</dd></div></dl></div>
   <div class="plot-title"><span>Midpoint</span><span>Bid–ask range</span><span>USD/MT</span></div>
   <svg class="plot" width="100%" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Illustrative midpoints from $904 per MT for spot to $928 for ${periods.at(-1)}.">
    ${steps.map(p=>`<path d="M${a-9} ${y(p)}H${width-b+10}" stroke="#e1e7ed"/><text x="2" y="${y(p)+4}">${p}</text>`).join('')}
    <path d="M${a} ${y(mid[0])}V${y1+4}" stroke="#047857" stroke-width="1.2" stroke-dasharray="3,4"/>
    ${bid.map((b,i)=>`<path d="M${x(i)} ${y(b)}V${y(ask[i])}" stroke="#a0b4c6" stroke-width="5" stroke-linecap="round"/>`).join('')}
    <path d="${line}" fill="none" stroke="#0b6aa8" stroke-width="2.3" stroke-linejoin="round"/>
    ${mid.map((q,i)=>`${i?'':`<circle cx="${a}" cy="${y(q)}" r="12" fill="#047857" opacity=".15"/>`}<circle cx="${x(i)}" cy="${y(q)}" r="${i?4.5:6.2}" stroke="white" stroke-width="2" fill="${i?'#0b6aa8':'#047857'}"/>${i%skip?'':`<text x="${x(i)}" text-anchor="middle" y="${y1+29*scale}" class="${i?'':'sel'}">${periods[i]}</text>`}`).join('')}
   </svg>
   <h3>Singapore · Bio Methanol</h3>
   <div class="x-scroll" tabindex="0" role="region" aria-label="Price table"><table aria-label="Illustrative prices in USD per metric tonne"><thead><tr><th scope="col">USD/MT</th>${n.map(i=>`<th scope="col" class="${i?'':'spot'}">${periods[i]}</th>`).join('')}</tr></thead>
   <tbody>${[['Bid',bid],['Ask',ask],['Midpoint',mid],['Spread',spread]].map(([label,values])=>`<tr><th scope="row">${label}</th>${n.map(i=>`<td class="${i?'':'spot'}">${values[i].toFixed(2)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
  </section>`;
  page.scrollTop=saved;page.querySelector('.x-scroll').scrollLeft=left
 }
