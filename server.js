import express from "express";

const app = express();
app.use(express.json());

const ODDS_API_KEY = process.env.ODDS_API_KEY;
const TG_TOKEN = process.env.TG_BOT_TOKEN;
const TG_CHAT_ID = process.env.TG_CHAT_ID;
const POLL_SECONDS = Number(process.env.POLL_SECONDS || 600);
const DEFAULT_BANKROLL = Number(process.env.BANKROLL_MXN || 600);
const NEWS_FEED_URL = process.env.NEWS_FEED_URL || "";
const INJURY_MAX_AGE_MIN = Number(process.env.INJURY_MAX_AGE_MIN || 90);
const STRICT_VERIFIED = process.env.STRICT_VERIFIED !== "false";
const ENABLE_EVENT_PROPS = process.env.ENABLE_EVENT_PROPS === "true";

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

const BASE_MARKETS = "h2h,spreads";

const PROP_MARKETS_BY_SPORT = {
  basketball_nba: ["player_points", "player_rebounds", "player_assists"],
  americanfootball_nfl: ["player_pass_yds", "player_rush_yds", "player_reception_yds"],
};

function parseTimestampMs(val) {
  if (!val) return 0;
  const t = Date.parse(val);
  return Number.isNaN(t) ? 0 : t;
}

async function fetchContextNotes() {
  if (!NEWS_FEED_URL) return [];
  try {
    const r = await fetch(NEWS_FEED_URL);
    if (!r.ok) return [];
    const data = await r.json();
    return Array.isArray(data?.items) ? data.items : [];
  } catch (e) {
    console.error("Context feed error:", e.message);
    return [];
  }
}

function normalizeEventKey(s) {
  return String(s || "").trim().toLowerCase();
}

function resolveContext(game, feedItems) {
  const matchLabel = `${game.away_team} @ ${game.home_team}`;
  const key = normalizeEventKey(matchLabel);
  const cached = contextCache.get(key);

  const feedMatch = feedItems.find((it) => {
    const ev = normalizeEventKey(it.event || it.eventKey);
    return (
      ev === key ||
      (ev.includes(normalizeEventKey(game.home_team)) &&
        ev.includes(normalizeEventKey(game.away_team)))
    );
  });

  const maxAgeMs = INJURY_MAX_AGE_MIN * 60 * 1000;
  const now = Date.now();

  let source = null;
  let updatedAtMs = 0;

  if (cached?.updatedAt) {
    source = cached;
    updatedAtMs = cached.updatedAt;
  }
  if (feedMatch) {
    const feedTs = parseTimestampMs(feedMatch.updatedAt) || (feedMatch.verified ? now : 0);
    if (feedTs >= updatedAtMs) {
      source = feedMatch;
      updatedAtMs = feedTs;
    }
  }

  const ageMin = updatedAtMs ? Math.round((now - updatedAtMs) / 60000) : null;
  const isFresh = Boolean(source && updatedAtMs > 0 && now - updatedAtMs <= maxAgeMs);

  return {
    matchLabel,
    isFresh,
    ageMin,
    injuriesBySide: {
      home: Array.isArray(source?.injuriesBySide?.home) ? source.injuriesBySide.home : [],
      away: Array.isArray(source?.injuriesBySide?.away) ? source.injuriesBySide.away : [],
    },
    restBySide: {
      home: Number(source?.restBySide?.home ?? 0),
      away: Number(source?.restBySide?.away ?? 0),
    },
  };
}

function evaluatePickContext({ game, ctx, outcome }) {
  const homeLower = normalizeEventKey(game.home_team);
  const awayLower = normalizeEventKey(game.away_team);
  const ref = normalizeEventKey(outcome.description || outcome.name);

  let side = null;
  if (ref.includes(homeLower) || outcome.name === game.home_team) side = "home";
  else if (ref.includes(awayLower) || outcome.name === game.away_team) side = "away";

  const reasons = [];
  let score = 0;
  let hasCriticalOut = false;

  if (side === "home") {
    score += 10;
    reasons.push("Localía confirmada");
  } else if (side === "away") {
    reasons.push("Visitante");
  }

  const sideInjuries = side ? ctx.injuriesBySide[side] : [];
  const oppSide = side === "home" ? "away" : side === "away" ? "home" : null;
  const oppInjuries = oppSide ? ctx.injuriesBySide[oppSide] : [];

  if (sideInjuries.length >= 2) {
    hasCriticalOut = true;
    score -= 25;
    reasons.push(`Bajas críticas propias: ${sideInjuries.slice(0, 3).join(", ")}`);
  } else if (sideInjuries.length === 1) {
    score -= 8;
    reasons.push(`Baja propia: ${sideInjuries[0]}`);
  } else if (ctx.isFresh) {
    reasons.push("Sin bajas clave propias");
  }

  if (oppInjuries.length >= 1) {
    score += 8;
    reasons.push(`Baja rival: ${oppInjuries.slice(0, 2).join(", ")}`);
  }

  if (side) {
    const rest = ctx.restBySide[side] || 0;
    if (rest >= 1) {
      score += 10;
      reasons.push(`Descanso (+${rest}d)`);
    } else if (rest <= -1) {
      score -= 12;
      reasons.push(`Desgaste (${rest}d)`);
    }
  }

  if (ctx.isFresh) {
    reasons.push(`Parte actualizado hace ${ctx.ageMin}m`);
  } else {
    reasons.push("Parte NO verificado/caducado");
  }

  const verified = ctx.isFresh && !hasCriticalOut && score >= 8;
  return { side, verified, hasCriticalOut, score, reasons };
}

