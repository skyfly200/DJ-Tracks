/* Library search for the dashboard's Search tab: one box that looks in everything we know about a track.
   Pure logic, no DOM: works in the browser (window.LibrarySearch) and in Node (module.exports) so it can be unit tested.

   Fields searched: the lyrics, plus artist, title, album and the other tag fields, genre / subgenre / style / family,
   lyric themes, instruments, key and Camelot code, release date, country, influences and the file name.
   Several words must all appear (each in any field); a phrase in quotes must appear exactly. Whole words only, so "all"
   does not match inside "really". Title and artist hits outrank lyric hits. */
(function (root) {
  const esc = x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escHtml = x => String(x).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const BOUND = ['(?<![\\p{L}\\p{N}])', '(?![\\p{L}\\p{N}])'];
  const wordRe = term => new RegExp(BOUND[0] + esc(term).replace(/\s+/g, '\\s+') + BOUND[1], 'giu');

  function parseQuery(q) {
    const terms = [];
    String(q || '').trim().replace(/"([^"]+)"|(\S+)/g, (m, phrase, word) => { const s = (phrase || word).trim(); if (s) terms.push(s); return m; });
    return terms;
  }

  // [label, weight, text] for every searchable field of a track (empty ones left out)
  function flat(v, out) {
    if (v == null || v === '') return;
    if (Array.isArray(v)) v.forEach(x => flat(x, out));
    else if (typeof v === 'object') { if (typeof v.label === 'string') out.push(v.label); else Object.values(v).forEach(x => flat(x, out)); }
    else out.push(String(v));
  }
  function fieldsOf(t) {
    const f = [];
    const add = (label, weight, ...vals) => { const o = []; vals.forEach(v => flat(v, o)); if (o.length) f.push([label, weight, o.join(' · ')]); };
    add('title', 30, t.track);
    add('artist', 30, t.artist);
    add('tags', 15, t.fields, t.taggedGenre);
    add('genre', 12, t.subgenre, t.style, t.family, t.mbGenres);
    add('themes', 8, (t.kw || []).filter(k => k !== 'instrumental'));
    add('instruments', 6, t.instruments);
    add('key', 6, t.key, t.camelot);
    add('origin', 5, t.releaseDate, t.artistCountry, t.artistArea, t.influences);
    add('file', 3, t.file);
    return f;
  }

  /* search(tracks, lyrics, query) -> [{ t, score, snippet, where }] best first.
     lyrics is {String(track.no): text} or null. snippet is HTML (escaped, matches in <mark>). */
  function search(tracks, lyrics, query) {
    const terms = parseQuery(query);
    if (!terms.length || terms.join('').length < 2) return [];
    const res = terms.map(wordRe);
    const whole = terms.length > 1 ? wordRe(terms.join(' ')) : null;
    const marker = new RegExp(terms.map(x => BOUND[0] + esc(escHtml(x)).replace(/\s+/g, '\\s+') + BOUND[1]).join('|'), 'giu');
    const mark = s => escHtml(s).replace(marker, m => `<mark>${m}</mark>`);
    const out = [];
    for (const t of tracks) {
      const text = (lyrics && lyrics[String(t.no)]) || '';
      const sources = fieldsOf(t).map(([label, weight, s]) => ({ label, weight, s }));
      if (text) sources.push({ label: 'lyrics', weight: 1, s: text });
      let score = 0, ok = true;
      const hit = new Set();
      for (const re of res) {
        let best = 0;
        for (const src of sources) {
          re.lastIndex = 0;
          const m = src.s.match(re);
          if (!m) continue;
          hit.add(src.label);
          best += src.label === 'lyrics' ? Math.min(m.length, 25) : src.weight;
        }
        if (!best) { ok = false; break; }
        score += best;
      }
      if (!ok) continue;
      if (whole) for (const src of sources) { whole.lastIndex = 0; if (src.s.search(whole) >= 0) { score += src.label === 'lyrics' ? 40 : src.weight * 2; hit.add(src.label); } }
      let snippet = '';
      if (text && hit.has('lyrics')) {
        let first = Infinity;
        for (const re of res) { re.lastIndex = 0; const i = text.search(re); if (i >= 0) first = Math.min(first, i); }
        if (whole) { const w = text.search(whole); if (w >= 0) first = w; }
        if (first === Infinity) first = 0;
        const from = Math.max(0, first - 70), to = Math.min(text.length, first + 130);
        snippet = (from > 0 ? '… ' : '') + mark(text.slice(from, to).replace(/\s*\n\s*/g, ' / ')) + (to < text.length ? ' …' : '');
      } else {
        const src = sources.filter(s => s.label !== 'lyrics' && hit.has(s.label)).sort((a, b) => b.weight - a.weight)[0];
        if (src) snippet = `<span class="text-medium-emphasis">${src.label}:</span> ` + mark(src.s);
      }
      out.push({ t, score, snippet, where: [...hit] });
    }
    return out.sort((a, b) => b.score - a.score);
  }

  const api = { parseQuery, fieldsOf, search };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.LibrarySearch = api;
})(typeof window !== 'undefined' ? window : globalThis);
