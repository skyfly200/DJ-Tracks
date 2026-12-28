/* rekordbox import panel for the DJ Desk. Needs rekordbox.js and dj_engine.js; the engine mounts it: the import buttons go into the settings dialog, the library browser under the desk.

   Two ways in, both read locally (nothing leaves the browser):
   - "Open USB export": pick the root folder of a USB/SD stick exported by rekordbox. Tracks and playlists come from
     PIONEER/rekordbox/export.pdb, audio from the stick itself, and each track's ANLZ analysis (beat grid, hot and
     memory cues, waveform, phrases) is read the first time it is loaded on a deck.
   - "Open rekordbox XML": a collection exported with File > Export Collection in xml format. It carries beat grids,
     cues and playlists but not audio, so tracks are matched to this library by file name, or to a music folder you
     link with "Link music folder". */
(function () {
  const R = window.Rekordbox;
  const STYLE = `
  .rb-panel { margin-top: 4px; }
  .rb-panel .rb-head { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
  .rb-panel .rb-head .deck-title { margin-right: 6px; }
  .rb-panel .rb-status { color: #8d8d99; font-size: 10px; margin-left: 6px; flex: 1; min-width: 160px; }
  .rb-panel .rb-body { display: grid; grid-template-columns: 220px minmax(0, 1fr); gap: 4px; margin-top: 4px; }
  .rb-panel .rb-body[hidden] { display: none; }
  @media (max-width: 800px) { .rb-panel .rb-body { grid-template-columns: 1fr; } }
  .rb-panel .rb-lists, .rb-panel .rb-tracks { background: #111115; border: 1px solid #2c2c35; border-radius: 3px; max-height: 260px; overflow: auto; }
  .rb-panel .rb-list { display: block; width: 100%; text-align: left; background: none; border: 0; border-radius: 0; padding: 3px 6px; color: #cfcfd6; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .rb-panel .rb-list:hover { background: #24242b; }
  .rb-panel .rb-list.on { background: #2f2f39; color: #fff; box-shadow: inset 2px 0 0 #ff9f1c; }
  .rb-panel .rb-list .n { color: #6f6f7b; margin-left: 4px; }
  .rb-panel table { width: 100%; border-collapse: collapse; font-size: 10px; }
  .rb-panel th { position: sticky; top: 0; background: #1f1f25; color: #8d8d99; font-weight: 500; text-align: left; padding: 3px 5px; letter-spacing: .06em; text-transform: uppercase; font-size: 9px; }
  .rb-panel td { padding: 2px 5px; border-top: 1px solid #1c1c22; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 260px; }
  .rb-panel tr[draggable=true] { cursor: grab; }
  .rb-panel tr:hover td { background: #1a1a20; }
  .rb-panel tr.missing td { color: #5f5f6a; }
  .rb-panel td.load button { padding: 0 5px; margin-right: 2px; }
  .rb-panel .rb-filter { background: #111115; color: #cfcfd6; border: 1px solid #34343d; border-radius: 3px; padding: 2px 5px; font: inherit; font-size: 10px; width: 160px; }
  .rb-panel[hidden] { display: none; }
  .rb-settings .rb-btns { display: flex; gap: 4px; flex-wrap: wrap; }
  .rb-settings input[type=file] { display: none; }
  `;

  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmtTime = s => s ? Math.floor(s / 60) + ':' + String(Math.round(s % 60)).padStart(2, '0') : '';
  const stripRoot = p => p.split('/').slice(1).join('/');                 // "STICK/PIONEER/x" -> "PIONEER/x"
  const norm = p => String(p || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  const readBuf = f => f.arrayBuffer();

  let state = null;   // { name, tracks: [deskTrack], playlists: [{path, trackIds}], byId: Map }
  let musicFolder = null;   // Map lowercased file name -> File, from "Link music folder"
  let ui = null;

  function mount(root) {
    if (!R || ui) return;
    const style = document.createElement('style'); style.textContent = STYLE; document.head.appendChild(style);
    const panel = document.createElement('div');
    panel.className = 'panel rb-panel';
    panel.hidden = true;   // the browser under the desk only appears once a library has been read
    panel.innerHTML = `
      <div class="rb-head">
        <span class="deck-title">rekordbox</span>
        <input type="text" class="rb-filter" data-rb="filter" placeholder="Filter tracks" aria-label="Filter tracks" hidden>
        <span class="rb-status" data-rb="status"></span>
      </div>
      <div class="rb-body" data-rb="body" hidden>
        <div class="rb-lists" data-rb="lists"></div>
        <div class="rb-tracks" data-rb="tracks"></div>
      </div>`;
    root.appendChild(panel);
    // the import buttons live in the settings dialog, in their own section
    const section = document.createElement('section');
    section.className = 'rb-settings';
    section.innerHTML = `
      <h4>Rekordbox import</h4>
      <div class="rb-btns">
        <button type="button" data-rb="usb" title="Pick the root folder of a USB or SD stick exported from rekordbox">Open USB export…</button>
        <button type="button" data-rb="xml" title="rekordbox: File > Export Collection in xml format">Open rekordbox XML…</button>
        <button type="button" data-rb="music" title="For XML imports: the folder that holds the audio files">Link music folder…</button>
      </div>
      <span class="audio-state rb-status" data-rb="status">Read a rekordbox library: tracks, playlists, beat grids, hot and memory cues, waveforms and phrases.</span>
      <input type="file" data-rb="usbInput" webkitdirectory directory multiple hidden>
      <input type="file" data-rb="xmlInput" accept=".xml,text/xml" hidden>
      <input type="file" data-rb="musicInput" webkitdirectory directory multiple hidden>`;
    const body = root.querySelector('[data-role=settingsModal] .settings-body');
    const after = body && [...body.querySelectorAll('section')].find(x => /Stem separation/.test(x.textContent));
    if (body) body.insertBefore(section, after ? after.nextSibling : null);
    else panel.appendChild(section);   // no settings dialog: keep the controls reachable
    const $ = k => section.querySelector(`[data-rb=${k}]`) || panel.querySelector(`[data-rb=${k}]`);
    const all = k => [...root.querySelectorAll(`[data-rb=${k}]`)];
    ui = { panel, section, $, all, current: null };
    $('usb').addEventListener('click', () => $('usbInput').click());
    $('xml').addEventListener('click', () => $('xmlInput').click());
    $('music').addEventListener('click', () => $('musicInput').click());
    $('usbInput').addEventListener('change', e => { const f = [...e.target.files]; e.target.value = ''; if (f.length) importUsb(f).catch(fail); });
    $('xmlInput').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) importXml(f).catch(fail); });
    $('musicInput').addEventListener('change', e => { const f = [...e.target.files]; e.target.value = ''; if (f.length) linkMusic(f); });
    $('filter').addEventListener('input', () => renderTracks());
  }

  function status(text) { if (ui) ui.all('status').forEach(el => { el.textContent = text; }); }
  function fail(e) { console.error(e); status('Could not read that: ' + (e && e.message ? e.message : e)); }

  // ---- USB / SD export ----
  async function importUsb(files) {
    const byPath = new Map(files.map(f => [norm(stripRoot(f.webkitRelativePath || f.name)), f]));
    // the picked folder may be the stick itself or its PIONEER folder
    let pdb = byPath.get('pioneer/rekordbox/export.pdb'), prefix = '';
    if (!pdb) {
      const hit = [...byPath.keys()].find(p => p.endsWith('pioneer/rekordbox/export.pdb') || p === 'rekordbox/export.pdb');
      if (hit) { pdb = byPath.get(hit); prefix = hit.slice(0, hit.length - (hit.endsWith('pioneer/rekordbox/export.pdb') ? 'pioneer/rekordbox/export.pdb'.length : 'rekordbox/export.pdb'.length)); }
    }
    if (!pdb) throw new Error('no PIONEER/rekordbox/export.pdb in that folder. Pick the root of a stick exported from rekordbox.');
    const pioneerUnder = byPath.has(prefix + 'pioneer/rekordbox/export.pdb');
    const fileAt = p => byPath.get(prefix + norm(p)) || (!pioneerUnder ? byPath.get(prefix + norm(p).replace(/^pioneer\//, '')) : null);
    status('Reading export.pdb…');
    const db = R.parsePdb(await readBuf(pdb));
    const tracks = db.tracks.map(t => {
      const audio = fileAt(t.path);
      const dt = R.toDeskTrack(t, { file: 'rekordbox:' + (t.path || t.id), url: audio ? URL.createObjectURL(audio) : null, source: 'usb' });
      dt.missing = !audio;
      if (t.analyzePath) dt.enrich = target => enrichFromAnlz(target, t, fileAt);
      return dt;
    });
    finish((files[0].webkitRelativePath || '').split('/')[0] || 'USB export', db, tracks);
  }

  // read .DAT (+ .EXT/.2EX when present) the first time a track is loaded
  async function enrichFromAnlz(target, t, fileAt) {
    const base = t.analyzePath.replace(/\.DAT$/i, '');
    const parts = [];
    for (const ext of ['.DAT', '.EXT', '.2EX']) {
      const f = fileAt(base + ext);
      if (f) parts.push(R.parseAnlz(await readBuf(f)));
    }
    if (!parts.length) return;
    const a = R.mergeAnlz(...parts);
    const fresh = R.toDeskTrack(Object.assign({}, t, { anlz: a }), {});
    if (fresh.beats.length) { target.beats = fresh.beats; target.beatGrid = fresh.beatGrid; target.rbGrid = true; }
    if (!target.wave && fresh.wave) target.wave = fresh.wave;
    target.rbCues = fresh.rbCues;
    target.phrases = fresh.phrases;
  }

  // ---- rekordbox XML ----
  async function importXml(file) {
    status('Reading ' + file.name + '…');
    const db = R.parseXml(await file.text());
    if (!db.tracks.length && !db.product) throw new Error('that does not look like a rekordbox XML export');
    const tracks = db.tracks.map(t => xmlDeskTrack(t));
    finish(file.name, db, tracks);
  }
  function xmlDeskTrack(t) {
    // 1. a track already in this library with the same file name keeps its key, so it gains cues and grid
    if (window.djHasTrack && window.djHasTrack(t.fileName)) return R.toDeskTrack(t, { file: t.fileName, source: 'xml' });
    // 2. a linked music folder
    const f = musicFolder && musicFolder.get(t.fileName.toLowerCase());
    const dt = R.toDeskTrack(t, { file: 'rekordbox:' + t.path, url: f ? URL.createObjectURL(f) : null, source: 'xml' });
    dt.missing = !f;
    return dt;
  }
  function linkMusic(files) {
    musicFolder = new Map();
    files.forEach(f => { if (/\.(mp3|m4a|aac|wav|aiff?|flac|ogg|opus|mp4)$/i.test(f.name)) musicFolder.set(f.name.toLowerCase(), f); });
    if (state && state.source === 'xml') {
      let found = 0;
      state.tracks.forEach(dt => {
        if (!dt.missing) return;
        const f = musicFolder.get(String(dt.rekordbox.path).split(/[\\/]/).pop().toLowerCase());
        if (f) { dt.url = URL.createObjectURL(f); dt.missing = false; found++; }
      });
      window.djAddTracks(state.tracks.filter(t => !t.missing));
      renderTracks();
      status(`Linked ${musicFolder.size} audio files; found audio for ${found} more rekordbox tracks.`);
    } else status(`Linked ${musicFolder.size} audio files. Now open a rekordbox XML.`);
  }

  // ---- shared ----
  function finish(name, db, tracks) {
    const byId = new Map(tracks.map(t => [String(t.rekordbox.id), t]));
    const lists = [{ path: 'All tracks', trackIds: tracks.map(t => String(t.rekordbox.id)) }]
      .concat(R.flattenPlaylists(db.playlists))
      .concat((db.history || []).map(h => ({ path: 'History / ' + h.name, trackIds: h.trackIds })));
    state = { name, source: db.source, tracks, byId, lists };
    const playable = tracks.filter(t => !t.missing);
    const added = window.djAddTracks(playable);
    const merged = playable.length - added;
    ui.current = 0;
    ui.panel.hidden = false;
    ui.$('body').hidden = false;
    ui.$('filter').hidden = false;
    renderLists();
    renderTracks();
    const missing = tracks.length - playable.length;
    status(`${name}: ${tracks.length} tracks, ${lists.length - 1} playlists. ${added} added to the decks` +
      (merged ? `, ${merged} matched tracks already in this library` : '') +
      (missing ? `, ${missing} without audio${db.source === 'xml' ? ' (use Link music folder)' : ''}` : '') + '.');
  }

  function renderLists() {
    ui.$('lists').innerHTML = state.lists.map((l, i) =>
      `<button class="rb-list${i === ui.current ? ' on' : ''}" data-i="${i}" title="${esc(l.path)}">${esc(l.path)}<span class="n">${l.trackIds.length}</span></button>`).join('');
    ui.$('lists').querySelectorAll('.rb-list').forEach(b => b.addEventListener('click', () => {
      ui.current = Number(b.dataset.i); renderLists(); renderTracks();
    }));
  }

  function renderTracks() {
    if (!state) return;
    const list = state.lists[ui.current] || state.lists[0];
    const q = ui.$('filter').value.trim().toLowerCase();
    const rows = list.trackIds.map(id => state.byId.get(String(id))).filter(Boolean)
      .filter(t => !q || [t.track, t.artist, t.album, t.key, t.camelot, t.taggedGenre].join(' ').toLowerCase().includes(q));
    const four = !!document.querySelector('.dj-desk.four');
    const deckIds = four ? ['a', 'b', 'c', 'd'] : ['a', 'b'];
    ui.$('tracks').innerHTML = `<table><thead><tr><th>Load</th><th>Title</th><th>Artist</th><th>BPM</th><th>Key</th><th>Time</th><th>Genre</th></tr></thead><tbody>` +
      rows.map(t => `<tr class="${t.missing ? 'missing' : ''}" ${t.missing ? 'title="No audio file found for this track"' : 'draggable="true"'} data-file="${esc(t.file)}">
        <td class="load">${t.missing ? '–' : deckIds.map(d => `<button data-deck="${d}">${d.toUpperCase()}</button>`).join('')}</td>
        <td>${esc(t.track)}</td><td>${esc(t.artist)}</td><td>${t.bpm ? t.bpm.toFixed(1) : ''}</td>
        <td>${esc(t.camelot || t.key || '')}</td><td>${fmtTime(t.duration)}</td><td>${esc(t.taggedGenre || '')}</td></tr>`).join('') +
      `</tbody></table>`;
    ui.$('tracks').querySelectorAll('tr[data-file]').forEach(tr => {
      const file = tr.dataset.file;
      tr.querySelectorAll('button[data-deck]').forEach(b => b.addEventListener('click', () => window.djLoadDeck(file, b.dataset.deck)));
      tr.addEventListener('dragstart', e => { e.dataTransfer.setData('text/plain', file); e.dataTransfer.effectAllowed = 'copy'; });
    });
  }

  window.RekordboxPanel = { mount };
})();
