import { apiRequest } from './api.js';
import { getUser, requireAuth, renderAppShell } from './auth.js';
import { getRemainingSeconds, startCountdown, syncServerClock } from './countdown.js';
import {
  applyEventImage,
  confirmDialog,
  el,
  formatCurrency,
  formatEventDate,
  renderEmptyState,
  renderSkeletonGrid,
  setButtonLoading,
  showToast,
} from './ui.js';

if (!requireAuth()) {
  throw new Error('Unauthorized');
}

const isDashboardPage = window.location.pathname.includes('dashboard');
renderAppShell({
  activeKey: isDashboardPage ? 'dashboard' : 'events',
  pageTitle: isDashboardPage ? 'User Dashboard' : 'Events',
  welcomeSubtitle: `Welcome back, ${getUser()?.name || 'Member'} — real-time seat availability`,
  searchPlaceholder: 'Search events, cities...',
  onSearch: (val) => {
    if (searchInput) {
      searchInput.value = val;
      currentFilters.q = val;
      currentPage = 1;
      loadCatalog();
    }
  },
});

const grid = document.getElementById('events-grid');
const featuredGrid = document.getElementById('featured-grid');
const featuredSection = document.getElementById('featured-section');
const chipsContainer = document.getElementById('category-chips');
const searchInput = document.getElementById('filter-q');
const locationSelect = document.getElementById('filter-location');
const dateSelect = document.getElementById('filter-date');
const sortSelect = document.getElementById('filter-sort');
const paginationBar = document.getElementById('catalog-pagination');

const CATEGORIES = [
  'All',
  'Music',
  'Sports',
  'Technology',
  'Education',
  'Entertainment',
  'Food',
  'Culture',
  'Art',
  'Business',
];

const currentFilters = {
  q: '',
  category: 'All',
  location: '',
  date: 'upcoming',
  sort: 'upcoming',
};

let currentPage = 1;
const PAGE_SIZE = 9;
let hasLoadedOnce = false;
let latestRenderedIds = '';
const cardCountdowns = new Map();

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

function stopCardCountdown(eventId) {
  const entry = cardCountdowns.get(eventId);
  if (entry) {
    entry.stop();
    cardCountdowns.delete(eventId);
  }
}

function clearAllCardCountdowns() {
  for (const id of Array.from(cardCountdowns.keys())) {
    stopCardCountdown(id);
  }
}

function getAvailabilityBadge(ev) {
  if (ev.available <= 0) return { text: 'SOLD OUT', cls: 'badge badge-danger' };
  if (ev.available / ev.capacity < 0.2) return { text: 'Almost full', cls: 'badge badge-warning' };
  return { text: `${ev.available.toLocaleString()} left`, cls: 'badge badge-success' };
}

function calcWidths(ev) {
  const cap = Math.max(1, ev.capacity);
  const confirmedPct = Math.min(100, (ev.confirmed / cap) * 100);
  const heldPct = Math.min(100 - confirmedPct, (ev.active_holds / cap) * 100);
  return { confirmedPct: `${confirmedPct}%`, heldPct: `${heldPct}%` };
}

