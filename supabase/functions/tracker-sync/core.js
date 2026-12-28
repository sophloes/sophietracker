// All sync logic. No Deno or Supabase specifics here, so tests can run it in Node.

const STALE_MS = 6 * 3600 * 1000;
const TIME_ZONE = 'America/Chicago';
const WIDGET_LIMIT = 100;

export const localDay = d => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(d);

// ─── Flights ───────────────────────────────────────────────────────────────

/** One calendar event → a flight, or null if it isn't one of the owner's flights. */
export function parseFlight(ev) {
  const title = String(ev.title || '').replace(/[\u200b-\u200d\u2060\ufeff]/g, '').trim();
  const base = { id: String(ev.id), start: ev.start, end: ev.end, created: ev.created || '', updated: ev.updated || '' };
  // Flighty: "✈ EWR→ORD • UA 1525". Friends' flights are "Name: ✈ …" and must not match.
  let m = title.match(/^✈\ufe0f?\s*([A-Z]{3})\s*→\s*([A-Z]{3})\s*•\s*([A-Z0-9]{2,3})\s*(\d+)/);
  if (m) {
    const lines = String(ev.description || '').split('\n').map(s => s.trim());
    const cities = (lines[1] || '').match(/^(.+?) to (.+)$/);
    return { ...base, from: m[1], to: m[2], airline: m[3], number: m[4], source: 'flighty',
      airlineName: (lines[0] || '').replace(/\s*\d+$/, ''), fromCity: cities?.[1] || '', toCity: cities?.[2] || '' };
  }
  // Google, from a confirmation email: "Flight to Denver (UA 1311)", at "Fort Lauderdale FLL".
  m = title.match(/^Flight to (.+) \(([A-Z0-9]{2})\s*(\d+)\)$/);
  if (m) {
    const loc = String(ev.location || '').match(/^(.*?)\s*\b([A-Z]{3})$/);
    return { ...base, from: loc?.[2] || '', to: '', airline: m[2], number: m[3], source: 'gmail',
      airlineName: '', fromCity: loc?.[1] || String(ev.location || ''), toCity: m[1] };
  }
  return null;
}

/** Parse, drop duplicates and superseded bookings, and fill in missing codes. */
export function buildFlights(events) {
  const all = events.map(parseFlight).filter(f => f && Date.parse(f.end) > Date.parse(f.start));
  // Most trustworthy first: the latest booking wins, then the latest update.
  // Flighty beats Gmail for the same flight because it knows both airports.
  all.sort((a, b) => b.created.localeCompare(a.created) || b.updated.localeCompare(a.updated));
  const kept = [];
  for (const f of all) {
    const twin = kept.findIndex(k => k.airline === f.airline && k.number === f.number &&
      Math.abs(Date.parse(k.start) - Date.parse(f.start)) < 18 * 3600e3);
    if (twin >= 0) {
      if (f.source === 'flighty' && kept[twin].source === 'gmail')
        kept[twin] = { ...f, id: kept[twin].id, start: kept[twin].start, end: kept[twin].end };
      continue;
    }
    // Nobody is on two planes at once: an overlap means an older booking was replaced.
    if (kept.some(k => Date.parse(k.start) < Date.parse(f.end) && Date.parse(f.start) < Date.parse(k.end))) continue;
    kept.push(f);
  }
  const codes = {}, names = {};
  for (const f of kept) {
    if (f.from && f.fromCity) codes[f.fromCity.toLowerCase()] ??= f.from;
    if (f.to && f.toCity) codes[f.toCity.toLowerCase()] ??= f.to;
    if (f.airlineName) names[f.airline] ??= f.airlineName;
  }
  for (const f of kept) {
    f.to ||= codes[f.toCity.toLowerCase()] || '';
    f.airlineName ||= names[f.airline] || '';
  }
  return kept.sort((a, b) => b.start.localeCompare(a.start))
    .map(({ created: _c, updated: _u, ...f }) => ({ ...f, start: new Date(f.start).toISOString(), end: new Date(f.end).toISOString() }));
}

// ─── Goodreads ─────────────────────────────────────────────────────────────

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = s => String(s || '')
  .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e) => e[0] === '#'
    ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e.toLowerCase()] ?? all)
  .replace(/\s+/g, ' ').trim();

