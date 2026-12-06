import { apiRequest } from './api.js';
import {
  getRole,
  getUser,
  requireAdmin,
  renderAppShell,
  setActiveSidebarKey,
} from './auth.js';
import { renderBarOrLineChart, renderDoughnutChart } from './charts.js';
import { mountCalendarWidget } from './calendar.js';
import {
  applyEventImage,
  confirmDialog,
  el,
  formatCurrency,
  formatEventDate,
  isValidHttpUrl,
  openBookingDetailModal,
  renderEmptyState,
  renderSkeletonGrid,
  setButtonLoading,
  showToast,
} from './ui.js';

if (!requireAdmin()) {
  throw new Error('Forbidden');
}

const currentRole = getRole();
const ALL_ROLES = ['SUPER_ADMIN', 'ADMIN', 'ORGANIZER', 'SUPPORT_STAFF', 'USER'];
const ALLOWED_SECTIONS_BY_ROLE = {
  SUPER_ADMIN: new Set([
    'overview', 'events', 'add-event', 'bookings', 'seats',
    'customers', 'support', 'calendar', 'analytics', 'reports', 'audit-logs', 'settings',
  ]),
  ADMIN: new Set([
    'overview', 'events', 'add-event', 'bookings', 'seats',
    'customers', 'support', 'calendar', 'analytics', 'reports',
  ]),
  ORGANIZER: new Set([
    'overview', 'events', 'add-event', 'bookings', 'seats', 'calendar', 'analytics',
  ]),
  SUPPORT_STAFF: new Set([
    'support', 'bookings', 'customers', 'calendar',
  ]),
};

const allowedSections = ALLOWED_SECTIONS_BY_ROLE[currentRole] || ALLOWED_SECTIONS_BY_ROLE.ORGANIZER;
const defaultSection = currentRole === 'SUPPORT_STAFF' ? 'support' : 'overview';

const stageEl = document.getElementById('admin-stage');

const SECTION_TITLES = {
  overview: [
    currentRole === 'ORGANIZER' ? 'Organizer Dashboard' : 'Admin Dashboard',
    currentRole === 'ORGANIZER'
      ? 'Real-time metrics for the events you organize'
      : 'Real-time overview of events, capacity, and reservations',
  ],
  events: ['Events Management', 'Edit pricing, covers, capacity, or publish status'],
  'add-event': ['Add New Event', 'Create a limited-capacity event with custom tiers & cover image'],
  bookings: ['Bookings Management', 'Search, filter, inspect, and assist with reservations'],
  seats: ['Seat Management', 'Enable/disable seats and configure pricing categories'],
  customers: [
    currentRole === 'SUPER_ADMIN' ? 'Users, Roles & Customers' : 'Users & Customers',
    currentRole === 'SUPER_ADMIN'
      ? 'Create Admin accounts, assign/revoke roles, and manage platform users'
      : 'Registered accounts, platform statistics, and customer bookings',
  ],
  support: ['Support Desk', 'Review and resolve customer support requests'],
  calendar: ['Event Calendar', 'Schedule of events'],
  analytics: ['Analytics', 'Ticket sales, occupancy, status, and category breakdowns'],
  reports: ['Financial Reports', 'Confirmed booking value by event and month (no live payment processor)'],
  'audit-logs': ['Audit Logs', 'Immutable log of governance, role, event, and booking actions'],
  settings: ['Platform Settings', 'Global platform configuration and defaults'],
};

const rawHash = window.location.hash.slice(1);
let currentSection = allowedSections.has(rawHash) ? rawHash : defaultSection;
let globalSearchQuery = '';
let cachedEvents = [];

function switchSection(sectionKey) {
  if (!allowedSections.has(sectionKey)) sectionKey = defaultSection;
  currentSection = sectionKey;
  if (window.location.hash !== `#${sectionKey}`) {
    window.history.replaceState(null, '', `#${sectionKey}`);
  }
  setActiveSidebarKey(sectionKey);
  const [title, sub] = SECTION_TITLES[sectionKey];
  const titleEl = document.getElementById('topbar-page-title');
  const subEl = document.getElementById('topbar-welcome-sub');
  if (titleEl) titleEl.textContent = title;
  if (subEl) subEl.textContent = sub;
  renderCurrentSection();
}

renderAppShell({
  activeKey: currentSection,
  pageTitle: SECTION_TITLES[currentSection][0],
  welcomeSubtitle: SECTION_TITLES[currentSection][1],
  searchPlaceholder: 'Filter current view...',
  onSearch: (val) => {
    globalSearchQuery = val;
    renderCurrentSection();
  },
  onAdminSection: switchSection,
});

window.addEventListener('hashchange', () => {
  const next = window.location.hash.slice(1);
  if (allowedSections.has(next) && next !== currentSection) {
    switchSection(next);
  }
});

function buildKpiCard(label, value, desc, badgeText = null) {
  return el('article', { className: 'kpi-card' }, [
    el('div', { className: 'kpi-top' }, [
      el('span', { className: 'kpi-label', text: label }),
      badgeText ? el('span', { className: 'badge badge-orange', text: badgeText }) : null,
    ]),
    el('div', { className: 'kpi-value', text: String(value) }),
    el('div', { className: 'kpi-desc', text: desc }),
  ]);
}

function getStatusBadge(status) {
  if (status === 'held') return el('span', { className: 'badge badge-warning', text: 'Held' });
  if (status === 'confirmed') return el('span', { className: 'badge badge-success', text: 'Confirmed' });
  if (status === 'cancelled') return el('span', { className: 'badge badge-muted', text: 'Cancelled' });
  return el('span', { className: 'badge badge-expired', text: 'Expired' });
}

