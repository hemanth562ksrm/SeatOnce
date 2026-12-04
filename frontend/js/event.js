import { apiRequest } from './api.js';
import { getUser, isAdmin, requireAuth, renderNavbar } from './auth.js';
import { getRemainingSeconds, startCountdown, syncServerClock } from './countdown.js';
import {
  applyEventImage,
  confirmDialog,
  copyText,
  formatEventDate,
  setButtonLoading,
  showToast,
} from './ui.js';

if (!requireAuth()) {
  throw new Error('Unauthorized');
}

renderNavbar('events');

const params = new URLSearchParams(window.location.search);
const eventId = params.get('id');

const missingEl = document.getElementById('event-missing');
const skeletonEl = document.getElementById('event-skeleton');
const contentEl = document.getElementById('event-content');

const evImageEl = document.getElementById('ev-image');
const evNameEl = document.getElementById('ev-name');
const evDateEl = document.getElementById('ev-date');
const evLocationEl = document.getElementById('ev-location');
const evBadgeEl = document.getElementById('ev-status-badge');
const evAvailableEl = document.getElementById('ev-available');
const evCapacityEl = document.getElementById('ev-capacity');
const evConfirmedEl = document.getElementById('ev-confirmed');
const evHeldEl = document.getElementById('ev-held');
const segConfirmedEl = document.getElementById('ev-seg-confirmed');
const segHeldEl = document.getElementById('ev-seg-held');
const confirmedTextEl = document.getElementById('ev-confirmed-text');
const heldTextEl = document.getElementById('ev-held-text');
const freeTextEl = document.getElementById('ev-free-text');
const reconcileBadgeEl = document.getElementById('reconcile-badge');

const holdForm = document.getElementById('hold-form');
const soldOutBanner = document.getElementById('sold-out-banner');
const seatInput = document.getElementById('seat-count');
const seatMinusBtn = document.getElementById('seat-minus');
const seatPlusBtn = document.getElementById('seat-plus');
const seatHelperEl = document.getElementById('seat-helper');
const holdSubmitBtn = document.getElementById('hold-submit');

const activeHoldCard = document.getElementById('active-hold-card');
const holdCountdownEl = document.getElementById('hold-countdown');
const holdCountdownSrEl = document.getElementById('hold-countdown-sr');
const holdSummaryEl = document.getElementById('hold-summary');
const holdIdemInfoEl = document.getElementById('hold-idem-info');
const confirmHoldBtn = document.getElementById('confirm-hold-btn');
const cancelHoldBtn = document.getElementById('cancel-hold-btn');

const receiptBox = document.getElementById('booking-receipt');
const receiptRefEl = document.getElementById('receipt-ref');
const copyRefBtn = document.getElementById('copy-ref-btn');

let currentEvent = null;
let activeHold = null;
let countdownHandle = null;
let lastBookingRef = '';
let pollTimer = null;

