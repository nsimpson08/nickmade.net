import { golfRoute } from "./golf.js";
import { tooManyTries } from "./guard.js"; // (wrong owner passwords, limited)
import { imdbSuggestions } from "./imdb.js";
import { musicRoute, MUSIC_SCOPES } from "./music.js";
import { votesRoute } from "./votes.js";
import { libraryRoute } from "./library.js";
import { collectionsRoute } from "./collections.js";
import { readingRoute } from "./reading.js";
import { photosRoute } from "./photos.js";
import { wishlistRoute } from "./wishlist.js";
import { fansRoute, post as fansPost, fansTick } from "./fans.js";
import { catsRoute, catsTick } from "./cats.js";
import { scorecardRoute } from "./scorecard.js";
import { visitsRoute } from "./visits.js";
import { recordTrophies, trophiesView, TROPHIES_KEY, PsnError } from "./psn.js";
import { recordSteam, steamView, STEAM_KEY, SteamError } from "./steam.js";

// nickmade-queue: the live sections of the Movies and Games pages: visitor suggestions for "In the Queue",
// Nick's "Recently Watched"/"Recently Played" lists, and Nick's site-added picks for other sections.
// The queue and watched routes take a page (?page= or "page" in the body): movies (default) or games.
//
//   GET    /search?q=title      title autocomplete (IMDb suggestions); &kind=game searches video games instead of movies
//   GET    /queue               visitor submissions + whether the queue is open + this visitor's remaining count
//   POST   /queue               { imdbId, name, visitorId, comment?, commentPrivate? } -> adds a movie (comment: optional note,
//                               up to 200 chars, no links; commentPrivate: only Nick sees it, in owner mode)
//                               with Authorization: Bearer ADMIN_TOKEN it's Nick's own pick:
//                               no name, no per-visitor limit, allowed past the cap
//   GET    /admin/check         200 if the Authorization token is the admin token
//   GET    /owner/links?page=   (admin) Nick's own links for that page's owner bar (page=home too): { links: [{ label, href }] }
//   PATCH  /queue/:imdbId       { page, visitorId, name, comment, commentPrivate } -> a visitor edits their own suggestion
//   DELETE /queue/:imdbId       remove a submission: Nick (Authorization: Bearer ADMIN_TOKEN), or the visitor who suggested
//                               it (?visitorId=), which also gives them that suggestion back
//   GET    /watched             Recently Watched, newest first (8), and its archive: { items, archive }
//   POST   /watched             { imdbId, date: "YYYY-MM-DD", rating: 0.5-5 in halves, optional, review: optional, up to
//                               REVIEW_MAX chars } (admin) -> adds a movie; also drops it from the queue
//   PATCH  /watched/:id         { rating, date, review, poster? } (admin) -> change the rating, date watched, review ("" clears it)
//                               and/or its poster (one of GET /poster's choices)
//   DELETE /watched/:id         remove one (admin)
//   GET    /lists?page=movies   Nick's site-added picks for each live section (newest first) and the list.js items he
//                               removed on the site: { lists: { <key>: [items] }, hidden: { <key>: [titles] } }
//   POST   /hidden              { page, list, title } (admin) hide a list.js item (Remove in owner mode); DELETE undoes it
//   POST   /lists               { page, list, imdbId } (admin) -> adds a movie/game to that section
//   DELETE /lists/:page/:list/:imdbId  remove one (admin)
//   GET    /xbox/recent         (admin) your most recently played Xbox games via OpenXBL, with playtime and achievements
//   POST   /xbox/import         { games: [{ titleId, date }] } (admin) -> logs them in Games' Recently Played
//   POST   /xbox/sync           (admin) run the every-4-hours Recently Played refresh and gamerscore snapshot now (see scheduled() below)
//   GET    /xbox/gamerscore     Nick's total gamerscore and how much it went up in the last 24 hours (Games banner)
//   GET    /psn/trophies        Nick's PlayStation trophies, the same way (the Games page's second banner; psn.js)
//   GET    /steam/achievements  Nick's Steam achievements, the same way (the third banner; steam.js)
//                               (or refreshes their Xbox stats if already there), poster from PosterSpy or the Xbox store
//   GET    /fans/...            "Get notified": visitors sign up for notifications when Nick posts (see fans.js)
//   GET    /library ...         Movies > Library: discs Nick adds on the site (see library.js)
//   GET    /reading             books Nick is reading and has read; POST/PATCH/DELETE in owner mode (see reading.js)
//   GET    /collection/...      Library: vinyl, books and board games Nick adds on the site (see collections.js)
//   GET    /photos ...          Photography: photos Nick adds on the site, stored in R2 (see photos.js)
//   GET    /spotify/top?playlist=<id>  the first song on a public Spotify playlist (home page "Lately" strip)
//   GET    /spotify/now         what Nick is playing on Spotify now, or his last played song (home "Lately" strip)
//   GET    /spotify/recent      his last 10 songs (now playing first, marked live) for the Music page
//   POST   /spotify/auth-url    (admin) a Spotify sign-in link for connecting his account (tools/spotify_connect.py)
//   GET    /spotify/callback    where Spotify sends him back after he agrees; saves the refresh token
//   GET    /poster?imdbId=&page= (admin) poster choices for an add: up to 3 fan-art posters + the official one
//                               (POST /queue as owner, POST /watched and POST /lists take the picked one as body.poster)
//   GET    /img?u=url           image proxy for posters (allowlisted hosts only)
//   /golf/leaderboard           Nick's Nine leaderboard (GET, POST; DELETE /golf/leaderboard/:id as admin), see golf.js
//   /music/search, /music/recs  Music's "Suggest a song": songs added to Nick's private community playlist, see music.js
//   GET/POST /votes             upvotes on In the Queue (Movies and Games), see votes.js
//   /cats ...                   Play > The Cattery: visitors' cats, how they get on, the room's history (see cats.js)
//   POST /visit, /visit/end     page views for Nick's private Visitors page (visits.js; D1 VISITS, read only by nickmade-owner)
//   /scorecard/...              Extras > Scorecard, the real-course score tracker (owner only until SCORECARD_PUBLIC), see scorecard.js
//
// Storage: one KV namespace (QUEUE). Keys (Movies keeps the original unprefixed names):
//   queue / queue:games            JSON array of queue submissions
//   watched / watched:games        JSON array of Recently Watched / Recently Played
//   lists:<page>                   JSON object { <section key>: [items] } for the other live sections
//   owner:links                    JSON array [{ label, href, page }] for /owner/links, set by hand with wrangler kv
//   visitor:<hash> / visitor:games:<hash>  number of queue submissions from that visitor (browser id or hashed IP)
//   spotify:refresh / spotify:access / spotify:now / spotify:state:<x>  Spotify login and a 1-minute cache
//   spotify:scope                  the permissions granted at the last connect; music:* keys are in music.js
//   xbox:recent                    10-minute cache of /xbox/recent (OpenXBL allows 150 requests/hour)
//   xbox:gamerscore                { total, at, history: [{ date, total }] }: one snapshot a night, the last 60 kept
//   cats:room                      the Cattery: every cat, how each pair get on, the history (cats.js)

const PER_VISITOR = 3;
// Recently Watched/Played keeps the newest 8 by date; older ones move to watched-archive (listed under the section).
// The favorites/best sections have no cap: Nick keeps those at 12 himself (adding new ones on top, removing old ones).
const SECTION_MAX = 8; // Recently Watched/Played keep the newest 8; everything older is in the Archive (was 12 until 1.3)
// Words in a comment that start with a BLOCKED term but are fine ("hit me" with the space removed would read "shit",
// so comments are checked word by word, unlike names)
const ALLOWED_WORDS = new Set(["cocktail", "cocktails", "cockpit", "cockroach", "cockroaches", "cockatoo", "cocky", "dickens", "dickinson", "dickie", "shitake"]);
function blockedWords(text) {
  return normalize(text).split(" ").some((word) => !ALLOWED_WORDS.has(word) && BLOCKED.some((w) => word.startsWith(w)));
}
const COMMENT_MAX = 200; // visitors' optional "Why should Nick watch it?" note
const REVIEW_MAX = 280; // Nick's short review under a Recently Watched/Played card (Ver 1.4)
function cleanReview(r) { return String(r == null ? "" : r).replace(/\s+/g, " ").trim().slice(0, REVIEW_MAX); }
// Who Nick watched a movie with (Recently Watched, Movies only, Ver 1.4): private, only ever sent back to the owner
const WITH_MAX = 120;
function cleanWith(w) { return String(w == null ? "" : w).replace(/\s+/g, " ").trim().slice(0, WITH_MAX); }
// where Nick watched it (Movies, public): "home" or "theater"; anything else means not said
function cleanWhere(w) { return w === "home" || w === "theater" ? w : ""; }
// first time seeing it or a rewatch (Movies, public): "first" or "rewatch"
function cleanWatch(w) { return w === "first" || w === "rewatch" ? w : ""; }
// what visitors don't see of a watched movie: who Nick watched it with, and a suggester's note marked "just Nick"
function withoutPrivate(it) {
  if (!it.watchedWith && !it.commentPrivate) return it;
  const { watchedWith, ...rest } = it;
  if (rest.commentPrivate) { delete rest.comment; delete rest.commentPrivate; }
  return rest;
}
const MOVIE_TYPES = new Set(["movie", "tvMovie", "video"]);
const GAME_TYPES = new Set(["videoGame"]);
const PAGES = { movies: "movie", games: "game" }; // page -> kind of title it lists

