let serverClockOffsetMs = 0;

export function syncServerClock(serverTimeIso) {
  if (!serverTimeIso) return;
  const serverMs = Date.parse(serverTimeIso);
  if (!Number.isNaN(serverMs)) {
    serverClockOffsetMs = serverMs - Date.now();
  }
}

export function getRemainingSeconds(expiresAtIso) {
  const expMs = Date.parse(expiresAtIso);
  if (Number.isNaN(expMs)) return 0;
  const approxServerNow = Date.now() + serverClockOffsetMs;
  return Math.max(0, Math.ceil((expMs - approxServerNow) / 1000));
}

export function formatMmSs(totalSeconds) {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function getCountdownState(seconds) {
  if (seconds <= 0) return 'expired';
  if (seconds < 15) return 'danger';
  if (seconds < 60) return 'warning';
  return 'normal';
}

/**
 * Starts a server-synced ticking countdown.
 * Fires onTick every ~250ms and onExpire once when remaining seconds reaches 0.
 * Provides srText updated only every 10s so screen readers are not flooded.
 */
export function startCountdown({ expiresAt, serverTime, onTick, onExpire }) {
  if (serverTime) syncServerClock(serverTime);

  let expiredFired = false;
  let lastSrBucket = -1;

  function tick() {
    const remaining = getRemainingSeconds(expiresAt);
    const state = getCountdownState(remaining);
    const formatted = remaining > 0 ? formatMmSs(remaining) : 'Hold expired';

    const bucket = Math.floor(remaining / 10);
    let srUpdate = null;
    if (remaining <= 0) {
      srUpdate = 'Hold expired';
    } else if (bucket !== lastSrBucket) {
      lastSrBucket = bucket;
      srUpdate = `${remaining} seconds remaining to confirm hold`;
    }

    if (typeof onTick === 'function') {
      onTick({ remaining, formatted, state, srUpdate });
    }

    if (remaining <= 0 && !expiredFired) {
      expiredFired = true;
      clearInterval(timer);
      if (typeof onExpire === 'function') {
        onExpire();
      }
    }
  }

  tick();
  const timer = setInterval(tick, 250);

  return {
    stop() {
      clearInterval(timer);
    },
  };
}
