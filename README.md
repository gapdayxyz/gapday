<p align="center"><a href="https://gapday.xyz"><img src=".github/banner.png" alt="GAPDAY: Wall St. closes. The chain doesn't." width="100%"></a></p>

<p align="center">
  <a href="https://gapday.xyz"><b>gapday.xyz</b></a> ·
  <a href="https://gapday.xyz/api/proof">live proof (JSON)</a> ·
  <a href="engine/README.md">API docs</a>
</p>

<p align="center">
  <a href="https://github.com/gapdayxyz/gapday/actions/workflows/test.yml"><img src="https://github.com/gapdayxyz/gapday/actions/workflows/test.yml/badge.svg" alt="tests"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A522.13-111111" alt="Node 22.13+">
  <img src="https://img.shields.io/badge/chain-Robinhood%20Chain%204663-e5262a" alt="Robinhood Chain 4663">
  <a href="https://www.npmjs.com/package/gapday"><img src="https://img.shields.io/npm/v/gapday?label=npx%20gapday&color=e5262a" alt="npm"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-111111" alt="MIT license"></a>
</p>

# GAPDAY

The NYSE closes at 4:00 PM on Friday. Stock tokens on Robinhood Chain keep trading all weekend. GAPDAY tracks those weekend moves live, freezes the chain's call on Sunday night, and checks it against the real Monday open.

![GAPDAY home: Wall St. closes. The chain doesn't.](.github/screens/hero.png)

## What's on the site

| | |
|---|---|
| **Heatmap**: every stock token grouped by sector, sized by on-chain volume, colored by the move since the close. Thin-data stocks are greyed out. | ![Heatmap](.github/screens/heat.png) |
| **Chart**: on-chain candles or lines with volume for up to 4 stocks, from 1 hour to 1 week, with the hours Wall Street is closed shaded and the close, lock and open marked. Built on TradingView Lightweight Charts™; drag, pinch and tap work on phones. | ![Chart](.github/screens/chart.png) |
| **Rewind**: replay the last weekend half an hour at a time. | ![Rewind](.github/screens/rewind.png) |
| **Verify**: the latest indexed block, the last swap read, the contracts, the data sources and the open API the page itself uses. | ![Verify](.github/screens/verify.png) |

Also: a live gap board, on-chain signals (volume spikes, whales, dislocations), earnings and macro catalysts, the weekly verdict (chain vs. real open), a points-only "Call Monday" game signed with your wallet, and a leaderboard.

## In your terminal

```sh
npx gapday            # biggest moves right now
npx gapday NVDA       # one stock: chain vs. official, last gap, largest trades
npx gapday verdict    # last weekend: the chain's call vs. the real open
npx gapday proof      # latest indexed block, last swap, contracts read
```

No dependencies, read-only. Source in [`cli/`](cli).

## How it works

- **Engine** (`engine/`): Node 22.13+, no framework, SQLite built into Node, `viem` for chain reads. It indexes Uniswap v4 `Initialize`/`Swap` events, prices every stock token with an outlier-resistant VWAP and a confidence score, and settles each weekend or holiday gap against the official open. It also serves the website and a public JSON API.
- **Web** (`web/`): static HTML, CSS and vanilla JS modules. No build step.
- **CLI** (`cli/`): the `gapday` npm package, a terminal client for the same public API.

Details, every endpoint and the scoring rules are in [`engine/README.md`](engine/README.md).

## Run locally

```sh
cd engine
npm install
npm start        # site + API on http://127.0.0.1:8787
npm test
```

The first run scans the whole chain for pools and backfills swaps, which takes about 40 minutes. Everything is stored in `engine/data/engine.db`, so later runs resume where they stopped. Settings are in [`engine/.env.example`](engine/.env.example).

## Running it in production

- `ops/backup.mjs`: consistent daily snapshot of the SQLite database (gzipped, last 7 kept), run by a systemd timer.
- `ops/watchdog.sh`: health check every 2 minutes; restarts the engine if the API stops answering or the indexer is stuck for 15 minutes, with an optional Telegram alert.
- Visitor counts are privacy-friendly: no cookies, no third party, no stored IPs (daily-salted hashes). See [/privacy](https://gapday.xyz/privacy).

## Verify it yourself

Every number on the site comes from on-chain swaps or public quotes. Open [`/api/proof`](https://gapday.xyz/api/proof) or the site's **Verify** section for the latest indexed block, the last swap transaction (with an explorer link), the contracts that are read and the data sources. The page renders from the same public API, so you can check any number against it.

## Notes

- Points only. No wagers, no token sale, nothing here is investment advice.
- Stock tokens are not available to US persons.
- Not affiliated with Robinhood, NYSE or any exchange.
- MIT licensed. The hero photo is by Anastasiya Badun on Unsplash (see `web/assets/CREDITS.txt`).
