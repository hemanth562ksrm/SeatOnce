import { apiRequest } from './api.js';
import { getUser, requireAuth, renderAppShell } from './auth.js';
import { startCountdown, syncServerClock } from './countdown.js';
import {
  applyEventImage,
  confirmDialog,
  copyText,
  downloadBookingTicket,
  el,
  formatCurrency,
  formatEventDate,
  openBookingDetailModal,
  renderEmptyState,
  renderSkeletonGrid,
  setButtonLoading,
  showToast,
} from './ui.js';

if (!requireAuth()) {
  throw new Error('Unauthorized');
}

renderAppShell({
  activeKey: 'my-bookings',
  pageTitle: 'My Bookings',
  welcomeSubtitle: 'Manage your active seat holds, confirmed tickets, and booking history',
});

const listEl = document.getElementById('bookings-list');
const tabHeld = document.getElementById('tab-held');
const tabConfirmed = document.getElementById('tab-confirmed');
const tabHistory = document.getElementById('tab-history');

let activeTab = 'held';
let allReservations = [];
let activeCountdowns = [];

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

function stopAllCountdowns() {
  for (const h of activeCountdowns) h.stop();
  activeCountdowns = [];
}

function getStatusBadge(status) {
  if (status === 'held') return el('span', { className: 'badge badge-warning', text: 'Active Hold' });
  if (status === 'confirmed') return el('span', { className: 'badge badge-success', text: 'Confirmed' });
  if (status === 'cancelled') return el('span', { className: 'badge badge-muted', text: 'Cancelled' });
  return el('span', { className: 'badge badge-expired', text: 'Expired' });
}

function updateTabCounts() {
  const heldCount = allReservations.filter((r) => r.status === 'held').length;
  const confirmedCount = allReservations.filter((r) => r.status === 'confirmed').length;
  const historyCount = allReservations.filter(
    (r) => r.status === 'cancelled' || r.status === 'expired'
  ).length;

  tabHeld.textContent = `Active holds (${heldCount})`;
  tabConfirmed.textContent = `Bookings (${confirmedCount})`;
  tabHistory.textContent = `History (${historyCount})`;
}

function getFiltered() {
  if (activeTab === 'held') return allReservations.filter((r) => r.status === 'held');
  if (activeTab === 'confirmed') return allReservations.filter((r) => r.status === 'confirmed');
  return allReservations.filter((r) => r.status === 'cancelled' || r.status === 'expired');
}