/* ==================== 1. OVERVIEW DASHBOARD ==================== */
async function renderOverview() {
  renderSkeletonGrid(stageEl, 3);
  const [dash, analytics] = await Promise.all([
    apiRequest('/api/admin/dashboard'),
    apiRequest('/api/admin/analytics'),
  ]);
  const k = dash.kpis;
  stageEl.textContent = '';

  const kpiGrid = el('section', { className: 'kpi-grid' }, [
    buildKpiCard('Total Events', k.total_events.toLocaleString(), 'Events you organize'),
    buildKpiCard('Total Bookings', k.total_bookings.toLocaleString(), 'Confirmed reservations'),
    buildKpiCard('Tickets Sold', k.tickets_sold.toLocaleString(), `${k.active_holds.toLocaleString()} currently held`),
    buildKpiCard('Available Seats', k.available_seats.toLocaleString(), `Out of ${k.total_capacity.toLocaleString()} total`),
    buildKpiCard(
      'Booking Value',
      formatCurrency(k.confirmed_booking_value_cents),
      'Confirmed reservation value (no live gateway)',
      'DB Verified'
    ),
    buildKpiCard('Upcoming Events', k.upcoming_events.toLocaleString(), 'Scheduled future events'),
  ]);

  const chartsGrid = el('section', { className: 'charts-grid' }, [
    el('article', { className: 'chart-card' }, [
      el('div', { className: 'event-card-top' }, [
        el('h3', { className: 'card-title', text: 'Weekly Ticket Sales' }),
        el('span', { className: 'badge badge-muted', text: 'Confirmed seats' }),
      ]),
      el('div', { className: 'chart-canvas-wrap' }, el('canvas', { id: 'ov-weekly-chart' })),
    ]),
    el('article', { className: 'chart-card' }, [
      el('div', { className: 'event-card-top' }, [
        el('h3', { className: 'card-title', text: 'Seat Occupancy' }),
        el('span', { className: 'badge badge-muted', text: 'Live snapshot' }),
      ]),
      el('div', { className: 'chart-canvas-wrap' }, el('canvas', { id: 'ov-occupancy-chart' })),
    ]),
    el('article', { className: 'chart-card' }, [
      el('div', { className: 'event-card-top' }, [
        el('h3', { className: 'card-title', text: 'Booking Status Breakdown' }),
        el('span', { className: 'badge badge-muted', text: 'All reservations' }),
      ]),
      el('div', { className: 'chart-canvas-wrap' }, el('canvas', { id: 'ov-status-chart' })),
    ]),
    el('article', { className: 'chart-card' }, [
      el('div', { className: 'event-card-top' }, [
        el('h3', { className: 'card-title', text: 'Event Popularity' }),
        el('span', { className: 'badge badge-muted', text: 'Confirmed seats' }),
      ]),
      el('div', { className: 'chart-canvas-wrap' }, el('canvas', { id: 'ov-pop-chart' })),
    ]),
  ]);

  const recentCard = el('section', { className: 'card stack-md' }, [
    el('div', { className: 'event-card-top' }, [
      el('h3', { className: 'card-title', text: 'Recent Bookings & Holds' }),
      el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        text: 'View all bookings',
        onClick: () => switchSection('bookings'),
      }),
    ]),
  ]);

  const rows = dash.recent_bookings || [];
  if (rows.length === 0) {
    recentCard.appendChild(el('p', { className: 'small muted', text: 'No reservations have been created on your events yet.' }));
  } else {
    const tbody = el('tbody');
    for (const r of rows) {
      tbody.appendChild(
        el('tr', {}, [
          el('td', { className: 'mono small', text: r.booking_code }),
          el('td', { text: r.customer_name }),
          el('td', { text: r.event_name }),
          el('td', { className: 'mono small', text: (r.seat_ids || []).join(', ') || `${r.seats}` }),
          el('td', { text: formatCurrency(r.total_amount_cents) }),
          el('td', {}, getStatusBadge(r.status)),
          el('td', { className: 'small muted', text: formatEventDate(r.created_at) }),
        ])
      );
    }
    recentCard.appendChild(
      el(
        'div',
        { className: 'data-table-wrap' },
        el('table', { className: 'data-table' }, [
          el('thead', {}, el('tr', {}, [
            el('th', { text: 'Code' }),
            el('th', { text: 'Customer' }),
            el('th', { text: 'Event' }),
            el('th', { text: 'Seats' }),
            el('th', { text: 'Value' }),
            el('th', { text: 'Status' }),
            el('th', { text: 'Created' }),
          ])),
          tbody,
        ])
      )
    );
  }

  stageEl.append(kpiGrid, chartsGrid, recentCard);

  renderBarOrLineChart('ov-weekly-chart', {
    type: 'line',
    labels: (analytics.weekly_ticket_sales || []).map((w) => w.label),
    data: (analytics.weekly_ticket_sales || []).map((w) => w.tickets_sold),
    label: 'Tickets sold',
    color: '#F47B35',
  });
  const occ = analytics.seat_occupancy || { confirmed: 0, held: 0, available: 0 };
  renderDoughnutChart('ov-occupancy-chart', {
    labels: ['Confirmed', 'Held', 'Available'],
    data: [occ.confirmed, occ.held, occ.available],
    colors: ['#F47B35', '#f59e0b', '#16a34a'],
  });
  const statusList = analytics.booking_status || [];
  renderDoughnutChart('ov-status-chart', {
    labels: statusList.map((s) => s.status.toUpperCase()),
    data: statusList.map((s) => s.count),
    colors: ['#16a34a', '#f59e0b', '#dc2626', '#64748b'],
  });
  renderBarOrLineChart('ov-pop-chart', {
    type: 'bar',
    labels: (analytics.event_popularity || []).slice(0, 6).map((e) => e.name.slice(0, 14)),
    data: (analytics.event_popularity || []).slice(0, 6).map((e) => e.confirmed_seats),
    label: 'Confirmed seats',
    color: '#0f172a',
  });
}

/* ==================== 2. EVENTS MANAGEMENT ==================== */
async function renderEventsManagement() {
  renderSkeletonGrid(stageEl, 2);
  const data = await apiRequest('/api/admin/events');
  cachedEvents = data.events || [];
  stageEl.textContent = '';

  const q = globalSearchQuery.toLowerCase();
  const filtered = q
    ? cachedEvents.filter(
        (ev) =>
          ev.name.toLowerCase().includes(q) ||
          (ev.category || '').toLowerCase().includes(q) ||
          (ev.location || '').toLowerCase().includes(q)
      )
    : cachedEvents;

  const topBar = el('div', { className: 'page-header' }, [
    el('span', { className: 'small muted', text: `Showing ${filtered.length} managed event(s)` }),
    el('button', {
      type: 'button',
      className: 'btn btn-primary btn-sm',
      text: '+ Add New Event',
      onClick: () => switchSection('add-event'),
    }),
  ]);

  const listWrap = el('div', { className: 'stack-md' });
  const editContainer = el('div', { className: 'hidden' });

  if (filtered.length === 0) {
    renderEmptyState(listWrap, {
      message: 'No organizer events match this filter.',
      ctaText: 'Create event',
      onCtaClick: () => switchSection('add-event'),
    });
    stageEl.append(topBar, listWrap);
    return;
  }

  for (const ev of filtered) {
    const thumb = el('img', {
      style: 'width: 100px; height: 58px; object-fit: cover; border-radius: 10px; border: 1px solid var(--border); flex-shrink: 0;',
    });
    applyEventImage(thumb, ev.image_url, ev.name);

    const editBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      text: 'Edit',
      onClick: () => openEditEventForm(ev, editContainer),
    });

    const seatsBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      text: 'Manage Seats',
      onClick: () => {
        window.sessionStorage.setItem('seatonce_admin_seat_event', ev.id);
        switchSection('seats');
      },
    });

    const delBtn = el('button', {
      type: 'button',
      className: 'btn btn-danger btn-sm',
      text: 'Delete',
      onClick: async () => {
        const ok = await confirmDialog({
          title: 'Delete event?',
          message: `Delete "${ev.name}"? Events with existing reservations cannot be deleted.`,
          confirmText: 'Delete',
          cancelText: 'Cancel',
          danger: true,
        });
        if (!ok) return;
        setButtonLoading(delBtn, true, 'Deleting...');
        try {
          await apiRequest(`/api/events/${encodeURIComponent(ev.id)}`, { method: 'DELETE' });
          showToast('Event deleted.', 'success');
          await renderEventsManagement();
        } catch (err) {
          showToast(err.message, 'error');
          setButtonLoading(delBtn, false);
        }
      },
    });

    const cap = Math.max(1, ev.capacity);
    const confPct = `${Math.min(100, (ev.confirmed / cap) * 100)}%`;
    const heldPct = `${Math.min(100, (ev.active_holds / cap) * 100)}%`;

    listWrap.appendChild(
      el('article', { className: 'card stack-md' }, [
        el('div', { className: 'event-card-top' }, [
          el('div', { style: 'display: flex; gap: 14px; align-items: center; min-width: 0;' }, [
            thumb,
            el('div', { className: 'stack-sm' }, [
              el('div', { style: 'display: flex; gap: 8px; flex-wrap: wrap; align-items: center;' }, [
                el('h3', { className: 'card-title', text: ev.name }),
                el('span', { className: 'badge badge-navy', text: ev.category || 'General' }),
                ev.is_demo ? el('span', { className: 'badge badge-warning', text: 'Demo' }) : null,
                ev.is_published === false ? el('span', { className: 'badge badge-muted', text: 'Draft' }) : null,
              ]),
              el('span', {
                className: 'small muted',
                text: `${formatEventDate(ev.event_date)} · ${ev.venue || ev.location || 'Location TBA'}`,
              }),
              el('span', {
                className: 'small muted',
                text: `${ev.available.toLocaleString()} / ${ev.capacity.toLocaleString()} available · Booking Value: ${formatCurrency(ev.confirmed_booking_value_cents)}`,
              }),
            ]),
          ]),
          el('span', {
            className: ev.balanced ? 'badge badge-success' : 'badge badge-danger',
            text: ev.balanced ? 'Books balanced' : 'Mismatch',
          }),
        ]),
        el('div', { className: 'avail-bar', 'aria-hidden': 'true' }, [
          el('div', { className: 'avail-seg-confirmed', style: `width: ${confPct}` }),
          el('div', { className: 'avail-seg-held', style: `width: ${heldPct}` }),
        ]),
        el('div', { className: 'stats-row' }, [
          el('span', { text: `Bookings: ${ev.confirmed_bookings}` }),
          el('span', { text: `Tickets Sold: ${ev.confirmed}` }),
          el('span', { text: `Active Holds: ${ev.active_holds}` }),
          el('span', { text: `Cancelled: ${ev.cancelled_count}` }),
          el('span', { text: `Expired: ${ev.expired_count}` }),
        ]),
        el('div', { className: 'booking-actions' }, [
          editBtn,
          seatsBtn,
          el('a', { href: `/event.html?id=${encodeURIComponent(ev.id)}`, className: 'btn btn-secondary btn-sm', text: 'Public View' }),
          delBtn,
        ]),
      ])
    );
  }

  stageEl.append(topBar, editContainer, listWrap);
}

