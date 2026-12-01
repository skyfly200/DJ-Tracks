/* rekordbox library reader: pure parsers, no DOM. Works in the browser (window.Rekordbox) and in Node (require).

   Three sources, all read locally in the browser, nothing is uploaded:
   1. rekordbox XML export (File > Export Collection in xml format): tracks, beat grid (TEMPO), hot/memory cues, playlists.
   2. A USB/SD stick exported for CDJs: PIONEER/rekordbox/export.pdb (DeviceSQL database) holds tracks and playlists,
      PIONEER/USBANLZ/.../ANLZ0000.DAT/.EXT hold beat grid, cues, waveforms and phrase analysis for each track.
   3. ANLZ files on their own.

   Format knowledge comes from the reverse-engineering work of Deep Symmetry's crate-digger
   (rekordbox_pdb.ksy, rekordbox_anlz.ksy) and pyrekordbox. All times returned here are in seconds. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Rekordbox = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------- helpers
  const latin1 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return s; };
  function decodeUtf16(bytes, littleEndian) {
    let s = '';
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      const c = littleEndian ? bytes[i] | (bytes[i + 1] << 8) : (bytes[i] << 8) | bytes[i + 1];
      s += String.fromCharCode(c);
    }
    return s.replace(/\u0000+$/, '');
  }
  function toU8(buf) {
    // always a plain view (Node Buffers share a pool, and their slice() does not copy)
    if (ArrayBuffer.isView(buf)) return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    return new Uint8Array(buf);
  }

  // The 24 rekordbox key names in the order rekordbox uses for its key table, with Camelot codes.
  const CAMELOT = {
    'Abm': '1A', 'G#m': '1A', 'B': '1B', 'Ebm': '2A', 'D#m': '2A', 'F#': '2B', 'Gb': '2B', 'Bbm': '3A', 'A#m': '3A',
    'Db': '3B', 'C#': '3B', 'Fm': '4A', 'Ab': '4B', 'G#': '4B', 'Cm': '5A', 'Eb': '5B', 'D#': '5B', 'Gm': '6A',
    'Bb': '6B', 'A#': '6B', 'Dm': '7A', 'F': '7B', 'Am': '8A', 'C': '8B', 'Em': '9A', 'G': '9B', 'Bm': '10A',
    'D': '10B', 'F#m': '11A', 'Gbm': '11A', 'A': '11B', 'Dbm': '12A', 'C#m': '12A', 'E': '12B',
  };
  /** 'Am' -> '8A'; also accepts Camelot codes as-is and rekordbox's '8A' style. */
  function camelotOf(key) {
    if (!key) return null;
    const k = String(key).trim();
    if (/^(1[0-2]|[1-9])[AB]$/i.test(k)) return k.toUpperCase();
    return CAMELOT[k] || CAMELOT[k.replace('min', 'm').replace(/\s*maj(or)?$/i, '').replace(/\s*min(or)?$/i, 'm')] || null;
  }
  function compatibleOf(code) {
    if (!code) return [];
    const n = parseInt(code, 10), letter = code.slice(-1), other = letter === 'A' ? 'B' : 'A';
    return [code, n + other, ((n % 12) + 1) + letter, (((n - 2 + 12) % 12) + 1) + letter];
  }

  // rekordbox's 8 track colour labels (table "colors" in export.pdb, Colour attribute in XML)
  const TRACK_COLORS = { 1: 'Pink', 2: 'Red', 3: 'Orange', 4: 'Yellow', 5: 'Green', 6: 'Aqua', 7: 'Blue', 8: 'Purple' };
  // ANLZ PCP2 colour ids for hot cues (the CDJ-3000 / rekordbox 6 palette)
  const CUE_PALETTE = ['', '#305aff', '#5073ff', '#508cff', '#50a0ff', '#50b4ff', '#50b0f2', '#50aee8', '#45acdb',
    '#00e0ff', '#19daf0', '#32d2e6', '#21b4b9', '#20aaa0', '#1fa392', '#19a08c', '#14a584', '#14aa7d', '#10b176',
    '#30d26e', '#37de5a', '#3ceb50', '#28e214', '#7dc13d', '#8cc832', '#9bd723', '#a5e116', '#a5dc0a', '#aad208',
    '#b4c805', '#b4be04', '#bab404', '#c3af04', '#e1aa00', '#ffa000', '#ff9600', '#ff8c00', '#ff7500', '#e0641b',
    '#e0461e', '#e0301e', '#e02823', '#e62828', '#ff376f', '#ff2d6f', '#ff127b', '#f51e8c', '#eb2da0', '#e637b4',
    '#de44cf', '#de448d', '#e630b4', '#e619dc', '#e600ff', '#dc00ff', '#cc00ff', '#b432ff', '#b93cff', '#c542ff',
    '#aa5aff', '#aa72ff', '#8272ff', '#6473ff'];
  const hex2 = n => n.toString(16).padStart(2, '0');

  /** Turn a beat grid [{time, bpm, beat}] into a flat list of beat times (what the desk draws). */
  function beatTimes(grid) { return (grid || []).map(b => b.time); }

  // ---------------------------------------------------------------- rekordbox XML
  // A small, forgiving XML reader: enough for rekordbox's flat element/attribute format, and it runs in a
  // Worker or Node, where DOMParser is not available.
  const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  const unescapeXml = s => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENT[e] !== undefined ? ENT[e] : m;
  });
  function* xmlTags(text) {
    const re = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>/g;
    const attrRe = /([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let m;
    while ((m = re.exec(text))) {
      if (!m[2]) continue;
      const attrs = {};
      if (m[3]) { let a; attrRe.lastIndex = 0; while ((a = attrRe.exec(m[3]))) attrs[a[1]] = unescapeXml(a[2] !== undefined ? a[2] : a[3]); }
      yield { close: !!m[1], name: m[2], attrs, selfClose: !!m[4] };
    }
  }

  /** rekordbox Location "file://localhost/C:/Music/a%20b.mp3" -> "C:/Music/a b.mp3" */
  function locationToPath(loc) {
    if (!loc) return '';
    let p = loc.replace(/^file:\/\/localhost/i, '').replace(/^file:\/\//i, '');
    try { p = decodeURIComponent(p); } catch (e) { /* keep raw */ }
    if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1);
    return p;
  }
  const baseName = p => String(p || '').split(/[\\/]/).pop();

  /**
   * Parse a rekordbox XML export.
   * @returns {{source:'xml', product:object, tracks:Track[], playlists:PlaylistNode}}
   */
  function parseXml(text) {
    const tracks = [], byId = new Map();
    const rootNode = { name: 'ROOT', type: 'folder', children: [] };
    const stack = [];   // playlist NODE stack
    let inCollection = false, inPlaylists = false, cur = null, product = null;
    for (const t of xmlTags(String(text))) {
      const a = t.attrs;
      if (t.name === 'PRODUCT' && !t.close) product = { name: a.Name, version: a.Version, company: a.Company };
      else if (t.name === 'COLLECTION') inCollection = !t.close;
      else if (t.name === 'PLAYLISTS') inPlaylists = !t.close;
      else if (inCollection && t.name === 'TRACK') {
        if (t.close) { cur = null; continue; }
        const path = locationToPath(a.Location);
        cur = {
          id: a.TrackID, title: a.Name || '', artist: a.Artist || '', album: a.Album || '', genre: a.Genre || '',
          label: a.Label || '', remixer: a.Remixer || '', composer: a.Composer || '', mix: a.Mix || '',
          comment: a.Comments || '', key: a.Tonality || '', bpm: parseFloat(a.AverageBpm) || null,
          duration: parseFloat(a.TotalTime) || null, year: parseInt(a.Year, 10) || null,
          rating: a.Rating ? Math.round(parseInt(a.Rating, 10) / 51) : 0, color: a.Colour || null,
          kind: a.Kind || '', size: parseInt(a.Size, 10) || null, bitrate: parseInt(a.BitRate, 10) || null,
          sampleRate: parseInt(a.SampleRate, 10) || null, playCount: parseInt(a.PlayCount, 10) || 0,
          dateAdded: a.DateAdded || '', location: a.Location || '', path, fileName: baseName(path),
          beatGrid: [], tempoMarkers: [], cues: [],
        };
        tracks.push(cur); byId.set(cur.id, cur);
        if (t.selfClose) cur = null;
      } else if (cur && t.name === 'TEMPO' && !t.close) {
        cur.tempoMarkers.push({ time: parseFloat(a.Inizio) || 0, bpm: parseFloat(a.Bpm) || 0,
          meter: a.Metro || '4/4', beat: parseInt(a.Battito, 10) || 1 });
      } else if (cur && t.name === 'POSITION_MARK' && !t.close) {
        const num = parseInt(a.Num, 10), type = parseInt(a.Type, 10);
        const start = parseFloat(a.Start) || 0, end = a.End !== undefined ? parseFloat(a.End) : null;
        const color = a.Red !== undefined ? '#' + hex2(+a.Red) + hex2(+a.Green) + hex2(+a.Blue) : null;
        cur.cues.push({ hotCue: num >= 0 ? num + 1 : 0, kind: num >= 0 ? 'hot' : 'memory', type: type === 4 || end != null ? 'loop' : 'cue',
          start, end, name: a.Name || '', color });
      } else if (inPlaylists && t.name === 'NODE') {
        if (t.close) { stack.pop(); continue; }
        const node = a.Type === '0' ? { name: a.Name, type: 'folder', children: [] }
          : { name: a.Name, type: 'playlist', keyType: a.KeyType === '1' ? 'location' : 'id', trackIds: [] };
        if (!stack.length && a.Name === 'ROOT' && a.Type === '0') { stack.push(rootNode); if (t.selfClose) stack.pop(); continue; }
        (stack.length ? stack[stack.length - 1] : rootNode).children.push(node);
        if (!t.selfClose) stack.push(node);
      } else if (inPlaylists && t.name === 'TRACK' && !t.close && stack.length) {
        const pl = stack[stack.length - 1];
        if (pl.type !== 'playlist') continue;
        if (pl.keyType === 'location') {
          const hit = tracks.find(x => x.location === a.Key);
          if (hit) pl.trackIds.push(hit.id);
        } else pl.trackIds.push(a.Key);
      }
    }
    tracks.forEach(t => {
      t.beatGrid = expandTempoMarkers(t.tempoMarkers, t.duration);
      if (!t.bpm && t.tempoMarkers.length) t.bpm = t.tempoMarkers[0].bpm;
    });
    return { source: 'xml', product, tracks, playlists: rootNode };
  }

  /** The XML only stores tempo change points; expand them to every beat until the track ends. */
  function expandTempoMarkers(markers, duration) {
    if (!markers || !markers.length) return [];
    const out = [], end = duration || (markers[markers.length - 1].time + 600);
    for (let i = 0; i < markers.length; i++) {
      const m = markers[i], next = i + 1 < markers.length ? markers[i + 1].time : end;
      if (!(m.bpm > 0)) continue;
      const step = 60 / m.bpm, perBar = parseInt(m.meter, 10) || 4;
      let beat = m.beat || 1;
      for (let t = m.time; t < next - 1e-6 && out.length < 100000; t += step) {
        out.push({ time: +t.toFixed(4), bpm: m.bpm, beat });
        beat = (beat % perBar) + 1;
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- export.pdb (DeviceSQL)
  const PAGE_TYPES = { tracks: 0, genres: 1, artists: 2, albums: 3, labels: 4, keys: 5, colors: 6,
    playlist_tree: 7, playlist_entries: 8, history_playlists: 11, history_entries: 12, artwork: 13 };
  const TRACK_STRINGS = ['isrc', 'texter', 'unknown2', 'unknown3', 'unknown4', 'message', 'kuvoPublic',
    'autoloadHotCues', 'unknown5', 'unknown6', 'dateAdded', 'releaseDate', 'mixName', 'unknown7', 'analyzePath',
    'analyzeDate', 'comment', 'title', 'unknown8', 'fileName', 'filePath'];

  function readDeviceSqlString(u8, dv, pos) {
    if (pos >= u8.length) return '';
    const kind = u8[pos];
    if (kind === 0x40) {          // long ASCII
      const len = dv.getUint16(pos + 1, true);
      return latin1(u8.subarray(pos + 4, pos + Math.max(4, len)));
    }
    if (kind === 0x90) {          // long UTF-16LE
      const len = dv.getUint16(pos + 1, true);
      return decodeUtf16(u8.subarray(pos + 4, pos + Math.max(4, len)), true);
    }
    if (kind & 1) {               // short ASCII: length (incl. this byte) in the top 7 bits
      const len = kind >> 1;
      return latin1(u8.subarray(pos + 1, pos + len));
    }
    return '';
  }

  /** Visit every present row of one table. cb(rowOffsetInFile). */
  function eachRow(u8, dv, lenPage, table, cb) {
    const seen = new Set();
    let pageIdx = table.firstPage;
    while (!seen.has(pageIdx)) {
      seen.add(pageIdx);
      const base = pageIdx * lenPage;
      if (base + lenPage > u8.length) break;
      const type = dv.getUint32(base + 8, true), next = dv.getUint32(base + 12, true);
      const packed = u8[base + 0x18] | (u8[base + 0x19] << 8) | (u8[base + 0x1a] << 16);
      const numRowOffsets = packed & 0x1fff, flags = u8[base + 0x1b];
      if (type === table.type && (flags & 0x40) === 0 && numRowOffsets > 0) {
        const groups = Math.floor((numRowOffsets - 1) / 16) + 1;
        for (let g = 0; g < groups; g++) {
          const gb = base + lenPage - g * 0x24;
          const present = dv.getUint16(gb - 4, true);
          for (let r = 0; r < 16 && g * 16 + r < numRowOffsets; r++) {
            if (!((present >> r) & 1)) continue;
            const ofs = dv.getUint16(gb - (6 + 2 * r), true);
            cb(base + 0x28 + ofs);
          }
        }
      }
      if (pageIdx === table.lastPage) break;
      pageIdx = next;
    }
  }

  /**
   * Parse PIONEER/rekordbox/export.pdb from a USB/SD export.
   * @returns {{source:'pdb', tracks:Track[], playlists:PlaylistNode, history:object[]}}
   */
  function parsePdb(buffer) {
    const u8 = toU8(buffer), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    if (u8.length < 28) throw new Error('export.pdb is too short');
    const lenPage = dv.getUint32(4, true), numTables = dv.getUint32(8, true);
    if (!lenPage || lenPage > 65536 || numTables > 64) throw new Error('Not a rekordbox export.pdb (bad header)');
    const tables = {};
    for (let i = 0; i < numTables; i++) {
      const o = 28 + i * 16;
      const t = { type: dv.getUint32(o, true), firstPage: dv.getUint32(o + 8, true), lastPage: dv.getUint32(o + 12, true) };
      tables[t.type] = t;
    }
    const str = pos => readDeviceSqlString(u8, dv, pos);
    const simple = (type, withId2) => {
      const m = new Map();
      if (tables[type]) eachRow(u8, dv, lenPage, tables[type], p => m.set(dv.getUint32(p, true), str(p + (withId2 ? 8 : 4))));
      return m;
    };
    const genres = simple(PAGE_TYPES.genres), labels = simple(PAGE_TYPES.labels), keys = simple(PAGE_TYPES.keys, true);
    const artwork = simple(PAGE_TYPES.artwork);
    const colors = new Map();
    if (tables[PAGE_TYPES.colors]) eachRow(u8, dv, lenPage, tables[PAGE_TYPES.colors], p => colors.set(dv.getUint16(p + 5, true), str(p + 8)));
    const artists = new Map();
    if (tables[PAGE_TYPES.artists]) eachRow(u8, dv, lenPage, tables[PAGE_TYPES.artists], p => {
      const sub = dv.getUint16(p, true), id = dv.getUint32(p + 4, true);
      artists.set(id, str(p + ((sub & 4) ? dv.getUint16(p + 0x0a, true) : u8[p + 9])));
    });
    const albums = new Map();
    if (tables[PAGE_TYPES.albums]) eachRow(u8, dv, lenPage, tables[PAGE_TYPES.albums], p => {
      const sub = dv.getUint16(p, true), id = dv.getUint32(p + 12, true);
      albums.set(id, { name: str(p + ((sub & 4) ? dv.getUint16(p + 0x16, true) : u8[p + 21])), artistId: dv.getUint32(p + 8, true) });
    });

    const tracks = [];
    if (tables[PAGE_TYPES.tracks]) eachRow(u8, dv, lenPage, tables[PAGE_TYPES.tracks], p => {
      const s = {};
      TRACK_STRINGS.forEach((name, i) => { s[name] = str(p + dv.getUint16(p + 0x5e + i * 2, true)); });
      const u32 = o => dv.getUint32(p + o, true), u16 = o => dv.getUint16(p + o, true);
      const album = albums.get(u32(0x40));
      const colorId = u8[p + 0x58];
      tracks.push({
        id: String(u32(0x48)), title: s.title, artist: artists.get(u32(0x44)) || '', album: album ? album.name : '',
        genre: genres.get(u32(0x3c)) || '', label: labels.get(u32(0x28)) || '', key: keys.get(u32(0x20)) || '',
        remixer: artists.get(u32(0x2c)) || '', composer: artists.get(u32(0x0c)) || '',
        originalArtist: artists.get(u32(0x24)) || '',
        bpm: u32(0x38) ? u32(0x38) / 100 : null, duration: u16(0x54) || null, year: u16(0x50) || null,
        trackNumber: u32(0x34) || null, discNumber: u16(0x4c) || null, playCount: u16(0x4e),
        sampleRate: u32(0x08) || null, sampleDepth: u16(0x52) || null, bitrate: u32(0x30) || null, size: u32(0x10) || null,
        rating: u8[p + 0x59], color: colorId ? (colors.get(colorId) || TRACK_COLORS[colorId] || null) : null,
        comment: s.comment, mix: s.mixName, isrc: s.isrc, dateAdded: s.dateAdded, releaseDate: s.releaseDate,
        path: s.filePath, fileName: s.fileName || baseName(s.filePath), analyzePath: s.analyzePath,
        artworkPath: artwork.get(u32(0x1c)) || '', beatGrid: [], cues: [],
      });
    });

    // playlist tree + entries
    const nodes = new Map();
    if (tables[PAGE_TYPES.playlist_tree]) eachRow(u8, dv, lenPage, tables[PAGE_TYPES.playlist_tree], p => {
      const id = dv.getUint32(p + 12, true), folder = dv.getUint32(p + 16, true) !== 0;
      nodes.set(id, { id, parentId: dv.getUint32(p, true), sort: dv.getUint32(p + 8, true), name: str(p + 20),
        type: folder ? 'folder' : 'playlist', children: folder ? [] : undefined, trackIds: folder ? undefined : [] });
    });
    const entries = [];
    if (tables[PAGE_TYPES.playlist_entries]) eachRow(u8, dv, lenPage, tables[PAGE_TYPES.playlist_entries], p => {
      entries.push({ index: dv.getUint32(p, true), trackId: dv.getUint32(p + 4, true), playlistId: dv.getUint32(p + 8, true) });
    });
    entries.sort((a, b) => a.index - b.index).forEach(e => {
      const pl = nodes.get(e.playlistId);
      if (pl && pl.trackIds) pl.trackIds.push(String(e.trackId));
    });
    const rootNode = { name: 'ROOT', type: 'folder', children: [] };
    [...nodes.values()].sort((a, b) => a.sort - b.sort).forEach(n => {
      const parent = nodes.get(n.parentId);
      (parent && parent.children ? parent : rootNode).children.push(n);
    });
    const strip = n => { delete n.parentId; delete n.sort; (n.children || []).forEach(strip); return n; };
    rootNode.children.forEach(strip);

    // history sessions (what was played on CDJs from this stick)
    const histNames = simple(PAGE_TYPES.history_playlists);
    const history = [...histNames].map(([id, name]) => ({ id, name, trackIds: [] }));
    if (tables[PAGE_TYPES.history_entries]) {
      const hist = new Map(history.map(h => [h.id, h])), rows = [];
      eachRow(u8, dv, lenPage, tables[PAGE_TYPES.history_entries], p => rows.push(
        { trackId: dv.getUint32(p, true), playlistId: dv.getUint32(p + 4, true), index: dv.getUint32(p + 8, true) }));
      rows.sort((a, b) => a.index - b.index).forEach(r => { const h = hist.get(r.playlistId); if (h) h.trackIds.push(String(r.trackId)); });
    }
    return { source: 'pdb', tracks, playlists: rootNode, history };
  }

  // ---------------------------------------------------------------- ANLZ (.DAT / .EXT / .2EX)
  const PHRASES = {
    1: { 1: 'Intro', 2: 'Up', 3: 'Down', 5: 'Chorus', 6: 'Outro' },                                      // high mood
    2: { 1: 'Intro', 2: 'Verse 1', 3: 'Verse 2', 4: 'Verse 3', 5: 'Verse 4', 6: 'Verse 5', 7: 'Verse 6', 8: 'Bridge', 9: 'Chorus', 10: 'Outro' },
    3: { 1: 'Intro', 2: 'Verse 1', 3: 'Verse 1', 4: 'Verse 1', 5: 'Verse 2', 6: 'Verse 2', 7: 'Verse 2', 8: 'Bridge', 9: 'Chorus', 10: 'Outro' },
  };
  const MOODS = { 1: 'high', 2: 'mid', 3: 'low' };

  /**
   * Parse one ANLZ file. Merge results of .DAT and .EXT with mergeAnlz().
   * @returns {{path, beatGrid, cues, preview, detail, colorDetail, phrases, mood}}
   */
  function parseAnlz(buffer) {
    const u8 = toU8(buffer), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    if (latin1(u8.subarray(0, 4)) !== 'PMAI') throw new Error('Not a rekordbox ANLZ file');
    const out = { path: '', beatGrid: [], cues: [], preview: null, detail: null, colorDetail: null, phrases: [], mood: null };
    const hotCues = [], memoryCues = [], extCues = [];
    let pos = dv.getUint32(4, false);
    while (pos + 12 <= u8.length) {
      const tag = latin1(u8.subarray(pos, pos + 4)), lenTag = dv.getUint32(pos + 8, false);
      if (lenTag < 12 || pos + lenTag > u8.length) break;
      const b = pos + 12;   // tag body
      try {
        if (tag === 'PPTH') {
          const len = dv.getUint32(b, false);
          out.path = decodeUtf16(u8.subarray(b + 4, b + 4 + len), false);
        } else if (tag === 'PQTZ') {
          const n = dv.getUint32(b + 8, false);
          for (let i = 0, o = b + 12; i < n && o + 8 <= pos + lenTag; i++, o += 8) {
            out.beatGrid.push({ beat: dv.getUint16(o, false), bpm: dv.getUint16(o + 2, false) / 100, time: dv.getUint32(o + 4, false) / 1000 });
          }
        } else if (tag === 'PCOB') {
          const listType = dv.getUint32(b, false), n = dv.getUint16(b + 6, false);
          let o = b + 12;
          for (let i = 0; i < n && o + 40 <= pos + lenTag; i++) {
            if (latin1(u8.subarray(o, o + 4)) !== 'PCPT') break;
            const lenEntry = dv.getUint32(o + 8, false);
            const hot = dv.getUint32(o + 12, false), status = dv.getUint32(o + 16, false), type = u8[o + 28];
            const time = dv.getUint32(o + 32, false), loop = dv.getUint32(o + 36, false);
            if (status !== 0 || listType === 1) {
              const cue = { hotCue: hot, kind: hot ? 'hot' : 'memory', type: type === 2 ? 'loop' : 'cue',
                start: time / 1000, end: type === 2 && loop !== 0xffffffff ? loop / 1000 : null, name: '', color: null };
              (hot ? hotCues : memoryCues).push(cue);
            }
            o += lenEntry || 56;
          }
        } else if (tag === 'PCO2') {
          const n = dv.getUint16(b + 4, false);
          let o = b + 8;
          for (let i = 0; i < n && o + 28 <= pos + lenTag; i++) {
            if (latin1(u8.subarray(o, o + 4)) !== 'PCP2') break;
            const lenEntry = dv.getUint32(o + 8, false);
            const hot = dv.getUint32(o + 12, false), type = u8[o + 16];
            const time = dv.getUint32(o + 20, false), loop = dv.getUint32(o + 24, false), colorId = u8[o + 28];
            let name = '', color = colorId ? CUE_PALETTE[colorId] || null : null;
            if (lenEntry > 43) {
              const lenComment = dv.getUint32(o + 40, false);
              name = decodeUtf16(u8.subarray(o + 44, o + 44 + lenComment), false);
              const c = o + 44 + lenComment;
              if (lenEntry - lenComment > 47 && (u8[c + 1] || u8[c + 2] || u8[c + 3])) color = '#' + hex2(u8[c + 1]) + hex2(u8[c + 2]) + hex2(u8[c + 3]);
            }
            extCues.push({ hotCue: hot, kind: hot ? 'hot' : 'memory', type: type === 2 ? 'loop' : 'cue',
              start: time / 1000, end: type === 2 && loop !== 0xffffffff ? loop / 1000 : null, name, color });
            o += lenEntry || 56;
          }
        } else if (tag === 'PWAV') {
          const len = dv.getUint32(b, false);
          out.preview = Array.from(u8.subarray(b + 8, b + 8 + len), v => (v & 0x1f) / 31);
        } else if (tag === 'PWV3') {
          const bytes = dv.getUint32(b, false), n = dv.getUint32(b + 4, false);
          if (bytes === 1) out.detail = { perSecond: 150, peaks: Array.from(u8.subarray(b + 12, b + 12 + n), v => (v & 0x1f) / 31) };
        } else if (tag === 'PWV5') {
          const bytes = dv.getUint32(b, false), n = dv.getUint32(b + 4, false);
          if (bytes === 2) {
            const peaks = new Array(n), colors = new Array(n);
            for (let i = 0; i < n; i++) {
              const v = dv.getUint16(b + 12 + i * 2, false);
              peaks[i] = ((v >> 2) & 0x1f) / 31;
              colors[i] = [(v >> 13) & 7, (v >> 10) & 7, (v >> 7) & 7];
            }
            out.colorDetail = { perSecond: 150, peaks, colors };
          }
        } else if (tag === 'PSSI') {
          parsePhrases(u8, b, pos + lenTag, out);
        }
      } catch (e) { /* a damaged tag should not stop the others */ }
      pos += lenTag;
    }
    // .EXT carries the same cues with names and colours; prefer it, else fall back to .DAT's PCOB
    out.cues = extCues.length ? extCues : hotCues.concat(memoryCues);
    out.cues.sort((a, b) => a.start - b.start);
    return out;
  }

  function parsePhrases(u8, b, end, out) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    // u16 version (0 or 1), u16 entry size (24), u16 entry count
    const lenEntry = dv.getUint16(b + 2, false), n = dv.getUint16(b + 4, false);
    const body = Uint8Array.prototype.slice.call(u8, b + 6, end);
    // rekordbox 6 exports XOR-mask this tag; an unmasked mood is 1..3
    if (((body[0] << 8) | body[1]) > 20) {
      const mask = [0xCB, 0xE1, 0xEE, 0xFA, 0xE5, 0xEE, 0xAD, 0xEE, 0xE9, 0xD2, 0xE9, 0xEB, 0xE1, 0xE9, 0xF3, 0xE8, 0xE9, 0xF4, 0xE1]
        .map(x => (x + n) & 0xff);
      for (let i = 0; i < body.length; i++) body[i] ^= mask[i % mask.length];
    }
    const bv = new DataView(body.buffer);
    const mood = bv.getUint16(0, false);
    out.mood = MOODS[mood] || null;
    out.endBeat = bv.getUint16(8, false);
    out.bank = body[12];
    const names = PHRASES[mood] || PHRASES[2];
    for (let i = 0, o = 14; i < n && o + 6 <= body.length; i++, o += lenEntry || 24) {
      const kind = bv.getUint16(o + 4, false);
      out.phrases.push({ index: bv.getUint16(o, false), beat: bv.getUint16(o + 2, false), kind, label: names[kind] || 'Phrase ' + kind });
    }
  }

  /** Combine the parsed .DAT, .EXT (and .2EX) of one track; later files fill in what earlier ones lack. */
  function mergeAnlz(...parts) {
    const out = { path: '', beatGrid: [], cues: [], preview: null, detail: null, colorDetail: null, phrases: [], mood: null };
    parts.filter(Boolean).forEach(p => {
      if (!out.path && p.path) out.path = p.path;
      if (!out.beatGrid.length && p.beatGrid.length) out.beatGrid = p.beatGrid;
      // the .EXT cue list (names, colours) beats the .DAT one
      if (p.cues.length && (!out.cues.length || p.cues.some(c => c.name || c.color))) out.cues = p.cues;
      ['preview', 'detail', 'colorDetail', 'mood', 'endBeat'].forEach(k => { if (!out[k] && p[k]) out[k] = p[k]; });
      if (!out.phrases.length && p.phrases.length) out.phrases = p.phrases;
    });
    // phrases are stored in beats; give them times from the beat grid
    if (out.phrases.length && out.beatGrid.length) {
      out.phrases.forEach(ph => { const g = out.beatGrid[ph.beat - 1]; ph.time = g ? g.time : null; });
    }
    return out;
  }

  /** Reduce a waveform to at most n bars (max of each bin), values 0..1. */
  function downsample(peaks, n) {
    if (!peaks || !peaks.length) return null;
    if (peaks.length <= n) return peaks.slice();
    const out = new Array(n), step = peaks.length / n;
    for (let i = 0; i < n; i++) {
      let m = 0;
      for (let j = Math.floor(i * step), e = Math.floor((i + 1) * step); j < e; j++) if (peaks[j] > m) m = peaks[j];
      out[i] = m;
    }
    return out;
  }

  /** Flatten a playlist tree into [{path:'Folder / Playlist', name, trackIds}] */
  function flattenPlaylists(node, prefix) {
    const out = [];
    (node.children || []).forEach(c => {
      const path = prefix ? prefix + ' / ' + c.name : c.name;
      if (c.type === 'playlist') out.push({ path, name: c.name, trackIds: c.trackIds });
      else out.push(...flattenPlaylists(c, path));
    });
    return out;
  }

  /**
   * Convert a rekordbox track into the DJ desk's track shape (see export_music_data.py), keeping the
   * rekordbox details under `rekordbox`. `file` is the key the desk uses to identify the track.
   */
  function toDeskTrack(t, opts) {
    opts = opts || {};
    const camelot = camelotOf(t.key);
    const wavePeaks = t.anlz && (t.anlz.detail || t.anlz.colorDetail)
      ? downsample((t.anlz.detail || t.anlz.colorDetail).peaks, 4000)
      : t.anlz && t.anlz.preview ? t.anlz.preview : null;
    const grid = t.beatGrid && t.beatGrid.length ? t.beatGrid : (t.anlz ? t.anlz.beatGrid : []);
    const cues = t.cues && t.cues.length ? t.cues : (t.anlz ? t.anlz.cues : []);
    return {
      file: opts.file || t.fileName || ('rekordbox:' + t.id),
      url: opts.url || null,
      track: t.title, artist: t.artist, album: t.album, taggedGenre: t.genre, family: t.genre || null, style: t.label || null,
      bpm: t.bpm, key: t.key || null, camelot, compatible: compatibleOf(camelot), duration: t.duration,
      beats: beatTimes(grid), beatGrid: grid, rbGrid: !!(grid && grid.length),
      wave: wavePeaks ? { peaks: wavePeaks } : null,
      rbCues: cues,
      phrases: t.anlz ? t.anlz.phrases : [],
      rekordbox: { id: t.id, path: t.path, color: t.color, rating: t.rating, comment: t.comment, source: opts.source || null },
    };
  }

  return { parseXml, parsePdb, parseAnlz, mergeAnlz, expandTempoMarkers, flattenPlaylists, toDeskTrack,
    camelotOf, compatibleOf, downsample, locationToPath, beatTimes, CUE_PALETTE, TRACK_COLORS };
});