function renderList() {
  stopAllCountdowns();
  updateTabCounts();

  const items = getFiltered();
  listEl.textContent = '';

  if (!items.length) {
    const emptyMsgs = {
      held: 'You have no active seat holds right now.',
      confirmed: 'You have no confirmed bookings yet.',
      history: 'No cancelled or expired reservations.',
    };
    renderEmptyState(listEl, {
      message: emptyMsgs[activeTab],
      ctaText: 'Browse events',
      ctaHref: '/events.html',
    });
    return;
  }

  for (const r of items) {
    if (r.server_time) syncServerClock(r.server_time);
    const code = r.booking_code || `SO-${String(r.id).slice(0, 8).toUpperCase()}`;

    const thumb = el('img', {
      style: 'width: 84px; height: 56px; object-fit: cover; border-radius: 10px; border: 1px solid var(--border); flex-shrink: 0;',
    });
    applyEventImage(thumb, r.event_image_url, r.event_name);

    const copyBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      text: 'Copy code',
      onClick: () => copyText(code),
    });

    const detailsBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      text: 'Details',
      onClick: () => openBookingDetailModal(r, getUser()),
    });

    const mainChildren = [
      el('div', { style: 'display: flex; align-items: center; gap: 10px; flex-wrap: wrap;' }, [
        el('a', {
          href: `/event.html?id=${encodeURIComponent(r.event_id)}`,
          className: 'card-title',
          text: r.event_name,
        }),
        getStatusBadge(r.status),
        el('span', { className: 'badge badge-orange mono', text: code }),
      ]),
      el('div', {
        className: 'small muted',
        text: `${formatEventDate(r.event_date)} · ${[r.venue, r.location].filter(Boolean).join(', ') || 'Venue TBA'}`,
      }),
      el('div', {
        className: 'small',
        text: `${r.seats} seat${r.seats === 1 ? '' : 's'}${
          Array.isArray(r.seat_ids) && r.seat_ids.length > 0 ? ` (${r.seat_ids.join(', ')})` : ''
        } · Booking Value: ${formatCurrency(r.total_amount_cents || 0)}`,
      }),
      el('div', { className: 'ref-row' }, [copyBtn, detailsBtn]),
    ];

    const actionChildren = [];
    let confirmBtn = null;

    if (r.status === 'held') {
      const pill = el('span', { className: 'countdown-pill', 'aria-live': 'off', text: '02:00' });
      const srSpan = el('span', { className: 'sr-only', 'aria-live': 'polite' });
      mainChildren.push(pill, srSpan);

      confirmBtn = el('button', {
        type: 'button',
        className: 'btn btn-primary',
        text: 'Confirm booking',
      });

      confirmBtn.addEventListener('click', async () => {
        const key = getOrCreateIdempotencyKey(r.id);
        setButtonLoading(confirmBtn, true, 'Confirming...');
        try {
          await apiRequest(`/api/reservations/${encodeURIComponent(r.id)}/confirm`, {
            method: 'POST',
            headers: { 'Idempotency-Key': key },
          });
          showToast('Booking confirmed!', 'success');
          await loadBookings();
        } catch (err) {
          showToast(err.message, 'error');
          setButtonLoading(confirmBtn, false);
          if (err.status === 410) await loadBookings();
        }
      });

      actionChildren.push(confirmBtn);

      const handle = startCountdown({
        expiresAt: r.expires_at,
        serverTime: r.server_time,
        onTick: ({ remaining, formatted, state, srUpdate }) => {
          pill.textContent = formatted;
          pill.className = 'countdown-pill';
          if (state === 'warning') pill.classList.add('warning');
          if (state === 'danger') pill.classList.add('danger');
          if (state === 'expired') pill.classList.add('expired');
          if (srUpdate) srSpan.textContent = srUpdate;
          if (remaining <= 0 && confirmBtn) confirmBtn.disabled = true;
        },
        onExpire: async () => {
          if (confirmBtn) confirmBtn.disabled = true;
          await loadBookings({ silent: true });
        },
      });
      activeCountdowns.push(handle);
    }

    if (r.status === 'confirmed') {
      actionChildren.push(
        el('button', {
          type: 'button',
          className: 'btn btn-primary btn-sm',
          text: 'Download Ticket',
          onClick: () => downloadBookingTicket(r, getUser()),
        })
      );
    }

    if (r.status === 'held' || r.status === 'confirmed') {
      const cancelBtn = el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        text: r.status === 'held' ? 'Cancel hold' : 'Cancel booking',
      });

      cancelBtn.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: r.status === 'held' ? 'Cancel seat hold?' : 'Cancel confirmed booking?',
          message: `Release ${r.seats} seat${r.seats === 1 ? '' : 's'} for "${r.event_name}"?`,
          confirmText: 'Yes, cancel',
          cancelText: 'Keep',
          danger: true,
        });
        if (!ok) return;

        setButtonLoading(cancelBtn, true, 'Cancelling...');
        try {
          await apiRequest(`/api/reservations/${encodeURIComponent(r.id)}/cancel`, {
            method: 'POST',
          });
          showToast('Reservation cancelled.', 'success');
          await loadBookings();
        } catch (err) {
          showToast(err.message, 'error');
          setButtonLoading(cancelBtn, false);
        }
      });

      actionChildren.push(cancelBtn);
    }

    listEl.appendChild(
      el('article', {
        className: `card booking-item${r.status === 'held' ? ' active-hold-card' : ''}`,
      }, [
        thumb,
        el('div', { className: 'booking-main' }, mainChildren),
        el('div', { className: 'booking-actions' }, actionChildren),
      ])
    );
  }
}

async function loadBookings({ silent = false } = {}) {
  if (!silent) renderSkeletonGrid(listEl, 3);
  try {
    const data = await apiRequest('/api/my/reservations');
    allReservations = data.reservations || [];
    renderList();
  } catch (err) {
    if (!silent) showToast(err.message, 'error');
  }
}

for (const tabBtn of [tabHeld, tabConfirmed, tabHistory]) {
  tabBtn.addEventListener('click', () => {
    activeTab = tabBtn.dataset.tab;
    for (const b of [tabHeld, tabConfirmed, tabHistory]) {
      const active = b === tabBtn;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', active ? 'true' : 'false');
    }
    renderList();
  });
}

loadBookings();