function calcStake({ bankroll, edgePct, pickCtx }) {
  const unitSize = Number(bankroll) / 10; // $600 -> $60
  let units = 0;

  if (pickCtx.hasCriticalOut) {
    units = 0;
  } else if (edgePct >= 16 && pickCtx.verified) {
    units = 2.0;
  } else if (edgePct >= 11 && pickCtx.verified) {
    units = 1.5;
  } else if (edgePct >= 8 && pickCtx.verified) {
    units = 1.0;
  }

  return {
    unitSize,
    units,
    amountMxn: Number((units * unitSize).toFixed(2)),
  };
}

function formatPickLabel(marketKey, outcome) {
  if (marketKey === "h2h") return `Derecha Ganador: ${outcome.name}`;
  if (marketKey === "spreads") {
    const pt = outcome.point > 0 ? `+${outcome.point}` : outcome.point;
    return `Derecha Spread: ${outcome.name} ${pt}`;
  }
  const player = outcome.description ? `${outcome.description} ` : "";
  const unitMap = {
    player_points: "pts",
    player_rebounds: "reb",
    player_assists: "ast",
    player_pass_yds: "yds pase",
    player_rush_yds: "yds tierra",
    player_reception_yds: "yds recepción",
  };
  const unit = unitMap[marketKey] || marketKey;
  return `Derecha Prop: ${player}${outcome.name} ${outcome.point} ${unit}`;
}

async function sendTelegram(text) {
  if (!TG_TOKEN || !TG_CHAT_ID) return { ok: false, error: "Missing TG credentials" };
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
  res.json({
    ok: true,
    mode: "STRAIGHTS_ONLY",
    bankroll: DEFAULT_BANKROLL,
    unitSize: DEFAULT_BANKROLL / 10,
    strictVerified: STRICT_VERIFIED,
    enableEventProps: ENABLE_EVENT_PROPS,
    injuryMaxAgeMin: INJURY_MAX_AGE_MIN,
  })
);

app.post("/api/context", (req, res) => {
  const {
    eventKey,
    injuriesBySide = { home: [], away: [] },
    restBySide = { home: 0, away: 0 },
  } = req.body;
  if (!eventKey) return res.status(400).json({ error: "Falta eventKey" });
  const key = normalizeEventKey(eventKey);
  contextCache.set(key, {
    injuriesBySide: {
      home: Array.isArray(injuriesBySide?.home) ? injuriesBySide.home : [],
      away: Array.isArray(injuriesBySide?.away) ? injuriesBySide.away : [],
    },
    restBySide: {
      home: Number(restBySide?.home ?? 0),
      away: Number(restBySide?.away ?? 0),
    },
    updatedAt: Date.now(),
  });
  res.json({ ok: true, eventKey, expiresInMin: INJURY_MAX_AGE_MIN });
});

app.get("/verify-status", async (_req, res) => {
  if (!ODDS_API_KEY) return res.status(400).json({ ok: false, error: "Falta ODDS_API_KEY" });
  const feedItems = await fetchContextNotes();
  const report = [];

  for (const sportKey of ["basketball_nba", "americanfootball_nfl"]) {
    const url =
      `https://api.the-odds-api.com/v4/sports/${sportKey}/odds` +
      `?apiKey=${ODDS_API_KEY}&regions=us&markets=h2h&oddsFormat=american`;
    const r = await fetch(url);
    const games = r.ok ? await r.json() : [];
    for (const g of (games || []).slice(0, 8)) {
      const ctx = resolveContext(g, feedItems);
      report.push({
        sportKey,
        id: g.id,
        match: ctx.matchLabel,
        commenceTime: g.commence_time,
        verifiedFresh: ctx.isFresh,
        ageMin: ctx.ageMin,
        injuriesBySide: ctx.injuriesBySide,
      });
    }
  }
  res.json({ ok: true, strictVerified: STRICT_VERIFIED, enableEventProps: ENABLE_EVENT_PROPS, report });
});

