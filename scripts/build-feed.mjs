// Genera feed.json con bajas, descanso y roster desde los endpoints públicos (no oficiales) de ESPN.
// Regla: si un dato no se puede leer, el partido NO se publica (el bot lo bloquea). Nada se inventa.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const BASE = process.env.ESPN_BASE || "https://site.api.espn.com/apis/site/v2/sports";
const OUT = process.env.FEED_OUT || "out/feed.json";

const SPORTS = [
  { key: "basketball_nba", path: "basketball/nba", aheadDays: 2, backDays: 10 },
  { key: "americanfootball_nfl", path: "football/nfl", aheadDays: 8, backDays: 17 },
  { key: "soccer_epl", path: "soccer/eng.1", aheadDays: 3, soccer: true },
  { key: "soccer_la_liga", path: "soccer/esp.1", aheadDays: 3, soccer: true },
  { key: "soccer_uefa_champions_league", path: "soccer/uefa.champions", aheadDays: 3, soccer: true },
];

const norm = (s) =>
  String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[.'’]/g, "").replace(/\b(jr|sr|ii|iii|iv|v)\b/g, "").replace(/[^a-z0-9]+/g, " ").trim();

const OUT_STATUS = /^(out|doubtful|injured reserve|ir|suspension|suspended|physically unable|pup|non football)/i;
const DOUBT_STATUS = /^(questionable|day-to-day|day to day)/i;

// Pocas descargas a la vez: cada respuesta de ESPN pesa y Render gratis solo tiene 512 MB
const MAX_PARALLEL = Number(process.env.ESPN_PARALLEL) || 3;
let active = 0;
const waiting = [];
const acquire = () => (active < MAX_PARALLEL ? (active++, Promise.resolve()) : new Promise((ok) => waiting.push(ok)));
const release = () => { const next = waiting.shift(); if (next) next(); else active--; };

async function getJson(url, tries = 3) {
  for (let i = 1; ; i++) {
    await acquire();
    let held = true;
    const free = () => { if (held) { held = false; release(); } };
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = await r.json();
      free();
      return data;
    } catch (e) {
      free();
      if (i >= tries) throw new Error(`${e.message} en ${url}`);
      await new Promise((res) => setTimeout(res, 1500 * i));
    }
  }
}

const ymd = (ms) => new Date(ms).toISOString().slice(0, 10).replaceAll("-", "");

// ESPN responde HTTP 400 a los rangos de fechas: se consulta un día a la vez.
// Líderes de temporada del equipo (quién concentra puntos, pases, yardas)
const leaders = (competitor) =>
  (competitor?.leaders || [])
    .filter((c) => !/rating/i.test(c.name || ""))
    .map((c) => ({ stat: c.shortDisplayName || c.abbreviation || c.name, name: c.leaders?.[0]?.athlete?.displayName, value: c.leaders?.[0]?.displayValue }))
    .filter((l, i, all) => l.name && all.findIndex((x) => x.stat === l.stat && x.name === l.name) === i)
    .slice(0, 3);

async function scoreboard(path, fromMs, toMs) {
  const days = [];
  for (let t = fromMs; ymd(t) <= ymd(toMs); t += 86400e3) days.push(ymd(t));
  const events = new Map();
  for (let i = 0; i < days.length; i += 5) {
    const pages = await Promise.all(days.slice(i, i + 5).map((d) => getJson(`${BASE}/${path}/scoreboard?dates=${d}`)));
    for (const page of pages) {
      if (!Array.isArray(page.events)) throw new Error("scoreboard sin 'events' (¿cambió el formato?)");
      for (const ev of page.events) events.set(ev.id ?? `${ev.date}|${ev.name}`, ev);
    }
  }
  return [...events.values()].map((ev) => {
    const comp = ev.competitions?.[0];
    const competitor = (h) => comp?.competitors?.find((c) => c.homeAway === h);
    const side = (h) => competitor(h)?.team;
    const record = (h) => {
      const list = competitor(h)?.records || [];
      return (list.find((r) => r.type === "total") || list[0])?.summary || null;
    };
    return {
      id: ev.id,
      seasonType: ev.season?.type ?? null,
      records: { home: record("home"), away: record("away") },
      leaders: { home: leaders(competitor("home")), away: leaders(competitor("away")) },
      date: ev.date,
      state: ev.status?.type?.state,
      status: ev.status?.type?.name || "",
      score: { home: competitor("home")?.score, away: competitor("away")?.score },
      home: side("home"),
      away: side("away"),
    };
  }).filter((g) => g.date && g.home?.id && g.away?.id);
}

