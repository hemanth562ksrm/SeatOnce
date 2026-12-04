import { apiRequest } from './api.js';
import { requireAdmin, renderNavbar } from './auth.js';
import { getRemainingSeconds, formatMmSs, syncServerClock } from './countdown.js';
import {
  applyEventImage,
  confirmDialog,
  el,
  formatEventDate,
  isValidHttpUrl,
  renderEmptyState,
  renderSkeletonGrid,
  setButtonLoading,
  showToast,
} from './ui.js';

if (!requireAdmin()) {
  throw new Error('Forbidden');
}

renderNavbar('admin');

const summaryEl = document.getElementById('admin-summary');
const eventsEl = document.getElementById('admin-events');

const editPanel = document.getElementById('edit-event-panel');
const editForm = document.getElementById('edit-event-form');
const editNameInput = document.getElementById('edit-event-name');
const editCapInput = document.getElementById('edit-event-capacity');
const editDateInput = document.getElementById('edit-event-date');
const editLocationInput = document.getElementById('edit-event-location');
const editImageInput = document.getElementById('edit-event-image-url');
const saveEditBtn = document.getElementById('save-edit-btn');
const cancelEditBtn = document.getElementById('cancel-edit-btn');

const resPanel = document.getElementById('reservations-panel');
const resTitleEl = document.getElementById('res-panel-title');
const resStatsEl = document.getElementById('res-panel-stats');
const resListEl = document.getElementById('event-reservations-list');
const closeResBtn = document.getElementById('close-res-btn');

let editingEventId = null;
let viewingEventId = null;
let hasLoadedOnce = false;

function renderSummary(summary) {
  summaryEl.textContent = '';
  const items = [
    ['My events', summary.total_events],
    ['Total capacity', summary.total_capacity],
    ['Confirmed seats', summary.total_confirmed],
    ['Active holds', summary.total_active_holds],
    ['Available seats', summary.total_available],
  ];

  for (const [label, value] of items) {
    summaryEl.appendChild(
      el('div', { className: 'kpi-card' }, [
        el('div', { className: 'kpi-label', text: label }),
        el('div', { className: 'kpi-value', text: String(value) }),
      ])
    );
  }
}

