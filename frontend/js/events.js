import { apiRequest } from './api.js';
import { requireAuth, renderNavbar } from './auth.js';
import { el, renderSkeletonGrid, renderEmptyState, showToast } from './ui.js';

if (!requireAuth()) {
  throw new Error('Unauthorized');
}

renderNavbar('events');

const grid = document.getElementById('events-grid');
let hasLoadedOnce = false;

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

function buildEventCard(ev) {
  const badgeInfo = getAvailabilityBadge(ev);
  const { confirmedPct, heldPct } = calcWidths(ev);

  const card = el(
    'a',
    {
      href: `/event.html?id=${encodeURIComponent(ev.id)}`,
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
    ]
  );

  return card;
}

function updateEventCard(card, ev) {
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
}

function renderEvents(events) {
  const prevScrollY = window.scrollY;

  if (!events.length) {
    grid.className = '';
    renderEmptyState(grid, {
      message: 'No events have been created yet.',
      ctaText: 'Create the first event',
      ctaHref: '/create-event.html',
    });
    return;
  }

  grid.className = 'events-grid';
  Array.from(grid.children).forEach((child) => {
    if (!child.dataset.eventId) child.remove();
  });

  const incomingIds = new Set(events.map((e) => e.id));
  Array.from(grid.querySelectorAll('[data-event-id]')).forEach((card) => {
    if (!incomingIds.has(card.dataset.eventId)) card.remove();
  });

  events.forEach((ev, idx) => {
    let card = grid.querySelector(`[data-event-id="${ev.id}"]`);
    if (card) {
      updateEventCard(card, ev);
    } else {
      card = buildEventCard(ev);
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
    const data = await apiRequest('/events');
    hasLoadedOnce = true;
    renderEvents(data.events || []);
  } catch (err) {
    if (!silent) showToast(err.message, 'error');
  }
}

loadEvents();
setInterval(() => loadEvents({ silent: true }), 4000);