async function leagueInjuries(path) {
  const data = await getJson(`${BASE}/${path}/injuries`);
  if (!Array.isArray(data.injuries) || data.injuries.length === 0) {
    throw new Error("reporte de lesiones vacío o con formato distinto");
  }
  const byTeam = new Map();
  for (const t of data.injuries) {
    const list = (t.injuries || []).map((i) => ({
      name: i.athlete?.displayName,
      pos: i.athlete?.position?.abbreviation || "",
      status: i.status || i.type?.description || "",
    })).filter((i) => i.name && (OUT_STATUS.test(i.status) || DOUBT_STATUS.test(i.status)));
    byTeam.set(String(t.id), list);
  }
  return byTeam;
}

// Tabla por conferencia. Es informativa: si falla, el partido se publica sin ella.
async function standings(path) {
  try {
    const data = await getJson(`${BASE.replace("/apis/site/v2/", "/apis/v2/")}/${path}/standings`);
    const table = new Map();
    for (const conf of data.children || []) {
      for (const e of conf.standings?.entries || []) {
        const stat = (n) => e.stats?.find((x) => x.name === n);
        const mark = String(stat("clincher")?.displayValue || "").toLowerCase();
        const games = ["wins", "losses", "ties"].reduce((a, n) => a + (stat(n)?.value || 0), 0);
        const perGame = (avg, total) =>
          stat(avg)?.value ?? (games && stat(total) ? stat(total).value / games : null);
        table.set(String(e.team?.id), {
          scored: perGame("avgPointsFor", "pointsFor"),
          allowed: perGame("avgPointsAgainst", "pointsAgainst"),
          conference: [conf.abbreviation, conf.name].find((n) => n && !/\d{4}/.test(n)) || "",
          seed: stat("playoffSeed")?.value ?? stat("rank")?.value ?? null,
          status: mark === "e" ? "eliminado" : /^(x|y|z|\*)$/.test(mark) ? "clasificado" : null,
        });
      }
    }
    // Lugar en la liga: defensa 1 = la que menos puntos permite; ataque 1 = el que más anota
    for (const [field, rankField, dir] of [["allowed", "defRank", 1], ["scored", "offRank", -1]]) {
      [...table.values()]
        .filter((t) => Number.isFinite(t[field]))
        .sort((a, b) => dir * (a[field] - b[field]))
        .forEach((t, i) => (t[rankField] = i + 1));
    }
    return table;
  } catch (e) {
    console.error(`Tabla no disponible (${path}): ${e.message}`);
    return new Map();
  }
}

// Triples anotados por juego (solo NBA). Informativo: si falla, se omite.
async function threes(path, teamId) {
  if (!path.startsWith("basketball")) return null;
  try {
    const data = await getJson(`${BASE}/${path}/teams/${teamId}/statistics`);
    const all = (data.results?.stats?.categories || []).flatMap((c) => c.stats || []);
    return all.find((x) => x.name === "avgThreePointFieldGoalsMade")?.value ?? null;
  } catch (e) {
    console.error(`Triples no disponibles (${teamId}): ${e.message}`);
    return null;
  }
}

async function roster(path, teamId) {
  const data = await getJson(`${BASE}/${path}/teams/${teamId}/roster`);
  // NBA devuelve lista plana; NFL la agrupa en { items: [] }
  const flat = (data.athletes || []).flatMap((a) => (Array.isArray(a.items) ? a.items : [a]));
  const names = flat.map((a) => ({ name: a.displayName || a.fullName, id: a.id })).filter((a) => a.name);
  if (!names.length) throw new Error(`roster vacío del equipo ${teamId}`);
  return names;
}

