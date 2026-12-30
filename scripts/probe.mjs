// Prueba temporal: solo lee datos públicos de ESPN y los imprime
const get = async (u) => { const r = await fetch(u); console.log("HTTP", r.status, u); return r.ok ? r.json() : null; };
for (const [path, team] of [["basketball/nba", 2], ["football/nfl", 8]]) {
  const B = `https://site.api.espn.com/apis/site/v2/sports/${path}`;
  const ro = await get(`${B}/teams/${team}/roster`);
  const flat = (ro?.athletes || []).flatMap((a) => a.items || [a]);
  const lead = (await get(`${B}/teams/${team}/depthcharts`))?.depthchart?.[0]?.positions;
  const id = Object.values(lead || {})[0]?.athletes?.[0]?.id || flat[0]?.id;
  console.log("athlete", id, flat.find((a) => a.id == id)?.displayName);
  const g = await get(`https://site.web.api.espn.com/apis/common/v3/sports/${path}/athletes/${id}/gamelog`);
  if (g) {
    console.log("keys", Object.keys(g).join(), "names", JSON.stringify(g.names), "labels", JSON.stringify(g.labels));
    console.log("seasonTypes", JSON.stringify(g.seasonTypes?.map((s) => [s.displayName, s.categories?.map((c) => [c.type, c.displayName, c.events?.length])])));
    console.log("sample", JSON.stringify(g.seasonTypes?.[0]?.categories?.[0]?.events?.slice(0, 2)));
    console.log("event", JSON.stringify(Object.values(g.events || {})[0]).slice(0, 300));
  }
  const st = await get(`${B}/teams/${team}/statistics`);
  const cats = st?.results?.stats?.categories || [];
  console.log("stats", JSON.stringify(cats.flatMap((c) => c.stats.filter((s) => /three/i.test(s.name)).map((s) => [c.name, s.name, s.value, s.perGameValue]))));
}