function generateUuid() {
  if (window.crypto && typeof window.crypto.randomUUID === 'function') {
    return window.crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function getIdempotencyStorageKey(holdId) {
  return `seatonce_idem_${holdId}`;
}

function getStoredIdempotencyKey(holdId) {
  return sessionStorage.getItem(getIdempotencyStorageKey(holdId));
}

function getOrCreateIdempotencyKey(holdId) {
  const storageKey = getIdempotencyStorageKey(holdId);
  let key = sessionStorage.getItem(storageKey);
  if (!key) {
    key = generateUuid();
    sessionStorage.setItem(storageKey, key);
  }
  return key;
}

function getSeatMax() {
  if (!currentEvent) return 10;
  return Math.max(1, Math.min(10, currentEvent.available));
}

function clampSeats(value) {
  const max = getSeatMax();
  const n = Math.floor(Number(value) || 1);
  return Math.max(1, Math.min(max, n));
}

function syncStepperUi() {
  if (!currentEvent) return;
  const soldOut = currentEvent.available <= 0;
  const max = Math.min(10, Math.max(0, currentEvent.available));

  soldOutBanner.classList.toggle('hidden', !soldOut);
  seatInput.disabled = soldOut;
  seatMinusBtn.disabled = soldOut || Number(seatInput.value) <= 1;
  seatPlusBtn.disabled = soldOut || Number(seatInput.value) >= max;

  if (!holdSubmitBtn.querySelector('.spinner')) {
    holdSubmitBtn.disabled = soldOut;
  }

  if (soldOut) {
    seatHelperEl.textContent = 'No seats left to hold.';
  } else {
    const val = clampSeats(seatInput.value);
    seatInput.value = String(val);
    seatInput.max = String(max);
    seatHelperEl.textContent = `You are selecting ${val} seat${val === 1 ? '' : 's'} (max ${max} per hold).`;
  }
}

function renderEvent(ev) {
  currentEvent = ev;
  if (ev.server_time) syncServerClock(ev.server_time);

  applyEventImage(evImageEl, ev.image_url, ev.name);
  evNameEl.textContent = ev.name;
  evDateEl.textContent = formatEventDate(ev.event_date);
  evLocationEl.textContent = ev.location || 'Location TBA';
  evAvailableEl.textContent = String(ev.available);
  evCapacityEl.textContent = String(ev.capacity);
  evConfirmedEl.textContent = String(ev.confirmed);
  evHeldEl.textContent = String(ev.active_holds);

  if (ev.available <= 0) {
    evBadgeEl.className = 'badge badge-danger';
    evBadgeEl.textContent = 'SOLD OUT';
  } else if (ev.available / ev.capacity < 0.2) {
    evBadgeEl.className = 'badge badge-warning';
    evBadgeEl.textContent = 'Almost full';
  } else {
    evBadgeEl.className = 'badge badge-success';
    evBadgeEl.textContent = 'Available';
  }

  const cap = Math.max(1, ev.capacity);
  const confirmedPct = Math.min(100, (ev.confirmed / cap) * 100);
  const heldPct = Math.min(100 - confirmedPct, (ev.active_holds / cap) * 100);
  segConfirmedEl.style.width = `${confirmedPct}%`;
  segHeldEl.style.width = `${heldPct}%`;

  confirmedTextEl.textContent = `${ev.confirmed} confirmed`;
  heldTextEl.textContent = `${ev.active_holds} held`;
  freeTextEl.textContent = `${ev.available} available`;

  syncStepperUi();
}

function renderReconcile(rec) {
  if (rec.balanced) {
    reconcileBadgeEl.className = 'badge badge-success';
    reconcileBadgeEl.textContent = `Books balanced (${rec.capacity} = ${rec.confirmed} + ${rec.active_holds} + ${rec.available})`;
  } else {
    reconcileBadgeEl.className = 'badge badge-danger';
    reconcileBadgeEl.textContent = 'Books unbalanced';
  }
}

function stopHoldCountdown() {
  if (countdownHandle) {
    countdownHandle.stop();
    countdownHandle = null;
  }
}

function showActiveHold(hold) {
  activeHold = hold;
  stopHoldCountdown();

  if (!hold) {
    activeHoldCard.classList.add('hidden');
    return;
  }

  activeHoldCard.classList.remove('hidden');
  holdSummaryEl.textContent = `You are holding ${hold.seats} seat${hold.seats === 1 ? '' : 's'}`;

  const existingKey = getStoredIdempotencyKey(hold.id);
  holdIdemInfoEl.textContent = existingKey
    ? `Idempotency-Key: ${existingKey}`
    : 'A unique Idempotency-Key is saved when you click Confirm.';

  countdownHandle = startCountdown({
    expiresAt: hold.expires_at,
    serverTime: hold.server_time,
    onTick: ({ remaining, formatted, state, srUpdate }) => {
      holdCountdownEl.textContent = formatted;
      holdCountdownEl.className = 'countdown-pill';
      if (state === 'warning') holdCountdownEl.classList.add('warning');
      if (state === 'danger') holdCountdownEl.classList.add('danger');
      if (state === 'expired') holdCountdownEl.classList.add('expired');

      if (srUpdate) {
        holdCountdownSrEl.textContent = srUpdate;
      }

      if (remaining <= 0) {
        confirmHoldBtn.disabled = true;
      } else if (!confirmHoldBtn.querySelector('.spinner')) {
        confirmHoldBtn.disabled = false;
      }
    },
    onExpire: async () => {
      confirmHoldBtn.disabled = true;
      await refreshEventState();
    },
  });
}

async function loadEvent() {
  const ev = await apiRequest(`/events/${encodeURIComponent(eventId)}`);
  renderEvent(ev);
}

async function loadReconcile() {
  const user = getUser();
  if (!isAdmin() || !currentEvent || currentEvent.organiser_id !== user?.id) {
    reconcileBadgeEl.classList.add('hidden');
    return;
  }
  reconcileBadgeEl.classList.remove('hidden');
  const rec = await apiRequest(`/events/${encodeURIComponent(eventId)}/reconcile`);
  renderReconcile(rec);
}

async function loadExistingHold() {
  const data = await apiRequest('/me/reservations');
  const existing = (data.reservations || []).find(
    (r) => r.event_id === eventId && r.status === 'held' && r.remaining_ttl_seconds > 0
  );
  if (existing) {
    showActiveHold(existing);
  }
}

async function refreshEventState() {
  try {
    await Promise.all([loadEvent(), loadReconcile()]);
  } catch {
    // Silent polling errors do not disrupt user
  }
}

seatMinusBtn.addEventListener('click', () => {
  seatInput.value = String(clampSeats(Number(seatInput.value) - 1));
  syncStepperUi();
});

seatPlusBtn.addEventListener('click', () => {
  seatInput.value = String(clampSeats(Number(seatInput.value) + 1));
  syncStepperUi();
});

seatInput.addEventListener('input', () => {
  syncStepperUi();
});

holdForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const seats = clampSeats(seatInput.value);
  seatInput.value = String(seats);

  setButtonLoading(holdSubmitBtn, true, 'Holding...');
  try {
    const hold = await apiRequest(`/events/${encodeURIComponent(eventId)}/hold`, {
      method: 'POST',
      body: JSON.stringify({ seats }),
    });
    receiptBox.classList.add('hidden');
    showActiveHold(hold);
    showToast(`Held ${hold.seats} seat${hold.seats === 1 ? '' : 's'}!`, 'success');
    await refreshEventState();
  } catch (err) {
    showToast(err.message, 'error');
    await refreshEventState();
  } finally {
    setButtonLoading(holdSubmitBtn, false);
    syncStepperUi();
  }
});