function pageOf(p) {
  return PAGES[p] ? p : "movies";
}
function queueKey(page) {
  return page === "movies" ? "queue" : "queue:" + page;
}
function watchedKey(page) {
  return page === "movies" ? "watched" : "watched:" + page;
}
const IMG_HOSTS = ["nickmade.net", "m.media-amazon.com", "alternativemovieposters.com", "store-images.s-microsoft.com", "media.posterspy.com", "image.tmdb.org", "photos.nickmade.net", "covers.openlibrary.org", "coverartarchive.org", "books.google.com", "images-us.bookshop.org"]; // photos: VHS and Library covers kept in the bucket; Open Library: a book cover that wasn't copied (the book spines read its edge)
const XBOX_RECENT = 30; // how many recent Xbox games /xbox/recent lists
const GAMERSCORE_KEY = "xbox:gamerscore";
const GAMERSCORE_NIGHTS = 60;
const GAMERSCORE_BACKFILL = 31; // nights rebuilt from achievement history the first time (30-day gain + 1)
const EVERY_4H = "0 */4 * * *"; // wrangler.toml's 4-hourly cron; the other two only matter at midnight in TIMEZONE
const BLOCKED = ["fuck", "shit", "cunt", "nigg", "fag", "retard", "bitch", "whore", "slut", "nazi", "rape", "porn", "dick", "cock", "pussy"];

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    const cors = corsHeaders(origin, env);

    if (request.method === "OPTIONS") return new Response(null, { headers: cors });

    try {
      if (await tooManyTries(request, env, isAdmin)) return json({ error: "Too many wrong passwords. Try again in 30 minutes." }, 429, cors);
      if (url.pathname === "/visit" || url.pathname === "/visit/end") return (await visitsRoute(request, url, env)) || json({ error: "Not found" }, 404, cors);
      if (url.pathname === "/search" && request.method === "GET") return await search(url, cors, ctx);
      if (url.pathname === "/xbox/recent" && request.method === "GET") return await xboxRecent(request, env, cors);
      if (url.pathname === "/xbox/import" && request.method === "POST") return await xboxImport(request, env, cors, ctx);
      if (url.pathname === "/xbox/sync" && request.method === "POST") {
        if (!isAdmin(request, env)) return json({ error: "Unauthorized" }, 401, cors);
        // the gamerscore, the games, PlayStation and Steam each on their own: one failing doesn't stop the others
        const [synced, scored, ps, st] = await Promise.allSettled([syncRecentlyPlayed(env), recordGamerscore(env),
          env.PSN_NPSSO ? recordTrophies(env, NIGHT_HELPERS) : Promise.resolve(null),
          env.STEAM_API_KEY ? recordSteam(env, NIGHT_HELPERS) : Promise.resolve(null)]);
        const failed = [synced, scored].filter((x) => x.status === "rejected").map((x) => x.reason);
        failed.forEach((e) => console.log("Xbox refresh failed:", e && e.message));
        if (failed.length === 2) {
          if (failed[0] instanceof XblError) return json({ error: failed[0].message }, 502, cors);
          throw failed[0];
        }
        const result = synced.status === "fulfilled" ? synced.value : { checked: 0, linked: 0, updated: 0, error: synced.reason.message };
        if (scored.status === "fulfilled") {
          const score = gamerscoreView(env, scored.value);
          result.gamerscore = score.total;
          result.gained = score.gained;
        } else result.gamerscoreError = scored.reason.message;
        if (ps.status === "rejected") {
          console.log("PlayStation refresh failed:", ps.reason && ps.reason.message);
          result.psnError = ps.reason.message;
        } else if (ps.value) result.trophies = ps.value.total;
        if (st.status === "rejected") {
          console.log("Steam refresh failed:", st.reason && st.reason.message);
          result.steamError = st.reason.message;
        } else if (st.value) result.steam = st.value.counting ? "counting, " + st.value.left + " games left" : st.value.total;
        return json(result, 200, cors);
      }
      if (url.pathname === "/xbox/gamerscore" && request.method === "GET") return await gamerscore(env, cors);
      if (url.pathname === "/psn/trophies" && request.method === "GET") return await trophies(env, cors);
      if (url.pathname === "/steam/achievements" && request.method === "GET") return await steamAchievements(env, cors);
      if (url.pathname === "/lists" && request.method === "GET") return await getLists(url, env, cors);
      if (url.pathname === "/lists" && request.method === "POST") return await addToList(request, env, cors);
      if (url.pathname.startsWith("/lists/") && request.method === "DELETE") return await removeFromList(request, url, env, cors);
      if (url.pathname === "/img" && request.method === "GET") return await image(url, ctx);
      if (url.pathname === "/spotify/now" && request.method === "GET") return await spotifyNow(env, cors);
      if (url.pathname === "/spotify/recent" && request.method === "GET") return await spotifyRecent(env, cors);
      if (url.pathname === "/spotify/auth-url" && request.method === "POST") return await spotifyAuthUrl(request, url, env, cors);
      if (url.pathname === "/spotify/callback" && request.method === "GET") return await spotifyCallback(url, env);
      if (url.pathname === "/spotify/top" && request.method === "GET") return await spotifyTop(url, cors);
      if (url.pathname === "/queue" && request.method === "GET") return await listQueue(request, url, env, cors);
      if (url.pathname === "/queue" && request.method === "POST") return await addToQueue(request, env, cors);
      if (url.pathname === "/admin/check" && request.method === "GET") {
        return isAdmin(request, env) ? json({ ok: true }, 200, cors) : json({ error: "Wrong password." }, 401, cors);
      }
      if (url.pathname === "/owner/links" && request.method === "GET") {
        if (!isAdmin(request, env)) return json({ error: "Unauthorized" }, 401, cors);
        const page = url.searchParams.get("page") === "home" ? "home" : pageOf(url.searchParams.get("page")); // Home has no queue, but has links
        const links = JSON.parse((await env.QUEUE.get("owner:links")) || "[]").filter((l) => (l.page || "movies") === page);
        return json({ links: links.map((l) => ({ label: l.label, href: l.href })) }, 200, cors);
      }
      if (url.pathname.startsWith("/queue/") && request.method === "DELETE") return await removeFromQueue(request, url, env, cors);
      if (url.pathname.startsWith("/queue/") && request.method === "PATCH") return await editSuggestion(request, url, env, cors);
      if (url.pathname === "/poster" && request.method === "GET") return await previewPoster(request, url, env, cors);
      if (url.pathname === "/hidden" && (request.method === "POST" || request.method === "DELETE")) return await setHidden(request, env, cors);
      if (url.pathname === "/watched" && request.method === "GET") {
        const wpage = pageOf(url.searchParams.get("page"));
        await fitWatched(env, wpage);
        const owner = isAdmin(request, env); // only the owner gets who he watched each one with
        return json({
          items: sortWatched(await getList(env, watchedKey(wpage))).slice(0, SECTION_MAX).map((it) => (owner ? it : withoutPrivate(it))),
          archive: sortWatched(await getList(env, watchedKey(wpage) + "-archive")).map((it) => archived(it, owner)),
        }, 200, cors);
      }
      if (url.pathname === "/watched" && request.method === "POST") return await addWatched(request, env, cors, ctx);
      if (url.pathname.startsWith("/watched/") && request.method === "PATCH") return await editWatched(request, url, env, cors);
      if (url.pathname.startsWith("/watched/") && request.method === "DELETE") return await removeWatched(request, url, env, cors);
      if (url.pathname.startsWith("/golf/")) {
        const res = await golfRoute(request, url, env, cors, { json, isAdmin, sha256, normalize, BLOCKED, tellOwner });
        if (res) return res;
      }
      if (url.pathname === "/votes") {
        const res = await votesRoute(request, url, env, cors, { json, sha256, normalize, pageOf, queueState, suggesterId, isAdmin, tellOwner });
        if (res) return res;
      }
      if (url.pathname === "/library" || url.pathname.startsWith("/library/")) {
        const res = await libraryRoute(request, url, env, cors, { json, isAdmin });
        if (res) return res;
      }
      if (url.pathname === "/reading" || url.pathname.startsWith("/reading/")) return await readingRoute(request, url, env, cors, { json, isAdmin }); // books started and finished (reading.js)
      if (url.pathname.startsWith("/collection/")) { // Library (collections.js)
        const res = await collectionsRoute(request, url, env, cors, { json, isAdmin, spotifyToken, spotifyUser: spotifyAccess }); // (spotifyUser: the connected account, for reading a playlist's songs)
        if (res) return res;
      }
      if (url.pathname.startsWith("/fans")) { // "Get notified" on the home page (fans.js)
        const res = await fansRoute(request, url, env, cors, { json, isAdmin, sha256 });
        if (res) return res;
      }
      if (url.pathname === "/wishlist" || url.pathname.startsWith("/wishlist/")) {
        const res = await wishlistRoute(request, url, env, cors, { json, isAdmin, sha256 });
        if (res) return res;
      }
      if (url.pathname === "/photos" || url.pathname.startsWith("/photos/")) {
        const res = await photosRoute(request, url, env, cors, { json, isAdmin, fans: (topic, msg) => ctx.waitUntil(fansPost(env, topic, msg).catch(() => {})) });
        if (res) return res;
      }
      if (url.pathname === "/cats" || url.pathname.startsWith("/cats/")) {
        const res = await catsRoute(request, url, env, cors, { json, isAdmin, sha256, normalize, BLOCKED, tellOwner });
        if (res) return res;
      }
      if (url.pathname.startsWith("/scorecard/")) {
        const res = await scorecardRoute(request, url, env, cors, { json, isAdmin, sha256, normalize, BLOCKED, tellOwner, fans: (topic, msg) => ctx.waitUntil(fansPost(env, topic, msg).catch(() => {})) });
        if (res) return res;
      }
      if (url.pathname.startsWith("/music/")) {
        const res = await musicRoute(request, url, env, cors, { json, isAdmin, normalize, BLOCKED, visitorKeys, usedBy, suggesterId, spotifyAccess, tellOwner });
        if (res) return res;
      }
      return json({ error: "Not found" }, 404, cors);
    } catch (err) {
      console.log("Error on " + url.pathname + ":", err && (err.stack || err.message)); // visitors only see the plain message
      return json({ error: "Something went wrong. Try again in a bit." }, 500, cors);
    }
  },

  // Cron triggers (wrangler.toml): every 4 hours, plus 05:00 and 06:00 UTC, of which only the one landing on
  // midnight in TIMEZONE (America/Chicago: 05:00 in daylight time, 06:00 in standard time) runs. That midnight run
  // takes the day's gamerscore snapshot for the banner's "+XG in the last 24h". 3 OpenXBL requests a run
  // (/titles, /player/stats, /account), 21 a day, well inside the free plan's 150 an hour.
  async scheduled(event, env, ctx) {
    if (event.cron !== EVERY_4H && hourIn(env.TIMEZONE, new Date(event.scheduledTime)) !== 0) return;
    // each step tried twice (a minute apart) before it's given up on, and a failure kept in KV xbox:lastError, since
    // a scheduled run's log isn't kept (2026-10-12: the gamerscore step failed at 23:00 and midnight Chicago, so the
    // night's snapshot was missed and "last 24h" showed +0)
    ctx.waitUntil(twice(env, "sync", () => syncRecentlyPlayed(env)));
    ctx.waitUntil(twice(env, "gamerscore", () => recordGamerscore(env)));
    if (env.PSN_NPSSO) ctx.waitUntil(twice(env, "psn", () => recordTrophies(env, NIGHT_HELPERS)));
    if (env.STEAM_API_KEY) ctx.waitUntil(twice(env, "steam", () => recordSteam(env, NIGHT_HELPERS)));
    if (event.cron === EVERY_4H) ctx.waitUntil(twice(env, "cats", () => catsTick(env))); // a few rounds of cat life
    if (event.cron === EVERY_4H) ctx.waitUntil(twice(env, "fans", () => fansTick(env))); // "Get notified": held posts, then any backlog
  },
};

// ---------- helpers ----------

function corsHeaders(origin, env) {
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  const ok = allowed.includes(origin) || /^http:\/\/localhost(:\d+)?$/.test(origin);
  return {
    "Access-Control-Allow-Origin": ok ? origin : allowed[0] || "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS", // PUT: Scorecard rounds
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Vary": "Origin",
  };
}

