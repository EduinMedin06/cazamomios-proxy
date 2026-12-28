import express from "express";

const app = express();
app.use(express.json());

const ODDS_API_KEY = process.env.ODDS_API_KEY;
const TG_TOKEN = process.env.TG_BOT_TOKEN;
const TG_CHAT_ID = process.env.TG_CHAT_ID;
const POLL_SECONDS = Number(process.env.POLL_SECONDS || 300);
const DEFAULT_BANKROLL = Number(process.env.BANKROLL_MXN || 600);
const NEWS_FEED_URL = process.env.NEWS_FEED_URL || "";

const sentAlerts = new Map();
const contextCache = new Map();

const impliedProb = (odds) =>
  odds > 0 ? 100 / (odds + 100) : Math.abs(odds) / (Math.abs(odds) + 100);

function median(values) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 !== 0 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

async function fetchContextNotes() {
  if (!NEWS_FEED_URL) return [];
  try {
    const r = await fetch(NEWS_FEED_URL);
    if (!r.ok) return [];
    const data = await r.json();
    return Array.isArray(data?.items) ? data.items : [];
  } catch {
    return [];
  }
}

function evaluateContext({ injuriesOut = [], restEdge = 0, homeEdge = 0, patternMatch = true }) {
  const reasons = [];
  let score = 0;

  const hasCriticalOut = injuriesOut.length >= 2;
  if (hasCriticalOut) {
    reasons.push(`Bajas multiples (${injuriesOut.slice(0, 3).join(", ")})`);
    score -= 15;
  } else if (injuriesOut.length === 1) {
    reasons.push(`Baja en radar: ${injuriesOut[0]}`);
    score -= 5;
  }

  if (restEdge >= 1) {
    reasons.push(`Descanso (+${restEdge}d)`);
    score += 15;
  } else if (restEdge <= -1) {
    reasons.push(`Desgaste (${restEdge}d)`);
    score -= 15;
  }

  if (homeEdge > 0) {
    reasons.push("Localia a favor");
    score += 10;
  }

  if (patternMatch) {
    reasons.push("Patron activo");
    score += 15;
  }

  const verifiedContext = score >= 15 && !hasCriticalOut;
  return { score, verifiedContext, hasCriticalOut, reasons };
}

function calcStake({ bankroll, edgePct, ctx }) {
  const unitSize = Number(bankroll) / 10; // $600 -> $60
  let units = 0;

  if (ctx.hasCriticalOut) {
    units = edgePct >= 10 ? 0.5 : 0;
  } else if (edgePct >= 18 && ctx.verifiedContext) {
    units = 2.0;
  } else if (edgePct >= 12 && ctx.verifiedContext) {
    units = 1.5;
  } else if (edgePct >= 8) {
    units = ctx.verifiedContext ? 1.0 : 0.5;
  }

  return {
    unitSize,
    units,
    amountMxn: Number((units * unitSize).toFixed(2)),
  };
}

async function sendTelegram(text) {
  if (!TG_TOKEN || !TG_CHAT_ID) {
    console.error("Telegram skipped: falta TG_BOT_TOKEN o TG_CHAT_ID");
    return { ok: false, error: "Missing TG credentials" };
  }

  const r = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: TG_CHAT_ID, text, parse_mode: "HTML" }),
  });

  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.ok) {
    console.error("Telegram error:", JSON.stringify(data));
    return { ok: false, data };
  }
  return { ok: true, data };
}

app.get("/health", (_req, res) =>
  res.json({ ok: true, bankroll: DEFAULT_BANKROLL, unitSize: DEFAULT_BANKROLL / 10 })
);

app.get("/test-tg", async (_req, res) => {
  const result = await sendTelegram(
    `<b>CazaMomios</b>: prueba de conexión OK\nBank: $${DEFAULT_BANKROLL} | 1u = $${DEFAULT_BANKROLL / 10}`
  );
  res.status(result.ok ? 200 : 500).json(result);
});