confirmHoldBtn.addEventListener('click', async () => {
  if (!activeHold) return;
  const hold = activeHold;
  const key = getOrCreateIdempotencyKey(hold.id);
  holdIdemInfoEl.textContent = `Idempotency-Key: ${key}`;

  setButtonLoading(confirmHoldBtn, true, 'Confirming...');
  try {
    const booking = await apiRequest(`/holds/${encodeURIComponent(hold.id)}/confirm`, {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
    });
    stopHoldCountdown();
    activeHold = null;
    activeHoldCard.classList.add('hidden');

    lastBookingRef = booking.id;
    receiptRefEl.textContent = `Reference: ${booking.id}`;
    receiptBox.classList.remove('hidden');
    showToast('Booking confirmed!', 'success');
    await refreshEventState();
  } catch (err) {
    showToast(err.message, 'error');
    if (err.status === 410) {
      stopHoldCountdown();
      holdCountdownEl.textContent = 'Hold expired';
      holdCountdownEl.className = 'countdown-pill expired';
      confirmHoldBtn.disabled = true;
    }
    await refreshEventState();
  } finally {
    setButtonLoading(confirmHoldBtn, false);
    if (activeHold && getRemainingSeconds(activeHold.expires_at) <= 0) {
      confirmHoldBtn.disabled = true;
    }
  }
});

cancelHoldBtn.addEventListener('click', async () => {
  if (!activeHold) return;
  const confirmed = await confirmDialog({
    title: 'Cancel this hold?',
    message: `Release ${activeHold.seats} held seat${activeHold.seats === 1 ? '' : 's'} back to the event pool?`,
    confirmText: 'Cancel hold',
    cancelText: 'Keep hold',
    danger: true,
  });
  if (!confirmed) return;

  const hold = activeHold;
  setButtonLoading(cancelHoldBtn, true, 'Cancelling...');
  try {
    await apiRequest(`/reservations/${encodeURIComponent(hold.id)}/cancel`, {
      method: 'POST',
    });
    stopHoldCountdown();
    activeHold = null;
    activeHoldCard.classList.add('hidden');
    showToast('Hold cancelled.', 'success');
    await refreshEventState();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    setButtonLoading(cancelHoldBtn, false);
  }
});

copyRefBtn.addEventListener('click', () => {
  if (lastBookingRef) copyText(lastBookingRef);
});

async function init() {
  if (!eventId) {
    skeletonEl.classList.add('hidden');
    missingEl.classList.remove('hidden');
    return;
  }

  try {
    await loadEvent();
    await Promise.all([loadReconcile(), loadExistingHold()]);
    skeletonEl.classList.add('hidden');
    contentEl.classList.remove('hidden');
    pollTimer = setInterval(refreshEventState, 4000);
  } catch (err) {
    skeletonEl.classList.add('hidden');
    if (err.status === 404 || err.status === 400) {
      missingEl.classList.remove('hidden');
    } else {
      showToast(err.message, 'error');
    }
  }
}

window.addEventListener('beforeunload', () => {
  if (pollTimer) clearInterval(pollTimer);
  stopHoldCountdown();
});

init();