async function starters(path, teamId) {
  const data = await getJson(`${BASE}/${path}/teams/${teamId}/depthcharts`);
  const charts = data.depthchart || data.depthcharts || data.items || [];
  const found = new Map();
  for (const chart of charts) {
    for (const [posKey, p] of Object.entries(chart.positions || {})) {
      const first = p.athletes?.[0];
      const a = first?.athlete || first;
      const name = a?.displayName || a?.fullName;
      const pos = (p.position?.abbreviation || posKey).toUpperCase();
      if (name) found.set(norm(name), pos);
    }
  }
  if (!found.size) throw new Error(`depth chart vacío del equipo ${teamId}`);
  return found;
}

// Días completos de descanso (0 = back-to-back). null = sin partido previo en la ventana.
function restDays(history, teamId, gameDate) {
  const start = Date.parse(gameDate);
  const prev = history
    .filter((g) => g.state === "post" && (g.home.id === teamId || g.away.id === teamId))
    .map((g) => Date.parse(g.date))
    .filter((t) => t < start)
    .sort((a, b) => b - a)[0];
  if (!prev) return null;
  // Se compara el día calendario en hora del Este (UTC-5)
  const day = (t) => Math.floor((t - 5 * 3600e3) / 86400e3);
  return Math.max(0, day(start) - day(prev) - 1);
}

// Decide si el equipo tiene bajas críticas usando titulares del depth chart.
function teamCheck(sportKey, injured, starterMap) {
  const hurt = injured.filter((i) => starterMap.has(norm(i.name)));
  const out = hurt.filter((i) => OUT_STATUS.test(i.status));
  const doubt = hurt.filter((i) => DOUBT_STATUS.test(i.status));
  const reasons = [];
  if (sportKey === "americanfootball_nfl") {
    const qb = hurt.find((i) => starterMap.get(norm(i.name)) === "QB");
    if (qb) reasons.push(`QB titular ${qb.name}: ${qb.status}`);
    if (out.length >= 3) reasons.push(`${out.length} titulares fuera`);
  } else {
    if (out.length >= 2) reasons.push(`${out.length} titulares fuera`);
    else if (out.length + doubt.length >= 3) reasons.push("3+ titulares fuera o en duda");
  }
  return { blocked: reasons.length > 0, reasons, out: out.map((i) => i.name) };
}

// Estadísticas de partidos terminados: no cambian, así que se guardan en el propio feed y se piden una sola vez
let matchStats = {};
const previousBoxes = new Map();
async function loadPreviousStats() {
  if (!process.env.NEWS_FEED_URL) return;
  try {
    const prev = await getJson(process.env.NEWS_FEED_URL, 1);
    matchStats = prev.matchStats || {};
    for (const r of prev.results || []) if (r.box) previousBoxes.set(r.id, r);
  } catch (e) {
    console.error(`Sin estadísticas previas: ${e.message}`);
  }
}

// Ejecuta tareas de pocas en pocas para no saturar ESPN ni la memoria
async function pool(list, size, fn) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(...(await Promise.all(list.slice(i, i + size).map(fn))));
  return out;
}

// Tarjetas como las cuentan las casas (Draftea, Caliente, bet365): amarilla 1, roja directa 2, doble amarilla 3.
// Por jugador: 1 si tuvo amarilla + 2 si fue expulsado. Sin la lista de jugadas se aproxima con amarillas + 2 x rojas.
const cardTypes = {};
function houseCards(data) {
  const events = (data.keyEvents || []).filter((e) => /card/i.test(e.type?.text || e.type?.type || ""));
  const out = {};
  for (const t of data.boxscore?.teams || []) {
    const id = String(t.team?.id);
    const one = (name) => { const v = (t.statistics || []).find((s) => s.name === name)?.displayValue; return v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null; };
    const [y, r] = [one("yellowCards"), one("redCards")];
    if (y === null) { out[id] = null; continue; }
    const players = new Map();
    for (const e of events.filter((x) => String(x.team?.id) === id)) {
      const label = e.type?.text || e.type?.type;
      cardTypes[label] = (cardTypes[label] || 0) + 1;
      const who = e.participants?.[0]?.athlete?.id ?? e.participants?.[0]?.athlete?.displayName ?? e.id;
      const p = players.get(who) || { yellow: 0, red: 0 };
      if (/red/i.test(label)) { p.red = 1; if (/yellow|second/i.test(label)) p.yellow = 1; } else { if (p.yellow) p.red = 1; p.yellow = 1; }
      players.set(who, p);
    }
    const listed = [...players.values()].reduce((a, p) => a + p.yellow + 2 * p.red, 0);
    out[id] = Math.max(listed, y + 2 * (r ?? 0));
  }
  return out;
}