function openEditEventForm(ev, container) {
  container.textContent = '';
  container.classList.remove('hidden');

  const nameIn = el('input', { className: 'input', type: 'text', value: ev.name, minlength: '3', maxlength: '100' });
  const catSel = el('select', { className: 'input' });
  for (const c of ['General', 'Music', 'Sports', 'Technology', 'Education', 'Entertainment', 'Food', 'Culture', 'Art', 'Business']) {
    catSel.appendChild(el('option', { value: c, text: c, selected: c === (ev.category || 'General') }));
  }
  const capIn = el('input', { className: 'input', type: 'number', min: '1', max: '100000', value: String(ev.capacity) });
  const locIn = el('input', { className: 'input', type: 'text', value: ev.location || '' });
  const venueIn = el('input', { className: 'input', type: 'text', value: ev.venue || '' });
  const imgIn = el('input', { className: 'input', type: 'text', value: ev.image_url || '' });
  const descIn = el('textarea', { className: 'input', value: ev.description || '' });
  descIn.value = ev.description || '';
  const pubChk = el('input', { type: 'checkbox', checked: ev.is_published !== false });
  const fileIn = el('input', { className: 'input', type: 'file', accept: 'image/png,image/jpeg,image/webp' });

  fileIn.addEventListener('change', () => {
    const file = fileIn.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const up = await apiRequest('/api/events/upload-image', {
          method: 'POST',
          body: JSON.stringify({ filename: file.name, dataUrl: reader.result }),
        });
        imgIn.value = up.image_url;
        showToast('Cover image uploaded.', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
    reader.readAsDataURL(file);
  });

  const saveBtn = el('button', { type: 'submit', className: 'btn btn-primary', text: 'Save Changes' });
  const form = el('form', { className: 'form-grid' }, [
    el('div', { className: 'form-grid-2' }, [
      el('div', { className: 'field' }, [el('label', { text: 'Event Name' }), nameIn]),
      el('div', { className: 'field' }, [el('label', { text: 'Category' }), catSel]),
      el('div', { className: 'field' }, [el('label', { text: 'Capacity' }), capIn]),
      el('div', { className: 'field' }, [el('label', { text: 'City / Location' }), locIn]),
      el('div', { className: 'field' }, [el('label', { text: 'Venue' }), venueIn]),
      el('div', { className: 'field' }, [el('label', { text: 'Image URL or /uploads/' }), imgIn]),
    ]),
    el('div', { className: 'field' }, [el('label', { text: 'Upload New Cover Image' }), fileIn]),
    el('div', { className: 'field' }, [el('label', { text: 'Description' }), descIn]),
    el('label', { style: 'display: inline-flex; align-items: center; gap: 8px; font-size: 13.5px;' }, [
      pubChk,
      el('span', { text: 'Published in public catalog' }),
    ]),
    el('div', { className: 'booking-actions' }, [
      saveBtn,
      el('button', {
        type: 'button',
        className: 'btn btn-secondary',
        text: 'Cancel',
        onClick: () => container.classList.add('hidden'),
      }),
    ]),
  ]);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const imgUrl = imgIn.value.trim();
    if (imgUrl && !isValidHttpUrl(imgUrl)) {
      showToast('Invalid image URL.', 'error');
      return;
    }
    setButtonLoading(saveBtn, true, 'Saving...');
    try {
      await apiRequest(`/api/events/${encodeURIComponent(ev.id)}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: nameIn.value.trim(),
          category: catSel.value,
          capacity: Number(capIn.value),
          location: locIn.value.trim() || null,
          venue: venueIn.value.trim() || null,
          image_url: imgUrl || null,
          description: descIn.value.trim() || null,
          is_published: pubChk.checked,
        }),
      });
      showToast('Event updated!', 'success');
      container.classList.add('hidden');
      await renderEventsManagement();
    } catch (err) {
      showToast(err.message, 'error');
      setButtonLoading(saveBtn, false);
    }
  });

  container.appendChild(
    el('section', { className: 'card stack-md', style: 'border-color: var(--primary); margin-bottom: 18px;' }, [
      el('h3', { className: 'card-title', text: `Edit: ${ev.name}` }),
      form,
    ])
  );
  container.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

/* ==================== 3. ADD NEW EVENT ==================== */
function renderAddEvent() {
  stageEl.textContent = '';

  const nameIn = el('input', { className: 'input', type: 'text', required: true, minlength: '3', maxlength: '100', placeholder: 'e.g., Sunburn Arena Night' });
  const catSel = el('select', { className: 'input' });
  for (const c of ['Music', 'Sports', 'Technology', 'Education', 'Entertainment', 'Food', 'Culture', 'Art', 'Business', 'General']) {
    catSel.appendChild(el('option', { value: c, text: c }));
  }
  const capIn = el('input', { className: 'input', type: 'number', required: true, min: '1', max: '100000', value: '200' });
  const locIn = el('input', { className: 'input', type: 'text', placeholder: 'e.g., Hyderabad' });
  const venueIn = el('input', { className: 'input', type: 'text', placeholder: 'e.g., Shilpakala Vedika' });
  const startIn = el('input', { className: 'input', type: 'datetime-local' });
  const endIn = el('input', { className: 'input', type: 'datetime-local' });
  const imgIn = el('input', { className: 'input', type: 'text', placeholder: '/images/covers/music.svg or https://...' });
  const fileIn = el('input', { className: 'input', type: 'file', accept: 'image/png,image/jpeg,image/webp' });
  const descIn = el('textarea', { className: 'input', placeholder: 'Describe the schedule and seating experience...' });
  const platIn = el('input', { className: 'input', type: 'number', min: '0', value: '2499' });
  const goldIn = el('input', { className: 'input', type: 'number', min: '0', value: '1499' });
  const genIn = el('input', { className: 'input', type: 'number', min: '0', value: '699' });
  const preview = el('img', { src: '/images/covers/music.svg', alt: 'Preview' });

  const updatePreview = () => {
    const val = imgIn.value.trim();
    applyEventImage(preview, isValidHttpUrl(val) ? val : '', nameIn.value.trim() || 'Preview');
  };
  imgIn.addEventListener('input', updatePreview);

  fileIn.addEventListener('change', () => {
    const file = fileIn.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      showToast('Image must be <= 2 MB.', 'error');
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const up = await apiRequest('/api/events/upload-image', {
          method: 'POST',
          body: JSON.stringify({ filename: file.name, dataUrl: reader.result }),
        });
        imgIn.value = up.image_url;
        updatePreview();
        showToast('Cover image uploaded.', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
    reader.readAsDataURL(file);
  });

  const submitBtn = el('button', { type: 'submit', className: 'btn btn-primary', text: 'Create Event' });
  const form = el('form', { className: 'form-grid' }, [
    el('div', { className: 'form-grid-2' }, [
      el('div', { className: 'field' }, [el('label', { text: 'Event Name' }), nameIn]),
      el('div', { className: 'field' }, [el('label', { text: 'Category' }), catSel]),
      el('div', { className: 'field' }, [el('label', { text: 'Total Seat Capacity' }), capIn]),
      el('div', { className: 'field' }, [el('label', { text: 'City / Location' }), locIn]),
      el('div', { className: 'field' }, [el('label', { text: 'Venue' }), venueIn]),
      el('div', { className: 'field' }, [el('label', { text: 'Start Date & Time' }), startIn]),
      el('div', { className: 'field' }, [el('label', { text: 'End Date & Time' }), endIn]),
      el('div', { className: 'field' }, [el('label', { text: 'Cover Image URL' }), imgIn]),
    ]),
    el('div', { className: 'form-grid-2' }, [
      el('div', { className: 'field' }, [el('label', { text: 'Or Upload Cover Image (PNG/JPG/WebP)' }), fileIn]),
      el('div', { className: 'event-detail-media', style: 'max-width: 280px;' }, preview),
    ]),
    el('div', { className: 'form-grid-2' }, [
      el('div', { className: 'field' }, [el('label', { text: 'Platinum Tier Price (INR)' }), platIn]),
      el('div', { className: 'field' }, [el('label', { text: 'Gold Tier Price (INR)' }), goldIn]),
      el('div', { className: 'field' }, [el('label', { text: 'General Tier Price (INR)' }), genIn]),
    ]),
    el('div', { className: 'field' }, [el('label', { text: 'Description' }), descIn]),
    el('div', { className: 'booking-actions' }, [submitBtn]),
  ]);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = nameIn.value.trim();
    const capacity = Number(capIn.value);
    if (name.length < 3 || !Number.isInteger(capacity) || capacity < 1) {
      showToast('Provide a valid event name and positive seat capacity.', 'error');
      return;
    }
    const tiers = [
      { name: 'Platinum', price_cents: Math.max(0, Math.round(Number(platIn.value || 0) * 100)) },
      { name: 'Gold', price_cents: Math.max(0, Math.round(Number(goldIn.value || 0) * 100)) },
      { name: 'General', price_cents: Math.max(0, Math.round(Number(genIn.value || 0) * 100)) },
    ];

    setButtonLoading(submitBtn, true, 'Creating...');
    try {
      const created = await apiRequest('/api/events', {
        method: 'POST',
        body: JSON.stringify({
          name,
          capacity,
          category: catSel.value,
          location: locIn.value.trim() || null,
          venue: venueIn.value.trim() || null,
          description: descIn.value.trim() || null,
          image_url: imgIn.value.trim() || `/images/covers/${catSel.value.toLowerCase()}.svg`,
          event_date: startIn.value ? new Date(startIn.value).toISOString() : null,
          end_date: endIn.value ? new Date(endIn.value).toISOString() : null,
          seat_tiers: tiers,
        }),
      });
      showToast(`Created "${created.name}" (${created.capacity} seats)!`, 'success');
      switchSection('events');
    } catch (err) {
      showToast(err.message, 'error');
      setButtonLoading(submitBtn, false);
    }
  });

  stageEl.appendChild(el('section', { className: 'card stack-md', style: 'max-width: 820px;' }, [
    el('h2', { className: 'card-title', text: 'Event Configuration & Seat Tiers' }),
    form,
  ]));
}

/* ==================== 4. BOOKINGS MANAGEMENT ==================== */
async function renderBookingsManagement() {
  stageEl.textContent = '';
  const eventsRes = await apiRequest('/api/admin/events');
  const events = eventsRes.events || [];

  const filterState = {
    event_id: '',
    status: '',
    q: globalSearchQuery || '',
    page: 1,
  };

  const eventSel = el('select', { className: 'input' }, el('option', { value: '', text: 'All managed events' }));
  for (const ev of events) {
    eventSel.appendChild(el('option', { value: ev.id, text: ev.name }));
  }
  const statusSel = el('select', { className: 'input' }, [
    el('option', { value: '', text: 'All statuses' }),
    el('option', { value: 'confirmed', text: 'Confirmed' }),
    el('option', { value: 'held', text: 'Active Hold' }),
    el('option', { value: 'cancelled', text: 'Cancelled' }),
    el('option', { value: 'expired', text: 'Expired' }),
  ]);
  const qIn = el('input', { className: 'input', type: 'search', placeholder: 'Search code, customer, email, or event...', value: filterState.q });

  const tableHost = el('div', { className: 'stack-md' });
  const pagerHost = el('div', { className: 'booking-actions', style: 'justify-content: center;' });

  async function loadBookingsPage() {
    const params = new URLSearchParams({ page: String(filterState.page), limit: '15' });
    if (filterState.event_id) params.set('event_id', filterState.event_id);
    if (filterState.status) params.set('status', filterState.status);
    if (filterState.q) params.set('q', filterState.q);

    const data = await apiRequest(`/api/admin/bookings?${params.toString()}`);
    tableHost.textContent = '';
    pagerHost.textContent = '';

    const list = data.bookings || [];
    if (list.length === 0) {
      renderEmptyState(tableHost, { message: 'No reservations match your filter criteria.' });
      return;
    }

    const tbody = el('tbody');
    for (const b of list) {
      const canCancel = b.status === 'held' || b.status === 'confirmed';
      const cancelBtn = canCancel
        ? el('button', {
            type: 'button',
            className: 'btn btn-danger btn-sm',
            text: 'Cancel',
            onClick: async () => {
              const ok = await confirmDialog({
                title: 'Cancel reservation?',
                message: `Cancel ${b.booking_code} for ${b.customer_name} and release ${b.seats} seat(s)?`,
                confirmText: 'Cancel Booking',
                cancelText: 'Keep',
                danger: true,
              });
              if (!ok) return;
              setButtonLoading(cancelBtn, true, 'Cancelling...');
              try {
                await apiRequest(`/api/admin/bookings/${encodeURIComponent(b.id)}/cancel`, {
                  method: 'POST',
                });
                showToast(`Booking ${b.booking_code} cancelled.`, 'success');
                await loadBookingsPage();
              } catch (err) {
                showToast(err.message, 'error');
                setButtonLoading(cancelBtn, false);
              }
            },
          })
        : null;

      tbody.appendChild(
        el('tr', {}, [
          el('td', { className: 'mono small', text: b.booking_code }),
          el('td', {}, [
            el('div', { style: 'font-weight: 600;', text: b.customer_name }),
            el('div', { className: 'small muted', text: b.customer_email }),
          ]),
          el('td', { text: b.event_name }),
          el('td', { className: 'mono small', text: (b.seat_ids || []).join(', ') || '—' }),
          el('td', { text: String(b.seats) }),
          el('td', { text: formatCurrency(b.total_amount_cents) }),
          el('td', {}, getStatusBadge(b.status)),
          el('td', { className: 'small muted', text: formatEventDate(b.created_at) }),
          el('td', {}, el('div', { className: 'booking-actions' }, [
            el('button', {
              type: 'button',
              className: 'btn btn-secondary btn-sm',
              text: 'Inspect',
              onClick: () => openBookingDetailModal(b),
            }),
            cancelBtn,
          ])),
        ])
      );
    }

    tableHost.appendChild(
      el(
        'div',
        { className: 'data-table-wrap' },
        el('table', { className: 'data-table' }, [
          el('thead', {}, el('tr', {}, [
            el('th', { text: 'Booking ID' }),
            el('th', { text: 'Customer' }),
            el('th', { text: 'Event' }),
            el('th', { text: 'Seats' }),
            el('th', { text: 'Qty' }),
            el('th', { text: 'Value' }),
            el('th', { text: 'Status' }),
            el('th', { text: 'Date' }),
            el('th', { text: '' }),
          ])),
          tbody,
        ])
      )
    );

    const totalPages = Math.max(1, Math.ceil((data.total || 0) / data.limit));
    pagerHost.append(
      el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        disabled: filterState.page <= 1,
        text: 'Previous',
        onClick: () => { filterState.page -= 1; loadBookingsPage(); },
      }),
      el('span', { className: 'small muted', text: `Page ${filterState.page} of ${totalPages} (${data.total} total)` }),
      el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        disabled: filterState.page >= totalPages,
        text: 'Next',
        onClick: () => { filterState.page += 1; loadBookingsPage(); },
      })
    );
  }

  let debounce = null;
  qIn.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      filterState.q = qIn.value.trim();
      filterState.page = 1;
      loadBookingsPage();
    }, 200);
  });
  eventSel.addEventListener('change', () => {
    filterState.event_id = eventSel.value;
    filterState.page = 1;
    loadBookingsPage();
  });
  statusSel.addEventListener('change', () => {
    filterState.status = statusSel.value;
    filterState.page = 1;
    loadBookingsPage();
  });

  stageEl.append(
    el('section', { className: 'filter-panel', style: 'margin-bottom: 18px;' }, [
      el('div', { className: 'filter-controls', style: 'grid-template-columns: 2fr 1fr 1fr;' }, [qIn, eventSel, statusSel]),
    ]),
    tableHost,
    pagerHost
  );
  await loadBookingsPage();
}

/* ==================== 5. SEAT MANAGEMENT ==================== */
async function renderSeatManagement() {
  stageEl.textContent = '';
  const data = await apiRequest('/api/admin/events');
  const events = data.events || [];
  if (events.length === 0) {
    renderEmptyState(stageEl, {
      message: 'Create an event first to manage individual seats.',
      ctaText: 'Add New Event',
      onCtaClick: () => switchSection('add-event'),
    });
    return;
  }

  const savedId = window.sessionStorage.getItem('seatonce_admin_seat_event');
  let selectedId = events.some((e) => e.id === savedId) ? savedId : events[0].id;

  const eventSel = el('select', { className: 'input', style: 'max-width: 420px;' });
  for (const ev of events) {
    eventSel.appendChild(el('option', { value: ev.id, text: `${ev.name} (${ev.capacity} seats)`, selected: ev.id === selectedId }));
  }

  const mapHost = el('div', { className: 'card stack-md' });
  let rowPage = 1;

  async function loadSeatGrid() {
    mapHost.textContent = '';
    const seatRes = await apiRequest(`/api/events/${encodeURIComponent(selectedId)}/seats`);
    const seats = seatRes.seats || [];

    const byRow = new Map();
    for (const s of seats) {
      if (!byRow.has(s.row_label)) byRow.set(s.row_label, []);
      byRow.get(s.row_label).push(s);
    }

    const rowEntries = Array.from(byRow.entries());
    const perPage = 15;
    const totalPages = Math.max(1, Math.ceil(rowEntries.length / perPage));
    if (rowPage > totalPages) rowPage = totalPages;
    const visible = rowEntries.slice((rowPage - 1) * perPage, rowPage * perPage);

    const rowsDiv = el('div', { className: 'seat-rows' });
    for (const [lbl, list] of visible) {
      const btns = list.map((s) => {
        const canToggle = s.status === 'available' || s.status === 'disabled';
        let cls = 'seat-btn';
        if (s.status === 'available') cls += ' seat-available';
        else if (s.status === 'disabled') cls += ' seat-disabled';
        else if (s.status === 'booked') cls += ' seat-booked';
        else cls += ' seat-held-by-other';

        const b = el('button', {
          type: 'button',
          className: cls,
          disabled: !canToggle,
          title: `${s.seat_code} (${s.category_name} · ${formatCurrency(s.price_cents)}) — ${s.status}. ${canToggle ? 'Click to toggle disabled.' : 'Currently held/booked.'}`,
          text: s.seat_code,
        });
        if (canToggle) {
          b.addEventListener('click', async () => {
            try {
              await apiRequest(`/api/events/${encodeURIComponent(selectedId)}/seats/${encodeURIComponent(s.seat_code)}`, {
                method: 'PATCH',
                body: JSON.stringify({ is_disabled: s.status !== 'disabled' }),
              });
              showToast(`Seat ${s.seat_code} ${s.status === 'disabled' ? 'enabled' : 'disabled'}.`, 'success');
              await loadSeatGrid();
            } catch (err) {
              showToast(err.message, 'error');
            }
          });
        }
        return b;
      });
      rowsDiv.appendChild(
        el('div', { className: 'seat-row' }, [
          el('span', { className: 'seat-row-label', text: lbl }),
          el('div', { className: 'seat-row-seats' }, btns),
        ])
      );
    }

    const pager = el('div', { className: 'booking-actions' });
    if (totalPages > 1) {
      pager.append(
        el('button', {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          disabled: rowPage <= 1,
          text: 'Prev rows',
          onClick: () => { rowPage -= 1; loadSeatGrid(); },
        }),
        el('span', { className: 'small muted', text: `Page ${rowPage}/${totalPages}` }),
        el('button', {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          disabled: rowPage >= totalPages,
          text: 'Next rows',
          onClick: () => { rowPage += 1; loadSeatGrid(); },
        })
      );
    }

    const catEditor = el('div', { className: 'stats-row', style: 'align-items: center;' });
    const cats = seatRes.seat_categories || [];
    const tierInputs = cats.map((cat) => {
      const inp = el('input', {
        className: 'input',
        type: 'number',
        min: '0',
        style: 'width: 110px; min-height: 34px;',
        value: String(Math.round((cat.price_cents || 0) / 100)),
      });
      catEditor.appendChild(
        el('div', { style: 'display: inline-flex; align-items: center; gap: 6px;' }, [
          el('span', { className: 'small', style: 'font-weight: 600;', text: `${cat.name} (₹):` }),
          inp,
        ])
      );
      return { name: cat.name, inp };
    });
    if (tierInputs.length > 0) {
      const saveTiersBtn = el('button', {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        text: 'Save Seat Categories',
        onClick: async () => {
          setButtonLoading(saveTiersBtn, true, 'Saving...');
          try {
            await apiRequest(`/api/events/${encodeURIComponent(selectedId)}/seat-categories`, {
              method: 'PUT',
              body: JSON.stringify({
                seat_tiers: tierInputs.map((t) => ({
                  name: t.name,
                  price_cents: Math.max(0, Math.round(Number(t.inp.value || 0) * 100)),
                })),
              }),
            });
            showToast('Seat category prices updated.', 'success');
            await loadSeatGrid();
          } catch (err) {
            showToast(err.message, 'error');
            setButtonLoading(saveTiersBtn, false);
          }
        },
      });
      catEditor.appendChild(saveTiersBtn);
    }

    mapHost.append(
      catEditor,
      el('div', { className: 'event-card-top' }, [
        el('p', { className: 'small muted', style: 'margin: 0;', text: 'Click any green (Available) seat to disable it, or grey (Disabled) seat to re-enable. Active held/booked seats cannot be disabled.' }),
        pager,
      ]),
      el('div', { className: 'screen-indicator', text: 'STAGE / SCREEN' }),
      el('div', { className: 'seat-map-scroll' }, rowsDiv)
    );
  }

  eventSel.addEventListener('change', () => {
    selectedId = eventSel.value;
    rowPage = 1;
    window.sessionStorage.setItem('seatonce_admin_seat_event', selectedId);
    loadSeatGrid();
  });

  stageEl.append(
    el('div', { className: 'card', style: 'margin-bottom: 18px; display: flex; align-items: center; gap: 14px; flex-wrap: wrap;' }, [
      el('strong', { className: 'small', text: 'Select Event:' }),
      eventSel,
    ]),
    mapHost
  );
  await loadSeatGrid();
}

/* ==================== 6. USERS, ROLES & CUSTOMERS ==================== */
let userLookupEmail = '';
let userLookupRole = '';

async function renderCustomers() {
  renderSkeletonGrid(stageEl, 2);
  const userQuery = new URLSearchParams();
  if (globalSearchQuery) userQuery.set('q', globalSearchQuery);
  if (userLookupEmail) userQuery.set('email', userLookupEmail);
  if (userLookupRole) userQuery.set('role', userLookupRole);
  const userQueryStr = userQuery.toString() ? `?${userQuery.toString()}` : '';
  const custQueryStr = globalSearchQuery ? `?q=${encodeURIComponent(globalSearchQuery)}` : '';

  const [usersData, custData] = await Promise.all([
    apiRequest(`/api/admin/users${userQueryStr}`),
    apiRequest(`/api/admin/customers${custQueryStr}`),
  ]);
  const usersList = usersData.users || [];
  const ps = usersData.platform_stats || {};
  const list = custData.customers || [];
  stageEl.textContent = '';

  const isSuper = currentRole === 'SUPER_ADMIN';
  const isAdminUser = currentRole === 'ADMIN';
  const meId = getUser()?.id;

  const statsGrid = el('section', { className: 'kpi-grid' }, [
    buildKpiCard(
      'Total Platform Users',
      (ps.total_users || 0).toLocaleString(),
      `${ps.super_admin_count || 0} Super · ${ps.admin_count || 0} Admin · ${ps.organizer_count || 0} Org · ${ps.support_staff_count || 0} Support · ${ps.user_count || 0} User`
    ),
    buildKpiCard('Platform Events', (ps.total_events || 0).toLocaleString(), `${ps.published_events || 0} published`),
    buildKpiCard('Platform Confirmed Seats', (ps.total_confirmed_tickets || 0).toLocaleString(), `${ps.total_active_holds || 0} currently held`),
    buildKpiCard('Platform Capacity', (ps.total_capacity || 0).toLocaleString(), `${(ps.total_available_seats || 0).toLocaleString()} available`),
  ]);

  let createCard = null;
  if (isSuper) {
    const cName = el('input', { className: 'input', type: 'text', required: true, placeholder: 'Full name' });
    const cEmail = el('input', { className: 'input', type: 'email', required: true, placeholder: 'staff@seatonce.demo' });
    const cPass = el('input', { className: 'input', type: 'password', required: true, minlength: '8', placeholder: 'Min 8 characters' });
    const cRole = el('select', { className: 'input' }, ALL_ROLES.map((r) => el('option', { value: r, text: r, selected: r === 'ADMIN' })));
    const createBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-sm', text: 'Create Account' });

    const createForm = el('form', { className: 'form-grid-2', style: 'align-items: end;' }, [
      el('div', { className: 'field' }, [el('label', { text: 'Name' }), cName]),
      el('div', { className: 'field' }, [el('label', { text: 'Email' }), cEmail]),
      el('div', { className: 'field' }, [el('label', { text: 'Password' }), cPass]),
      el('div', { className: 'field' }, [el('label', { text: 'Role' }), cRole]),
      createBtn,
    ]);

    createForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      setButtonLoading(createBtn, true, 'Creating...');
      try {
        await apiRequest('/api/admin/users', {
          method: 'POST',
          body: JSON.stringify({
            name: cName.value.trim(),
            email: cEmail.value.trim(),
            password: cPass.value,
            role: cRole.value,
          }),
        });
        showToast(`Created ${cRole.value} account for ${cEmail.value.trim()}.`, 'success');
        await renderCustomers();
      } catch (err) {
        showToast(err.message, 'error');
        setButtonLoading(createBtn, false);
      }
    });

    createCard = el('section', { className: 'card stack-md', style: 'margin-bottom: 18px; border-color: var(--primary);' }, [
      el('h2', { className: 'card-title', text: 'Create Admin / Staff / Organizer Account (SUPER_ADMIN)' }),
      createForm,
    ]);
  }

  const emailSearchInput = el('input', {
    id: 'user-lookup-email',
    className: 'input',
    type: 'search',
    value: userLookupEmail,
    placeholder: 'Find registered user by email (e.g. user@example.com)...',
  });
  const roleFilterSel = el(
    'select',
    { id: 'user-lookup-role', className: 'input', style: 'max-width: 190px;' },
    [
      el('option', { value: '', text: 'All Roles', selected: userLookupRole === '' }),
      ...ALL_ROLES.map((r) => el('option', { value: r, text: r, selected: r === userLookupRole })),
    ]
  );
  const findBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-sm', text: 'Find User' });
  const resetFilterBtn = el('button', {
    type: 'button',
    className: 'btn btn-ghost btn-sm',
    text: 'Clear',
    onClick: async () => {
      userLookupEmail = '';
      userLookupRole = '';
      await renderCustomers();
    },
  });

  const lookupForm = el(
    'form',
    {
      className: 'filter-controls',
      style: 'display: flex; gap: 10px; flex-wrap: wrap; align-items: center;',
    },
    [emailSearchInput, roleFilterSel, findBtn, resetFilterBtn]
  );
  lookupForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    userLookupEmail = emailSearchInput.value.trim();
    userLookupRole = roleFilterSel.value;
    await renderCustomers();
  });

  const usersTbody = el('tbody');
  for (const u of usersList) {
    const canToggleActive =
      (isSuper && u.id !== meId) || (isAdminUser && u.role === 'USER');

    let roleCell;
    if (isSuper && u.id !== meId) {
      const roleSel = el(
        'select',
        { className: 'input', style: 'min-height: 32px; padding: 4px 8px; width: auto;' },
        ALL_ROLES.map((r) => el('option', { value: r, text: r, selected: r === u.role }))
      );
      const applyRoleBtn = el('button', {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        text: 'Assign Role',
        onClick: async () => {
          setButtonLoading(applyRoleBtn, true, 'Saving...');
          try {
            await apiRequest(`/api/admin/users/${encodeURIComponent(u.id)}`, {
              method: 'PATCH',
              body: JSON.stringify({ role: roleSel.value }),
            });
            showToast(`Assigned ${roleSel.value} to ${u.email}.`, 'success');
            await renderCustomers();
          } catch (err) {
            showToast(err.message, 'error');
            roleSel.value = u.role;
            setButtonLoading(applyRoleBtn, false);
          }
        },
      });
      roleCell = el(
        'td',
        {},
        el('div', { style: 'display: flex; align-items: center; gap: 6px; flex-wrap: wrap;' }, [
          roleSel,
          applyRoleBtn,
        ])
      );
    } else {
      const selfNote = u.id === meId ? ' (You)' : '';
      roleCell = el('td', {}, el('span', { className: u.role === 'USER' ? 'badge badge-muted' : 'badge badge-orange', text: `${u.role}${selfNote}` }));
    }

    const activeBadge = el('span', {
      className: u.is_active === false ? 'badge badge-danger' : 'badge badge-success',
      text: u.is_active === false ? 'Inactive' : 'Active',
    });

    const toggleBtn = canToggleActive
      ? el('button', {
          type: 'button',
          className: u.is_active === false ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm',
          text: u.is_active === false ? 'Activate' : 'Deactivate',
          onClick: async () => {
            try {
              await apiRequest(`/api/admin/users/${encodeURIComponent(u.id)}`, {
                method: 'PATCH',
                body: JSON.stringify({ is_active: u.is_active === false }),
              });
              showToast(`${u.email} ${u.is_active === false ? 'activated' : 'deactivated'}.`, 'success');
              await renderCustomers();
            } catch (err) {
              showToast(err.message, 'error');
            }
          },
        })
      : el('span', { className: 'small muted', text: 'Read-only' });

    const resetLinkBtn =
      isSuper && u.id !== meId && u.is_active !== false
        ? el('button', {
            type: 'button',
            className: 'btn btn-ghost btn-sm',
            text: 'Reset Link',
            onClick: async () => {
              setButtonLoading(resetLinkBtn, true, 'Generating...');
              try {
                const res = await apiRequest(`/api/admin/users/${encodeURIComponent(u.id)}/reset-link`, {
                  method: 'POST',
                });
                if (navigator.clipboard && navigator.clipboard.writeText) {
                  navigator.clipboard.writeText(res.reset_url).catch(() => {});
                }
                const linkBanner = el('div', {
                  className: 'card stack-sm',
                  style: 'margin-bottom: 14px; border-color: var(--primary); background: var(--primary-soft);',
                }, [
                  el('strong', { text: `Single-use password reset link for ${res.user_email} (expires in ${res.expires_in_minutes}m):` }),
                  el('div', { className: 'mono small', style: 'word-break: break-all;' }, res.reset_url),
                  el('div', { style: 'display: flex; gap: 8px; flex-wrap: wrap;' }, [
                    el('a', { href: res.reset_url, target: '_blank', rel: 'noopener', className: 'btn btn-primary btn-sm', text: 'Open Reset Page' }),
                    el('button', { type: 'button', className: 'btn btn-ghost btn-sm', text: 'Dismiss', onClick: () => linkBanner.remove() }),
                  ]),
                ]);
                usersSection.insertBefore(linkBanner, usersSection.children[1] || null);
                showToast(`Reset link generated for ${u.email}.`, 'success');
              } catch (err) {
                showToast(err.message, 'error');
              } finally {
                setButtonLoading(resetLinkBtn, false);
              }
            },
          })
        : null;

    const actionCell = toggleBtn
      ? el('div', { style: 'display: flex; align-items: center; gap: 6px; flex-wrap: wrap;' }, [toggleBtn, resetLinkBtn].filter(Boolean))
      : el('span', { className: 'small muted', text: 'Read-only' });

    usersTbody.appendChild(
      el('tr', {}, [
        el('td', { style: 'font-weight: 600;', text: u.name }),
        el('td', { className: 'small muted', text: u.email }),
        roleCell,
        el('td', {}, activeBadge),
        el('td', { text: `${u.confirmed_bookings} / ${u.total_reservations}` }),
        el('td', { className: 'small muted', text: formatEventDate(u.created_at) }),
        el('td', {}, actionCell),
      ])
    );
  }

  const usersSection = el('section', { className: 'card stack-md', style: 'margin-bottom: 18px;' }, [
    el('div', { style: 'display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px;' }, [
      el('h2', {
        className: 'card-title',
        text: isSuper ? `Find Users & Assign Roles (${usersList.length})` : `Platform Users (${usersList.length})`,
      }),
    ]),
    lookupForm,
    usersList.length === 0
      ? el('p', { className: 'small muted', text: 'No matching registered users found.' })
      : el(
          'div',
          { className: 'data-table-wrap' },
          el('table', { className: 'data-table' }, [
            el('thead', {}, el('tr', {}, [
              el('th', { text: 'Name' }),
              el('th', { text: 'Email' }),
              el('th', { text: 'Role' }),
              el('th', { text: 'Status' }),
              el('th', { text: 'Confirmed / Total' }),
              el('th', { text: 'Joined' }),
              el('th', { text: 'Actions' }),
            ])),
            usersTbody,
          ])
        ),
  ]);

  const tbody = el('tbody');
  for (const c of list) {
    tbody.appendChild(
      el('tr', {}, [
        el('td', { style: 'font-weight: 600;', text: c.name }),
        el('td', { className: 'small muted', text: c.email }),
        el('td', { text: String(c.total_reservations) }),
        el('td', { text: String(c.confirmed_bookings) }),
        el('td', { text: String(c.seats_booked) }),
        el('td', { text: formatCurrency(c.booking_value_cents) }),
        el('td', { className: 'small muted', text: formatEventDate(c.last_activity_at) }),
      ])
    );
  }

  const buyersSection = el('section', { className: 'card stack-md' }, [
    el('h2', { className: 'card-title', text: `Event Customers (${list.length})` }),
    list.length === 0
      ? el('p', { className: 'small muted', text: 'No customer reservations found yet.' })
      : el(
          'div',
          { className: 'data-table-wrap' },
          el('table', { className: 'data-table' }, [
            el('thead', {}, el('tr', {}, [
              el('th', { text: 'Name' }),
              el('th', { text: 'Email' }),
              el('th', { text: 'Reservations' }),
              el('th', { text: 'Confirmed' }),
              el('th', { text: 'Seats Booked' }),
              el('th', { text: 'Booking Value' }),
              el('th', { text: 'Last Activity' }),
            ])),
            tbody,
          ])
        ),
  ]);

  stageEl.append(statsGrid, createCard || '', usersSection, buyersSection);
}

/* ==================== 6B. SUPPORT DESK ==================== */
async function renderSupportDesk() {
  stageEl.textContent = '';
  const statusFilter = el('select', { className: 'input', style: 'max-width: 220px;' }, [
    el('option', { value: '', text: 'All Ticket Statuses' }),
    el('option', { value: 'open', text: 'Open' }),
    el('option', { value: 'in_progress', text: 'In Progress' }),
    el('option', { value: 'resolved', text: 'Resolved' }),
    el('option', { value: 'closed', text: 'Closed' }),
  ]);
  const listHost = el('div', { className: 'stack-md' });

  async function loadTickets() {
    const params = new URLSearchParams();
    if (statusFilter.value) params.set('status', statusFilter.value);
    if (globalSearchQuery) params.set('q', globalSearchQuery);

    const data = await apiRequest(`/api/support/tickets?${params.toString()}`);
    const tickets = data.tickets || [];
    listHost.textContent = '';

    if (tickets.length === 0) {
      renderEmptyState(listHost, { message: 'No customer support tickets match the current filter.' });
      return;
    }

    for (const t of tickets) {
      const sel = el(
        'select',
        { className: 'input', style: 'width: auto; min-height: 36px;' },
        ['open', 'in_progress', 'resolved', 'closed'].map((s) =>
          el('option', { value: s, text: s.replace('_', ' ').toUpperCase(), selected: s === t.status })
        )
      );
      const notesIn = el('input', {
        className: 'input',
        type: 'text',
        placeholder: 'Add support resolution notes...',
        value: t.staff_notes || '',
      });
      const saveBtn = el('button', {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        text: 'Update Ticket',
        onClick: async () => {
          setButtonLoading(saveBtn, true, 'Saving...');
          try {
            await apiRequest(`/api/support/tickets/${encodeURIComponent(t.id)}`, {
              method: 'PATCH',
              body: JSON.stringify({
                status: sel.value,
                staff_notes: notesIn.value.trim() || null,
                assign_to_me: true,
              }),
            });
            showToast('Support ticket updated.', 'success');
            await loadTickets();
          } catch (err) {
            showToast(err.message, 'error');
            setButtonLoading(saveBtn, false);
          }
        },
      });

      listHost.appendChild(
        el('article', { className: 'card stack-sm' }, [
          el('div', { className: 'event-card-top' }, [
            el('div', {}, [
              el('h3', { className: 'card-title', text: t.subject }),
              el('div', {
                className: 'small muted',
                text: `${t.customer_name} (${t.customer_email})${t.booking_code ? ` · Booking ${t.booking_code}` : ''}`,
              }),
            ]),
            el('span', { className: t.status === 'resolved' || t.status === 'closed' ? 'badge badge-success' : 'badge badge-warning', text: t.status.replace('_', ' ').toUpperCase() }),
          ]),
          el('p', { className: 'small', style: 'margin: 0;', text: t.message }),
          el('div', { style: 'display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-top: 6px;' }, [
            sel,
            notesIn,
            saveBtn,
          ]),
        ])
      );
    }
  }

  statusFilter.addEventListener('change', loadTickets);
  stageEl.append(
    el('div', { className: 'card', style: 'margin-bottom: 18px; display: flex; gap: 12px; align-items: center;' }, [
      el('strong', { className: 'small', text: 'Filter Status:' }),
      statusFilter,
    ]),
    listHost
  );
  await loadTickets();
}

/* ==================== 7. CALENDAR ==================== */
function renderAdminCalendar() {
  stageEl.textContent = '';
  const card = el('section', { className: 'card stack-md' });
  stageEl.appendChild(card);
  mountCalendarWidget(card, { scope: 'admin' });
}

/* ==================== 8. ANALYTICS ==================== */
async function renderAnalytics() {
  renderSkeletonGrid(stageEl, 2);
  const a = await apiRequest('/api/admin/analytics');
  stageEl.textContent = '';

  const grid = el('section', { className: 'charts-grid' }, [
    el('article', { className: 'chart-card' }, [
      el('h3', { className: 'card-title', text: 'Weekly Ticket Sales' }),
      el('div', { className: 'chart-canvas-wrap' }, el('canvas', { id: 'an-weekly' })),
    ]),
    el('article', { className: 'chart-card' }, [
      el('h3', { className: 'card-title', text: 'Monthly Confirmed Booking Value (INR)' }),
      el('div', { className: 'chart-canvas-wrap' }, el('canvas', { id: 'an-monthly' })),
    ]),
    el('article', { className: 'chart-card' }, [
      el('h3', { className: 'card-title', text: 'Booking Status' }),
      el('div', { className: 'chart-canvas-wrap' }, el('canvas', { id: 'an-status' })),
    ]),
    el('article', { className: 'chart-card' }, [
      el('h3', { className: 'card-title', text: 'Event Popularity' }),
      el('div', { className: 'chart-canvas-wrap' }, el('canvas', { id: 'an-pop' })),
    ]),
    el('article', { className: 'chart-card' }, [
      el('h3', { className: 'card-title', text: 'Seat Occupancy' }),
      el('div', { className: 'chart-canvas-wrap' }, el('canvas', { id: 'an-occ' })),
    ]),
    el('article', { className: 'chart-card' }, [
      el('h3', { className: 'card-title', text: 'Event Category Distribution' }),
      el('div', { className: 'chart-canvas-wrap' }, el('canvas', { id: 'an-cat' })),
    ]),
  ]);

  stageEl.appendChild(grid);

  renderBarOrLineChart('an-weekly', {
    type: 'line',
    labels: (a.weekly_ticket_sales || []).map((w) => w.label),
    data: (a.weekly_ticket_sales || []).map((w) => w.tickets_sold),
    label: 'Tickets Sold',
    color: '#F47B35',
  });
  renderBarOrLineChart('an-monthly', {
    type: 'bar',
    labels: (a.monthly_booking_value || []).map((m) => m.label),
    data: (a.monthly_booking_value || []).map((m) => Math.round((m.booking_value_cents || 0) / 100)),
    label: 'Booking Value (INR)',
    color: '#0f172a',
  });
  renderDoughnutChart('an-status', {
    labels: (a.booking_status || []).map((s) => s.status.toUpperCase()),
    data: (a.booking_status || []).map((s) => s.count),
    colors: ['#16a34a', '#f59e0b', '#dc2626', '#64748b'],
  });
  renderBarOrLineChart('an-pop', {
    type: 'bar',
    labels: (a.event_popularity || []).slice(0, 8).map((e) => e.name.slice(0, 14)),
    data: (a.event_popularity || []).slice(0, 8).map((e) => e.confirmed_seats),
    label: 'Confirmed Seats',
    color: '#F47B35',
  });
  const occ = a.seat_occupancy || { confirmed: 0, held: 0, available: 0 };
  renderDoughnutChart('an-occ', {
    labels: ['Confirmed', 'Held', 'Available'],
    data: [occ.confirmed, occ.held, occ.available],
    colors: ['#F47B35', '#f59e0b', '#16a34a'],
  });
  renderDoughnutChart('an-cat', {
    labels: (a.category_distribution || []).map((c) => c.category),
    data: (a.category_distribution || []).map((c) => c.event_count),
    colors: ['#F47B35', '#0f172a', '#2563eb', '#16a34a', '#d97706', '#7c3aed', '#e11d48', '#0284c7'],
  });
}

/* ==================== 9. FINANCIAL REPORTS ==================== */
async function renderFinancialReports() {
  stageEl.textContent = '';

  const fromIn = el('input', { className: 'input', type: 'date' });
  const toIn = el('input', { className: 'input', type: 'date' });
  const applyBtn = el('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Apply Filter' });
  const host = el('div', { className: 'stack-lg' });

  async function loadReport() {
    const params = new URLSearchParams();
    if (fromIn.value) params.set('from', new Date(fromIn.value).toISOString());
    if (toIn.value) params.set('to', new Date(`${toIn.value}T23:59:59Z`).toISOString());

    const data = await apiRequest(`/api/admin/analytics?${params.toString()}`);
    const fs = data.financial_summary;
    host.textContent = '';

    host.appendChild(
      el('div', { className: 'form-info-box', text: data.financial_disclaimer })
    );

    host.appendChild(
      el('section', { className: 'kpi-grid' }, [
        buildKpiCard('Confirmed Booking Value', formatCurrency(fs.total_confirmed_value_cents), 'Derived from confirmed ticket prices'),
        buildKpiCard('Tickets Sold', String(fs.tickets_sold), `${fs.confirmed_bookings} confirmed booking(s)`),
        buildKpiCard('Average Booking Value', formatCurrency(fs.average_booking_value_cents), 'Mean value per confirmed booking'),
        buildKpiCard('Booking Conversion Rate', fs.conversion_rate_pct !== null ? `${fs.conversion_rate_pct}%` : 'Insufficient data', 'Confirmed / total reservations'),
      ])
    );

    const byEventBody = el('tbody');
    for (const row of fs.revenue_by_event || []) {
      byEventBody.appendChild(
        el('tr', {}, [
          el('td', { style: 'font-weight: 600;', text: row.event_name }),
          el('td', { text: row.category }),
          el('td', { text: String(row.tickets_sold) }),
          el('td', { text: formatCurrency(row.booking_value_cents) }),
        ])
      );
    }

    host.appendChild(
      el('section', { className: 'card stack-md' }, [
        el('h3', { className: 'card-title', text: 'Confirmed Booking Value by Event' }),
        el(
          'div',
          { className: 'data-table-wrap' },
          el('table', { className: 'data-table' }, [
            el('thead', {}, el('tr', {}, [
              el('th', { text: 'Event' }),
              el('th', { text: 'Category' }),
              el('th', { text: 'Tickets Sold' }),
              el('th', { text: 'Booking Value' }),
            ])),
            byEventBody,
          ])
        ),
      ])
    );
  }

  applyBtn.addEventListener('click', loadReport);
  stageEl.append(
    el('section', { className: 'card', style: 'display: flex; gap: 12px; align-items: end; flex-wrap: wrap; margin-bottom: 18px;' }, [
      el('div', { className: 'field' }, [el('label', { text: 'From Date' }), fromIn]),
      el('div', { className: 'field' }, [el('label', { text: 'To Date' }), toIn]),
      applyBtn,
    ]),
    host
  );

  await loadReport();
}

/* ==================== 10. AUDIT LOGS & PLATFORM SETTINGS (SUPER_ADMIN) ==================== */
async function renderAuditLogs() {
  renderSkeletonGrid(stageEl, 2);
  const params = new URLSearchParams({ limit: '50' });
  if (globalSearchQuery) params.set('q', globalSearchQuery);
  const data = await apiRequest(`/api/admin/audit-logs?${params.toString()}`);
  const logs = data.logs || [];
  stageEl.textContent = '';

  if (logs.length === 0) {
    renderEmptyState(stageEl, { message: 'No audit log entries recorded yet.' });
    return;
  }

  const tbody = el('tbody');
  for (const log of logs) {
    tbody.appendChild(
      el('tr', {}, [
        el('td', { className: 'small muted', text: formatEventDate(log.created_at) }),
        el('td', {}, [
          el('div', { className: 'small', style: 'font-weight: 600;', text: log.actor_email || 'System' }),
          log.actor_role ? el('span', { className: 'badge badge-muted', text: log.actor_role }) : null,
        ]),
        el('td', { className: 'mono small', text: log.action }),
        el('td', { className: 'mono small', text: `${log.target_type || ''} ${log.target_id || ''}` }),
        el('td', { className: 'mono small muted', text: JSON.stringify(log.details || {}) }),
      ])
    );
  }

  stageEl.appendChild(
    el('section', { className: 'card stack-md' }, [
      el('h2', { className: 'card-title', text: `Platform Audit Logs (${data.total})` }),
      el(
        'div',
        { className: 'data-table-wrap' },
        el('table', { className: 'data-table' }, [
          el('thead', {}, el('tr', {}, [
            el('th', { text: 'Timestamp' }),
            el('th', { text: 'Actor' }),
            el('th', { text: 'Action' }),
            el('th', { text: 'Target' }),
            el('th', { text: 'Details' }),
          ])),
          tbody,
        ])
      ),
    ])
  );
}

async function renderSettings() {
  stageEl.textContent = '';
  const data = await apiRequest('/api/admin/settings');
  const s = data.settings;

  const siteIn = el('input', { className: 'input', type: 'text', value: s.site_name, required: true, maxlength: '80' });
  const emailIn = el('input', { className: 'input', type: 'email', value: s.support_email, required: true });
  const ttlIn = el('input', { className: 'input', type: 'number', min: '10', max: '3600', value: String(s.default_hold_ttl_seconds) });
  const maxIn = el('input', { className: 'input', type: 'number', min: '1', max: '50', value: String(s.default_max_per_hold) });
  const maintIn = el('input', { type: 'checkbox', checked: Boolean(s.maintenance_mode) });
  const saveBtn = el('button', { type: 'submit', className: 'btn btn-primary', text: 'Save Platform Settings' });

  const form = el('form', { className: 'form-grid', style: 'max-width: 520px;' }, [
    el('div', { className: 'field' }, [el('label', { text: 'Platform Site Name' }), siteIn]),
    el('div', { className: 'field' }, [el('label', { text: 'Support Contact Email' }), emailIn]),
    el('div', { className: 'form-grid-2' }, [
      el('div', { className: 'field' }, [el('label', { text: 'Default Hold TTL (seconds)' }), ttlIn]),
      el('div', { className: 'field' }, [el('label', { text: 'Default Max Seats / Hold' }), maxIn]),
    ]),
    el('label', { style: 'display: inline-flex; align-items: center; gap: 8px; font-size: 13.5px;' }, [
      maintIn,
      el('span', { text: 'Maintenance mode indicator' }),
    ]),
    saveBtn,
  ]);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    setButtonLoading(saveBtn, true, 'Saving...');
    try {
      await apiRequest('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify({
          site_name: siteIn.value.trim(),
          support_email: emailIn.value.trim(),
          default_hold_ttl_seconds: Number(ttlIn.value),
          default_max_per_hold: Number(maxIn.value),
          maintenance_mode: maintIn.checked,
        }),
      });
      showToast('Platform settings saved and audited.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setButtonLoading(saveBtn, false);
    }
  });

  stageEl.appendChild(
    el('section', { className: 'card stack-md' }, [
      el('h2', { className: 'card-title', text: 'Global Platform Settings (SUPER_ADMIN Only)' }),
      form,
    ])
  );
}

async function renderCurrentSection() {
  try {
    if (currentSection === 'overview') await renderOverview();
    else if (currentSection === 'events') await renderEventsManagement();
    else if (currentSection === 'add-event') renderAddEvent();
    else if (currentSection === 'bookings') await renderBookingsManagement();
    else if (currentSection === 'seats') await renderSeatManagement();
    else if (currentSection === 'customers') await renderCustomers();
    else if (currentSection === 'support') await renderSupportDesk();
    else if (currentSection === 'calendar') renderAdminCalendar();
    else if (currentSection === 'analytics') await renderAnalytics();
    else if (currentSection === 'reports') await renderFinancialReports();
    else if (currentSection === 'audit-logs') await renderAuditLogs();
    else if (currentSection === 'settings') await renderSettings();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

renderCurrentSection();
