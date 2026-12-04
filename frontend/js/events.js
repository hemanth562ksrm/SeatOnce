import { apiRequest } from './api.js';
import { isAdmin, requireAuth, renderNavbar } from './auth.js';
import { getRemainingSeconds, startCountdown, syncServerClock } from './countdown.js';
import {
  confirmDialog,
  el,
  renderEmptyState,
  renderSkeletonGrid,
  setButtonLoading,
  showToast,
} from './ui.js';

if (!requireAuth()) {
  throw new Error('Unauthorized');
}

renderNavbar('events');

const createCta = document.getElementById('create-event-cta');
if (createCta && isAdmin()) {
  createCta.classList.remove('hidden');
}

const grid = document.getElementById('events-grid');
let hasLoadedOnce = false;
const cardCountdowns = new Map(); // eventId -> { holdId, stop }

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

function getOrCreateIdempotencyKey(holdId) {
  const storageKey = `seatonce_idem_${holdId}`;
  let key = sessionStorage.getItem(storageKey);
  if (!key) {
    key = generateUuid();
    sessionStorage.setItem(storageKey, key);
  }
  return key;
}

function getAvailabilityBadge(ev) {
  if (ev.available <= 0) {
    return { text: 'Sold out', cls: 'badge badge-danger' };
  }
  if (ev.available / ev.capacity < 0.2) {
    return { text: 'Almost full', cls: 'badge badge-warning' };
  }
  return { text: 'Available', cls: 'badge badge-success' };
}

function calcWidths(ev) {
  const cap = Math.max(1, ev.capacity);
  const confirmedPct = Math.min(100, (ev.confirmed / cap) * 100);
  const heldPct = Math.min(100 - confirmedPct, (ev.active_holds / cap) * 100);
  return { confirmedPct: `${confirmedPct}%`, heldPct: `${heldPct}%` };
}

function stopCardCountdown(eventId) {
  const entry = cardCountdowns.get(eventId);
  if (entry) {
    entry.stop();
    cardCountdowns.delete(eventId);
  }
}

function updateCardHoldStrip(card, ev, activeHold) {
  const slot = card.querySelector('[data-field="holdSlot"]');
  const existing = cardCountdowns.get(ev.id);

  if (!activeHold) {
    stopCardCountdown(ev.id);
    slot.textContent = '';
    slot.classList.add('hidden');
    return;
  }

  // Keep existing ticking countdown DOM if same hold is still active
  if (existing && existing.holdId === activeHold.id && slot.firstChild) {
    return;
  }

  stopCardCountdown(ev.id);
  slot.textContent = '';
  slot.classList.remove('hidden');

  const pill = el('span', { className: 'countdown-pill small', 'aria-live': 'off', text: '00:00' });
  const srSpan = el('span', { className: 'sr-only', 'aria-live': 'polite' });

  const confirmBtn = el('button', {
    type: 'button',
    className: 'btn btn-primary btn-sm',
    text: 'Confirm booking',
  });
  const cancelBtn = el('button', {
    type: 'button',
    className: 'btn btn-secondary btn-sm',
    text: 'Cancel hold',
  });

  confirmBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const key = getOrCreateIdempotencyKey(activeHold.id);
    setButtonLoading(confirmBtn, true, 'Confirming...');
    try {
      const booking = await apiRequest(`/holds/${encodeURIComponent(activeHold.id)}/confirm`, {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
      });
      stopCardCountdown(ev.id);
      showToast(`Booking confirmed! Ref: ${booking.id}`, 'success');
      await loadEvents({ silent: true });
    } catch (err) {
      showToast(err.message, 'error');
      setButtonLoading(confirmBtn, false);
      if (err.status === 410 || getRemainingSeconds(activeHold.expires_at) <= 0) {
        pill.textContent = 'Hold expired';
        pill.className = 'countdown-pill small expired';
        confirmBtn.disabled = true;
        await loadEvents({ silent: true });
      }
    }
  });

  cancelBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const ok = await confirmDialog({
      title: 'Cancel hold?',
      message: `Release ${activeHold.seats} held seat${activeHold.seats === 1 ? '' : 's'} for "${ev.name}"?`,
      confirmText: 'Cancel hold',
      cancelText: 'Keep hold',
      danger: true,
    });
    if (!ok) return;

    setButtonLoading(cancelBtn, true, 'Cancelling...');
    try {
      await apiRequest(`/reservations/${encodeURIComponent(activeHold.id)}/cancel`, {
        method: 'POST',
      });
      stopCardCountdown(ev.id);
      showToast('Hold cancelled.', 'success');
      await loadEvents({ silent: true });
    } catch (err) {
      showToast(err.message, 'error');
      setButtonLoading(cancelBtn, false);
    }
  });

  const strip = el('div', { className: 'card-hold-strip' }, [
    el('div', { className: 'card-hold-top' }, [
      el('strong', {
        className: 'small',
        text: `You are holding ${activeHold.seats} seat${activeHold.seats === 1 ? '' : 's'}`,
      }),
      pill,
      srSpan,
    ]),
    el('div', { className: 'booking-actions' }, [confirmBtn, cancelBtn]),
  ]);

  slot.appendChild(strip);

  const handle = startCountdown({
    expiresAt: activeHold.expires_at,
    serverTime: activeHold.server_time,
    onTick: ({ remaining, formatted, state, srUpdate }) => {
      pill.textContent = formatted;
      pill.className = 'countdown-pill small';
      if (state === 'warning') pill.classList.add('warning');
      if (state === 'danger') pill.classList.add('danger');
      if (state === 'expired') pill.classList.add('expired');
      if (srUpdate) srSpan.textContent = srUpdate;
      if (remaining <= 0) {
        confirmBtn.disabled = true;
      } else if (!confirmBtn.querySelector('.spinner')) {
        confirmBtn.disabled = false;
      }
    },
    onExpire: async () => {
      confirmBtn.disabled = true;
      await loadEvents({ silent: true });
    },
  });

  cardCountdowns.set(ev.id, { holdId: activeHold.id, stop: handle.stop });
}