function toLocalDateTimeValue(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function openEditPanel(ev) {
  editingEventId = ev.id;
  editNameInput.value = ev.name;
  editCapInput.value = String(ev.capacity);
  editDateInput.value = toLocalDateTimeValue(ev.event_date);
  editLocationInput.value = ev.location || '';
  editImageInput.value = ev.image_url || '';
  editPanel.classList.remove('hidden');
  editNameInput.focus();
}

function statusBadge(status) {
  if (status === 'held') return el('span', { className: 'badge badge-warning', text: 'Held' });
  if (status === 'confirmed') return el('span', { className: 'badge badge-success', text: 'Confirmed' });
  if (status === 'cancelled') return el('span', { className: 'badge badge-muted', text: 'Cancelled' });
  return el('span', { className: 'badge badge-expired', text: 'Expired' });
}

async function loadEventReservations(eventId) {
  viewingEventId = eventId;
  resPanel.classList.remove('hidden');
  resListEl.textContent = '';
  resListEl.appendChild(el('p', { className: 'muted small', text: 'Loading reservations...' }));

  try {
    const data = await apiRequest(`/admin/events/${encodeURIComponent(eventId)}/reservations`);
    const ev = data.event;
    if (ev.server_time) syncServerClock(ev.server_time);

    resTitleEl.textContent = `Reservations: ${ev.name}`;
    resStatsEl.textContent =
      `Capacity ${ev.capacity} • Confirmed ${ev.confirmed} • Held ${ev.active_holds} • Available ${ev.available} • ` +
      (ev.balanced ? 'Books balanced' : 'Books unbalanced');

    resListEl.textContent = '';
    if (!data.reservations.length) {
      resListEl.appendChild(el('p', { className: 'muted small', text: 'No reservations for this event yet.' }));
      return;
    }

    for (const r of data.reservations) {
      if (r.server_time) syncServerClock(r.server_time);
      const ttlText =
        r.status === 'held'
          ? `Expires in ${formatMmSs(getRemainingSeconds(r.expires_at))}`
          : '';

      resListEl.appendChild(
        el('div', { className: 'booking-card' }, [
          el('div', { className: 'booking-main' }, [
            el('div', { style: 'display: flex; align-items: center; gap: 10px; flex-wrap: wrap;' }, [
              el('strong', { text: `${r.user_name} (${r.user_email})` }),
              statusBadge(r.status),
            ]),
            el('div', {
              className: 'small',
              text: `${r.seats} seat${r.seats === 1 ? '' : 's'}${
                Array.isArray(r.seat_ids) && r.seat_ids.length > 0 ? ` (${r.seat_ids.join(', ')})` : ''
              }${ttlText ? ` • ${ttlText}` : ''}`,
            }),
            el('div', { className: 'mono small muted', text: `Ref: ${r.id}` }),
          ]),
        ])
      );
    }
  } catch (err) {
    resListEl.textContent = '';
    showToast(err.message, 'error');
  }
}

function renderAdminEvents(events) {
  const prevScrollY = window.scrollY;
  eventsEl.textContent = '';

  if (!events.length) {
    renderEmptyState(eventsEl, {
      message: 'You have not created any events yet.',
      ctaText: 'Create your first event',
      ctaHref: '/create-event.html',
    });
    return;
  }

  for (const ev of events) {
    if (ev.server_time) syncServerClock(ev.server_time);

    const cap = Math.max(1, ev.capacity);
    const confirmedPct = Math.min(100, (ev.confirmed / cap) * 100);
    const heldPct = Math.min(100 - confirmedPct, (ev.active_holds / cap) * 100);

    const viewResBtn = el('button', {
      type: 'button',
      className: 'btn btn-primary btn-sm',
      text: 'View reservations',
      onClick: () => loadEventReservations(ev.id),
    });

    const editBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      text: 'Edit event',
      onClick: () => openEditPanel(ev),
    });

    const deleteBtn = el('button', {
      type: 'button',
      className: 'btn btn-danger btn-sm',
      text: 'Delete',
    });

    deleteBtn.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Delete event?',
        message: `Delete "${ev.name}"? Events with existing reservations cannot be deleted.`,
        confirmText: 'Delete event',
        cancelText: 'Keep event',
        danger: true,
      });
      if (!ok) return;

      setButtonLoading(deleteBtn, true, 'Deleting...');
      try {
        await apiRequest(`/events/${encodeURIComponent(ev.id)}`, { method: 'DELETE' });
        if (viewingEventId === ev.id) {
          viewingEventId = null;
          resPanel.classList.add('hidden');
        }
        if (editingEventId === ev.id) {
          editingEventId = null;
          editPanel.classList.add('hidden');
        }
        showToast('Event deleted.', 'success');
        await loadAdminData();
      } catch (err) {
        showToast(err.message, 'error');
        setButtonLoading(deleteBtn, false);
      }
    });

    const thumb = el('img', {
      style: 'width: 96px; height: 54px; object-fit: cover; border-radius: 8px; border: 1px solid var(--border); flex-shrink: 0;',
    });
    applyEventImage(thumb, ev.image_url, ev.name);

    eventsEl.appendChild(
      el('article', { className: 'card stack-md' }, [
        el('div', { className: 'event-card-top' }, [
          el('div', { style: 'display: flex; gap: 14px; align-items: center; min-width: 0;' }, [
            thumb,
            el('div', { className: 'stack-sm' }, [
              el('h2', { className: 'card-title', text: ev.name }),
              el('span', {
                className: 'small muted',
                text: `${formatEventDate(ev.event_date)} • ${ev.location || 'Location TBA'}`,
              }),
              el('span', {
                className: 'small muted',
                text: `${ev.available} of ${ev.capacity} seats available (${ev.confirmed} confirmed, ${ev.active_holds} held)`,
              }),
            ]),
          ]),
          el('span', {
            className: ev.balanced ? 'badge badge-success' : 'badge badge-danger',
            text: ev.balanced ? 'Books balanced' : 'Books unbalanced',
          }),
        ]),
        el('div', { className: 'avail-bar', 'aria-hidden': 'true' }, [
          el('div', { className: 'avail-seg-confirmed', style: `width: ${confirmedPct}%` }),
          el('div', { className: 'avail-seg-held', style: `width: ${heldPct}%` }),
        ]),
        el('div', { className: 'stats-row' }, [
          el('span', { text: `Bookings: ${ev.confirmed_bookings}` }),
          el('span', { text: `Active holds: ${ev.active_hold_count}` }),
          el('span', { text: `Cancelled: ${ev.cancelled_count}` }),
          el('span', { text: `Expired: ${ev.expired_count}` }),
          el('span', { text: `Total rows: ${ev.total_reservations}` }),
        ]),
        el('div', { className: 'booking-actions' }, [
          viewResBtn,
          editBtn,
          el('a', {
            href: `/event.html?id=${encodeURIComponent(ev.id)}`,
            className: 'btn btn-secondary btn-sm',
            text: 'Public view',
          }),
          deleteBtn,
        ]),
      ])
    );
  }

  window.scrollTo(0, prevScrollY);
}

