/**
 * Sends your flights from Google Calendar to Sophie's Tracker every 6 hours.
 * Only flight events are sent; nothing else in the calendar leaves your account.
 *
 * Before running: Project Settings (gear) → Script Properties → add
 *   TRACKER_PASSPHRASE = the same passphrase you saved in Supabase
 * Then choose "setup" in the toolbar and press Run.
 */
const TRACKER_URL = 'https://hfcpmjzbsjpiqwbfhxwk.supabase.co/functions/v1/tracker-sync';
const FIRST_YEAR = 2010;

function setup() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('sendFlights').timeBased().everyHours(6).create();
  sendFlights();
}

function sendFlights() {
  const key = PropertiesService.getScriptProperties().getProperty('TRACKER_PASSPHRASE');
  if (!key) throw new Error('Add TRACKER_PASSPHRASE in Project Settings → Script Properties first.');
  const seen = {}, events = [];
  const cal = CalendarApp.getDefaultCalendar();
  for (let y = FIRST_YEAR; y <= new Date().getFullYear() + 1; y++) {
    ['flight', 'flighty'].forEach(search => {
      cal.getEvents(new Date(y, 0, 1), new Date(y + 1, 0, 1), { search }).forEach(e => {
        const title = e.getTitle();
        const id = e.getId() + '|' + e.getStartTime().getTime();
        const flighty = /^\s*✈/.test(title);
        if (seen[id] || e.isAllDayEvent() || !(flighty || /^Flight to .+\(\w{2}\s*\d+\)$/.test(title))) return;
        seen[id] = true;
        events.push({
          id, title, location: e.getLocation(),
          description: flighty ? e.getDescription().split('\n').slice(0, 2).join('\n') : '',
          start: e.getStartTime().toISOString(), end: e.getEndTime().toISOString(),
          created: e.getDateCreated().toISOString(), updated: e.getLastUpdated().toISOString(),
        });
      });
    });
  }
  const res = UrlFetchApp.fetch(TRACKER_URL, {
    method: 'post', contentType: 'application/json', headers: { 'x-tracker-key': key },
    payload: JSON.stringify({ action: 'push_flights', events }), muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) throw new Error('Tracker said: ' + res.getContentText());
  Logger.log('Found %s flight events. Tracker saved: %s', events.length, res.getContentText());
}
