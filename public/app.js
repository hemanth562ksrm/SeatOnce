(() => {
  const TOKEN_KEY = 'seatonce_token';
  const USER_KEY = 'seatonce_user';

  let token = localStorage.getItem(TOKEN_KEY) || '';
  let currentUser = JSON.parse(localStorage.getItem(USER_KEY) || 'null');
  let activeView = 'events';
  let activeHold = null;
  let serverClockOffsetMs = 0; // serverTime - clientDateNow

  // Persistent per-hold Idempotency-Key map so retries reuse the exact same UUID
  const confirmIdempotencyKeys = new Map();

  let refreshTimer = null;
  let countdownTimer = null;

  const $ = (id) => document.getElementById(id);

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

  function getIdempotencyKeyForHold(holdId) {
    if (!confirmIdempotencyKeys.has(holdId)) {
      confirmIdempotencyKeys.set(holdId, generateUuid());
    }
    return confirmIdempotencyKeys.get(holdId);
  }

  function syncServerClock(serverTimeIso) {
    if (!serverTimeIso) return;
    const serverMs = Date.parse(serverTimeIso);
    if (!Number.isNaN(serverMs)) {
      serverClockOffsetMs = serverMs - Date.now();
    }
  }

  function remainingSeconds(expiresAtIso) {
    const expMs = Date.parse(expiresAtIso);
    if (Number.isNaN(expMs)) return 0;
    const approxServerNow = Date.now() + serverClockOffsetMs;
    return Math.max(0, Math.ceil((expMs - approxServerNow) / 1000));
  }

  function showBanner(message, type = 'error') {
    const el = $('banner');
    el.textContent = message;
    el.className = `banner ${type}`;
  }

  function clearBanner() {
    const el = $('banner');
    el.textContent = '';
    el.className = 'banner hidden';
  }

  async function api(path, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const res = await fetch(path, { ...options, headers });
    const data = await res.json().catch(() => ({}));

    if (res.status === 401 && token) {
      logout();
      throw new Error(data.error || 'Session expired. Please log in again.');
    }

    if (!res.ok) {
      const detail = data.details && data.details[0] ? ` (${data.details[0].path}: ${data.details[0].message})` : '';
      throw new Error(`${res.status}: ${data.error || 'Request failed'}${detail}`);
    }

    return data;
  }

  function setSession(authData) {
    token = authData.token;
    currentUser = authData.user;
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(currentUser));
    renderApp();
  }

  function logout() {
    token = '';
    currentUser = null;
    activeHold = null;
    confirmIdempotencyKeys.clear();
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    stopTimers();
    renderApp();
  }

  function stopTimers() {
    if (refreshTimer) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
  }

  function startTimers() {
    stopTimers();
    refreshTimer = setInterval(() => {
      if (!token) return;
      if (activeView === 'events') {
        loadEvents({ silent: true });
      } else {
        loadBookings({ silent: true });
      }
    }, 4000);

    countdownTimer = setInterval(() => {
      updateCountdowns();
    }, 500);
  }

  function updateCountdowns() {
    if (activeHold) {
      const sec = remainingSeconds(activeHold.expires_at);
      const ttlEl = $('active-hold-ttl');
      ttlEl.textContent = sec > 0 ? `Expires in ${sec}s` : 'Expired';
    }
    document.querySelectorAll('[data-expires-at]').forEach((el) => {
      const sec = remainingSeconds(el.getAttribute('data-expires-at'));
      el.textContent = sec > 0 ? `TTL: ${sec}s` : 'Expired';
    });
  }

  function renderActiveHold() {
    const card = $('active-hold-card');
    if (!activeHold) {
      card.classList.add('hidden');
      return;
    }
    card.classList.remove('hidden');
    $('active-hold-info').textContent = `Hold ${activeHold.id} — ${activeHold.seats} seat(s) on event ${activeHold.event_id}`;
    $('active-hold-key').textContent = `Idempotency-Key: ${getIdempotencyKeyForHold(activeHold.id)}`;
    updateCountdowns();
  }

  function renderEvents(events) {
    const list = $('events-list');
    list.textContent = '';

    if (!events.length) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'No events yet. Create one above.';
      list.appendChild(empty);
      return;
    }

    for (const ev of events) {
      syncServerClock(ev.server_time);

      const card = document.createElement('div');
      card.className = 'card';

      const header = document.createElement('div');
      header.className = 'card-header';

      const title = document.createElement('h2');
      title.textContent = ev.name;
      header.appendChild(title);

      const recBtn = document.createElement('button');
      recBtn.type = 'button';
      recBtn.className = 'btn btn-outline';
      recBtn.textContent = 'Reconcile';
      recBtn.addEventListener('click', async () => {
        try {
          const rec = await api(`/events/${ev.id}/reconcile`);
          showBanner(
            `Reconcile "${rec.name}": capacity=${rec.capacity}, confirmed=${rec.confirmed}, active_holds=${rec.active_holds}, available=${rec.available}, balanced=${rec.balanced}`,
            rec.balanced ? 'success' : 'error'
          );
        } catch (err) {
          showBanner(err.message, 'error');
        }
      });
      header.appendChild(recBtn);
      card.appendChild(header);

      const stats = document.createElement('div');
      stats.className = 'stats';
      [
        `Available: ${ev.available}`,
        `Capacity: ${ev.capacity}`,
        `Active Holds: ${ev.active_holds}`,
        `Confirmed: ${ev.confirmed}`,
      ].forEach((txt) => {
        const span = document.createElement('span');
        span.textContent = txt;
        stats.appendChild(span);
      });
      card.appendChild(stats);

      const holdForm = document.createElement('form');
      holdForm.className = 'actions';

      const seatInput = document.createElement('input');
      seatInput.type = 'number';
      seatInput.min = '1';
      seatInput.max = String(ev.capacity);
      seatInput.value = '1';
      seatInput.style.width = '90px';
      seatInput.required = true;

      const holdBtn = document.createElement('button');
      holdBtn.type = 'submit';
      holdBtn.className = 'btn btn-primary';
      holdBtn.textContent = 'Hold Seats';
      holdBtn.disabled = ev.available <= 0;

      holdForm.appendChild(seatInput);
      holdForm.appendChild(holdBtn);

      holdForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        clearBanner();
        try {
          const seats = Number(seatInput.value);
          const hold = await api(`/events/${ev.id}/hold`, {
            method: 'POST',
            body: JSON.stringify({ seats }),
          });
          syncServerClock(hold.server_time);
          activeHold = hold;
          getIdempotencyKeyForHold(hold.id);
          renderActiveHold();
          showBanner(`Held ${hold.seats} seat(s) for ${hold.ttl_seconds}s.`, 'success');
          await loadEvents({ silent: true });
        } catch (err) {
          showBanner(err.message, 'error');
        }
      });

      card.appendChild(holdForm);
      list.appendChild(card);
    }
  }

  function renderBookings(reservations) {
    const list = $('bookings-list');
    list.textContent = '';

    if (!reservations.length) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'You have no holds or bookings yet.';
      list.appendChild(empty);
      return;
    }

    for (const r of reservations) {
      syncServerClock(r.server_time);

      const card = document.createElement('div');
      card.className = 'card';

      const header = document.createElement('div');
      header.className = 'card-header';

      const title = document.createElement('strong');
      title.textContent = `${r.event_name} — ${r.seats} seat(s)`;
      header.appendChild(title);

      const badge = document.createElement('span');
      badge.className = `badge badge-${r.status}`;
      badge.textContent = r.status;
      header.appendChild(badge);
      card.appendChild(header);

      const meta = document.createElement('p');
      meta.className = 'mono small muted';
      meta.textContent = `ID: ${r.id}`;
      card.appendChild(meta);

      if (r.status === 'held') {
        const ttl = document.createElement('p');
        ttl.className = 'ttl-badge';
        ttl.setAttribute('data-expires-at', r.expires_at);
        ttl.textContent = `TTL: ${remainingSeconds(r.expires_at)}s`;
        card.appendChild(ttl);
      }

      const actions = document.createElement('div');
      actions.className = 'actions';

      if (r.status === 'held') {
        const confirmBtn = document.createElement('button');
        confirmBtn.type = 'button';
        confirmBtn.className = 'btn btn-primary';
        confirmBtn.textContent = 'Confirm';
        confirmBtn.addEventListener('click', async () => {
          clearBanner();
          try {
            const key = getIdempotencyKeyForHold(r.id);
            const confirmed = await api(`/holds/${r.id}/confirm`, {
              method: 'POST',
              headers: { 'Idempotency-Key': key },
            });
            if (activeHold && activeHold.id === r.id) {
              activeHold = null;
              renderActiveHold();
            }
            showBanner(`Confirmed booking ${confirmed.id} (Idempotency-Key: ${key}).`, 'success');
            await loadBookings({ silent: true });
          } catch (err) {
            showBanner(err.message, 'error');
          }
        });
        actions.appendChild(confirmBtn);
      }

      if (r.status === 'held' || r.status === 'confirmed') {
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn btn-danger';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', async () => {
          clearBanner();
          try {
            const updated = await api(`/reservations/${r.id}/cancel`, { method: 'POST' });
            if (activeHold && activeHold.id === r.id) {
              activeHold = null;
              renderActiveHold();
            }
            showBanner(`Reservation ${updated.id} status is now "${updated.status}".`, 'success');
            await loadBookings({ silent: true });
          } catch (err) {
            showBanner(err.message, 'error');
          }
        });
        actions.appendChild(cancelBtn);
      }

      card.appendChild(actions);
      list.appendChild(card);
    }
  }

  async function loadEvents({ silent = false } = {}) {
    try {
      const data = await api('/events');
      renderEvents(data.events || []);
    } catch (err) {
      if (!silent) showBanner(err.message, 'error');
    }
  }

  async function loadBookings({ silent = false } = {}) {
    try {
      const data = await api('/me/reservations');
      renderBookings(data.reservations || []);
    } catch (err) {
      if (!silent) showBanner(err.message, 'error');
    }
  }

  function switchView(view) {
    activeView = view;
    $('nav-events').classList.toggle('active', view === 'events');
    $('nav-bookings').classList.toggle('active', view === 'bookings');
    $('events-section').classList.toggle('hidden', view !== 'events');
    $('bookings-section').classList.toggle('hidden', view !== 'bookings');

    if (view === 'events') {
      loadEvents();
    } else {
      loadBookings();
    }
  }

  function renderApp() {
    const loggedIn = Boolean(token && currentUser);
    $('auth-section').classList.toggle('hidden', loggedIn);
    $('user-bar').classList.toggle('hidden', !loggedIn);

    if (!loggedIn) {
      $('events-section').classList.add('hidden');
      $('bookings-section').classList.add('hidden');
      return;
    }

    $('user-email').textContent = currentUser.email;
    renderActiveHold();
    startTimers();
    switchView(activeView);
  }

  // Event listeners
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearBanner();
    try {
      const data = await api('/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email: $('login-email').value,
          password: $('login-password').value,
        }),
      });
      setSession(data);
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  $('signup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearBanner();
    try {
      const data = await api('/auth/signup', {
        method: 'POST',
        body: JSON.stringify({
          name: $('signup-name').value,
          email: $('signup-email').value,
          password: $('signup-password').value,
        }),
      });
      setSession(data);
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  $('create-event-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearBanner();
    try {
      const name = $('event-name').value;
      const capacity = Number($('event-capacity').value);
      const created = await api('/events', {
        method: 'POST',
        body: JSON.stringify({ name, capacity }),
      });
      $('event-name').value = '';
      showBanner(`Created event "${created.name}" with ${created.capacity} seats.`, 'success');
      await loadEvents();
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  $('active-hold-confirm-btn').addEventListener('click', async () => {
    if (!activeHold) return;
    clearBanner();
    try {
      const key = getIdempotencyKeyForHold(activeHold.id);
      const confirmed = await api(`/holds/${activeHold.id}/confirm`, {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
      });
      activeHold = null;
      renderActiveHold();
      showBanner(`Booking confirmed (${confirmed.id}).`, 'success');
      await loadEvents({ silent: true });
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  $('active-hold-cancel-btn').addEventListener('click', async () => {
    if (!activeHold) return;
    clearBanner();
    try {
      const updated = await api(`/reservations/${activeHold.id}/cancel`, { method: 'POST' });
      activeHold = null;
      renderActiveHold();
      showBanner(`Hold ${updated.id} status is now "${updated.status}".`, 'success');
      await loadEvents({ silent: true });
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  $('nav-events').addEventListener('click', () => switchView('events'));
  $('nav-bookings').addEventListener('click', () => switchView('bookings'));
  $('refresh-events-btn').addEventListener('click', () => loadEvents());
  $('refresh-bookings-btn').addEventListener('click', () => loadBookings());
  $('logout-btn').addEventListener('click', () => {
    clearBanner();
    logout();
  });

  renderApp();
})();