app.get("/debug-scan", async (_req, res) => {
  if (!ODDS_API_KEY) {
    return res.status(400).json({ ok: false, error: "Falta ODDS_API_KEY" });
  }
  const summary = [];
  for (const sportKey of ["basketball_nba", "americanfootball_nfl"]) {
    const url =
      `https://api.the-odds-api.com/v4/sports/${sportKey}/odds` +
      `?apiKey=${ODDS_API_KEY}&regions=us&markets=h2h&oddsFormat=american`;
    const r = await fetch(url);
    const remaining = r.headers.get("x-requests-remaining");
    const body = await r.json().catch(() => ({}));
    summary.push({
      sportKey,
      status: r.status,
      remainingRequests: remaining,
      gamesCount: Array.isArray(body) ? body.length : 0,
      error: Array.isArray(body) ? null : body,
    });
  }
  res.json({
    ok: true,
    hasTgToken: Boolean(TG_TOKEN),
    hasTgChatId: Boolean(TG_CHAT_ID),
    pollSeconds: POLL_SECONDS,
    summary,
  });
});

app.post("/api/context", (req, res) => {
  const { eventKey, injuriesOut = [], restEdge = 0, homeEdge = 0, patternMatch = true } = req.body;
  if (!eventKey) return res.status(400).json({ error: "Falta eventKey" });
  contextCache.set(eventKey.toLowerCase(), {
    injuriesOut,
    restEdge,
    homeEdge,
    patternMatch,
    updatedAt: Date.now(),
  });
  res.json({ ok: true, eventKey });
});

