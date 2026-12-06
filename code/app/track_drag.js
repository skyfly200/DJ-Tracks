/* Drag-and-drop payload shared by every track list and the deck drop targets.
   The payload is the track's file path as text/plain, which dj_engine.js already reads on drop.
   Works in the browser (window.TrackDrag) and in Node (module.exports) so it can be unit tested. */
(function (root) {
  'use strict';
  const MIME = 'text/plain';
  // accepts a library row ({file}) or a wrapper such as a suggestion ({t: {file}}); returns false when there is nothing to drag
  function setPayload(dt, row) {
    const file = row && (row.file || (row.t && row.t.file));
    if (!dt || !file) return false;
    dt.setData(MIME, file);
    dt.effectAllowed = 'copy';
    return true;
  }
  function fileFrom(dt) {
    return dt && typeof dt.getData === 'function' ? (dt.getData(MIME) || '') : '';
  }
  function canDrop(dt) {
    return !!(dt && dt.types && Array.from(dt.types).includes(MIME));
  }
  const api = { MIME, setPayload, fileFrom, canDrop };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.TrackDrag = api;
})(typeof window !== 'undefined' ? window : globalThis);