function json(data, status, cors) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...cors },
  });
}

// A visitor's action Nick wants on his phone (a new or edited queue suggestion, a song suggestion, a vote, a finished
// Scorecard round, an approved course file): saved as its own short-lived KV entry, owner:event:<time>-<random>, for
// his notifications to pick up. Never Nick's own actions, and never in the visitor's way (a failure is just logged).
async function tellOwner(env, event) {
  try {
    const id = Date.now() + "-" + crypto.randomUUID().slice(0, 8);
    await env.QUEUE.put("owner:event:" + id, JSON.stringify(Object.assign({ at: new Date().toISOString() }, event)), { expirationTtl: 3 * 86400 });
  } catch (e) { console.log("tellOwner failed:", e.message); }
}

function isAdmin(request, env) {
  const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/, "");
  return !!env.ADMIN_TOKEN && token === env.ADMIN_TOKEN;
}

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

// Two identities per visitor: the random id their browser keeps, and their IP (hashed, never stored raw).
// Each page has its own 3-per-visitor allowance.
async function visitorKeys(request, visitorId, env, page) {
  const salt = env.SALT || "nickmade";
  const prefix = page === "movies" ? "visitor:" : "visitor:" + page + ":";
  const keys = [];
  if (visitorId && /^[a-z0-9-]{8,64}$/i.test(visitorId)) keys.push(prefix + (await sha256(salt + "id:" + visitorId)));
  const ip = request.headers.get("CF-Connecting-IP");
  if (ip) keys.push(prefix + (await sha256(salt + "ip:" + ip)));
  return keys;
}

async function usedBy(keys, env) {
  let used = 0;
  for (const k of keys) used = Math.max(used, parseInt(await env.QUEUE.get(k), 10) || 0);
  return used;
}

async function getList(env, key) {
  try { return JSON.parse((await env.QUEUE.get(key)) || "[]"); } catch (e) { return []; }
}

function getQueue(env, page) {
  return getList(env, queueKey(page));
}

function normalize(s) {
  return String(s).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/&/g, "and").replace(/[^a-z0-9]+/g, " ").trim();
}

// Your own "In the Queue" titles, read from the live site's list.js so the cap stays right when you edit it.
async function ownerQueueTitles(env, page) {
  return listJsTitles(env, page, "queue", "In the Queue");
}

