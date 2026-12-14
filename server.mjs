// language: JavaScript (Node 18+), file: server.mjs, target: Windows/Linux/macOS, deps: none
// Shorts Radar - key-free YouTube Shorts discovery server.
// Data source: YouTube's own browse/search API (youtubei), the same surface the web client uses.
// No API key, no quota, no login. Region routing comes from the `gl` field; all metadata is
// requested with hl=en so the view/age strings arrive in one predictable format.

import http from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const PORT = Number(process.env.PORT || 5178);

// ---------------------------------------------------------------- regions

// `seeds` are native-language search terms. Shorts discovery on this endpoint is
// query-seeded, so a handful of high-volume local terms beats one generic query.
const REGIONS = {
  BR: { name: "Brasil",         flag: "🇧🇷", lang: "pt", seeds: ["humor", "memes", "futebol", "receita", "dança", "pegadinha", "funk", "animal"] },
  US: { name: "Estados Unidos", flag: "🇺🇸", lang: "en", seeds: ["funny", "viral", "memes", "prank", "dance", "recipe", "satisfying", "fail"] },
  MX: { name: "México",         flag: "🇲🇽", lang: "es", seeds: ["humor", "memes", "chistes", "baile", "receta", "fútbol", "risa", "viral"] },
  AR: { name: "Argentina",      flag: "🇦🇷", lang: "es", seeds: ["humor", "meme", "risa", "fútbol", "cocina", "baile", "chiste"] },
  PT: { name: "Portugal",       flag: "🇵🇹", lang: "pt", seeds: ["humor", "piada", "comédia", "futebol", "receita", "dança", "viral"] },
  ES: { name: "Espanha",        flag: "🇪🇸", lang: "es", seeds: ["humor", "comedia", "memes", "risa", "recetas", "fútbol", "baile"] },
  GB: { name: "Reino Unido",    flag: "🇬🇧", lang: "en", seeds: ["funny", "viral", "memes", "prank", "football", "recipe", "trending"] },
  FR: { name: "França",         flag: "🇫🇷", lang: "fr", seeds: ["drôle", "humour", "mdr", "recette", "danse", "foot", "tendance"] },
  DE: { name: "Alemanha",       flag: "🇩🇪", lang: "de", seeds: ["lustig", "witzig", "memes", "rezept", "tanzen", "fußball", "trend"] },
  IT: { name: "Itália",         flag: "🇮🇹", lang: "it", seeds: ["divertente", "comico", "meme", "ricetta", "ballo", "calcio", "virale"] },
  JP: { name: "Japão",          flag: "🇯🇵", lang: "ja", seeds: ["おもしろ", "面白い", "料理", "ダンス", "音楽", "ネタ", "動物"] },
  KR: { name: "Coreia do Sul",  flag: "🇰🇷", lang: "ko", seeds: ["웃긴", "코미디", "요리", "댄스", "노래", "밈", "반려동물"] },
  IN: { name: "Índia",          flag: "🇮🇳", lang: "en", seeds: ["comedy", "funny", "dance", "recipe", "song", "cricket", "desi", "memes"] },
  ID: { name: "Indonésia",      flag: "🇮🇩", lang: "id", seeds: ["lucu", "komedi", "masak", "dance", "musik", "viral", "meme"] },
  PH: { name: "Filipinas",      flag: "🇵🇭", lang: "en", seeds: ["funny", "comedy", "dance", "recipe", "viral", "tiktok", "kilig"] },
  TR: { name: "Turquia",        flag: "🇹🇷", lang: "tr", seeds: ["komik", "eğlenceli", "dans", "yemek", "müzik", "futbol", "trend"] },
  RU: { name: "Rússia",         flag: "🇷🇺", lang: "ru", seeds: ["смешное", "юмор", "приколы", "рецепт", "танец", "музыка", "тренд"] },
  NG: { name: "Nigéria",        flag: "🇳🇬", lang: "en", seeds: ["comedy", "funny", "dance", "music", "nollywood", "afrobeats", "viral"] },
  CA: { name: "Canadá",         flag: "🇨🇦", lang: "en", seeds: ["funny", "viral", "memes", "recipe", "hockey", "trending"] },
  AU: { name: "Austrália",      flag: "🇦🇺", lang: "en", seeds: ["funny", "viral", "memes", "recipe", "footy", "trending"] },
};

