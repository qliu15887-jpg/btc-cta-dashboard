(() => {
  'use strict';
  const el = id => document.getElementById('flow-' + id);
  const number = (n, digits = 2) => Number.isFinite(n)
    ? n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }) : '--';
  const signed = (n, digits = 2) => (n > 0 ? '+' : '') + number(n, digits);
  const clock = t => new Date(t).toLocaleTimeString();
  const value = (id, text, n) => {
    const node = el(id);
    node.textContent = text;
    node.className = 'flow-value ' + (n > 0 ? 'up' : n < 0 ? 'down' : '');
  };
  const status = (id, text, state = '') => {
    const node = el(id + '-status');
    node.textContent = text;
    node.className = 'flow-status ' + state;
  };
  const spark = (id, data) => {
    const graph = el(id + '-plot');
    const line = graph.querySelector('polyline');
    const zero = graph.querySelector('.zero');
    if (data.length < 2) { line.setAttribute('points', ''); return; }
    let low = Math.min(0, ...data), high = Math.max(0, ...data);
    if (low === high) { low -= 1; high += 1; }
    const y = v => 39 - (v - low) / (high - low) * 36;
    const points = data.map((v, i) => (2 + 196 * i / (data.length - 1)).toFixed(2) + ',' + y(v).toFixed(2)).join(' ');
    line.setAttribute('points', points);
    zero.setAttribute('y1', y(0)); zero.setAttribute('y2', y(0));
  };
  const localProxy = location.protocol !== 'file:' &&
    (location.hostname === 'localhost' || location.hostname === '127.0.0.1' ||
     location.port === '8765' || ['.trycloudflare.com', '.loca.lt', '.app.lhr.life'].some(s => location.hostname.endsWith(s)));
  const api = localProxy ? '/api' : 'https://fapi.binance.com';
  async function fetchJson(path) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(api + path, { cache: 'no-store', signal: controller.signal });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return await response.json();
    } finally { clearTimeout(timeout); }
  }
  const restTimes = { cvd: 0, oi: 0 };
  function restFailure(id) {
    const t = restTimes[id];
    if (t && Date.now() - t < 300000) {
      status(id, '获取失败 · 上次 ' + clock(t), 'warn');
    } else {
      value(id, '--', 0);
      el(id + '-detail').textContent = '行情暂不可用，请检查网络或稍后刷新';
      spark(id, []);
      status(id, '获取失败', 'warn');
    }
  }
  async function loadCvd() {
    try {
      const rows = await fetchJson('/fapi/v1/klines?symbol=BTCUSDT&interval=1m&limit=60');
      if (!Array.isArray(rows) || rows.length < 2) throw new Error('Incomplete candles');
      let total = 0, buy = 0, sell = 0;
      const cumulative = [0];
      for (const row of rows) {
        const volume = Number(row[5]), takerBuy = Number(row[9]);
        if (!Number.isFinite(volume) || !Number.isFinite(takerBuy) || volume < 0 || takerBuy < 0 || takerBuy > volume + 0.000001) throw new Error('Invalid volume');
        buy += takerBuy; sell += volume - takerBuy;
        total += 2 * takerBuy - volume; cumulative.push(total);
      }
      value('cvd', signed(total, 1) + ' BTC', total);
      el('cvd-detail').textContent = '主动买 ' + number(buy, 1) + ' / 主动卖 ' + number(sell, 1) + ' BTC';
      spark('cvd', cumulative);
      restTimes.cvd = Date.now();
      status('cvd', '更新 ' + clock(restTimes.cvd), 'ok');
    } catch { restFailure('cvd'); }
  }
  async function loadOi() {
    try {
      const rows = await fetchJson('/futures/data/openInterestHist?symbol=BTCUSDT&period=5m&limit=13');
      if (!Array.isArray(rows) || rows.length < 2) throw new Error('Incomplete OI');
      const points = rows.map(r => ({ t: Number(r.timestamp), v: Number(r.sumOpenInterest) }))
        .filter(p => Number.isFinite(p.t) && Number.isFinite(p.v) && p.v > 0).sort((a, b) => a.t - b.t);
      if (points.length < 2) throw new Error('Invalid OI');
      const first = points[0], last = points[points.length - 1];
      const minutes = Math.round((last.t - first.t) / 60000);
      if (minutes <= 0) throw new Error('Invalid interval');
      const change = (last.v / first.v - 1) * 100;
      value('oi', signed(change, 2) + '%', change);
      el('oi-detail').textContent = '近 ' + minutes + ' 分钟 · 最新 ' + number(last.v, 1) + ' BTC';
      spark('oi', points.map(p => (p.v / first.v - 1) * 100));
      restTimes.oi = Date.now();
      const stale = Date.now() - last.t > 900000;
      status('oi', (stale ? '数据滞后 · ' : '数据 ') + clock(last.t), stale ? 'warn' : 'ok');
    } catch { restFailure('oi'); }
  }
  let restPending = false;
  async function refreshRest() {
    if (restPending) return;
    restPending = true;
    try { await Promise.all([loadCvd(), loadOi()]); }
    finally { restPending = false; }
  }

  let ws = null, retry = null, attempts = 0, stopped = false;
  let connectedAt = 0, quoteAt = 0, depthAt = 0, firstQuoteAt = 0;
  let previous = null, events = [], head = 0, sum = 0, lastObi = null, lastPaint = 0;
  function resetBook() {
    connectedAt = quoteAt = depthAt = firstQuoteAt = 0;
    previous = null; events = []; head = 0; sum = 0; lastObi = null;
  }
  function clearBook(message) {
    value('ofi', '--', 0); value('obi', '--', 0);
    el('ofi-detail').textContent = message;
    el('obi-detail').textContent = message;
    el('obi-meter').style.width = '0%';
    status('ofi', '未连接', 'warn'); status('obi', '未连接', 'warn');
  }
  function trim(now) {
    while (head < events.length && events[head].t <= now - 60000) sum -= events[head++].v;
    if (head > 4096) { events = events.slice(head); head = 0; }
    if (head === events.length) { events = []; head = 0; sum = 0; }
  }
  function quote(d, now) {
    const q = { b: Number(d.b), B: Number(d.B), a: Number(d.a), A: Number(d.A) };
    if (!Object.values(q).every(v => Number.isFinite(v) && v > 0) || q.b >= q.a) return;
    if (quoteAt && now - quoteAt > 10000) {
      previous = null; events = []; head = 0; sum = 0; firstQuoteAt = 0;
    }
    if (!firstQuoteAt) firstQuoteAt = now;
    if (previous) {
      const p = previous;
      const delta = (q.b >= p.b ? q.B : 0) - (q.b <= p.b ? p.B : 0)
        - (q.a <= p.a ? q.A : 0) + (q.a >= p.a ? p.A : 0);
      if (delta) { events.push({ t: now, v: delta }); sum += delta; }
    }
    previous = q; quoteAt = now;
  }
  function depth(d, now) {
    if (!Array.isArray(d.b) || !Array.isArray(d.a) || !d.b.length || !d.a.length) return;
    const qty = rows => rows.slice(0, 20).reduce((s, row) => s + Number(row[1]), 0);
    const bid = qty(d.b), ask = qty(d.a);
    if (!Number.isFinite(bid + ask) || bid <= 0 || ask <= 0) return;
    lastObi = { ratio: (bid - ask) / (bid + ask), bid, ask }; depthAt = now;
  }
  function paintBook() {
    const now = Date.now();
    if (!connectedAt) return;
    trim(now);
    if (quoteAt && now - quoteAt <= 10000) {
      value('ofi', signed(sum, 2) + ' BTC', sum);
      const seconds = Math.min(60, Math.floor((now - firstQuoteAt) / 1000));
      el('ofi-detail').textContent = seconds < 60 ? '采集中 ' + seconds + ' / 60 秒' : '最近 60 秒最优买卖报价变化';
      status('ofi', seconds < 60 ? '积累中' : '实时', seconds < 60 ? 'warn' : 'ok');
    } else { value('ofi', '--', 0); status('ofi', '等待报价', 'warn'); }
    if (depthAt && now - depthAt <= 10000 && lastObi) {
      const pct = lastObi.ratio * 100;
      value('obi', signed(pct, 1) + '%', pct);
      el('obi-detail').textContent = '买盘 ' + number(lastObi.bid, 1) + ' / 卖盘 ' + number(lastObi.ask, 1) + ' BTC';
      const meter = el('obi-meter').style;
      meter.left = (pct < 0 ? 50 + pct / 2 : 50) + '%';
      meter.width = Math.abs(pct) / 2 + '%';
      meter.background = pct < 0 ? 'var(--red)' : 'var(--green)';
      status('obi', '实时 · 前20档', 'ok');
    } else {
      value('obi', '--', 0); el('obi-meter').style.width = '0%'; status('obi', '等待深度', 'warn');
    }
    if (now - connectedAt > 20000 && (!quoteAt || now - quoteAt > 20000 || !depthAt || now - depthAt > 20000)) {
      if (ws) ws.close();
    }
  }
  function schedule() {
    if (stopped || retry) return;
    const delay = Math.min(30000, 1000 * 2 ** Math.min(attempts++, 5)) + Math.random() * 500;
    retry = setTimeout(() => { retry = null; connect(); }, delay);
  }
  function connect() {
    if (stopped || ws) return;
    try {
      ws = new WebSocket('wss://fstream.binance.com/public/stream?streams=btcusdt@bookTicker/btcusdt@depth20@500ms');
      ws.onopen = () => {
        resetBook(); connectedAt = Date.now(); attempts = 0;
        status('ofi', '等待报价', 'warn'); status('obi', '等待深度', 'warn');
      };
      ws.onmessage = event => {
        try {
          const packet = JSON.parse(event.data), now = Date.now();
          if (packet.stream === 'btcusdt@bookTicker') quote(packet.data, now);
          else if (packet.stream === 'btcusdt@depth20@500ms') depth(packet.data, now);
          if (now - lastPaint > 500) { lastPaint = now; paintBook(); }
        } catch { /* Ignore a malformed event. */ }
      };
      ws.onerror = () => { if (ws) ws.close(); };
      ws.onclose = () => {
        ws = null; resetBook(); clearBook('订单簿连接中断，重连后重新累计'); schedule();
      };
    } catch { ws = null; resetBook(); clearBook('订单簿连接失败，稍后重试'); schedule(); }
  }
  setInterval(paintBook, 1000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      refreshRest();
      if (ws && connectedAt && (!quoteAt || Date.now() - quoteAt > 10000 || !depthAt || Date.now() - depthAt > 10000)) ws.close();
      else if (!ws) connect();
    }
  });
  window.addEventListener('pagehide', () => {
    stopped = true; clearTimeout(retry); retry = null;
    if (ws) { ws.onclose = null; ws.close(); ws = null; }
    resetBook();
  });
  window.addEventListener('pageshow', event => { if (event.persisted) { stopped = false; refreshRest(); connect(); } });
  const refresh = document.getElementById('refreshBtn');
  if (refresh) refresh.addEventListener('click', refreshRest);
  refreshRest(); setInterval(refreshRest, 60000); connect();
})();