/** Same key for a book whether it came from the widget or the CSV export. */
export function bookKey(title, author) {
  const norm = s => String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const t = norm(title).replace(/\s*\([^()]*\)\s*$/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return t + '|' + (norm(author).replace(/[^\p{L}\p{N} ]/gu, '').trim().split(/\s+/).pop() || '');
}

export function parseWidget(script, shelf) {
  const lit = String(script).match(/var widget_code = '((?:[^'\\]|\\[\s\S])*)'/)?.[1];
  if (lit === undefined) throw new Error('Goodreads did not return a shelf. Check that the user ID is right and the profile is public');
  const esc = { n: '\n', r: '\r', t: '\t' };
  const html = lit.replace(/\\(u[0-9a-fA-F]{4}|[\s\S])/g, (_, c) => c.length === 5 ? String.fromCharCode(parseInt(c.slice(1), 16)) : esc[c] ?? c);
  // An unknown shelf is silently answered with another one, so check which one this is.
  const got = html.match(/\/review\/list\/[^"]*?[?&;]shelf=([\w-]+)/)?.[1];
  if (got && got !== shelf) throw new Error(`Goodreads returned the "${got}" shelf instead of "${shelf}"`);
  if (!got && !html.includes('gr_custom_each_container_')) throw new Error('Goodreads returned an unexpected page. Check that the profile is public');
  return html.split(/<div class="gr_custom_each_container_\d+">/).slice(1).map(e => {
    const part = n => e.match(new RegExp(`<div class="gr_custom_${n}_\\d+">([\\s\\S]*?)</div>`))?.[1] || '';
    const link = n => decode(part(n).match(/<a\b[^>]*>([^<]*)<\/a>/)?.[1]);
    const cover = part('book_container').match(/<img\b[^>]*\bsrc="([^"]*)"/)?.[1] || '';
    return {
      title: decode(part('book_container').match(/<a title="([^"]*)"/)?.[1]) || link('title'),
      author: link('author'),
      cover: /^https:/.test(cover) && !cover.includes('nophoto') ? cover.replace(/\._S[XY]\d+_(?=\.\w+$)/, '._SX98_') : '',
    };
  }).filter(b => b.title);
}

const emptyBooks = () => ({ books: {}, current: [], baseline: null, imported: false, settle: true });

/**
 * The widget has no dates, so a book that newly appears on "read" is dated today.
 * On the first look (and the first after a CSV import) everything unseen is simply
 * older, and stays undated.
 */
export function mergeShelves(prev, read, current, today) {
  const s = { ...emptyBooks(), ...prev, books: { ...prev?.books } };
  const keys = read.map(b => bookKey(b.title, b.author));
  const lastKnown = keys.reduce((l, k, i) => s.books[k] ? i : l, -1);
  const full = read.length >= WIDGET_LIMIT;
  read.forEach((b, i) => {
    const old = s.books[keys[i]];
    // On a full list, unseen books at the very end just slid into view.
    const undated = s.settle || (full && i > lastKnown);
    s.books[keys[i]] = old ? { ...old, cover: b.cover || old.cover || '', seen: true }
      : { ...b, finished: undated ? null : today, seen: true };
  });
  if (!full && read.length) {
    const here = new Set(keys);
    for (const [k, b] of Object.entries(s.books)) if (b.seen && !here.has(k)) delete s.books[k];
  }
  s.current = current;
  s.baseline ||= today;
  s.settle = false;
  return s;
}

/** rows: [{title, author, finished}] from the "read" shelf of a Goodreads export. */
export function importBooks(prev, rows, today) {
  const s = { ...emptyBooks(), ...prev, books: { ...prev?.books } };
  for (const r of rows) {
    const title = String(r.title || '').slice(0, 400), author = String(r.author || '').slice(0, 200);
    if (!title) continue;
    const k = bookKey(title, author), old = s.books[k];
    const finished = /^\d{4}-\d\d-\d\d$/.test(r.finished || '') ? r.finished : null;
    s.books[k] = { title, author, cover: old?.cover || '', seen: !!old?.seen, finished: finished || old?.finished || null };
  }
  return { ...s, imported: true, settle: true, baseline: s.baseline || today };
}