function updateCardHoldStrip(card, ev, activeHold) {
  const slot = card.querySelector('[data-field="holdSlot"]');
  if (!slot) return;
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

  const pill = el('span', { className: 'countdown-pill small', 'aria-live': 'off', text: '02:00' });
  const confirmBtn = el('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Confirm booking' });
  const cancelBtn = el('button', { type: 'button', className: 'btn btn-secondary btn-sm', text: 'Cancel hold' });

  confirmBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const key = getOrCreateIdempotencyKey(activeHold.id);
    setButtonLoading(confirmBtn, true, 'Confirming...');
    try {
      const booking = await apiRequest(`/api/reservations/${encodeURIComponent(activeHold.id)}/confirm`, {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
      });
      stopCardCountdown(ev.id);
      showToast(`Booking confirmed (${booking.booking_code || booking.id})!`, 'success');
      await loadCatalog({ silent: true });
    } catch (err) {
      showToast(err.message, 'error');
      setButtonLoading(confirmBtn, false);
      if (err.status === 410 || getRemainingSeconds(activeHold.expires_at) <= 0) {
        await loadCatalog({ silent: true });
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
      await apiRequest(`/api/reservations/${encodeURIComponent(activeHold.id)}/cancel`, { method: 'POST' });
      stopCardCountdown(ev.id);
      showToast('Hold cancelled.', 'success');
      await loadCatalog({ silent: true });
    } catch (err) {
      showToast(err.message, 'error');
      setButtonLoading(cancelBtn, false);
    }
  });

  const strip = el('div', { className: 'card-hold-strip' }, [
    el('div', { className: 'card-hold-top' }, [
      el('strong', {
        className: 'small',
        text: `Active hold: ${activeHold.seats} seat(s)${
          Array.isArray(activeHold.seat_ids) && activeHold.seat_ids.length
            ? ` (${activeHold.seat_ids.join(', ')})`
            : ''
        }`,
      }),
      pill,
    ]),
    el('div', { className: 'booking-actions' }, [confirmBtn, cancelBtn]),
  ]);

  slot.appendChild(strip);

  const handle = startCountdown({
    expiresAt: activeHold.expires_at,
    serverTime: activeHold.server_time,
    onTick: ({ remaining, formatted, state }) => {
      pill.textContent = formatted;
      pill.className = 'countdown-pill small';
      if (state === 'warning') pill.classList.add('warning');
      if (state === 'danger') pill.classList.add('danger');
      if (state === 'expired') pill.classList.add('expired');
      if (remaining <= 0) confirmBtn.disabled = true;
    },
    onExpire: async () => {
      confirmBtn.disabled = true;
      await loadCatalog({ silent: true });
    },
  });

  cardCountdowns.set(ev.id, { holdId: activeHold.id, stop: handle.stop });
}

function buildEventCard(ev, activeHold) {
  const detailUrl = `/event.html?id=${encodeURIComponent(ev.id)}`;
  const badge = getAvailabilityBadge(ev);
  const { confirmedPct, heldPct } = calcWidths(ev);

  const imgEl = el('img', { loading: 'lazy' });
  applyEventImage(imgEl, ev.image_url, ev.name);

  const card = el(
    'article',
    {
      className: 'event-card',
      dataset: { eventId: ev.id },
      tabindex: '0',
      role: 'button',
      'aria-label': `${ev.name}, ${ev.available} of ${ev.capacity} available`,
    },
    [
      el('div', { className: 'event-card-media' }, [
        imgEl,
        el('div', { className: 'media-overlay-badges' }, [
          el('span', { className: 'badge badge-navy', text: ev.category || 'General' }),
          ev.is_demo ? el('span', { className: 'badge badge-warning', text: 'Demo Event' }) : null,
        ]),
      ]),
      el('div', { className: 'event-card-body' }, [
        el('div', { className: 'stack-sm' }, [
          el('div', { className: 'event-card-top' }, [
            el('h3', { className: 'card-title', text: ev.name }),
            el('span', { className: badge.cls, dataset: { field: 'badge' }, text: badge.text }),
          ]),
          el('div', { className: 'event-meta' }, [
            el('span', { className: 'event-meta-item', text: formatEventDate(ev.event_date) }),
            el('span', { className: 'event-meta-item', text: ev.location || ev.venue || 'Location TBA' }),
          ]),
        ]),
        el('div', { className: 'event-price-row' }, [
          el('span', {
            className: 'price-tag',
            text: ev.starting_price_cents > 0 ? `From ${formatCurrency(ev.starting_price_cents)}` : 'Free Entry',
          }),
          el('span', {
            className: 'small muted',
            text: `${ev.capacity.toLocaleString()} capacity`,
          }),
        ]),
        el('div', { className: 'seat-breakdown' }, [
          el('div', { className: 'seat-stat' }, [
            el('span', { className: 'seat-stat-label', text: 'Available' }),
            el('span', { className: 'seat-stat-val', dataset: { field: 'available' }, text: ev.available.toLocaleString() }),
          ]),
          el('div', { className: 'seat-stat' }, [
            el('span', { className: 'seat-stat-label', text: 'Confirmed' }),
            el('span', { className: 'seat-stat-val', dataset: { field: 'confirmed' }, text: ev.confirmed.toLocaleString() }),
          ]),
        ]),
        el('div', { className: 'avail-bar', 'aria-hidden': 'true' }, [
          el('div', { className: 'avail-seg-confirmed', dataset: { field: 'segConfirmed' }, style: `width: ${confirmedPct}` }),
          el('div', { className: 'avail-seg-held', dataset: { field: 'segHeld' }, style: `width: ${heldPct}` }),
        ]),
        el('div', { className: 'hidden', dataset: { field: 'holdSlot' } }),
        el('div', { style: 'margin-top: auto; padding-top: 4px;' }, [
          el('a', {
            href: detailUrl,
            className: 'btn btn-primary',
            style: 'width: 100%;',
            text: ev.available > 0 ? 'View Details & Book Seats' : 'View Details (SOLD OUT)',
          }),
        ]),
      ]),
    ]
  );

  card.addEventListener('click', (e) => {
    if (e.target.closest('a, button')) return;
    window.location.href = detailUrl;
  });
  card.addEventListener('keydown', (e) => {
    if (e.target === card && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      window.location.href = detailUrl;
    }
  });

  updateCardHoldStrip(card, ev, activeHold);
  return card;
}

