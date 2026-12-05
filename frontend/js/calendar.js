import { apiRequest } from './api.js';
import { el, formatEventDate, showToast } from './ui.js';

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const CATEGORIES = [
  'All', 'Music', 'Sports', 'Technology', 'Education', 'Entertainment', 'Food', 'Culture', 'Art', 'Business',
];

export async function mountCalendarWidget(container, { scope = 'user' } = {}) {
  if (!container) return;

  let events = [];
  let currentCategory = 'All';
  const today = new Date();
  let viewYear = today.getFullYear();
  let viewMonth = today.getMonth();

  async function loadCalendarData() {
    const params = new URLSearchParams();
    if (scope === 'admin') params.set('scope', 'admin');
    if (currentCategory !== 'All') params.set('category', currentCategory);
    const data = await apiRequest(`/api/calendar?${params.toString()}`);
    events = data.events || [];
    if (events.length > 0 && events[0].event_date) {
      const firstDate = new Date(events[0].event_date);
      if (!Number.isNaN(firstDate.getTime()) && !events.some((e) => {
        const d = new Date(e.event_date);
        return d.getFullYear() === viewYear && d.getMonth() === viewMonth;
      })) {
        viewYear = firstDate.getFullYear();
        viewMonth = firstDate.getMonth();
      }
    }
    render();
  }

  function render() {
    container.textContent = '';

    const catSelect = el('select', { className: 'input', style: 'width: auto; min-width: 150px;' });
    for (const c of CATEGORIES) {
      catSelect.appendChild(el('option', { value: c, text: c, selected: c === currentCategory }));
    }
    catSelect.addEventListener('change', () => {
      currentCategory = catSelect.value;
      loadCalendarData().catch((err) => showToast(err.message, 'error'));
    });

    const headerBar = el('div', { className: 'cal-header-bar' }, [
      el('div', { style: 'display: flex; align-items: center; gap: 10px;' }, [
        el('h2', { className: 'card-title', text: `${MONTHS[viewMonth]} ${viewYear}` }),
        el('span', { className: 'badge badge-muted', text: `${events.length} events` }),
      ]),
      el('div', { className: 'booking-actions' }, [
        catSelect,
        el('button', {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          text: '< Prev',
          onClick: () => {
            viewMonth -= 1;
            if (viewMonth < 0) { viewMonth = 11; viewYear -= 1; }
            render();
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          text: 'Today',
          onClick: () => {
            const now = new Date();
            viewYear = now.getFullYear();
            viewMonth = now.getMonth();
            render();
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          text: 'Next >',
          onClick: () => {
            viewMonth += 1;
            if (viewMonth > 11) { viewMonth = 0; viewYear += 1; }
            render();
          },
        }),
      ]),
    ]);

    const grid = el('div', { className: 'cal-grid' });
    for (const dow of ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']) {
      grid.appendChild(el('div', { className: 'cal-dow', text: dow }));
    }

    const byDayKey = new Map();
    for (const ev of events) {
      if (!ev.event_date) continue;
      const d = new Date(ev.event_date);
      if (Number.isNaN(d.getTime())) continue;
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      if (!byDayKey.has(key)) byDayKey.set(key, []);
      byDayKey.get(key).push(ev);
    }

    const firstDayOfMonth = new Date(viewYear, viewMonth, 1).getDay();
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const totalCells = Math.ceil((firstDayOfMonth + daysInMonth) / 7) * 7;

    for (let i = 0; i < totalCells; i++) {
      const dayNum = i - firstDayOfMonth + 1;
      const outside = dayNum < 1 || dayNum > daysInMonth;
      const cell = el('div', { className: `cal-cell${outside ? ' outside' : ''}` });
      if (!outside) {
        cell.appendChild(el('span', { className: 'cal-day-num', text: String(dayNum) }));
        const key = `${viewYear}-${viewMonth}-${dayNum}`;
        const dayEvents = byDayKey.get(key) || [];
        for (const ev of dayEvents) {
          cell.appendChild(
            el('a', {
              href: `/event.html?id=${encodeURIComponent(ev.id)}`,
              className: 'cal-event-pill',
              title: `${ev.name} (${ev.category}) · ${formatEventDate(ev.event_date)} · ${ev.available} seats free`,
              text: `${ev.name}`,
            })
          );
        }
      }
      grid.appendChild(cell);
    }

    container.append(headerBar, grid);
  }

  loadCalendarData().catch((err) => showToast(err.message, 'error'));
}