async function loadAdminData({ silent = false } = {}) {
  if (!hasLoadedOnce && !silent) {
    renderSkeletonGrid(eventsEl, 2);
  }

  try {
    const data = await apiRequest('/admin/events');
    hasLoadedOnce = true;
    renderSummary(data.summary);
    renderAdminEvents(data.events || []);
    if (viewingEventId) {
      await loadEventReservations(viewingEventId);
    }
  } catch (err) {
    if (!silent) showToast(err.message, 'error');
  }
}

editForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!editingEventId) return;

  const name = editNameInput.value.trim();
  const capacity = Number(editCapInput.value);
  const rawDate = editDateInput.value.trim();
  const location = editLocationInput.value.trim();
  const imageUrl = editImageInput.value.trim();

  if (name.length < 3 || name.length > 100) {
    showToast('Event name must be between 3 and 100 characters.', 'error');
    return;
  }
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 100000) {
    showToast('Capacity must be an integer between 1 and 100,000.', 'error');
    return;
  }
  if (rawDate && Number.isNaN(Date.parse(rawDate))) {
    showToast('Enter a valid event date and time.', 'error');
    return;
  }
  if (location && (location.length < 2 || location.length > 120)) {
    showToast('Location must be between 2 and 120 characters.', 'error');
    return;
  }
  if (imageUrl && !isValidHttpUrl(imageUrl)) {
    showToast('Image URL must start with http:// or https://.', 'error');
    return;
  }

  setButtonLoading(saveEditBtn, true, 'Saving...');
  try {
    await apiRequest(`/events/${encodeURIComponent(editingEventId)}`, {
      method: 'PATCH',
      body: JSON.stringify({
        name,
        capacity,
        event_date: rawDate ? new Date(rawDate).toISOString() : null,
        location: location || null,
        image_url: imageUrl || null,
      }),
    });
    editPanel.classList.add('hidden');
    editingEventId = null;
    showToast('Event updated.', 'success');
    await loadAdminData();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    setButtonLoading(saveEditBtn, false);
  }
});

cancelEditBtn.addEventListener('click', () => {
  editingEventId = null;
  editPanel.classList.add('hidden');
});

closeResBtn.addEventListener('click', () => {
  viewingEventId = null;
  resPanel.classList.add('hidden');
});

loadAdminData();
const pollTimer = setInterval(() => loadAdminData({ silent: true }), 4000);
window.addEventListener('beforeunload', () => clearInterval(pollTimer));