// Titles of a section in the live site's list.js, found by its live key (or its title); null if it can't be read
async function listJsTitles(env, page, key, title) {
  try {
    const res = await fetch(env.SITE_URL.replace(/\/$/, "") + "/" + page + "/list.js", { cf: { cacheTtl: 300 } });
    const text = await res.text();
    let start = text.indexOf('live: "' + key + '"');
    if (start < 0 && title) start = text.indexOf('title: "' + title + '"');
    if (start < 0) throw new Error("no section " + key);
    const open = text.indexOf("items: [", start);
    if (open < 0) throw new Error("no items");
    if (text[open + 8] === "]") return []; // items: []
    const end = text.indexOf("\n    ]", open);
    const section = text.slice(open, end > 0 ? end : undefined);
    return [...section.matchAll(/\{\s*title:\s*"([^"]+)"/g)].map((m) => m[1]);
  } catch (e) {
    return null;
  }
}

async function queueState(env, page) {
  const limit = parseInt(env.QUEUE_LIMIT, 10) || 10;
  let owner = await ownerQueueTitles(env, page);
  // Games: a list.js queue game already in Recently Played (exact title, ignoring case and symbols like ™) is done;
  // the page hides it and it stops counting toward the cap (tools/pull_live.py deletes it from list.js)
  if (owner && page === "games") {
    const played = new Set((await getList(env, watchedKey("games"))).map((it) => normalize(it.title)));
    owner = owner.filter((t) => !played.has(normalize(t)));
  }
  const ownerCount = owner ? owner.length : page === "movies" ? parseInt(env.OWNER_QUEUE_FALLBACK, 10) || 0 : 0;
  const items = await getQueue(env, page);
  return {
    limit, owner: owner || [], ownerKnown: owner !== null, items,
    open: ownerCount + items.length < limit, remaining: Math.max(0, limit - ownerCount - items.length),
  };
}

// ---------- routes ----------

async function search(url, cors, ctx) {
  const q = (url.searchParams.get("q") || "").trim().slice(0, 60);
  if (q.length < 2) return json({ results: [] }, 200, cors);
  // (IMDb can turn Cloudflare away: then 503 { limited }, and the page asks IMDb itself; Nick, 2026-12-05)
  let data;
  try { data = await imdbSuggestions(q); } catch (e) { console.log(e.message); return json({ error: "IMDb didn't answer.", limited: true }, 503, cors); }
  const types = url.searchParams.get("kind") === "game" ? GAME_TYPES : MOVIE_TYPES;
  const results = (data.d || [])
    .filter((r) => /^tt\d+$/.test(r.id) && types.has(r.qid))
    .slice(0, 8)
    .map((r) => ({ id: r.id, title: r.l, year: r.y || null, stars: r.s || "", image: r.i ? r.i.imageUrl : null }));
  return json({ results }, 200, cors);
}

async function image(url, ctx) {
  const u = url.searchParams.get("u") || "";
  let target;
  try { target = new URL(u); } catch (e) { return new Response("Bad url", { status: 400 }); }
  if (target.protocol !== "https:" || !IMG_HOSTS.includes(target.hostname)) return new Response("Not allowed", { status: 403 });
  // a second try when the first fails (Open Library's covers bounce to archive.org, which drops one now and then); a
  // failure says so with the CORS header too (else the page sees "blocked by CORS" instead of a plain failed image)
  // and isn't cached
  const failed = () => new Response("Not found", { status: 404, headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" } });
  let res = null;
  for (let i = 0; i < 2 && !(res && res.ok); i++) {
    res = await fetch(target.toString(), {
      headers: { "User-Agent": "Mozilla/5.0 (nickmade.net queue)" },
      cf: { cacheTtl: 86400 * 30, cacheEverything: true },
      signal: AbortSignal.timeout(15000),
    }).catch(() => null);
  }
  if (!res || !res.ok) return failed();
  return new Response(res.body, {
    headers: {
      "Content-Type": res.headers.get("Content-Type") || "image/jpeg",
      "Cache-Control": "public, max-age=2592000",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

async function listQueue(request, url, env, cors) {
  const page = pageOf(url.searchParams.get("page"));
  const state = await queueState(env, page);
  const keys = await visitorKeys(request, url.searchParams.get("visitorId"), env, page);
  const used = await usedBy(keys, env);
  const mine = await suggesterId(url.searchParams.get("visitorId"), env);
  return json({
    items: state.items.map((it) => publicItem(it, isAdmin(request, env), mine)),
    open: state.open,
    remaining: state.remaining,
    yourRemaining: Math.max(0, PER_VISITOR - used),
    perVisitor: PER_VISITOR,
  }, 200, cors);
}

// Who suggested an item: a hash of the random id their browser keeps (item.by). Only that browser can edit or remove
// it; the hash never leaves the Worker (items just say mine: true to the browser that matches).
async function suggesterId(visitorId, env) {
  if (!visitorId || !/^[a-z0-9-]{8,64}$/i.test(visitorId)) return null;
  return sha256((env.SALT || "nickmade") + "by:" + visitorId);
}

// A private comment ("Just Nick") is only sent back to Nick (admin token) and to the visitor who wrote it
function publicItem(it, admin, mine) {
  const out = { imdbId: it.imdbId, title: it.title, year: it.year, image: it.image, credit: it.credit, suggestedBy: it.suggestedBy || null, owner: !!it.owner };
  const isMine = !!(mine && it.by && it.by === mine);
  out.comment = it.comment && (!it.commentPrivate || admin || isMine) ? it.comment : null;
  if ((admin || isMine) && it.comment && it.commentPrivate) out.commentPrivate = true;
  if (isMine) out.mine = true;
  return out;
}

// A visitor's name and comment: the rules for adding and for editing. Returns an error message, or null if fine.
function checkSuggestion(name, comment) {
  if (name.length < 1 || name.length > 40) return "Add your name (up to 40 characters).";
  if (BLOCKED.some((w) => normalize(name).replace(/ /g, "").includes(w))) return "Please use a different name.";
  if (comment.length > COMMENT_MAX) return "Keep the comment to " + COMMENT_MAX + " characters.";
  if (comment && blockedWords(comment)) return "Please reword the comment.";
  // no links, so the box can't be used for spam
  if (comment && /https?:|www\.|\b[a-z0-9-]+\.(com|net|org|io|co|ru|xyz|ly|gg|me|info|biz|link|site|online|app)\b/i.test(comment)) {
    return "Comments can't include links.";
  }
  return null;
}

async function addToQueue(request, env, cors) {
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: "Bad request." }, 400, cors); }
  const imdbId = String(body.imdbId || "");
  const name = String(body.name || "").replace(/\s+/g, " ").trim();
  const comment = String(body.comment || "").replace(/\s+/g, " ").trim();
  const owner = isAdmin(request, env);
  const page = pageOf(body.page);
  const noun = PAGES[page];

  if (!/^tt\d{5,10}$/.test(imdbId)) return json({ error: "Pick a " + noun + " from the list." }, 400, cors);
  let keys = [];
  let used = 0;
  if (!owner) {
    const problem = checkSuggestion(name, comment);
    if (problem) return json({ error: problem }, 400, cors);
    keys = await visitorKeys(request, body.visitorId, env, page);
    used = await usedBy(keys, env);
    if (used >= PER_VISITOR) return json({ error: "You've already added " + PER_VISITOR + " " + noun + "s. Thanks!" }, 429, cors);
  }

  const state = await queueState(env, page);
  if (!state.open && !owner) return json({ error: "Not taking submissions at this time." }, 409, cors);
  if (state.items.some((it) => it.imdbId === imdbId)) return json({ error: "That one's already in the queue." }, 409, cors);

  // visitors' suggestions get the official poster; fan art is only looked up for Nick's own picks
  const movie = await lookupMovie(imdbId, noun, { fanArt: owner, poster: owner ? cleanPoster(body.poster) : null })
    .catch((e) => { if (owner && pickedFound(imdbId, body.found)) return pickedFound(imdbId, body.found, cleanPoster(body.poster)); throw e; });
  if (!movie) return json({ error: "Couldn't find that " + noun + "." }, 404, cors);
  if (state.owner.some((t) => normalize(t) === normalize(movie.title))) return json({ error: "That one's already in the queue." }, 409, cors);

  const item = { ...movie, suggestedBy: owner ? null : name, owner, createdAt: new Date().toISOString() };
  const by = owner ? null : await suggesterId(body.visitorId, env);
  if (by) item.by = by;
  if (!owner && comment) {
    item.comment = comment;
    if (body.commentPrivate === true) item.commentPrivate = true;
  }

  // Re-read right before writing to keep the cap honest if two people submit at once
  const latest = await queueState(env, page);
  if (!latest.open && !owner) return json({ error: "Not taking submissions at this time." }, 409, cors);
  latest.items.push(item);
  await env.QUEUE.put(queueKey(page), JSON.stringify(latest.items));
  for (const k of keys) await env.QUEUE.put(k, String(used + 1));
  if (!owner) await tellOwner(env, { type: "suggestion", page, title: movie.title, year: movie.year || null, by: name, note: item.comment || "", private: !!item.commentPrivate });

  return json({
    item: publicItem(item, owner, by),
    open: latest.remaining - 1 > 0,
    remaining: Math.max(0, latest.remaining - 1),
    yourRemaining: owner ? PER_VISITOR : Math.max(0, PER_VISITOR - used - 1),
  }, 201, cors);
}

// Look the title up by id so the title/year/poster come from IMDb, not the browser.
// Poster: alternative art if AMP (movies only) or PosterSpy has it; otherwise the official IMDb poster/box art.
// fanArt: false skips that search and always uses the official poster (visitors' queue suggestions).
// poster: one Nick picked in the dialog ({ image, credit }, checked by cleanPoster), used instead of searching.
async function lookupMovie(imdbId, kind, { fanArt = true, poster = null } = {}) {
  const data = await imdbSuggestions(imdbId);
  const movie = (data.d || []).find((r) => r.id === imdbId);
  if (!movie || !(kind === "game" ? GAME_TYPES : MOVIE_TYPES).has(movie.qid)) return null;
  if (poster) return { imdbId, title: movie.l, year: movie.y || null, image: poster.image, credit: poster.credit };
  const art = !fanArt ? null : (kind === "game" ? null : await findAlternativeArt(movie.l, movie.y)) || await findPosterSpyArt(movie.l);
  return {
    imdbId,
    title: movie.l,
    year: movie.y || null,
    image: art ? art.image : movie.i ? movie.i.imageUrl : null,
    credit: art ? { artist: art.artist, url: art.url } : { label: "Official poster", artist: "" },
  };
}

// what Nick picked in the dropdown ({ title, year, image }, as IMDb gave it), used only when IMDb won't answer the
// server at that moment (Nick's own saves; Nick, 2026-12-05): the official poster, or the one he chose
function pickedFound(imdbId, f, poster) {
  if (!f || typeof f !== "object") return null;
  const title = String(f.title || "").trim().slice(0, 200), year = /^\d{4}$/.test(String(f.year || "")) ? +f.year : null;
  if (!title) return null;
  let image = null;
  try { const u = new URL(String(f.image || "")); if (u.protocol === "https:" && u.hostname === "m.media-amazon.com") image = u.href; } catch (e) {}
  if (poster) return { imdbId, title, year, image: poster.image, credit: poster.credit };
  return { imdbId, title, year, image, credit: { label: "Official poster", artist: "" } };
}

// Search alternativemovieposters.com for "<Title> by <Artist>" and use the first exact title match.
async function findAlternativeArt(title, year) {
  return (await findAlternativeArts(title, 1))[0] || null;
}
// ...or up to max of them (the dialog's poster choices)
async function findAlternativeArts(title, max) {
  const found = [];
  try {
    const res = await fetch("https://alternativemovieposters.com/?s=" + encodeURIComponent(title), {
      headers: { "User-Agent": "Mozilla/5.0 (nickmade.net queue)" },
    });
    const html = await res.text();
    const want = normalize(title);
    const seen = new Set();
    for (const m of html.matchAll(/href="(https:\/\/alternativemovieposters\.com\/amp\/[^"]+)"[^>]*>([^<]+?) by ([^<]+)</g)) {
      const [, link, t, artist] = m;
      if (seen.has(link)) continue;
      seen.add(link);
      const got = normalize(decode(t));
      if (got !== want && !got.startsWith(want + " ")) continue;
      // Skip sequels that merely start with the same words (e.g. "Blade Runner 2049" for "Blade Runner")
      if (got !== want && /^\d/.test(got.slice(want.length + 1))) continue;
      const page = await (await fetch(link, { headers: { "User-Agent": "Mozilla/5.0 (nickmade.net queue)" } })).text();
      const img = (page.match(/<meta property="og:image" content="([^"]+)"/) || [])[1];
      // some pages' image is a landscape banner, not the poster; keep portrait (about 2:3) only
      const w = +(page.match(/<meta property="og:image:width" content="(\d+)"/) || [])[1];
      const h = +(page.match(/<meta property="og:image:height" content="(\d+)"/) || [])[1];
      if (w && h && (h / w < 1.25 || h / w > 1.75)) continue;
      if (img && /\.(jpe?g|png)$/i.test(img)) {
        found.push({ image: img, artist: decode(artist).trim(), url: link });
        if (found.length >= max) break;
      }
    }
  } catch (e) {}
  return found;
}

// Search PosterSpy (fan posters for movies and games) and use the first portrait poster whose title is exactly this one.
// Artists title their own uploads ("ELDEN RING (2022) – Video Game Poster Design", "Alien (1979) Homage Poster"),
// so their "(year)", anything after a dash, "by <artist>", "#2" and filler words are dropped, and roman numerals read
// as numbers. What's left must equal the title, so "Alien Earth" isn't used for Alien, nor a plain "Gears of War"
// poster for "Gears of War: E-Day". Titles like "Gta 6 Tribute" are missed; that's the price of not guessing.
const POSTERSPY_FILLER = /\b(alternative|alternate|alt|official|tribute|homage|fan ?art|fanart|fan ?made|poster|posters|artwork|art|cover|design|variant|version|print|minimalist|minimal|illustration|concept|redesign|movie|film|video ?game|game)\b/g;
const ROMAN = { ii: "2", iii: "3", iv: "4", v: "5", vi: "6", vii: "7", viii: "8", ix: "9", x: "10" };

function plainTitle(s) {
  return normalize(s).replace(/\b[ivx]+\b/g, (r) => ROMAN[r] || r);
}
// A PosterSpy upload's title as is, and without the filler words (only ever stripped from their side,
// so a real title like "The Game" still has to match in full)
function posterTitles(s) {
  const raw = s.replace(/\(\s*(19|20)\d\d\s*\)|#\s*\d+/g, " ");
  const clean = (x) => plainTitle(x).replace(/ (dir )?by .*$/, "");
  const t = clean(raw.split(/\s[–—|-]\s/)[0]);
  return [clean(raw), t, t.replace(POSTERSPY_FILLER, " ").replace(/\s+/g, " ").trim()];
}

async function findPosterSpyArt(title) {
  return (await findPosterSpyArts(title, 1))[0] || null;
}
async function findPosterSpyArts(title, max) {
  const found = [];
  try {
    const res = await fetch("https://posterspy.com/?s=" + encodeURIComponent(title), {
      headers: { "User-Agent": "Mozilla/5.0 (nickmade.net queue)" },
    });
    const html = await res.text();
    const want = plainTitle(title);
    if (!want) return found;
    for (const card of html.split('class="wpps-poster-card').slice(1)) {
      const link = (card.match(/href="(https:\/\/posterspy\.com\/posters\/[^"]+)"/) || [])[1];
      const thumb = card.match(/<img src="(https:\/\/media\.posterspy\.com\/[^"]+)" width="(\d+)" height="(\d+)"/);
      const name = (card.match(/class="imagetitle">([^<]+)</) || [])[1];
      const artist = (card.match(/href="https:\/\/posterspy\.com\/profile\/[^"]+">([^<]+)</) || [])[1];
      if (!link || !thumb || !name || !artist) continue;
      if (!posterTitles(decode(name)).includes(want)) continue;
      const ratio = thumb[3] / thumb[2];
      if (ratio < 1.25 || ratio > 1.75) continue; // portrait (about 2:3) only
      const image = thumb[1].replace(/-\d+x\d+(\.\w+)$/, "$1"); // full size instead of the 480px thumbnail
      if (!/\.(jpe?g|png)$/i.test(image)) continue;
      found.push({ image, artist: decode(artist).trim(), url: link });
      if (found.length >= max) break;
    }
  } catch (e) {}
  return found;
}

function decode(s) {
  return s
    .replace(/&#(\d+);/g, function (_, n) { return String.fromCharCode(+n); })
    .replace(/&#x([0-9a-f]+);/gi, function (_, n) { return String.fromCharCode(parseInt(n, 16)); })
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

async function removeFromQueue(request, url, env, cors) {
  const id = decodeURIComponent(url.pathname.split("/")[2] || "");
  const page = pageOf(url.searchParams.get("page"));
  const items = await getQueue(env, page);
  if (isAdmin(request, env)) {
    const kept = items.filter((it) => it.imdbId !== id);
    await env.QUEUE.put(queueKey(page), JSON.stringify(kept));
    return json({ removed: items.length - kept.length }, 200, cors);
  }
  // a visitor removing their own suggestion
  const visitorId = url.searchParams.get("visitorId");
  const by = await suggesterId(visitorId, env);
  const it = items.find((x) => x.imdbId === id);
  if (!it) return json({ removed: 0 }, 200, cors);
  if (!by || it.by !== by) return json({ error: "You can only remove your own suggestions." }, 403, cors);
  await env.QUEUE.put(queueKey(page), JSON.stringify(items.filter((x) => x !== it)));
  // give the suggestion back: one less on each of their counters
  const keys = await visitorKeys(request, visitorId, env, page);
  for (const k of keys) {
    const n = parseInt(await env.QUEUE.get(k), 10) || 0;
    if (n > 1) await env.QUEUE.put(k, String(n - 1));
    else await env.QUEUE.delete(k);
  }
  const state = await queueState(env, page);
  return json({ removed: 1, open: state.open, remaining: state.remaining, yourRemaining: Math.max(0, PER_VISITOR - await usedBy(keys, env)) }, 200, cors);
}

// Poster choices for Nick's add: up to 3 fan-art posters (movies: alternativemovieposters.com first, then PosterSpy;
// games: PosterSpy), then the official one. The first is what adding would pick on its own; the dialog shows them all
// and sends back the one he picks. Owner only: visitors' suggestions always use the official poster.
const ART_CHOICES = 3;
async function previewPoster(request, url, env, cors) {
  if (!isAdmin(request, env)) return json({ error: "Unauthorized" }, 401, cors);
  const imdbId = String(url.searchParams.get("imdbId") || "");
  // a game added from Xbox ("xbl<titleId>") isn't on IMDb: its fan art is looked up by its name, and the poster it
  // has (the Edit dialog's first choice) is the official one (Nick, 2026-11-24: Edit found nothing for them, ever)
  if (/^xbl\d{1,12}$/.test(imdbId)) {
    const title = String(url.searchParams.get("title") || "").trim().slice(0, 200);
    if (!title) return json({ error: "Bad title." }, 400, cors);
    const art = await findPosterSpyArts(title, ART_CHOICES);
    return json({ options: art.map((a) => ({ image: a.image, credit: { artist: a.artist, url: a.url } })) }, 200, cors);
  }
  if (!/^tt\d{5,10}$/.test(imdbId)) return json({ error: "Bad id." }, 400, cors);
  const kind = PAGES[pageOf(url.searchParams.get("page"))];
  const official = await lookupMovie(imdbId, kind, { fanArt: false });
  if (!official) return json({ error: "Not found." }, 404, cors);
  let art = kind === "game" ? [] : await findAlternativeArts(official.title, ART_CHOICES);
  if (art.length < ART_CHOICES) art = art.concat(await findPosterSpyArts(official.title, ART_CHOICES));
  const seen = new Set();
  const options = art.filter((a) => !seen.has(a.image) && seen.add(a.image)).slice(0, ART_CHOICES)
    .map((a) => ({ image: a.image, credit: { artist: a.artist, url: a.url } }));
  if (official.image) options.push({ image: official.image, credit: official.credit });
  return json({ options }, 200, cors);
}

// A poster Nick picked in the dialog, from the request body: only images on the hosts /img already allows, and a
// plain artist credit (or "Official poster"). Anything else is ignored and the usual lookup runs.
function cleanPoster(p) {
  if (!p || typeof p.image !== "string" || p.image.length > 600) return null;
  let u;
  try { u = new URL(p.image); } catch (e) { return null; }
  if (u.protocol !== "https:" || !IMG_HOSTS.includes(u.hostname)) return null;
  const c = p.credit || {};
  if (typeof c.artist === "string" && c.artist.trim() && c.artist.length <= 80) {
    const link = typeof c.url === "string" && /^https:\/\/[^\s"<>]{1,400}$/.test(c.url) ? c.url : "";
    return { image: p.image, credit: { artist: c.artist.trim(), url: link } };
  }
  return { image: p.image, credit: { label: "Official poster", artist: "" } };
}

// A visitor fixing their own suggestion: name, comment, and who can see the comment (the title stays; remove it instead)
async function editSuggestion(request, url, env, cors) {
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: "Bad request." }, 400, cors); }
  const id = decodeURIComponent(url.pathname.split("/")[2] || "");
  const page = pageOf(body.page);
  const by = await suggesterId(body.visitorId, env);
  const items = await getQueue(env, page);
  const it = items.find((x) => x.imdbId === id);
  if (!it) return json({ error: "That one isn't in the queue anymore." }, 404, cors);
  if (!by || it.by !== by) return json({ error: "You can only change your own suggestions." }, 403, cors);
  const name = String(body.name || "").replace(/\s+/g, " ").trim();
  const comment = String(body.comment || "").replace(/\s+/g, " ").trim();
  const problem = checkSuggestion(name, comment);
  if (problem) return json({ error: problem }, 400, cors);
  it.suggestedBy = name;
  if (comment) it.comment = comment; else delete it.comment;
  if (comment && body.commentPrivate === true) it.commentPrivate = true; else delete it.commentPrivate;
  it.editedAt = new Date().toISOString();
  await env.QUEUE.put(queueKey(page), JSON.stringify(items));
  await tellOwner(env, { type: "suggestion-edit", page, title: it.title, year: it.year || null, by: name, note: it.comment || "", private: !!it.commentPrivate });
  return json({ item: publicItem(it, false, by) }, 200, cors);
}

// ---------- Recently Watched (owner only) ----------

function sortWatched(items) {
  return items.slice().sort((a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt));
}

// What an Archive lists: enough to name it, and (on the Movies page) to open its card with Nick's review in it
function archived(it, owner) {
  const out = { title: it.title, year: it.year || null };
  if (owner && it.watchedWith) out.watchedWith = it.watchedWith; // private: the owner only
  if (it.imdbId) out.imdbId = it.imdbId;
  if (it.image) out.image = it.image;
  if (it.date) out.date = it.date;
  if (it.rating) out.rating = it.rating;
  if (it.review) out.review = it.review;
  if (it.where) out.where = it.where;
  if (it.watch) out.watch = it.watch;
  if (it.suggestedBy) out.suggestedBy = it.suggestedBy;
  if (it.comment && (!it.commentPrivate || owner)) out.comment = it.comment;
  if (it.comment && it.commentPrivate && owner) out.commentPrivate = true;
  if (it.archivedAt) out.archivedAt = it.archivedAt;
  return out;
}

// Save Recently Watched/Played: newest first by date, at most SECTION_MAX; the oldest ones beyond that move to
// watched-archive (for the record, e.g. a year-in-review page someday) instead of being deleted
async function saveWatched(env, page, items) {
  const sorted = sortWatched(items);
  const keep = sorted.slice(0, SECTION_MAX);
  const old = sorted.slice(SECTION_MAX);
  if (old.length) {
    const archiveKey = watchedKey(page) + "-archive";
    const archive = await getList(env, archiveKey);
    const ids = new Set(archive.map((it) => it.id));
    const now = new Date().toISOString();
    await env.QUEUE.put(archiveKey, JSON.stringify(archive.concat(old.filter((it) => !ids.has(it.id)).map((it) => ({ ...it, archivedAt: now })))));
  }
  await env.QUEUE.put(watchedKey(page), JSON.stringify(keep));
  return keep;
}

// Keep the list at exactly SECTION_MAX when it can be: more (SECTION_MAX went from 12 to 8 in 1.3) -> the oldest move
// to the Archive; fewer (one was removed) while the Archive has entries -> the newest archived move back in. Only
// writes when something moves, so normally it's one read.
async function fitWatched(env, page) {
  const key = watchedKey(page);
  const items = await getList(env, key);
  if (items.length > SECTION_MAX) { await saveWatched(env, page, items); return; }
  if (items.length === SECTION_MAX) return;
  const archive = await getList(env, key + "-archive");
  if (!archive.length) return;
  const back = sortWatched(archive).slice(0, SECTION_MAX - items.length);
  const ids = new Set(back.map((it) => it.id));
  await env.QUEUE.put(key, JSON.stringify(sortWatched(items.concat(back.map(({ archivedAt, ...it }) => it)))));
  await env.QUEUE.put(key + "-archive", JSON.stringify(archive.filter((it) => !ids.has(it.id))));
}

async function addWatched(request, env, cors, ctx) {
  if (!isAdmin(request, env)) return json({ error: "Unauthorized" }, 401, cors);
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: "Bad request." }, 400, cors); }
  const imdbId = String(body.imdbId || "");
  const date = String(body.date || "");
  const page = pageOf(body.page);
  const noun = PAGES[page];
  if (!/^tt\d{5,10}$/.test(imdbId)) return json({ error: "Pick a " + noun + " from the list." }, 400, cors);
  const bad = checkWatched(date, body.rating);
  if (bad) return json({ error: bad }, 400, cors);
  const rating = toRating(body.rating);

  const movie = await lookupMovie(imdbId, noun, { poster: cleanPoster(body.poster) })
    .catch((e) => { if (pickedFound(imdbId, body.found)) return pickedFound(imdbId, body.found, cleanPoster(body.poster)); throw e; });
  if (!movie) return json({ error: "Couldn't find that " + noun + "." }, 404, cors);
  const item = { ...movie, id: imdbId + "-" + date, date, rating, createdAt: new Date().toISOString() };
  const review = cleanReview(body.review);
  if (review) item.review = review;
  const withWho = page === "movies" ? cleanWith(body.watchedWith) : "";
  if (withWho) item.watchedWith = withWho;
  const where = page === "movies" ? cleanWhere(body.where) : "";
  if (where) item.where = where;
  const watch = page === "movies" ? cleanWatch(body.watch) : "";
  if (watch) item.watch = watch;

  // Watching/playing something from the queue takes it out of the queue, and its suggestion comes along: who
  // suggested it and their note (kept private if they chose "just Nick"), on the card and in the Archive
  const queue = await getQueue(env, page);
  const was = queue.find((it) => it.imdbId === imdbId);
  if (was && was.suggestedBy) {
    item.suggestedBy = was.suggestedBy;
    if (was.comment) item.comment = was.comment;
    if (was.comment && was.commentPrivate) item.commentPrivate = true;
  }

  const items = (await getList(env, watchedKey(page))).filter((it) => it.id !== item.id);
  items.push(item);
  await saveWatched(env, page, items); // a 13th pushes the oldest out

  const kept = queue.filter((it) => it.imdbId !== imdbId);
  if (kept.length !== queue.length) await env.QUEUE.put(queueKey(page), JSON.stringify(kept));

  // "Get notified": the visitors who asked for this kind of post (fans.js; at most one every few hours, the rest held)
  const stars = rating ? "★".repeat(Math.floor(rating)) + (rating % 1 ? "½" : "") : "";
  const say = page === "movies" ? ["🎬 Nick watched " + item.title, "/movies/#recently-watched"] : ["🎮 Nick is playing " + item.title, "/games/#recently-played"];
  if (ctx) ctx.waitUntil(fansPost(env, page, { title: say[0], body: [stars, review].filter(Boolean).join(" · ").slice(0, 200) || "See it on NickMade", url: say[1], name: item.title }).catch(() => {}));

  return json({ item, removedFromQueue: kept.length !== queue.length }, 201, cors);
}

function toRating(r) {
  return r == null || r === 0 ? null : Number(r);
}

function checkWatched(date, r) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date))) return "Pick a date.";
  const rating = toRating(r);
  if (rating !== null && !(Number.isInteger(rating * 2) && rating >= 0.5 && rating <= 5)) return "Ratings go from half a star to 5 stars.";
  return null;
}

