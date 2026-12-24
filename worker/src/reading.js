// Books Nick is reading and has read (Nick, 2026-12-24: "track when I start and when I finish a book"). Marked on a
// book's card on the Library's Books page (owner mode): Start reading, Finished (stars and a short review, both
// optional), Stopped. A reread is another read of the same book. A book that isn't on his shelf (borrowed, Kindle, an
// audiobook) can be read too: it's kept here with its title, author and cover, not added to the collection.
// The days are private: visitors see what he's reading now and what he's read, with his stars and review, never when.
// The owner app reads the same KV key for the Journal, its printed month, the Daily digest (nickmade-owner).
//
//   GET    /reading                  { now: [read], read: [read] }; dates (started, finished, stopped) only in owner mode
//   POST   /reading         (admin)  { book } a book on the shelf, or { ref, title, creator, cover, pages } one that isn't;
//                                    started? (YYYY-MM-DD, today if left out) -> { read }
//   PATCH  /reading/:id     (admin)  { started?, finished?, stopped?, rating?, review? } (finished / stopped: a day, or null
//                                    to take it back) -> { read }
//   DELETE /reading/:id     (admin)
//   read = { id, book (its collection id, or ""), ref, title, creator, cover, pages, started, finished, stopped, rating, review }
//
// Storage: KV (QUEUE) "reading" = [read], newest started first.
const KEY = "reading", MAX = 3000, REVIEW_MAX = 280;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const clean = (s, n) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, n);
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
const isDay = (s) => DAY.test(s || "") && !isNaN(Date.parse(s)) && s <= today();
async function all(env) { try { return JSON.parse((await env.QUEUE.get(KEY)) || "[]"); } catch (e) { return []; } }
async function save(env, list) {
  list.sort((a, b) => (b.started || "").localeCompare(a.started || "") || (b.id < a.id ? -1 : 1));
  await env.QUEUE.put(KEY, JSON.stringify(list.slice(0, MAX)));
}
function rating(v) { if (v == null || v === "") return null; const r = Math.round(+v * 2) / 2; return r >= 0.5 && r <= 5 ? r : undefined; }
function out(r, owner) {
  const o = { id: r.id, book: r.book || "", title: r.title, creator: r.creator || "", cover: r.cover || "", pages: r.pages || null, rating: r.rating || null, review: r.review || "", done: !!r.finished, stopped: !!r.stopped };
  if (owner) Object.assign(o, { ref: r.ref || "", started: r.started, finished: r.finished || null, stoppedOn: r.stopped || null });
  return o;
}
const reading = (r) => !r.finished && !r.stopped;

export async function readingRoute(request, url, env, cors, h) {
  const owner = h.isAdmin(request, env), m = /^\/reading(?:\/([a-z0-9]{8,20}))?$/.exec(url.pathname);
  if (!m) return h.json({ error: "Not found" }, 404, cors);
  if (request.method === "GET" && !m[1]) {
    const l = await all(env);
    const read = l.filter((r) => r.finished).sort((a, b) => b.finished.localeCompare(a.finished));
    return h.json({ now: l.filter(reading).map((r) => out(r, owner)), read: read.map((r) => out(r, owner)), ...(owner ? { stopped: l.filter((r) => r.stopped && !r.finished).map((r) => out(r, true)) } : {}) }, 200, { ...cors, "Cache-Control": "no-store" });
  }
  if (!owner) return h.json({ error: "Unauthorized" }, 401, cors);
  let b = {};
  if (request.method !== "DELETE") { try { b = await request.json(); } catch (e) { return h.json({ error: "Bad request." }, 400, cors); } }
  const list = await all(env);
  if (request.method === "POST" && !m[1]) {
    const started = b.started == null ? today() : String(b.started);
    if (!isDay(started)) return h.json({ error: "Pick a day up to today." }, 400, cors);
    let r;
    if (b.book) {
      const shelf = JSON.parse((await env.QUEUE.get("collection:books")) || "[]"), it = shelf.find((x) => x.id === String(b.book));
      if (!it) return h.json({ error: "That book isn't on the shelf." }, 404, cors);
      if (list.some((x) => x.book === it.id && reading(x))) return h.json({ error: "You're already reading that one." }, 409, cors);
      r = { book: it.id, title: it.title, creator: String(it.creator || "").split(",")[0].trim(), cover: it.thumb || it.cover || "", pages: +it.pages || null };
    } else {
      const title = clean(b.title, 200);
      if (!title) return h.json({ error: "Which book?" }, 400, cors);
      const ref = clean(b.ref, 40), cover = /^https:\/\/covers\.openlibrary\.org\/b\/id\/\d+-[SML]\.jpg$/.test(b.cover || "") ? b.cover.replace(/-[SM]\.jpg$/, "-L.jpg") : "";
      if (list.some((x) => !x.book && reading(x) && (ref ? x.ref === ref : x.title.toLowerCase() === title.toLowerCase()))) return h.json({ error: "You're already reading that one." }, 409, cors);
      r = { book: "", ref, title, creator: clean(b.creator, 120).split(",")[0].trim(), cover, pages: Math.round(+b.pages) > 0 && +b.pages < 20000 ? Math.round(+b.pages) : null };
    }
    r.id = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    r.started = started;
    list.push(r);
    await save(env, list);
    return h.json({ read: out(r, true) }, 201, cors);
  }
  const r = list.find((x) => x.id === m[1]);
  if (!r) return h.json({ error: "That one's gone. Reload the page." }, 404, cors);
  if (request.method === "DELETE") { await save(env, list.filter((x) => x !== r)); return h.json({ ok: true }, 200, cors); }
  if (request.method !== "PATCH") return h.json({ error: "Not allowed." }, 405, cors);
  const next = { ...r };
  if ("started" in b) { if (!isDay(b.started)) return h.json({ error: "Pick a day up to today." }, 400, cors); next.started = b.started; }
  for (const k of ["finished", "stopped"]) if (k in b) {
    if (b[k] === null) delete next[k];
    else { const d = b[k] === true ? today() : String(b[k]); if (!isDay(d)) return h.json({ error: "Pick a day up to today." }, 400, cors); next[k] = d; }
  }
  if (next.finished) delete next.stopped; // (finished after all)
  if ((next.finished && next.finished < next.started) || (next.stopped && next.stopped < next.started)) return h.json({ error: "That's before you started it (" + next.started + ")." }, 400, cors);
  if ("rating" in b) { const v = rating(b.rating); if (v === undefined) return h.json({ error: "Stars go from half a star to 5." }, 400, cors); if (v) next.rating = v; else delete next.rating; }
  if ("review" in b) { const v = clean(b.review, REVIEW_MAX); if (v) next.review = v; else delete next.review; }
  Object.assign(r, next);
  for (const k of Object.keys(r)) if (next[k] === undefined) delete r[k];
  await save(env, list);
  return h.json({ read: out(r, true) }, 200, cors);
}
