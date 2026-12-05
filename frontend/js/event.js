import { apiRequest } from './api.js';
import { getUser, isPlatformAdmin, requireAuth, renderAppShell } from './auth.js';
import { getRemainingSeconds, startCountdown, syncServerClock } from './countdown.js';
import {
  applyEventImage,
  confirmDialog,
  copyText,
  downloadBookingTicket,
  el,
  formatCurrency,
  formatEventDate,
  setButtonLoading,
  showToast,
} from './ui.js';

if (!requireAuth()) {
  throw new Error('Unauthorized');
}

renderAppShell({
  activeKey: 'events',
  pageTitle: 'Event Details & Seat Map',
  welcomeSubtitle: 'Select exact seats and confirm within the 2-minute hold window',
});

const params = new URLSearchParams(window.location.search);
const eventId = params.get('id');

const missingSection = document.getElementById('event-missing');
const skeletonSection = document.getElementById('event-skeleton');
const wrapperSection = document.getElementById('event-wrapper');

const evImageEl = document.getElementById('ev-image');
const evCategoryBadgeEl = document.getElementById('ev-category-badge');
const evDemoBadgeEl = document.getElementById('ev-demo-badge');
const evNameEl = document.getElementById('ev-name');
const evDescEl = document.getElementById('ev-description');
const evBadgeEl = document.getElementById('ev-status-badge');
const evDateEl = document.getElementById('ev-date');
const evEndDateEl = document.getElementById('ev-end-date');
const evVenueEl = document.getElementById('ev-venue');
const evLocationEl = document.getElementById('ev-location');
const evOrganiserEl = document.getElementById('ev-organiser');
const evTierListEl = document.getElementById('ev-tier-list');
const evAvailableEl = document.getElementById('ev-available');
const evCapacityEl = document.getElementById('ev-capacity');
const evConfirmedEl = document.getElementById('ev-confirmed');
const evHeldEl = document.getElementById('ev-held');
const segConfirmed = document.getElementById('ev-seg-confirmed');
const segHeld = document.getElementById('ev-seg-held');
const reconcileBadgeEl = document.getElementById('reconcile-badge');

const soldOutBanner = document.getElementById('sold-out-banner');
const holdForm = document.getElementById('hold-form');
const holdSubmitBtn = document.getElementById('hold-submit');
const selectedCountLabelEl = document.getElementById('selected-count-label');
const selectedSeatChipsEl = document.getElementById('selected-seat-chips');
const selectedEmptyHintEl = document.getElementById('selected-empty-hint');
const totalBookingPriceEl = document.getElementById('total-booking-price');
const clearSelectionBtn = document.getElementById('clear-selection-btn');
const maxHoldLabelEl = document.getElementById('max-hold-label');

const seatRowsEl = document.getElementById('seat-rows');
const seatCategoryTabsEl = document.getElementById('seat-category-tabs');
const seatRowPaginationEl = document.getElementById('seat-row-pagination');
const zoomOutBtn = document.getElementById('zoom-out-btn');
const zoomResetBtn = document.getElementById('zoom-reset-btn');
const zoomInBtn = document.getElementById('zoom-in-btn');

const activeHoldCard = document.getElementById('active-hold-card');
const holdSummaryEl = document.getElementById('hold-summary');
const holdSeatListEl = document.getElementById('hold-seat-list');
const holdIdemInfoEl = document.getElementById('hold-idem-info');
const holdCountdownEl = document.getElementById('hold-countdown');
const holdCountdownSrEl = document.getElementById('hold-countdown-sr');
const confirmHoldBtn = document.getElementById('confirm-hold-btn');
const cancelHoldBtn = document.getElementById('cancel-hold-btn');

const receiptBox = document.getElementById('booking-receipt');
const receiptCodeEl = document.getElementById('receipt-code');
const receiptSeatsEl = document.getElementById('receipt-seats');
const receiptAmountEl = document.getElementById('receipt-amount');
const receiptRefEl = document.getElementById('receipt-ref');
const copyRefBtn = document.getElementById('copy-ref-btn');
const downloadTicketBtn = document.getElementById('download-ticket-btn');

let currentEvent = null;
let activeHold = null;
let lastConfirmedBooking = null;
let countdownHandle = null;
let maxPerHold = 10;
let latestSeats = [];
let latestCategories = [];
let activeCategoryFilter = 'All';
let currentRowPage = 1;
const ROWS_PER_PAGE = 15;
let zoomScale = 1;
const selectedSeatCodes = new Set();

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
  const k = getIdempotencyStorageKey(holdId);
  let val = sessionStorage.getItem(k);
  if (!val) {
    val = generateUuid();
    sessionStorage.setItem(k, val);
  }
  return val;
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
    'M6 10V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v4M4 11a2 2 0 0 1 2 2v3h12v-3a2 2 0 1 1 4 0v5H2v-5a2 2 0 0 1 2-2ZM6 16v3M18 16v3'
  );
  svg.appendChild(path);
  return svg;
}

