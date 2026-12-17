# BTC CTA Dashboard (GitHub Pages)

This folder is a static GitHub Pages build of the dashboard. It reads Binance USDⓈ-M public market endpoints from the visitor's browser; no API key or account data is used.

## Publish

1. Push the contents of this folder to the repository's `main` branch.
2. In the repository, open **Settings → Pages**.
3. Under **Build and deployment**, choose **Deploy from a branch**, select `main` and `/ (root)`, then save.
4. GitHub will show the public URL in **Settings → Pages** after the first build completes.

The public URL typically follows `https://<username>.github.io/<repository>/`. The repository must be public when using GitHub Free.

## Data access

The dashboard calls Binance's public futures endpoints directly. Public hosting solves local-file origin restrictions; it cannot bypass a network or region that blocks Binance. If Binance is unreachable from the device opening the page, the dashboard will show a connection error.
