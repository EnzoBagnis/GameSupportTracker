// Optional Cloudflare Worker (free tier) — Steam Web API proxy.
//
// Why: the Steam API has no CORS headers (a browser can't call it) and the
// API key must stay secret. This worker holds ONE key (yours) and only
// returns the list of game names of public profiles.
//
// Deploy:
//   npm i -g wrangler && wrangler login
//   cd worker && wrangler secret put STEAM_API_KEY && wrangler deploy
// Then put the worker URL in site/js/config.js → STEAM_PROXY_URL.
//
// GET /?steamids=7656119...,someVanityName  →  { names: [...], count, errors }

const MAX_IDS = 6;

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allowed = (env.ALLOWED_ORIGINS || "*").split(",").map((s) => s.trim());
    const cors = {
      "Access-Control-Allow-Origin": allowed.includes("*") ? "*" : (allowed.includes(origin) ? origin : allowed[0]),
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Vary": "Origin",
    };
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method !== "GET") return json({ error: "method" }, 405, cors);

    const raw = new URL(request.url).searchParams.get("steamids") || "";
    const ids = raw.split(/[\s,]+/).filter(Boolean).slice(0, MAX_IDS);
    if (!ids.length) return json({ error: "steamids required" }, 400, cors);

    const key = env.STEAM_API_KEY;
    const names = new Set();
    const errors = [];
    for (let id of ids) {
      try {
        if (!/^\d{17}$/.test(id)) {
          // vanity name (steamcommunity.com/id/<name>) → SteamID64
          const v = await steam(`ISteamUser/ResolveVanityURL/v1/?key=${key}&vanityurl=${encodeURIComponent(id)}`);
          if (v?.response?.success !== 1) { errors.push(`${id}: not found`); continue; }
          id = v.response.steamid;
        }
        const r = await steam(`IPlayerService/GetOwnedGames/v1/?key=${key}&steamid=${id}&include_appinfo=1&include_played_free_games=1`);
        const games = r?.response?.games;
        if (!games) { errors.push(`${id}: private profile or no games`); continue; }
        for (const g of games) if (g.name) names.add(g.name);
      } catch (e) {
        errors.push(`${id}: ${e.message}`);
      }
    }
    return json({ names: [...names], count: names.size, errors }, 200, { ...cors, "Cache-Control": "private, max-age=600" });
  },
};

async function steam(path) {
  const res = await fetch(`https://api.steampowered.com/${path}`, { headers: { "User-Agent": "GameSupportTracker-proxy" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function json(body, status, headers) {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, "Content-Type": "application/json" } });
}