function getSelectedSeatObjects() {
  const byCode = new Map(latestSeats.map((s) => [s.seat_code, s]));
  const list = [];
  for (const code of selectedSeatCodes) {
    if (byCode.has(code)) list.push(byCode.get(code));
  }
  list.sort((a, b) => a.seat_index - b.seat_index);
  return list;
}

function syncSelectionSummary() {
  const chosen = getSelectedSeatObjects();
  const count = chosen.length;
  const totalCents = chosen.reduce((sum, s) => sum + (s.price_cents || 0), 0);

  selectedCountLabelEl.textContent = `${count} seat${count === 1 ? '' : 's'} selected`;
  totalBookingPriceEl.textContent = count > 0 ? formatCurrency(totalCents) : '—';
  clearSelectionBtn.classList.toggle('hidden', count === 0);
  selectedEmptyHintEl.classList.toggle('hidden', count > 0);

  selectedSeatChipsEl.textContent = '';
  for (const s of chosen) {
    selectedSeatChipsEl.appendChild(
      el('span', {
        className: 'seat-chip',
        text: `${s.seat_code} · ${s.category_name || 'General'} (${formatCurrency(s.price_cents || 0)})`,
      })
    );
  }

  const soldOut = currentEvent && currentEvent.available <= 0;
  holdSubmitBtn.disabled = count === 0 || soldOut;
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

function renderCategoryTabs() {
  seatCategoryTabsEl.textContent = '';
  const allBtn = el('button', {
    type: 'button',
    className: `filter-chip${activeCategoryFilter === 'All' ? ' active' : ''}`,
    text: `All Seats (${latestSeats.length.toLocaleString()})`,
    onClick: () => {
      activeCategoryFilter = 'All';
      currentRowPage = 1;
      renderCategoryTabs();
      renderSeatMap();
    },
  });
  seatCategoryTabsEl.appendChild(allBtn);

  for (const cat of latestCategories) {
    const btn = el('button', {
      type: 'button',
      className: `filter-chip${activeCategoryFilter === cat.name ? ' active' : ''}`,
      text: `${cat.name} · ${formatCurrency(cat.price_cents)}`,
      onClick: () => {
        activeCategoryFilter = cat.name;
        currentRowPage = 1;
        renderCategoryTabs();
        renderSeatMap();
      },
    });
    seatCategoryTabsEl.appendChild(btn);
  }
}

function renderSeatMap() {
  const filteredSeats =
    activeCategoryFilter === 'All'
      ? latestSeats
      : latestSeats.filter((s) => s.category_name === activeCategoryFilter);

  if (!filteredSeats.length) {
    seatRowsEl.textContent = '';
    seatRowsEl.appendChild(el('p', { className: 'muted small', text: 'No seats in this section.' }));
    seatRowPaginationEl.textContent = '';
    return;
  }

  const byRow = new Map();
  for (const seat of filteredSeats) {
    if (!byRow.has(seat.row_label)) byRow.set(seat.row_label, []);
    byRow.get(seat.row_label).push(seat);
  }

  const rowEntries = Array.from(byRow.entries());
  const totalPages = Math.max(1, Math.ceil(rowEntries.length / ROWS_PER_PAGE));
  if (currentRowPage > totalPages) currentRowPage = totalPages;
  const startRow = (currentRowPage - 1) * ROWS_PER_PAGE;
  const visibleRows = rowEntries.slice(startRow, startRow + ROWS_PER_PAGE);

  seatRowPaginationEl.textContent = '';
  if (totalPages > 1) {
    seatRowPaginationEl.append(
      el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        disabled: currentRowPage <= 1,
        text: 'Prev rows',
        onClick: () => {
          currentRowPage = Math.max(1, currentRowPage - 1);
          renderSeatMap();
        },
      }),
      el('span', {
        className: 'small muted',
        text: `Rows ${visibleRows[0]?.[0] || ''}–${visibleRows[visibleRows.length - 1]?.[0] || ''} (${currentRowPage}/${totalPages})`,
      }),
      el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        disabled: currentRowPage >= totalPages,
        text: 'Next rows',
        onClick: () => {
          currentRowPage = Math.min(totalPages, currentRowPage + 1);
          renderSeatMap();
        },
      })
    );
  }

  seatRowsEl.textContent = '';
  seatRowsEl.style.transform = zoomScale === 1 ? '' : `scale(${zoomScale})`;

  for (const [rowLabel, rowSeats] of visibleRows) {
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
        stateLabel = 'Active hold (yours)';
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
          title: `${seat.seat_code} (${seat.category_name || 'General'} · ${formatCurrency(seat.price_cents || 0)}) — ${stateLabel}`,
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
  evCategoryBadgeEl.textContent = ev.category || 'General';
  evDemoBadgeEl.classList.toggle('hidden', !ev.is_demo);
  evNameEl.textContent = ev.name;
  evDescEl.textContent = ev.description || 'Live limited-capacity event backed by atomic seat locks.';
  evDateEl.textContent = formatEventDate(ev.event_date);
  evEndDateEl.textContent = ev.end_date ? formatEventDate(ev.end_date) : 'Same day';
  evVenueEl.textContent = ev.venue || ev.location || 'Venue TBA';
  evLocationEl.textContent = ev.location || 'Location TBA';
  evOrganiserEl.textContent = ev.organiser_name || 'SeatOnce Organizer';

  evTierListEl.textContent = '';
  const tiers = Array.isArray(ev.seat_categories) ? ev.seat_categories : [];
  for (const t of tiers) {
    evTierListEl.appendChild(
      el('span', { className: 'tier-pill' }, [
        el('span', { className: 'tier-dot', style: `background: ${t.color || '#F47B35'};` }),
        el('span', { text: `${t.name}: ${formatCurrency(t.price_cents)}` }),
      ])
    );
  }

  evAvailableEl.textContent = ev.available.toLocaleString();
  evCapacityEl.textContent = ev.capacity.toLocaleString();
  evConfirmedEl.textContent = ev.confirmed.toLocaleString();
  evHeldEl.textContent = ev.active_holds.toLocaleString();

  if (ev.available <= 0) {
    evBadgeEl.className = 'badge badge-danger';
    evBadgeEl.textContent = 'SOLD OUT';
  } else if (ev.available / ev.capacity < 0.2) {
    evBadgeEl.className = 'badge badge-warning';
    evBadgeEl.textContent = 'Almost full';
  } else {
    evBadgeEl.className = 'badge badge-success';
    evBadgeEl.textContent = `${ev.available.toLocaleString()} seats available`;
  }

  const cap = Math.max(1, ev.capacity);
  const confirmedPct = Math.min(100, (ev.confirmed / cap) * 100);
  const heldPct = Math.min(100 - confirmedPct, (ev.active_holds / cap) * 100);
  segConfirmed.style.width = `${confirmedPct}%`;
  segHeld.style.width = `${heldPct}%`;

  const soldOut = ev.available <= 0;
  soldOutBanner.classList.toggle('hidden', !soldOut);
  syncSelectionSummary();
}