app.get("/api/odds/:sport", async (req, res) => {
  try {
    const map = { nfl: "americanfootball_nfl", nba: "basketball_nba" };
    const sportKey = map[req.params.sport];
    if (!sportKey) return res.status(400).json({ error: "Usa nba o nfl" });

    const url =
      `https://api.the-odds-api.com/v4/sports/${sportKey}/odds` +
      `?apiKey=${ODDS_API_KEY}&regions=us,eu&markets=h2h,spreads,totals&oddsFormat=american`;
    const r = await fetch(url);
    const data = await r.json();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/check-outlier", async (req, res) => {
  const {
    event,
    market,
    calienteOdds,
    marketMedianOdds,
    bankroll = DEFAULT_BANKROLL,
    minEdgePct = 8,
    injuriesOut,
    restEdge,
    homeEdge,
    patternMatch = true,
  } = req.body;

  const cached = contextCache.get(String(event || "").toLowerCase()) || {};
  const ctx = evaluateContext({
    injuriesOut: injuriesOut ?? cached.injuriesOut ?? [],
    restEdge: restEdge ?? cached.restEdge ?? 0,
    homeEdge: homeEdge ?? cached.homeEdge ?? 0,
    patternMatch: patternMatch ?? cached.patternMatch ?? true,
  });

  const pCal = impliedProb(Number(calienteOdds));
  const pMkt = impliedProb(Number(marketMedianOdds));
  const edgePct = ((pMkt - pCal) / pCal) * 100;
  const stake = calcStake({ bankroll, edgePct, ctx });

  const passesFilter = edgePct >= Number(minEdgePct) && stake.units > 0;
  const key = `${event}|${market}|${calienteOdds}`;
  const lastSent = sentAlerts.get(key) || 0;
  const cooldownMs = 20 * 60 * 1000;

  if (passesFilter && Date.now() - lastSent > cooldownMs) {
    sentAlerts.set(key, Date.now());
    const statusTag = ctx.verifiedContext ? "CONTEXTO VERIFICADO" : "REVISAR BAJAS/RIESGO";
    await sendTelegram(
      `<b>CazaMomios Todo-en-Uno</b> [${statusTag}]\n` +
        `<b>${event}</b> (${market})\n` +
        `Caliente: <b>${calienteOdds}</b> vs Consenso: <b>${marketMedianOdds}</b>\n` +
        `Edge: <b>${edgePct.toFixed(1)}%</b> | Score: <b>${ctx.score}</b>\n` +
        `Factores: ${ctx.reasons.join(" · ") || "Sin notas"}\n` +
        `Mete <b>${stake.units}u ($${stake.amountMxn} MXN)</b> | Bank: $${bankroll} (1u = $${stake.unitSize})`
    );
  }

  res.json({ passesFilter, edgePct: Number(edgePct.toFixed(2)), context: ctx, ...stake });
});

async function scanLoop() {
  if (!ODDS_API_KEY) {
    console.error("Scan skipped: falta ODDS_API_KEY");
    return;
  }
  const feedItems = await fetchContextNotes();

  for (const sportKey of ["basketball_nba", "americanfootball_nfl"]) {
    try {
      const url =
        `https://api.the-odds-api.com/v4/sports/${sportKey}/odds` +
        `?apiKey=${ODDS_API_KEY}&regions=us&markets=h2h&oddsFormat=american`;
      const r = await fetch(url);
      if (!r.ok) {
        console.error(`Odds API error (${sportKey}): ${r.status} ${await r.text()}`);
        continue;
      }
      const games = await r.json();
      console.log(`Scan ${sportKey}: ${Array.isArray(games) ? games.length : 0} juegos`);

      for (const g of (games || []).slice(0, 8)) {
        const matchLabel = `${g.away_team} @ ${g.home_team}`;
        const cached = contextCache.get(matchLabel.toLowerCase()) || {};
        const feedMatch = feedItems.find((it) =>
          String(it.event || "").toLowerCase().includes(g.home_team.toLowerCase())
        );

        const ctx = evaluateContext({
          injuriesOut: cached.injuriesOut ?? feedMatch?.injuriesOut ?? [],
          restEdge: cached.restEdge ?? feedMatch?.restEdge ?? 0,
          homeEdge: cached.homeEdge ?? 1,
          patternMatch: cached.patternMatch ?? true,
        });

        const prices = [];
        for (const bm of g.bookmakers || []) {
          const h2h = bm.markets?.find((m) => m.key === "h2h");
          if (!h2h) continue;
          for (const o of h2h.outcomes || []) {
            prices.push({ name: o.name, price: o.price, book: bm.title });
          }
        }

        const byName = new Map();
        for (const p of prices) {
          if (!byName.has(p.name)) byName.set(p.name, []);
          byName.get(p.name).push(p);
        }

        for (const [name, list] of byName.entries()) {
          if (list.length < 3) continue;
          const sorted = [...list].sort((a, b) => a.price - b.price);
          const min = sorted[0];
          const max = sorted[sorted.length - 1];
          const medOdds = median(sorted.map((x) => x.price));

          const pMax = impliedProb(max.price);
          const pMed = impliedProb(medOdds);
          const edgePct = pMax > 0 ? ((pMed - pMax) / pMax) * 100 : 0;

          const stake = calcStake({ bankroll: DEFAULT_BANKROLL, edgePct, ctx });
          const alertKey = `scan|${g.id}|${name}|${max.price}`;

          if (
            edgePct >= 8 &&
            stake.units > 0 &&
            Date.now() - (sentAlerts.get(alertKey) || 0) > 30 * 60 * 1000
          ) {
            sentAlerts.set(alertKey, Date.now());
            await sendTelegram(
              `<b>Dispersión Filtrada</b>\n` +
                `${matchLabel}\n` +
                `Selección: <b>${name}</b>\n` +
                `Mejor: <b>${max.price}</b> (${max.book}) vs Mediana: <b>${medOdds}</b> | Mín: <b>${min.price}</b>\n` +
                `Edge est.: <b>${edgePct.toFixed(1)}%</b> | Contexto: ${ctx.reasons.join(" · ") || "Base"}\n` +
                `Sugerido: <b>${stake.units}u ($${stake.amountMxn} MXN)</b>`
            );
          }
        }
      }
    } catch (e) {
      console.error("Scan error:", e.message);
    }
  }
}

const port = process.env.PORT || 3001;
app.listen(port, () => {
  console.log(`Proxy activo en :${port} | Bank: $${DEFAULT_BANKROLL}`);
  scanLoop();
  setInterval(scanLoop, POLL_SECONDS * 1000);
});