async function statsOf(leagueSlug, id) {
  if (matchStats[id]?.v === 4) return matchStats[id];
  try {
    const data = await getJson(`${BASE}/soccer/${leagueSlug}/summary?event=${id}`, 2);
    const sum = (name) => {
      const values = (data.boxscore?.teams || []).map((t) => (t.statistics || []).find((s) => s.name === name)?.displayValue);
      return values.length === 2 && values.every((v) => v !== undefined && v !== "" && Number.isFinite(Number(v)))
        ? values.reduce((a, v) => a + Number(v), 0) : null;
    };
    const byTeam = houseCards(data);
    const cardList = Object.values(byTeam);
    const cardTotal = cardList.length === 2 && cardList.every((v) => v !== null) ? cardList[0] + cardList[1] : null;
    const [corners, fouls, yellow, red] = ["wonCorners", "foulsCommitted", "yellowCards", "redCards"].map(sum);
    if (corners === null && yellow === null) return null;
    // Solo quienes sí jugaron: [tiros, tiros al arco, 1 si fue titular]
    const players = {};
    for (const t of data.rosters || []) {
      for (const p of t.roster || []) {
        const stat = (n) => { const v = (p.stats || []).find((s) => s.name === n); return v ? Number(v.value ?? v.displayValue) : NaN; };
        const [shots, onTarget] = [stat("totalShots"), stat("shotsOnTarget")];
        const entered = p.subbedIn === true || p.subbedIn?.didSub === true;
        if ((p.starter || entered) && p.athlete?.displayName && Number.isFinite(shots) && Number.isFinite(onTarget)) {
          (players[String(t.team?.id)] ||= {})[p.athlete.displayName] = [shots, onTarget, p.starter ? 1 : 0];
        }
      }
    }
    delete matchStats[id];
    // Lo de cada equipo por separado, para saber qué genera y qué permite
    const teams = {};
    for (const t of data.boxscore?.teams || []) {
      const one = (name) => { const v = (t.statistics || []).find((s) => s.name === name)?.displayValue; return v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null; };
      teams[String(t.team?.id)] = { corners: one("wonCorners"), fouls: one("foulsCommitted"), sot: one("shotsOnTarget"), cards: byTeam[String(t.team?.id)] ?? null };
    }
    matchStats[id] = { v: 4, teams, corners, fouls, sot: sum("shotsOnTarget"), cards: cardTotal, raw: [yellow, red], players };
    return matchStats[id];
  } catch (e) {
    console.error(`Estadísticas ${id}: ${e.message}`);
    return null;
  }
}

// Todas las competencias del equipo (liga, copas y Europa)
async function teamSchedule(id) {
  const read = async (query) => {
    const data = await getJson(`${BASE}/soccer/all/teams/${id}/schedule${query}`, 2);
    return (data.events || []).map((ev) => {
      const comp = ev.competitions?.[0];
      const me = comp?.competitors?.find((c) => String(c.team?.id ?? c.id) === String(id));
      const rival = comp?.competitors?.find((c) => c !== me);
      const goals = (c) => { const v = Number(c?.score?.value ?? c?.score?.displayValue ?? c?.score ?? NaN); return Number.isFinite(v) ? v : null; };
      return {
        id: String(ev.id), date: ev.date, slug: ev.league?.slug || "", league: ev.league?.name || ev.league?.slug || "",
        state: comp?.status?.type?.state || (comp?.status?.type?.completed ? "post" : ""),
        home: me?.homeAway === "home", rival: rival?.team?.displayName, gf: goals(me), ga: goals(rival),
      };
    }).filter((e) => e.date && e.rival);
  };
  const [past, future] = await Promise.all([read(""), read("?fixture=true")]);
  return { past, future };
}