function buildEventCard(ev, activeHold) {
  const detailUrl = `/event.html?id=${encodeURIComponent(ev.id)}`;
  const badgeInfo = getAvailabilityBadge(ev);
  const { confirmedPct, heldPct } = calcWidths(ev);

  const card = el(
    'article',
    {
      className: 'event-card',
      dataset: { eventId: ev.id },
    },
    [
      el('div', { className: 'event-card-top' }, [
        el('h2', { className: 'card-title', dataset: { field: 'name' }, text: ev.name }),
        el('span', { className: badgeInfo.cls, dataset: { field: 'badge' }, text: badgeInfo.text }),
      ]),
      el('div', { className: 'availability-hero' }, [
        el('span', {
          className: 'availability-number',
          dataset: { field: 'available' },
          text: String(ev.available),
        }),
        el('span', {
          className: 'availability-sub',
          dataset: { field: 'capacitySub' },
          text: `of ${ev.capacity} seats available`,
        }),
      ]),
      el('div', { className: 'avail-bar', 'aria-hidden': 'true' }, [
        el('div', {
          className: 'avail-seg-confirmed',
          dataset: { field: 'segConfirmed' },
          style: `width: ${confirmedPct}`,
        }),
        el('div', {
          className: 'avail-seg-held',
          dataset: { field: 'segHeld' },
          style: `width: ${heldPct}`,
        }),
      ]),
      el('div', { className: 'avail-legend' }, [
        el('span', { className: 'legend-item' }, [
          el('span', { className: 'legend-dot dot-confirmed' }),
          el('span', { dataset: { field: 'confirmedText' }, text: `${ev.confirmed} confirmed` }),
        ]),
        el('span', { className: 'legend-item' }, [
          el('span', { className: 'legend-dot dot-held' }),
          el('span', { dataset: { field: 'heldText' }, text: `${ev.active_holds} held` }),
        ]),
        el('span', { className: 'legend-item' }, [
          el('span', { className: 'legend-dot dot-free' }),
          el('span', { dataset: { field: 'freeText' }, text: `${ev.available} free` }),
        ]),
      ]),
      el('div', { className: 'hidden', dataset: { field: 'holdSlot' } }),
      el('div', { style: 'margin-top: auto;' }, [
        el('a', {
          href: detailUrl,
          className: 'btn btn-primary',
          style: 'width: 100%;',
          text: 'View details / Book seats',
        }),
      ]),
    ]
  );

  card.addEventListener('click', (e) => {
    if (e.target.closest('a, button')) return;
    window.location.href = detailUrl;
  });

  updateCardHoldStrip(card, ev, activeHold);
  return card;
}

