"""Build the dated fallback data used by the static workbench."""
import argparse
import json
import math
import os
import re
import time
import urllib.request
from pathlib import Path

DAY = 86_400_000
GENESIS = 1_230_940_800_000  # 2009-01-03 UTC
BTC_URL = "https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1d&limit=300"
USDT_URL = "https://stablecoins.llama.fi/stablecoincharts/all?stablecoin=1"


def read_source(path, url):
    if path:
        with open(path, encoding="utf-8") as source:
            return json.load(source), int(os.path.getmtime(path) * 1000)
    with urllib.request.urlopen(url, timeout=90) as response:
        data = json.load(response)
    return data, int(time.time() * 1000)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--btc-file")
    parser.add_argument("--usdt-file")
    args = parser.parse_args()
    btc, btc_at = read_source(args.btc_file, BTC_URL)
    usdt, usdt_at = read_source(args.usdt_file, USDT_URL)
    bars = sorted({int(row[0]): float(row[4]) for row in btc if float(row[4]) > 0}.items())
    if len(bars) < 289:
        raise ValueError("At least 289 daily BTC candles are required")
    ahr = []
    for i in range(199, len(bars)):
        t, price = bars[i]
        window = bars[i - 199:i + 1]
        if t - window[0][0] != 199 * DAY or t <= GENESIS:
            continue
        mean = math.exp(sum(math.log(p) for _, p in window) / 200)
        fitted = 10 ** (5.84 * math.log10((t - GENESIS) / DAY) - 17.01)
        ahr.append({"t": t, "value": price / mean * price / fitted,
                    "price": price, "mean": mean, "fit": fitted})
    caps = {}
    for row in usdt:
        value = row.get("totalCirculatingUSD", {}).get("peggedUSD")
        if value is not None and float(value) > 0:
            caps[int(row["date"]) * 1000] = float(value)
    if len(ahr) < 90 or len(caps) < 120:
        raise ValueError("Insufficient source history")
    result = {
        "generatedAt": int(time.time() * 1000),
        "btcObservedAt": btc_at, "usdtObservedAt": usdt_at,
        "ahr": ahr[-90:],
        "usdt": [{"t": t, "value": v} for t, v in sorted(caps.items())[-120:]]
    }
    out = Path(__file__).resolve().parents[1] / "macro-snapshot.json"
    out.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    page = out.parent / "index.html"
    html = page.read_text(encoding="utf-8")
    seed = json.dumps({"observedAt": usdt_at, "points": result["usdt"]}, separators=(",", ":"))
    html, count = re.subn(r'(<script type="application/json" id="usdt-seed">).*?(</script>)',
                          lambda m: m.group(1) + seed + m.group(2), html, count=1)
    if count != 1:
        raise ValueError("USDT seed element missing from index.html")
    page.write_text(html, encoding="utf-8")
    print(f"Wrote {out.name} with {len(result['ahr'])} AHR999 and {len(result['usdt'])} USDT points")


if __name__ == "__main__":
    main()
