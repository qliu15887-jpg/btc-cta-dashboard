(() => {
  'use strict';
  const MIN = 60000, FIVE = 5 * MIN, HOUR = 60 * MIN, DAY = 24 * HOUR;
  const $ = id => document.getElementById(id);
  const finite = Number.isFinite;
  const fmt = (n, d = 2) => finite(n) ? n.toLocaleString('en-US', { minimumFractionDigits:d, maximumFractionDigits:d }) : '--';
  const signed = (n, d = 2) => finite(n) ? (n > 0 ? '+' : '') + fmt(n, d) : '--';
  const percent = n => signed(n, 2) + (finite(n) ? '%' : '');
  const time = t => new Date(t).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' });
  const dateTime = t => new Date(t).toLocaleString([], { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit' });
  const text = (id, value) => { $(id).textContent = value; };
  const tone = (id, n) => { $(id).classList.remove('positive','negative','warning'); if (finite(n) && n !== 0) $(id).classList.add(n > 0 ? 'positive' : 'negative'); };
  const sum = (a, f) => a.reduce((v, x) => v + f(x), 0);
  const change = (a, b) => finite(a) && finite(b) && b > 0 ? (a / b - 1) * 100 : NaN;
  const defaults = { support:null, resistance:null, touch:0.15, oi5:0.30, oi15:0.60, funding:0.03, depth:35, liq:250000, rate:MIN };
  function readStore(key, fallback) {
    try { const raw = localStorage.getItem('btc-workbench-v4-' + key); return raw ? JSON.parse(raw) : fallback; }
    catch { return fallback; }
  }
  function saveStore(key, value) {
    try { localStorage.setItem('btc-workbench-v4-' + key, JSON.stringify(value)); } catch { /* Storage may be unavailable. */ }
  }
  let settings = { ...defaults, ...readStore('settings', {}) };
  if (![MIN, 5 * MIN].includes(settings.rate)) settings.rate = MIN;
  let frame = '15m', oiFrame = '1h';
  const state = {
    bars5:[], bars1:[], bars4:[], tradeBars:[], oi:[], funding:[], premium:null,
    ok:{}, errors:{}, busy:false, backoff:0, analysis:null
  };
  const tradeSides=['long','short'];
  let tradePlans=loadTradePlans(), tradeRefreshPending=false, editingTrade=null;
  const api = 'https://fapi.binance.com';
  async function request(path) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 18000);
    try {
      const response = await fetch(api + path, { cache:'no-store', signal:controller.signal });
      if (response.status === 429 || response.status === 418) {
        state.backoff = Math.max(state.backoff, Date.now() + 180000);
      }
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return await response.json();
    } finally { clearTimeout(timer); }
  }
  function parseBars(rows) {
    if (!Array.isArray(rows) || rows.length < 2) throw new Error('K 线不足');
    const bars = rows.map(r => ({
      t:+r[0], o:+r[1], h:+r[2], l:+r[3], c:+r[4], v:+r[5], q:+r[7], buy:+r[9],
      delta:2 * (+r[9]) - (+r[5])
    })).filter(b => [b.t,b.o,b.h,b.l,b.c,b.v,b.q,b.buy].every(finite) && b.c > 0 && b.v >= 0 && b.buy >= 0 && b.buy <= b.v + 0.000001);
    if (bars.length < 2) throw new Error('K 线无效');
    return bars.sort((a,b) => a.t - b.t);
  }
  function parseOi(rows) {
    if (!Array.isArray(rows)) throw new Error('OI 无效');
    const points = rows.map(r => ({ t:+r.timestamp, v:+r.sumOpenInterest }))
      .filter(p => finite(p.t) && finite(p.v) && p.v > 0).sort((a,b) => a.t - b.t);
    if (points.length < 2) throw new Error('OI 不足');
    return points;
  }
  function parseFunding(rows) {
    if (!Array.isArray(rows) || !rows.length) throw new Error('费率无效');
    return rows.map(r => ({ t:+r.fundingTime, v:+r.fundingRate }))
      .filter(r => finite(r.t) && finite(r.v)).sort((a,b) => a.t - b.t);
  }
  async function refresh() {
    if (state.busy) return;
    if (Date.now() < state.backoff) { updateFeed(); return; }
    state.busy = true; $('refresh').disabled = true; updateFeed();
    const jobs = [
      ['bars5','/fapi/v1/klines?symbol=BTCUSDT&interval=5m&limit=600',parseBars],
      ['bars1','/fapi/v1/klines?symbol=BTCUSDT&interval=1h&limit=100',parseBars],
      ['bars4','/fapi/v1/klines?symbol=BTCUSDT&interval=4h&limit=160',parseBars],
      ['oi','/futures/data/openInterestHist?symbol=BTCUSDT&period=5m&limit=289',parseOi],
      ['funding','/fapi/v1/fundingRate?symbol=BTCUSDT&limit=24',parseFunding],
      ['premium','/fapi/v1/premiumIndex?symbol=BTCUSDT',r => {
        if (!finite(+r.lastFundingRate) || !finite(+r.nextFundingTime)) throw new Error('费率无效');
        return { rate:+r.lastFundingRate, next:+r.nextFundingTime };
      }]
    ];
    if (tradeSides.some(side=>tradeActive(tradePlans[side])))
      jobs.push(['tradeBars','/fapi/v1/klines?symbol=BTCUSDT&interval=1m&limit=90',parseBars]);
    else delete state.errors.tradeBars;
    await Promise.all(jobs.map(async ([key,path,parse]) => {
      try { state[key] = parse(await request(path)); state.ok[key] = Date.now(); delete state.errors[key]; }
      catch (e) { state.errors[key] = e.message || '网络错误'; }
    }));
    state.busy = false; $('refresh').disabled = false;
    if (jobs.some(job=>job[0]==='tradeBars') && !state.errors.tradeBars) processTradePlans();
    render(); evaluateAlerts();
    window.dispatchEvent(new Event('workbench:refresh'));
    if (tradeRefreshPending) { tradeRefreshPending=false; refresh(); }
  }
  const isFresh = key => !!state.ok[key] && !state.errors[key] && Date.now() - state.ok[key] < Math.max(settings.rate * 2 + MIN, 4 * MIN);
  function closed(bars, interval) { return bars.filter(b => b.t + interval <= Date.now() - 1000); }
  function recentData() {
    const five = closed(state.bars5, FIVE), hour = closed(state.bars1, HOUR), four = closed(state.bars4, 4 * HOUR);
    return { five, hour, four };
  }
  function ema(values, n) {
    if (!values.length) return [];
    const k = 2 / (n + 1), out = [values[0]];
    for (let i=1;i<values.length;i++) out.push(values[i] * k + out[i-1] * (1-k));
    return out;
  }
  function rsi(values, n = 14) {
    const out = Array(values.length).fill(NaN);
    if (values.length <= n) return out;
    let up=0, down=0;
    for (let i=1;i<=n;i++) { const d=values[i]-values[i-1]; up+=Math.max(d,0); down+=Math.max(-d,0); }
    up/=n; down/=n;
    const calc = () => down === 0 ? (up === 0 ? 50 : 100) : 100 - 100 / (1 + up / down);
    out[n] = calc();
    for (let i=n+1;i<values.length;i++) {
      const d=values[i]-values[i-1];
      up=(up*(n-1)+Math.max(d,0))/n; down=(down*(n-1)+Math.max(-d,0))/n; out[i]=calc();
    }
    return out;
  }
  function kdj(bars, n=9) {
    let k=50, d=50; const out=[];
    for (let i=0;i<bars.length;i++) {
      const part=bars.slice(Math.max(0,i-n+1),i+1), hi=Math.max(...part.map(b=>b.h)), lo=Math.min(...part.map(b=>b.l));
      const r=hi===lo ? 50 : (bars[i].c-lo)/(hi-lo)*100;
      k=(2*k+r)/3; d=(2*d+k)/3; out.push({ k, d, j:3*k-2*d });
    }
    return out;
  }
  function pivots(bars, field) {
    const out=[];
    for (let i=2;i<bars.length-2;i++) {
      const v=bars[i][field], near=[bars[i-2][field],bars[i-1][field],bars[i+1][field],bars[i+2][field]];
      if (near.every(x => field === 'h' ? v > x : v < x)) out.push({ i, v });
    }
    return out;
  }
  function slowState(bars) {
    if (bars.length < 55) return null;
    const c=bars.map(b=>b.c), e20=ema(c,20), e50=ema(c,50), e12=ema(c,12), e26=ema(c,26);
    const macd=e12.map((v,i)=>v-e26[i]), sig=ema(macd,9), rs=rsi(c), kd=kdj(bars), i=c.length-1;
    const dir=e20[i]>e50[i] && c[i]>e50[i] ? 1 : e20[i]<e50[i] && c[i]<e50[i] ? -1 : 0;
    const start=Math.max(0,bars.length-45), part=bars.slice(start), highs=pivots(part,'h'), lows=pivots(part,'l');
    const divergence = (p, high) => {
      if (p.length<2) return false;
      const a=p[p.length-2], b=p[p.length-1], ra=rs[start+a.i], rb=rs[start+b.i];
      return finite(ra) && finite(rb) && (high ? b.v>a.v && rb<ra : b.v<a.v && rb>ra);
    };
    const div=divergence(highs,true) ? '价格创新高、RSI 未创新高' : divergence(lows,false) ? '价格创新低、RSI 未创新低' : '';
    return { dir, e20:e20[i], e50:e50[i], hist:macd[i]-sig[i], rsi:rs[i], kdj:kd[i], div };
  }
  function levels(hour) {
    if (hour.length < 26) return null;
    const history=hour.slice(-25,-1), reference=hour[hour.length-2].c;
    const hi=Math.max(...history.map(b=>b.h)), lo=Math.min(...history.map(b=>b.l));
    const lows=pivots(history,'l').map(p=>p.v).filter(v=>v<reference);
    const highs=pivots(history,'h').map(p=>p.v).filter(v=>v>reference);
    return {
      support:finite(settings.support) && settings.support>0 ? settings.support : (lows.length ? Math.max(...lows) : lo),
      resistance:finite(settings.resistance) && settings.resistance>0 ? settings.resistance : (highs.length ? Math.min(...highs) : hi),
      high:hi, low:lo
    };
  }
  function oiAt(t) {
    for (let i=state.oi.length-1;i>=0;i--) {
      const p=state.oi[i];
      if (p.t<=t) return t-p.t<=FIVE ? p : null;
    }
    return null;
  }
  function oiChange(minutes) {
    const last=state.oi[state.oi.length-1];
    if (!last || Date.now()-last.t>12*MIN) return NaN;
    const base=oiAt(last.t-minutes*MIN);
    return base ? change(last.v,base.v) : NaN;
  }
  function cvdStats(bars) {
    if (bars.length<16) return null;
    const last=bars[bars.length-1], prev=bars[bars.length-2], a=bars.slice(-3), b=bars.slice(-6,-3);
    const slope=part => { const vol=sum(part,x=>x.v); return vol ? sum(part,x=>x.delta)/vol : 0; };
    const now=slope(a), before=slope(b), priceChange=change(last.c,bars[bars.length-4].c);
    const divergence = priceChange>=0.15 && now<=-0.05 ? '价格上涨、主动成交差走弱'
      : priceChange<=-0.15 && now>=0.05 ? '价格下跌、主动成交差走强' : '';
    let cumulative=0; const path=[0];
    for (const x of bars.slice(-12)) { cumulative+=x.delta; path.push(cumulative); }
    const brokeLow=path[path.length-1]<Math.min(...path.slice(0,-1));
    const slopeLabel=before<-0.05 && Math.abs(now)<0.035 ? '卖压趋平'
      : now < -0.05 ? '主动卖压占优' : now > 0.05 ? '主动买盘占优' : '主动成交趋于平衡';
    return { now, before, priceChange, divergence, brokeLow, slopeLabel, last, prev, hourDelta:sum(bars.slice(-12),x=>x.delta) };
  }
  function analyze() {
    const {five,hour,four}=recentData();
    const slow=slowState(four), level=levels(hour), cvd=cvdStats(five);
    const oi5=oiChange(5), oi15=oiChange(15), oi60=oiChange(60);
    const last=five[five.length-1], prior=five[five.length-13];
    const price60=last && prior ? change(last.c,prior.c) : NaN;
    const highPosition=level && last && level.high>level.low && (last.c-level.low)/(level.high-level.low)>=0.7;
    let position='数据不足', explanation='等待 1h 价格、持仓与主动成交数据。';
    if (cvd && finite(oi60) && finite(price60)) {
      const rising=oi60>0.05, falling=oi60< -0.05, buy=cvd.hourDelta>0, sell=cvd.hourDelta<0;
      if (rising && buy) {
        position='疑似新多主动入场';
        explanation='1h 持仓增加且主动买量占优，偏多确认线索。新增合约同时有多空双方。';
      } else if (rising && sell) {
        position='疑似新空主动入场';
        explanation='1h 持仓增加且主动卖量占优，偏空确认线索。需结合价格结构。';
      } else if (falling && sell && price60>=-0.15) {
        position=highPosition ? '高位减仓去杠杆风险' : '减仓 · 卖压被承接';
        explanation='主动卖盘占优、持仓下降，价格暂未明显下跌。警惕去杠杆或获利了结，不追多，等待承接位破位。';
      } else if (falling && buy) {
        position='可能空头回补';
        explanation='持仓下降而主动买盘占优，可能包含回补，上涨持续性待结构确认。';
      } else if (falling && sell) {
        position='减仓 · 主动卖盘偏强';
        explanation='持仓下降且主动卖量占优，可能包含平仓，需观察支撑是否跌破。';
      } else {
        position='持仓与成交分歧';
        explanation='持仓变化有限或主动成交不明，等待价格结构和成交重新确认。';
      }
    }
    const ready=['bars5','bars1','bars4','oi'].every(isFresh) && !!slow && !!level && !!cvd && finite(oi15) && finite(oi60)
      && Date.now()-last.t<12*MIN && Date.now()-hour[hour.length-1].t<3*HOUR
      && Date.now()-four[four.length-1].t<12*HOUR;
    let plan=null;
    if (ready && level.support<level.resistance) {
      const s=level.support, r=level.resistance, tol=settings.touch/100, recent=five.slice(-6), end=recent[recent.length-1], prev=recent[recent.length-2];
      const recent3=recent.slice(-3), buy=cvd.now>0.05 && cvd.before<=0.05, sell=cvd.now< -0.05, added=oi15>0 && oi60>=0;
      const hold=recent3.some(b=>b.l<=s*(1+tol) && b.l>=s*(1-2*tol)) && end.c>s && end.c>prev.c;
      const retest=recent.slice(0,-1).some(b=>b.c>r) && end.l<=r*(1+tol) && end.l>=r*(1-2*tol) && end.c>r;
      const reject=recent3.some(b=>b.h>=r*(1-tol) && b.h<=r*(1+2*tol)) && end.c<r && end.c<prev.c;
      const averageVol=sum(five.slice(-13,-1),b=>b.v)/12;
      const breakdown=end.c<s && prev.c>=s && end.v>=averageVol*1.1;
      if (slow.dir>=0 && added && buy && (hold || retest)) plan={ side:1, trigger:hold ? '支撑企稳' : '突破回踩', entry:end.c, edge:s };
      else if (slow.dir<=0 && added && sell && (reject || breakdown)) plan={ side:-1, trigger:reject ? '阻力滞涨' : '放量跌破', entry:end.c, edge:r };
      if (plan) {
        const hr=hour.slice(-15), atr=sum(hr,(b)=>b.h-b.l)/hr.length;
        const edge=plan.side>0 ? (plan.trigger==='突破回踩' ? r : s) : (plan.trigger==='放量跌破' ? s : r);
        const local=plan.side>0 ? Math.min(edge,...recent3.map(b=>b.l)) : Math.max(edge,...recent3.map(b=>b.h));
        plan.stop=local-plan.side*atr*0.5;
        plan.risk=plan.side*(plan.entry-plan.stop);
        if (!(plan.risk>0)) plan=null;
        else plan.target=plan.entry+plan.side*2*plan.risk;
      }
    }
    return { slow, level, cvd, oi5, oi15, oi60, price60, position, explanation, ready, plan, five, hour, four };
  }
  function aggregate(bars, period) {
    const groups=[];
    for (const b of bars) {
      const t=Math.floor(b.t/period)*period, last=groups[groups.length-1];
      if (!last || last.t!==t) groups.push({ ...b,t });
      else {
        last.h=Math.max(last.h,b.h); last.l=Math.min(last.l,b.l); last.c=b.c;
        last.v+=b.v; last.q+=b.q; last.buy+=b.buy; last.delta+=b.delta;
      }
    }
    return groups;
  }
  function vwapBars(bars) {
    let day=-1, volume=0, quote=0;
    return bars.map(b => {
      const d=Math.floor(b.t/DAY);
      if (day!==d) { day=d; volume=0; quote=0; }
      volume+=b.v; quote+=b.q;
      return { ...b, vwap:volume>0 ? quote/volume : NaN, day:d };
    });
  }
  function priceSeries() {
    const bars=frame==='5m' ? state.bars5 : frame==='15m' ? aggregate(state.bars5,15*MIN)
      : frame==='1h' ? state.bars1 : state.bars4;
    const count=frame==='5m' ? 120 : frame==='15m' ? 96 : frame==='1h' ? 72 : 60;
    return vwapBars(bars).slice(-count);
  }
  function oiSeries() {
    const step=oiFrame==='1h' ? HOUR : 15*MIN, count=oiFrame==='1h' ? 25 : 97;
    const prices=new Map(closed(state.bars5,FIVE).map(b=>[b.t+FIVE,b.c]));
    return state.oi.filter(p=>p.t%step===0 && prices.has(p.t)).slice(-count)
      .map(p=>({ t:p.t, oi:p.v, price:prices.get(p.t) }));
  }
  function cvdSeries(bars) {
    let cumulative=0;
    return bars.slice(-144).map(b=>({ t:b.t, delta:b.delta, cumulative:(cumulative+=b.delta), close:b.c }));
  }
  const colors={ grid:'#26354b', text:'#8c9cb3', blue:'#68a9ff', purple:'#bb92ff', gold:'#f3c575', teal:'#51d5b3', red:'#ff7587' };
  function bounds(values, pad=0.07) {
    const a=values.filter(finite);
    if (!a.length) return [0,1];
    let lo=Math.min(...a), hi=Math.max(...a);
    const margin=(hi-lo)*pad || Math.max(Math.abs(hi)*0.001,0.01);
    return [lo-margin,hi+margin];
  }
  function compact(n) {
    if (!finite(n)) return '--';
    const a=Math.abs(n);
    return a>=1e6 ? fmt(n/1e6,1)+'m' : a>=1e3 ? fmt(n/1e3,1)+'k' : fmt(n,a<10 ? 1 : 0);
  }
  function plotArea(w,h,dual=false) {
    const side=w<440 ? 49 : 61, l=dual ? side : 10, r=side, top=13, bottom=27;
    return { l,r,top,bottom,w:Math.max(1,w-l-r),h:Math.max(1,h-top-bottom) };
  }
  const xAt = (p,i,n) => p.l+(i+0.5)*p.w/Math.max(1,n);
  const yAt = (p,range,v) => p.top+(range[1]-v)/(range[1]-range[0])*p.h;
  function grid(ctx,p,left,right,items,axisLeft=compact,axisRight=compact) {
    ctx.font='10px system-ui'; ctx.lineWidth=1; ctx.strokeStyle=colors.grid; ctx.fillStyle=colors.text;
    const rightEdge=p.l+p.w;
    for (let i=0;i<=4;i++) {
      const y=p.top+p.h*i/4;
      ctx.beginPath(); ctx.moveTo(p.l,y); ctx.lineTo(rightEdge,y); ctx.stroke();
      if (left) { ctx.textAlign='right'; ctx.fillStyle=colors.purple; ctx.fillText(axisLeft(left[1]-(left[1]-left[0])*i/4),p.l-4,y+3); }
      if (right) { ctx.textAlign='left'; ctx.fillStyle=colors.text; ctx.fillText(axisRight(right[1]-(right[1]-right[0])*i/4),rightEdge+4,y+3); }
    }
    const ticks=p.w<340 ? 3 : 5;
    for (let i=0;i<ticks;i++) {
      const idx=Math.round((items.length-1)*i/(ticks-1)), x=xAt(p,idx,items.length);
      ctx.fillStyle=colors.text; ctx.textAlign=i===0?'left':i===ticks-1?'right':'center';
      ctx.fillText(dateTime(items[idx].t),x,p.top+p.h+18);
    }
  }
  function line(ctx,p,range,items,get,color,breakAt=()=>false) {
    ctx.strokeStyle=color; ctx.lineWidth=1.8; ctx.beginPath(); let started=false;
    items.forEach((v,i)=>{
      const n=get(v);
      if (!finite(n)) { started=false; return; }
      const x=xAt(p,i,items.length), y=yAt(p,range,n);
      if (!started || (i && breakAt(v,items[i-1]))) ctx.moveTo(x,y); else ctx.lineTo(x,y);
      started=true;
    });
    ctx.stroke();
  }
  function horizontal(ctx,p,range,v,color,label) {
    if (!finite(v) || v<range[0] || v>range[1]) return;
    const y=yAt(p,range,v);
    ctx.save(); ctx.strokeStyle=color; ctx.fillStyle=color; ctx.setLineDash([5,4]);
    ctx.beginPath(); ctx.moveTo(p.l,y); ctx.lineTo(p.l+p.w,y); ctx.stroke(); ctx.setLineDash([]);
    ctx.font='10px system-ui'; ctx.textAlign='left'; ctx.fillText(label,p.l+4,Math.max(p.top+10,y-4)); ctx.restore();
  }
  function cross(ctx,p,idx,n) {
    if (idx<0 || idx>=n) return;
    const x=xAt(p,idx,n);
    ctx.save(); ctx.strokeStyle='#a5b4c9'; ctx.setLineDash([3,3]); ctx.beginPath();
    ctx.moveTo(x,p.top); ctx.lineTo(x,p.top+p.h); ctx.stroke(); ctx.restore();
  }
  function empty(ctx,w,h) {
    ctx.fillStyle=colors.text; ctx.font='12px system-ui'; ctx.textAlign='center';
    ctx.fillText('等待可用行情数据',w/2,h/2);
  }
  function drawPrice(ctx,w,h,a,idx) {
    const p=plotArea(w,h), vals=a.flatMap(b=>[b.h,b.l,b.vwap]);
    let range=bounds(vals,0.09);
    const lv=state.analysis && state.analysis.level;
    if (lv) {
      const span=range[1]-range[0];
      for (const v of [lv.support,lv.resistance,lv.high,lv.low]) {
        if (v>range[0]-span*0.25 && v<range[1]+span*0.25) range=[Math.min(range[0],v),Math.max(range[1],v)];
      }
    }
    grid(ctx,p,null,range,a,compact,n=>fmt(n,0));
    const zones=observedZones();
    for (const z of zones.slice(0,2)) {
      if (z.price<range[0] || z.price>range[1]) continue;
      const y=yAt(p,range,z.price), height=Math.max(2,Math.abs(yAt(p,range,z.price+100)-y));
      ctx.fillStyle='#f3c57518'; ctx.fillRect(p.l,y-height,p.w,height);
    }
    const body=Math.max(1,Math.min(11,p.w/a.length*0.65));
    a.forEach((b,i)=>{
      const x=xAt(p,i,a.length), color=b.c>=b.o?colors.teal:colors.red;
      ctx.strokeStyle=color; ctx.fillStyle=color; ctx.lineWidth=1;
      ctx.beginPath(); ctx.moveTo(x,yAt(p,range,b.h)); ctx.lineTo(x,yAt(p,range,b.l)); ctx.stroke();
      const y=Math.min(yAt(p,range,b.o),yAt(p,range,b.c)), bh=Math.max(1,Math.abs(yAt(p,range,b.o)-yAt(p,range,b.c)));
      ctx.fillRect(x-body/2,y,body,bh);
    });
    line(ctx,p,range,a,b=>b.vwap,colors.gold,(b,prev)=>b.day!==prev.day);
    if (lv) {
      horizontal(ctx,p,range,lv.high,'#73849a','前高');
      horizontal(ctx,p,range,lv.low,'#73849a','前低');
      horizontal(ctx,p,range,lv.support,colors.teal,'支撑');
      horizontal(ctx,p,range,lv.resistance,colors.red,'阻力');
    }
    cross(ctx,p,idx,a.length);
  }
  function drawOi(ctx,w,h,a,idx) {
    const p=plotArea(w,h,true), oi=bounds(a.map(x=>x.oi)), price=bounds(a.map(x=>x.price));
    grid(ctx,p,oi,price,a,compact,n=>fmt(n,0));
    line(ctx,p,oi,a,x=>x.oi,colors.purple); line(ctx,p,price,a,x=>x.price,colors.blue); cross(ctx,p,idx,a.length);
  }
  function drawCvd(ctx,w,h,a,idx) {
    const p=plotArea(w,h,true), limit=Math.max(1,...a.map(x=>Math.abs(x.delta)));
    const delta=[-limit*1.12,limit*1.12], cum=bounds([0,...a.map(x=>x.cumulative)]);
    grid(ctx,p,delta,cum,a,compact,compact);
    const zero=yAt(p,delta,0), bw=Math.max(1,p.w/a.length*0.72);
    a.forEach((b,i)=>{
      const y=yAt(p,delta,b.delta);
      ctx.fillStyle=b.delta>=0?colors.teal:colors.red;
      ctx.fillRect(xAt(p,i,a.length)-bw/2,Math.min(y,zero),bw,Math.max(1,Math.abs(y-zero)));
    });
    line(ctx,p,cum,a,b=>b.cumulative,colors.gold); cross(ctx,p,idx,a.length);
  }
  function drawMicro(ctx,w,h,a,idx) {
    const p=plotArea(w,h), limit=Math.max(1,...a.map(x=>Math.abs(x.ofi || 0)));
    const range=[-limit*1.1,limit*1.1]; grid(ctx,p,null,range,a,compact,compact);
    const zero=yAt(p,range,0), bw=Math.max(1,p.w/a.length*0.67);
    a.forEach((b,i)=>{
      if (!finite(b.ofi)) return;
      const y=yAt(p,range,b.ofi); ctx.fillStyle=b.ofi>=0?colors.teal:colors.red;
      ctx.fillRect(xAt(p,i,a.length)-bw/2,Math.min(y,zero),bw,Math.max(1,Math.abs(y-zero)));
    });
    cross(ctx,p,idx,a.length);
  }
  const chartDefs={
    price:{ draw:drawPrice, dual:false, info:b=>dateTime(b.t)+'\n收盘 '+fmt(b.c,1)+'\nVWAP '+fmt(b.vwap,1) },
    oi:{ draw:drawOi, dual:true, info:b=>dateTime(b.t)+'\nOI '+fmt(b.oi,1)+' BTC\n价格 '+fmt(b.price,1) },
    cvd:{ draw:drawCvd, dual:true, info:b=>dateTime(b.t)+'\n净差 '+signed(b.delta,1)+' BTC\n累计 '+signed(b.cumulative,1)+' BTC' },
    micro:{ draw:drawMicro, dual:false, info:b=>dateTime(b.t)+'\nOFI '+signed(b.ofi,2)+' BTC' }
  };
  const chartState={};
  function paint(name) {
    const c=chartState[name], def=chartDefs[name], canvas=c.canvas, rect=canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr=Math.min(window.devicePixelRatio || 1,2), w=rect.width, h=rect.height;
    canvas.width=Math.round(w*dpr); canvas.height=Math.round(h*dpr);
    const ctx=canvas.getContext('2d'); ctx.scale(dpr,dpr);
    if (c.items.length<2) { empty(ctx,w,h); return; }
    def.draw(ctx,w,h,c.items,c.index);
  }
  function initCharts() {
    for (const name of Object.keys(chartDefs)) {
      const canvas=$(name+'-chart'), tip=$(name+'-tip');
      const c=chartState[name]={ canvas,tip,items:[],index:-1 };
      const move=e=>{
        if (c.items.length<2) return;
        const rect=canvas.getBoundingClientRect(), p=plotArea(rect.width,rect.height,chartDefs[name].dual);
        const x=e.clientX-rect.left, y=e.clientY-rect.top;
        const i=Math.max(0,Math.min(c.items.length-1,Math.floor((x-p.l)/p.w*c.items.length)));
        if (i!==c.index) { c.index=i; paint(name); }
        tip.textContent=chartDefs[name].info(c.items[i]); tip.style.display='block';
        tip.style.left=Math.max(2,Math.min(rect.width-tip.offsetWidth-2,x+10))+'px';
        tip.style.top=Math.max(2,Math.min(rect.height-tip.offsetHeight-2,y-25))+'px';
      };
      const leave=()=>{ if (c.index!==-1) { c.index=-1; paint(name); } tip.style.display='none'; };
      canvas.addEventListener('pointermove',move); canvas.addEventListener('pointerdown',move);
      canvas.addEventListener('pointerleave',e=>{ if (e.pointerType!=='touch') leave(); });
      canvas.addEventListener('pointercancel',leave);
    }
    document.addEventListener('pointerdown',e=>{
      for (const [name,c] of Object.entries(chartState)) {
        if (e.target!==c.canvas && c.index!==-1) { c.index=-1; c.tip.style.display='none'; paint(name); }
      }
    });
    if ('ResizeObserver' in window) {
      const observer=new ResizeObserver(()=>Object.keys(chartDefs).forEach(paint));
      Object.values(chartState).forEach(c=>observer.observe(c.canvas.parentElement));
    } else window.addEventListener('resize',()=>Object.keys(chartDefs).forEach(paint));
  }
  function setChart(name,items) {
    const c=chartState[name]; c.items=items; c.index=-1; c.tip.style.display='none'; paint(name);
  }
  const minuteBuckets=new Map();
  let publicSocket=null, marketSocket=null, publicAt=0, depthAt=0, epoch=0, previousQuote=null, depthWindow=[];
  let liqDirty=false, zoneCache=null, lastLiqSignature='';
  const liqSamples=new Map();
  const storedLiq=readStore('liquidations',[]);
  if (Array.isArray(storedLiq)) for (const x of storedLiq) {
    if (finite(x.t) && finite(x.p) && finite(x.usd) && x.usd>0 && x.t>Date.now()-DAY && ['BUY','SELL'].includes(x.side))
      liqSamples.set(x.t+':'+x.p+':'+x.side,x);
  }
  function bookBucket(now) {
    const t=Math.floor(now/MIN)*MIN;
    let b=minuteBuckets.get(t);
    if (!b) {
      b={ t, epoch, complete:publicAt>0 && publicAt<=t+1000, ofi:0, quotes:0, depth:0, obi:0, samples:0, lowDepth:Infinity, bad:false };
      minuteBuckets.set(t,b);
    }
    if (b.epoch!==epoch) b.bad=true;
    return b;
  }
  function onQuote(d,now) {
    const q={ b:+d.b, B:+d.B, a:+d.a, A:+d.A };
    if (!Object.values(q).every(v=>finite(v) && v>0) || q.b>=q.a) return;
    if (previousQuote) {
      const p=previousQuote, b=bookBucket(now);
      b.ofi+=(q.b>=p.b?q.B:0)-(q.b<=p.b?p.B:0)-(q.a<=p.a?q.A:0)+(q.a>=p.a?p.A:0);
      b.quotes++;
    }
    previousQuote=q;
  }
  function onDepth(d,now) {
    if (!Array.isArray(d.b) || !Array.isArray(d.a) || !d.b.length || !d.a.length) return;
    const qty=rows=>sum(rows.slice(0,20),r=>+r[1]);
    const bid=qty(d.b), ask=qty(d.a);
    if (!finite(bid+ask) || bid<=0 || ask<=0) return;
    const b=bookBucket(now);
    b.depth+=bid+ask; b.obi+=(bid-ask)/(bid+ask); b.samples++; depthAt=now;
    if (depthWindow.length && now-depthWindow[depthWindow.length-1].t>2500) depthWindow=[];
    depthWindow.push({ t:now, v:bid+ask });
    if (depthWindow.length>3) depthWindow.shift();
    if (depthWindow.length===3) b.lowDepth=Math.min(b.lowDepth,sum(depthWindow,x=>x.v)/3);
  }
  function onLiquidation(d) {
    const o=d.o;
    if (!o || !['BUY','SELL'].includes(o.S)) return;
    const p=+o.ap>0 ? +o.ap : +o.p, q=+o.z, t=+(o.T||d.E);
    if (![p,q,t].every(finite) || p<=0 || q<=0 || t<Date.now()-DAY || t>Date.now()+MIN) return;
    const signature=[t,o.S,p,q].join(':');
    if (signature===lastLiqSignature) return;
    lastLiqSignature=signature;
    const minute=Math.floor(t/MIN)*MIN, band=Math.floor(p/100)*100, key=minute+':'+band+':'+o.S;
    let row=liqSamples.get(key);
    if (!row) { row={ t:minute,p:band,side:o.S,usd:0,n:0 }; liqSamples.set(key,row); }
    row.usd+=p*q; row.n++; liqDirty=true; zoneCache=null;
  }
  function prune() {
    const cutoff=Date.now()-DAY;
    for (const [k,v] of liqSamples) if (v.t<cutoff) { liqSamples.delete(k); liqDirty=true; zoneCache=null; }
    if (liqSamples.size>8000) {
      const old=[...liqSamples.entries()].sort((a,b)=>a[1].t-b[1].t).slice(0,liqSamples.size-8000);
      old.forEach(([k])=>liqSamples.delete(k)); liqDirty=true; zoneCache=null;
    }
    for (const t of minuteBuckets.keys()) if (t<Date.now()-65*MIN) minuteBuckets.delete(t);
    if (liqDirty) { saveStore('liquidations',[...liqSamples.values()]); liqDirty=false; }
  }
  function observedZones() {
    if (zoneCache) return zoneCache;
    const bands=new Map();
    for (const r of liqSamples.values()) {
      if (r.t<Date.now()-DAY) continue;
      const z=bands.get(r.p) || { price:r.p, usd:0, n:0 };
      z.usd+=r.usd; z.n+=r.n; bands.set(r.p,z);
    }
    zoneCache=[...bands.values()].filter(z=>z.usd>=settings.liq && z.n>=3).sort((a,b)=>b.usd-a.usd);
    return zoneCache;
  }
  function validMinute(t) {
    const b=minuteBuckets.get(t);
    return b && b.complete && !b.bad && b.samples>=50 ? { t, ofi:b.quotes ? b.ofi : NaN, depth:b.depth/b.samples, obi:b.obi/b.samples, lowDepth:b.lowDepth } : null;
  }
  function lastMinute() { return Math.floor(Date.now()/MIN)*MIN-MIN; }
  function depthChange(t) {
    const cur=validMinute(t), before=Array.from({ length:5 },(_,i)=>validMinute(t-(i+1)*MIN));
    if (!cur || before.some(x=>!x)) return NaN;
    return change(cur.depth,sum(before,x=>x.depth)/5);
  }
  function depthShock(t) {
    const cur=validMinute(t), before=Array.from({ length:5 },(_,i)=>validMinute(t-(i+1)*MIN));
    if (!cur || !finite(cur.lowDepth) || before.some(x=>!x)) return NaN;
    return change(cur.lowDepth,sum(before,x=>x.depth)/5);
  }
  function microSeries() {
    const end=lastMinute();
    return Array.from({ length:30 },(_,i)=>validMinute(end-(29-i)*MIN) || { t:end-(29-i)*MIN,ofi:NaN });
  }
  function openStream(kind) {
    const isPublic=kind==='public';
    const url=isPublic
      ? 'wss://fstream.binance.com/public/stream?streams=btcusdt@bookTicker/btcusdt@depth20@500ms'
      : 'wss://fstream.binance.com/market/ws/btcusdt@forceOrder';
    let socket=null, retry=null, attempts=0, stopped=false;
    const assign=s=>{ socket=s; if (isPublic) publicSocket=s; else marketSocket=s; };
    function schedule() {
      if (stopped || retry) return;
      const delay=Math.min(30000,1000*2**Math.min(attempts++,5))+Math.random()*500;
      retry=setTimeout(()=>{ retry=null; connect(); },delay);
    }
    function connect() {
      if (stopped || socket) return;
      try {
        const s=new WebSocket(url); assign(s);
        const timeout=setTimeout(()=>{ if (s.readyState===0) s.close(); },20000);
        s.onopen=()=>{
          clearTimeout(timeout); attempts=0;
          if (isPublic) { publicAt=Date.now(); depthAt=0; previousQuote=null; depthWindow=[]; epoch++; }
        };
        s.onmessage=e=>{
          try {
            const d=JSON.parse(e.data), now=Date.now();
            if (isPublic) {
              if (d.stream==='btcusdt@bookTicker') onQuote(d.data,now);
              else if (d.stream==='btcusdt@depth20@500ms') onDepth(d.data,now);
            } else onLiquidation(d);
          } catch { /* Ignore incomplete stream messages. */ }
        };
        s.onerror=()=>{ if (s.readyState===0 || s.readyState===1) s.close(); };
        s.onclose=()=>{
          clearTimeout(timeout);
          if (socket!==s) return;
          assign(null);
          if (isPublic) {
            const b=minuteBuckets.get(Math.floor(Date.now()/MIN)*MIN);
            if (b) b.bad=true;
            publicAt=depthAt=0; previousQuote=null; depthWindow=[];
          }
          schedule();
        };
      } catch { assign(null); schedule(); }
    }
    connect();
    return {
      check() {
        if (isPublic && socket && socket.readyState===1 && publicAt && Date.now()-Math.max(depthAt,publicAt)>20000) socket.close();
      },
      stop() {
        stopped=true; clearTimeout(retry);
        if (socket) { socket.onclose=null; socket.close(); assign(null); }
        if (isPublic) { publicAt=depthAt=0; previousQuote=null; depthWindow=[]; }
      }
    };
  }
  function blend(target,strength) {
    const bg=[27,41,60], v=Math.max(0,Math.min(1,strength));
    return 'rgb('+bg.map((x,i)=>Math.round(x+(target[i]-x)*v)).join(',')+')';
  }
  function renderFunding() {
    const map=$('funding-map'); map.replaceChildren();
    const rows=state.funding.slice(-24), current=state.premium;
    if (!current || !rows.length) { text('funding-summary','资金费率暂不可用'); return; }
    text('funding-summary','最近费率 '+signed(current.rate*100,3)+'% · 下次结算 '+dateTime(current.next));
    const scale=Math.max(settings.funding/100,...rows.map(x=>Math.abs(x.v)),0.00001);
    for (const r of rows) {
      const cell=document.createElement('button'); cell.type='button'; cell.className='funding-cell';
      cell.textContent=signed(r.v*100,3)+'%';
      cell.style.backgroundColor=blend(r.v<0?[42,156,190]:[242,100,118],Math.abs(r.v)/scale);
      const label=dateTime(r.t)+' · '+signed(r.v*100,4)+'%';
      cell.title=label; cell.setAttribute('aria-label',label);
      cell.onclick=()=>text('funding-summary',label+' · 已结算');
      map.append(cell);
    }
  }
  function renderLiquidations(price) {
    const map=$('liq-map'), axis=$('liq-axis'); map.replaceChildren(); axis.replaceChildren();
    const now=Date.now(), stepT=30*MIN, last=Math.floor(now/stepT)*stepT, start=last-11*stepT;
    const rows=[...liqSamples.values()].filter(r=>r.t>=start && r.t<=now);
    const ref=finite(price) && price>0 ? price : rows.length ? rows[rows.length-1].p : 0;
    if (!ref) {
      const empty=document.createElement('span'); empty.className='liq-empty'; empty.textContent='等待价格与强平样本'; map.append(empty);
      text('liq-times',''); text('liq-status',marketSocket && marketSocket.readyState===1?'抽样接收中':'连接中断');
      text('liq-note','尚无强平样本。公开流仅推送抽样记录，无法推算未来清算价分布。'); return;
    }
    const lo=Math.min(ref-600,...rows.map(r=>r.p)), hi=Math.max(ref+600,...rows.map(r=>r.p+100));
    let width=Math.max(100,Math.ceil((hi-lo)/12/100)*100), bottom=Math.floor(lo/width)*width;
    while (bottom+12*width<hi) { width+=100; bottom=Math.floor(lo/width)*width; }
    const cells=new Map();
    for (const r of rows) {
      const x=Math.floor((r.t-start)/stepT), y=11-Math.floor((r.p-bottom)/width);
      if (x<0 || x>11 || y<0 || y>11) continue;
      const k=x+':'+y, c=cells.get(k) || { buy:0,sell:0,n:0 };
      if (r.side==='BUY') c.buy+=r.usd; else c.sell+=r.usd;
      c.n+=r.n; cells.set(k,c);
    }
    const max=Math.max(1,...[...cells.values()].map(c=>c.buy+c.sell));
    for (let y=0;y<12;y++) {
      if ([0,3,7,11].includes(y)) {
        const label=document.createElement('span'); label.textContent=fmt(bottom+(12-y)*width,0); axis.append(label);
      }
      for (let x=0;x<12;x++) {
        const cell=document.createElement('button'); cell.type='button'; cell.className='liq-cell';
        const c=cells.get(x+':'+y), p=bottom+(11-y)*width;
        const label=time(start+x*stepT)+' · '+fmt(p,0)+'–'+fmt(p+width,0)+' USDT';
        if (c) {
          cell.style.backgroundColor=blend(c.sell>=c.buy?[242,100,118]:[42,156,190],Math.sqrt((c.buy+c.sell)/max));
          cell.onclick=()=>text('liq-detail',label+' · 多头 '+fmt(c.sell,0)+' / 空头 '+fmt(c.buy,0)+' USDT · '+c.n+' 个抽样');
        } else cell.onclick=()=>text('liq-detail',label+' · 无已接收样本');
        cell.title=label+(c?' · '+fmt(c.buy+c.sell,0)+' USDT':' · 无样本');
        cell.setAttribute('aria-label',cell.title); map.append(cell);
      }
    }
    const times=$('liq-times'), firstTime=document.createElement('span'), lastTime=document.createElement('span');
    firstTime.textContent=time(start); lastTime.textContent=time(last); times.replaceChildren(firstTime,lastTime);
    const live=marketSocket && marketSocket.readyState===1;
    text('liq-status',live?'抽样接收中':'连接中断');
    text('liq-note',(rows.length?'近 6 小时本设备接收的抽样强平。':'尚无强平样本。')+' 币安每秒仅推送最大一笔，不能推算未来清算价分布。');
  }
  function renderMicro() {
    const t=lastMinute(), last=validMinute(t), five=Array.from({ length:5 },(_,i)=>validMinute(t-i*MIN));
    const obi=five.every(Boolean) ? sum(five,x=>x.obi)/5*100 : NaN;
    const depth=depthChange(t);
    text('ofi',last && finite(last.ofi)?signed(last.ofi,2)+' BTC':'--'); tone('ofi',last?last.ofi:NaN);
    text('obi',finite(obi)?signed(obi,1)+'%':'--'); tone('obi',obi);
    text('depth',percent(depth)); tone('depth',depth);
    text('book-status',publicSocket && publicSocket.readyState===1 && Date.now()-depthAt<15000
      ? (last?'分钟聚合':'积累中') : '连接中断 / 重试');
    setChart('micro',microSeries());
  }
  function tradeActive(p) { return !!p && (p.phase==='armed' || p.phase==='watching'); }
  function validTrade(side,p) {
    if (!p || ![p.entry,p.stop,p.tp1,p.tp2].every(v=>finite(v) && v>0)) return false;
    return side==='long' ? p.stop<p.entry && p.entry<p.tp1 && p.tp1<p.tp2
      : p.stop>p.entry && p.entry>p.tp1 && p.tp1>p.tp2;
  }
  function loadTradePlans() {
    const saved=readStore('trade-plans',{}), plans={};
    for (const side of tradeSides) {
      const p=saved && saved[side];
      if (!validTrade(side,p)) continue;
      const phase=['draft','armed','watching','done','paused'].includes(p.phase) ? p.phase : 'draft';
      plans[side]={ entry:p.entry,stop:p.stop,tp1:p.tp1,tp2:p.tp2,phase,
        trigger:['up','down','touch'].includes(p.trigger)?p.trigger:(side==='long'?'up':'down'),
        cursor:finite(p.cursor)?p.cursor:0, lastPrice:finite(p.lastPrice)?p.lastPrice:null,
        hit1:p.hit1===true, reason:typeof p.reason==='string'?p.reason:'' };
    }
    return plans;
  }
  const roundPrice=n=>Math.round(n*100)/100;
  function suggestedTrade(side) {
    const a=state.analysis;
    if (!a || !a.level || a.hour.length<15 || !isFresh('bars1') || !isFresh('bars5')) return null;
    if (Date.now()-a.hour[a.hour.length-1].t>3*HOUR) return null;
    const h=a.hour, tr=[];
    for (let i=h.length-14;i<h.length;i++)
      tr.push(Math.max(h[i].h-h[i].l,Math.abs(h[i].h-h[i-1].c),Math.abs(h[i].l-h[i-1].c)));
    const atr=sum(tr,x=>x)/tr.length, dir=side==='long'?1:-1;
    const entry=roundPrice(side==='long'?a.level.resistance:a.level.support);
    const stop=roundPrice(entry-dir*1.5*atr), risk=dir*(entry-stop);
    const p={ entry,stop,tp1:roundPrice(entry+dir*2*risk),tp2:roundPrice(entry+dir*3*risk),phase:'draft',trigger:side==='long'?'up':'down',
      cursor:0,lastPrice:null,hit1:false,reason:'' };
    return validTrade(side,p) ? p : null;
  }
  function saveTradePlans() { saveStore('trade-plans',tradePlans); }
  function renderTradePlans() {
    for (const side of tradeSides) {
      const saved=tradePlans[side], p=saved || suggestedTrade(side), activePlan=tradeActive(saved);
      for (const field of ['entry','stop','tp1','tp2']) text(side+'-'+field,p?fmt(p[field],2):'--');
      const trigger=p ? p.trigger : side==='long'?'up':'down';
      const triggerLabel=trigger==='up'?'向上穿越':trigger==='down'?'向下穿越':'任一方向触及';
      text(side+'-trigger',triggerLabel+'入场价');
      const risk=p ? Math.abs(p.entry-p.stop) : 0;
      for (const field of ['tp1','tp2']) {
        const ratio=p && risk>0 ? Math.abs(p[field]-p.entry)/risk : NaN;
        text(side+'-'+field+'-label','止盈 '+(field==='tp1'?'1':'2')+(finite(ratio)?' · '+fmt(ratio,1)+'R':''));
      }
      let label=!saved ? '参考价 · 未启用' : '未启用';
      if (saved && saved.phase==='armed') {
        label=!saved.cursor ? '建立价格基准' : '等待'+triggerLabel;
      } else if (saved && saved.phase==='watching') label=saved.hit1?'已触及止盈 1 · 观察中':'已触及入场 · 观察中';
      else if (saved && saved.phase==='done') label='已结束 · '+saved.reason;
      else if (saved && saved.phase==='paused') label='已暂停 · '+saved.reason;
      if (activePlan && state.errors.tradeBars) label='行情暂不可用';
      else if (activePlan && saved.cursor && (!state.tradeBars.length || Date.now()-state.tradeBars[state.tradeBars.length-1].t>2*MIN))
        label='行情滞后';
      text(side+'-status',label);
      const arm=$(side+'-arm');
      arm.hidden=activePlan; arm.disabled=!p;
      arm.textContent=saved && ['done','paused'].includes(saved.phase) ? '重新启用' : '启用开'+(side==='long'?'多':'空')+'提醒';
      $(side+'-stop-alert').hidden=!activePlan;
    }
  }
  function tradeAlert(side,event,title,detail,p) {
    const item={ key:'trade-'+side+'-'+event, t:Date.now(), title:(side==='long'?'多头':'空头')+'计划 · '+title,
      detail:detail+' 入场 '+fmt(p.entry,2)+' · 止损 '+fmt(p.stop,2)+' · 止盈 '+fmt(p.tp1,2)+' / '+fmt(p.tp2,2)+' USDT。' };
    alertLog.unshift(item); alertLog=alertLog.slice(0,50); saveStore('alerts',alertLog); sendNotification(item);
  }
  function processTradePlans() {
    const bars=state.tradeBars, latest=bars[bars.length-1], now=Date.now();
    if (!latest || now-latest.t>2*MIN) return;
    let changed=false;
    for (const side of tradeSides) {
      const p=tradePlans[side];
      if (!tradeActive(p)) continue;
      if (!p.cursor || !finite(p.lastPrice)) {
        p.cursor=now; p.lastPrice=latest.c; changed=true; continue;
      }
      if (now-p.cursor>80*MIN || p.cursor>now+MIN || p.cursor+MIN<bars[0].t) {
        p.phase='paused'; p.reason='行情间隔过长'; changed=true;
        tradeAlert(side,'gap','提醒已暂停','缺少连续分钟行情，请检查后重新启用。',p); continue;
      }
      let prev=p.lastPrice;
      for (const b of bars) {
        if (b.t+MIN<=p.cursor) continue;
        const full=b.t>=p.cursor, hi=full?b.h:b.c, lo=full?b.l:b.c;
        if (p.phase==='armed') {
          const up=(prev<p.entry && hi>=p.entry) || (full && b.o<p.entry && b.c>=p.entry) || (full && prev>=p.entry && lo<p.entry && b.c>=p.entry);
          const down=(prev>p.entry && lo<=p.entry) || (full && b.o>p.entry && b.c<=p.entry) || (full && prev<=p.entry && hi>p.entry && b.c<=p.entry);
          const crossed=p.trigger==='touch'
            ? (full && lo<=p.entry && hi>=p.entry) || up || down
            : p.trigger==='down' ? down : up;
          if (crossed) {
            const stop=side==='long' ? lo<=p.stop : hi>=p.stop;
            const profit=side==='long' ? hi>=p.tp1 : lo<=p.tp1;
            if (stop || profit) {
              p.phase='paused'; p.reason='分钟内先后未知';
              tradeAlert(side,'ambiguous','入场与退出价同分钟触及','分钟 K 线无法判断先后，请人工核对。',p);
            } else {
              p.phase='watching';
              tradeAlert(side,'entry','触及入场参考价','价格触发提示，请核对结构条件并自行决定是否开仓。',p);
            }
            prev=b.c;
            if (p.phase==='paused') break;
            continue;
          }
        } else if (p.phase==='watching') {
          const stop=side==='long' ? lo<=p.stop : hi>=p.stop;
          const tp1=side==='long' ? hi>=p.tp1 : lo<=p.tp1;
          const tp2=side==='long' ? hi>=p.tp2 : lo<=p.tp2;
          if (stop && ((!p.hit1 && tp1) || tp2)) {
            p.phase='paused'; p.reason='分钟内先后未知';
            tradeAlert(side,'ambiguous','止盈与止损同分钟触及','分钟 K 线无法判断先后，请人工核对。',p); break;
          }
          if (stop) {
            p.phase='done'; p.reason='止损';
            tradeAlert(side,'stop','触及止损参考价','请核对实际持仓和风险。',p); break;
          }
          if (tp1 && !p.hit1) { p.hit1=true; tradeAlert(side,'tp1','触及止盈 1','请核对实际持仓。',p); }
          if (tp2) {
            p.phase='done'; p.reason='止盈 2';
            tradeAlert(side,'tp2','触及止盈 2','请核对实际持仓。',p); break;
          }
        }
        prev=b.c;
      }
      p.cursor=now; p.lastPrice=prev; changed=true;
    }
    if (changed) saveTradePlans();
  }
  function updateFeed() {
    const last=state.bars5[state.bars5.length-1], fresh=isFresh('bars5') && last && Date.now()-last.t<15*MIN;
    const errors=Object.keys(state.errors).length;
    $('feed-dot').className='feed-dot '+(fresh && !errors ? 'good' : state.busy && !errors ? '' : 'bad');
    if (Date.now()<state.backoff) text('feed-text','接口限流 · 稍后重试');
    else if (!state.ok.bars5) text('feed-text',state.busy?'正在读取行情':'行情连接失败 · 请刷新');
    else text('feed-text',(fresh && !errors ? '行情已更新' : '部分数据不可用或滞后')+' · '+time(state.ok.bars5));
  }
  function render() {
    const a=state.analysis=analyze(), last=state.bars5[state.bars5.length-1];
    const price=last ? last.c : NaN;
    text('price',finite(price)?fmt(price,1)+' USDT':'--'); updateFeed();
    const slow=a.slow, slowFresh=isFresh('bars4') && a.four.length && Date.now()-a.four[a.four.length-1].t<12*HOUR;
    text('trend-label',slow && slowFresh ? (slow.dir>0?'趋势偏多':slow.dir<0?'趋势偏空':'方向待定') : '等待有效数据');
    tone('trend-label',slow && slowFresh ? slow.dir : NaN);
    text('trend-text',slow && slowFresh ? '已收盘 4h 价格与 EMA20 / EMA50 过滤方向。' : '使用已收盘的 4 小时 K 线。');
    text('slow-ema',slow ? fmt(slow.e20,0)+' / '+fmt(slow.e50,0) : '--');
    text('slow-macd',slow ? signed(slow.hist,1) : '--');
    text('slow-rsi',slow ? fmt(slow.rsi,1) : '--');
    text('slow-kdj',slow ? fmt(slow.kdj.j,1) : '--');
    let slowNote='慢指标仅用于方向过滤和背离预警，交叉不直接触发交易。VWAP 以 UTC 日为起点，图表时间为设备本地时间。';
    if (slow) {
      slowNote='KDJ '+fmt(slow.kdj.k,1)+' / '+fmt(slow.kdj.d,1)+' / '+fmt(slow.kdj.j,1)+'。'+slowNote;
      if (slow.rsi>=70 || slow.rsi<=30) slowNote+=' RSI 处于极端区间，等待结构确认。';
      if (slow.div) slowNote+=' 4h 背离预警 · '+slow.div+'。';
    }
    text('slow-note',slowNote);
    const positioning=isFresh('oi') && isFresh('bars5') && finite(a.oi60) && !!a.cvd;
    text('position-label',positioning?a.position:'等待有效数据');
    text('position-text',positioning ? a.explanation+' OI '+percent(a.oi60)+' · 价格 '+percent(a.price60)+'（近 1h）。' : '结合价格、OI 与 CVD 解读。');
    text('plan-label',!a.ready?'等待有效数据':a.plan ? (a.plan.side>0?'偏多条件共振':'偏空条件共振') : '等待结构确认');
    tone('plan-label',a.plan ? a.plan.side : NaN);
    text('plan-text',!a.ready ? '所需行情齐备后才评估条件。'
      : a.level && a.level.support>=a.level.resistance ? '支撑需低于阻力，请调整关键价位。'
      : a.plan ? a.plan.trigger+' · OI 回升 · CVD 同向。请人工复核。'
      : '4h 方向、结构、OI 与 CVD 尚未同时满足。');
    const detail=$('plan-details'); detail.hidden=!a.plan;
    if (a.plan) detail.textContent='参考收盘 '+fmt(a.plan.entry,1)+' · 结构止损参考 '+fmt(a.plan.stop,1)
      +' · 2R 目标参考 '+fmt(a.plan.target,1)+' USDT。按可承受亏损确定仓位，并考虑滑点与费用。';
    const lv=a.level, pv=priceSeries();
    text('support-label','支撑 '+(lv?fmt(lv.support,1):'--'));
    text('resistance-label','阻力 '+(lv?fmt(lv.resistance,1):'--'));
    text('vwap-label','VWAP '+(pv.length?fmt(pv[pv.length-1].vwap,1):'--'));
    text('previous-label','前高 / 前低 '+(lv?fmt(lv.high,0)+' / '+fmt(lv.low,0):'--'));
    setChart('price',pv);
    const oi=oiSeries(); setChart('oi',oi);
    text('oi-caption',oi.length>=2 ? '图内 OI '+percent(change(oi[oi.length-1].oi,oi[0].oi))
      +' · 近 5m '+percent(a.oi5)+' · 近 15m '+percent(a.oi15)+' · 近 1h '+percent(a.oi60)
      : '等待可对齐的 OI 与价格历史');
    setChart('cvd',cvdSeries(a.five));
    const cv=a.cvd;
    text('cvd-caption',cv ? cv.slopeLabel+' · '+(cv.brokeLow?'累计线跌破近 1h 前低':cv.divergence || '未见明显 15m 背离') : '等待主动成交数据');
    renderTradePlans(); renderMicro(); renderFunding(); renderLiquidations(price); renderAlertList();
  }
  let alertLog=readStore('alerts',[]);
  if (!Array.isArray(alertLog)) alertLog=[];
  alertLog=alertLog.filter(x=>x && finite(x.t) && typeof x.key==='string' && typeof x.title==='string').slice(0,50);
  const active=new Set();
  let notifications=readStore('notifications',false)===true, registration=null;
  function updateNotify() {
    const supported='Notification' in window && window.isSecureContext;
    if (!supported) {
      for (const id of ['notify','trade-notify']) { text(id,'仅页面告警'); $(id).disabled=true; }
      notifications=false; return;
    }
    if (Notification.permission!=='granted') notifications=false;
    const label=notifications?'关闭浏览器提醒':Notification.permission==='denied'?'浏览器提醒已禁用':'开启浏览器提醒';
    for (const id of ['notify','trade-notify']) text(id,label);
  }
  async function sendNotification(item) {
    if (!notifications || !('Notification' in window) || Notification.permission!=='granted') return;
    const options={ body:item.detail, tag:'btc-workbench-'+item.key };
    try {
      if (registration) await registration.showNotification(item.title,options);
      else new Notification(item.title,options);
    } catch { /* The in-page alert remains available. */ }
  }
  function renderAlertList() {
    const list=$('alert-list'); list.replaceChildren();
    if (!alertLog.length) {
      const empty=document.createElement('div'); empty.className='empty'; empty.textContent='暂无告警记录'; list.append(empty); return;
    }
    for (const a of alertLog.slice(0,12)) {
      const row=document.createElement('div'); row.className='alert-row';
      const t=document.createElement('time'); t.dateTime=new Date(a.t).toISOString(); t.textContent=dateTime(a.t);
      const body=document.createElement('div'), title=document.createElement('b'), detail=document.createElement('p');
      title.textContent=a.title; detail.textContent=a.detail; body.append(title,detail); row.append(t,body); list.append(row);
    }
  }
  function evaluateAlerts() {
    const a=state.analysis;
    if (!a) return;
    const rules=[];
    const add=(key,title,detail)=>rules.push({ key,title,detail });
    const last=state.bars5[state.bars5.length-1], lv=a.level;
    const priceFresh=isFresh('bars5') && last && Date.now()-last.t<15*MIN;
    if (priceFresh && lv) {
      const tol=settings.touch/100;
      if (last.l<=lv.support*(1+tol) && last.h>=lv.support*(1-tol)) add('touch-support','价格触及支撑附近','近 5m 价格进入支撑 '+fmt(lv.support,1)+' USDT 附近，观察已收盘 K 线是否企稳。');
      if (last.l<=lv.resistance*(1+tol) && last.h>=lv.resistance*(1-tol)) add('touch-resistance','价格触及阻力附近','近 5m 价格进入阻力 '+fmt(lv.resistance,1)+' USDT 附近，观察滞涨或突破回踩。');
      const end=a.five[a.five.length-1], prev=a.five[a.five.length-2];
      if (end && prev && prev.c>=lv.support && end.c<lv.support)
        add('break-support','已收盘价格跌破支撑','5m 收盘 '+fmt(end.c,1)+' 低于 '+fmt(lv.support,1)+'，继续核对 CVD 与持仓。');
      if (end && prev && prev.c<=lv.resistance && end.c>lv.resistance)
        add('break-resistance','已收盘价格突破阻力','5m 收盘 '+fmt(end.c,1)+' 高于 '+fmt(lv.resistance,1)+'，观察回踩与成交确认。');
      const near=observedZones().find(z=>last.l<=(z.price+100)*(1+tol) && last.h>=z.price*(1-tol));
      if (near) add('liq-zone-'+near.price,'接近历史清算观测价带','约 '+fmt(near.price,0)+'–'+fmt(near.price+100,0)+' USDT，设备观测抽样约 '+fmt(near.usd,0)+' USDT。');
    }
    if (isFresh('oi')) {
      for (const [m,v,threshold] of [[5,a.oi5,settings.oi5],[15,a.oi15,settings.oi15]]) {
        if (finite(v) && Math.abs(v)>=threshold) add('oi-'+m+'-'+(v>0?'up':'down'),'OI '+m+'m 变化超阈值','变化 '+percent(v)+'，阈值 '+fmt(threshold,2)+'%。结合价格方向观察。');
      }
    }
    if (priceFresh && a.cvd) {
      const c=a.cvd;
      if (c.divergence) add('cvd-div','CVD 与价格背离预警',c.divergence+'。等待结构破位或企稳确认。');
      if (c.before>0.05 && c.now<=0) add('cvd-weak','CVD 斜率转弱','近 15m 主动成交差由正转为非正，观察价格承接。');
      if (c.brokeLow) add('cvd-low','累计 CVD 跌破前低','近 1h 累计线创新低，结合价格结构核对。');
      if (c.before<-0.05 && Math.abs(c.now)<0.035) add('cvd-flat','CVD 卖压趋平','主动卖压由较强转为接近平衡，等待结构确认。');
    }
    if (isFresh('premium') && state.premium && Math.abs(state.premium.rate*100)>=settings.funding)
      add('funding-'+(state.premium.rate>0?'positive':'negative'),'资金费率处于设定极值','最近费率 '+signed(state.premium.rate*100,3)+'%，'+(state.premium.rate>0?'留意多头拥挤与回撤风险。':'留意空头拥挤与反弹风险。'));
    const depthEvents=Array.from({ length:5 },(_,i)=>({ t:lastMinute()-i*MIN, v:depthShock(lastMinute()-i*MIN) }))
      .filter(x=>finite(x.v) && x.v<=-settings.depth).sort((x,y)=>x.v-y.v);
    if (depthEvents.length && publicAt && Date.now()-depthAt<15000) {
      const d=depthEvents[0]; add('depth-drop','盘口深度短时减少','截至 '+time(d.t+MIN)+'，分钟内连续三次快照均值最低较前 5m 深度均值 '+percent(d.v)+'。成交、撤单或价格移动均可能造成。');
    }
    if (a.ready && a.plan) add('plan-'+(a.plan.side>0?'long':'short'),'结构共振待人工复核',a.plan.trigger+' · 参考 '+fmt(a.plan.entry,1)+' · 止损参考 '+fmt(a.plan.stop,1)+' USDT。');
    const now=Date.now(), next=new Set(rules.map(r=>r.key));
    for (const r of rules) {
      if (active.has(r.key)) continue;
      const recent=alertLog.find(x=>x.key===r.key && now-x.t<30*MIN);
      if (recent) continue;
      const item={ ...r,t:now }; alertLog.unshift(item); alertLog=alertLog.slice(0,50);
      sendNotification(item);
    }
    active.clear(); next.forEach(k=>active.add(k));
    saveStore('alerts',alertLog); renderAlertList();
  }
  const fieldMap={ support:'setting-support', resistance:'setting-resistance', touch:'setting-touch', oi5:'setting-oi5',
    oi15:'setting-oi15', funding:'setting-funding', depth:'setting-depth', liq:'setting-liq' };
  function fillSettings(values) {
    for (const [key,id] of Object.entries(fieldMap)) $(id).value=values[key]===null ? '' : values[key];
    text('settings-error','');
  }
  function readSettings() {
    const out={ ...settings };
    for (const [key,id] of Object.entries(fieldMap)) {
      const raw=$(id).value;
      out[key]=raw==='' ? null : Number(raw);
    }
    return out;
  }
  let timer=null, publicStream=null, marketStream=null;
  function scheduleRefresh() {
    clearInterval(timer); timer=setInterval(refresh,settings.rate);
  }
  function changeSegment(container,selector,value) {
    $(container).querySelectorAll('button').forEach(b=>{
      const selected=b.dataset[selector]===value;
      b.classList.toggle('selected',selected); b.setAttribute('aria-pressed',String(selected));
    });
  }
  function initTradeControls() {
    const dialog=$('trade-dialog'), fields=['entry','stop','tp1','tp2'];
    function openEditor(side) {
      editingTrade=side;
      const p=tradePlans[side] || suggestedTrade(side);
      text('trade-dialog-title','编辑'+(side==='long'?'做多':'做空')+'价格');
      for (const field of fields) $('trade-'+field+'-input').value=p ? p[field] : '';
      $('trade-trigger-input').value=p ? p.trigger : side==='long'?'up':'down';
      text('trade-error',''); dialog.showModal();
    }
    for (const side of tradeSides) {
      $(side+'-edit').onclick=()=>openEditor(side);
      $(side+'-arm').onclick=()=>{
        const p=tradePlans[side] || suggestedTrade(side);
        if (!validTrade(side,p)) return;
        tradePlans[side]={ ...p,phase:'armed',cursor:0,lastPrice:null,hit1:false,reason:'' };
        saveTradePlans(); renderTradePlans();
        if (state.busy) tradeRefreshPending=true; else refresh();
      };
      $(side+'-stop-alert').onclick=()=>{
        const p=tradePlans[side];
        if (!p) return;
        p.phase='draft'; p.cursor=0; p.lastPrice=null; p.hit1=false; p.reason='';
        if (!tradeSides.some(s=>tradeActive(tradePlans[s]))) delete state.errors.tradeBars;
        saveTradePlans(); renderTradePlans(); updateFeed();
      };
    }
    $('trade-close').onclick=()=>dialog.close();
    $('trade-recalc').onclick=()=>{
      const entry=Number($('trade-entry-input').value), stop=Number($('trade-stop-input').value), dir=editingTrade==='long'?1:-1;
      const risk=dir*(entry-stop);
      if (!(entry>0 && stop>0 && risk>0)) {
        text('trade-error','请先填写正确方向的入场价和止损价。'); return;
      }
      $('trade-tp1-input').value=roundPrice(entry+dir*2*risk);
      $('trade-tp2-input').value=roundPrice(entry+dir*3*risk);
      text('trade-error','');
    };
    $('trade-form').onsubmit=e=>{
      e.preventDefault();
      if (!tradeSides.includes(editingTrade)) return;
      const p={};
      for (const field of fields) p[field]=Number($('trade-'+field+'-input').value);
      p.trigger=$('trade-trigger-input').value;
      if (!validTrade(editingTrade,p)) {
        text('trade-error',editingTrade==='long'?'做多需满足止损低于入场，止盈 1、2 依次高于入场。'
          :'做空需满足止损高于入场，止盈 1、2 依次低于入场。'); return;
      }
      tradePlans[editingTrade]={ ...p,phase:'draft',cursor:0,lastPrice:null,hit1:false,reason:'' };
      if (!tradeSides.some(s=>tradeActive(tradePlans[s]))) delete state.errors.tradeBars;
      saveTradePlans(); dialog.close(); renderTradePlans(); updateFeed();
    };
    $('trade-notify').onclick=()=>$('notify').click();
  }
  function initControls() {
    initTradeControls();
    $('refresh-rate').value=String(settings.rate);
    $('refresh-rate').onchange=()=>{
      settings.rate=Number($('refresh-rate').value)===5*MIN ? 5*MIN : MIN;
      saveStore('settings',settings); scheduleRefresh(); refresh();
    };
    $('refresh').onclick=refresh;
    $('frames').querySelectorAll('button').forEach(b=>b.onclick=()=>{
      frame=b.dataset.frame; changeSegment('frames','frame',frame); render();
    });
    $('oi-frames').querySelectorAll('button').forEach(b=>b.onclick=()=>{
      oiFrame=b.dataset.oiFrame; changeSegment('oi-frames','oiFrame',oiFrame); render();
    });
    const dialog=$('settings-dialog');
    $('settings-open').onclick=()=>{ fillSettings(settings); dialog.showModal(); };
    $('settings-close').onclick=()=>dialog.close();
    $('settings-reset').onclick=()=>fillSettings(defaults);
    $('settings-form').onsubmit=e=>{
      e.preventDefault();
      const next=readSettings();
      if (next.support!==null && next.resistance!==null && next.support>=next.resistance) {
        text('settings-error','手动支撑需要低于手动阻力。'); return;
      }
      if ([next.support,next.resistance].some(v=>v!==null && (!finite(v) || v<=0))) {
        text('settings-error','手动价位需为正数。'); return;
      }
      settings=next; zoneCache=null; saveStore('settings',settings); dialog.close(); render(); evaluateAlerts();
    };
    $('notify').onclick=async()=>{
      if (notifications) {
        notifications=false; saveStore('notifications',false); updateNotify(); return;
      }
      if (!('Notification' in window)) return;
      try {
        const permission=await Notification.requestPermission();
        notifications=permission==='granted'; saveStore('notifications',notifications); updateNotify();
      } catch { text('notify','浏览器暂不支持提醒'); }
    };
    updateNotify();
    if ('serviceWorker' in navigator && window.isSecureContext)
      navigator.serviceWorker.register('./sw.js?v=4').then(r=>{ registration=r; }).catch(()=>{});
  }
  function startStreams() {
    if (!publicStream) publicStream=openStream('public');
    if (!marketStream) marketStream=openStream('market');
  }
  function stopStreams() {
    if (publicStream) publicStream.stop();
    if (marketStream) marketStream.stop();
    publicStream=marketStream=null;
  }
  initCharts(); initControls(); prune(); render(); startStreams(); refresh(); scheduleRefresh();
  setInterval(prune,MIN);
  setInterval(()=>{ if (publicStream) publicStream.check(); },10000);
  document.addEventListener('visibilitychange',()=>{
    if (!document.hidden) {
      if (publicStream) publicStream.check();
      refresh();
    }
  });
  window.addEventListener('pagehide',()=>{ prune(); stopStreams(); });
  window.addEventListener('pageshow',e=>{
    if (e.persisted) { startStreams(); refresh(); scheduleRefresh(); }
  });
})();