async function editWatched(request, url, env, cors) {
  if (!isAdmin(request, env)) return json({ error: "Unauthorized" }, 401, cors);
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: "Bad request." }, 400, cors); }
  const id = decodeURIComponent(url.pathname.split("/")[2] || "");
  const page = pageOf(url.searchParams.get("page"));
  const items = await getList(env, watchedKey(page));
  const item = items.find((it) => it.id === id);
  if (!item) return json({ error: "Couldn't find that one. Try reloading." }, 404, cors);
  const date = body.date == null ? item.date : String(body.date);
  const bad = checkWatched(date, body.rating);
  if (bad) return json({ error: bad }, 400, cors);

  item.rating = toRating(body.rating);
  item.date = date;
  if (body.review !== undefined) { // left out: unchanged; "" removes it
    const review = cleanReview(body.review);
    if (review) item.review = review; else delete item.review;
  }
  if (body.watchedWith !== undefined && page === "movies") { // the same: left out unchanged, "" removes it
    const withWho = cleanWith(body.watchedWith);
    if (withWho) item.watchedWith = withWho; else delete item.watchedWith;
  }
  if (body.where !== undefined && page === "movies") { // the same
    const where = cleanWhere(body.where);
    if (where) item.where = where; else delete item.where;
  }
  if (body.watch !== undefined && page === "movies") { // the same
    const watch = cleanWatch(body.watch);
    if (watch) item.watch = watch; else delete item.watch;
  }
  const poster = cleanPoster(body.poster); // a different poster picked in Edit (the same choices as adding it)
  if (poster) { item.image = poster.image; item.credit = poster.credit; }
  item.id = item.imdbId + "-" + date;
  // A new date could collide with another viewing of the same movie; keep the edited one
  const kept = items.filter((it) => it === item || it.id !== item.id);
  await env.QUEUE.put(watchedKey(page), JSON.stringify(kept));
  return json({ item }, 200, cors);
}