// Appended to every region's seeds. Generic topical terms drift evergreen; these
// pull the shelf toward things people are posting this month.
const FRESH_SEEDS = {
  pt: ["trend", "viral"],
  en: ["trending", "viral"],
  es: ["tendencia", "viral"],
  fr: ["tendance", "viral"],
  de: ["trend", "viral"],
  it: ["tendenza", "virale"],
  ja: ["トレンド", "バズ"],
  ko: ["트렌드", "밈"],
  id: ["trending", "viral"],
  tr: ["trend", "viral"],
  ru: ["тренд", "вирусное"],
};

function seedsFor(region) {
  return [...region.seeds, ...(FRESH_SEEDS[region.lang] || [])];
}

// ---------------------------------------------------------------- youtube

const YT_KEY = process.env.YT_API_KEY || "";
const YT_SEARCH = "https://www.youtube.com/youtubei/v1/search";
const YT_PLAYER = "https://www.youtube.com/youtubei/v1/player";
const CLIENT_VERSION = "2.20240101.00.00";
// sort=upload date, type=video, duration=short -> the shelf that carries Shorts lockups
const SHORTS_PARAMS = "CAISAhgB";

const HEADERS = {
  "content-type": "application/json",
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  "accept-language": "en-US,en;q=0.9",
};

async function ytPost(endpoint, payload, timeout = 15000) {
  const res = await fetch(`${endpoint}?key=${YT_KEY}&prettyPrint=false`, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) throw new Error(`youtube ${res.status}`);
  return await res.text();
}

function fetchShelf(gl, query) {
  return ytPost(YT_SEARCH, {
    context: { client: { clientName: "WEB", clientVersion: CLIENT_VERSION, gl, hl: "en" } },
    query,
    params: SHORTS_PARAMS,
  });
}

// Exact per-video metadata: real view count, real publish date, duration, channel.
// This is what turns a guessed list into an actual velocity ranking.
const metaCache = new Map(); // videoId -> { at, meta }
const META_TTL_MS = 10 * 60 * 1000;

async function fetchVideoMeta(gl, id) {
  const hit = metaCache.get(id);
  if (hit && Date.now() - hit.at < META_TTL_MS) return hit.meta;

  const raw = await ytPost(
    YT_PLAYER,
    {
      context: { client: { clientName: "WEB", clientVersion: CLIENT_VERSION, gl, hl: "en" } },
      videoId: id,
    },
    12000
  ).catch(() => null);
  if (!raw) return null;

  const grab = (re) => (raw.match(re) || [])[1];
  const views = Number(grab(/"viewCount":"(\d+)"/));
  const published = grab(/"publishDate":"([^"]+)"/) || grab(/"uploadDate":"([^"]+)"/);
  const seconds = Number(grab(/"lengthSeconds":"(\d+)"/));
  const author = grab(/"author":"((?:[^"\\]|\\.)*)"/);

  if (!Number.isFinite(views) || !published) return null;

  const meta = {
    views,
    publishedAt: Date.parse(published),
    seconds: Number.isFinite(seconds) ? seconds : null,
    channel: author ? unescapeJson(author) : "",
  };
  metaCache.set(id, { at: Date.now(), meta });
  return meta;
}

// ---------------------------------------------------------------- parsing

const VIEW_UNITS = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, b: 1e9, billion: 1e9, "万": 1e4, "億": 1e8 };

function parseViews(text) {
  if (!text) return null;
  let m = text.match(/([\d.,]+)\s*(thousand|million|billion|k|m|b)\b/i);
  if (m) {
    const n = parseFloat(m[1].replace(/,/g, "") || "0");
    return isFinite(n) ? Math.round(n * (VIEW_UNITS[m[2].toLowerCase()] || 1)) : null;
  }
  m = text.match(/([\d.,]+)\s*(万|億)/);
  if (m) {
    const n = parseFloat(m[1].replace(/,/g, "") || "0");
    return isFinite(n) ? Math.round(n * VIEW_UNITS[m[2]]) : null;
  }
  m = text.match(/([\d.,]+)\s*(?:views|visualizações|visualizaciones|vues|aufrufe|просмотр|조회수|tayangan|görüntüleme|izlenme|回視聴)/i);
  if (m) {
    const n = parseFloat(m[1].replace(/[.,]/g, "") || "0");
    return isFinite(n) ? Math.round(n) : null;
  }
  return null;
}

const AGE_HOURS = {
  min: 1 / 60, minute: 1 / 60, minutes: 1 / 60, minuto: 1 / 60, minutos: 1 / 60, "分": 1 / 60,
  h: 1, hr: 1, hour: 1, hours: 1, hora: 1, horas: 1, "時間": 1,
  d: 24, day: 24, days: 24, dia: 24, dias: 24, "日": 24,
  w: 168, week: 168, weeks: 168, semana: 168, semanas: 168, "週間": 168,
  mo: 730, month: 730, months: 730, mes: 730, meses: 730, "mês": 730, "か月": 730, "ヶ月": 730, "個月": 730,
  y: 8760, year: 8760, years: 8760, ano: 8760, anos: 8760, "年": 8760,
};

