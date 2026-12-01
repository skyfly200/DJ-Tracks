/* Leap Motion gesture recognizer for the DJ Desk.
   Pure logic, no DOM and no network: feed it tracking frames, it returns gesture events.
   Works in the browser (window.LeapGestures) and in Node (module.exports) so it can be unit tested.

   Frame shape (the Leap / Ultraleap WebSocket JSON, protocol v6):
     { timestamp: <microseconds>, hands: [{ id, type: 'left'|'right', palmPosition: [x,y,z] mm,
       palmVelocity: [x,y,z] mm/s, palmNormal: [x,y,z], grabStrength: 0..1, pinchStrength: 0..1 }] }
   Coordinates: x to the right, y up, z toward the user.

   Events returned by update(frame):
     { kind: 'continuous', gesture, hand, delta }   delta is a fraction of the control's full range
     { kind: 'trigger',    gesture, hand }
     { kind: 'state',      hand, mode }             mode: 'open' | 'pinch' | 'grab' | 'twist' | 'twoHand' | 'gone'
   hand is 'left', 'right' or 'both'.

   Gestures:
     pinchVertical    pinch thumb + index, move up/down          (continuous)
     pinchHorizontal  pinch thumb + index, move left/right       (continuous)
     grabTwist        make a fist and turn it like a knob        (continuous)
     grabTap          make a fist and open it again quickly      (trigger)
     swipeLeft / swipeRight / swipeUp / swipeDown  fast open-hand flick (trigger)
     twoHandPinch     pinch with both hands, move both sideways  (continuous, hand 'both')
*/
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LeapGestures = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULT_TUNING = {
    pinchOn: 0.8, pinchOff: 0.5,          // pinch hysteresis
    grabOn: 0.9, grabOff: 0.6,            // fist hysteresis
    axisLockMm: 12,                       // movement before a pinch locks to vertical or horizontal
    pinchRangeMm: 220,                    // hand travel for a full sweep of a control
    twoHandRangeMm: 300,                  // hand travel for a full crossfader sweep
    twistStartDeg: 15,                    // turning past this makes a fist a knob turn instead of a tap
    twistRangeDeg: 150,                   // wrist turn for a full sweep of a knob
    tapMaxMs: 700,                        // fist held longer than this is not a tap
    swipeSpeed: 1100,                     // mm/s along one axis
    swipeDominance: 2,                    // that axis must be this many times faster than the others
    swipeCooldownMs: 450,
    sensitivity: 1,                       // scales every continuous delta
    invertTwist: false,
  };

  const RAD = 180 / Math.PI;

  // wrist roll from the palm normal, in degrees. 0 with the palm facing down, positive turning clockwise
  // as seen by the DJ (right edge of the hand going down).
  function rollDeg(normal) {
    return Math.atan2(-normal[0], -normal[1]) * RAD;
  }
  function wrapDeg(d) {
    while (d > 180) d -= 360;
    while (d < -180) d += 360;
    return d;
  }

  function createRecognizer(tuning) {
    const t = Object.assign({}, DEFAULT_TUNING, tuning || {});
    const hands = { left: null, right: null };
    let twoHand = null;   // { midX } while both hands pinch

    function fresh() {
      return { mode: 'open', pinch: null, grab: null, swipeUntil: 0 };
    }

    function setMode(s, side, mode, out) {
      if (s.mode !== mode) { s.mode = mode; out.push({ kind: 'state', hand: side, mode }); }
    }

    function isPinching(s, h) {
      const was = s.mode === 'pinch' || s.mode === 'twoHand';
      if (h.grabStrength >= t.grabOn) return false;            // a fist also closes thumb and index
      return was ? h.pinchStrength > t.pinchOff : h.pinchStrength >= t.pinchOn;
    }
    function isGrabbing(s, h) {
      const was = s.mode === 'grab' || s.mode === 'twist';
      return was ? h.grabStrength > t.grabOff : h.grabStrength >= t.grabOn;
    }

    function handleOne(side, h, nowMs, out, bothPinching) {
      let s = hands[side];
      if (!s) { s = hands[side] = fresh(); out.push({ kind: 'state', hand: side, mode: 'open' }); }
      const p = h.palmPosition;

      // ---- fist: tap or twist ----
      if (isGrabbing(s, h)) {
        s.pinch = null;
        const roll = rollDeg(h.palmNormal);
        if (!s.grab) { s.grab = { start: nowMs, startRoll: roll, lastRoll: roll, twisting: false }; setMode(s, side, 'grab', out); return; }
        const g = s.grab;
        if (!g.twisting && Math.abs(wrapDeg(roll - g.startRoll)) >= t.twistStartDeg) {
          g.twisting = true; setMode(s, side, 'twist', out);
        }
        if (g.twisting) {
          const d = wrapDeg(roll - g.lastRoll);
          g.lastRoll = roll;
          if (d !== 0) out.push({ kind: 'continuous', gesture: 'grabTwist', hand: side, delta: (t.invertTwist ? -d : d) / t.twistRangeDeg * t.sensitivity });
        }
        return;
      }
      if (s.grab) {
        const g = s.grab; s.grab = null;
        if (!g.twisting && nowMs - g.start <= t.tapMaxMs) out.push({ kind: 'trigger', gesture: 'grabTap', hand: side });
        s.swipeUntil = nowMs + t.swipeCooldownMs;        // opening the hand fast is not a swipe
      }

      // ---- pinch: drag a control ----
      if (isPinching(s, h)) {
        if (bothPinching) { s.pinch = null; setMode(s, side, 'twoHand', out); return; }
        if (!s.pinch) { s.pinch = { anchor: p.slice(), last: p.slice(), axis: null }; setMode(s, side, 'pinch', out); return; }
        const pc = s.pinch;
        if (!pc.axis) {
          const dx = p[0] - pc.anchor[0], dy = p[1] - pc.anchor[1];
          if (Math.hypot(dx, dy) >= t.axisLockMm) {
            pc.axis = Math.abs(dy) >= Math.abs(dx) ? 'y' : 'x';
            pc.last = pc.anchor.slice();                   // count the travel that decided the axis
          }
        }
        if (pc.axis === 'y') {
          const d = p[1] - pc.last[1];
          if (d) out.push({ kind: 'continuous', gesture: 'pinchVertical', hand: side, delta: d / t.pinchRangeMm * t.sensitivity });
        } else if (pc.axis === 'x') {
          const d = p[0] - pc.last[0];
          if (d) out.push({ kind: 'continuous', gesture: 'pinchHorizontal', hand: side, delta: d / t.pinchRangeMm * t.sensitivity });
        }
        if (pc.axis) pc.last = p.slice();
        return;
      }
      if (s.pinch || s.mode === 'twoHand') { s.pinch = null; s.swipeUntil = nowMs + t.swipeCooldownMs; }
      setMode(s, side, 'open', out);

      // ---- swipe: fast flick of an open hand ----
      if (nowMs < s.swipeUntil || h.grabStrength > 0.4 || h.pinchStrength > 0.5) return;
      const v = h.palmVelocity || [0, 0, 0];
      const ax = Math.abs(v[0]), ay = Math.abs(v[1]), az = Math.abs(v[2]);
      let gesture = null;
      if (ax >= t.swipeSpeed && ax >= t.swipeDominance * Math.max(ay, az)) gesture = v[0] > 0 ? 'swipeRight' : 'swipeLeft';
      else if (ay >= t.swipeSpeed && ay >= t.swipeDominance * Math.max(ax, az)) gesture = v[1] > 0 ? 'swipeUp' : 'swipeDown';
      if (gesture) {
        s.swipeUntil = nowMs + t.swipeCooldownMs;
        out.push({ kind: 'trigger', gesture, hand: side });
      }
    }

    function update(frame) {
      const out = [];
      const nowMs = (frame.timestamp || 0) / 1000;
      const seen = { left: null, right: null };
      (frame.hands || []).forEach(h => { if ((h.type === 'left' || h.type === 'right') && !seen[h.type]) seen[h.type] = h; });

      // both hands pinching: one shared control (crossfader by default)
      const bothPinching = !!(seen.left && seen.right &&
        isPinching(hands.left || fresh(), seen.left) && isPinching(hands.right || fresh(), seen.right));
      if (bothPinching) {
        const midX = (seen.left.palmPosition[0] + seen.right.palmPosition[0]) / 2;
        if (twoHand) {
          const d = midX - twoHand.midX;
          if (d) out.push({ kind: 'continuous', gesture: 'twoHandPinch', hand: 'both', delta: d / t.twoHandRangeMm * t.sensitivity });
        }
        twoHand = { midX };
      } else {
        twoHand = null;
      }

      ['left', 'right'].forEach(side => {
        if (seen[side]) handleOne(side, seen[side], nowMs, out, bothPinching);
        else if (hands[side]) { hands[side] = null; out.push({ kind: 'state', hand: side, mode: 'gone' }); }
      });
      return out;
    }

    function reset() { hands.left = hands.right = null; twoHand = null; }
    function setTuning(next) { Object.assign(t, next || {}); }

    return { update, reset, setTuning, tuning: t };
  }

  const GESTURES = {
    pinchVertical: { label: 'Pinch + move up/down', kind: 'continuous' },
    pinchHorizontal: { label: 'Pinch + move left/right', kind: 'continuous' },
    grabTwist: { label: 'Fist + twist (knob turn)', kind: 'continuous' },
    grabTap: { label: 'Quick fist (close and open)', kind: 'trigger' },
    swipeLeft: { label: 'Swipe left', kind: 'trigger' },
    swipeRight: { label: 'Swipe right', kind: 'trigger' },
    swipeUp: { label: 'Swipe up', kind: 'trigger' },
    swipeDown: { label: 'Swipe down', kind: 'trigger' },
    twoHandPinch: { label: 'Both hands pinch + move sideways', kind: 'continuous', twoHand: true },
  };

  return { createRecognizer, DEFAULT_TUNING, GESTURES, rollDeg };
});
