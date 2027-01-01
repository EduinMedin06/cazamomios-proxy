import express from "express";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const app = express();
app.use(express.json({ limit: "50kb" }));

const env = process.env;
const num = (name, def) => {
  const v = Number(env[name]);
  return env[name] !== undefined && env[name] !== "" && Number.isFinite(v) ? v : def;
};

const ODDS_API_KEY = env.ODDS_API_KEY;
const TG_TOKEN = env.TG_BOT_TOKEN;
const TG_CHAT_ID = env.TG_CHAT_ID;
const ADMIN_TOKEN = env.ADMIN_TOKEN || "";
const NEWS_FEED_URL = env.NEWS_FEED_URL || "";
const ODDS_BASE = env.ODDS_API_BASE || "https://api.the-odds-api.com/v4";
const TG_BASE = env.TG_API_BASE || "https://api.telegram.org";

const PROPLINE_API_KEY = env.PROPLINE_API_KEY || "";
const PROPLINE_BASE = env.PROPLINE_API_BASE || "https://api.prop-line.com/v1";
const PROPLINE_SPORT = { basketball_nba: "basketball_nba", americanfootball_nfl: "football_nfl",
  soccer_epl: "soccer_epl", soccer_la_liga: "soccer_la_liga", soccer_uefa_champions_league: "soccer_uefa_champions_league" };
const DC_ANY = "Cualquiera de los dos gana (sin empate)";
const LEAGUE_NAME = { soccer_epl: "Premier League", soccer_la_liga: "LaLiga", soccer_uefa_champions_league: "Champions League" };
const isSoccer = (sport) => String(sport || "").startsWith("soccer_");
const PROPLINE_INTERVAL_MIN = num("PROPLINE_INTERVAL_MIN", 20);
const PROPLINE_DAILY_BUDGET = num("PROPLINE_DAILY_BUDGET", 800); // el plan gratis anuncia 1000/día
// Solo casas de apuestas: las apps DFS y los exchanges distorsionan el consenso
const BOOKS = new Set(
  (env.BOOKMAKERS || "draftkings,fanduel,betmgm,caesars,williamhill_us,betrivers,bovada,betonlineag,pinnacle,fanatics,espnbet,hardrockbet,bet365,lowvig,mybookieag")
    .split(",").map((b) => b.trim().toLowerCase())
);

// OddsPapi: solo para saber cuánto paga Caliente. El plan gratis trae 250 consultas al mes
const ODDSPAPI_KEY = env.ODDSPAPI_KEY || env.ODDSPAPI_API_KEY || "";
const ODDSPAPI_BASE = env.ODDSPAPI_BASE || "https://api.oddspapi.io/v4";
const ODDSPAPI_DAILY_BUDGET = num("ODDSPAPI_DAILY_BUDGET", 8);
const ODDSPAPI_SPORT = {
  basketball_nba: { sportId: 11, tournamentId: 132, moneyline: 111 },
  americanfootball_nfl: { sportId: 14, tournamentId: 31, moneyline: 141 },
};

// Lector de Caliente.mx en Apify (no oficial). Tiene prioridad sobre OddsPapi si hay token
const APIFY_TOKEN = env.APIFY_TOKEN || "";
const LECTOR_URL = env.LECTOR_URL || "https://mibaowlaw--mexico-caliente-odds-mcp.apify.actor/mcp";
const LECTOR_DAILY_USD = num("LECTOR_DAILY_USD", 0.15); // el plan gratis de Apify trae 5 USD al mes
const LECTOR_COST = { search_events: 0.003, get_event_odds: 0.01 };

const ESPN_WEB_BASE = env.ESPN_WEB_BASE || "https://site.web.api.espn.com/apis/common/v3/sports";
const ESPN_SITE_BASE = env.ESPN_SITE_BASE || "https://site.api.espn.com/apis/site/v2/sports";
const LINEUP_MIN = num("LINEUP_MIN", 90); // desde cuántos minutos antes se busca la alineación
const DETAILS = env.DETAILED_ALERTS === "true"; // por defecto: solo los picks, sin explicación
const FINAL_KEY = "final2"; // cambiar el número reenvía una vez las fichas de partidos que no han empezado
const SOCCER_PREVIEW = env.SOCCER_PREVIEW === "true"; // por defecto solo se manda la ficha con alineación confirmada
const SOCCER_INTERVAL_MIN = num("SOCCER_INTERVAL_MIN", 9);
const POLL_SECONDS = num("POLL_SECONDS", 600);
const BANKROLL = num("BANKROLL_MXN", 600);
const UNIT = num("UNIT_MXN", 100);
const DAILY_MAX_UNITS = num("DAILY_MAX_UNITS", 3); // stop-loss diario: nunca arriesgar más de esto por día
const INJURY_MAX_AGE_MIN = num("INJURY_MAX_AGE_MIN", 90);
const STRICT_VERIFIED = env.STRICT_VERIFIED !== "false";
const ENABLE_EVENT_PROPS = env.ENABLE_EVENT_PROPS === "true";

const MAX_ALERTS_PER_CYCLE = num("MAX_ALERTS_PER_CYCLE", 3);
const MIN_EDGE_BASE = num("MIN_EDGE_BASE", 2); // % de valor esperado sin vig
const MIN_EDGE_PROP = num("MIN_EDGE_PROP", 4);
const MIN_BOOKS = num("MIN_BOOKS", 3);
const MAX_PROB = num("MAX_PROB", 0.8); // descarta favoritos que casi no pagan
const MIN_PROB = num("MIN_PROB", 0.65); // solo picks de alta probabilidad de consenso
// Si nada pasa los filtros, a partir de esta hora se manda 1 "mejor disponible" al día
const FALLBACK_ENABLED = env.FALLBACK_PICK !== "false";
const FALLBACK_HOUR = num("FALLBACK_HOUR", 15);
const FALLBACK_MIN_PROB = num("FALLBACK_MIN_PROB", 0.55);
const FALLBACK_UNITS = 0.5;
// Estilo de referencia: Over de jugador con momio cercano a parejo
const STYLE_MAX_PER_DAY = num("STYLE_MAX_PER_DAY", 2);
const STYLE_MIN_ODDS = num("STYLE_MIN_ODDS", -180);
const STYLE_MAX_ODDS = num("STYLE_MAX_ODDS", 130);
const STYLE_MIN_PROB = num("STYLE_MIN_PROB", 0.55); // abajo de esto es casi un volado
const STYLE_UNITS = 0.5;
const COOLDOWN_MIN = num("COOLDOWN_MIN", 720);
const MIN_LEAD_MIN = num("MIN_LEAD_MIN", 10);

const WINDOW_HOURS = num("WINDOW_HOURS", 6);
const PROPS_WINDOW_HOURS = num("PROPS_WINDOW_HOURS", 3);
const ODDS_MIN_INTERVAL_MIN = num("ODDS_MIN_INTERVAL_MIN", 180);
const DAILY_CREDIT_BUDGET = num("DAILY_CREDIT_BUDGET", 16); // ~500/mes
const QUOTA_RESERVE = num("QUOTA_RESERVE", 20);
const TZ = env.TZ_NAME || "America/Mexico_City";

const SPORTS = ["basketball_nba", "americanfootball_nfl", ...(env.ENABLE_SOCCER === "false" ? [] : Object.keys(LEAGUE_NAME))];
const BASE_MARKETS = ["h2h", "spreads"];
const PROP_MARKETS = {
  basketball_nba: ["player_points", "player_rebounds", "player_assists", "player_points_rebounds_assists"],
  americanfootball_nfl: ["player_pass_yds", "player_rush_yds", "player_reception_yds"],
};
// Futbol: ganador y goles llegan por liga; esto se pide por partido
const SOCCER_EVENT_MARKETS = ["double_chance", "both_teams_to_score", "total_corners", "total_cards", "total_fouls", "total_shots_on_target", "player_shots_on_target", "player_shots"];
for (const s of Object.keys(LEAGUE_NAME)) PROP_MARKETS[s] = SOCCER_EVENT_MARKETS;
const MIN_BOOKS_CARDS = num("MIN_BOOKS_CARDS", 2); // muy pocas casas publican tarjetas
const SOCCER_TOTAL = { totals: ["goals", "goles"], total_corners: ["corners", "córners"], total_cards: ["cards", "tarjetas"],
  total_fouls: ["fouls", "faltas"], total_shots_on_target: ["sot", "tiros al arco"] };
const FEW_BOOKS = new Set(["total_cards", "total_fouls", "total_shots_on_target"]);
const UNIT_LABEL = {
  player_points_rebounds_assists: "pts+reb+ast",
  player_points: "pts",
  player_rebounds: "reb",
  player_assists: "ast",
  player_pass_yds: "yds pase",
  player_rush_yds: "yds tierra",
  player_reception_yds: "yds recepción",
};

const state = {
  day: "",
  units: 0,
  credits: 0,
  propline: 0,
  oddspapi: 0,
  lectorUsd: 0,
  plPausedUntil: 0,
  provider: null,
  lastOddsCycle: null,
  fallbackDay: "",
  styleDay: "",
  styleCount: 0,
  sent: new Map(), // clave -> timestamp
  lastFetch: new Map(), // deporte o evento -> timestamp
  manual: new Map(), // bloqueos manuales opcionales
  quotaRemaining: null,
  pausedUntil: 0,
  lastScanAt: null,
  lastAlertAt: null,
  lastError: null,
  feed: { items: [], generatedAt: null, error: null },
  lastCycle: {},
};