async function headToHead(path, id) {
  const data = await getJson(`${BASE}/${path}/summary?event=${id}`, 2);
  const list = Array.isArray(data.seasonseries) ? data.seasonseries : data.seasonseries ? [data.seasonseries] : [];
  return list.flatMap((s) => s.events || [])
    .filter((e) => /FULL_TIME|FINAL/.test(e.statusType?.name || "") && e.competitors?.length === 2)
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
    .slice(0, 5)
    .map((e) => {
      const side = (h) => e.competitors.find((c) => c.homeAway === h);
      return { date: e.date.slice(0, 10), home: side("home")?.team?.displayName, away: side("away")?.team?.displayName, hg: Number(side("home")?.score), ag: Number(side("away")?.score) };
    })
    .filter((e) => e.home && e.away && Number.isFinite(e.hg) && Number.isFinite(e.ag));
}

// Lesionados, suspendidos y dudas de los equipos de la Premier: datos públicos del Fantasy oficial de la liga
const FPL_URL = process.env.FPL_URL || "https://fantasy.premierleague.com/api/bootstrap-static/";
const FPL_ALIAS = { "man city": "manchester city", "man utd": "manchester united", "nottm forest": "nottingham forest", spurs: "tottenham hotspur" };
let fpl = null;
async function loadFpl() {
  try {
    const data = await getJson(FPL_URL, 2);
    if (!data.teams?.length || !data.elements?.length) throw new Error("formato distinto");
    fpl = data.teams.map((t) => ({ name: FPL_ALIAS[norm(t.name)] || norm(t.name), players: data.elements.filter((e) => e.team === t.id) }));
  } catch (e) {
    fpl = null;
    console.error(`Lesiones Premier no disponibles: ${e.message}`);
  }
}

// ¿El jugador del Fantasy es el mismo que el de ESPN? (se compara solo dentro del mismo equipo)
function samePlayer(espnName, p) {
  const e = norm(espnName);
  const full = norm(`${p.first_name} ${p.second_name}`);
  if ([full, norm(p.known_name), norm(p.web_name)].includes(e)) return true;
  const et = e.split(" "), ft = full.split(" ");
  const web = norm(String(p.web_name).replace(/^[\p{L}]\.\s*/u, "")).split(" ");
  // Misma inicial de nombre y mismo apellido: "Conor Bradley" no es "Bradley Barcola"
  return et.length > 1 && web.join("").length > 2 && ft[0][0] === et[0][0] && web.every((w) => et.includes(w)) && et.slice(1).some((w) => ft.slice(1).includes(w));
}

function absencesOf(teamName, regulars) {
  const n = ` ${norm(teamName)} `;
  const team = fpl?.find((t) => n.includes(` ${t.name} `));
  if (!team) return null;
  return team.players
    .filter((p) => ["i", "s", "d", "n"].includes(p.status))
    .map((p) => {
      const reg = (regulars || []).find((r) => samePlayer(r.name, p));
      const chance = p.chance_of_playing_next_round;
      return {
        name: reg?.name || p.known_name || p.web_name, full: `${p.first_name} ${p.second_name}`,
        out: p.status !== "d" || (chance !== null && chance <= 25), reason: p.news || "", suspended: p.status === "s",
        starts: p.starts || 0, regular: Boolean(reg),
      };
    })
    .filter((p) => p.regular || p.starts >= 5)
    .sort((a, b) => b.out - a.out || b.regular - a.regular || b.starts - a.starts);
}

