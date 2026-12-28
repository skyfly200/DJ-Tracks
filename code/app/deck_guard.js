/* Deck guard: nothing from the library may replace a track that is on air.

   Pure logic, no DOM: works in the browser (window.DeckGuard) and in Node (require). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DeckGuard = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // on air: playing, or held by the scratch wheel while it was playing (the audio is paused for a moment then)
  function onAir(deck) {
    return !deck.audio.paused || !!(deck.scratching && deck.scratchWasPlaying);
  }

  // the deck that a library action may take over: the first candidate that is not on air, or null
  function freeDeck(decks) {
    return decks.find(d => !onAir(d)) || null;
  }

  return { onAir, freeDeck };
});
