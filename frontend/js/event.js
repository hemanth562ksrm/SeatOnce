import { apiRequest } from './api.js';
import { getUser, isAdmin, requireAuth, renderNavbar } from './auth.js';
import { getRemainingSeconds, startCountdown, syncServerClock } from './countdown.js';
import {
  applyEventImage,
  confirmDialog,
  copyText,
  el,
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
const wrapperEl = document.getElementById('event-wrapper');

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
const selectedCountLabel = document.getElementById('selected-count-label');
const selectedChipsEl = document.getElementById('selected-seat-chips');
const selectedEmptyHint = document.getElementById('selected-empty-hint');
const clearSelectionBtn = document.getElementById('clear-selection-btn');
const holdSubmitBtn = document.getElementById('hold-submit');

const activeHoldCard = document.getElementById('active-hold-card');
const holdCountdownEl = document.getElementById('hold-countdown');
const holdCountdownSrEl = document.getElementById('hold-countdown-sr');
const holdSummaryEl = document.getElementById('hold-summary');
const holdSeatListEl = document.getElementById('hold-seat-list');
const holdIdemInfoEl = document.getElementById('hold-idem-info');
const confirmHoldBtn = document.getElementById('confirm-hold-btn');
const cancelHoldBtn = document.getElementById('cancel-hold-btn');

const receiptBox = document.getElementById('booking-receipt');
const receiptSeatsEl = document.getElementById('receipt-seats');
const receiptRefEl = document.getElementById('receipt-ref');
const copyRefBtn = document.getElementById('copy-ref-btn');

const maxHoldLabelEl = document.getElementById('max-hold-label');
const seatRowsEl = document.getElementById('seat-rows');

let currentEvent = null;
let latestSeats = [];
let maxPerHold = 10;
const selectedSeatCodes = new Set();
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

function createArmchairIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute(
    'd',
    'M6 10V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v4M4 10h16a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1ZM6 16v3M18 16v3'
  );
  svg.appendChild(path);
  return svg;
}

function getOrderedSelectedSeats() {
  const indexMap = new Map(latestSeats.map((s) => [s.seat_code, s.seat_index]));
  return Array.from(selectedSeatCodes).sort(
    (a, b) => (indexMap.get(a) || 0) - (indexMap.get(b) || 0)
  );
}

function syncSelectionSummary() {
  const soldOut = currentEvent ? currentEvent.available <= 0 : false;
  soldOutBanner.classList.toggle('hidden', !soldOut);

  const ordered = getOrderedSelectedSeats();
  selectedCountLabel.textContent = `${ordered.length} seat${ordered.length === 1 ? '' : 's'} selected`;
  clearSelectionBtn.classList.toggle('hidden', ordered.length === 0);
  selectedEmptyHint.classList.toggle('hidden', ordered.length > 0);
  selectedEmptyHint.textContent = soldOut
    ? 'No seats available to select.'
    : `Click available (blue) seats in the theatre map below to select up to ${maxPerHold} seats.`;

  selectedChipsEl.textContent = '';
  for (const code of ordered) {
    selectedChipsEl.appendChild(el('span', { className: 'seat-chip', text: code }));
  }

  if (!holdSubmitBtn.querySelector('.spinner')) {
    holdSubmitBtn.disabled = soldOut || ordered.length === 0;
  }
}

function toggleSeatSelection(seat) {
  if (seat.status !== 'available') return;

  if (selectedSeatCodes.has(seat.seat_code)) {
    selectedSeatCodes.delete(seat.seat_code);
  } else {
    if (selectedSeatCodes.size >= maxPerHold) {
      showToast(`You can select at most ${maxPerHold} seats per hold.`, 'error');
      return;
    }
    selectedSeatCodes.add(seat.seat_code);
  }

  renderSeatMap();
  syncSelectionSummary();
}

