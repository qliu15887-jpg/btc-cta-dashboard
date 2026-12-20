# BTC CTA Dashboard (GitHub Pages)

This folder is a static GitHub Pages build of the dashboard. It reads Binance USDⓈ-M public market endpoints from the visitor's browser; no API key or account data is used.

## Order flow and open interest

- CVD sums taker-buy volume minus taker-sell volume over the latest 60 one-minute candles, including the current candle.
- OI shows the percentage change between the oldest and newest of 13 five-minute open-interest observations.
- OFI sums changes in best bid and ask prices and sizes over a rolling 60-second window. It starts collecting when the page connects and resets after a disconnect.
- OBI compares total bid and ask quantities at the top 20 levels of the partial depth stream.

CVD and OI refresh every minute. The order-book streams use the Binance USDⓈ-M public WebSocket route. These four displays are for observation and do not change the existing CTA score.

## Publish

1. Push the contents of this folder to the repository's `main` branch.
2. In the repository, open **Settings → Pages**.
3. Under **Build and deployment**, choose **Deploy from a branch**, select `main` and `/ (root)`, then save.
4. GitHub will show the public URL in **Settings → Pages** after the first build completes.

The public URL typically follows `https://<username>.github.io/<repository>/`. The repository must be public when using GitHub Free.

## Data access

The dashboard calls Binance's public futures endpoints directly. Public hosting solves local-file origin restrictions; it cannot bypass a network or region that blocks Binance. If Binance is unreachable from the device opening the page, the dashboard will show a connection error.
