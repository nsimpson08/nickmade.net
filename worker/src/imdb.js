// IMDb's title suggestions (the search behind Log a movie, the queue, the Library's add dialog, and each title's
// lookup), with fallbacks. (Nick, 2026-12-05: "log a movie isn't finding imdb movies in the dropdown anymore": IMDb
// answered Cloudflare's shared addresses "Too many requests" for some searches, the page got a 500 and showed nothing.)
// Tried in turn until one answers with results:
//   v3.sg.media-imdb.com/suggestion/x/<q>.json   the usual one
//   v2.sg.media-imdb.com/suggestion/i/<q>.json   the same answer from another host
//   sg.media-imdb.com/suggests/<a>/<q>.json      the older one, JSONP ("imdb$q({...})"), its images as [url, w, h]
// Only good answers are cached (an hour); a refusal is never kept. -> { d: [...] } in the v3 shape, or throws.
export async function imdbSuggestions(q) {
  q = String(q || "").toLowerCase().trim().slice(0, 60);
  if (!q) return { d: [] };
  const enc = encodeURIComponent(q), slug = q.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const tries = [
    "https://v3.sg.media-imdb.com/suggestion/x/" + enc + ".json",
    "https://v2.sg.media-imdb.com/suggestion/i/" + enc + ".json",
  ];
  if (slug) tries.push("https://sg.media-imdb.com/suggests/" + slug[0] + "/" + slug + ".json");
  let last = "no answer";
  for (const u of tries) {
    try {
      const res = await fetch(u, { cf: { cacheTtlByStatus: { "200-299": 3600, "300-599": 0 }, cacheEverything: true }, signal: AbortSignal.timeout(6000) });
      const text = await res.text();
      if (!res.ok) { last = res.status + " " + text.slice(0, 40); continue; }
      const body = text.trim().startsWith("{") ? text : (/^[^(]*\(([\s\S]*)\)\s*;?\s*$/.exec(text) || [])[1];
      if (!body) { last = "not JSON: " + text.slice(0, 40); continue; }
      const data = JSON.parse(body);
      for (const r of data.d || []) if (Array.isArray(r.i)) r.i = { imageUrl: r.i[0], width: r.i[1], height: r.i[2] };
      return data;
    } catch (e) {
      last = e.message;
    }
  }
  throw new Error("IMDb search: " + last);
}