// Historial y calendario. Si algo falla el partido se publica sin ese dato, nunca con uno inventado.
async function enrichSoccer(sport, g, item, schedules) {
  const start = Date.parse(g.date);
  item.h2h = await headToHead(sport.path, g.id).catch((e) => (console.error(`Enfrentamientos ${g.id}: ${e.message}`), []));
  const rests = [];
  for (const side of ["home", "away"]) {
    const id = String(g[side].id);
    if (!schedules.has(id)) schedules.set(id, teamSchedule(id).catch((e) => (console.error(`Calendario ${id}: ${e.message}`), null)));
    const cal = await schedules.get(id);
    if (!cal) { rests.push(null); continue; }
    const played = cal.past.filter((e) => e.state === "post" && Date.parse(e.date) < start && e.gf !== null && e.ga !== null)
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
    const next = cal.future.filter((e) => Date.parse(e.date) > start + 3 * 3600e3).sort((a, b) => Date.parse(a.date) - Date.parse(b.date))[0];
    const starts = new Map();
    let counted = 0;
    item.recent[side] = await pool(played.slice(0, 5), 3, async (e) => {
      const { players, teams: _teams, v: _version, raw: _raw, ...stats } = (await statsOf(e.slug, e.id)) || {};
      const mine = Object.entries(players?.[id] || {});
      if (mine.length) counted++;
      for (const [name, v] of mine) {
        ((item.shots ||= {})[norm(name)] ||= []).push(v.slice(0, 2));
        if (v[2]) starts.set(name, (starts.get(name) || 0) + 1);
      }
      return { date: e.date.slice(0, 10), league: e.league, slug: e.slug, home: e.home, rival: e.rival, gf: e.gf, ga: e.ga, ...stats };
    });
    // El local en casa y el visitante fuera: últimos 5 en esa condición, separando lo propio y lo del rival
    item.venue[side] = await pool(played.filter((e) => e.home === (side === "home")).slice(0, 5), 3, async (e) => {
      const st = await statsOf(e.slug, e.id);
      const own = st?.teams?.[id];
      const rival = st && Object.entries(st.teams || {}).find(([k]) => k !== id)?.[1];
      const pair = (k) => (Number.isFinite(own?.[k]) && Number.isFinite(rival?.[k]) ? [own[k], rival[k]] : null);
      return { goals: [e.gf, e.ga], corners: pair("corners"), cards: pair("cards"), fouls: pair("fouls"), sot: pair("sot") };
    });
    // Titulares habituales: abrieron al menos 3 de los últimos 5 partidos
    if (counted >= 4) item.regulars[side] = [...starts].filter(([, n]) => n >= 3).map(([name, n]) => ({ name, starts: n, of: counted }));
    if (next) item.next[side] = { league: next.league, slug: next.slug, rival: next.rival, days: Math.round((Date.parse(next.date) - start) / 86400e3) };
    const last = played[0];
    rests.push(last ? Math.max(0, Math.round((start - Date.parse(last.date)) / 86400e3) - 1) : null);
    item.restBySide[side] = rests.at(-1) ?? 0;
  }
  item.restKnown = rests.every((r) => r !== null);
}