async function fetchShelf(fetch, userId, shelf, now) {
  const q = new URLSearchParams({ shelf, sort: shelf === 'read' ? 'date_read' : 'date_added', order: 'd',
    num_books: String(WIDGET_LIMIT), show_author: '1', show_cover: '1', show_title: '1', show_rating: '0', show_review: '0',
    cover_size: 'small',
    // Goodreads caches by widget_id, so every request needs a new one.
    widget_id: String(now.getTime() % 1e9) + String(Math.floor(Math.random() * 90) + 10) });
  const r = await fetch(`https://www.goodreads.com/review/custom_widget/${userId}?${q}`, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`Goodreads answered ${r.status}`);
  return parseWidget(await r.text(), shelf);
}

async function syncGoodreads({ store, fetch, env, now }) {
  if (!env.goodreadsId) return;
  const id = String(env.goodreadsId).match(/\d+/)?.[0];
  if (!id) throw new Error('GOODREADS_USER_ID should be the number in your Goodreads profile link');
  const read = await fetchShelf(fetch, id, 'read', now());
  const current = await fetchShelf(fetch, id, 'currently-reading', now());
  await store.set('goodreads', mergeShelves(await store.get('goodreads'), read, current, localDay(now())));
}

// ─── Spotify ───────────────────────────────────────────────────────────────

async function spotifyToken({ fetch, env }, params) {
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + btoa(`${env.spotifyId}:${env.spotifySecret}`) },
    body: new URLSearchParams(params).toString(),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(body.error === 'invalid_grant' ? 'Spotify access expired. Press Connect Spotify again' : `Spotify sign-in failed (${body.error || r.status})`);
    e.expired = body.error === 'invalid_grant';
    throw e;
  }
  return body;
}

async function syncSpotify(ctx) {
  const { store, fetch, now } = ctx;
  const auth = await store.get('spotify_auth');
  if (!auth?.refresh) return;
  let tok;
  try { tok = await spotifyToken(ctx, { grant_type: 'refresh_token', refresh_token: auth.refresh }); }
  catch (e) { if (e.expired) await store.set('spotify_auth', {}); throw e; }
  // Spotify may hand back a replacement refresh token; losing it would break the link.
  if (tok.refresh_token && tok.refresh_token !== auth.refresh) await store.set('spotify_auth', { refresh: tok.refresh_token });
  const top = async (type, range) => {
    const r = await fetch(`https://api.spotify.com/v1/me/top/${type}?time_range=${range}&limit=10`, { headers: { Authorization: `Bearer ${tok.access_token}` } });
    if (!r.ok) throw new Error(`Spotify answered ${r.status}`);
    return ((await r.json()).items || []).map(i => ({
      name: i.name, url: i.external_urls?.spotify || '',
      image: ((type === 'artists' ? i.images : i.album?.images) || []).slice(-1)[0]?.url || '',
      ...(type === 'tracks' ? { artist: (i.artists || []).map(a => a.name).join(', ') } : {}),
    }));
  };
  const prev = (await store.get('spotify')) || {};
  const at = now().toISOString();
  const year = { artists: await top('artists', 'long_term'), tracks: await top('tracks', 'long_term') };
  const month = { artists: await top('artists', 'short_term'), tracks: await top('tracks', 'short_term') };
  const next = { ...prev, year, month, at };
  // "long_term" is a rolling year, so in December it is that year's Wrapped. Keep it.
  const day = localDay(now());
  if (day.slice(5, 7) === '12') next.wrapped = { ...prev.wrapped, [day.slice(0, 4)]: year };
  await store.set('spotify', next);
}

function cleanHistory(years) {
  const out = {};
  for (const [y, v] of Object.entries(years || {})) {
    if (!/^\d{4}$/.test(y)) continue;
    const list = a => (Array.isArray(a) ? a : []).slice(0, 10).map(i => ({ name: String(i.name).slice(0, 300),
      ...(i.artist ? { artist: String(i.artist).slice(0, 300) } : {}), minutes: +i.minutes || 0, plays: +i.plays || 0 }));
    out[y] = { minutes: +v.minutes || 0, plays: +v.plays || 0, artistCount: +v.artistCount || 0, artists: list(v.artists), tracks: list(v.tracks) };
  }
  return out;
}

// ─── Requests ──────────────────────────────────────────────────────────────

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type, x-tracker-key', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

async function sameSecret(a, b) {
  const h = async s => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  const [x, y] = [await h(a), await h(b)];
  return x.reduce((d, v, i) => d | (v ^ y[i]), 0) === 0;
}

