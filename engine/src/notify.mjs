// Optional Telegram alerts: big weekend gaps and settled results. Silent when not configured.
import { config } from "./config.mjs";
import { meta } from "./db.mjs";

async function telegram(text) {
  if (!config.telegramToken || !config.telegramChat) return false;
  const r = await fetch(`https://api.telegram.org/bot${config.telegramToken}/sendMessage`, {
    method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(10000),
    body: JSON.stringify({ chat_id: config.telegramChat, text, disable_web_page_preview: true }),
  });
  return r.ok;
}

const fmt = (x) => `${x > 0 ? "+" : ""}${x.toFixed(2)}%`;

export function makeNotifier(ctx) {
  return {
    async gaps(boardData) {
      if (boardData.phase !== "weekend") return;
      for (const s of boardData.stocks) {
        if (s.gapPct == null || Math.abs(s.gapPct) < config.alertGapPct || s.chain?.confidence === "low") continue;
        const key = `alert_${boardData.cycle.id}_${s.symbol}`;
        const last = Number(meta.get(ctx.db, key) || 0);
        if (Math.abs(s.gapPct) < last + 1) continue; // re-alert only when the gap widens by another point
        meta.set(ctx.db, key, Math.floor(Math.abs(s.gapPct)));
        await telegram(`${s.symbol} is ${fmt(s.gapPct)} vs Friday close on chain ($${s.chain.price.toFixed(2)}, ${s.chain.trades} trades).`).catch(() => {});
      }
    },
    async settled(cycle, rows) {
      const called = rows.filter((r) => r.chainGap != null && r.confidence !== "low");
      if (!called.length) return;
      const hits = called.filter((r) => r.directionHit).length;
      const top = [...called].sort((a, b) => Math.abs(b.actualGap) - Math.abs(a.actualGap)).slice(0, 5)
        .map((r) => `${r.symbol}: chain ${fmt(r.chainGap * 100)} · actual ${fmt(r.actualGap * 100)} ${r.directionHit ? "✓" : "✕"}`);
      await telegram(`Open ${cycle.id}: the chain called ${hits}/${called.length} directions.\n${top.join("\n")}`).catch(() => {});
    },
  };
}
