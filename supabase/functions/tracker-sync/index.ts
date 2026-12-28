import { makeHandler } from "./core.js";

const url = Deno.env.get("SUPABASE_URL")!;
const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const rest = `${url}/rest/v1/private_sync`;
const headers = { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };

const store = {
  async get(k: string) {
    const r = await fetch(`${rest}?key=eq.${encodeURIComponent(k)}&select=value`, { headers });
    if (!r.ok) throw new Error(`Database read failed (${r.status})`);
    return (await r.json())[0]?.value ?? null;
  },
  async set(k: string, value: unknown) {
    const r = await fetch(`${rest}?on_conflict=key`, {
      method: "POST",
      headers: { ...headers, Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ key: k, value, updated_at: new Date().toISOString() }),
    });
    if (!r.ok) throw new Error(`Database write failed (${r.status})`);
  },
};

Deno.serve(makeHandler({
  store,
  fetch,
  now: () => new Date(),
  env: {
    passphrase: Deno.env.get("TRACKER_PASSPHRASE"),
    spotifyId: Deno.env.get("SPOTIFY_CLIENT_ID"),
    spotifySecret: Deno.env.get("SPOTIFY_CLIENT_SECRET"),
    goodreadsId: Deno.env.get("GOODREADS_USER_ID"),
    selfUrl: `${url}/functions/v1/tracker-sync`,
    siteUrl: Deno.env.get("SITE_URL") || "https://sophloes.github.io/sophietracker/",
  },
}));
