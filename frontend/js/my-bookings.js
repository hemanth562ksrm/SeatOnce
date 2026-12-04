import { apiRequest } from './api.js';
import { requireAuth, renderNavbar } from './auth.js';
import { startCountdown, syncServerClock } from './countdown.js';
import {
  confirmDialog,
  copyText,
  el,
  renderEmptyState,
  renderSkeletonGrid,
  setButtonLoading,
  showToast,
} from './ui.js';

if (!requireAuth()) {
  throw new Error('Unauthorized');
}

renderNavbar('my-bookings');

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
  for (const h of activeCountdowns) {
    h.stop();
  }
  activeCountdowns = [];
}

function getStatusBadge(status) {
  if (status === 'held') return el('span', { className: 'badge badge-warning', text: 'Held' });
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

    const copyBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      text: 'Copy ref',
      onClick: () => copyText(r.id),
    });

    const mainChildren = [
      el('div', { style: 'display: flex; align-items: center; gap: 10px; flex-wrap: wrap;' }, [
        el('a', {
          href: `/event.html?id=${encodeURIComponent(r.event_id)}`,
          className: 'card-title',
          text: r.event_name,
        }),
        getStatusBadge(r.status),
      ]),
      el('div', {
        className: 'small',
        text: `${r.seats} seat${r.seats === 1 ? '' : 's'}${
          Array.isArray(r.seat_ids) && r.seat_ids.length > 0 ? ` (${r.seat_ids.join(', ')})` : ''
        }`,
      }),
      el('div', { className: 'ref-row' }, [
        el('span', { className: 'mono small muted', text: r.id }),
        copyBtn,
      ]),
    ];

    const actionChildren = [];
    let confirmBtn = null;

    if (r.status === 'held') {
      const pill = el('span', { className: 'countdown-pill', 'aria-live': 'off', text: '00:00' });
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
          await apiRequest(`/holds/${encodeURIComponent(r.id)}/confirm`, {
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
          await loadBookings();
        },
      });
      activeCountdowns.push(handle);
    }

    if (r.status === 'held' || r.status === 'confirmed') {
      const cancelBtn = el('button', {
        type: 'button',
        className: 'btn btn-danger',
        text: r.status === 'held' ? 'Cancel hold' : 'Cancel booking',
      });

      cancelBtn.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: r.status === 'held' ? 'Cancel hold?' : 'Cancel confirmed booking?',
          message: `Cancel ${r.seats} seat${r.seats === 1 ? '' : 's'} for "${r.event_name}"?`,
          confirmText: r.status === 'held' ? 'Cancel hold' : 'Cancel booking',
          cancelText: 'Keep it',
          danger: true,
        });
        if (!ok) return;

        setButtonLoading(cancelBtn, true, 'Cancelling...');
        try {
          await apiRequest(`/reservations/${encodeURIComponent(r.id)}/cancel`, {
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
      el('article', { className: 'booking-card' }, [
        el('div', { className: 'booking-main' }, mainChildren),
        actionChildren.length ? el('div', { className: 'booking-actions' }, actionChildren) : null,
      ])
    );
  }
}

async function loadBookings() {
  try {
    const data = await apiRequest('/me/reservations');
    allReservations = data.reservations || [];
    renderList();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function setTab(tab) {
  activeTab = tab;
  const pairs = [
    [tabHeld, 'held'],
    [tabConfirmed, 'confirmed'],
    [tabHistory, 'history'],
  ];
  for (const [btn, key] of pairs) {
    const selected = key === tab;
    btn.classList.toggle('active', selected);
    btn.setAttribute('aria-selected', String(selected));
  }
  renderList();
}

tabHeld.addEventListener('click', () => setTab('held'));
tabConfirmed.addEventListener('click', () => setTab('confirmed'));
tabHistory.addEventListener('click', () => setTab('history'));

renderSkeletonGrid(listEl, 3);
loadBookings();

window.addEventListener('beforeunload', () => {
  stopAllCountdowns();
});