async function removeWatched(request, url, env, cors) {
  if (!isAdmin(request, env)) return json({ error: "Unauthorized" }, 401, cors);
  const id = decodeURIComponent(url.pathname.split("/")[2] || "");
  const page = pageOf(url.searchParams.get("page"));
  const items = await getList(env, watchedKey(page));
  const kept = items.filter((it) => it.id !== id);
  await env.QUEUE.put(watchedKey(page), JSON.stringify(kept));
  return json({ removed: items.length - kept.length }, 200, cors);
}

// ---------- Live sections on Movies/Games (owner only) ----------

async function readLists(env, page) {
  try { return JSON.parse((await env.QUEUE.get("lists:" + page)) || "{}"); } catch (e) { return {}; }
}

// hidden: list.js items Nick removed on the site, { <section key>: [titles] }. The Worker can't edit list.js, so the
// page hides these, and tools/pull_live.py deletes them from list.js (then clears them here once that's pushed).
// Section key: its live key, or "s:" + its title as a slug for sections without one (All Time Favorites).
async function readHidden(env, page) {
  try { return JSON.parse((await env.QUEUE.get("hidden:" + page)) || "{}"); } catch (e) { return {}; }
}

// lists: Nick's site-added picks per section, newest first; hidden: see readHidden
async function getLists(url, env, cors) {
  const page = url.searchParams.get("page") || "";
  if (!PAGES[page]) return json({ error: "Unknown page." }, 400, cors);
  const lists = await readLists(env, page);
  for (const k of Object.keys(lists)) lists[k] = lists[k].slice().sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
  return json({ lists, hidden: await readHidden(env, page) }, 200, cors);
}

// Nick removing a list.js item on the site (POST) or tools/pull_live.py clearing one that's gone from list.js (DELETE)
async function setHidden(request, env, cors) {
  if (!isAdmin(request, env)) return json({ error: "Unauthorized" }, 401, cors);
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: "Bad request." }, 400, cors); }
  const page = String(body.page || "");
  const key = String(body.list || "");
  const title = String(body.title || "").trim();
  if (!PAGES[page] || !/^[a-z0-9:-]{1,80}$/.test(key) || !title || title.length > 200) return json({ error: "Bad request." }, 400, cors);
  const hidden = await readHidden(env, page);
  const others = (hidden[key] || []).filter((t) => normalize(t) !== normalize(title));
  hidden[key] = request.method === "DELETE" ? others : others.concat(title);
  if (!hidden[key].length) delete hidden[key];
  await env.QUEUE.put("hidden:" + page, JSON.stringify(hidden));
  return json({ hidden: hidden[key] || [] }, 200, cors);
}

async function addToList(request, env, cors) {
  if (!isAdmin(request, env)) return json({ error: "Unauthorized" }, 401, cors);
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: "Bad request." }, 400, cors); }
  const page = String(body.page || "");
  const key = String(body.list || "");
  const imdbId = String(body.imdbId || "");
  if (!PAGES[page] || !/^[a-z0-9-]{1,40}$/.test(key)) return json({ error: "Unknown section." }, 400, cors);
  if (!/^tt\d{5,10}$/.test(imdbId)) return json({ error: "Pick one from the list." }, 400, cors);

  const lists = await readLists(env, page);
  if ((lists[key] || []).some((it) => it.imdbId === imdbId)) return json({ error: "That one's already in this section." }, 409, cors);
  const found = await lookupMovie(imdbId, PAGES[page], { poster: cleanPoster(body.poster) });
  if (!found) return json({ error: "Couldn't find that one." }, 404, cors);
  const item = { ...found, createdAt: new Date().toISOString() };

  const latest = await readLists(env, page); // re-read after the slow poster lookup
  latest[key] = [item].concat((latest[key] || []).filter((it) => it.imdbId !== imdbId)); // newest first
  await env.QUEUE.put("lists:" + page, JSON.stringify(latest));
  // adding something Nick had removed from list.js brings it back
  const hidden = await readHidden(env, page);
  if ((hidden[key] || []).some((t) => normalize(t) === normalize(item.title))) {
    hidden[key] = hidden[key].filter((t) => normalize(t) !== normalize(item.title));
    if (!hidden[key].length) delete hidden[key];
    await env.QUEUE.put("hidden:" + page, JSON.stringify(hidden));
  }
  return json({ item }, 201, cors);
}

async function removeFromList(request, url, env, cors) {
  if (!isAdmin(request, env)) return json({ error: "Unauthorized" }, 401, cors);
  const [, , page, key, id] = url.pathname.split("/").map(decodeURIComponent);
  if (!PAGES[page]) return json({ error: "Unknown page." }, 400, cors);
  const lists = await readLists(env, page);
  const before = (lists[key] || []).length;
  lists[key] = (lists[key] || []).filter((it) => it.imdbId !== id);
  if (!lists[key].length) delete lists[key];
  await env.QUEUE.put("lists:" + page, JSON.stringify(lists));
  return json({ removed: before - (lists[key] || []).length }, 200, cors);
}

// ---------- Xbox (OpenXBL), owner only ----------

class XblError extends Error {}

async function xbl(env, path, body) {
  if (!env.OPENXBL_API_KEY) throw new XblError("OPENXBL_API_KEY isn't set on the Worker.");
  const res = await fetch("https://xbl.io/api/v2" + path, {
    method: body ? "POST" : "GET",
    headers: { "X-Authorization": env.OPENXBL_API_KEY, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 429) throw new XblError("Xbox lookup limit reached for this hour. Try again later.");
  if (res.status === 401 || res.status === 403) throw new XblError("OpenXBL rejected the API key.");
  if (!res.ok) throw new XblError("Xbox Live didn't answer (" + res.status + "). Try again in a bit.");
  const data = await res.json();
  return data.content || data;
}

function cleanTitle(name) {
  return String(name || "").replace(/[™®©]/g, "").replace(/\s+/g, " ").trim();
}

// Your latest Xbox games: title history (newest first) plus MinutesPlayed for each, in 2 OpenXBL requests
async function recentXboxGames(env) {
  const cached = await env.QUEUE.get("xbox:recent", "json");
  if (cached) return cached;
  const history = await xbl(env, "/titles");
  const games = (history.titles || [])
    .filter((t) => t.type === "Game" && t.titleHistory && t.titleHistory.lastTimePlayed)
    .slice(0, XBOX_RECENT)
    .map((t) => ({
      titleId: String(t.titleId),
      name: cleanTitle(t.name),
      lastPlayed: t.titleHistory.lastTimePlayed,
      percent: t.achievement ? t.achievement.progressPercentage : null,
      gamerscore: t.achievement ? t.achievement.currentGamerscore : null,
      totalGamerscore: t.achievement ? t.achievement.totalGamerscore : null,
      image: t.displayImage ? t.displayImage.replace(/^http:/, "https:") : null,
      minutes: null,
    }));
  if (games.length) {
    try {
      const stats = await xbl(env, "/player/stats", {
        xuids: [String(history.xuid)],
        stats: games.map((g) => ({ name: "MinutesPlayed", titleId: g.titleId })),
      });
      const minutes = {};
      for (const list of stats.statlistscollection || []) {
        for (const st of list.stats || []) if (st.value != null) minutes[String(st.titleid)] = parseInt(st.value, 10);
      }
      games.forEach((g) => { if (minutes[g.titleId] >= 0) g.minutes = minutes[g.titleId]; });
    } catch (e) { /* playtime is a nice-to-have */ }
  }
  await env.QUEUE.put("xbox:recent", JSON.stringify(games), { expirationTtl: 600 });
  return games;
}

async function xboxRecent(request, env, cors) {
  if (!isAdmin(request, env)) return json({ error: "Unauthorized" }, 401, cors);
  try {
    return json({ games: await recentXboxGames(env) }, 200, cors);
  } catch (e) {
    if (e instanceof XblError) return json({ error: e.message }, 502, cors);
    throw e;
  }
}

// A plausible release date: the store uses placeholders like 9998-12-30 for some titles
function realDate(iso) {
  const d = String(iso || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const year = parseInt(d.slice(0, 4), 10);
  return year >= 1970 && year <= new Date().getFullYear() + 1 ? d : null;
}

// The Xbox store's portrait "Poster" art (2:3) and release date ("YYYY-MM-DD", or "YYYY" from the IMDb fallback)
async function xboxStoreInfo(env, titleId, name) {
  let image = null;
  let released = null;
  try {
    const data = await xbl(env, "/marketplace/title/" + titleId);
    const product = (data.Products || [])[0];
    if (product) {
      const images = ((product.LocalizedProperties || [])[0] || {}).Images || [];
      const pick = images.find((i) => i.ImagePurpose === "Poster") || images.find((i) => i.ImagePurpose === "BoxArt");
      image = pick ? "https:" + pick.Uri.replace(/^https?:/, "") : null;
      released = realDate(((product.MarketProperties || [])[0] || {}).OriginalReleaseDate);
      if (!released) {
        // Fallback 1, same response: pre-order release dates (early access editions come first, so take the latest)
        const dates = [...JSON.stringify(product.DisplaySkuAvailabilities || []).matchAll(/"PreOrderReleaseDate":"([^"]+)"/g)]
          .map((m) => realDate(m[1])).filter(Boolean).sort();
        released = dates.length ? dates[dates.length - 1] : null;
      }
    }
  } catch (e) { /* poster and date are best-effort */ }
  if (!released && name) released = await imdbGameYear(name); // fallback 2: IMDb (no OpenXBL request used)
  return { image, released };
}

// Release year of a video game on IMDb with exactly this title, as "YYYY"
async function imdbGameYear(name) {
  try {
    const data = await imdbSuggestions(name);
    const hit = (data.d || []).find((r) => GAME_TYPES.has(r.qid) && normalize(r.l) === normalize(name) && r.y);
    return hit ? String(hit.y) : null;
  } catch (e) {
    return null;
  }
}

async function xboxImport(request, env, cors, ctx) {
  if (!isAdmin(request, env)) return json({ error: "Unauthorized" }, 401, cors);
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: "Bad request." }, 400, cors); }
  const picks = (body.games || []).filter((g) => /^\d{1,12}$/.test(String(g.titleId)) && /^\d{4}-\d{2}-\d{2}$/.test(String(g.date))).slice(0, 30);
  if (!picks.length) return json({ error: "Pick at least one game." }, 400, cors);

  let recent;
  try { recent = await recentXboxGames(env); } catch (e) {
    if (e instanceof XblError) return json({ error: e.message }, 502, cors);
    throw e;
  }
  const items = await getList(env, watchedKey("games"));
  let added = 0;
  let updated = 0;
  const importedTitles = [];
  for (const pick of picks) {
    const g = recent.find((r) => r.titleId === String(pick.titleId));
    if (!g) continue;
    const xbox = { titleId: g.titleId, minutes: g.minutes, percent: g.percent, gamerscore: g.gamerscore, totalGamerscore: g.totalGamerscore, lastPlayed: g.lastPlayed };
    const existing = items.find((it) => it.xbox && it.xbox.titleId === g.titleId);
    if (existing) {
      existing.xbox = xbox; // refresh the stats and move it to the latest play date; keep poster and rating
      existing.date = pick.date;
      existing.id = existing.imdbId + "-" + pick.date;
      if (!existing.released) { // added before release dates were kept
        const store = await xboxStoreInfo(env, g.titleId, g.name);
        existing.released = store.released;
        existing.year = store.released ? parseInt(store.released.slice(0, 4), 10) : existing.year;
      }
      updated++;
      continue;
    }
    const store = await xboxStoreInfo(env, g.titleId, g.name);
    const art = await findPosterSpyArt(g.name); // fan art first, else the store's poster
    items.push({
      imdbId: "xbl" + g.titleId,
      title: g.name,
      year: store.released ? parseInt(store.released.slice(0, 4), 10) : null,
      released: store.released,
      image: art ? art.image : store.image || g.image,
      credit: art ? { artist: art.artist, url: art.url } : { label: "Official poster", artist: "" },
      id: "xbl" + g.titleId + "-" + pick.date,
      date: pick.date,
      rating: null,
      xbox,
      createdAt: new Date().toISOString(),
    });
    importedTitles.push(g.name);
    added++;
    // a new game on Recently Played: the visitors who asked for games (fans.js caps it)
    if (ctx) ctx.waitUntil(fansPost(env, "games", { title: "🎮 Nick is playing " + g.name, body: "On Xbox · see it on NickMade", url: "/games/#recently-played", name: g.name }).catch(() => {}));
  }
  await saveWatched(env, "games", items); // newest 8 by last played; older ones to the archive

  // Playing something from the queue takes it out of the queue. Matched by exact title (ignoring only case and symbols
  // like ™, so "Gears of War" never removes "Gears of War: E-Day"), since queue games come from IMDb, not Xbox
  const queue = await getQueue(env, "games");
  const kept = queue.filter((it) => !importedTitles.some((t) => normalize(t) === normalize(it.title)));
  if (kept.length !== queue.length) await env.QUEUE.put(queueKey("games"), JSON.stringify(kept));

  return json({ added, updated }, 200, cors);
}