function collectGroupedMarkets(bookmakers = []) {
  const grouped = new Map();
  for (const bm of bookmakers) {
    for (const m of bm.markets || []) {
      for (const o of m.outcomes || []) {
        const key = `${m.key}|${o.name}|${o.description || ""}|${o.point ?? ""}`;
        if (!grouped.has(key)) grouped.set(key, { marketKey: m.key, outcome: o, entries: [] });
        grouped.get(key).entries.push({ price: o.price, book: bm.title });
      }
    }
  }
  return grouped;
}

async function evaluateAndAlertGrouped({ game, ctx, grouped, now }) {
  for (const [key, item] of grouped.entries()) {
    if (item.entries.length < 3) continue;
    const sorted = [...item.entries].sort((a, b) => a.price - b.price);
    const min = sorted[0];
    const max = sorted[sorted.length - 1];
    const medOdds = median(sorted.map((x) => x.price));

    const pMax = impliedProb(max.price);
    const pMed = impliedProb(medOdds);
    const edgePct = pMax > 0 ? ((pMed - pMax) / pMax) * 100 : 0;
    if (edgePct < 8) continue;

    const pickCtx = evaluatePickContext({ game, ctx, outcome: item.outcome });
    if (STRICT_VERIFIED && !pickCtx.verified) continue;

    const stake = calcStake({ bankroll: DEFAULT_BANKROLL, edgePct, pickCtx });
    if (stake.units <= 0) continue;

    const alertKey = `straight|${game.id}|${key}|${max.price}`;
    if (now - (sentAlerts.get(alertKey) || 0) < 45 * 60 * 1000) continue;
    sentAlerts.set(alertKey, now);

    await sendTelegram(
      `<b>CazaMomios DERECHA VERIFICADA</b>\n` +
        `<b>${ctx.matchLabel}</b>\n` +
        `<b>${formatPickLabel(item.marketKey, item.outcome)}</b>\n` +
        `Mejor: <b>${max.price}</b> (${max.book}) | Mediana: <b>${medOdds}</b> | Mín: <b>${min.price}</b>\n` +
        `Edge: <b>${edgePct.toFixed(1)}%</b> | Score: <b>${pickCtx.score}</b>\n` +
        `Revisión: ${pickCtx.reasons.join(" · ")}\n` +
        `Stake: <b>${stake.units}u ($${stake.amountMxn} MXN)</b>`
    );
  }
}

async function fetchEventProps(sportKey, eventId) {
  const markets = (PROP_MARKETS_BY_SPORT[sportKey] || []).join(",");
  if (!markets) return null;
  const url =
    `https://api.the-odds-api.com/v4/sports/${sportKey}/events/${eventId}/odds` +
    `?apiKey=${ODDS_API_KEY}&regions=us&markets=${markets}&oddsFormat=american`;
  const r = await fetch(url);
  if (!r.ok) {
    console.error(`Event props error (${sportKey}/${eventId}): ${r.status}`);
    return null;
  }
  return r.json();
}

async function scanLoop() {
  if (!ODDS_API_KEY) return;
  const feedItems = await fetchContextNotes();
  const now = Date.now();
  const minLeadMs = 10 * 60 * 1000;

  for (const sportKey of ["basketball_nba", "americanfootball_nfl"]) {
    try {
      const url =
        `https://api.the-odds-api.com/v4/sports/${sportKey}/odds` +
        `?apiKey=${ODDS_API_KEY}&regions=us&markets=${BASE_MARKETS}&oddsFormat=american`;
      const r = await fetch(url);
      if (!r.ok) {
        console.error(`Odds API error (${sportKey}): ${r.status}`);
        continue;
      }
      const games = await r.json();
      console.log(`Scan ${sportKey}: ${Array.isArray(games) ? games.length : 0} juegos`);

      for (const g of games || []) {
        const startMs = parseTimestampMs(g.commence_time);
        if (startMs && startMs - now < minLeadMs) continue;

        const ctx = resolveContext(g, feedItems);
        if (STRICT_VERIFIED && !ctx.isFresh) continue;

        const baseGrouped = collectGroupedMarkets(g.bookmakers);
        await evaluateAndAlertGrouped({ game: g, ctx, grouped: baseGrouped, now });

        if (ENABLE_EVENT_PROPS && g.id) {
          const evData = await fetchEventProps(sportKey, g.id);
          if (evData?.bookmakers) {
            const propGrouped = collectGroupedMarkets(evData.bookmakers);
            await evaluateAndAlertGrouped({ game: g, ctx, grouped: propGrouped, now });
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
  console.log(
    `Proxy activo en :${port} | Bank: $${DEFAULT_BANKROLL} | STRICT_VERIFIED=${STRICT_VERIFIED} | PROPS=${ENABLE_EVENT_PROPS}`
  );
  scanLoop();
  setInterval(scanLoop, POLL_SECONDS * 1000);
});
