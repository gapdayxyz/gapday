# GAPDAY engine

The engine behind [gapday.xyz](https://gapday.xyz). It measures how tokenized stocks on Robinhood Chain move while the US market is closed, compares that with the next official open, and runs a points-only prediction game with a leaderboard and result cards. It also serves the website in `../web`.

*Bahasa Indonesia: [README.id.md](README.id.md).*

## Run it

```sh
npm install
cp .env.example .env   # optional: ADMIN_TOKEN, SITE_URL, ...
npm start              # site + API on http://127.0.0.1:8787
npm test               # 24 tests
```

Needs Node 22.13 or newer (it uses the SQLite module built into Node, so there is no separate database).

On the first run the engine:
1. Loads the 205 stock tokens from the public Robinhood token registry.
2. Finds every Uniswap v4 stock/USDG and stock/ETH pool by scanning the whole chain (about 13,000 pools).
3. Backfills swaps for `BACKFILL_DAYS` days (default 9).

That first run takes about 40 minutes. Everything is stored in `data/engine.db`, so later runs resume where they stopped. After that the engine polls every 5 seconds.

## How it works

| Part | File | What it does |
|---|---|---|
| Market calendar | `src/calendar.mjs` | NYSE hours (New York time, DST aware), holidays and half days for 2026–2027. A "cycle" is the gap between one close and the next open (a weekend or a holiday). |
| Official data | `src/robinhood.mjs` | `api.robinhood.com/rhj/assets` (token list, multipliers) and `/rhj/prices` (bid/ask per token) |
| Chain indexer | `src/indexer.mjs` | Uniswap v4 PoolManager `Initialize` and `Swap` events, split automatically when the RPC rejects a range (10k log limit) |
| Pricing | `src/pricing.mjs` | Price from `sqrtPriceX96`, outlier-resistant VWAP (drops prices beyond 3 MAD), junk-pool filter (±20% of the reference), confidence score |
| Cycles | `src/cycles.mjs` | Close, lock and open snapshots, settlement, the gap board, stock detail, chart series, order flow, replay |
| Game | `src/game.mjs` | Wallet-signed predictions (EOA and smart wallets), points, leaderboard |
| Cards | `src/card.mjs` | 1200×630 SVG result cards for previews and X |
| Signals | `src/signals.mjs` | Volume spikes, whales, momentum and chain vs. Wall Street dislocations, checked every 30 s |
| Catalysts | `src/catalysts.mjs` | Earnings and US macro events from the public Nasdaq calendar, flagged when they fall inside a gap |
| Crypto link | `src/cryptolink.mjs` | On-chain ETH price, and each stock's correlation and beta to ETH |
| Alerts | `src/notify.mjs` | Optional Telegram alerts |
| API | `src/api.mjs` | Every route below, plus static files, security headers and compression |

### One cycle

1. **Close** (4:00 PM ET, or 1:00 PM on half days): official price snapshot per token. If the engine was down at that moment, it uses the chain VWAP of the 15 minutes before the close (`source: "chain"`).
2. **Weekend** (phase `weekend`): the gap board is live and predictions are open.
3. **Lock** (8:00 PM ET the evening before the open): predictions lock and the chain's call is taken from the VWAP at that moment.
4. **Open** (9:30 AM ET + 1 minute): official snapshot, then settlement: chain gap vs. real gap, and every prediction is scored.

All prices are compared per **token** (multipliers included), so dividends don't distort the gap.

## API

All responses are JSON. Percentages are already in percent (`1.8` means 1.8%). Times are epoch milliseconds.

| Method | Path | Returns |
|---|---|---|
| GET | `/api/health` | Indexer status (lag in seconds), pool count |
| GET | `/api/status` | `phase` (`trading` / `weekend` / `locked`), `secondsToNext`, `nextEventAt`, `cycle`, `lastSettled` |
| GET | `/api/board` | `stocks[]`: symbol, name, `official`, `fridayClose`, `chain` {price, trades, volumeUsd, confidence}, `gapPct`, `premiumPct`, `crowd` |
| GET | `/api/stock/:symbol` | Board data plus 15-minute `series`, `refs` (close/lock/open), `largestTrades24h`, `history` |
| GET | `/api/results/latest`, `/api/results/:cycle` | Settlement summary and per-stock chain gap vs. actual gap |
| GET | `/api/cycles` | Settled cycles |
| GET | `/api/history` | Chain accuracy per settled weekend (track record) |
| GET | `/api/stats`, `/api/sparks`, `/api/tape` | Counters, sparklines, latest trades |
| GET | `/api/series?symbols=SPY,NVDA&range=1d` | Price, OHLC candles and volume per bucket, plus `session` (Wall Street open or not) (`1h`, `4h`, `1d`, `3d`, `1w`; up to 4 stocks) |
| GET | `/api/flow?window=3600` | Buy vs. sell flow (900, 3600, 14400 or 86400 seconds) |
| GET | `/api/replay/latest`, `/api/replay/:cycle` | Frame-by-frame replay of a weekend |
| GET | `/api/signals?type=&symbol=` | Detected signals (kept for 7 days) |
| GET | `/api/catalysts` | Upcoming catalysts with a `gapRisk` flag |
| GET | `/api/crypto` | ETH price and stock/ETH correlation |
| GET | `/api/proof` | Latest indexed block, last swap tx, contracts read, coverage and data sources |
| GET | `/api/leaderboard?cycle=` | Wallet, points, hits, hit rate, plus `benchmark`: the chain scored as a player with the same rules |
| GET | `/api/calendar.ics` | Calendar feed (subscribe with `webcal://`): when calls open and when the verdict lands, ~10 weeks ahead. `?once=1` downloads just the coming gap |
| GET | `/api/predict/message?wallet=&symbol=&gapBps=` | Message to sign, plus `issued` |
| POST | `/api/predict` | `{wallet, symbol, gapBps, issued, signature}` |
| GET | `/api/predictions/:wallet` | One wallet's predictions |
| GET | `/api/card/latest.svg`, `/api/card/:cycle.svg` | Result card (1200×630) |
| POST | `/api/admin/jobs`, `/api/admin/replay/:cycle`, `/api/admin/backfill` | Admin jobs (header `x-admin-token`; disabled when `ADMIN_TOKEN` is empty) |
| GET | `/api/admin/state` | Internal state and recent events (admin) |
| GET | `/api/admin/visits?days=14` | Visitor counts: daily unique visitors, page views, sources (admin) |

### Making a prediction

1. Connect a wallet, pick a stock and set the gap (for example +1.25% → `gapBps = 125`).
2. `GET /api/predict/message?wallet=0x..&symbol=NVDA&gapBps=125` returns `message` and `issued`.
3. The wallet signs `message` (`personal_sign`).
4. `POST /api/predict` with `{wallet, symbol, gapBps, issued, signature}`.

One prediction per stock per cycle, editable until the lock. Points: 50 for the right direction, plus up to 100 for closeness (0 when off by 5 percentage points or more). Points only, no money.

## Limits

- Weekend liquidity can be thin. Every price has a `confidence` (`high` / `medium` / `low`); the site labels `low` as thin data and keeps it out of sector averages.
- Venues other than Uniswap v4 are not indexed yet.
- NYSE holidays are written out through 2027; add new ones with `EXTRA_HOLIDAYS`.
- Stock tokens are not available to US persons.

## Security and reliability

- Malformed requests get a 400; background errors cannot crash the process.
- Startup steps (registry, quotes, pools, index) retry automatically when the RPC or API fails.
- Rate limiting on `/api/*`. Behind a reverse proxy, set `TRUST_PROXY=1` so the client IP comes from the last `X-Forwarded-For` hop.
- Security headers on every response: Content-Security-Policy (scripts from the same origin only), X-Frame-Options `SAMEORIGIN`, nosniff, Referrer-Policy, Permissions-Policy, COOP/CORP. HSTS turns on when `SITE_URL` uses https.
- Brotli/gzip for HTML, JS, CSS and JSON. Asset links carry a content hash computed by the server, so they are cached for a year as `immutable`; HTML is `no-store`.
- `robots.txt`, `sitemap.xml`, canonical URL and absolute share-image URLs are enabled by `SITE_URL`.

## Settings

See [`.env.example`](.env.example). Production adds `SITE_URL=https://gapday.xyz`, `REPO_URL=https://github.com/gapdayxyz/gapday` and `TRUST_PROXY=1`.