function renderReconcile(rec) {
  if (rec.balanced) {
    reconcileBadgeEl.className = 'badge badge-success';
    reconcileBadgeEl.textContent = 'Books balanced';
  } else {
    reconcileBadgeEl.className = 'badge badge-danger';
    reconcileBadgeEl.textContent = 'Reconcile mismatch';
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
  holdSummaryEl.textContent = `You are holding ${hold.seats} seat${hold.seats === 1 ? '' : 's'} (${formatCurrency(hold.total_amount_cents || 0)}) — confirm within 2 minutes.`;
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
      if (srUpdate) holdCountdownSrEl.textContent = srUpdate;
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
  const ev = await apiRequest(`/api/events/${encodeURIComponent(eventId)}`);
  renderEvent(ev);
}

async function loadSeats() {
  const data = await apiRequest(`/api/events/${encodeURIComponent(eventId)}/seats`);
  if (data.server_time) syncServerClock(data.server_time);
  maxPerHold = data.max_per_hold || 10;
  maxHoldLabelEl.textContent = `Max ${maxPerHold} seats per hold · ${Math.round((data.hold_ttl_seconds || 120) / 60)} min active hold`;
  latestSeats = data.seats || [];
  latestCategories = data.seat_categories || [];

  const availSet = new Set(latestSeats.filter((s) => s.status === 'available').map((s) => s.seat_code));
  for (const code of Array.from(selectedSeatCodes)) {
    if (!availSet.has(code)) selectedSeatCodes.delete(code);
  }

  renderCategoryTabs();
  renderSeatMap();
  syncSelectionSummary();
}

async function loadReconcile() {
  const user = getUser();
  const canReconcile =
    currentEvent &&
    (isPlatformAdmin() || (user?.role === 'ORGANIZER' && currentEvent.organiser_id === user?.id));
  if (!canReconcile) {
    reconcileBadgeEl.classList.add('hidden');
    return;
  }
  reconcileBadgeEl.classList.remove('hidden');
  const rec = await apiRequest(`/api/events/${encodeURIComponent(eventId)}/reconcile`);
  renderReconcile(rec);
}

async function loadExistingHold() {
  const data = await apiRequest('/api/my/reservations');
  const existing = (data.reservations || []).find(
    (r) => r.event_id === eventId && r.status === 'held' && r.remaining_ttl_seconds > 0
  );
  if (existing) showActiveHold(existing);
}

async function refreshEventState() {
  try {
    await Promise.all([loadEvent(), loadSeats(), loadReconcile()]);
  } catch {
    // Silent background polling
  }
}

zoomOutBtn.addEventListener('click', () => {
  zoomScale = Math.max(0.75, Number((zoomScale - 0.1).toFixed(2)));
  zoomResetBtn.textContent = `${Math.round(zoomScale * 100)}%`;
  renderSeatMap();
});

zoomResetBtn.addEventListener('click', () => {
  zoomScale = 1;
  zoomResetBtn.textContent = '100%';
  renderSeatMap();
});

zoomInBtn.addEventListener('click', () => {
  zoomScale = Math.min(1.35, Number((zoomScale + 0.1).toFixed(2)));
  zoomResetBtn.textContent = `${Math.round(zoomScale * 100)}%`;
  renderSeatMap();
});

clearSelectionBtn.addEventListener('click', () => {
  selectedSeatCodes.clear();
  renderSeatMap();
  syncSelectionSummary();
});

holdForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const seatIds = getSelectedSeatObjects().map((s) => s.seat_code);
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
    const hold = await apiRequest(`/api/events/${encodeURIComponent(eventId)}/holds`, {
      method: 'POST',
      body: JSON.stringify({ seat_ids: seatIds }),
    });
    selectedSeatCodes.clear();
    receiptBox.classList.add('hidden');
    showActiveHold(hold);
    showToast(`Held ${hold.seats} seat(s): ${hold.seat_ids.join(', ')}`, 'success');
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
  const key = getOrCreateIdempotencyKey(activeHold.id);
  holdIdemInfoEl.textContent = `Idempotency-Key: ${key}`;

  setButtonLoading(confirmHoldBtn, true, 'Confirming...');
  try {
    const booking = await apiRequest(`/api/reservations/${encodeURIComponent(activeHold.id)}/confirm`, {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
    });
    lastConfirmedBooking = {
      ...booking,
      event_name: currentEvent?.name,
      event_date: currentEvent?.event_date,
      venue: currentEvent?.venue,
      location: currentEvent?.location,
    };
    stopHoldCountdown();
    activeHoldCard.classList.add('hidden');
    activeHold = null;

    receiptCodeEl.textContent = booking.booking_code || '';
    receiptRefEl.textContent = `Reservation UUID: ${booking.id}`;
    receiptSeatsEl.textContent =
      Array.isArray(booking.seat_ids) && booking.seat_ids.length > 0
        ? `Confirmed seats: ${booking.seat_ids.join(', ')}`
        : `${booking.seats} seat(s) confirmed`;
    receiptAmountEl.textContent = `Confirmed booking value: ${formatCurrency(booking.total_amount_cents || 0)} (No online payment required)`;
    receiptBox.classList.remove('hidden');
    showToast('Booking confirmed!', 'success');
    await refreshEventState();
  } catch (err) {
    showToast(err.message, 'error');
    if (err.status === 410 || getRemainingSeconds(activeHold.expires_at) <= 0) {
      confirmHoldBtn.disabled = true;
      await refreshEventState();
    }
  } finally {
    setButtonLoading(confirmHoldBtn, false);
  }
});