function updateEventCard(card, ev, activeHold) {
  const badgeInfo = getAvailabilityBadge(ev);
  const { confirmedPct, heldPct } = calcWidths(ev);

  card.querySelector('[data-field="name"]').textContent = ev.name;
  const badgeEl = card.querySelector('[data-field="badge"]');
  badgeEl.className = badgeInfo.cls;
  badgeEl.textContent = badgeInfo.text;

  card.querySelector('[data-field="available"]').textContent = String(ev.available);
  card.querySelector('[data-field="capacitySub"]').textContent = `of ${ev.capacity} seats available`;
  card.querySelector('[data-field="segConfirmed"]').style.width = confirmedPct;
  card.querySelector('[data-field="segHeld"]').style.width = heldPct;
  card.querySelector('[data-field="confirmedText"]').textContent = `${ev.confirmed} confirmed`;
  card.querySelector('[data-field="heldText"]').textContent = `${ev.active_holds} held`;
  card.querySelector('[data-field="freeText"]').textContent = `${ev.available} free`;

  updateCardHoldStrip(card, ev, activeHold);
}

function renderEvents(events, reservations) {
  const prevScrollY = window.scrollY;

  const activeHoldByEvent = new Map();
  for (const r of reservations) {
    if (r.server_time) syncServerClock(r.server_time);
    if (r.status === 'held' && r.remaining_ttl_seconds > 0 && !activeHoldByEvent.has(r.event_id)) {
      activeHoldByEvent.set(r.event_id, r);
    }
  }

  if (!events.length) {
    for (const id of cardCountdowns.keys()) stopCardCountdown(id);
    grid.className = '';
    renderEmptyState(grid, {
      message: 'No events have been created yet.',
      ctaText: isAdmin() ? 'Create the first event' : 'View my bookings',
      ctaHref: isAdmin() ? '/create-event.html' : '/my-bookings.html',
    });
    return;
  }

  grid.className = 'events-grid';
  Array.from(grid.children).forEach((child) => {
    if (!child.dataset.eventId) child.remove();
  });

  const incomingIds = new Set(events.map((e) => e.id));
  Array.from(grid.querySelectorAll('[data-event-id]')).forEach((card) => {
    const id = card.dataset.eventId;
    if (!incomingIds.has(id)) {
      stopCardCountdown(id);
      card.remove();
    }
  });

  events.forEach((ev, idx) => {
    if (ev.server_time) syncServerClock(ev.server_time);
    const activeHold = activeHoldByEvent.get(ev.id) || null;
    let card = grid.querySelector(`[data-event-id="${ev.id}"]`);
    if (card) {
      updateEventCard(card, ev, activeHold);
    } else {
      card = buildEventCard(ev, activeHold);
    }
    const atIdx = grid.children[idx];
    if (atIdx !== card) {
      grid.insertBefore(card, atIdx || null);
    }
  });

  window.scrollTo(0, prevScrollY);
}

async function loadEvents({ silent = false } = {}) {
  if (!hasLoadedOnce && !silent) {
    grid.className = 'events-grid';
    renderSkeletonGrid(grid, 3);
  }

  try {
    const [eventsData, bookingsData] = await Promise.all([
      apiRequest('/events'),
      apiRequest('/me/reservations'),
    ]);
    hasLoadedOnce = true;
    renderEvents(eventsData.events || [], bookingsData.reservations || []);
  } catch (err) {
    if (!silent) showToast(err.message, 'error');
  }
}

loadEvents();
const pollTimer = setInterval(() => loadEvents({ silent: true }), 4000);

window.addEventListener('beforeunload', () => {
  clearInterval(pollTimer);
  for (const id of cardCountdowns.keys()) stopCardCountdown(id);
});