// Futbol: marca, tabla y goles. Si ESPN no publica lesiones se dice (injuriesKnown: false), no se supone que no hay.
async function buildSoccer(sport) {
  const now = Date.now();
  const [table, games, injuries] = await Promise.all([
    standings(sport.path),
    scoreboard(sport.path, now - 4 * 86400e3, now + sport.aheadDays * 86400e3),
    leagueInjuries(sport.path).catch(() => null),
  ]);
  const pre = games.filter((g) => g.state === "pre" && Date.parse(g.date) > now);
  // Resultados de los últimos días, para calificar los picks enviados
  const done = games.filter((g) => g.state === "post" && Date.parse(g.date) > now - 4 * 86400e3);
  results.push(...await pool(done, 3, async (g) => {
    const st = await statsOf(sport.path.split("/")[1], String(g.id));
    const goal = (v) => (v === undefined || v === null || v === "" || !Number.isFinite(Number(v?.value ?? v)) ? null : Number(v?.value ?? v));
    const shots = {};
    for (const team of Object.values(st?.players || {})) for (const [name, v] of Object.entries(team)) shots[norm(name)] = v.slice(0, 2);
    return {
      id: String(g.id), event: `${g.away.displayName} @ ${g.home.displayName}`,
      regular: /FULL_TIME/.test(g.status), // con tiempo extra los datos no son de 90 minutos
      hg: goal(g.score.home), ag: goal(g.score.away),
      corners: st?.corners ?? null, cards: st?.cards ?? null, fouls: st?.fouls ?? null, sot: st?.sot ?? null, red: st?.raw?.[1] ?? 0, shots,
    };
  }));
  const schedules = new Map();
  const items = await pool(pre, 2, async (g) => {
    const item = {
      sport: sport.key,
      event: `${g.away.displayName} @ ${g.home.displayName}`,
      teamIds: { home: String(g.home.id), away: String(g.away.id) },
      commenceTime: new Date(g.date).toISOString(),
      updatedAt: new Date().toISOString(),
      injuriesKnown: Boolean(injuries),
      injuriesBySide: { home: [], away: [] },
      restBySide: { home: 0, away: 0 },
      restKnown: false,
      recent: { home: [], away: [] },
      next: {},
      h2h: [],
      regulars: {},
      venue: {},
      absences: {},
      espnId: String(g.id),
      teamCheck: {},
      standings: {},
      leaders: {},
      lateSeason: false,
      players: {},
    };
    for (const side of ["home", "away"]) {
      const id = String(g[side].id);
      const injured = injuries?.get(id) || [];
      item.standings[side] = { record: g.records[side], ...table.get(id) };
      item.leaders[side] = g.leaders[side];
      item.injuriesBySide[side] = injured.map((i) => `${i.name} (${i.pos || "?"}, ${i.status})`);
      item.teamCheck[side] = { blocked: false, reasons: [], out: [] };
    }
    if (Date.parse(g.date) - now < 48 * 3600e3) await enrichSoccer(sport, g, item, schedules);
    for (const side of ["home", "away"]) {
      const list = absencesOf(g[side].displayName, item.regulars[side]);
      if (!list) continue;
      item.absences[side] = list;
      item.injuriesBySide[side] = list.map((p) => `${p.name} (${p.out ? "fuera" : "duda"}: ${p.reason})`);
    }
    item.injuriesKnown = Boolean(injuries || (item.absences.home && item.absences.away));
    return item;
  });
  console.log(`${sport.key}: ${items.length} partidos, tabla ${table.size} equipos, lesiones en ${items.filter((i) => i.injuriesKnown).length}`);
  return { items, expected: pre.length };
}

// Marcador y números por jugador de NBA/NFL, para calificar los picks enviados
async function finalBox(sport, g) {
  const id = String(g.id);
  if (previousBoxes.has(id)) return previousBoxes.get(id);
  const data = await getJson(`${BASE}/${sport.path}/summary?event=${id}`, 2);
  const box = {};
  for (const team of data.boxscore?.players || []) {
    for (const group of team.statistics || []) {
      const labels = group.labels || group.names || [];
      const col = (l) => labels.indexOf(l);
      // NBA: PTS, REB, AST. NFL: YDS de cada categoría
      const want = sport.key === "basketball_nba" ? { pts: col("PTS"), reb: col("REB"), ast: col("AST"), min: col("MIN") }
        : { passing: { pass: col("YDS") }, rushing: { rush: col("YDS") }, receiving: { rec: col("YDS") } }[group.name];
      if (!want) continue;
      for (const a of group.athletes || []) {
        if (!a.athlete?.displayName || a.didNotPlay || !a.stats?.length) continue;
        const row = (box[norm(a.athlete.displayName)] ||= {});
        for (const [k, i] of Object.entries(want)) if (i >= 0 && Number.isFinite(Number(a.stats[i]))) row[k] = Number(a.stats[i]);
      }
    }
  }
  const [hg, ag] = [Number(g.score.home), Number(g.score.away)];
  if (!Object.keys(box).length || !Number.isFinite(hg) || !Number.isFinite(ag)) return null;
  return { id, event: `${g.away.displayName} @ ${g.home.displayName}`, regular: true, hg, ag, box };
}