cancelHoldBtn.addEventListener('click', async () => {
  if (!activeHold) return;
  const ok = await confirmDialog({
    title: 'Cancel hold?',
    message: `Release ${activeHold.seats} held seat${activeHold.seats === 1 ? '' : 's'} immediately?`,
    confirmText: 'Cancel hold',
    cancelText: 'Keep hold',
    danger: true,
  });
  if (!ok) return;

  setButtonLoading(cancelHoldBtn, true, 'Cancelling...');
  try {
    await apiRequest(`/api/reservations/${encodeURIComponent(activeHold.id)}/cancel`, {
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
  const ref = lastConfirmedBooking?.booking_code || lastConfirmedBooking?.id || '';
  if (ref) copyText(ref);
});

downloadTicketBtn.addEventListener('click', () => {
  if (lastConfirmedBooking) {
    downloadBookingTicket(lastConfirmedBooking, getUser());
  }
});

async function init() {
  if (!eventId) {
    skeletonSection.classList.add('hidden');
    missingSection.classList.remove('hidden');
    return;
  }

  try {
    await loadEvent();
    await Promise.all([loadSeats(), loadReconcile(), loadExistingHold()]);
    skeletonSection.classList.add('hidden');
    wrapperSection.classList.remove('hidden');
    setInterval(refreshEventState, 4000);
  } catch (err) {
    skeletonSection.classList.add('hidden');
    if (err.status === 404 || err.status === 400) {
      missingSection.classList.remove('hidden');
    } else {
      showToast(err.message, 'error');
    }
  }
}

init();