// ---------- Refresh of Games' Recently Played every 4 hours (owner's Xbox data) ----------

function hourIn(tz, date) {
  return parseInt(new Intl.DateTimeFormat("en-US", { timeZone: tz || "America/Chicago", hour: "numeric", hourCycle: "h23" }).format(date), 10);
}

// "YYYY-MM-DD" for an ISO timestamp, in TIMEZONE (so a 11pm session counts for that evening's date)
function dateIn(tz, iso) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz || "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

// For every game already in Recently Played, pull its latest played date, achievements, and playtime
// from Xbox (2 OpenXBL requests total, however many games). Games logged by hand get linked to Xbox
// the first time their title exactly matches one in the Xbox history. Ratings and posters are kept.
async function syncRecentlyPlayed(env) {
  const key = watchedKey("games");
  const items = await getList(env, key);
  if (!items.length) return { checked: 0, updated: 0 };

  const history = await xbl(env, "/titles");
  const titles = (history.titles || []).filter((t) => t.type === "Game");
  const byId = new Map(titles.map((t) => [String(t.titleId), t]));
  const byName = new Map(titles.map((t) => [normalize(cleanTitle(t.name)), t]));
  const matched = [];
  for (const it of items) {
    const t = it.xbox ? byId.get(it.xbox.titleId) : byName.get(normalize(it.title));
    if (t && t.titleHistory && t.titleHistory.lastTimePlayed) matched.push([it, t]);
  }
  if (!matched.length) return { checked: items.length, updated: 0 };

  const minutes = {};
  try {
    const stats = await xbl(env, "/player/stats", {
      xuids: [String(history.xuid)],
      stats: matched.map(([, t]) => ({ name: "MinutesPlayed", titleId: String(t.titleId) })),
    });
    for (const list of stats.statlistscollection || []) {
      for (const st of list.stats || []) if (st.value != null) minutes[String(st.titleid)] = parseInt(st.value, 10);
    }
  } catch (e) { /* keep the last known playtime */ }

  let updated = 0;
  for (const [it, t] of matched) {
    const id = String(t.titleId);
    const a = t.achievement || {};
    const xbox = {
      titleId: id,
      minutes: minutes[id] >= 0 ? minutes[id] : it.xbox ? it.xbox.minutes : null,
      percent: a.progressPercentage != null ? a.progressPercentage : null,
      gamerscore: a.currentGamerscore != null ? a.currentGamerscore : null,
      totalGamerscore: a.totalGamerscore != null ? a.totalGamerscore : null,
      lastPlayed: t.titleHistory.lastTimePlayed,
    };
    const date = dateIn(env.TIMEZONE, xbox.lastPlayed);
    if (JSON.stringify(xbox) === JSON.stringify(it.xbox) && date === it.date) continue;
    it.xbox = xbox;
    it.date = date;
    it.id = it.imdbId + "-" + date;
    updated++;
  }
  // Two entries can't share an id (same game and date); keep the first
  const seen = new Set();
  const kept = items.filter((it) => (seen.has(it.id) ? false : seen.add(it.id)));
  if (updated || kept.length !== items.length) await env.QUEUE.put(key, JSON.stringify(kept));
  const result = { checked: items.length, linked: matched.length, updated, at: new Date().toISOString() };
  await env.QUEUE.put("xbox:lastSync", JSON.stringify(result));
  return result;
}

// ---------- Gamerscore banner (Games page) ----------

// Nick's total gamerscore (1 OpenXBL request), checked every 4 hours by the cron and by owner-mode Refresh: the
// banner's total is always the latest. The gains ("+75G in the last 24h", 7 days, 30 days) are whole days and only
// change once a day: the first check of each day (the midnight cron) saves that night's snapshot {date, total}, and
// each gain is the difference between nights. Later checks that day never touch the snapshots.
async function twice(env, step, run) {
  for (let i = 0; i < 2; i++) {
    try { return await run(); } catch (e) {
      console.log(step + " failed (try " + (i + 1) + "):", e.message);
      await env.QUEUE.put("xbox:lastError", JSON.stringify({ step, message: String(e.message || e), at: new Date().toISOString() }), { expirationTtl: 30 * 86400 });
      if (i === 0) await new Promise((r) => setTimeout(r, 60000));
    }
  }
}

async function recordGamerscore(env) {
  const account = await xbl(env, "/account");
  const settings = ((account.profileUsers || [])[0] || {}).settings || [];
  const total = parseInt((settings.find((s) => s.id === "Gamerscore") || {}).value, 10);
  if (!(total >= 0)) throw new XblError("Xbox didn't send a gamerscore.");
  const saved = (await env.QUEUE.get(GAMERSCORE_KEY, "json")) || { history: [] };
  const date = dateIn(env.TIMEZONE, new Date().toISOString());
  let history = nights(env, saved.history);
  let backfilled = !!saved.backfilled;
  if (!backfilled) {
    try {
      history = mergeNights(await backfillNights(env, total, date), history);
      backfilled = true;
    } catch (e) { console.log("gamerscore backfill failed, will retry:", e.message); }
  }
  if (!history.some((h) => h.date === date)) history = history.concat({ date, total });
  const out = { total, at: new Date().toISOString(), backfilled, history: history.slice(-GAMERSCORE_NIGHTS) };
  await env.QUEUE.put(GAMERSCORE_KEY, JSON.stringify(out));
  return out;
}

// "YYYY-MM-DD" n days before (or after, negative) a "YYYY-MM-DD" date
function shiftDate(date, n) {
  return new Date(Date.parse(date + "T12:00:00Z") - n * 86400000).toISOString().slice(0, 10);
}

// One time (the first check after 1.3 deploys): rebuild the last GAMERSCORE_BACKFILL nights from achievement unlock
// times, so the 7- and 30-day gains work right away instead of after a month of snapshots. A night's total = today's
// total minus everything unlocked on or after that date. Costs 1 + one request per game played in that time (~20).
async function backfillNights(env, total, today) {
  const first = shiftDate(today, GAMERSCORE_BACKFILL);
  const history = await xbl(env, "/titles");
  const titles = (history.titles || []).filter((t) => t.titleHistory && t.titleHistory.lastTimePlayed &&
    dateIn(env.TIMEZONE, t.titleHistory.lastTimePlayed) >= first);
  const byDay = {};
  const lists = await Promise.all(titles.map((t) => xbl(env, "/achievements/player/" + history.xuid + "/" + t.titleId)));
  for (const a of lists) {
    for (const x of a.achievements || []) {
      if (x.progressState !== "Achieved" || !x.progression || !x.progression.timeUnlocked) continue;
      const day = dateIn(env.TIMEZONE, x.progression.timeUnlocked);
      const gs = parseInt(((x.rewards || []).find((r) => r.type === "Gamerscore") || {}).value, 10) || 0;
      if (day >= first && gs) byDay[day] = (byDay[day] || 0) + gs;
    }
  }
  const out = [];
  let after = 0; // gamerscore unlocked on or after the date being filled, walking back from today
  for (let d = today; d >= first; d = shiftDate(d, 1)) {
    after += byDay[d] || 0;
    out.unshift({ date: d, total: total - after });
  }
  return out;
}

