// Wrong owner tokens, limited (2026-12-23): TRIES wrong ones from one address (an IPv6 /64) and every token from there,
// right or wrong, is refused for 30 minutes from the last of them. Only wrong ones are written down, so the many
// requests owner mode makes at once never count. D1 takes the writes one at a time, so a burst of guesses can't slip past.
// D1 (GOLF): admin_tries (id, who = a hash of the address, at). A request with no address (another Worker of
// Nick's, through a service binding) has its own limit where it came in.
const TRIES = 3, WINDOW = 30 * 60e3;
let ready = false;
export async function tooManyTries(request, env, isAdmin) {
  const ip = request.headers.get("CF-Connecting-IP");
  if (!request.headers.get("Authorization") || !ip || !env.GOLF) return false;
  const db = env.GOLF, now = Date.now();
  if (!ready) {
    await db.prepare("CREATE TABLE IF NOT EXISTS admin_tries (id TEXT PRIMARY KEY, who TEXT NOT NULL, at INTEGER NOT NULL)").run();
    ready = true;
  }
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode((env.SALT || "") + "|tries|" + (ip.includes(":") ? ip.split(":").slice(0, 4).join(":") : ip)));
  const who = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32), id = crypto.randomUUID();
  const wrongs = async () => (await db.prepare("SELECT COUNT(*) AS n FROM admin_tries WHERE who = ? AND at > ?").bind(who, now - WINDOW).first()).n;
  if (isAdmin(request, env)) return (await wrongs()) >= TRIES;
  const r = await db.batch([
    db.prepare("DELETE FROM admin_tries WHERE at < ?").bind(now - WINDOW),
    db.prepare("INSERT INTO admin_tries (id, who, at) VALUES (?, ?, ?)").bind(id, who, now),
    db.prepare("SELECT COUNT(*) AS n FROM admin_tries WHERE who = ?").bind(who),
  ]);
  const n = r[2].results[0].n;
  if (n > TRIES) await db.prepare("DELETE FROM admin_tries WHERE id = ?").bind(id).run(); // (refused already: doesn't make it longer)
  else if (n === TRIES) await db.prepare("UPDATE admin_tries SET at = ? WHERE who = ?").bind(now, who).run();
  return n > TRIES;
}