async function buildSport(sport) {
  if (sport.soccer) return buildSoccer(sport);
  const now = Date.now();
  const table = await standings(sport.path);
  const [upcoming, history, injuries] = await Promise.all([
    scoreboard(sport.path, now - 86400e3, now + sport.aheadDays * 86400e3),
    scoreboard(sport.path, now - sport.backDays * 86400e3, now),
    leagueInjuries(sport.path),
  ]);
  const pre = upcoming.filter((g) => g.state === "pre" && Date.parse(g.date) > now);
  const done = history.filter((g) => g.state === "post" && /FINAL/.test(g.status) && Date.parse(g.date) > now - 4 * 86400e3);
  results.push(...(await pool(done, 3, (g) => finalBox(sport, g).catch((e) => (console.error(`Resultado ${g.id}: ${e.message}`), null)))).filter(Boolean));

  const cache = new Map();
  const teamData = (id) => {
    if (!cache.has(id)) cache.set(id, Promise.all([roster(sport.path, id), starters(sport.path, id), threes(sport.path, id)]));
    return cache.get(id);
  };

  const items = [];
  for (const g of pre) {
    try {
      const item = {
        sport: sport.key,
        event: `${g.away.displayName} @ ${g.home.displayName}`,
        commenceTime: new Date(g.date).toISOString(),
        updatedAt: new Date().toISOString(),
        injuriesBySide: { home: [], away: [] },
        restBySide: { home: 0, away: 0 },
        restKnown: true,
        espnId: String(g.id),
        teamCheck: {},
        standings: {},
        leaders: {},
        lateSeason: false,
        players: {},
      };
      for (const side of ["home", "away"]) {
        const id = g[side].id;
        item.standings[side] = { record: g.records[side], ...table.get(String(id)) };
        item.leaders[side] = g.leaders[side];
        const [names, starterMap, teamThrees] = await teamData(id);
        item.standings[side].threes = teamThrees;
        const injured = injuries.get(String(id)) || [];
        item.injuriesBySide[side] = injured.map((i) => `${i.name} (${i.pos || "?"}, ${i.status})`);
        item.teamCheck[side] = teamCheck(sport.key, injured, starterMap);
        const rest = restDays(history, id, g.date);
        if (rest === null) item.restKnown = false;
        item.restBySide[side] = rest ?? 0;
        for (const n of names) item.players[norm(n.name)] = { side, status: null, id: n.id };
        for (const i of injured) item.players[norm(i.name)] = { ...item.players[norm(i.name)], side, status: i.status };
      }
      // Semanas finales de temporada regular NFL: posibles titulares en descanso
      const d = new Date(g.date);
      const month = d.getUTCMonth();
      item.lateSeason =
        sport.key === "americanfootball_nfl" && g.seasonType === 2 &&
        ((month === 11 && d.getUTCDate() >= 24) || month === 0);
      items.push(item);
    } catch (e) {
      console.error(`Omitido ${g.away.displayName} @ ${g.home.displayName}: ${e.message}`);
    }
  }
  console.log(`${sport.key}: ${items.length}/${pre.length} partidos publicados`);
  return { items, expected: pre.length };
}

await loadPreviousStats();
await loadFpl();
const results = [];
const items = [];
const errors = [];
let expected = 0;
for (const sport of SPORTS) {
  try {
    const res = await buildSport(sport);
    items.push(...res.items);
    expected += res.expected;
  } catch (e) {
    errors.push(`${sport.key}: ${e.message}`);
    console.error(`FALLO ${sport.key}: ${e.message}`);
  }
}

// Si todo falló, salir con error para que el workflow salga en rojo y el feed viejo caduque.
if (errors.length === SPORTS.length || (expected > 0 && items.length === 0)) process.exit(1);

// Solo se conservan los partidos más recientes para que el archivo no crezca sin límite
matchStats = Object.fromEntries(Object.entries(matchStats).slice(-600));
await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify({ generatedAt: new Date().toISOString(), source: "ESPN", errors, items, results, matchStats }));
console.log(`Tipos de tarjeta: ${JSON.stringify(cardTypes)}`);
console.log(`Memoria máxima: ${Math.round(process.resourceUsage().maxRSS / 1024)} MB en ${Math.round(process.uptime())} s`);
console.log(`Escrito ${OUT} con ${items.length} partidos`);
