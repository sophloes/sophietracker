# sophietracker
Sophie's Tracker

States, countries, parks, bucket list, finances and shopping are typed in by hand.
Flights, books and music fill themselves in.

## One-time setup

### 1. Supabase secrets
In Supabase, open **Edge Functions → Secrets** and add:

| Name | Value |
| --- | --- |
| `TRACKER_PASSPHRASE` | A passphrase you make up, 16 characters or more |
| `GOODREADS_USER_ID` | The number in your Goodreads profile link |
| `SPOTIFY_CLIENT_ID` | From step 2 |
| `SPOTIFY_CLIENT_SECRET` | From step 2 |

Then open **Connections** in the tracker and enter the passphrase. Each device asks once.

### 2. Spotify
1. At [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard), create an app and tick **Web API**. Spotify requires a Premium account for this.
2. Set the redirect URI to exactly `https://hfcpmjzbsjpiqwbfhxwk.supabase.co/functions/v1/tracker-sync`
3. Copy the client ID and secret into Supabase (step 1).
4. In the tracker: **Connections → Connect Spotify**.

Spotify doesn't share Wrapped with apps. The tracker shows your top artists and songs for the
last 12 months, and keeps a copy each December. For minutes listened and past years, request
**Extended streaming history** on Spotify's account privacy page, unzip it, and choose all the
`Streaming_History_Audio` files under **Connections → Import history**.

### 3. Goodreads
1. Make your profile visible to anyone in Goodreads' privacy settings.
2. On a computer, export your library from **My Books → Import and export**.
3. In the tracker: **Connections → Import library**. This is what fills in past years.

After that, books you finish are added automatically, dated the day the tracker first sees them.
Goodreads doesn't share the reading goal, so set it once a year on the Books page.

### 4. Flights
1. In Flighty: **Settings → Calendar Sync**, and turn on export to your main Google calendar.
2. At [script.google.com](https://script.google.com), create a project and paste in [`setup/flights-calendar.gs`](setup/flights-calendar.gs).
3. Under **Project Settings → Script Properties**, add `TRACKER_PASSPHRASE` with the same value as step 1.
4. Choose `setup`, press **Run**, and approve access.

It also picks up flights Google adds from confirmation emails. If one shows that you didn't take, press **Hide**.
The script runs every 6 hours, and refreshes Spotify and Goodreads as well.

## Code
- `index.html`: the site
- `supabase/functions/tracker-sync`: fetches and stores the synced data
- `supabase/migrations`: the private table it is stored in
- `node --test tests/*.test.mjs`: tests
