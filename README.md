# BTC CTA Dashboard (GitHub Pages)

This folder is a static GitHub Pages build of the dashboard. It reads Binance USDⓈ-M public market endpoints from the visitor's browser; no API key or account data is used.

## Publish

1. Create a GitHub repository and upload the contents of this folder to its `main` branch.
2. In the repository, open **Settings → Pages** and set the source to **GitHub Actions**.
3. The included workflow publishes the site on every push to `main`. GitHub will show the public URL in **Settings → Pages** and in the workflow deployment.

The public URL typically follows `https://<username>.github.io/<repository>/`. The repository must be public when using GitHub Free.

## Data access

The dashboard calls Binance's public futures endpoints directly. Public hosting solves local-file origin restrictions; it cannot bypass a network or region that blocks Binance. If Binance is unreachable from the device opening the page, the dashboard will show a connection error.