const norm = (s) =>
  String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[.'’]/g, "").replace(/\b(jr|sr|ii|iii|iv|v)\b/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const teamKey = (s) => norm(s).replace(/^la clippers$/, "los angeles clippers");
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const toDecimal = (a) => (a > 0 ? 1 + a / 100 : 1 + 100 / Math.abs(a));
const toAmerican = (d) => (d >= 2 ? Math.ceil((d - 1) * 100) : Math.ceil(-100 / (d - 1)));
const fmtOdds = (a) => (a > 0 ? `+${a}` : `${a}`);
const showOdds = (d) => fmtOdds(Math.round(d >= 2 ? (d - 1) * 100 : -100 / (d - 1)));

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function fail(msg) {
  state.lastError = { at: new Date().toISOString(), msg };
  console.error(msg);
}

function rollDay() {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
  if (today !== state.day) {
    state.day = today;
    state.units = 0;
    state.credits = 0;
    state.propline = 0;
    state.oddspapi = 0;
    state.lectorUsd = 0;
  }
}

/* ---------- Feed de contexto ---------- */

// El horario de GitHub Actions puede atrasarse horas: Render genera su propio feed cuando hace falta.
const FEED_SCRIPT = fileURLToPath(new URL("./scripts/build-feed.mjs", import.meta.url));
const LOCAL_FEED = "/tmp/cazamomios-feed.json";
const FEED_REFRESH_MIN = num("FEED_REFRESH_MIN", 60);
let lastBuild = 0;
let building = null;

function buildLocalFeed() {
  if (building) return building;
  if (Date.now() - lastBuild < FEED_REFRESH_MIN * 60000) return Promise.resolve();
  lastBuild = Date.now();
  building = new Promise((resolve) => {
    execFile(process.execPath, ["--max-old-space-size=200", FEED_SCRIPT], { env: { ...env, FEED_OUT: LOCAL_FEED }, timeout: 300000 }, (err, stdout, stderr) => {
      if (stdout) console.log(stdout.trim());
      if (stderr) console.error(stderr.trim());
      if (err) fail(`Generador local del feed: ${err.message.split("\n")[0]}`);
      building = null;
      resolve();
    });
  });
  return building;
}

async function readRemoteFeed() {
  if (!NEWS_FEED_URL) return null;
  try {
    const r = await fetch(NEWS_FEED_URL, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } catch (e) {
    console.error(`Feed remoto: ${e.message}`);
    return null;
  }
}

const readLocalFeed = () => readFile(LOCAL_FEED, "utf8").then(JSON.parse).catch(() => null);
const generatedMs = (f) => (Array.isArray(f?.items) && Date.parse(f.generatedAt)) || 0;

async function loadFeed() {
  const remote = await readRemoteFeed();
  if (Date.now() - generatedMs(remote) > FEED_REFRESH_MIN * 60000) await buildLocalFeed();
  const local = await readLocalFeed();
  const best = generatedMs(local) > generatedMs(remote) ? local : remote;
  if (generatedMs(best)) {
    state.feed = { items: best.items, results: best.results || [], generatedAt: best.generatedAt, error: null, source: best === local ? "render" : "github" };
  } else {
    state.feed = { items: [], generatedAt: null, error: "Sin feed (ni GitHub ni generador local)" };
    fail(state.feed.error);
  }
  return state.feed;
}

const ageMinutes = (item) => {
  const t = Date.parse(item?.updatedAt);
  return Number.isNaN(t) ? null : Math.round((Date.now() - t) / 60000);
};
const isFresh = (item) => {
  const age = ageMinutes(item);
  return age !== null && age >= -5 && age <= INJURY_MAX_AGE_MIN;
};

function findContext(game, items) {
  const home = teamKey(game.home_team);
  const away = teamKey(game.away_team);
  const start = Date.parse(game.commence_time);
  return items.find((it) => {
    const [a, h] = String(it.event || "").split(" @ ");
    if (teamKey(a) !== away || teamKey(h) !== home) return false;
    const t = Date.parse(it.commenceTime);
    return Number.isNaN(t) || Math.abs(t - start) < 12 * 3600e3;
  });
}

/* ---------- Evaluación ---------- */

// Spread de consenso: mientras más grande, más probable que sienten a los titulares
const BLOWOUT_SPREAD = num("BLOWOUT_SPREAD", 9.5);
const BLOWOUT_WARN = num("BLOWOUT_WARN", 6.5);
function gameSpread(game) {
  const lines = (game.bookmakers || []).flatMap((b) =>
    (b.markets || [])
      .filter((m) => m.key === "spreads")
      .flatMap((m) => (m.outcomes || []).filter((o) => o.name === game.home_team && Number.isFinite(o.point)))
      .map((o) => Math.abs(o.point))
  );
  return lines.length ? median(lines) : null;
}

const dayText = (n) => (n === 1 ? "1 día" : `${n} días`);
const isEurope = (slug) => /^uefa\./.test(slug || "");
// Un partido importante cerca puede hacer que el equipo guarde titulares o cuide amonestaciones
const bigNext = (ctx, side) => {
  const n = ctx?.next?.[side];
  return n && n.days <= 4 && isEurope(n.slug) && !isEurope(SOCCER_SLUG[ctx.sport]) ? n : null;
};
const SOCCER_SLUG = { soccer_epl: "eng.1", soccer_la_liga: "esp.1", soccer_uefa_champions_league: "uefa.champions" };

function tableZone(ctx, side) {
  const rank = ctx?.standings?.[side]?.seed;
  if (!Number.isFinite(rank)) return "";
  if (ctx.sport === "soccer_uefa_champions_league") return rank <= 8 ? "pase directo" : rank <= 24 ? "zona de repechaje" : "fuera de clasificación";
  return rank <= 4 ? "puestos de Champions" : rank <= 7 ? "cerca de puestos europeos" : rank >= 18 ? "zona de descenso" : rank >= 15 ? "cerca del descenso" : "media tabla";
}

// Cuántos de los últimos partidos habrían cumplido esta misma apuesta. null = sin datos suficientes
function soccerHits(ctx, c, game) {
  const recent = ctx?.recent || {};
  const teamGames = (side) => (recent[side] || []).filter((m) => Number.isFinite(m.gf) && Number.isFinite(m.ga));
  let results;
  if (c.marketKey === "h2h" || (c.marketKey === "double_chance" && c.name !== DC_ANY)) {
    const side = c.name.startsWith(game.home_team) ? "home" : "away";
    results = teamGames(side).map((m) => (c.marketKey === "h2h" ? m.gf > m.ga : m.gf >= m.ga));
  } else {
    const all = [...teamGames("home"), ...teamGames("away")];
    if (c.name === DC_ANY) results = all.map((m) => m.gf !== m.ga);
    else if (c.marketKey === "both_teams_to_score") results = all.map((m) => (m.gf > 0 && m.ga > 0) === (c.name === "Yes"));
    else {
      const field = SOCCER_TOTAL[c.marketKey]?.[0];
      const values = all.map((m) => (field === "goals" ? m.gf + m.ga : m[field])).filter(Number.isFinite);
      results = values.map((v) => (c.name === "Over" ? v > c.point : v < c.point));
    }
  }
  return results.length ? { hits: results.filter(Boolean).length, total: results.length } : null;
}

// Lo que se espera de un dato: promedio entre lo que genera un equipo y lo que permite el otro,
// con el local en casa y el visitante fuera. null = menos de 4 partidos con ese dato
function expected(ctx, field) {
  const list = (side) => (ctx?.venue?.[side] || []).map((m) => m[field]).filter(Array.isArray);
  const [h, a] = [list("home"), list("away")];
  if (h.length < 4 || a.length < 4) return null;
  const mean = (l, i) => l.reduce((x, v) => x + v[i], 0) / l.length;
  return { home: (mean(h, 0) + mean(a, 1)) / 2, away: (mean(a, 0) + mean(h, 1)) / 2, games: [...h, ...a] };
}

// ¿El historial apunta a lo mismo que los momios? true / false / null (sin datos suficientes)
function supported(ctx, c, game) {
  if (c.marketKey === "h2h" || c.marketKey === "double_chance") {
    const e = expected(ctx, "goals");
    if (!e) return null;
    const side = c.name.startsWith(game.home_team) ? "home" : "away";
    const diff = side === "home" ? e.home - e.away : e.away - e.home;
    return c.marketKey === "h2h" ? diff > 0.25 : diff > -0.1;
  }
  const field = c.marketKey === "both_teams_to_score" ? "goals" : SOCCER_TOTAL[c.marketKey]?.[0];
  const e = expected(ctx, field);
  if (!e) return null;
  if (c.marketKey === "both_teams_to_score") {
    const rate = e.games.filter((g) => (g[0] > 0 && g[1] > 0) === (c.name === "Yes")).length / e.games.length;
    return rate >= 0.55 && (c.name === "Yes" ? Math.min(e.home, e.away) >= 1 : Math.min(e.home, e.away) < 1.2);
  }
  const total = e.home + e.away;
  if (field === "cards") {
    // Las tarjetas varían mucho (unas 2 arriba o abajo de lo esperado) y el historial solo casi no las predice:
    // se exige árbitro conocido, y que él y los equipos estén al menos 1 tarjeta lejos de la línea, del mismo lado
    if (!(ctx.referee?.matches >= 5)) return false;
    const away = (v) => (c.name === "Over" ? v - c.point : c.point - v);
    const hit = e.games.filter((g) => (g[0] + g[1] > c.point) === (c.name === "Over")).length / e.games.length;
    return away(total) >= 1 - 1e-9 && away(ctx.referee.cards) >= 1 - 1e-9 && hit >= 0.7;
  }
  const rate = e.games.filter((g) => (g[0] + g[1] > c.point) === (c.name === "Over")).length / e.games.length;
  return rate >= 0.55 && (total > c.point) === (c.name === "Over");
}

function evaluateSoccer(game, ctx, c) {
  const reasons = [];
  let blocked = null;
  let score = 0;
  const manual = state.manual.get(norm(`${game.away_team} @ ${game.home_team}`)) || [];
  const side = c.name.startsWith(game.home_team) ? "home" : c.name.startsWith(game.away_team) ? "away" : null;
  if (manual.length) blocked = "bloqueo manual";
  if (["h2h"].includes(c.marketKey) && !side) blocked ||= "equipo no identificado";
  if (STRICT_VERIFIED && !isFresh(ctx)) blocked ||= "sin reporte fresco";

  if (supported(ctx, c, game) !== true) blocked ||= "historial y momios no coinciden";
  const h = soccerHits(ctx, c, game);
  const needsHistory = c.marketKey !== "h2h" && c.marketKey !== "double_chance";
  const enough = needsHistory ? 6 : 4;
  if (h && h.total >= enough) {
    // El historial solo sirve para descartar o desempatar: la probabilidad sigue saliendo de los momios
    if (h.hits / h.total < 0.4) blocked ||= `historial reciente en contra (${h.hits} de ${h.total})`;
    score += Math.round((h.hits / h.total - 0.5) * 30);
    reasons.push(`Se cumplió en ${h.hits} de ${h.total} partidos recientes`);
  } else if (c.marketKey === "total_corners" || c.marketKey === "total_cards") blocked ||= "sin historial suficiente de córners o tarjetas";
  else reasons.push("Historial insuficiente");

  if (side) {
    const opp = side === "home" ? "away" : "home";
    reasons.push(side === "home" ? "Local" : "Visitante");
    if (side === "home") score += 10;
    if (bigNext(ctx, side)) score -= 12;
    if (bigNext(ctx, opp)) score += 6;
    if (ctx.restKnown) score += Math.max(-10, Math.min(10, (ctx.restBySide[side] - ctx.restBySide[opp]) * 3));
    const net = (s) => (ctx.standings?.[s]?.scored ?? NaN) - (ctx.standings?.[s]?.allowed ?? NaN);
    if (Number.isFinite(net(side) - net(opp))) score += Math.round(Math.max(-10, Math.min(10, (net(side) - net(opp)) * 5)));
  }
  if (ctx?.injuriesKnown === false) reasons.push("⚠️ Lesiones sin verificar: revisa la alineación");
  reasons.push(`Parte hace ${ageMinutes(ctx)}m`);
  return { blocked, score, reasons };
}

function evaluatePick(game, ctx, c) {
  if (isSoccer(ctx?.sport)) return evaluateSoccer(game, ctx, c);
  const reasons = [];
  let blocked = null;
  let side = null;
  const manual = state.manual.get(norm(`${game.away_team} @ ${game.home_team}`)) || [];

  if (c.isProp) {
    const player = ctx?.players?.[norm(c.description)];
    if (!player) blocked = "jugador no localizado en el roster";
    else {
      side = player.side;
      if (player.status) blocked = `jugador con reporte: ${player.status}`;
    }
    if (manual.includes(norm(c.description))) blocked = "bloqueo manual";
    if (c.name === "Over") {
      const spread = gameSpread(game);
      if (spread === null) reasons.push("⚠️ Sin spread: riesgo de paliza desconocido");
      else if (spread >= BLOWOUT_SPREAD) blocked ||= `riesgo de paliza (spread ${spread})`;
      else if (spread >= BLOWOUT_WARN) reasons.push(`⚠️ Spread ${spread}: podrían sentar titulares`);
      else reasons.push(`Partido parejo (spread ${spread})`);
    }
  } else {
    side = c.name === game.home_team ? "home" : c.name === game.away_team ? "away" : null;
    if (!side) blocked = "equipo no identificado";
    if (manual.includes(norm(c.name))) blocked = "bloqueo manual";
  }

  let score = 0;
  if (side && ctx) {
    const opp = side === "home" ? "away" : "home";
    const own = ctx.teamCheck?.[side];
    const rival = ctx.teamCheck?.[opp];
    if (!own || !rival) blocked ||= "feed sin revisión de titulares";
    // En props NBA, que falten titulares reparte más balones: es oportunidad, no bloqueo
    const nbaProp = c.isProp && ctx.sport === "basketball_nba";
    if (own?.blocked && !nbaProp) blocked ||= `bajas críticas propias: ${own.reasons.join(", ")}`;
    if (nbaProp && own?.out?.length) {
      score += Math.min(20, own.out.length * 8);
      reasons.push(`Oportunidad: fuera ${own.out.slice(0, 3).join(", ")}`);
    }
    if (side === "home") {
      score += 10;
      reasons.push("Local");
    } else reasons.push("Visitante");
    if (rival?.blocked) {
      score += c.isProp ? 0 : 8;
      reasons.push(`Rival mermado: ${rival.reasons.join(", ")}`);
    }
    if (ctx.restKnown) {
      const diff = ctx.restBySide[side] - ctx.restBySide[opp];
      score += Math.max(-12, Math.min(10, diff * 5));
      reasons.push(`Descanso ${ctx.restBySide[side]}d vs ${ctx.restBySide[opp]}d`);
    }
    const list = ctx.injuriesBySide?.[side] || [];
    if (ctx.injuriesKnown === false) reasons.push("⚠️ Lesiones sin verificar: ESPN no las publica. Revisa la alineación");
    else reasons.push(list.length ? `Reporte propio: ${list.slice(0, 3).join(", ")}${list.length > 3 ? "…" : ""}` : "Sin bajas propias reportadas");
    reasons.push(`Parte hace ${ageMinutes(ctx)}m`);
  }

  // Desempate: diferencia de puntos (ataque menos defensa) contra la del rival
  if (side && !c.isProp) {
    const net = (s) => (ctx?.standings?.[s]?.scored ?? NaN) - (ctx?.standings?.[s]?.allowed ?? NaN);
    const diff = net(side) - net(side === "home" ? "away" : "home");
    if (Number.isFinite(diff)) score += Math.round(Math.max(-10, Math.min(10, diff)));
  }

  if (side && !c.isProp && ctx) {
    score += 5 * (leadersOut(ctx, side === "home" ? "away" : "home").length - leadersOut(ctx, side).length);
  }

  if (!ctx || !isFresh(ctx)) {
    if (STRICT_VERIFIED) blocked ||= "sin reporte fresco";
    else {
      reasons.push("Parte NO verificado");
      if (!ctx && blocked && !blocked.startsWith("bloqueo")) blocked = null;
    }
  }
  return { blocked, score, reasons };
}

// Probabilidad de consenso SIN VIG: se quita la comisión de cada casa y se toma la mediana.
// En futbol el ganador tiene 3 resultados: sin el empate la probabilidad saldría inflada.
function buildCandidates(bookmakers = [], soccer = false) {
  const groups = new Map();
  for (const bm of bookmakers) {
    for (const m of bm.markets || []) {
      if (soccer && m.key.startsWith("player_")) continue; // se tratan aparte (playerShots)
      const pairs = new Map();
      for (const o of m.outcomes || []) {
        const line =
          ["h2h", "double_chance", "both_teams_to_score"].includes(m.key) ? "" : soccer ? `${o.point}` : m.key === "spreads" ? Math.abs(o.point) : `${o.description}|${o.point}`;
        if (!pairs.has(line)) pairs.set(line, []);
        pairs.get(line).push(o);
      }
      for (const pair of pairs.values()) {
        const ways = soccer && (m.key === "h2h" || m.key === "double_chance") ? 3 : 2;
        if (pair.length !== ways || pair.some((o) => !o.price)) continue;
        if (m.key === "h2h" && ways === 3 && !pair.some((o) => o.name === "Draw")) continue;
        if (m.key === "double_chance" && (!pair.every((o) => o.dc) || new Set(pair.map((o) => o.name)).size !== 3)) continue;
        // Líneas enteras (3.0) pueden devolver la apuesta y las de cuarto partirla: solo medias
        if (soccer && SOCCER_TOTAL[m.key] && Math.abs(pair[0].point % 1) !== 0.5) continue;
        const implied = pair.map((o) => 1 / toDecimal(o.price));
        // En doble oportunidad cada resultado se cuenta dos veces: las tres opciones suman 2
        const total = implied.reduce((a, b) => a + b, 0) / (m.key === "double_chance" ? 2 : 1);
        pair.forEach((o, i) => {
          if (ways === 3 && o.name === "Draw") return; // solo se recomiendan equipos
          const key = `${m.key}|${o.name}|${soccer ? "" : o.description || ""}|${o.point ?? ""}`;
          if (!groups.has(key)) {
            groups.set(key, {
              marketKey: m.key,
              isProp: m.key.startsWith("player_"),
              name: o.name,
              description: o.description || "",
              point: o.point,
              fair: [],
              prices: [],
            });
          }
          const g = groups.get(key);
          if (g.prices.some((p) => p.book === bm.title)) return; // cada casa cuenta una sola vez
          g.fair.push(implied[i] / total);
          g.prices.push({ price: o.price, book: bm.title });
        });
      }
    }
  }
  return [...groups.values()]
    .filter((g) => g.prices.length >= (FEW_BOOKS.has(g.marketKey) ? MIN_BOOKS_CARDS : MIN_BOOKS))
    .map((g) => {
      const best = g.prices.reduce((a, b) => (toDecimal(b.price) > toDecimal(a.price) ? b : a));
      const pMed = median(g.fair);
      const edgePct = (pMed * toDecimal(best.price) - 1) * 100;
      return { ...g, best, pMed, edgePct, books: g.prices.length };
    });
}

function selectCandidates(game, ctx, bookmakers, stats, pool, stylePool) {
  const out = [];
  const priced = buildCandidates(bookmakers, isSoccer(ctx?.sport));
  stats.priced += priced.length;
  for (const c of priced) {
    if (c.isProp && c.name === "Over" && c.pMed >= STYLE_MIN_PROB && c.edgePct >= 0 && c.best.price >= STYLE_MIN_ODDS && c.best.price <= STYLE_MAX_ODDS) {
      const s = evaluatePick(game, ctx, c);
      if (!s.blocked) stylePool.push({ ...c, game, ctx, score: s.score, reasons: s.reasons });
    }
    const minEdge = c.isProp ? MIN_EDGE_PROP : MIN_EDGE_BASE;
    const passes = c.edgePct >= minEdge && c.pMed <= MAX_PROB && c.pMed >= MIN_PROB;
    // Para el "mejor disponible" se respetan los mismos bloqueos por lesiones y parte fresco
    if (!passes) {
      if (c.pMed >= FALLBACK_MIN_PROB && c.pMed <= MAX_PROB) {
        const alt = evaluatePick(game, ctx, c);
        if (!alt.blocked) pool.push({ ...c, game, ctx, minEdge, score: alt.score, reasons: alt.reasons });
      }
      continue;
    }
    const check = evaluatePick(game, ctx, c);
    if (check.blocked) {
      stats.blocked[check.blocked] = (stats.blocked[check.blocked] || 0) + 1;
      continue;
    }
    out.push({ ...c, game, ctx, minEdge, score: check.score, reasons: check.reasons });
  }
  return out;
}

const unitsFor = (edge) => (edge >= 7 ? 1.5 : edge >= 4 ? 1 : 0.5);

function standingsText(c) {
  if (!DETAILS) return "";
  const ctx = c.ctx;
  if (!ctx?.standings) return "";
  const line = (side, team) => {
    const t = ctx.standings[side] || {};
    const parts = [t.record, t.seed ? `#${t.seed} ${t.conference || ""}`.trim() : null, t.status].filter(Boolean);
    return `${esc(team)}: ${esc(parts.join(", ") || "sin datos")}`;
  };
  const decided = ["home", "away"].some((s) => ctx.standings[s]?.status);
  return (
    `Tabla: ${line("away", c.game.away_team)} | ${line("home", c.game.home_team)}\n` +
    (ctx.lateSeason
      ? `⚠️ <b>Cierre de temporada NFL${decided ? ": hay equipo ya clasificado o eliminado" : ""}</b>. Confirma que jueguen los titulares\n`
      : "")
  );
}

// Líderes de temporada (puntos, pase, carrera, recepción) que están fuera o en duda seria
const leadersOut = (ctx, side) => [
  ...new Set(
    (ctx?.leaders?.[side] || [])
      .filter((l) => /^(ppg|pts|pass|rush|rec)/i.test(l.stat || ""))
      .filter((l) => /^(out|doubtful|injured reserve)/i.test(ctx.players?.[norm(l.name)]?.status || ""))
      .map((l) => l.name)
  ),
];

// Un equipo sin sus anotadores contra un rival con los suyos
function mismatchText(c) {
  const teams = { home: c.game.home_team, away: c.game.away_team };
  return ["home", "away"]
    .map((side) => {
      const other = side === "home" ? "away" : "home";
      const missing = leadersOut(c.ctx, side);
      if (!missing.length || leadersOut(c.ctx, other).length) return "";
      return `⚖️ ${esc(teams[side])} sin ${esc(missing.join(", "))}; ${esc(teams[other])} con sus líderes\n`;
    })
    .join("");
}

const shortLeague = (m) => String(m.league || m.slug).replace(/^English |^Spanish |^UEFA /, "");
const avg = (list) => (list.length ? (list.reduce((a, b) => a + b, 0) / list.length).toFixed(1) : null);

function soccerText(c) {
  const ctx = c.ctx;
  let out = "";
  for (const side of ["away", "home"]) {
    const team = side === "home" ? c.game.home_team : c.game.away_team;
    const recent = ctx.recent?.[side] || [];
    out += `<b>${esc(team)}</b>${tableZone(ctx, side) ? ` (${tableZone(ctx, side)})` : ""}\n`;
    if (recent.length) {
      const line = recent.map((m) => `${m.gf > m.ga ? "G" : m.gf < m.ga ? "P" : "E"} ${m.gf}-${m.ga} ${m.home ? "vs" : "en"} ${m.rival} [${shortLeague(m)}]`);
      out += `  Últimos ${recent.length}: ${esc(line.join("; "))}\n`;
      const means = [["corners", "córners"], ["cards", "tarjetas"], ["fouls", "faltas"]]
        .map(([k, label]) => { const v = avg(recent.map((m) => m[k]).filter(Number.isFinite)); return v && `${v} ${label}`; }).filter(Boolean);
      if (means.length) out += `  Promedio por partido (ambos equipos): ${means.join(", ")}\n`;
    }
    const n = ctx.next?.[side];
    if (n) {
      out += `  Después: ${esc(n.rival)} en ${dayText(n.days)} [${esc(shortLeague(n))}]` +
        `${bigNext(ctx, side) ? " ⚠️ podría guardar titulares o cuidar tarjetas" : ""}\n`;
    }
  }
  if (ctx.restKnown) out += `Descanso: ${dayText(ctx.restBySide.away)} vs ${dayText(ctx.restBySide.home)}\n`;
  if (ctx.h2h?.length) out += `Entre ellos: ${esc(ctx.h2h.map((m) => `${m.home} ${m.hg}-${m.ag} ${m.away} (${m.date.slice(0, 4)})`).join("; "))}\n`;
  return out;
}

function matchupText(c) {
  if (!DETAILS) return "";
  if (isSoccer(c.ctx?.sport)) return soccerText(c);
  const ctx = c.ctx;
  if (!ctx?.standings) return "";
  return mismatchText(c) + ["away", "home"]
    .map((side) => {
      const team = side === "home" ? c.game.home_team : c.game.away_team;
      const t = ctx.standings[side] || {};
      const num1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : "?");
      const stars = (ctx.leaders?.[side] || []).map((l) => {
        const status = ctx.players?.[norm(l.name)]?.status;
        return `${l.stat}: ${l.name} ${l.value || ""}${status ? ` ⚠️${status}` : ""}`;
      });
      return (
        `${esc(team)}: anota ${num1(t.scored)} (#${t.offRank ?? "?"}), permite ${num1(t.allowed)} (#${t.defRank ?? "?"} defensa)` +
        `${Number.isFinite(t.threes) ? `, ${t.threes.toFixed(1)} triples` : ""}\n` +
        (stars.length ? `  ${esc(stars.join(" · "))}\n` : "")
      );
    })
    .join("");
}

// Sirve para cualquier casa (Caliente, Draftea, Playdoit...): se compara a mano en su app
const minText = (american) => `👉 Tómala solo si tu casa paga <b>${fmtOdds(american)}</b> o mejor, con la misma línea\n`;

function pickLabel(c) {
  if (isSoccer(c.ctx?.sport) && c.marketKey !== "h2h") {
    const league = LEAGUE_NAME[c.ctx.sport];
    if (c.marketKey === "double_chance") return `${league} · Gana ${c.name}`;
    if (c.marketKey === "both_teams_to_score") return `${league} · Ambos anotan: ${c.name === "Yes" ? "Sí" : "No"}`;
    return `${league} · ${c.name === "Over" ? "Más" : "Menos"} de ${c.point} ${SOCCER_TOTAL[c.marketKey][1]} (total del partido)`;
  }
  if (c.marketKey === "h2h" && isSoccer(c.ctx?.sport)) return `Derecha ${LEAGUE_NAME[c.ctx.sport]}: gana ${c.name} en 90 min (si empatan, pierde)`;
  if (c.marketKey === "h2h") return `Derecha Ganador: ${c.name}`;
  if (c.marketKey === "spreads") return `Derecha Spread: ${c.name} ${fmtOdds(c.point)}`;
  return `Derecha Prop: ${c.description} ${c.name} ${c.point} ${UNIT_LABEL[c.marketKey] || c.marketKey}`;
}

/* ---------- Telegram ---------- */

async function sendTelegram(text) {
  if (!TG_TOKEN || !TG_CHAT_ID) return { ok: false, error: "Faltan TG_BOT_TOKEN / TG_CHAT_ID" };
  try {
    const r = await fetch(`${TG_BASE}/bot${TG_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: TG_CHAT_ID, text, parse_mode: "HTML" }),
      signal: AbortSignal.timeout(20000),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.ok) {
      fail(`Telegram ${r.status}: ${data.description || "sin detalle"}`);
      return { ok: false, error: data.description || r.status };
    }
    return { ok: true };
  } catch (e) {
    fail(`Telegram: ${e.message}`);
    return { ok: false, error: e.message };
  }
}

/* ---------- Momio de Caliente (OddsPapi) ---------- */

const caliente = { fixtures: new Map(), odds: new Map(), byFixture: false, spreads: null, lastOkAt: null, error: null };

async function papi(path, params, retry = true) {
  if (state.oddspapi >= ODDSPAPI_DAILY_BUDGET) throw new Error("se acabaron las consultas de hoy");
  state.oddspapi++;
  const r = await fetch(`${ODDSPAPI_BASE}/${path}?${new URLSearchParams({ ...params, apiKey: ODDSPAPI_KEY })}`, {
    signal: AbortSignal.timeout(45000),
  });
  if (r.ok) return r.json();
  const body = await r.json().catch(() => ({}));
  if (r.status === 404) return []; // así responde cuando no hay partidos
  const wait = Number(body?.error?.retryMs);
  if (r.status === 429 && retry && wait > 0 && wait <= 5000) {
    await new Promise((ok) => setTimeout(ok, wait + 300));
    return papi(path, params, false);
  }
  const err = new Error(`OddsPapi ${r.status} en ${path}: ${[body?.error?.code, body?.error?.message].filter(Boolean).join(" - ").slice(0, 200) || "sin detalle"}`);
  err.status = r.status;
  throw err;
}

async function cached(map, key, minutes, load) {
  const hit = map.get(key);
  if (hit && Date.now() - hit.at < minutes * 60000) return hit.data;
  const data = await load();
  map.set(key, { at: Date.now(), data });
  return data;
}

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const calienteFixtures = (sport) =>
  cached(caliente.fixtures, sport, 12 * 60, async () => {
    const { tournamentId } = ODDSPAPI_SPORT[sport];
    const list = await papi("fixtures", { tournamentId, from: isoDay(Date.now()), to: isoDay(Date.now() + 2 * 86400e3) });
    return Array.isArray(list) ? list : [];
  });
const calienteLeague = (sport) =>
  cached(caliente.odds, sport, 10, async () => {
    const list = await papi("odds-by-tournaments", { bookmaker: "caliente", tournamentIds: ODDSPAPI_SPORT[sport].tournamentId });
    caliente.lastOkAt = new Date().toISOString();
    return Array.isArray(list) ? list : [];
  });

// Primero toda la liga en 1 consulta; si el plan no lo permite, partido por partido
async function calienteBook(sport, fixtureId) {
  if (!caliente.byFixture) {
    try {
      return (await calienteLeague(sport)).find((o) => o.fixtureId === fixtureId)?.bookmakerOdds?.caliente;
    } catch (e) {
      if (e.status !== 403) throw e;
      caliente.byFixture = true;
      await new Promise((ok) => setTimeout(ok, 600)); // pausa mínima entre consultas
    }
  }
  const data = await cached(caliente.odds, fixtureId, 10, async () => {
    const d = await papi("odds", { fixtureId, bookmakers: "caliente" });
    caliente.lastOkAt = new Date().toISOString();
    return d;
  });
  return data?.bookmakerOdds?.caliente;
}

// Cada línea de spread es un mercado distinto: "deporte|línea del equipo 1" -> marketIds
async function spreadMarkets() {
  if (caliente.spreads) return caliente.spreads;
  const map = new Map();
  for (const m of await papi("markets", {})) {
    if (m.marketType !== "spreads" || !/^handicap \(incl\. overtime\)$/i.test(m.marketName || "")) continue;
    const key = `${m.sportId}|${Number(m.handicap)}`;
    map.set(key, [...(map.get(key) || []), m.marketId]);
  }
  if (map.size) caliente.spreads = map;
  return map;
}

// Devuelve el momio decimal abierto de un lado ("1" o "2") de un mercado; el primer outcomeId es el lado 1
function openPrice(book, marketId, sideOne) {
  const m = book?.markets?.[marketId];
  if (!m || m.marketActive === false || book.suspended || book.bookmakerIsActive === false) return null;
  const p = m.outcomes?.[sideOne ? marketId : marketId + 1]?.players?.["0"];
  return p && p.active !== false && Number(p.price) > 1 ? Number(p.price) : null;
}

const sportOf = (c) => c.ctx?.sport || c.game.sport_key;

async function calientePrice(c) {
  const sport = sportOf(c);
  const conf = ODDSPAPI_SPORT[sport];
  if (!conf) return null;
  const start = Date.parse(c.game.commence_time);
  const [home, away] = [nickname(c.game.home_team), nickname(c.game.away_team)];
  const fixture = (await calienteFixtures(sport)).find((f) => {
    const names = [nickname(f.participant1Name), nickname(f.participant2Name)];
    return names.includes(home) && names.includes(away) && Math.abs(Date.parse(f.startTime) - start) < 12 * 3600e3;
  });
  if (!fixture) return null;
  const book = await calienteBook(sport, fixture.fixtureId);
  if (!book) return null;
  const sideOne = nickname(fixture.participant1Name) === nickname(c.name);
  if (c.marketKey === "h2h") return openPrice(book, conf.moneyline, sideOne);
  const line = sideOne ? c.point : -c.point;
  for (const id of (await spreadMarkets()).get(`${conf.sportId}|${line === 0 ? 0 : line}`) || []) {
    const price = openPrice(book, id, sideOne);
    if (price) return price;
  }
  return null;
}

/* ---------- Lector de Caliente.mx (Apify, protocolo MCP) ---------- */

const lector = { events: new Map(), refused: false };
// Si Caliente rechaza el acceso automático se respeta: no se insiste hasta el próximo reinicio
const useLector = () => Boolean(APIFY_TOKEN) && !lector.refused;

async function lectorCall(tool, args) {
  const cost = LECTOR_COST[tool];
  if (state.lectorUsd + cost > LECTOR_DAILY_USD + 1e-9) throw new Error("se acabó el presupuesto del lector de hoy");
  state.lectorUsd = Math.round((state.lectorUsd + cost) * 1000) / 1000;
  const r = await fetch(LECTOR_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${APIFY_TOKEN}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
    signal: AbortSignal.timeout(90000), // la primera llamada despierta al lector
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`Lector ${r.status}: ${text.replace(/\s+/g, " ").slice(0, 200)}`);
  const raw = text.trimStart().startsWith("{")
    ? [text]
    : text.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5));
  const msg = raw.map((t) => { try { return JSON.parse(t); } catch { return null; } }).find((m) => m && (m.result || m.error));
  if (!msg) throw new Error("Lector: respuesta vacía");
  if (msg.error) throw new Error(`Lector: ${String(msg.error.message).slice(0, 200)}`);
  const content = msg.result.content?.[0]?.text || "";
  if (msg.result.isError) {
    if (/bot protection|refused the request/i.test(content)) lector.refused = true;
    throw new Error(`Lector: ${content.slice(0, 200)}`);
  }
  return msg.result.structuredContent || JSON.parse(content);
}

// Todos los momios de un partido. 1 búsqueda + 1 lectura = 0.013 USD
async function lectorEvent(homeTeam, awayTeam, startMs) {
  const [home, away] = [nickname(homeTeam), nickname(awayTeam)];
  return cached(lector.events, `${away}@${home}|${isoDay(startMs)}`, 10, async () => {
    const found = await lectorCall("search_events", { query: home, limit: 50 });
    const hit = (found.events || []).find((e) => {
      const names = (e.participants || []).map(nickname);
      const t = Date.parse(e.start_time);
      return !e.is_live && names.includes(home) && names.includes(away) && (Number.isNaN(t) || Math.abs(t - startMs) < 12 * 3600e3);
    });
    if (!hit) return null;
    const ev = await lectorCall("get_event_odds", { event: hit.url || hit.event_id, max_markets: 300 });
    caliente.lastOkAt = new Date().toISOString();
    return ev;
  });
}

const PARTIAL = /\b(mitad|mitades|cuarto|cuartos|half|quarter|1er|1era|2da|2do|3er|4to|1h|2h|1q|2q|3q|4q|primer|primera|segunda|segundo)\b/;
const hasWords = (text, words) => words.every((w) => text.split(" ").includes(w));

function propStat(text) {
  const pts = /\b(puntos|points|pts)\b/.test(text), reb = /\b(rebotes|rebounds|reb)\b/.test(text), ast = /\b(asistencias|assists|ast)\b/.test(text);
  if (/\b(triples|3 puntos|robos|bloqueos|tapones|steals|blocks|perdidas)\b/.test(text)) return null;
  if (pts && reb && ast) return "player_points_rebounds_assists";
  if (pts + reb + ast === 1) return pts ? "player_points" : reb ? "player_rebounds" : "player_assists";
  if (pts + reb + ast > 1 || !/\b(yardas|yards|yds)\b/.test(text) || /\b(larga|largo|longest|mas largo)\b/.test(text)) return null;
  const pass = /\b(pase|pases|passing|aereas|lanzadas)\b/.test(text);
  const rush = /\b(carrera|acarreo|acarreos|terrestre|terrestres|tierra|corridas|rushing)\b/.test(text);
  const rec = /\b(recepcion|recepciones|recibidas|receiving)\b/.test(text);
  if (pass + rush + rec !== 1) return null;
  return pass ? "player_pass_yds" : rush ? "player_rush_yds" : "player_reception_yds";
}

// Solo devuelve un momio si la apuesta coincide sin dudas (mismo mercado, lado y línea)
function lectorPrice(ev, c) {
  const prices = new Set();
  for (const m of ev?.markets || []) {
    const name = norm(m.name);
    if (PARTIAL.test(name)) continue;
    for (const s of m.selections || []) {
      if (!(s.odds_decimal > 1)) continue;
      const lineText = s.line ?? m.line;
      const line = lineText === null || lineText === undefined || lineText === "" ? null : Number(lineText);
      if (c.isProp) {
        const text = `${name} ${norm(s.name)}`;
        const over = /\b(over|mas)\b/.test(norm(s.name)), under = /\b(under|menos)\b/.test(norm(s.name));
        if (over === under || (c.name === "Over") !== over || line !== c.point) continue;
        if (propStat(text) === c.marketKey && hasWords(text, norm(c.description).split(" "))) prices.add(s.odds_decimal);
      } else if (nickname(s.name) === nickname(c.name)) {
        if (c.marketKey === "h2h" && line === null && m.selections.length === 2 && /\b(a ganar|moneyline|ganador del partido)$/.test(name)) prices.add(s.odds_decimal);
        if (c.marketKey === "spreads" && line === c.point && m.selections.length === 2 && /\bhandicap\b/.test(name)) prices.add(s.odds_decimal);
      }
    }
  }
  return prices.size === 1 ? [...prices][0] : null;
}

// Nunca detiene una alerta: si algo falla, solo avisa que falta el dato
async function calienteText(c, minDecimal, retried = false) {
  if (isSoccer(sportOf(c)) || (!ODDSPAPI_KEY && !useLector())) return "";
  if (c.isProp && !useLector()) return "Caliente: compara el momio a mano (props no incluidos)\n";
  try {
    const price = useLector()
      ? lectorPrice(await lectorEvent(c.game.home_team, c.game.away_team, Date.parse(c.game.commence_time)), c)
      : await calientePrice(c);
    caliente.error = null;
    if (!price) return "Caliente: no encontré esta apuesta con la misma línea, revísala a mano\n";
    const good = price >= minDecimal - 0.005;
    return good
      ? `✅ <b>Caliente paga ${showOdds(price)}</b>: cumple el mínimo\n`
      : `❌ <b>Caliente paga ${showOdds(price)}</b>: menos del mínimo (${fmtOdds(toAmerican(minDecimal))}), ahí no conviene\n`;
  } catch (e) {
    caliente.error = { at: new Date().toISOString(), msg: e.message };
    console.error(`Caliente: ${e.message}`);
    if (lector.refused && !retried) return calienteText(c, minDecimal, true);
    return "Caliente: sin dato, revísala a mano\n";
  }
}

/* ---------- Memoria del día (mensaje fijado en Telegram) ---------- */

// Render borra memoria y disco en cada reinicio. El tope diario y las alertas enviadas se guardan
// en un mensaje fijado del chat, que se lee al empezar cada ciclo.
const MEMORY_TAG = "CazaMomios · memoria del bot (no borrar ni desfijar)";
const memory = { loaded: false, messageId: null, pinned: false, covered: false, saved: "", lastSavedAt: null, error: null };

async function tgCall(method, payload) {
  const r = await fetch(`${TG_BASE}/bot${TG_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: TG_CHAT_ID, ...payload }),
    signal: AbortSignal.timeout(20000),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.ok) throw new Error(`${method} ${r.status}: ${data.description || "sin detalle"}`);
  return data.result;
}

function memoryText() {
  const sent = [...state.sent].filter(([, t]) => Date.now() - t < 48 * 3600e3).sort((a, b) => b[1] - a[1]).slice(0, 80);
  const data = {
    day: state.day, units: state.units, credits: state.credits, propline: state.propline, oddspapi: state.oddspapi, lectorUsd: state.lectorUsd,
    fallbackDay: state.fallbackDay, styleDay: state.styleDay, styleCount: state.styleCount,
    lastAlertAt: state.lastAlertAt, book: book.messageId, sent,
  };
  return `${MEMORY_TAG}\n${JSON.stringify(data)}`;
}

function mergeMemory(d) {
  const n = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
  if (d.book && !book.messageId) book.messageId = d.book;
  // Nunca se baja un contador: si dos instancias coinciden durante un deploy, gana el mayor
  if (d.day === state.day) {
    state.units = Math.max(state.units, n(d.units));
    state.credits = Math.max(state.credits, n(d.credits));
    state.propline = Math.max(state.propline, n(d.propline));
    state.oddspapi = Math.max(state.oddspapi, n(d.oddspapi));
    state.lectorUsd = Math.max(state.lectorUsd, n(d.lectorUsd));
  }
  if (d.fallbackDay === state.day) state.fallbackDay = state.day;
  if (d.styleDay === state.day) {
    state.styleCount = Math.max(state.styleDay === state.day ? state.styleCount : 0, n(d.styleCount));
    state.styleDay = state.day;
  }
  for (const [key, t] of Array.isArray(d.sent) ? d.sent : []) {
    if (Number.isFinite(t)) state.sent.set(key, Math.max(t, state.sent.get(key) || 0));
  }
  if (d.lastAlertAt && (!state.lastAlertAt || d.lastAlertAt > state.lastAlertAt)) state.lastAlertAt = d.lastAlertAt;
}

// false = no se pudo leer: ese ciclo no manda nada, para no pasarse del tope
async function loadMemory() {
  if (!TG_TOKEN || !TG_CHAT_ID) return true;
  memory.loaded = false;
  try {
    const pin = (await tgCall("getChat", {})).pinned_message;
    const own = pin?.text?.startsWith(MEMORY_TAG) && (!pin.from || String(pin.from.id) === TG_TOKEN.split(":")[0]);
    if (own) {
      mergeMemory(JSON.parse(pin.text.slice(MEMORY_TAG.length)));
      memory.messageId = pin.message_id;
      memory.saved = pin.text;
    }
    memory.pinned = Boolean(own);
    memory.covered = Boolean(pin && !own); // Telegram solo devuelve el fijado más nuevo
    memory.loaded = true;
    memory.error = null;
    return true;
  } catch (e) {
    memory.error = e.message;
    fail(`Memoria: no se pudo leer (${e.message}); no se envían alertas en este ciclo`);
    return false;
  }
}

/* ---------- Registro de picks de futbol: aciertos por apartado ---------- */

// Va en un segundo mensaje de Telegram. El fijado guarda su número; al reiniciar se lee reenviándolo un instante.
const BOOK_TAG = "CazaMomios · registro de picks (no borrar)";
const book = { loaded: false, messageId: null, saved: "", pending: [], week: {}, all: {}, weekKey: null, why: {}, error: null };
const BOOK_LABEL = {
  X: "⭐ Estrellas", R: "🏆 Resultado", G: "⚽ Goles", B: "🥅 Ambos anotan", C: "🚩 Córners", T: "🟨 Tarjetas",
  V: "✅ NBA/NFL verificadas", M: "🔸 NBA/NFL mejor disponible", E: "🔹 NBA/NFL estilo referencia",
  F: "✋ Faltas", S: "🎯 Tiros al arco del partido", P: "👤 Tiros por jugador",
};
const BOOK_CODE = { h2h: "R", double_chance: "R", totals: "G", both_teams_to_score: "B", total_corners: "C", total_cards: "T", total_fouls: "F", total_shots_on_target: "S" };

/* ---------- Aprendizaje: compara lo esperado con lo que pasó y se corrige ---------- */

// Además de lo enviado, anota en silencio picks de NBA/NFL que no mandó, para aprender más rápido
const SILENT_LABEL = { m: "Favoritos NBA/NFL", p: "Jugadores constantes", q: "Jugadores en racha o irregulares" };
const LEARN_MIN = num("LEARN_MIN", 20); // con menos picks no se cambia nada: sería reaccionar a la suerte
const bandOf = (pct) => (pct < 60 ? "~50" : pct < 70 ? "~60" : pct < 80 ? "~70" : "~80");
const bandName = (k) => ({ "~50": "50 a 59%", "~60": "60 a 69%", "~70": "70 a 79%", "~80": "80% o más" })[k];

// En pausa si acierta claramente menos de lo esperado (unas 1.5 desviaciones). Se sigue anotando y vuelve sola si se recupera
function underperforms(key, min = LEARN_MIN) {
  const t = book.all[key];
  if (!t || t[1] < min) return false;
  const exp = t[2] / 100, avg = exp / t[1];
  return (t[0] - exp) / Math.sqrt(t[1] * Math.max(0.05, avg * (1 - avg))) < -1.5;
}
const isPaused = (code, prob) => underperforms(code) || underperforms(bandOf(Math.round(prob * 100)), LEARN_MIN * 1.5);

// Probabilidad corregida con la experiencia. Con pocos picks casi no se mueve
function tuned(prob, code) {
  const t = book.all[code];
  if (!t || t[1] < LEARN_MIN) return prob;
  return Math.min(0.95, Math.max(0.05, prob + (t[0] - t[2] / 100) / (t[1] + 30)));
}

const learnedLines = () => [
  ...["~50", "~60", "~70", "~80"].filter((k) => book.all[k]?.[1]).map((k) => {
    const [h, n, p] = book.all[k];
    return `${bandName(k)}: acertó <b>${h} de ${n}</b> (${Math.round((h / n) * 100)}%, se esperaba ${Math.round(p / n)}%)${underperforms(k, LEARN_MIN * 1.5) ? " ⏸ en pausa" : ""}`;
  }),
  ...Object.keys(SILENT_LABEL).filter((k) => book.all[k]?.[1]).map((k) => `${SILENT_LABEL[k]} (solo observados): ${book.all[k][0]} de ${book.all[k][1]}`),
  ...Object.keys(BOOK_LABEL).filter((k) => underperforms(k)).map((k) => `⏸ ${BOOK_LABEL[k]}: en pausa, acierta menos de lo esperado`),
];

const WHY = { near: "por muy poco", min: "jugó pocos minutos", rout: "el partido fue paliza", red: "hubo expulsión", under: "rindió menos de lo esperado" };
function whyMissed([code, sel, point], r) {
  if ("VMEmpq".includes(code)) {
    const [kind, , player] = sel.split(":");
    const margin = Math.abs(r.hg - r.ag);
    if (kind === "ml" || kind === "sp") return margin <= 3 ? "near" : "under";
    const row = r.box?.[player] || {};
    const v = kind === "pra" ? row.pts + row.reb + row.ast : row[kind];
    if (Number.isFinite(row.min) && row.min < 20) return "min";
    if (Math.abs(v - point) <= (["pass", "rush", "rec"].includes(kind) ? 5 : 1.5)) return "near";
    return margin >= 20 ? "rout" : "under";
  }
  if (r.red) return "red";
  const v = { G: r.hg + r.ag, C: r.corners, T: r.cards, F: r.fouls, S: r.sot }[code];
  return Number.isFinite(v) && Math.abs(v - point) <= 1 ? "near" : "under";
}

function describePick([code, sel, point], r) {
  const [away = "Visitante", home = "Local"] = (r.event || "").split(" @ ");
  const title = (s) => s.replace(/(^|\s)\S/g, (x) => x.toUpperCase());
  if ("VME".includes(code)) {
    const [kind, side, player] = sel.split(":");
    if (kind === "ml") return `Gana ${side === "H" ? home : away}`;
    if (kind === "sp") return `${side === "H" ? home : away} ${point > 0 ? "+" : ""}${point}`;
    const row = r.box?.[player] || {};
    const label = { pts: "puntos", reb: "rebotes", ast: "asistencias", pra: "pts+reb+ast", pass: "yds de pase", rush: "yds de carrera", rec: "yds recibidas" }[kind];
    return `${title(player)} ${side === "O" ? "más" : "menos"} de ${point} ${label} (hizo ${kind === "pra" ? row.pts + row.reb + row.ast : row[kind]})`;
  }
  if (code === "P") return `${title(sel.slice(1))} ${point}+ ${sel[0] === "1" ? "al arco" : "tiros"} (hizo ${r.shots[sel.slice(1)][Number(sel[0])]})`;
  if (code === "R") return `Gana ${sel[0] === "H" ? home : away}${sel.endsWith("X") ? " o empate" : ""}`;
  if (code === "B") return `Ambos anotan: ${sel === "Y" ? "Sí" : "No"}`;
  const [value, label] = { G: [r.hg + r.ag, "goles"], C: [r.corners, "córners"], T: [r.cards, "tarjetas"], F: [r.fouls, "faltas"], S: [r.sot, "tiros al arco"] }[code];
  return `${sel === "O" ? "Más" : "Menos"} de ${point} ${label} (hubo ${value})`;
}

// [apartado, selección, línea, probabilidad en %, 1 si solo se observa]
function bookPick(c, game) {
  const pct = Math.round(c.pMed * 100);
  const code = BOOK_CODE[c.marketKey];
  if (code === "R") return [code, (c.name.startsWith(game.home_team) ? "H" : "A") + (c.marketKey === "double_chance" ? "X" : ""), 0, pct];
  return [code, c.name[0], c.point ?? 0, pct]; // O/U o Y/N
}

// NBA y NFL: se anotan por tipo de alerta (V, M, E)
const BOOK_STAT = {
  player_points: "pts", player_rebounds: "reb", player_assists: "ast", player_points_rebounds_assists: "pra",
  player_pass_yds: "pass", player_rush_yds: "rush", player_reception_yds: "rec",
};
async function bookAlert(code, c, silent = false) {
  if (!c.ctx?.espnId || isSoccer(c.ctx.sport)) return;
  const side = c.name === c.game.home_team ? "H" : "A";
  const sel = c.isProp ? `${BOOK_STAT[c.marketKey]}:${c.name[0]}:${norm(c.description)}` : `${c.marketKey === "h2h" ? "ml" : "sp"}:${side}`;
  const pick = [code, sel, c.point ?? 0, Math.round(c.pMed * 100), ...(silent ? [1] : [])];
  const same = book.pending.find((m) => m.i === c.ctx.espnId);
  if (same?.p.some((x) => x[0] === code && x[1] === sel)) return;
  if (same) same.p.push(pick);
  else book.pending.push({ i: c.ctx.espnId, t: Math.round(Date.parse(c.game.commence_time) / 60000), p: [pick] });
  await saveBook();
}

// Una vez por partido de NBA/NFL: el favorito, un jugador constante y uno irregular, solo para aprender
const observed = new Set();
async function observe(candidates) {
  const games = new Map();
  for (const c of candidates) {
    if (isSoccer(c.ctx?.sport) || !c.ctx?.espnId) continue;
    if (!games.has(c.ctx.espnId)) games.set(c.ctx.espnId, []);
    games.get(c.ctx.espnId).push(c);
  }
  for (const [id, list] of games) {
    if (observed.has(id) || book.pending.find((m) => m.i === id)?.x) continue;
    const left = Date.parse(list[0].game.commence_time) - Date.now();
    const props = list.filter((c) => c.isProp).sort((a, b) => b.pMed - a.pMed).slice(0, 8);
    if (left > PROPS_WINDOW_HOURS * 3600e3 || (!props.length && left > 45 * 60000)) continue;
    observed.add(id);
    const fav = list.filter((c) => c.marketKey === "h2h").sort((a, b) => b.pMed - a.pMed)[0];
    if (fav) await bookAlert("m", fav, true);
    let steady = false, streaky = false;
    for (const c of props) {
      if (steady && streaky) break;
      const { ok, form } = await solidForm(c);
      if (!form) continue;
      if (ok && !steady) { steady = true; await bookAlert("p", c, true); }
      if (!ok && !streaky) { streaky = true; await bookAlert("q", c, true); }
    }
    const entry = book.pending.find((m) => m.i === id);
    if (entry) entry.x = 1;
  }
}

function gradeAlert([, sel, point], r) {
  const [kind, side, player] = sel.split(":");
  if (kind === "ml" || kind === "sp") {
    const diff = (side === "H" ? r.hg - r.ag : r.ag - r.hg) + (kind === "sp" ? point : 0);
    return diff === 0 ? null : diff > 0;
  }
  const row = r.box?.[player];
  if (!row) return null; // no jugó
  const v = kind === "pra" ? row.pts + row.reb + row.ast : row[kind];
  return !Number.isFinite(v) || v === point ? null : v > point === (side === "O");
}

// true / false / null (no se puede calificar)
function gradePick([code, sel, point, pct], r) {
  if (!r.regular || r.hg === null || r.ag === null) return null;
  if ("VMEmpq".includes(code)) return gradeAlert([code, sel, point, pct], r);
  if (code === "P") {
    const v = r.shots?.[sel.slice(1)];
    return v ? v[Number(sel[0])] >= point : null;
  }
  if (code === "R") {
    const diff = sel[0] === "H" ? r.hg - r.ag : r.ag - r.hg;
    return sel.endsWith("X") ? diff >= 0 : diff > 0;
  }
  if (code === "B") return (r.hg > 0 && r.ag > 0) === (sel === "Y");
  const v = { G: r.hg + r.ag, C: r.corners, T: r.cards, F: r.fouls, S: r.sot }[code];
  if (!Number.isFinite(v) || v === point) return null;
  return v > point === (sel === "O");
}

function mondayOf(ms) {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(ms));
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

const addTo = (totals, code, hit, pct) => {
  const t = (totals[code] ||= [0, 0, 0]); // aciertos, total, suma de probabilidades
  t[0] += hit ? 1 : 0; t[1]++; t[2] += pct;
};

async function gradePending(results) {
  const reports = [];
  book.pending = book.pending.filter((m) => {
    const r = (results || []).find((x) => x.id === m.i);
    if (!r) return Date.now() / 60000 - m.t < 5 * 1440; // aplazado o sin datos: se descarta a los 5 días
    const lines = [];
    for (const p of m.p) {
      const hit = gradePick(p, r);
      if (hit === null) continue;
      const silent = p[4] === 1;
      addTo(book.all, p[0], hit, p[3]);
      if (!"mpq".includes(p[0])) addTo(book.all, bandOf(p[3]), hit, p[3]);
      if (silent) continue;
      addTo(book.week, p[0], hit, p[3]);
      const why = hit ? null : whyMissed(p, r);
      if (why) book.why[why] = (book.why[why] || 0) + 1;
      lines.push(`${hit ? "✅" : "❌"} ${esc(describePick(p, r))}${why ? ` · ${WHY[why]}` : ""}`);
    }
    if (lines.length) reports.push(`<b>📋 ${esc(r.event || "Partido")}</b> (${r.ag}-${r.hg})\n${lines.join("\n")}`);
    const star = m.s && gradePick(m.s, r);
    if (typeof star === "boolean") for (const totals of [book.week, book.all]) addTo(totals, "X", star, m.s[3]);
    return false;
  });
  if (!reports.length) return;
  await saveBook(); // primero se guarda, para no calificar dos veces si algo falla al avisar
  for (let i = 0; i < reports.length; i += 6) await sendTelegram(reports.slice(i, i + 6).join("\n\n"));
}

const bookLines = (totals) => Object.keys(BOOK_LABEL).filter((k) => totals[k]?.[1])
  .map((k) => { const [h, n, p] = totals[k]; return `${BOOK_LABEL[k]}: <b>${h} de ${n}</b> (${Math.round((h / n) * 100)}%, se esperaba ${Math.round(p / n)}%)`; });

async function weeklySummary() {
  const key = mondayOf(Date.now());
  book.weekKey ||= key;
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }).format(new Date()));
  if (book.weekKey === key || hour < 9) return;
  const lines = bookLines(book.week);
  if (lines.length) {
    const res = await sendTelegram(`<b>📊 Resumen de la semana</b>\n\n${lines.join("\n")}\n\n<b>Desde que empezó el registro</b>\n${bookLines(book.all).join("\n")}\n\n<b>🧠 Lo que va aprendiendo</b>\n${learnedLines().join("\n")}${Object.keys(book.why).length ? `\nPor qué falló: ${Object.entries(book.why).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${WHY[k]} (${n})`).join(", ")}` : ""}\n\nCon menos de ${LEARN_MIN} picks no cambia nada, todavía puede ser suerte`);
    if (!res.ok) return;
  }
  book.week = {};
  book.weekKey = key;
}

async function loadBook() {
  if (book.loaded || !TG_TOKEN || !TG_CHAT_ID) return;
  try {
    if (book.messageId) {
      const copy = await tgCall("forwardMessage", { from_chat_id: TG_CHAT_ID, message_id: book.messageId, disable_notification: true });
      await tgCall("deleteMessage", { message_id: copy.message_id }).catch(() => {});
      if (!copy.text?.startsWith(BOOK_TAG)) throw new Error("mensaje inesperado");
      const d = JSON.parse(copy.text.slice(BOOK_TAG.length));
      Object.assign(book, { saved: copy.text, week: d.week || {}, all: d.all || {}, why: d.why || {}, weekKey: d.weekKey || null });
      book.pending.push(...(d.pending || []).filter((m) => !book.pending.some((x) => x.i === m.i)));
    }
    book.loaded = true;
    book.error = null;
  } catch (e) {
    book.error = e.message;
    if (/not found/i.test(e.message)) Object.assign(book, { messageId: null, loaded: true }); // lo borraron: se empieza de nuevo
    console.error(`Registro: no se pudo leer (${e.message})`);
  }
}

async function saveBook() {
  if (!book.loaded || !TG_TOKEN || !TG_CHAT_ID) return;
  const make = () => `${BOOK_TAG}\n${JSON.stringify({ weekKey: book.weekKey, week: book.week, all: book.all, why: book.why, pending: book.pending })}`;
  // Límite de Telegram: primero se sueltan los que solo se observan
  while (make().length > 4000 && book.pending.length) {
    const quiet = book.pending.findLast((m) => m.p.some((x) => x[4] === 1));
    if (!quiet) { book.pending.shift(); continue; }
    quiet.p = quiet.p.filter((x) => x[4] !== 1);
    if (!quiet.p.length) book.pending = book.pending.filter((m) => m !== quiet);
  }
  const text = make();
  if (text === book.saved || (!book.messageId && !book.pending.length)) return;
  try {
    if (book.messageId) await tgCall("editMessageText", { message_id: book.messageId, text });
    else book.messageId = (await tgCall("sendMessage", { text, disable_notification: true })).message_id;
    book.saved = text;
    book.error = null;
  } catch (e) {
    book.error = e.message;
    if (/not found/i.test(e.message)) book.messageId = null;
    console.error(`Registro: no se pudo guardar (${e.message})`);
  }
}

async function saveMemory() {
  if (!TG_TOKEN || !TG_CHAT_ID || !memory.loaded) return;
  const text = memoryText();
  if (text === memory.saved && memory.pinned) return;
  try {
    if (memory.messageId && memory.covered) {
      // Alguien fijó otro mensaje después: se manda uno nuevo para volver a quedar primero
      await tgCall("deleteMessage", { message_id: memory.messageId }).catch(() => {});
      memory.messageId = null;
    }
    if (!memory.messageId) {
      memory.messageId = (await tgCall("sendMessage", { text, disable_notification: true })).message_id;
      memory.pinned = false;
    } else if (text !== memory.saved) {
      await tgCall("editMessageText", { message_id: memory.messageId, text });
    }
    memory.saved = text;
    if (!memory.pinned) await tgCall("pinChatMessage", { message_id: memory.messageId, disable_notification: true });
    memory.pinned = true;
    memory.covered = false;
    memory.lastSavedAt = new Date().toISOString();
    memory.error = null;
  } catch (e) {
    memory.error = e.message;
    fail(`Memoria: no se pudo guardar (${e.message})`);
  }
}

async function sendAlerts(candidates) {
  const now = Date.now();
  candidates.sort((a, b) => b.pMed - a.pMed || b.edgePct - a.edgePct || b.score - a.score);
  const usedGames = new Set();
  let count = 0;

  for (const c of candidates) {
    if (count >= MAX_ALERTS_PER_CYCLE) break;
    if (usedGames.has(c.game.id)) continue; // una sola derecha por partido (evita picks correlacionados)
    if (Date.parse(c.game.commence_time) - Date.now() < MIN_LEAD_MIN * 60000) continue;

    const gameKey = `game|${c.game.id}`;
    if (now - (state.sent.get(gameKey) || 0) < COOLDOWN_MIN * 60000) continue;

    if (!(await solidForm(c)).ok) continue;
    if (isPaused("V", c.pMed)) { await bookAlert("V", c, true); continue; }
    if (toDecimal(c.best.price) * tuned(c.pMed, "V") - 1 < c.minEdge / 100) continue;

    // Sin reporte de lesiones se arriesga lo mínimo
    const wanted = c.ctx?.injuriesKnown === false ? 0.5 : unitsFor(c.edgePct);
    const units = Math.min(wanted, DAILY_MAX_UNITS - state.units);
    if (units < 0.5) {
      console.log(`Tope diario alcanzado (${state.units}/${DAILY_MAX_UNITS}u): no se envían más`);
      break;
    }

    const minAccept = toAmerican((1 + c.minEdge / 100) / tuned(c.pMed, "V"));
    const when = new Intl.DateTimeFormat("es-MX", {
      timeZone: TZ, weekday: "short", hour: "2-digit", minute: "2-digit",
    }).format(new Date(c.game.commence_time));

    const res = await sendTelegram(
      `<b>CazaMomios ${c.ctx?.injuriesKnown === false ? "DERECHA (lesiones sin verificar)" : c.ctx && isFresh(c.ctx) ? "DERECHA VERIFICADA" : "DERECHA SIN VERIFICAR"}</b>\n` +
        `<b>${esc(c.game.away_team)} @ ${esc(c.game.home_team)}</b> (${esc(when)})\n` +
        `<b>${esc(pickLabel(c))}</b>\n` +
        `Mejor: <b>${fmtOdds(c.best.price)}</b> (${esc(c.best.book)}) | ${c.books} casas\n` +
        (DETAILS ? `Prob. consenso: <b>${(c.pMed * 100).toFixed(1)}%</b> | Edge: <b>${c.edgePct.toFixed(1)}%</b> | Score: ${c.score}\n` : "") +
        minText(minAccept) +
        (await calienteText(c, (1 + c.minEdge / 100) / c.pMed)) +
        (await formText(c)) +
        standingsText(c) +
        matchupText(c) +
        (DETAILS ? `Revisión: ${esc(c.reasons.join(" · "))}\n` : "") +
        `Stake: <b>${units}u ($${(units * UNIT).toFixed(0)} MXN)</b> | Hoy: ${state.units + units}/${DAILY_MAX_UNITS}u`
    );
    if (!res.ok) continue;
    state.sent.set(gameKey, now);
    state.units += units;
    await bookAlert("V", c);
    state.lastAlertAt = new Date().toISOString();
    await saveMemory();
    usedGames.add(c.game.id);
    count++;
  }
  return count;
}

/* ---------- Árbitro (PropLine) ---------- */

const refCache = new Map();
async function getReferee(sport, game) {
  if (!PROPLINE_API_KEY) return null;
  try {
    const list = await cached(refCache, sport, 180, async () => {
      if (state.propline >= PROPLINE_DAILY_BUDGET) throw new Error("presupuesto diario agotado");
      state.propline++;
      const r = await fetch(`${PROPLINE_BASE}/sports/${PROPLINE_SPORT[sport]}/referees?apiKey=${PROPLINE_API_KEY}`, { signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return (await r.json()).referees || [];
    });
    const start = Date.parse(game.commence_time);
    const ref = list.find((x) => {
      const n = x.next_match;
      if (!n) return false;
      if (String(n.event_id) === String(game.providerId)) return true;
      return Math.abs(Date.parse(n.commence_time) - start) < 6 * 3600e3 && clubName(n.home_team) === clubName(game.home_team) && clubName(n.away_team) === clubName(game.away_team);
    });
    return ref && Number.isFinite(Number(ref.cards_per_match)) ? { name: ref.referee, matches: Number(ref.matches), cards: Number.isFinite(Number(ref.yellow_cards_per_match ?? NaN)) && Number.isFinite(Number(ref.red_cards_per_match ?? NaN))
      ? Number(ref.yellow_cards_per_match) + 2 * Number(ref.red_cards_per_match) : Number(ref.cards_per_match) } : null; // la roja vale 2, como en las casas
  } catch (e) {
    console.error(`Árbitro: ${e.message}`);
    return null;
  }
}

/* ---------- Ficha de futbol: un mensaje por partido con todos los apartados ---------- */

const FICHA = [
  ["result", "🏆 Resultado (90 min)"], ["totals", "⚽ Goles"], ["both_teams_to_score", "🥅 Ambos anotan"],
  ["total_corners", "🚩 Córners"], ["total_cards", "🟨 Tarjetas"], ["total_fouls", "✋ Faltas"], ["total_shots_on_target", "🎯 Tiros al arco del partido"],
];

const fichaName = (c) =>
  c.marketKey === "both_teams_to_score" ? (c.name === "Yes" ? "Sí" : "No")
    : c.marketKey === "h2h" ? `Gana ${c.name}` : c.marketKey === "double_chance" ? `Gana ${c.name}` : SOCCER_TOTAL[c.marketKey] ? `${c.name === "Over" ? "Más" : "Menos"} de ${c.point}` : c.name;

// La meta de cada apartado: ni la línea regalada (+0.5) ni la improbable
function fichaPick(list, key, ctx, game) {
  // Un solo resultado por partido: el favorito gana, o gana o empata si no es claro. Nunca las dos
  if (key === "result") {
    const fav = list.filter((c) => c.marketKey === "h2h").sort((a, b) => b.pMed - a.pMed)[0];
    if (!fav) return undefined;
    const safe = list.find((c) => c.marketKey === "double_chance" && c.name === `${fav.name} o empate`);
    const pick = (fav.pMed >= 0.6 && supported(ctx, fav, game)) || !safe ? fav : safe;
    if (supported(ctx, pick, game) !== true) return undefined;
    return { ...pick, hist: soccerHits(ctx, pick, game) };
  }
  const options = list.filter((c) => c.marketKey === key).map((c) => ({ ...c, hist: soccerHits(ctx, c, game) }));
  return options
    .filter((c) => c.pMed >= 0.52 && c.pMed <= 0.78 && !(key === "totals" && c.point < 1))
    .filter((c) => supported(ctx, c, game) === true)
    .filter((c) => !c.hist || c.hist.total < 6 || c.hist.hits / c.hist.total >= 0.4)
    .sort((a, b) => Math.abs(a.pMed - 0.63) - Math.abs(b.pMed - 0.63))[0];
}

// Tiros por jugador: las casas solo ofrecen "N o más", sin el lado contrario, así que no se puede quitar su comisión
function playerShots(books, ctx, lineup) {
  const groups = new Map();
  for (const b of books) {
    for (const m of b.markets) {
      const kind = { player_shots_on_target: 1, player_shots: 0 }[m.key];
      if (kind === undefined) continue;
      for (const o of m.outcomes) {
        const plus = /^(\d+)\+/.exec(o.label || "");
        const n = plus ? Number(plus[1]) : /^over/i.test(o.label || "") && Number.isFinite(o.point) ? Math.floor(o.point) + 1 : null;
        if (!n || !o.description || !o.price) continue;
        const key = `${kind}|${norm(o.description)}|${n}`;
        if (!groups.has(key)) groups.set(key, { kind, n, player: o.description, prices: [] });
        const g = groups.get(key);
        if (!g.prices.some((p) => p.book === b.title)) g.prices.push({ price: o.price, book: b.title });
      }
    }
  }
  const best = new Map();
  for (const g of groups.values()) {
    if (lineup && !lineup.starters.has(norm(g.player))) continue; // con alineación, solo titulares
    const isHurt = (p) => [norm(p.name), norm(p.full)].includes(norm(g.player));
    if (!lineup && ["home", "away"].some((s) => ctx.absences?.[s]?.some((p) => p.out && isHurt(p)))) continue;
    const games = ctx.shots?.[norm(g.player)] || [];
    const hits = games.filter((v) => v[g.kind] >= g.n).length;
    const implied = median(g.prices.map((p) => 1 / toDecimal(p.price)));
    // Solo los que cumplieron siempre, con al menos 4 partidos jugados, y que las casas también ven probables
    if (games.length < 4 || hits < games.length || implied < 0.55 || implied > 0.93) continue;
    const top = g.prices.reduce((a, b) => (toDecimal(b.price) > toDecimal(a.price) ? b : a));
    const row = { ...g, hits, total: games.length, implied, top, rate: hits / games.length };
    const prev = best.get(norm(g.player));
    if (!prev || row.implied > prev.implied) best.set(norm(g.player), row);
  }
  return [...best.values()].sort((a, b) => b.total - a.total || b.implied - a.implied).slice(0, 3);
}

// Alineación oficial en ESPN. null = todavía no sale (nunca se supone)
async function getLineup(ctx) {
  if (!ctx.espnId || !ctx.teamIds) return null;
  try {
    const r = await fetch(`${ESPN_SITE_BASE}/soccer/${SOCCER_SLUG[ctx.sport]}/summary?event=${ctx.espnId}`, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const rosters = (await r.json()).rosters || [];
    const lineup = { starters: new Set(), missing: {}, formation: {} };
    for (const side of ["home", "away"]) {
      const team = rosters.find((t) => String(t.team?.id) === ctx.teamIds[side]);
      const names = (team?.roster || []).filter((p) => p.athlete?.displayName);
      const xi = names.filter((p) => p.starter === true).map((p) => norm(p.athlete.displayName));
      if (xi.length !== 11) return null;
      xi.forEach((n) => lineup.starters.add(n));
      const squad = new Set(names.map((p) => norm(p.athlete.displayName)));
      lineup.formation[side] = team.formation || null;
      lineup.missing[side] = ctx.regulars?.[side]
        ? ctx.regulars[side].filter((p) => !xi.includes(norm(p.name))).map((p) => ({ ...p, bench: squad.has(norm(p.name)) }))
        : null;
    }
    return lineup;
  } catch (e) {
    console.error(`Alineación ${ctx.event}: ${e.message}`);
    return null;
  }
}

function lineupText(game, lineup) {
  return ["away", "home"].map((side) => {
    const team = side === "home" ? game.home_team : game.away_team;
    const miss = lineup.missing[side];
    const detail = !miss ? "sin historial para comparar"
      : !miss.length ? "juega con sus habituales"
        : `${miss.length >= 3 ? "⚠️ " : ""}${miss.length === 1 ? "no abre 1 titular habitual" : `no abren ${miss.length} titulares habituales`}: ${miss.map((p) => `${p.name} (${p.bench ? "banca" : "no convocado"})`).join(", ")}`;
    return `<b>${esc(team)}</b>${lineup.formation[side] ? ` ${esc(lineup.formation[side])}` : ""}: ${esc(detail)}\n`;
  }).join("");
}

// Habituales que no juegan: con alineación, los que no abren; antes, los lesionados o suspendidos. null = no se sabe
function absentCount(ctx, lineup, side) {
  if (lineup) return lineup.missing[side]?.length ?? null;
  return ctx.absences?.[side] ? ctx.absences[side].filter((p) => p.out && p.regular).length : null;
}

// Con 3 o más habituales fuera no se recomienda ese equipo
const weakened = (game, ctx, lineup, c) =>
  ["home", "away"].some((side) => c.name.startsWith(side === "home" ? game.home_team : game.away_team) && absentCount(ctx, lineup, side) >= 3);

function absencesText(game, ctx) {
  const lines = ["away", "home"].map((side) => {
    const team = side === "home" ? game.home_team : game.away_team;
    const list = ctx.absences?.[side];
    if (!list) return `<b>${esc(team)}</b>: sin fuente de lesiones para este equipo`;
    if (!list.length) return `<b>${esc(team)}</b>: sin bajas importantes`;
    const show = (p) => `${p.name}${p.regular ? " ⭐" : ""}${p.reason ? ` (${p.reason})` : ""}`;
    const out = list.filter((p) => p.out).slice(0, 7), doubt = list.filter((p) => !p.out).slice(0, 4);
    return `<b>${esc(team)}</b>` +
      (out.length ? `\n  ❌ Fuera: ${esc(out.map(show).join("; "))}` : "") + (doubt.length ? `\n  ❓ Duda: ${esc(doubt.map(show).join("; "))}` : "");
  });
  const any = ctx.absences?.home?.some((p) => p.regular) || ctx.absences?.away?.some((p) => p.regular);
  return `<b>🏥 Bajas</b>${any ? " (⭐ = titular habitual)" : ""}\n${lines.join("\n")}\n\n`;
}

// Un equipo mermado contra uno más completo: se muestra qué paga el rival. La probabilidad sale de los momios,
// que ya incluyen las bajas conocidas; no se le suma nada inventado.
function edgeText(game, ctx, lineup, all) {
  const n = { home: absentCount(ctx, lineup, "home"), away: absentCount(ctx, lineup, "away") };
  if (n.home === null || n.away === null || Math.abs(n.home - n.away) < 2) return "";
  const strong = n.home < n.away ? "home" : "away";
  const name = { home: game.home_team, away: game.away_team };
  const weak = strong === "home" ? "away" : "home";
  const find = (key, label) => all.find((c) => c.marketKey === key && c.name === label);
  const options = [find("h2h", name[strong]), find("double_chance", `${name[strong]} o empate`)].filter(Boolean)
    .map((c) => `${c.marketKey === "h2h" ? "gana" : "gana o empata"} ${(c.pMed * 100).toFixed(0)}% (mínimo ${fmtOdds(toAmerican(1 / c.pMed))})`);
  return `⚖️ <b>${esc(name[strong])} llega más completo</b>: ${n[strong]} habituales fuera contra ${n[weak]} de ${esc(name[weak])}` +
    `${options.length ? `. Según las casas: ${options.join(", ")}` : ""}\n\n`;
}

async function sendFicha(game, ctx, books, passed, lineup) {
  const key = `${lineup ? FINAL_KEY : "ficha"}|${game.id}`;
  const resent = Boolean(lineup) && state.sent.has(`final|${game.id}`); // ya se había mandado: no se cuenta el monto otra vez
  if (state.sent.has(key)) return 0;
  const all = buildCandidates(books, true);
  const bestStar = passed.filter((c) => !isPaused(BOOK_CODE[c.marketKey], c.pMed)).filter((c) => !(c.marketKey === "totals" && c.point < 1) && c.name !== DC_ANY && !weakened(game, ctx, lineup, c)).sort((a, b) => b.pMed - a.pMed || b.edgePct - a.edgePct)[0];
  const star = underperforms("X") ? undefined : bestStar; // en pausa se sigue calificando, sin mandarla
  const rows = [], briefRows = [], missing = [], log = [];
  for (const [market, title] of FICHA) {
    // Si la estrella es de resultado, esa es la única línea de resultado
    const c = market === "result" && star && ["h2h", "double_chance"].includes(star.marketKey)
      ? { ...star, hist: soccerHits(ctx, star, game) } : fichaPick(all, market, ctx, game);
    if (!c) { missing.push(title.replace(/^\S+ /, "")); continue; }
    const code = BOOK_CODE[c.marketKey];
    if (isPaused(code, c.pMed)) { log.push([...bookPick(c, game), 1]); continue; } // se observa sin mandarlo
    log.push(bookPick(c, game));
    briefRows.push(`${title}: <b>${esc(fichaName(c))}</b> (mín. ${fmtOdds(toAmerican(1 / tuned(c.pMed, code)))})`);
    rows.push(`${title}: <b>${esc(fichaName(c))}</b> · ${(c.pMed * 100).toFixed(0)}% · mínimo ${fmtOdds(toAmerican(1 / c.pMed))}${c.hist ? ` · recientes ${c.hist.hits}/${c.hist.total}` : ""}`);
  }
  const allShots = playerShots(books, ctx, lineup);
  const shots = underperforms("P") ? [] : allShots;
  // Con pocos mercados publicados se espera al siguiente ciclo; con mercados y sin respaldo, se dice
  if (new Set(all.map((c) => c.marketKey)).size < 2) return 0;
  if (!shots.length) missing.push("Tiros por jugador");

  // El monto solo se da en la definitiva, ya con la alineación confirmada
  const canStake = Boolean(lineup) && star && DAILY_MAX_UNITS - state.units >= 0.5;
  const when = new Intl.DateTimeFormat("es-MX", { timeZone: TZ, weekday: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(game.commence_time));
  // Versión corta: picks y estrella
  const brief =
    `<b>⚽ ${LEAGUE_NAME[ctx.sport]}${lineup ? " · alineación ✅" : " · PREVIA, no metas nada aún"}</b>\n<b>${esc(game.away_team)} @ ${esc(game.home_team)}</b> (${esc(when)})\n\n` +
    (star
      ? `⭐ <b>${esc(pickLabel(star))}</b>\nMínimo ${fmtOdds(toAmerican((1 + star.minEdge / 100) / star.pMed))}${canStake ? ` · <b>$${(0.5 * UNIT).toFixed(0)}</b>` : lineup ? " · tope diario alcanzado, no la metas" : ""}\n\n`
      : `Sin ⭐ en este partido\n\n`) +
    `${briefRows.length ? briefRows.join("\n") : "Nada con buen respaldo: mejor déjalo pasar"}\n` +
    (shots.length ? `\n👤 <b>Tiros por jugador</b>\n${shots.map((s) => `${esc(s.player)}: <b>${s.n}+ ${s.kind ? "al arco" : "tiros"}</b>`).join("\n")}\n` : "");
  const head =
    `<b>⚽ FICHA ${lineup ? "DEFINITIVA ✅" : "PREVIA"} · ${LEAGUE_NAME[ctx.sport]}</b>\n<b>${esc(game.away_team)} @ ${esc(game.home_team)}</b> (${esc(when)})\n\n` +
    (lineup ? `<b>📋 Alineación confirmada</b>\n${lineupText(game, lineup)}\n`
      : `⏳ Todavía no sale la alineación (normalmente 1 hora antes). <b>No metas nada aún</b>: te mando la definitiva\n\n`) +
    absencesText(game, ctx) +
    edgeText(game, ctx, lineup, all) +
    (star
      ? `⭐ <b>Pasó tus filtros:</b> ${esc(pickLabel(star))}\n${(star.pMed * 100).toFixed(1)}% · ${minText(toAmerican((1 + star.minEdge / 100) / star.pMed))}` +
        (canStake ? `Stake: <b>0.5u ($${(0.5 * UNIT).toFixed(0)} MXN)</b> | Hoy: ${state.units + 0.5}/${DAILY_MAX_UNITS}u\n` : lineup ? `Tope diario alcanzado: hoy ya no la metas\n` : `Falta confirmar con la alineación\n`)
      : `Ninguna opción pasó todos tus filtros. Lo de abajo es orientación, no recomendación\n`) +
    `\n<b>Opción por apartado</b>\n${rows.join("\n")}\n` +
    (shots.length
      ? `\n<b>👤 Tiros por jugador</b>${lineup ? " (titulares confirmados)" : " (si es titular)"}\n${shots.map((s) => `${esc(s.player)}: <b>${s.n}+ ${s.kind ? "al arco" : "tiros"}</b> · cumplió ${s.hits}/${s.total} · paga ${fmtOdds(s.top.price)} (${esc(s.top.book)})`).join("\n")}\n`
      : "") +
    (missing.length ? `\nSin opción clara o sin momios: ${esc(missing.join(", "))}\n` : "") +
    `\n⚠️ No las metas todas: son del mismo partido y pueden perder juntas\n`;
  const context = `\n<b>Cómo llegan</b>\n${soccerText({ game, ctx })}`;
  const res = await sendTelegram(!DETAILS ? brief : head.length + context.length < 3900 ? head + context : head);
  if (!res.ok) return 0;
  state.sent.set(key, Date.now());
  if (canStake && !resent) state.units += 0.5;
  if (lineup && ctx.espnId) {
    log.push(...allShots.map((x) => ["P", `${x.kind}${norm(x.player)}`, x.n, Math.round(x.implied * 95), ...(shots.length ? [] : [1])]));
    book.pending = book.pending.filter((m) => m.i !== ctx.espnId);
    book.pending.push({ i: ctx.espnId, t: Math.round(Date.parse(game.commence_time) / 60000), p: log, ...(bestStar ? { s: bookPick(bestStar, game) } : {}) });
    await saveBook();
  }
  state.lastAlertAt = new Date().toISOString();
  await saveMemory();
  return 1;
}

async function sendFallback(pool) {
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" }).format(new Date()));
  if (!FALLBACK_ENABLED || hour < FALLBACK_HOUR || state.units > 0 || state.fallbackDay === state.day) return 0;
  const ranked = pool
    .filter((x) => Date.parse(x.game.commence_time) - Date.now() >= MIN_LEAD_MIN * 60000)
    .sort((a, b) => b.pMed - a.pMed || b.edgePct - a.edgePct || b.score - a.score);
  let c = null;
  for (const x of ranked.slice(0, 15)) {
    if (!(await solidForm(x)).ok) continue;
    if (isPaused("M", x.pMed)) { await bookAlert("M", x, true); break; } // en pausa: solo se observa el mejor
    c = x;
    break;
  }
  if (!c) return 0;
  const units = Math.min(FALLBACK_UNITS, DAILY_MAX_UNITS);
  const level = c.pMed >= 0.65 ? "ALTA" : "MEDIA";
  const when = new Intl.DateTimeFormat("es-MX", { timeZone: TZ, weekday: "short", hour: "2-digit", minute: "2-digit" })
    .format(new Date(c.game.commence_time));
  const res = await sendTelegram(
    `<b>CazaMomios MEJOR DISPONIBLE · Probabilidad ${level}</b>\n` +
      `⚠️ <b>NO pasó tus filtros</b>. Apostarlo es opcional\n` +
      `<b>${esc(c.game.away_team)} @ ${esc(c.game.home_team)}</b> (${esc(when)})\n` +
      `<b>${esc(pickLabel(c))}</b>\n` +
      `Mejor: <b>${fmtOdds(c.best.price)}</b> (${esc(c.best.book)}) | ${c.books} casas\n` +
      (DETAILS ? `Prob. consenso: <b>${(c.pMed * 100).toFixed(1)}%</b> | Edge: <b>${c.edgePct.toFixed(1)}%</b>\n` : "") +
      (c.edgePct <= 0 ? `Sin ventaja: el momio paga lo justo o menos\n` : "") +
      minText(toAmerican(1 / c.pMed)) +
      (await calienteText(c, 1 / c.pMed)) +
      (await formText(c)) +
      standingsText(c) +
      matchupText(c) +
      (DETAILS ? `Revisión: ${esc(c.reasons.join(" · "))}\n` : "") +
      `Stake máximo: <b>${units}u ($${(units * UNIT).toFixed(0)} MXN)</b>`
  );
  if (!res.ok) return 0;
  state.fallbackDay = state.day;
  state.units += units;
  await bookAlert("M", c);
  state.sent.set(`game|${c.game.id}`, Date.now());
  state.lastAlertAt = new Date().toISOString();
  await saveMemory();
  return 1;
}

/* ---------- Últimos 5 juegos (ESPN) ---------- */

const STAT_NAMES = {
  player_points: ["points"],
  player_rebounds: ["totalRebounds"],
  player_assists: ["assists"],
  player_points_rebounds_assists: ["points", "totalRebounds", "assists"],
  player_pass_yds: ["passingYards"],
  player_rush_yds: ["rushingYards"],
  player_reception_yds: ["receivingYards"],
};
const gamelogCache = new Map(); // solo números: guardar la respuesta completa llenaba la memoria

// Un error suelto se anota en Logs en vez de tirar el servidor
process.on("unhandledRejection", (e) => console.error(`Error no controlado: ${e?.stack || e}`));

async function lastFive(c) {
  const id = c.ctx?.players?.[norm(c.description)]?.id;
  const wanted = STAT_NAMES[c.marketKey];
  if (!id || !wanted) return null;
  const path = c.ctx.sport === "basketball_nba" ? "basketball/nba" : "football/nfl";
  try {
    let data = gamelogCache.get(`${path}/${id}`);
    if (!data || Date.now() - data.at > 3 * 3600e3) {
      const r = await fetch(`${ESPN_WEB_BASE}/${path}/athletes/${id}/gamelog`, { signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const full = await r.json();
      const names = full.names || [];
      const keep = [...new Set(Object.values(STAT_NAMES).flat())].filter((n) => names.includes(n));
      const slim = {
        names: keep,
        events: {},
        seasonTypes: (full.seasonTypes || []).map((s) => ({
          displayName: s.displayName,
          categories: (s.categories || []).map((cat) => ({
            events: (cat.events || []).map((e) => ({ eventId: e.eventId, stats: keep.map((n) => e.stats?.[names.indexOf(n)]) })),
          })),
        })),
      };
      for (const [k, e] of Object.entries(full.events || {})) slim.events[k] = { gameDate: e.gameDate };
      data = { at: Date.now(), json: JSON.parse(JSON.stringify(slim)) }; // copia: no retiene la respuesta original
      if (gamelogCache.size >= 300) gamelogCache.delete(gamelogCache.keys().next().value);
      gamelogCache.set(`${path}/${id}`, data);
    }
    const g = data.json;
    const cols = wanted.map((n) => (g.names || []).indexOf(n));
    if (cols.includes(-1)) return null;
    const games = (g.seasonTypes || [])
      .filter((s) => !/preseason/i.test(s.displayName || ""))
      .flatMap((s) => (s.categories || []).flatMap((cat) => cat.events || []))
      .map((e) => ({
        date: Date.parse(g.events?.[e.eventId]?.gameDate),
        value: cols.reduce((sum, i) => sum + Number(e.stats?.[i]), 0),
      }))
      .filter((x) => Number.isFinite(x.date) && Number.isFinite(x.value))
      .sort((a, b) => b.date - a.date);
    const season = games.map((x) => x.value);
    games.splice(5);
    if (!games.length) return null;
    const ok = (v) => (c.name === "Over" ? v > c.point : v < c.point);
    const hits = games.filter((x) => ok(x.value)).length;
    const ten = season.slice(0, 10);
    return { hits, ten: ten.filter(ok).length, tenTotal: ten.length, average: season.reduce((a, b) => a + b, 0) / season.length, total: games.length, values: games.map((x) => x.value) };
  } catch (e) {
    console.error(`Gamelog ${c.description}: ${e.message}`);
    return null;
  }
}

// Un prop solo sale si no es una racha corta: 4 de los últimos 5, 7 de los últimos 10 y el promedio de la temporada
// del lado correcto. Sin historial no se manda.
async function solidForm(c) {
  if (!c.isProp) return { ok: true, form: undefined };
  const f = await lastFive(c);
  const ok = Boolean(f) && f.total === 5 && f.hits >= 4 && f.tenTotal === 10 && f.ten >= 7 && (c.name === "Over" ? f.average > c.point : f.average < c.point);
  return { ok, form: f };
}

async function formText(c, form) {
  if (!DETAILS) return "";
  if (!c.isProp) return "";
  const f = form === undefined ? await lastFive(c) : form;
  if (!f) return "Últimos juegos: sin datos\n";
  return `Últimos ${f.total}: cumplió ${f.hits} (${f.values.join(", ")}; el más reciente primero)\n`;
}

// Over de un jugador NBA cuyo equipo tiene titulares fuera
const hasOpportunity = (c) => Number(c.ctx?.sport === "basketball_nba" && c.ctx?.teamCheck?.[c.ctx.players?.[norm(c.description)]?.side]?.out?.length > 0);

async function sendStyle(stylePool) {
  if (state.styleDay !== state.day) {
    state.styleDay = state.day;
    state.styleCount = 0;
  }
  let count = 0;
  for (const c of [...stylePool].sort((a, b) => hasOpportunity(b) - hasOpportunity(a) || b.pMed - a.pMed || b.edgePct - a.edgePct)) {
    if (state.styleCount >= STYLE_MAX_PER_DAY || state.units + STYLE_UNITS > DAILY_MAX_UNITS) break;
    if (Date.parse(c.game.commence_time) - Date.now() < MIN_LEAD_MIN * 60000) continue;
    if (Date.now() - (state.sent.get(`game|${c.game.id}`) || 0) < COOLDOWN_MIN * 60000) continue;
    const { ok, form } = await solidForm(c);
    if (!ok) continue;
    if (isPaused("E", c.pMed)) { await bookAlert("E", c, true); continue; }
    const res = await sendTelegram(
      `<b>CazaMomios ESTILO REFERENCIA (Over de jugador)</b>\n` +
        `<b>${esc(c.game.away_team)} @ ${esc(c.game.home_team)}</b>\n` +
        `<b>${esc(pickLabel(c))}</b>\n` +
        `Mejor: <b>${fmtOdds(c.best.price)}</b> (${esc(c.best.book)}) | ${c.books} casas\n` +
        (DETAILS ? `Prob. consenso: <b>${(c.pMed * 100).toFixed(1)}%</b> | Edge: <b>${c.edgePct.toFixed(1)}%</b>\n` : "") +
        `⚠️ Puede perder: se parece a tus aciertos, no garantiza nada\n` +
        minText(toAmerican(1 / c.pMed)) +
        (await calienteText(c, 1 / c.pMed)) +
        (await formText(c, form)) +
        matchupText(c) +
        (DETAILS ? `Revisión: ${esc(c.reasons.join(" · "))}\n` : "") +
        `Stake: <b>${STYLE_UNITS}u ($${(STYLE_UNITS * UNIT).toFixed(0)} MXN)</b>`
    );
    if (!res.ok) continue;
    state.styleCount++;
    state.units += STYLE_UNITS;
    await bookAlert("E", c);
    state.sent.set(`game|${c.game.id}`, Date.now());
    state.lastAlertAt = new Date().toISOString();
    await saveMemory();
    count++;
  }
  return count;
}

/* ---------- The Odds API (cuidando cuota) ---------- */

async function oddsFetch(path, markets, label) {
  const cost = markets.length;
  if (Date.now() < state.pausedUntil) return null;
  if (state.credits + cost > DAILY_CREDIT_BUDGET) {
    console.log(`Cuota: presupuesto diario agotado (${state.credits}/${DAILY_CREDIT_BUDGET}), se omite ${label}`);
    return null;
  }
  if (state.quotaRemaining !== null && state.quotaRemaining - cost < QUOTA_RESERVE) {
    console.log(`Cuota: quedan ${state.quotaRemaining} créditos (reserva ${QUOTA_RESERVE}), se omite ${label}`);
    state.pausedUntil = Date.now() + 12 * 3600e3;
    state.quotaRemaining = null;
    return null;
  }
  const url =
    `${ODDS_BASE}${path}?apiKey=${ODDS_API_KEY}&regions=us&markets=${markets.join(",")}&oddsFormat=american`;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
    const remaining = r.headers.get("x-requests-remaining");
    if (remaining !== null) state.quotaRemaining = Number(remaining);
    if (r.ok) {
      const last = r.headers.get("x-requests-last");
      state.credits += last === null ? cost : Number(last);
      console.log(`Odds API ${label}: OK | hoy ${state.credits}/${DAILY_CREDIT_BUDGET} | quedan ${remaining ?? "?"}`);
      return await r.json();
    }
    const body = (await r.text()).slice(0, 200);
    if (r.status === 429) {
      state.pausedUntil = Date.now() + 15 * 60000;
      fail(`Odds API 429 (demasiadas peticiones) en ${label}: pausa 15 min`);
    } else if (r.status === 401) {
      state.pausedUntil = Date.now() + 6 * 3600e3;
      fail(`Odds API 401 en ${label} (key inválida o sin créditos): pausa 6 h. ${body}`);
    } else if (r.status === 422) {
      fail(`Odds API 422 (parámetros/mercado) en ${label}: ${body}`);
    } else {
      fail(`Odds API ${r.status} en ${label}: ${body}`);
    }
  } catch (e) {
    fail(`Odds API ${label}: ${e.message}`);
  }
  return null;
}

/* ---------- PropLine (principal) ---------- */

async function plFetch(path, markets, label) {
  if (Date.now() < state.plPausedUntil) return null;
  if (state.propline >= PROPLINE_DAILY_BUDGET) {
    console.log(`PropLine: presupuesto diario agotado, se omite ${label}`);
    return null;
  }
  try {
    state.propline++;
    const r = await fetch(`${PROPLINE_BASE}${path}?apiKey=${PROPLINE_API_KEY}&markets=${markets.join(",")}`, {
      signal: AbortSignal.timeout(30000),
    });
    if (r.ok) return await r.json();
    const body = (await r.text()).slice(0, 200);
    if (r.status === 429) state.plPausedUntil = Date.now() + 15 * 60000;
    if (r.status === 401 || r.status === 403) state.plPausedUntil = Date.now() + 60 * 60000;
    fail(`PropLine ${r.status} en ${label}: ${body}`);
  } catch (e) {
    fail(`PropLine ${label}: ${e.message}`);
  }
  return null;
}

// "DET Pistons" y "Detroit Pistons" comparten apodo (única forma estable entre proveedores)
const nickname = (s) => teamKey(s).split(" ").pop();

// Pasa las respuestas de PropLine a los nombres del feed y deja solo casas reales
function cleanBooks(bookmakers, rename) {
  const fix = typeof rename === "function" ? rename : (o) => rename[nickname(o.name)] || o.name;
  return (bookmakers || [])
    .filter((b) => BOOKS.has(String(b.key).toLowerCase()))
    .map((b) => ({
      title: b.title || b.key,
      // "totals" también trae goles de un solo equipo (team) y de un solo tiempo (period): no son del partido completo
      markets: (b.markets || []).filter((m) => !m.period && !m.team).map((m) => ({
        key: m.key,
        outcomes: (m.outcomes || []).map((o) => ({
          name: fix(o),
          ...(o.dc ? { dc: true } : {}),
          ...(m.key.startsWith("player_") ? { label: o.name } : {}),
          price: Number(o.price),
          point: o.point === undefined || o.point === null ? o.point : Number(o.point),
          description: o.description ? o.description.replace(/\s*\([^)]*\)\s*$/, "") : o.description,
        })),
      })),
    }));
}

const clubName = (s) => norm(s).split(" ").filter((w) => !/^(fc|cf|afc|sc|ac|rc|rcd|cd|ud|sd|club|de|the)$/.test(w)).join(" ");

// "Local/Draw", "Local or Draw", "1X"... -> un solo nombre por opción
function doubleChance(name, fix, home, away) {
  const code = { "1X": [home, "Draw"], "X2": [away, "Draw"], "12": [home, away] }[String(name).trim().toUpperCase()];
  const parts = code || String(name).split(/\s*\/\s*|\s+or\s+/i).map((p) => p.trim()).filter(Boolean);
  if (parts.length !== 2) return null;
  const names = code || parts.map(fix);
  if (names.includes(home) && names.includes(away)) return DC_ANY;
  if (!names.includes("Draw")) return null;
  const team = names.find((n) => n === home || n === away);
  return team ? `${team} o empate` : null;
}

// Futbol: se empareja por el id de ESPN que manda PropLine ("espn.soccer:363"); "City" o "United" no distinguen equipos
function soccerFromPropLine(event, items) {
  const start = Date.parse(event.commence_time);
  const id = (v) => /^espn\.soccer:(\d+)$/.exec(v || "")?.[1];
  const [h, a] = [id(event.home_team_id), id(event.away_team_id)];
  const item = items.find((it) => {
    if (!it.teamIds || Math.abs(Date.parse(it.commenceTime) - start) >= 12 * 3600e3) return false;
    if (h && a) return it.teamIds.home === h && it.teamIds.away === a;
    const [an, hn] = it.event.split(" @ ");
    return clubName(an) === clubName(event.away_team) && clubName(hn) === clubName(event.home_team);
  });
  const [away, home] = item ? item.event.split(" @ ") : [event.away_team, event.home_team];
  const rename = (o) => {
    const n = clubName(o.name);
    const dc = doubleChance(o.name, (part) => rename({ name: part }), home, away);
    if (dc) { o.dc = true; return dc; }
    if (o.side === "draw" || /^(draw|tie|empate|x)$/.test(n)) return "Draw";
    if (o.side === "home" || n === clubName(event.home_team) || n === clubName(home)) return home;
    if (o.side === "away" || n === clubName(event.away_team) || n === clubName(away)) return away;
    return o.name;
  };
  return {
    id: `pl-${event.id}`, providerId: event.id, provider: "propline",
    home_team: home, away_team: away, commence_time: event.commence_time,
    bookmakers: cleanBooks(event.bookmakers, rename), rename,
  };
}

function fromPropLine(event, items) {
  const start = Date.parse(event.commence_time);
  const item = items.find((it) => {
    const [a, h] = String(it.event || "").split(" @ ");
    return nickname(a) === nickname(event.away_team) && nickname(h) === nickname(event.home_team) &&
      Math.abs(Date.parse(it.commenceTime) - start) < 12 * 3600e3;
  });
  const [away, home] = item ? item.event.split(" @ ") : [event.away_team, event.home_team];
  const rename = { [nickname(home)]: home, [nickname(away)]: away };
  return {
    id: `pl-${event.id}`,
    providerId: event.id,
    provider: "propline",
    home_team: home,
    away_team: away,
    commence_time: event.commence_time,
    bookmakers: cleanBooks(event.bookmakers, rename),
    rename,
  };
}

// PropLine primero; The Odds API queda de respaldo si falla
async function getGames(sport, items) {
  if (PROPLINE_API_KEY && due(sport, isSoccer(sport) ? SOCCER_INTERVAL_MIN : PROPLINE_INTERVAL_MIN)) {
    const data = await plFetch(`/sports/${PROPLINE_SPORT[sport]}/odds`, isSoccer(sport) ? ["h2h", "totals"] : BASE_MARKETS, sport);
    if (Array.isArray(data)) {
      state.provider = "propline";
      state.lastFetch.set(sport, Date.now());
      return data.map((e) => (isSoccer(sport) ? soccerFromPropLine : fromPropLine)(e, items));
    }
  } else if (PROPLINE_API_KEY && Date.now() >= state.plPausedUntil) {
    return null; // todavía no toca consultar
  }
  if (isSoccer(sport)) return null; // el respaldo tiene pocos créditos: se reserva para NBA y NFL
  if (!ODDS_API_KEY || !due(sport, ODDS_MIN_INTERVAL_MIN)) return null;
  const data = await oddsFetch(`/sports/${sport}/odds`, BASE_MARKETS, sport);
  if (!Array.isArray(data)) return null;
  state.provider = "the-odds-api";
  state.lastFetch.set(sport, Date.now());
  return data;
}

async function getProps(sport, game) {
  const label = `props ${game.away_team} @ ${game.home_team}`;
  if (game.provider === "propline") {
    if (!due(game.id, isSoccer(sport) ? SOCCER_INTERVAL_MIN : PROPLINE_INTERVAL_MIN)) return null;
    const data = await plFetch(`/sports/${PROPLINE_SPORT[sport]}/events/${game.providerId}/odds`, PROP_MARKETS[sport], label);
    if (!data) return null;
    state.lastFetch.set(game.id, Date.now());
    return cleanBooks(data.bookmakers, game.rename);
  }
  if (!due(game.id, ODDS_MIN_INTERVAL_MIN)) return null;
  const data = await oddsFetch(`/sports/${sport}/events/${game.id}/odds`, PROP_MARKETS[sport], label);
  if (!data) return null;
  state.lastFetch.set(game.id, Date.now());
  return data.bookmakers;
}

const due = (key, minutes) => Date.now() - (state.lastFetch.get(key) || 0) >= minutes * 60000;

let scanning = false;
async function scanLoop() {
  if (scanning) return;
  scanning = true;
  try {
    rollDay();
    state.lastScanAt = new Date().toISOString();
    if (!ODDS_API_KEY && !PROPLINE_API_KEY) return fail("Falta PROPLINE_API_KEY u ODDS_API_KEY");
    if (!(await loadMemory())) return;
    const { items, results } = await loadFeed();
    await loadBook();
    if (book.loaded) {
      await gradePending(results);
      await weeklySummary();
    }
    const now = Date.now();
    const stats = { eligible: {}, games: 0, priced: 0, blocked: {}, candidates: 0, sent: 0 };

    for (const [key, t] of state.sent) if (now - t > 48 * 3600e3) state.sent.delete(key);

    if (state.units >= DAILY_MAX_UNITS) {
      console.log(`Tope diario ${DAILY_MAX_UNITS}u alcanzado: no se gasta cuota`);
      state.lastCycle = stats;
      return;
    }

    const candidates = [];
    const pool = [];
    const stylePool = [];
    for (const sport of SPORTS) {
      // Sin partidos verificables en la ventana = cero llamadas de pago
      const eligible = items.filter((it) => {
        if (it.sport && it.sport !== sport) return false;
        const lead = Date.parse(it.commenceTime) - now;
        return lead > MIN_LEAD_MIN * 60000 && lead <= WINDOW_HOURS * 3600e3 && (!STRICT_VERIFIED || isFresh(it));
      });
      stats.eligible[sport] = eligible.length;
      if (STRICT_VERIFIED && !eligible.length) continue;
      const games = await getGames(sport, items);
      if (!games) continue;

      const open = games
        .filter((g) => {
          const lead = Date.parse(g.commence_time) - now;
          return lead > MIN_LEAD_MIN * 60000 && lead <= WINDOW_HOURS * 3600e3;
        })
        .sort((a, b) => Date.parse(a.commence_time) - Date.parse(b.commence_time));

      for (const g of open) {
        let ctx = findContext(g, items);
        if (STRICT_VERIFIED && (!ctx || !isFresh(ctx))) continue;
        if (isSoccer(sport)) {
          stats.games++;
          const left = Date.parse(g.commence_time) - now;
          if (!ctx || left > PROPS_WINDOW_HOURS * 3600e3 || state.sent.has(`${FINAL_KEY}|${g.id}`)) continue;
          const lineup = left <= LINEUP_MIN * 60000 ? await getLineup(ctx) : null;
          if (lineup) stats.lineups = (stats.lineups || 0) + 1;
          if (!lineup && (!SOCCER_PREVIEW || state.sent.has(`ficha|${g.id}`))) continue;
          ctx = { ...ctx, referee: await getReferee(sport, g) };
          if (ctx.referee) stats.arbitros = (stats.arbitros || 0) + 1;
          const extra = (await getProps(sport, g)) || [];
          const books = [...g.bookmakers, ...extra];
          stats.fichas = (stats.fichas || 0) + (await sendFicha(g, ctx, books, selectCandidates(g, ctx, books, stats, [], []), lineup));
          continue;
        }
        candidates.push(...selectCandidates(g, ctx, g.bookmakers, stats, pool, stylePool));

        stats.games++;
        const lead = Date.parse(g.commence_time) - now;
        if (ENABLE_EVENT_PROPS && PROP_MARKETS[sport] && lead <= PROPS_WINDOW_HOURS * 3600e3) {
          const books = await getProps(sport, g);
          if (books) candidates.push(...selectCandidates(g, ctx, books, stats, pool, stylePool));
        }
      }
    }

    stats.candidates = candidates.length;
    stats.sent = await sendAlerts(candidates);
    if (!stats.sent) stats.fallbackSent = await sendFallback(pool);
    stats.pool = pool.length;
    stats.styleSent = await sendStyle(stylePool);
    if (book.loaded) await observe([...candidates, ...pool]);
    state.lastCycle = stats;
    if (stats.games || stats.priced) state.lastOddsCycle = { at: new Date().toISOString(), ...stats };
    console.log(`Ciclo: ${JSON.stringify(stats)}`);
  } catch (e) {
    fail(`Scan: ${e.stack || e.message}`);
  } finally {
    await saveBook();
    await saveMemory();
    scanning = false;
  }
}

/* ---------- Endpoints ---------- */

const requireAdmin = (req, res, next) => {
  const token = req.get("x-admin-token") || req.query.token;
  if (!ADMIN_TOKEN || token !== ADMIN_TOKEN) return res.status(401).json({ ok: false, error: "Falta ADMIN_TOKEN válido" });
  next();
};

// Aciertos de futbol hasta ahora, en cualquier momento
app.get("/resultados", (_req, res) => {
  const plain = (t) => Object.fromEntries(Object.keys(BOOK_LABEL).filter((k) => t[k]?.[1])
    .map((k) => [BOOK_LABEL[k], `${t[k][0]} de ${t[k][1]} (${Math.round((t[k][0] / t[k][1]) * 100)}%), se esperaba ${Math.round(t[k][2] / t[k][1])}%`]));
  res.json({ ok: book.loaded, semana: plain(book.week), total: plain(book.all), aprendizaje: learnedLines().map((x) => x.replace(/<[^>]+>/g, "")), porQueFallo: Object.fromEntries(Object.entries(book.why).map(([k, n]) => [WHY[k], n])), partidosPendientes: book.pending.length, error: book.error });
});

app.get("/health", (_req, res) => {
  rollDay();
  res.json({
    ok: true,
    mode: "STRAIGHTS_ONLY",
    bankroll: BANKROLL,
    unitSize: UNIT,
    strictVerified: STRICT_VERIFIED,
    enableEventProps: ENABLE_EVENT_PROPS,
    injuryMaxAgeMin: INJURY_MAX_AGE_MIN,
    today: { day: state.day, unitsSent: state.units, maxUnits: DAILY_MAX_UNITS },
    quota: { usedToday: state.credits, dailyBudget: DAILY_CREDIT_BUDGET, remaining: state.quotaRemaining, pausedUntil: state.pausedUntil > Date.now() ? new Date(state.pausedUntil).toISOString() : null },
    lastScanAt: state.lastScanAt,
    feed: { source: state.feed.source || null, generatedAt: state.feed.generatedAt, games: state.feed.items.length, error: state.feed.error },
    lastCycle: state.lastCycle,
    lastOddsCycle: state.lastOddsCycle,
    propline: { configured: Boolean(PROPLINE_API_KEY), requestsToday: state.propline, dailyBudget: PROPLINE_DAILY_BUDGET },
    provider: state.provider,
    server: { memoryMB: Math.round(process.memoryUsage().rss / 1048576), upMinutes: Math.round(process.uptime() / 60) },
    caliente: {
      source: useLector() ? "lector" : ODDSPAPI_KEY ? "oddspapi" : null,
      lectorUsdToday: state.lectorUsd, lectorDailyUsd: LECTOR_DAILY_USD,
      lectorRefused: lector.refused, configured: Boolean(useLector() || ODDSPAPI_KEY), requestsToday: state.oddspapi, dailyBudget: ODDSPAPI_DAILY_BUDGET,
      lastOkAt: caliente.lastOkAt, error: caliente.error,
    },
    memory: { active: memory.pinned, lastSavedAt: memory.lastSavedAt, error: memory.error },
    lastAlertAt: state.lastAlertAt,
    lastError: state.lastError,
  });
});

app.get("/verify-status", async (_req, res) => {
  const feed = await loadFeed(); // no gasta créditos de The Odds API
  const report = feed.items
    .filter((it) => Date.parse(it.commenceTime) > Date.now())
    .sort((a, b) => Date.parse(a.commenceTime) - Date.parse(b.commenceTime))
    .map((it) => ({
      sport: it.sport,
      match: it.event,
      commenceTime: it.commenceTime,
      verifiedFresh: isFresh(it),
      ageMin: ageMinutes(it),
      inAlertWindow: Date.parse(it.commenceTime) - Date.now() <= WINDOW_HOURS * 3600e3,
      teamCheck: it.teamCheck,
      restBySide: it.restBySide,
      standings: it.standings,
      leaders: it.leaders,
      lateSeason: it.lateSeason,
      injuriesBySide: it.injuriesBySide,
    }));
  res.json({ ok: !feed.error, feedError: feed.error, generatedAt: feed.generatedAt, strictVerified: STRICT_VERIFIED, games: report.length, report });
});

app.get("/test-tg", requireAdmin, async (_req, res) => {
  const r = await sendTelegram("CazaMomios: prueba de conexión correcta.");
  res.status(r.ok ? 200 : 502).json(r);
});

// Qué casas útiles en México trae el plan. No se devuelve la respuesta completa: puede traer datos de la cuenta
async function planBooks() {
  try {
    const text = JSON.stringify(await papi("account", {}));
    return ["caliente", "winpot.mx", "betano.mx", "betcris", "bet365", "pinnacle"].filter((b) => text.includes(`"${b}"`));
  } catch (e) {
    return `no se pudo revisar: ${e.message}`;
  }
}

// Prueba del lector con el próximo partido: gasta hasta 0.013 USD del crédito de Apify
async function testLector(req, res) {
  const sport = req.query.sport === "nfl" ? "americanfootball_nfl" : "basketball_nba";
  try {
    const { items } = await loadFeed();
    const next = items
      .filter((it) => it.sport === sport && Date.parse(it.commenceTime) > Date.now())
      .sort((x, y) => Date.parse(x.commenceTime) - Date.parse(y.commenceTime))[0];
    if (!next) return res.json({ ok: true, fuente: "lector", nota: "No hay partidos próximos en el parte" });
    const [away, home] = next.event.split(" @ ");
    const ev = await lectorEvent(home, away, Date.parse(next.commenceTime));
    const win = (team) => { const p = lectorPrice(ev, { marketKey: "h2h", name: team }); return p ? showOdds(p) : null; };
    caliente.error = null;
    const markets = ev?.markets || [];
    res.json({
      ok: Boolean(ev && win(home) && win(away)), fuente: "lector", partido: next.event, inicio: next.commenceTime,
      ganador: { [away]: win(away), [home]: win(home) },
      spread: markets.filter((m) => /\bhandicap\b/.test(norm(m.name)) && !PARTIAL.test(norm(m.name))).slice(0, 1)
        .flatMap((m) => m.selections.map((x) => `${x.name} ${x.line} (${x.odds_american})`)),
      mercados: markets.length,
      ejemplosDeJugador: markets.filter((m) => m.selections.some((x) => propStat(`${norm(m.name)} ${norm(x.name)}`))).slice(0, 6)
        .map((m) => `${m.name}: ${m.selections.slice(0, 2).map((x) => `${x.name} ${x.line ?? ""} (${x.odds_american})`).join(" / ")}`),
      nombres: [...new Set(markets.map((m) => m.name))].slice(0, 40),
      sinCargar: (ev?.unloaded_markets || []).map((m) => m.name).slice(0, 40),
      ...(ev ? {} : { nota: "No encontré ese partido en Caliente" }), gastadoHoyUSD: state.lectorUsd,
    });
  } catch (e) {
    caliente.error = { at: new Date().toISOString(), msg: e.message };
    res.status(502).json({ ok: false, fuente: "lector", error: e.message, gastadoHoyUSD: state.lectorUsd });
  }
}

// Prueba de Caliente con el próximo partido: gasta hasta 4 consultas de OddsPapi. ?sport=nfl para la NFL
app.get("/test-caliente", requireAdmin, async (req, res) => {
  if (useLector()) return testLector(req, res);
  if (!ODDSPAPI_KEY) return res.status(400).json({ ok: false, error: "Falta APIFY_TOKEN u ODDSPAPI_KEY" });
  const sport = req.query.sport === "nfl" ? "americanfootball_nfl" : "basketball_nba";
  let partidos = null;
  try {
    const next = (await calienteFixtures(sport))
      .filter((f) => Date.parse(f.startTime) > Date.now() && f.hasOdds !== false)
      .sort((x, y) => Date.parse(x.startTime) - Date.parse(y.startTime));
    partidos = next.length;
    const f = next[0];
    if (!f) return res.json({ ok: true, sport, partidos, nota: "No hay partidos próximos con momios", usadasHoy: state.oddspapi });
    const book = await calienteBook(sport, f.fixtureId);
    const show = (one) => { const p = openPrice(book, ODDSPAPI_SPORT[sport].moneyline, one); return p ? showOdds(p) : null; };
    caliente.error = null;
    res.json({
      ok: Boolean(book), sport, partidos, consulta: caliente.byFixture ? "por partido" : "por liga",
      ejemplo: { inicio: f.startTime, [f.participant1Name]: show(true), [f.participant2Name]: show(false) },
      ...(book ? {} : { nota: "Caliente no trae este partido" }), usadasHoy: state.oddspapi,
    });
  } catch (e) {
    caliente.error = { at: new Date().toISOString(), msg: e.message };
    res.status(502).json({ ok: false, error: e.message, partidos, casasEnTuPlan: await planBooks(), usadasHoy: state.oddspapi });
  }
});

// Opcional: solo BLOQUEA picks (no puede marcar nada como verificado). Dura hasta el próximo reinicio.
app.post("/api/context", requireAdmin, (req, res) => {
  const { eventKey, block } = req.body || {};
  if (!eventKey || !Array.isArray(block)) return res.status(400).json({ error: "Envía eventKey y block: [jugadores o equipos]" });
  state.manual.set(norm(eventKey), block.map(norm));
  res.json({ ok: true, eventKey, block });
});

const port = env.PORT || 3001;
app.listen(port, () => {
  console.log(`Proxy activo en :${port} | Bank: $${BANKROLL} | STRICT_VERIFIED=${STRICT_VERIFIED} | PROPS=${ENABLE_EVENT_PROPS}`);
  scanLoop();
  setInterval(scanLoop, POLL_SECONDS * 1000);
});
