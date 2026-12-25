// The words of Still's YouTube, first of its files in the page: English is the key, German the
// other language, as on the phone (youtube-phone.js). Still's own language counts, not the
// browser's or YouTube's: background.js hands it over with the feeds, and the page remembers it,
// so the next one is drawn in it from the start.
(() => {
  if (window.__stillYouTubeWords) return;
  const DE = {
    'Normal': 'Normal', 'Selective': 'Ausgewählt', 'Music': 'Musik', 'Subscriptions': 'Abos', 'History': 'Verlauf',
    'YouTube feeds': 'YouTube-Feeds', 'YouTube navigation': 'YouTube-Navigation', 'YouTube home': 'YouTube-Startseite',
    'Home': 'Startseite', 'Playlists': 'Playlists', 'Watch later': 'Später ansehen', 'Liked videos': 'Videos, die ich mag',
    'YouTube Studio': 'YouTube Studio', 'YouTube settings': 'YouTube-Einstellungen',
    'Search YouTube': 'Auf YouTube suchen', 'Search this channel': 'In diesem Kanal suchen', 'Search': 'Suchen',
    'Channels': 'Kanäle', 'Close {panel}': '{panel} schließen', 'Panel width': 'Breite der Leiste',
    'Find a channel': 'Kanal finden', 'No matching channels.': 'Kein Kanal gefunden.',
    'All subscriptions': 'Alle Abos', 'Manage sources': 'Quellen verwalten', 'Refresh feed': 'Feed neu laden',
    'In your feed': 'In deinem Feed', 'Music channels': 'Musikkanäle', 'Subscribed channels': 'Abonnierte Kanäle',
    'Recently watched': 'Zuletzt gesehen', 'Your sources': 'Deine Quellen',
    'Loading channels…': 'Kanäle werden geladen…', 'Choose sources to fill this list.': 'Wähl Quellen aus, dann füllt sich die Liste.',
    'No channels in this feed yet.': 'In diesem Feed ist noch kein Kanal.',
    'Muted colors': 'Gedämpfte Farben', 'Mute video colors': 'Videofarben dämpfen', 'Use normal video colors': 'Normale Videofarben',
    'YouTube account': 'YouTube-Konto', 'YouTube account menu': 'YouTube-Kontomenü', 'Sign in': 'Anmelden', 'My channel': 'Mein Kanal',
    'YouTube profile': 'YouTube-Profil', 'Customize channel': 'Kanal anpassen', 'Create post': 'Beitrag erstellen',
    'YouTube could not open its menu.': 'YouTube konnte sein Menü nicht öffnen.',
    'Switch account': 'Konto wechseln', 'Google Account': 'Google-Konto',
    'Subscribe': 'Abonnieren', 'Subscribe to {channel}': '{channel} abonnieren', '{channel} subscription settings': 'Abo-Einstellungen von {channel}',
    'Open {channel} channel': 'Kanal {channel} öffnen', '{channel} profile picture': 'Profilbild von {channel}',
    'View {channel} profile picture': 'Profilbild von {channel} ansehen', 'Close profile picture': 'Profilbild schließen',
    'Show channel details': 'Mehr über den Kanal', 'Expand channel description': 'Beschreibung aufklappen', 'Collapse channel description': 'Beschreibung zuklappen',
    '{channel} sections': 'Bereiche von {channel}', 'Videos': 'Videos', 'Shorts': 'Shorts', 'Live': 'Live', 'Posts': 'Beiträge',
    'Post editor unavailable. Check your channel or try Create at the top of YouTube.': 'Der Beitragseditor ist nicht da. Prüf deinen Kanal oder nimm Erstellen oben auf YouTube.',
    'Watched {percent}%': '{percent} % gesehen', 'AI pick': 'KI-Tipp', 'From subscriptions': 'Aus deinen Abos',
    'Just now': 'Gerade eben', '{count} view': '{count} Aufruf', '{count} views': '{count} Aufrufe',
    'Results for “{query}”': 'Ergebnisse für „{query}“', 'Results for “{query}” on {channel}': 'Ergebnisse für „{query}“ bei {channel}',
    'Search results for {query}': 'Suchergebnisse für {query}', '{count} video': '{count} Video', '{count} videos': '{count} Videos', 'Searching…': 'Suche läuft…',
    'No videos found. Try another search.': 'Keine Videos gefunden. Such nach etwas anderem.',
    '{channel} Shorts': 'Shorts von {channel}', '{channel} videos': 'Videos von {channel}',
    'No Shorts here yet.': 'Hier sind noch keine Shorts.', 'No uploads here yet.': 'Hier sind noch keine Videos.',
    'Music picked for you': 'Musik für dich', 'Videos from your subscriptions': 'Videos aus deinen Abos',
    'Your watch history': 'Dein Verlauf', 'Latest videos from your channels': 'Neue Videos deiner Kanäle',
    'No fresh music releases found yet.': 'Noch keine neue Musik gefunden.',
    'Could not load your subscriptions. Check that YouTube is signed in.': 'Deine Abos laden nicht. Prüf, ob du bei YouTube angemeldet bist.',
    'No videos found in your YouTube subscriptions.': 'In deinen YouTube-Abos sind keine Videos.',
    'Could not load your watch history. Check that YouTube is signed in.': 'Dein Verlauf lädt nicht. Prüf, ob du bei YouTube angemeldet bist.',
    'Videos you watch will show up here.': 'Hier erscheinen die Videos, die du ansiehst.',
    'YouTube did not provide recommendations for this page.': 'YouTube hat für diese Seite nichts empfohlen.',
    'No fresh uploads yet.': 'Noch keine neuen Videos.', 'Could not load videos. Try again': 'Die Videos laden nicht. Nochmal versuchen',
    'Reload recommendations': 'Empfehlungen neu laden', 'Try again': 'Nochmal versuchen',
    'Still is loading YouTube…': 'Still lädt YouTube…', 'Reload': 'Neu laden',
    'Player Lab': 'Player Lab', 'Reset': 'Zurücksetzen', 'Video height': 'Höhe des Videos',
    'Live edges (extra GPU work)': 'Bewegte Ränder (mehr Arbeit für die Grafikkarte)', 'Fade to black': 'In Schwarz auslaufen',
    'Edge style': 'Art der Ränder', 'Mirrored edges': 'Gespiegelt', 'Zoomed video': 'Vergrößertes Video',
    'Edge strength': 'Stärke der Ränder', 'Edge brightness': 'Helligkeit der Ränder', 'Edge blur': 'Unschärfe der Ränder', 'Sharp': 'Scharf',
    'Fade curve': 'Verlauf ins Schwarz', 'Soft · eased': 'Weich', 'Late · gentle': 'Spät und sanft', 'Linear': 'Gleichmäßig', 'Early · dark': 'Früh und dunkel',
    'Live values are saved for every YouTube video.': 'Gilt sofort und für jedes YouTube-Video.'
  };
  const KEY = 'still-youtube-language';
  let language = navigator.language || '';
  try { language = localStorage.getItem(KEY) || language; } catch {}
  const german = () => /^de\b/i.test(language);
  window.__stillYouTubeWords = {
    words: DE,
    /** For numbers and dates; undefined is the page's own. */
    get locale() { return german() ? 'de' : undefined; },
    speak: (text, values = {}) => (german() && DE[text] || text).replace(/\{(\w+)\}/g, (hole, name) => values[name] ?? hole),
    /** Still's language. True when the words on the page are now the wrong ones. */
    use(next) {
      if (!next) return false;
      const before = german();
      language = String(next);
      try { localStorage.setItem(KEY, language); } catch {}
      return before !== german();
    }
  };
})();
