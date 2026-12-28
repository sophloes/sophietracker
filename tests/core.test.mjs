import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFlights, parseWidget, mergeShelves, importBooks, bookKey, makeHandler } from '../supabase/functions/tracker-sync/core.js';

const ev = (title, start, end, o = {}) => ({ id: title + start, title, start, end, created: '2026-01-01', updated: '2026-01-01', location: '', ...o });
export const widget = (shelf, books) => `var widget_code = '` + (`<div class="gr_custom_container_1"><h2 class="gr_custom_header_1"><a href="https://www.goodreads.com/review/list/1-a?shelf=${shelf}&amp;utm_medium=api">A&#39;s</a></h2>` +
  books.map(([t, a]) => `<div class="gr_custom_each_container_1">\n<div class="gr_custom_book_container_1"><a title="${t}" href="x"><img alt="" src="https://i.gr-assets.com/books/1l/2._SX50_.jpg" /></a>\n</div><div class="gr_custom_title_1"><a href="x">${t}</a></div><div class="gr_custom_author_1">by <a href="x">${a}</a></div></div>`).join('') + '</div>')
  .replace(/"/g, '\\"').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/<\//g, '<\\/') + `'`;

test('flights: both formats, friends, duplicates, rebookings, code lookup', () => {
  const f = buildFlights([
    ev('✈ EWR\u200b→\u200bORD • UA 1525', '2025-09-24T13:59:00Z', '2025-09-24T16:38:00Z', { description: 'United 1525\nNewark to Chicago\nx' }),
    ev('Pat: ✈ LGA→DTW • DL 999', '2025-06-19T21:04:00Z', '2025-06-19T22:59:00Z'),
    ev('Flight to Newark (UA 10)', '2026-05-01T10:00:00Z', '2026-05-01T12:00:00Z', { location: 'Chicago ORD' }),
    ev('Flight to Newark (UA 10)', '2026-05-01T14:00:00Z', '2026-05-01T16:00:00Z', { location: 'Chicago ORD', created: '2026-05-01' }),
    ev('Flight to Kona (UA 1)', '2026-12-16T19:00:00Z', '2026-12-17T02:39:00Z', { location: 'Denver DEN' }),
    ev('Flight to San Francisco (UA 2)', '2026-12-16T21:00:00Z', '2026-12-16T23:27:00Z', { location: 'Vancouver YVR', created: '2026-12-16' }),
    ev('Flight club', '2026-01-01T10:00:00Z', '2026-01-01T12:00:00Z'),
  ]);
  assert.deepEqual(f.map(x => `${x.from}-${x.to} ${x.airlineName} ${x.start.slice(0, 13)}`),
    ['YVR- United 2026-12-16T21', 'ORD-EWR United 2026-05-01T14', 'EWR-ORD United 2025-09-24T13']);
});

test('widget parsing', () => {
  const [b] = parseWidget(widget('read', [['Tom &amp; Co (Series, #1)', 'Ann  Lee']]), 'read');
  assert.equal(b.title, 'Tom & Co (Series, #1)'); assert.equal(b.author, 'Ann Lee'); assert.match(b.cover, /_SX98_/);
  assert.deepEqual(parseWidget(widget('read', []), 'read'), []);
  assert.throws(() => parseWidget(widget('read', []), 'currently-reading'), /instead/);
  assert.throws(() => parseWidget('<html>', 'read'), /did not return/);
  assert.throws(() => parseWidget("var widget_code = 'widget is not correct'", 'read'), /unexpected/);
});

test('books: baseline is undated, new books get today, import supplies dates', () => {
  const A = { title: 'A', author: 'X Y', cover: '' }, B = { title: 'B', author: 'X Z', cover: '' }, C = { title: 'C', author: 'Q', cover: '' };
  let s = mergeShelves(null, [A], [], '2026-12-28');
  assert.equal(s.books[bookKey('A', 'X Y')].finished, null);
  s = mergeShelves(s, [B, A], [], '2027-01-05');
  assert.equal(s.books[bookKey('B', 'X Z')].finished, '2027-01-05');
  s = importBooks(s, [{ title: 'A (Saga, #2)', author: 'X Y', finished: '2020-02-03' }], '2027-01-06');
  s = mergeShelves(s, [C, B, A], [], '2027-01-06');
  assert.equal(s.books[bookKey('A', 'X Y')].finished, '2020-02-03');
  assert.equal(s.books[bookKey('C', 'Q')].finished, null);
  s = mergeShelves(s, [B, A], [], '2027-01-07');
  assert.equal(Object.keys(s.books).length, 2);
  assert.equal(Object.keys(mergeShelves(s, [], [], '2027-01-08').books).length, 2);
});

function harness(over = {}) {
  const db = {}, calls = [];
  const h = makeHandler({
    store: { get: async k => db[k] ?? null, set: async (k, v) => { db[k] = structuredClone(v); } },
    now: () => new Date('2026-12-28T18:00:00Z'),
    env: { passphrase: 'a-long-test-passphrase', spotifyId: 'i', spotifySecret: 's', goodreadsId: '1', selfUrl: 'https://fn/x', siteUrl: 'https://site/', ...over.env },
    fetch: async (u, o) => {
      u = String(u); calls.push(u);
      if (over.fetch) { const r = over.fetch(u, o); if (r) return r; }
      if (u.includes('goodreads')) return new Response(widget(new URL(u).searchParams.get('shelf'), [['A', 'B']]));
      if (u.includes('/api/token')) return Response.json({ access_token: 't', refresh_token: 'r2' });
      return Response.json({ items: [{ name: 'N', images: [{ url: 'https://i/x' }] }] });
    },
  });
  const post = (body, key = 'a-long-test-passphrase') => h(new Request('https://fn/x', { method: 'POST', headers: { 'x-tracker-key': key }, body: JSON.stringify(body) }));
  return { h, db, calls, post };
}

test('access: needs the right, long enough passphrase', async () => {
  assert.equal((await harness().post({ action: 'get' }, 'nope')).status, 401);
  assert.equal((await harness({ env: { passphrase: 'short' } }).post({ action: 'get' }, 'short')).status, 503);
  assert.equal((await harness({ env: { passphrase: undefined } }).post({ action: 'get' }, '')).status, 503);
});

test('spotify: connect, callback, sync, December snapshot, no token leak', async () => {
  const { h, db, post } = harness();
  const state = new URL((await (await post({ action: 'connect_spotify' })).json()).url).searchParams.get('state');
  const bad = await h(new Request('https://fn/x?code=c&state=wrong'));
  assert.match(bad.headers.get('location'), /failed/); assert.equal(db.spotify_auth, undefined);
  const ok = await h(new Request('https://fn/x?code=c&state=' + state));
  assert.match(ok.headers.get('location'), /connected/);
  assert.match((await h(new Request('https://fn/x?code=c&state=' + state))).headers.get('location'), /failed/);
  const text = await (await post({ action: 'get' })).text();
  assert.ok(!text.includes('r2')); assert.equal(JSON.parse(text).spotify.wrapped['2026'].artists[0].name, 'N');
});

test('sync: skips when fresh, one source failing does not stop the other', async () => {
  const { db, calls, post } = harness({ fetch: u => u.includes('goodreads') && new Response('', { status: 503 }) });
  db.spotify_auth = { refresh: 'r' };
  const b = await (await post({ action: 'sync' })).json();
  assert.match(b.status.goodreads.error, /503/); assert.equal(b.spotify.year.artists.length, 1);
  const n = calls.length; await post({ action: 'sync' }); assert.equal(calls.length, n);
});

test('flights: push, hide, empty push keeps old data', async () => {
  const { post } = harness();
  await post({ action: 'push_flights', events: [ev('Flight to Denver (UA 9)', '2026-05-01T10:00:00Z', '2026-05-01T12:00:00Z', { id: 'q' })] });
  await post({ action: 'push_flights', events: [] });
  const b = await (await post({ action: 'hide_flight', id: 'q', hidden: true })).json();
  assert.equal(b.flights.items[0].hidden, true);
});