// Real nightly snapshots win over rebuilt ones for the same date
function mergeNights(rebuilt, real) {
  const byDate = new Map(rebuilt.map((h) => [h.date, h]));
  for (const h of real) byDate.set(h.date, h);
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

// Nightly snapshots {date, total}, one per day (the first; a few local test ones were {at, total})
function nights(env, history) {
  const seen = new Set();
  return history.map((h) => (h.date ? h : { date: dateIn(env.TIMEZONE, h.at), total: h.total }))
    .filter((h) => (seen.has(h.date) ? false : seen.add(h.date)));
}

// gained = the last night's snapshot minus the night before's: the gain over one full day, the same all day.
// gained7 / gained30: minus the night 7 / 30 days before. Each is null when that night is missing (a missed night,
// or not enough history), which hides it on the banner.
function gamerscoreView(env, saved) {
  const h = nights(env, saved.history);
  const last = h[h.length - 1];
  const since = (n) => {
    const then = last && h.find((x) => x.date === shiftDate(last.date, n));
    return then ? last.total - then.total : null;
  };
  return { total: saved.total, gained: since(1), gained7: since(7), gained30: since(30), at: saved.at };
}

async function gamerscore(env, cors) {
  let saved = await env.QUEUE.get(GAMERSCORE_KEY, "json");
  if (!saved) { // first visit before the first snapshot
    try { saved = await recordGamerscore(env); } catch (e) {
      if (e instanceof XblError) return json({ error: e.message }, 502, cors);
      throw e;
    }
  }
  return json(gamerscoreView(env, saved), 200, cors);
}

// ---------- PlayStation trophies banner (psn.js does the work) ----------

const NIGHT_HELPERS = { dateIn, shiftDate, nights, mergeNights };

async function trophies(env, cors) {
  if (!env.PSN_NPSSO) return json({ error: "PlayStation isn't connected." }, 404, cors);
  let saved = await env.QUEUE.get(TROPHIES_KEY, "json");
  if (!saved) { // first visit before the first check
    try { saved = await recordTrophies(env, NIGHT_HELPERS); } catch (e) {
      if (e instanceof PsnError) return json({ error: e.message }, 502, cors);
      throw e;
    }
  }
  return json(trophiesView(env, saved, NIGHT_HELPERS), 200, cors);
}

// the Steam banner: hidden (503) until the first count of every game is done
async function steamAchievements(env, cors) {
  if (!env.STEAM_API_KEY) return json({ error: "Steam isn't connected." }, 404, cors);
  const saved = await env.QUEUE.get(STEAM_KEY, "json");
  if (!saved || saved.counting) return json({ error: "Still counting Steam achievements." }, 503, cors);
  return json(steamView(env, saved, NIGHT_HELPERS), 200, cors);
}

// ---------- Spotify: top song of a public playlist ----------

// Spotify's embed page carries the playlist's track list in its __NEXT_DATA__ JSON, so no API key or
// login is needed. That JSON isn't a documented API: if it changes, this returns 502 and the page falls
// back to the playlist's name. Cached for an hour.
async function spotifyTop(url, cors) {
  const id = url.searchParams.get("playlist") || "";
  if (!/^[A-Za-z0-9]{10,40}$/.test(id)) return json({ error: "Bad playlist id." }, 400, cors);
  const res = await fetch("https://open.spotify.com/embed/playlist/" + id, {
    headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36" },
    cf: { cacheTtl: 3600, cacheEverything: true },
  });
  if (!res.ok) return json({ error: "Spotify didn't answer." }, 502, cors);
  const html = await res.text();
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  let entity;
  try { entity = JSON.parse(m[1]).props.pageProps.state.data.entity; } catch (e) { entity = null; }
  const first = entity && (entity.trackList || [])[0];
  if (!first) return json({ error: "Couldn't read that playlist." }, 502, cors);
  const trackId = String(first.uri || "").split(":").pop();
  return new Response(JSON.stringify({
    playlist: entity.name || null,
    title: first.title,
    artist: first.subtitle || null,
    url: trackId ? "https://open.spotify.com/track/" + trackId : null,
  }), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600", ...cors } });
}

// ---------- Spotify: now playing / last played (owner's account) ----------
//
// One-time setup: a Spotify developer app (SPOTIFY_CLIENT_ID in wrangler.toml, SPOTIFY_CLIENT_SECRET as a
// secret) with this Worker's /spotify/callback as a redirect URI, then tools/spotify_connect.py to sign in.
// Scopes: currently playing and recently played (read-only), plus reading and editing private playlists for
// Music's community playlist (music.js), and public playlists (what Spotify needs to remove a playlist from the
// library, for the owner's own playlist cleanup). Adding a scope means running tools/spotify_connect.py again.

const SPOTIFY_SCOPES = "user-read-currently-playing user-read-recently-played playlist-modify-public " + MUSIC_SCOPES;

// Must match a redirect URI in the Spotify app exactly. Set per environment (wrangler dev reports the live
// hostname in request.url, so it can't be worked out from the request locally).
function spotifyRedirect(url, env) {
  return env.SPOTIFY_REDIRECT || url.origin + "/spotify/callback";
}

async function spotifyToken(env, params) {
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: "Basic " + btoa(env.SPOTIFY_CLIENT_ID + ":" + env.SPOTIFY_CLIENT_SECRET),
    },
    body: new URLSearchParams(params),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error_description || data.error || "Spotify token request failed");
  return data;
}

async function spotifyAuthUrl(request, url, env, cors) {
  if (!isAdmin(request, env)) return json({ error: "Unauthorized" }, 401, cors);
  if (!env.SPOTIFY_CLIENT_ID || !env.SPOTIFY_CLIENT_SECRET) return json({ error: "Set SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET on the Worker first." }, 500, cors);
  const state = crypto.randomUUID();
  await env.QUEUE.put("spotify:state:" + state, "1", { expirationTtl: 600 });
  const auth = "https://accounts.spotify.com/authorize?" + new URLSearchParams({
    client_id: env.SPOTIFY_CLIENT_ID,
    response_type: "code",
    redirect_uri: spotifyRedirect(url, env),
    scope: SPOTIFY_SCOPES,
    state,
  });
  return json({ url: auth, redirect: spotifyRedirect(url, env) }, 200, cors);
}

function page(title, message) {
  return new Response('<!doctype html><meta charset="utf-8"><title>' + title + '</title>' +
    '<body style="background:#000;color:#ecebe7;font:17px system-ui;display:grid;place-items:center;min-height:90vh;text-align:center">' +
    '<div><h1 style="font-size:1.4rem">' + title + "</h1><p style=\"color:#8a8882\">" + message + "</p></div>", {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

async function spotifyCallback(url, env) {
  const state = url.searchParams.get("state") || "";
  if (!state || !(await env.QUEUE.get("spotify:state:" + state))) return page("Link expired", "Run tools/spotify_connect.py again.");
  await env.QUEUE.delete("spotify:state:" + state);
  if (url.searchParams.get("error")) return page("Not connected", "Spotify said: " + url.searchParams.get("error"));
  try {
    const t = await spotifyToken(env, { grant_type: "authorization_code", code: url.searchParams.get("code") || "", redirect_uri: spotifyRedirect(url, env) });
    await env.QUEUE.put("spotify:refresh", t.refresh_token);
    await env.QUEUE.put("spotify:access", t.access_token, { expirationTtl: Math.max(60, (t.expires_in || 3600) - 120) });
    await env.QUEUE.put("spotify:scope", t.scope || "");
    await env.QUEUE.delete("spotify:now");
  } catch (e) {
    return page("Not connected", String(e.message));
  }
  return page("Spotify connected", "The home page will show what you're listening to. You can close this tab.");
}

async function spotifyAccess(env) {
  const cached = await env.QUEUE.get("spotify:access");
  if (cached) return cached;
  const refresh = await env.QUEUE.get("spotify:refresh");
  if (!refresh) return null;
  const t = await spotifyToken(env, { grant_type: "refresh_token", refresh_token: refresh });
  if (t.refresh_token) await env.QUEUE.put("spotify:refresh", t.refresh_token);
  await env.QUEUE.put("spotify:access", t.access_token, { expirationTtl: Math.max(60, (t.expires_in || 3600) - 120) });
  return t.access_token;
}

function trackInfo(track) {
  const images = (track.album && track.album.images) || [];
  // Spotify lists album art largest first (640, 300, 64); take the ~300px one for cards
  const art = images.find((i) => i.width && i.width <= 320) || images[images.length - 1] || images[0];
  return {
    title: track.name,
    artist: (track.artists || []).map((a) => a.name).join(", ") || null,
    album: track.album ? track.album.name : null,
    image: art ? art.url : null,
    url: track.external_urls ? track.external_urls.spotify : null,
    durationMs: track.duration_ms || null,
  };
}

// Now playing if something is, else the last played song. Cached a minute so visitors don't each ask Spotify,
// but not past the end of the song that's playing. progressMs + fetchedAt let the page run the progress bar.
async function spotifyNow(env, cors) {
  const cached = await env.QUEUE.get("spotify:now", "json");
  const songOver = cached && cached.nowPlaying && cached.durationMs &&
    Date.now() - Date.parse(cached.fetchedAt) > cached.durationMs - (cached.progressMs || 0);
  if (cached && !songOver) return json(cached, 200, cors);
  let out = null;
  try {
    const token = await spotifyAccess(env);
    if (!token) return json({ error: "Spotify isn't connected." }, 404, cors);
    const auth = { headers: { Authorization: "Bearer " + token } };
    const cur = await fetch("https://api.spotify.com/v1/me/player/currently-playing", auth);
    if (cur.status === 200) {
      const d = await cur.json();
      if (d.is_playing && d.item && d.currently_playing_type === "track") {
        out = { ...trackInfo(d.item), nowPlaying: true, playedAt: new Date().toISOString(), progressMs: d.progress_ms || 0 };
      }
    }
    if (!out) {
      const rec = await fetch("https://api.spotify.com/v1/me/player/recently-played?limit=1", auth);
      if (rec.ok) {
        const item = ((await rec.json()).items || [])[0];
        if (item) out = { ...trackInfo(item.track), nowPlaying: false, playedAt: item.played_at };
      }
    }
  } catch (e) {
    return json({ error: "Spotify didn't answer." }, 502, cors);
  }
  if (!out) return json({ error: "Nothing played yet." }, 404, cors);
  out.fetchedAt = new Date().toISOString();
  await env.QUEUE.put("spotify:now", JSON.stringify(out), { expirationTtl: 60 });
  return json(out, 200, cors);
}

// Up to 10 songs, newest first: what's playing now (live: true) and then recently played. Cached a minute.
async function spotifyRecent(env, cors) {
  const cached = await env.QUEUE.get("spotify:recent", "json");
  if (cached) return json(cached, 200, cors);
  const items = [];
  try {
    const token = await spotifyAccess(env);
    if (!token) return json({ error: "Spotify isn't connected." }, 404, cors);
    const auth = { headers: { Authorization: "Bearer " + token } };
    const cur = await fetch("https://api.spotify.com/v1/me/player/currently-playing", auth);
    if (cur.status === 200) {
      const d = await cur.json();
      if (d.is_playing && d.item && d.currently_playing_type === "track") items.push({ ...trackInfo(d.item), live: true, playedAt: new Date().toISOString() });
    }
    const rec = await fetch("https://api.spotify.com/v1/me/player/recently-played?limit=10", auth);
    if (rec.ok) {
      for (const it of (await rec.json()).items || []) {
        if (items.length >= 10) break;
        items.push({ ...trackInfo(it.track), live: false, playedAt: it.played_at });
      }
    }
  } catch (e) {
    return json({ error: "Spotify didn't answer." }, 502, cors);
  }
  const out = { items, fetchedAt: new Date().toISOString() };
  await env.QUEUE.put("spotify:recent", JSON.stringify(out), { expirationTtl: 60 });
  return json(out, 200, cors);
}
