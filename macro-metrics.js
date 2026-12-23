(() => {
  'use strict';
  const DAY=86400000, MIN=60000, HOUR=60*MIN, GENESIS=1230940800000;
  const $=id=>document.getElementById(id);
  const put=(id,v)=>{ $(id).textContent=v; };
  const finite=n=>Number.isFinite(n) && n>0;
  const fmt=(n,d=2)=>Number.isFinite(n)?n.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d}):'--';
  const signed=(n,d=3)=>Number.isFinite(n)?(n>0?'+':'')+fmt(n,d):'--';
  const day=t=>new Date(t).toISOString().slice(0,10);
  const clock=t=>new Date(t).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
  const utcToday=()=>Math.floor(Date.now()/DAY)*DAY;
  const base='btc-workbench-v6-macro';
  let days=30, btcBars=[], ahr=[], usdt=[];
  let btcAt=0, usdtAt=0, btcSource='snapshot', usdtSource='snapshot';
  let btcBusy=false, usdtBusy=false, btcAttempt=0, usdtAttempt=0, btcError=false, usdtError=false;
  const charts={};
  function readCache() {
    try { return JSON.parse(localStorage.getItem(base)||'null'); } catch { return null; }
  }
  function saveCache() {
    try { localStorage.setItem(base,JSON.stringify({btcBars,ahr,usdt,btcAt,usdtAt})); } catch {}
  }
  function validSeries(rows,fields) {
    return Array.isArray(rows) ? rows.filter(r=>r && finite(r.t) && r.t<=Date.now() && fields.every(k=>finite(r[k])))
      .sort((a,b)=>a.t-b.t) : [];
  }
  function dailyUsdt(rows) {
    const byDay=new Map();
    for (const row of validSeries(rows,['value'])) {
      const t=Math.floor(row.t/DAY)*DAY;
      byDay.set(t,{t,value:row.value});
    }
    return [...byDay.values()].sort((a,b)=>a.t-b.t).slice(-120);
  }
  function mergeBars(rows) {
    if (!Array.isArray(rows)) throw Error('Invalid BTC data');
    const incoming=rows.map(r=>({t:+r[0],price:+r[4]})).filter(r=>finite(r.t) && finite(r.price) && r.t<=Date.now());
    if (!incoming.length) throw Error('Empty BTC data');
    const map=new Map(btcBars.map(r=>[r.t,r.price]));
    incoming.forEach(r=>map.set(r.t,r.price));
    return [...map.entries()].sort((a,b)=>a[0]-b[0]).slice(-300).map(([t,price])=>({t,price}));
  }
  function calculateAhr(bars) {
    const result=[];
    for (let i=199;i<bars.length;i++) {
      const t=bars[i].t, window=bars.slice(i-199,i+1);
      if (t-window[0].t!==199*DAY || t<=GENESIS) continue;
      const mean=Math.exp(window.reduce((s,b)=>s+Math.log(b.price),0)/200);
      const fit=10**(5.84*Math.log10((t-GENESIS)/DAY)-17.01);
      const price=bars[i].price, value=price/mean*price/fit;
      if ([mean,fit,value].every(finite)) result.push({t,price,mean,fit,value});
    }
    return result.slice(-90);
  }
  async function getJson(url,timeout=60000) {
    const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),timeout);
    try {
      const response=await fetch(url,{signal:controller.signal,cache:'no-store'});
      if (!response.ok) throw Error('HTTP '+response.status);
      return await response.json();
    } finally { clearTimeout(timer); }
  }
  async function loadBtc(force=false) {
    const now=Date.now();
    if (btcBusy || now-btcAttempt<30000 || (!force && btcError && now-btcAttempt<5*MIN)
      || (!force && btcAt && now-btcAt<55000)) return;
    btcBusy=true; btcAttempt=now;
    try {
      const last=btcBars[btcBars.length-1], full=btcBars.length<289 || !last || last.t<utcToday()-DAY;
      const url='https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1d&limit='+(full?300:2);
      const rows=await getJson(url), merged=mergeBars(rows), result=calculateAhr(merged);
      if (result.length<90) throw Error('Incomplete BTC history');
      btcBars=merged; ahr=result; btcAt=Date.now(); btcSource='live'; btcError=false; saveCache();
    } catch { btcError=true; }
    finally { btcBusy=false; render(); }
  }
  async function loadUsdt(force=false) {
    const now=Date.now();
    if (usdtBusy || now-usdtAttempt<60000 || (!force && usdtError && now-usdtAttempt<15*MIN)
      || (!force && usdtSource!=='snapshot' && usdtAt && now-usdtAt<HOUR)) return;
    usdtBusy=true; usdtAttempt=now;
    try {
      const rows=await getJson('https://stablecoins.llama.fi/stablecoincharts/all?stablecoin=1',15000);
      if (!Array.isArray(rows)) throw Error('Invalid USDT data');
      const map=new Map();
      for (const row of rows) {
        const t=Number(row.date)*1000, value=Number(row.totalCirculatingUSD && row.totalCirculatingUSD.peggedUSD);
        if (finite(t) && t<=Date.now() && finite(value)) map.set(t,value);
      }
      const result=dailyUsdt([...map.entries()].map(([t,value])=>({t,value})));
      if (result.length<30) throw Error('Incomplete USDT history');
      if (usdt.length && result[result.length-1].t<usdt[usdt.length-1].t) throw Error('Older USDT history');
      usdt=result; usdtAt=Date.now(); usdtSource='live'; usdtError=false; saveCache();
    } catch { usdtError=true; }
    finally { usdtBusy=false; render(); }
  }
  function refresh(force=false) { loadBtc(force); loadUsdt(force); }
  function status(id,source,error,at,latest,busy,lag) {
    const stamp=at ? day(at).slice(5)+' '+clock(at) : '';
    let label=busy?'连接中':source==='snapshot'?'发布快照 '+stamp:source==='cache'?'本机缓存 '+stamp:'已更新 '+stamp;
    if (busy && latest) label='更新中 · 显示'+(source==='snapshot'?'快照':'缓存');
    if (error) label=latest?'连接失败 · '+(source==='snapshot'?'快照':'缓存'):'连接失败';
    else if (!busy && latest && Date.now()-latest>lag) label='数据滞后';
    else if (!latest && !busy) label='暂无数据';
    put(id,label);
    if (at) $(id).title='最近获取 '+new Date(at).toLocaleString();
  }
  function seriesChange(rows,daysBack) {
    const last=rows[rows.length-1];
    if (!last) return null;
    const target=Math.floor(last.t/DAY)-daysBack;
    const prior=rows.find(r=>Math.floor(r.t/DAY)===target);
    return prior ? {pct:(last.value/prior.value-1)*100,amount:last.value-prior.value} : null;
  }
  function changeLabel(id,rows,n) {
    const d=seriesChange(rows,n), node=$(id);
    node.textContent=d ? signed(d.pct,3)+'%' : '--';
    node.className=d ? (d.pct>0?'positive':d.pct<0?'negative':'') : '';
    node.title=d ? signed(d.amount/1e8,2)+' 亿美元' : '';
    put(id+'-amount',d?signed(d.amount/1e8,2)+' 亿美元':'--');
  }
  const ns='http://www.w3.org/2000/svg';
  function svgNode(tag,attrs={},content='') {
    const node=document.createElementNS(ns,tag);
    for (const [k,v] of Object.entries(attrs)) node.setAttribute(k,String(v));
    if (content) node.textContent=content;
    return node;
  }
  function readout(kind,row) {
    if (!row) return kind==='ahr'?'等待日线数据':'等待日度数据';
    return day(row.t)+' · '+(kind==='ahr'?'AHR999 '+fmt(row.value,3)+' · BTC '+fmt(row.price,2)+' USDT'
      :fmt(row.value/1e8,2)+' 亿美元');
  }
  function plot(kind,rows) {
    const svg=$(kind+'-svg'), host=$(kind+'-plot'), list=rows.slice(-days);
    const w=Math.max(230,host.clientWidth), h=160, left=kind==='ahr'?42:58, right=10, top=10, bottom=25;
    svg.setAttribute('viewBox','0 0 '+w+' '+h); svg.replaceChildren();
    put(kind+'-readout',readout(kind,list[list.length-1]));
    if (list.length<2) {
      svg.append(svgNode('text',{x:w/2,y:h/2,'text-anchor':'middle',fill:'#91a1b7','font-size':12},'暂无图表数据'));
      delete charts[kind]; return;
    }
    const vals=list.map(r=>r.value), lo0=Math.min(...vals), hi0=Math.max(...vals);
    const pad=(hi0-lo0)*0.1 || hi0*0.001 || 1, lo=Math.max(0,lo0-pad), hi=hi0+pad;
    const width=w-left-right, height=h-top-bottom;
    const x=i=>left+width*i/(list.length-1), y=v=>top+height*(hi-v)/(hi-lo);
    const color=kind==='ahr'?'#f3c575':'#68a9ff';
    const axis=v=>kind==='ahr'?fmt(v,2):fmt(v/1e8,1);
    for (let i=0;i<4;i++) {
      const yy=top+height*i/3, v=hi-(hi-lo)*i/3;
      svg.append(svgNode('line',{x1:left,y1:yy,x2:w-right,y2:yy,stroke:'#26354b','stroke-width':1}));
      svg.append(svgNode('text',{x:left-5,y:yy+3,fill:'#91a1b7','font-size':10,'text-anchor':'end'},axis(v)));
    }
    if (kind==='ahr') for (const v of [0.45,1.2]) if (v>lo && v<hi) {
      svg.append(svgNode('line',{x1:left,y1:y(v),x2:w-right,y2:y(v),stroke:'#91a1b7','stroke-dasharray':'4 4'}));
    }
    const points=list.map((r,i)=>x(i).toFixed(2)+','+y(r.value).toFixed(2)).join(' ');
    svg.append(svgNode('polygon',{points:left+','+(top+height)+' '+points+' '+(w-right)+','+(top+height),fill:color,opacity:0.09}));
    svg.append(svgNode('polyline',{points,fill:'none',stroke:color,'stroke-width':2,'stroke-linejoin':'round','stroke-linecap':'round'}));
    for (const i of [0,Math.floor((list.length-1)/2),list.length-1]) {
      svg.append(svgNode('text',{x:x(i),y:h-5,fill:'#91a1b7','font-size':10,
        'text-anchor':i===0?'start':i===list.length-1?'end':'middle'},day(list[i].t).slice(5)));
    }
    const guide=svgNode('line',{y1:top,y2:top+height,stroke:'#a5b4c9','stroke-dasharray':'3 3',visibility:'hidden'});
    const dot=svgNode('circle',{r:3.5,fill:color,stroke:'#0b1019','stroke-width':1,visibility:'hidden'});
    svg.append(guide,dot); charts[kind]={list,w,x,y,guide,dot};
  }
  function render() {
    const a=ahr[ahr.length-1], u=usdt[usdt.length-1];
    put('ahr-value',a?fmt(a.value,3):'--');
    put('ahr-mean',a?fmt(a.mean,2)+' USD':'--');
    put('ahr-fit',a?fmt(a.fit,2)+' USD':'--');
    put('ahr-zone',!a?'等待数据':a.value<0.45?'历史偏低区':a.value>1.2?'历史偏高区':'历史中间区');
    put('usdt-value',u?fmt(u.value/1e8,2):'--');
    changeLabel('usdt-day',usdt,1); changeLabel('usdt-week',usdt,7);
    status('ahr-status',btcSource,btcError,btcAt,a&&a.t,btcBusy,2*DAY);
    status('usdt-status',usdtSource,usdtError,usdtAt,u&&u.t,usdtBusy,3*DAY);
    plot('ahr',ahr); plot('usdt',usdt);
  }
  function bindPlot(kind) {
    const svg=$(kind+'-svg');
    const move=e=>{
      const c=charts[kind]; if (!c) return;
      const rect=svg.getBoundingClientRect(), px=(e.clientX-rect.left)*c.w/rect.width;
      const first=c.x(0), last=c.x(c.list.length-1), i=Math.max(0,Math.min(c.list.length-1,Math.round((px-first)/(last-first)*(c.list.length-1))));
      const xx=c.x(i), yy=c.y(c.list[i].value);
      c.guide.setAttribute('x1',xx); c.guide.setAttribute('x2',xx); c.guide.setAttribute('visibility','visible');
      c.dot.setAttribute('cx',xx); c.dot.setAttribute('cy',yy); c.dot.setAttribute('visibility','visible');
      put(kind+'-readout',readout(kind,c.list[i]));
    };
    svg.addEventListener('pointermove',move); svg.addEventListener('pointerdown',move);
    svg.addEventListener('pointerleave',e=>{
      if (e.pointerType==='touch') return;
      const c=charts[kind]; if (!c) return;
      c.guide.setAttribute('visibility','hidden'); c.dot.setAttribute('visibility','hidden');
      put(kind+'-readout',readout(kind,c.list[c.list.length-1]));
    });
  }
  const cached=readCache();
  if (cached) {
    btcBars=validSeries(cached.btcBars,['price']).slice(-300);
    ahr=validSeries(cached.ahr,['value','price','mean','fit']).slice(-90);
    usdt=dailyUsdt(cached.usdt);
    btcAt=finite(cached.btcAt)?cached.btcAt:0; usdtAt=finite(cached.usdtAt)?cached.usdtAt:0;
    btcSource=usdtSource='cache';
  }
  try {
    const seed=JSON.parse($('usdt-seed').textContent);
    const points=dailyUsdt(seed.points);
    if (points.length && (!usdt.length || points[points.length-1].t>usdt[usdt.length-1].t)) {
      usdt=points; usdtAt=Number(seed.observedAt)||0; usdtSource='snapshot';
    }
  } catch {}
  for (const kind of ['ahr','usdt']) bindPlot(kind);
  $('macro-frames').querySelectorAll('button').forEach(button=>button.onclick=()=>{
    days=Number(button.dataset.days)===90?90:30;
    $('macro-frames').querySelectorAll('button').forEach(b=>{
      const selected=b===button; b.classList.toggle('selected',selected); b.setAttribute('aria-pressed',String(selected));
    });
    plot('ahr',ahr); plot('usdt',usdt);
  });
  if ('ResizeObserver' in window) {
    const observer=new ResizeObserver(()=>{plot('ahr',ahr);plot('usdt',usdt);});
    observer.observe($('ahr-plot')); observer.observe($('usdt-plot'));
  } else window.addEventListener('resize',()=>{plot('ahr',ahr);plot('usdt',usdt);});
  render();
  if (!ahr.length || !usdt.length) {
    getJson('./macro-snapshot.json?v=7').then(snapshot=>{
      if (!ahr.length) { ahr=validSeries(snapshot.ahr,['value','price','mean','fit']).slice(-90); btcAt=Number(snapshot.btcObservedAt)||0; btcSource='snapshot'; }
      if (!usdt.length) { usdt=dailyUsdt(snapshot.usdt); usdtAt=Number(snapshot.usdtObservedAt)||0; usdtSource='snapshot'; }
      render();
    }).catch(()=>{});
  }
  window.addEventListener('workbench:refresh',()=>refresh());
  $('refresh').addEventListener('click',()=>refresh(true));
  document.addEventListener('visibilitychange',()=>{if (!document.hidden) refresh();});
  setInterval(()=>refresh(),5*MIN);
  refresh();
})();