function patchCard(card, ev, activeHold) {
  const badge = getAvailabilityBadge(ev);
  const badgeEl = card.querySelector('[data-field="badge"]');
  if (badgeEl) {
    badgeEl.className = badge.cls;
    badgeEl.textContent = badge.text;
  }
  const availEl = card.querySelector('[data-field="available"]');
  if (availEl) availEl.textContent = ev.available.toLocaleString();
  const confEl = card.querySelector('[data-field="confirmed"]');
  if (confEl) confEl.textContent = ev.confirmed.toLocaleString();

  const { confirmedPct, heldPct } = calcWidths(ev);
  const segC = card.querySelector('[data-field="segConfirmed"]');
  const segH = card.querySelector('[data-field="segHeld"]');
  if (segC) segC.style.width = confirmedPct;
  if (segH) segH.style.width = heldPct;

  updateCardHoldStrip(card, ev, activeHold);
}

function renderCategoryChips() {
  if (!chipsContainer) return;
  chipsContainer.textContent = '';
  for (const cat of CATEGORIES) {
    const btn = el('button', {
      type: 'button',
      className: `filter-chip${currentFilters.category === cat ? ' active' : ''}`,
      text: cat,
      onClick: () => {
        currentFilters.category = cat;
        currentPage = 1;
        renderCategoryChips();
        loadCatalog();
      },
    });
    chipsContainer.appendChild(btn);
  }
}

function populateLocations(locations = []) {
  if (!locationSelect) return;
  const current = currentFilters.location;
  if (locationSelect.options.length > 1 && locations.length === locationSelect.options.length - 1) return;
  locationSelect.textContent = '';
  locationSelect.appendChild(el('option', { value: '', text: 'All locations' }));
  for (const loc of locations) {
    locationSelect.appendChild(el('option', { value: loc, text: loc, selected: loc === current }));
  }
}

function renderPagination(total) {
  if (!paginationBar) return;
  paginationBar.textContent = '';
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (totalPages <= 1) return;

  paginationBar.appendChild(
    el('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      disabled: currentPage <= 1,
      text: 'Previous',
      onClick: () => {
        currentPage = Math.max(1, currentPage - 1);
        loadCatalog();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      },
    })
  );
  paginationBar.appendChild(
    el('span', { className: 'small muted', text: `Page ${currentPage} of ${totalPages} (${total} events)` })
  );
  paginationBar.appendChild(
    el('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      disabled: currentPage >= totalPages,
      text: 'Next',
      onClick: () => {
        currentPage = Math.min(totalPages, currentPage + 1);
        loadCatalog();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      },
    })
  );
}