function parseAgeHours(text) {
  if (!text) return null;
  // compact: "10h ago", "1mo ago", "35 min ago"
  let m = text.match(/(\d+(?:[.,]\d+)?)\s*(mo|min|hr|w|h|d|y)\b/i);
  if (m) return parseFloat(m[1].replace(",", ".")) * (AGE_HOURS[m[2].toLowerCase()] ?? null);
  // full word: "3 hours ago", "2 days ago", "1 month ago"
  m = text.match(/(\d+(?:[.,]\d+)?)\s*([a-zçãéêíóúô]+)/i);
  if (m) {
    const unit = m[2].toLowerCase();
    if (unit in AGE_HOURS) return parseFloat(m[1].replace(",", ".")) * AGE_HOURS[unit];
  }
  // CJK: "3時間前", "2日前", "1か月前"
  m = text.match(/(\d+)\s*(時間|分|日|週間|か月|ヶ月|個月|年)前/);
  if (m) return parseInt(m[1], 10) * AGE_HOURS[m[2]];
  return null;
}

function unescapeJson(s) {
  return s
    .replace(/\\u200b/g, "")
    .replace(/\\u00a0/g, " ")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, "\\")
    .replace(/\\n/g, " ")
    .trim();
}

// One shortsLockupViewModel per Shorts card. Split on the renderer key and read each slice.
function extractItems(raw) {
  const chunks = raw.split('"shortsLockupViewModel":{').slice(1);
  const out = [];
  for (const chunk of chunks) {
    const id = (chunk.match(/^"entityId":"shorts-shelf-item-([\w-]{11})"/) || [])[1];
    if (!id) continue;

    const title = (chunk.match(/"primaryText":\{"content":"((?:[^"\\]|\\.)*)"/) || [])[1];
    const secondary = (chunk.match(/"secondaryText":\{"content":"([^"]*)"/) || [])[1] || "";
    const a11y = (chunk.match(/"accessibilityText":"((?:[^"\\]|\\.)*)"/) || [])[1] || "";
    const badge = (chunk.match(/"badgeText":"([^"]*)"/) || [])[1] || "";

    let views = null;
    let ageHours = null;
    if (secondary.includes("·")) {
      const [v, a] = secondary.split("·").map((s) => s.trim());
      views = parseViews(v);
      ageHours = parseAgeHours(a);
    }
    if (views == null) views = parseViews(secondary) ?? parseViews(a11y);
    if (ageHours == null) ageHours = parseAgeHours(secondary) ?? parseAgeHours(a11y);

    out.push({
      id,
      title: unescapeJson(title || ""),
      views: views ?? 0,
      ageHours: Number.isFinite(ageHours) ? +ageHours.toFixed(2) : null,
      fresh: /^new$/i.test(badge),
    });
  }
  return out;
}

// ---------------------------------------------------------------- scoring

// "hot" = reach per unit of age. A 2M short from yesterday beats an 8M short from
// two years ago, which is the whole point of a radar. Exponent .8 keeps raw reach
// relevant without letting old giants sit on top forever.
function hotScore({ views, ageHours }) {
  const age = Math.max(ageHours ?? 72, 0.5);
  return views / Math.pow(age + 2, 0.8);
}

function buildItem(id, title, views, ageHours, fresh) {
  const known = ageHours != null;
  const age = known ? Math.max(ageHours, 0.05) : null;
  return {
    id,
    title,
    channel: "",
    views,
    ageHours: age == null ? null : +age.toFixed(2),
    knownAge: known,
    fresh: Boolean(fresh),
    seconds: null,
    exact: false,
    url: `https://www.youtube.com/shorts/${id}`,
    thumb: `https://i.ytimg.com/vi/${id}/frame0.jpg`,
    hot: known ? Math.round(hotScore({ views, ageHours: age })) : Math.round(views / 1e6),
    velocity: known ? Math.round(views / Math.max(age, 0.5)) : null,
  };
}

// Undated items can't be verified as current, so they never outrank a dated one.
// Within each bucket the usual ordering applies.
function rankItems(list) {
  const known = list.filter((i) => i.knownAge).sort((a, b) => b.hot - a.hot);
  const unknown = list.filter((i) => !i.knownAge).sort((a, b) => b.views - a.views);
  return [...known, ...unknown];
}