export function makeHandler(ctx) {
  const { store, env, now } = ctx;

  async function runSync(force) {
    const status = (await store.get('status')) || {};
    for (const [name, job] of [['goodreads', syncGoodreads], ['spotify', syncSpotify]]) {
      if (!force && now() - Date.parse(status[name]?.tried || 0) < STALE_MS) continue;
      const tried = now().toISOString();
      try { await job(ctx); status[name] = { tried, ok: tried }; }
      catch (e) { status[name] = { tried, ok: status[name]?.ok, error: e.message }; }
    }
    await store.set('status', status);
  }

  async function snapshot() {
    const [flights, hidden, goodreads, spotify, history, auth, status] = await Promise.all(
      ['flights', 'flights_hidden', 'goodreads', 'spotify', 'spotify_history', 'spotify_auth', 'status'].map(k => store.get(k)));
    const hide = new Set(hidden || []);
    return {
      flights: flights && { at: flights.at, items: flights.items.map(f => ({ ...f, hidden: hide.has(f.id) })) },
      goodreads: goodreads && { ...goodreads, books: Object.values(goodreads.books) },
      spotify, history: history || {}, status: status || {},
      setup: { goodreads: !!env.goodreadsId, spotifyKeys: !!(env.spotifyId && env.spotifySecret), spotify: !!auth?.refresh, redirectUri: env.selfUrl },
    };
  }

  /** Spotify sends the browser back here after the owner approves. */
  async function spotifyCallback(q) {
    const back = msg => new Response(null, { status: 302, headers: { Location: `${env.siteUrl}?spotify=${msg}` } });
    const saved = await store.get('spotify_state');
    if (!q.get('state') || !saved?.state || q.get('state') !== saved.state || now() - Date.parse(saved.at) > 600e3) return back('failed');
    await store.set('spotify_state', {});
    if (!q.get('code')) return back('failed');
    try {
      const tok = await spotifyToken(ctx, { grant_type: 'authorization_code', code: q.get('code'), redirect_uri: env.selfUrl });
      await store.set('spotify_auth', { refresh: tok.refresh_token });
    } catch { return back('failed'); }
    await runSync(true);
    return back('connected');
  }

  return async req => {
    try {
      if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
      if (req.method === 'GET') return await spotifyCallback(new URL(req.url).searchParams);
      if (req.method !== 'POST') return json({ error: 'Not found' }, 404);
      // The function is on the open internet, so refuse to run on a guessable passphrase.
      if (!env.passphrase || env.passphrase.length < 16) return json({ error: 'TRACKER_PASSPHRASE is missing or shorter than 16 characters in Supabase' }, 503);
      if (!await sameSecret(req.headers.get('x-tracker-key') || '', env.passphrase)) return json({ error: 'Wrong passphrase' }, 401);
      const body = await req.json();
      switch (body.action) {
        case 'get': break;
        case 'sync': await runSync(!!body.force); break;
        case 'push_flights': {
          const items = buildFlights(Array.isArray(body.events) ? body.events : []);
          // An empty push is more likely a calendar hiccup than a life without flights.
          if (items.length) await store.set('flights', { at: now().toISOString(), items });
          await runSync(false);
          return json({ flights: items.length });
        }
        case 'hide_flight': {
          const set = new Set((await store.get('flights_hidden')) || []);
          body.hidden ? set.add(String(body.id)) : set.delete(String(body.id));
          await store.set('flights_hidden', [...set]);
          break;
        }
        case 'import_goodreads':
          await store.set('goodreads', importBooks(await store.get('goodreads'), Array.isArray(body.rows) ? body.rows : [], localDay(now())));
          await runSync(true);
          break;
        case 'import_spotify':
          await store.set('spotify_history', { ...(await store.get('spotify_history')), ...cleanHistory(body.years) });
          break;
        case 'connect_spotify': {
          if (!env.spotifyId || !env.spotifySecret) return json({ error: 'Add SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in Supabase first' }, 400);
          const state = crypto.randomUUID();
          await store.set('spotify_state', { state, at: now().toISOString() });
          return json({ url: 'https://accounts.spotify.com/authorize?' + new URLSearchParams({ client_id: env.spotifyId, response_type: 'code', redirect_uri: env.selfUrl, scope: 'user-top-read', state }) });
        }
        default: return json({ error: 'Unknown action' }, 400);
      }
      return json(await snapshot());
    } catch (e) {
      console.error(e);
      return json({ error: e.message || 'Something went wrong' }, 500);
    }
  };
}