async function loadCatalog({ silent = false } = {}) {
  if (!hasLoadedOnce && !silent) {
    renderSkeletonGrid(grid, 6);
  }

  try {
    const params = new URLSearchParams();
    if (currentFilters.q) params.set('q', currentFilters.q);
    if (currentFilters.category && currentFilters.category !== 'All') {
      params.set('category', currentFilters.category);
    }
    if (currentFilters.location) params.set('location', currentFilters.location);
    if (currentFilters.date) params.set('date', currentFilters.date);
    if (currentFilters.sort) params.set('sort', currentFilters.sort);
    params.set('page', String(currentPage));
    params.set('limit', String(PAGE_SIZE));

    const [eventsRes, myRes] = await Promise.all([
      apiRequest(`/api/events?${params.toString()}`),
      apiRequest('/api/my/reservations'),
    ]);

    const events = eventsRes.events || [];
    hasLoadedOnce = true;

    populateLocations(eventsRes.locations || []);

    const holdByEvent = new Map();
    for (const r of myRes.reservations || []) {
      if (r.server_time) syncServerClock(r.server_time);
      if (r.status === 'held' && r.remaining_ttl_seconds > 0 && !holdByEvent.has(r.event_id)) {
        holdByEvent.set(r.event_id, r);
      }
    }

    if (featuredSection && featuredGrid) {
      const showFeatured =
        currentPage === 1 &&
        !currentFilters.q &&
        currentFilters.category === 'All' &&
        !currentFilters.location &&
        events.length >= 3;
      featuredSection.classList.toggle('hidden', !showFeatured);
      if (showFeatured && featuredGrid.children.length === 0) {
        featuredGrid.textContent = '';
        for (const ev of events.slice(0, 3)) {
          featuredGrid.appendChild(buildEventCard(ev, holdByEvent.get(ev.id) || null));
        }
      }
    }

    if (events.length === 0) {
      clearAllCardCountdowns();
      latestRenderedIds = '';
      renderEmptyState(grid, {
        message: 'No events match your current filters.',
        ctaText: 'Reset filters',
        onCtaClick: () => {
          currentFilters.q = '';
          currentFilters.category = 'All';
          currentFilters.location = '';
          currentFilters.date = 'upcoming';
          if (searchInput) searchInput.value = '';
          if (locationSelect) locationSelect.value = '';
          if (dateSelect) dateSelect.value = 'upcoming';
          currentPage = 1;
          renderCategoryChips();
          loadCatalog();
        },
      });
      renderPagination(0);
      return;
    }

    const idsKey = events.map((e) => e.id).join(',');
    if (silent && idsKey === latestRenderedIds) {
      for (const ev of events) {
        const card = grid.querySelector(`[data-event-id="${ev.id}"]`);
        if (card) patchCard(card, ev, holdByEvent.get(ev.id) || null);
      }
    } else {
      clearAllCardCountdowns();
      grid.textContent = '';
      for (const ev of events) {
        grid.appendChild(buildEventCard(ev, holdByEvent.get(ev.id) || null));
      }
      latestRenderedIds = idsKey;
    }

    renderPagination(eventsRes.total || events.length);
  } catch (err) {
    if (!silent) showToast(err.message, 'error');
  }
}

renderCategoryChips();

let searchDebounce = null;
searchInput?.addEventListener('input', () => {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => {
    currentFilters.q = searchInput.value.trim();
    currentPage = 1;
    loadCatalog();
  }, 200);
});

locationSelect?.addEventListener('change', () => {
  currentFilters.location = locationSelect.value;
  currentPage = 1;
  loadCatalog();
});

dateSelect?.addEventListener('change', () => {
  currentFilters.date = dateSelect.value;
  currentPage = 1;
  loadCatalog();
});

sortSelect?.addEventListener('change', () => {
  currentFilters.sort = sortSelect.value;
  currentPage = 1;
  loadCatalog();
});

loadCatalog();
setInterval(() => loadCatalog({ silent: true }), 4000);
