# gapday

**Wall St. closes. The chain doesn't.** The [GAPDAY](https://gapday.xyz) weekend gap board in your terminal.

Stock tokens on Robinhood Chain keep trading after the NYSE closes. GAPDAY tracks those weekend moves on-chain, freezes the chain's call the night before the open, and scores it against the real open. This CLI reads the same public API as the website.

```sh
npx gapday              # biggest moves right now
npx gapday NVDA         # one stock: chain vs. official, last gap, largest trades
npx gapday verdict      # last weekend: the chain's call vs. the real open
npx gapday proof        # latest indexed block, last swap, contracts read
```

Options: `--top=N` (rows on the board, default 15), `--json` (raw API output), `--no-color` (or set `NO_COLOR`).

Needs Node 18 or newer. No dependencies, read-only, no account and no wallet needed. Stocks with thin on-chain data are hidden from the board, and every price carries its confidence (`high`, `medium`, `low`).

- Website: https://gapday.xyz
- Source code and API docs: https://github.com/gapdayxyz/gapday

Points only. Not investment advice. Not affiliated with Robinhood. Stock tokens are not available to US persons.