// ---------------------------------------------------------------- cache

const CACHE_TTL_MS = 8 * 60 * 1000;
const CACHE_FILE = path.join(__dirname, ".cache.json");

const cache = new Map(); // region -> { at, items }
const inflight = new Map(); // region -> Promise
let diskCache = {}; // region -> { at, items }  (survives restarts)

async function loadDiskCache() {
  try {
    diskCache = JSON.parse(await readFile(CACHE_FILE, "utf8"));
  } catch {
    diskCache = {};
  }
}

function saveDiskCache() {
  const snapshot = {};
  for (const [code, entry] of cache) snapshot[code] = entry;
  writeFile(CACHE_FILE, JSON.stringify(snapshot)).catch(() => {});
}

function startRefresh(code) {
  if (inflight.has(code)) return inflight.get(code);
  const job = buildRegion(code)
    .then((data) => {
      cache.set(code, { at: Date.now(), items: data });
      saveDiskCache();
      return data;
    })
    .finally(() => inflight.delete(code));
  inflight.set(code, job);
  return job;
}

// Serves whatever we have immediately (memory, then disk) and refreshes in the
// background when it is stale. Only the very first ever request for a region waits.
function getRegion(code) {
  const mem = cache.get(code);
  if (mem && Date.now() - mem.at >= CACHE_TTL_MS) startRefresh(code).catch(() => {});
  if (mem) return Promise.resolve(mem.items);

  const disk = diskCache[code];
  if (disk) {
    cache.set(code, disk);
    if (Date.now() - disk.at >= CACHE_TTL_MS) startRefresh(code).catch(() => {});
    return Promise.resolve(disk.items);
  }

  return startRefresh(code);
}

async function buildRegion(code) {
  const region = REGIONS[code];
  if (!region) throw new Error(`unknown region ${code}`);

  // 1) candidate sweep: every seed query, four at a time
  const byId = new Map();
  const seeds = seedsFor(region);
  const STAGE = 4;
  for (let i = 0; i < seeds.length; i += STAGE) {
    const batch = seeds.slice(i, i + STAGE);
    const raws = await Promise.allSettled(batch.map((q) => fetchShelf(code, q)));
    for (const r of raws) {
      if (r.status !== "fulfilled") continue;
      for (const item of extractItems(r.value)) {
        const prev = byId.get(item.id);
        if (!prev || item.views > prev.views) byId.set(item.id, item);
      }
    }
  }

  if (byId.size === 0) throw new Error("no candidates parsed");

  // 2) rank on the shelf's own signals. This list is the product: it always fills,
  // even when the exact-metadata endpoint is throttled.
  const candidates = rankItems(
    [...byId.values()].map((it) =>
      buildItem(it.id, it.title, it.views, it.ageHours ?? (it.fresh ? 30 : null), it.fresh)
    )
  ).slice(0, 160);

  // 3) optional precision pass. Exact publish date + view count on the leaders only,
  // so a fresh short is scored on its real age instead of an estimate.
  const TOP = 18;
  const head = candidates.slice(0, TOP);
  const rest = candidates.slice(TOP);

  const CONCURRENCY = 4;
  const failed = [];
  for (let i = 0; i < head.length; i += CONCURRENCY) {
    const batch = head.slice(i, i + CONCURRENCY);
    const metas = await Promise.all(batch.map((item) => fetchVideoMeta(code, item.id)));
    metas.forEach((meta, idx) => {
      const item = batch[idx];
      if (!meta) return failed.push(item);
      const ageHours = Math.max((Date.now() - meta.publishedAt) / 3600000, 0.05);
      item.views = meta.views;
      item.ageHours = +ageHours.toFixed(2);
      item.velocity = Math.round(meta.views / Math.max(ageHours, 0.5));
      item.hot = Math.round(hotScore({ views: meta.views, ageHours }));
      item.channel = meta.channel || "";
      item.seconds = meta.seconds;
      item.exact = true;
      item.knownAge = true;
    });
  }

  // one polite retry for whatever got throttled
  if (failed.length) {
    const metas = await Promise.all(failed.slice(0, 6).map((item) => fetchVideoMeta(code, item.id)));
    metas.forEach((meta, idx) => {
      const item = failed[idx];
      if (!meta) return;
      const ageHours = Math.max((Date.now() - meta.publishedAt) / 3600000, 0.05);
      item.views = meta.views;
      item.ageHours = +ageHours.toFixed(2);
      item.velocity = Math.round(meta.views / Math.max(ageHours, 0.5));
      item.hot = Math.round(hotScore({ views: meta.views, ageHours }));
      item.channel = meta.channel || "";
      item.seconds = meta.seconds;
      item.exact = true;
      item.knownAge = true;
    });
  }

  // 4) drop anything the exact pass proved is not a Short, then rank + diversify
  const items = rankItems([...head, ...rest].filter((m) => m.seconds == null || m.seconds <= 190));

  const perChannel = new Map();
  const balanced = [];
  const overflow = [];
  for (const item of items) {
    const key = item.channel.toLowerCase() || item.id;
    const seen = perChannel.get(key) || 0;
    if (seen < 2) {
      perChannel.set(key, seen + 1);
      balanced.push(item);
    } else overflow.push(item);
  }

  return { code, name: region.name, flag: region.flag, items: [...balanced, ...overflow] };
}