function renderSeatMap() {
  const byRow = new Map();
  for (const seat of latestSeats) {
    if (!byRow.has(seat.row_label)) byRow.set(seat.row_label, []);
    byRow.get(seat.row_label).push(seat);
  }

  seatRowsEl.textContent = '';
  for (const [rowLabel, rowSeats] of byRow.entries()) {
    const rowBtns = [];
    for (const seat of rowSeats) {
      const isSelected = seat.status === 'available' && selectedSeatCodes.has(seat.seat_code);
      let cls = 'seat-btn';
      let disabled = false;
      let stateLabel = 'Available';

      if (isSelected) {
        cls += ' seat-selected';
        stateLabel = 'Selected by you';
      } else if (seat.status === 'available') {
        cls += ' seat-available';
        stateLabel = 'Available';
      } else if (seat.status === 'held_by_me') {
        cls += ' seat-held-by-me';
        disabled = true;
        stateLabel = 'Held by you';
      } else if (seat.status === 'held_by_other') {
        cls += ' seat-held-by-other';
        disabled = true;
        stateLabel = 'Temporarily held by another user';
      } else if (seat.status === 'booked') {
        cls += ' seat-booked';
        disabled = true;
        stateLabel = 'Booked';
      } else {
        cls += ' seat-disabled';
        disabled = true;
        stateLabel = 'Disabled';
      }

      const btn = el(
        'button',
        {
          type: 'button',
          className: cls,
          disabled,
          title: `${seat.seat_code} — ${stateLabel}`,
          'aria-label': `Seat ${seat.seat_code}, ${stateLabel}`,
          'aria-pressed': seat.status === 'available' ? String(isSelected) : undefined,
        },
        [createArmchairIcon(), el('span', { text: seat.seat_code })]
      );

      if (seat.status === 'available') {
        btn.addEventListener('click', () => toggleSeatSelection(seat));
      }

      rowBtns.push(btn);
    }

    seatRowsEl.appendChild(
      el('div', { className: 'seat-row' }, [
        el('span', { className: 'seat-row-label', text: rowLabel }),
        el('div', { className: 'seat-row-seats' }, rowBtns),
      ])
    );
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

  syncSelectionSummary();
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
  holdSummaryEl.textContent = `You are holding ${hold.seats} seat${hold.seats === 1 ? '' : 's'} — confirm within 2 minutes before automatic release.`;
  holdSeatListEl.textContent =
    Array.isArray(hold.seat_ids) && hold.seat_ids.length > 0
      ? `Seats: ${hold.seat_ids.join(', ')}`
      : '';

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

async function loadSeats() {
  const data = await apiRequest(`/events/${encodeURIComponent(eventId)}/seats`);
  if (data.server_time) syncServerClock(data.server_time);
  maxPerHold = data.max_per_hold || 10;
  maxHoldLabelEl.textContent = `Max ${maxPerHold} seats per hold`;
  latestSeats = data.seats || [];

  // Prune any previously selected seats that are no longer available
  const availSet = new Set(latestSeats.filter((s) => s.status === 'available').map((s) => s.seat_code));
  for (const code of Array.from(selectedSeatCodes)) {
    if (!availSet.has(code)) {
      selectedSeatCodes.delete(code);
    }
  }

  renderSeatMap();
  syncSelectionSummary();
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
    await Promise.all([loadEvent(), loadSeats(), loadReconcile()]);
  } catch {
    // Silent polling errors do not disrupt user
  }
}

clearSelectionBtn.addEventListener('click', () => {
  selectedSeatCodes.clear();
  renderSeatMap();
  syncSelectionSummary();
});

holdForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const seatIds = getOrderedSelectedSeats();
  if (seatIds.length === 0) {
    showToast('Select at least 1 available seat first.', 'error');
    return;
  }
  if (seatIds.length > maxPerHold) {
    showToast(`You can hold at most ${maxPerHold} seats at once.`, 'error');
    return;
  }

  setButtonLoading(holdSubmitBtn, true, 'Holding...');
  try {
    const hold = await apiRequest(`/events/${encodeURIComponent(eventId)}/hold`, {
      method: 'POST',
      body: JSON.stringify({ seat_ids: seatIds }),
    });
    selectedSeatCodes.clear();
    receiptBox.classList.add('hidden');
    showActiveHold(hold);
    showToast(`Held seats: ${hold.seat_ids.join(', ')}`, 'success');
    await refreshEventState();
  } catch (err) {
    showToast(err.message, 'error');
    await refreshEventState();
  } finally {
    setButtonLoading(holdSubmitBtn, false);
    syncSelectionSummary();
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
    receiptSeatsEl.textContent =
      Array.isArray(booking.seat_ids) && booking.seat_ids.length > 0
        ? `Booked seats: ${booking.seat_ids.join(', ')}`
        : `${booking.seats} seat(s) booked`;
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
    message: `Release ${activeHold.seats} held seat${activeHold.seats === 1 ? '' : 's'} back to the theatre pool?`,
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
    await Promise.all([loadSeats(), loadReconcile(), loadExistingHold()]);
    skeletonEl.classList.add('hidden');
    wrapperEl.classList.remove('hidden');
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
