import { apiRequest } from './api.js';
import { isAdmin, requireAuth, renderNavbar } from './auth.js';
import { getRemainingSeconds, startCountdown, syncServerClock } from './countdown.js';
import {
  applyEventImage,
  confirmDialog,
  el,
  formatEventDate,
  renderEmptyState,
  renderSkeletonGrid,
  setButtonLoading,
  showToast,
  svgIcon,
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
    return { text: 'SOLD OUT', cls: 'badge badge-danger' };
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
        text: `You are holding ${activeHold.seats} seat${activeHold.seats === 1 ? '' : 's'}${
          Array.isArray(activeHold.seat_ids) && activeHold.seat_ids.length > 0
            ? ` (${activeHold.seat_ids.join(', ')})`
            : ''
        }`,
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

function buildStatBox(label, value, fieldKey) {
  return el('div', { className: 'seat-stat' }, [
    el('span', { className: 'seat-stat-label', text: label }),
    el('span', { className: 'seat-stat-val', dataset: { field: fieldKey }, text: String(value) }),
  ]);
}

function buildEventCard(ev, activeHold) {
  const detailUrl = `/event.html?id=${encodeURIComponent(ev.id)}`;
  const badgeInfo = getAvailabilityBadge(ev);
  const { confirmedPct, heldPct } = calcWidths(ev);

  const coverImg = el('img', { loading: 'lazy', dataset: { field: 'image' } });
  applyEventImage(coverImg, ev.image_url, ev.name);

  const card = el(
    'article',
    {
      className: 'event-card',
      dataset: { eventId: ev.id },
    },
    [
      el('div', { className: 'event-card-media' }, [coverImg]),
      el('div', { className: 'event-card-body' }, [
        el('div', { className: 'event-card-top' }, [
          el('h2', { className: 'card-title', dataset: { field: 'name' }, text: ev.name }),
          el('span', { className: badgeInfo.cls, dataset: { field: 'badge' }, text: badgeInfo.text }),
        ]),
        el('div', { className: 'event-meta' }, [
          el('span', { className: 'event-meta-item' }, [
            svgIcon('M8 2v4m8-4v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', { size: 15 }),
            el('span', { dataset: { field: 'dateText' }, text: formatEventDate(ev.event_date) }),
          ]),
          el('span', { className: 'event-meta-item' }, [
            svgIcon('M12 21s-6-5.33-6-10a6 6 0 1 1 12 0c0 4.67-6 10-6 10zm0-7a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', { size: 15 }),
            el('span', { dataset: { field: 'locationText' }, text: ev.location || 'Location TBA' }),
          ]),
        ]),
        el('div', { className: 'seat-breakdown' }, [
          buildStatBox('Available seats', ev.available, 'available'),
          buildStatBox('Total capacity', ev.capacity, 'capacity'),
          buildStatBox('Confirmed seats', ev.confirmed, 'confirmed'),
          buildStatBox('Active held seats', ev.active_holds, 'activeHolds'),
        ]),
        el('div', {
          className: 'avail-bar',
          role: 'progressbar',
          'aria-label': 'Occupied vs available capacity',
          'aria-valuemin': '0',
          'aria-valuemax': String(ev.capacity),
          'aria-valuenow': String(ev.confirmed + ev.active_holds),
          dataset: { field: 'progressBar' },
        }, [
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
            el('span', { dataset: { field: 'freeText' }, text: `${ev.available} available` }),
          ]),
        ]),
        el('div', { className: 'hidden', dataset: { field: 'holdSlot' } }),
        el('div', { style: 'margin-top: auto;' }, [
          el('a', {
            href: detailUrl,
            className: 'btn btn-primary',
            style: 'width: 100%;',
            text: 'View Details and Book Seats',
          }),
        ]),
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

  const imgEl = card.querySelector('[data-field="image"]');
  applyEventImage(imgEl, ev.image_url, ev.name);

  card.querySelector('[data-field="name"]').textContent = ev.name;
  card.querySelector('[data-field="dateText"]').textContent = formatEventDate(ev.event_date);
  card.querySelector('[data-field="locationText"]').textContent = ev.location || 'Location TBA';

  const badgeEl = card.querySelector('[data-field="badge"]');
  badgeEl.className = badgeInfo.cls;
  badgeEl.textContent = badgeInfo.text;

  card.querySelector('[data-field="available"]').textContent = String(ev.available);
  card.querySelector('[data-field="capacity"]').textContent = String(ev.capacity);
  card.querySelector('[data-field="confirmed"]').textContent = String(ev.confirmed);
  card.querySelector('[data-field="activeHolds"]').textContent = String(ev.active_holds);

  const progressBar = card.querySelector('[data-field="progressBar"]');
  progressBar.setAttribute('aria-valuemax', String(ev.capacity));
  progressBar.setAttribute('aria-valuenow', String(ev.confirmed + ev.active_holds));

  card.querySelector('[data-field="segConfirmed"]').style.width = confirmedPct;
  card.querySelector('[data-field="segHeld"]').style.width = heldPct;
  card.querySelector('[data-field="confirmedText"]').textContent = `${ev.confirmed} confirmed`;
  card.querySelector('[data-field="heldText"]').textContent = `${ev.active_holds} held`;
  card.querySelector('[data-field="freeText"]').textContent = `${ev.available} available`;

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