// ---------------------------------------------------------------- static

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

async function serveStatic(res, urlPath) {
  const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  const full = path.join(PUBLIC_DIR, rel);
  if (!full.startsWith(PUBLIC_DIR)) return notFound(res);
  try {
    const body = await readFile(full);
    res.writeHead(200, {
      "content-type": MIME[path.extname(full).toLowerCase()] || "application/octet-stream",
      "cache-control": "no-cache",
    });
    res.end(body);
  } catch {
    notFound(res);
  }
}

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "access-control-allow-origin": "*",
  });
  res.end(payload);
}

function notFound(res) {
  res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
  res.end("not found");
}

// ---------------------------------------------------------------- server

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  try {
    if (url.pathname === "/api/regions") {
      return json(res, 200, {
        regions: Object.entries(REGIONS).map(([code, r]) => ({ code, name: r.name, flag: r.flag })),
      });
    }

    if (url.pathname === "/api/shorts") {
      const code = (url.searchParams.get("region") || "BR").toUpperCase();
      if (!REGIONS[code]) return json(res, 400, { error: `unknown region: ${code}` });

      const data = await getRegion(code);
      const sort = url.searchParams.get("sort") || "hot";
      const onlyFresh = url.searchParams.get("fresh") === "1";
      const maxAge = Number(url.searchParams.get("maxAge") || 0); // hours, 0 = sem corte

      let items = data.items.slice();
      if (onlyFresh) items = items.filter((i) => i.ageHours <= 48);
      if (Number.isFinite(maxAge) && maxAge > 0) {
        items = items.filter((i) => i.ageHours <= maxAge);
      }

      if (sort === "views") {
        items.sort((a, b) => b.views - a.views);
      } else if (sort === "new") {
        items.sort((a, b) => {
          if (a.knownAge !== b.knownAge) return a.knownAge ? -1 : 1;
          if (a.knownAge) return a.ageHours - b.ageHours;
          return b.views - a.views;
        });
      } else if (sort === "velocity") {
        items.sort((a, b) => (b.velocity ?? -1) - (a.velocity ?? -1));
      } else {
        items.sort((a, b) => {
          if (a.knownAge !== b.knownAge) return a.knownAge ? -1 : 1;
          return b.hot - a.hot;
        });
      }

      return json(res, 200, {
        region: data.code,
        name: data.name,
        flag: data.flag,
        sort,
        count: items.length,
        updatedAt: new Date().toISOString(),
        items,
      });
    }

    return await serveStatic(res, url.pathname);
  } catch (err) {
    return json(res, 502, { error: String(err && err.message ? err.message : err) });
  }
});

await loadDiskCache();

// Background prewarm: one region at a time, so a cold start leaves every country
// instant after a few minutes and nobody gets a burst of parallel builds.
async function prewarmAll() {
  for (const code of Object.keys(REGIONS)) {
    const mem = cache.get(code);
    if (mem && Date.now() - mem.at < CACHE_TTL_MS) continue;
    try {
      const data = await startRefresh(code);
      console.log(`prewarm ${code}: ${data.items.length} shorts`);
    } catch (err) {
      console.log(`prewarm ${code} failed: ${err.message}`);
    }
  }
  console.log("prewarm complete");
}

server.listen(PORT, () => {
  console.log(`shorts radar  ->  http://localhost:${PORT}`);
  console.log(`regions: ${Object.keys(REGIONS).join(" ")}`);
  console.log(`disk cache: ${Object.keys(diskCache).length} region(s)`);

  // warm the default region first so the first page load is instant
  const t0 = Date.now();
  getRegion("BR")
    .then((d) => console.log(`BR ready: ${d.items.length} shorts in ${Date.now() - t0}ms`))
    .catch((e) => console.log(`warm failed: ${e.message}`))
    .finally(() => prewarmAll());
});
