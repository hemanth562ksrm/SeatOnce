const TOKEN_KEY = 'seatonce_token';
const USER_KEY = 'seatonce_user';

export const ADMIN_CONSOLE_ROLES = ['SUPER_ADMIN', 'ADMIN', 'ORGANIZER', 'SUPPORT_STAFF'];
export const EVENT_MANAGER_ROLES = ['SUPER_ADMIN', 'ADMIN', 'ORGANIZER'];

const ROLE_LABELS = {
  SUPER_ADMIN: 'Super Admin',
  ADMIN: 'Administrator',
  ORGANIZER: 'Event Organizer',
  SUPPORT_STAFF: 'Support Staff',
  USER: 'Member',
};

function readStored(key) {
  return sessionStorage.getItem(key) || localStorage.getItem(key) || '';
}

let memoryToken = readStored(TOKEN_KEY);
let memoryUser = (() => {
  try {
    return JSON.parse(readStored(USER_KEY) || 'null');
  } catch {
    return null;
  }
})();

export function getToken() {
  return memoryToken;
}

export function getUser() {
  return memoryUser;
}

export function getRole() {
  return memoryUser?.role || 'USER';
}

function isTokenExpired(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return true;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(base64));
    if (typeof payload.exp === 'number' && payload.exp * 1000 <= Date.now()) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

export function isLoggedIn() {
  if (!memoryToken || !memoryUser) return false;
  if (isTokenExpired(memoryToken)) {
    clearSession();
    return false;
  }
  return true;
}

export function isPlatformAdmin() {
  return Boolean(isLoggedIn() && (memoryUser.role === 'SUPER_ADMIN' || memoryUser.role === 'ADMIN'));
}

export function isAdmin() {
  return Boolean(isLoggedIn() && ADMIN_CONSOLE_ROLES.includes(memoryUser.role));
}

export function getHomeForRole(user = memoryUser) {
  const role = user?.role || 'USER';
  if (role === 'SUPPORT_STAFF') return '/admin/dashboard.html#support';
  if (ADMIN_CONSOLE_ROLES.includes(role)) return '/admin/dashboard.html';
  return '/dashboard.html';
}

export function setSession({ token, user, rememberMe = false }) {
  memoryToken = token || '';
  memoryUser = user || null;

  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(USER_KEY);
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);

  const storage = rememberMe ? localStorage : sessionStorage;
  if (memoryToken) storage.setItem(TOKEN_KEY, memoryToken);
  if (memoryUser) storage.setItem(USER_KEY, JSON.stringify(memoryUser));
}

export function clearSession() {
  memoryToken = '';
  memoryUser = null;
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(USER_KEY);
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

export async function verifyAndRestoreSession({ redirectIfAuthenticated = false } = {}) {
  if (!isLoggedIn()) return null;
  try {
    const res = await fetch('/api/auth/me', {
      headers: { Authorization: `Bearer ${memoryToken}` },
    });
    if (res.status === 401 || res.status === 403) {
      clearSession();
      return null;
    }
    if (!res.ok) return memoryUser;
    const data = await res.json();
    if (data && data.user) {
      const useLocal = Boolean(localStorage.getItem(TOKEN_KEY));
      setSession({ token: memoryToken, user: data.user, rememberMe: useLocal });
      if (redirectIfAuthenticated) {
        window.location.replace(getHomeForRole(data.user));
      }
      return data.user;
    }
    return memoryUser;
  } catch {
    return memoryUser;
  }
}

export async function syncSessionRoleFromServer() {
  if (!isLoggedIn()) return;
  const previousRole = getRole();
  const updated = await verifyAndRestoreSession({ redirectIfAuthenticated: false });
  if (!updated) {
    window.location.replace('/login.html');
    return;
  }
  if (updated.role !== previousRole) {
    window.location.replace(getHomeForRole(updated));
  }
}

export function requireAuth() {
  if (!isLoggedIn()) {
    window.location.replace('/login.html');
    return false;
  }
  return true;
}

export function requireAdmin() {
  if (!requireAuth()) return false;
  if (!isAdmin()) {
    window.location.replace('/dashboard.html');
    return false;
  }
  return true;
}

export function requireRoles(...allowedRoles) {
  if (!requireAuth()) return false;
  if (!allowedRoles.includes(getRole())) {
    window.location.replace(getHomeForRole());
    return false;
  }
  return true;
}

const ICONS = {
  seat: 'M5 10V6a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v4M4 10h16a1 1 0 0 1 1 1v4H3v-4a1 1 0 0 1 1-1ZM5 15v5M19 15v5',
  dashboard: 'M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  events: 'M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2z',
  add: 'M12 5v14M5 12h14',
  bookings: 'M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 5a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2',
  seats: 'M4 11V7a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v4M3 11h18v5H3v-5ZM6 16v4M18 16v4',
  customers: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 7a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM23 21v-2a4 4 0 0 0-3-3.87',
  support: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
  calendar: 'M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z',
  analytics: 'M18 20V10M12 20V4M6 20v-6',
  finance: 'M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6',
  audit: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M16 13H8M16 17H8',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
  bell: 'M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9M13.73 21a2 2 0 0 1-3.46 0',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.35-4.35',
  menu: 'M4 6h16M4 12h16M4 18h16',
};

export function createNavIcon(name, className = '') {
  const pathD = ICONS[name] || ICONS.events;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  if (className) svg.setAttribute('class', className);
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', pathD);
  svg.appendChild(path);
  return svg;
}

export function getMenuForRole(role) {
  if (role === 'SUPER_ADMIN') {
    return [
      { key: 'overview', label: 'Dashboard', icon: 'dashboard', href: '/admin/dashboard.html#overview' },
      { key: 'events', label: 'Events', icon: 'events', href: '/admin/dashboard.html#events' },
      { key: 'add-event', label: 'Add New Event', icon: 'add', href: '/admin/dashboard.html#add-event' },
      { key: 'bookings', label: 'Bookings', icon: 'bookings', href: '/admin/dashboard.html#bookings' },
      { key: 'seats', label: 'Seat Management', icon: 'seats', href: '/admin/dashboard.html#seats' },
      { key: 'customers', label: 'Users & Roles', icon: 'customers', href: '/admin/dashboard.html#customers' },
      { key: 'support', label: 'Support Desk', icon: 'support', href: '/admin/dashboard.html#support' },
      { key: 'calendar', label: 'Calendar', icon: 'calendar', href: '/admin/dashboard.html#calendar' },
      { key: 'analytics', label: 'Analytics', icon: 'analytics', href: '/admin/dashboard.html#analytics' },
      { key: 'reports', label: 'Financial Reports', icon: 'finance', href: '/admin/dashboard.html#reports' },
      { key: 'audit-logs', label: 'Audit Logs', icon: 'audit', href: '/admin/dashboard.html#audit-logs' },
      { key: 'settings', label: 'Platform Settings', icon: 'settings', href: '/admin/dashboard.html#settings' },
    ];
  }
  if (role === 'ADMIN') {
    return [
      { key: 'overview', label: 'Dashboard', icon: 'dashboard', href: '/admin/dashboard.html#overview' },
      { key: 'events', label: 'Events', icon: 'events', href: '/admin/dashboard.html#events' },
      { key: 'add-event', label: 'Add New Event', icon: 'add', href: '/admin/dashboard.html#add-event' },
      { key: 'bookings', label: 'Bookings', icon: 'bookings', href: '/admin/dashboard.html#bookings' },
      { key: 'seats', label: 'Seat Management', icon: 'seats', href: '/admin/dashboard.html#seats' },
      { key: 'customers', label: 'Customers & Users', icon: 'customers', href: '/admin/dashboard.html#customers' },
      { key: 'support', label: 'Support Desk', icon: 'support', href: '/admin/dashboard.html#support' },
      { key: 'calendar', label: 'Calendar', icon: 'calendar', href: '/admin/dashboard.html#calendar' },
      { key: 'analytics', label: 'Analytics', icon: 'analytics', href: '/admin/dashboard.html#analytics' },
      { key: 'reports', label: 'Financial Reports', icon: 'finance', href: '/admin/dashboard.html#reports' },
    ];
  }
  if (role === 'ORGANIZER') {
    return [
      { key: 'overview', label: 'Organizer Dashboard', icon: 'dashboard', href: '/admin/dashboard.html#overview' },
      { key: 'events', label: 'My Events', icon: 'events', href: '/admin/dashboard.html#events' },
      { key: 'add-event', label: 'Add New Event', icon: 'add', href: '/admin/dashboard.html#add-event' },
      { key: 'bookings', label: 'Event Bookings', icon: 'bookings', href: '/admin/dashboard.html#bookings' },
      { key: 'seats', label: 'Seats & Pricing', icon: 'seats', href: '/admin/dashboard.html#seats' },
      { key: 'calendar', label: 'Calendar', icon: 'calendar', href: '/admin/dashboard.html#calendar' },
      { key: 'analytics', label: 'Event Analytics', icon: 'analytics', href: '/admin/dashboard.html#analytics' },
    ];
  }
  if (role === 'SUPPORT_STAFF') {
    return [
      { key: 'support', label: 'Support Desk', icon: 'support', href: '/admin/dashboard.html#support' },
      { key: 'bookings', label: 'Bookings Lookup', icon: 'bookings', href: '/admin/dashboard.html#bookings' },
      { key: 'customers', label: 'Customers Lookup', icon: 'customers', href: '/admin/dashboard.html#customers' },
      { key: 'calendar', label: 'Calendar', icon: 'calendar', href: '/admin/dashboard.html#calendar' },
    ];
  }
  return [
    { key: 'dashboard', label: 'Dashboard', icon: 'dashboard', href: '/dashboard.html' },
    { key: 'events', label: 'Browse Events', icon: 'events', href: '/events.html' },
    { key: 'calendar', label: 'Calendar', icon: 'calendar', href: '/calendar.html' },
    { key: 'my-bookings', label: 'My Bookings', icon: 'bookings', href: '/my-bookings.html' },
  ];
}

export function renderNavbar(activePage = '') {
  const header = document.getElementById('navbar');
  if (!header) return;

  header.className = 'navbar';
  header.textContent = '';

  const inner = document.createElement('div');
  inner.className = 'container navbar-inner';

  const brand = document.createElement('a');
  brand.className = 'brand';
  brand.href = isLoggedIn() ? getHomeForRole() : '/';
  const mark = document.createElement('span');
  mark.className = 'brand-mark';
  mark.appendChild(createNavIcon('seat', 'brand-icon'));
  const brandText = document.createElement('span');
  brandText.textContent = 'SeatOnce';
  brand.append(mark, brandText);
  inner.appendChild(brand);

  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'nav-toggle';
  toggleBtn.setAttribute('aria-label', 'Toggle navigation menu');
  toggleBtn.setAttribute('aria-expanded', 'false');
  toggleBtn.appendChild(createNavIcon('menu'));
  inner.appendChild(toggleBtn);

  const nav = document.createElement('nav');
  nav.className = 'nav-links';
  nav.setAttribute('aria-label', 'Primary');

  const addLink = (href, label, key) => {
    const a = document.createElement('a');
    a.href = href;
    a.textContent = label;
    a.className = `nav-link${activePage === key ? ' active' : ''}`;
    nav.appendChild(a);
  };

  if (isLoggedIn()) {
    const user = getUser();
    addLink(getHomeForRole(user), isAdmin() ? 'Console' : 'Dashboard', 'dashboard');
    addLink('/events.html', 'Events', 'events');
    addLink('/calendar.html', 'Calendar', 'calendar');
    addLink('/my-bookings.html', 'My bookings', 'my-bookings');

    const userChip = document.createElement('span');
    userChip.className = 'nav-user';
    userChip.textContent = `${user.name || user.email} (${ROLE_LABELS[user.role] || user.role})`;
    nav.appendChild(userChip);

    const logoutBtn = document.createElement('button');
    logoutBtn.type = 'button';
    logoutBtn.className = 'btn btn-secondary btn-sm';
    logoutBtn.textContent = 'Log out';
    logoutBtn.addEventListener('click', () => {
      clearSession();
      window.location.replace('/login.html');
    });
    nav.appendChild(logoutBtn);
  } else {
    addLink('/login.html', 'Log in', 'login');
    const signup = document.createElement('a');
    signup.href = '/signup.html';
    signup.textContent = 'Sign up';
    signup.className = 'btn btn-primary btn-sm';
    nav.appendChild(signup);
  }

  toggleBtn.addEventListener('click', () => {
    const open = nav.classList.toggle('open');
    toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  inner.appendChild(nav);
  header.appendChild(inner);
}

export function renderAppShell({
  activeKey = 'dashboard',
  pageTitle = 'SeatOnce',
  welcomeSubtitle = '',
  searchPlaceholder = 'Search...',
  onSearch = null,
  onAdminSection = null,
}) {
  syncSessionRoleFromServer();
  const sidebarEl = document.getElementById('app-sidebar');
  const topbarEl = document.getElementById('app-topbar');
  const backdropEl = document.getElementById('sidebar-backdrop');
  const user = getUser() || { name: 'User', email: '', role: 'USER' };
  const role = user.role || 'USER';
  const consoleUser = ADMIN_CONSOLE_ROLES.includes(role);

  if (sidebarEl) {
    sidebarEl.textContent = '';

    const head = document.createElement('div');
    head.className = 'sidebar-head';
    const brand = document.createElement('a');
    brand.className = 'brand';
    brand.href = getHomeForRole(user);
    const mark = document.createElement('span');
    mark.className = 'brand-mark';
    mark.appendChild(createNavIcon('seat', 'brand-icon'));
    const label = document.createElement('span');
    label.textContent = 'SeatOnce';
    brand.append(mark, label);
    head.appendChild(brand);

    const rolePill = document.createElement('span');
    rolePill.className = 'role-pill';
    rolePill.textContent = role;
    head.appendChild(rolePill);
    sidebarEl.appendChild(head);

    const nav = document.createElement('nav');
    nav.className = 'sidebar-nav';
    nav.setAttribute('aria-label', 'Sidebar navigation');

    const items = getMenuForRole(role);
    for (const item of items) {
      if (consoleUser && onAdminSection) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `sidebar-item${activeKey === item.key ? ' active' : ''}`;
        btn.dataset.navKey = item.key;
        btn.append(createNavIcon(item.icon), document.createTextNode(item.label));
        btn.addEventListener('click', () => {
          closeMobileSidebar();
          onAdminSection(item.key);
        });
        nav.appendChild(btn);
      } else {
        const a = document.createElement('a');
        a.href = item.href;
        a.className = `sidebar-item${activeKey === item.key ? ' active' : ''}`;
        a.dataset.navKey = item.key;
        a.append(createNavIcon(item.icon), document.createTextNode(item.label));
        nav.appendChild(a);
      }
    }

    if (consoleUser) {
      const divider = document.createElement('div');
      divider.className = 'sidebar-section-label';
      divider.textContent = 'Public Event App';
      nav.appendChild(divider);

      const browseLink = document.createElement('a');
      browseLink.href = '/events.html';
      browseLink.className = `sidebar-item${activeKey === 'public-events' ? ' active' : ''}`;
      browseLink.append(createNavIcon('events'), document.createTextNode('Browse Public Events'));
      nav.appendChild(browseLink);
    }

    sidebarEl.appendChild(nav);

    const footer = document.createElement('div');
    footer.className = 'sidebar-footer';
    const logoutBtn = document.createElement('button');
    logoutBtn.type = 'button';
    logoutBtn.className = 'sidebar-item';
    logoutBtn.append(createNavIcon('logout'), document.createTextNode('Logout'));
    logoutBtn.addEventListener('click', () => {
      clearSession();
      window.location.replace('/login.html');
    });
    footer.appendChild(logoutBtn);
    sidebarEl.appendChild(footer);
  }

  function closeMobileSidebar() {
    sidebarEl?.classList.remove('open');
    backdropEl?.classList.remove('open');
  }

  backdropEl?.addEventListener('click', closeMobileSidebar);

  if (topbarEl) {
    topbarEl.textContent = '';

    const left = document.createElement('div');
    left.className = 'topbar-left';

    const menuBtn = document.createElement('button');
    menuBtn.type = 'button';
    menuBtn.className = 'mobile-menu-btn';
    menuBtn.setAttribute('aria-label', 'Open sidebar');
    menuBtn.appendChild(createNavIcon('menu'));
    menuBtn.addEventListener('click', () => {
      sidebarEl?.classList.add('open');
      backdropEl?.classList.add('open');
    });
    left.appendChild(menuBtn);

    const titleGroup = document.createElement('div');
    titleGroup.className = 'topbar-title-group';
    const h = document.createElement('h1');
    h.id = 'topbar-page-title';
    h.className = 'topbar-title';
    h.textContent = pageTitle;
    const sub = document.createElement('p');
    sub.id = 'topbar-welcome-sub';
    sub.className = 'topbar-sub';
    sub.textContent = welcomeSubtitle || `Welcome back, ${user.name || user.email}`;
    titleGroup.append(h, sub);
    left.appendChild(titleGroup);

    const right = document.createElement('div');
    right.className = 'topbar-right';

    if (onSearch) {
      const searchBox = document.createElement('div');
      searchBox.className = 'topbar-search';
      const searchIcon = createNavIcon('search');
      const searchInput = document.createElement('input');
      searchInput.type = 'search';
      searchInput.placeholder = searchPlaceholder;
      searchInput.setAttribute('aria-label', searchPlaceholder);
      let timer = null;
      searchInput.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(() => onSearch(searchInput.value.trim()), 200);
      });
      searchBox.append(searchIcon, searchInput);
      right.appendChild(searchBox);
    }

    const notifWrap = document.createElement('div');
    notifWrap.className = 'notif-wrap';
    const bellBtn = document.createElement('button');
    bellBtn.type = 'button';
    bellBtn.className = 'icon-btn';
    bellBtn.setAttribute('aria-label', 'Notifications');
    bellBtn.appendChild(createNavIcon('bell'));
    const badge = document.createElement('span');
    badge.className = 'notif-count-dot hidden';
    badge.textContent = '0';
    bellBtn.appendChild(badge);

    const popover = document.createElement('div');
    popover.className = 'notif-popover hidden';

    const popHead = document.createElement('div');
    popHead.className = 'notif-popover-head';
    const popTitle = document.createElement('strong');
    popTitle.className = 'small';
    popTitle.textContent = 'Notifications';
    const readAllBtn = document.createElement('button');
    readAllBtn.type = 'button';
    readAllBtn.className = 'btn btn-ghost btn-sm';
    readAllBtn.textContent = 'Mark all read';
    popHead.append(popTitle, readAllBtn);

    const popList = document.createElement('div');
    popList.className = 'notif-list';
    popover.append(popHead, popList);
    notifWrap.append(bellBtn, popover);
    right.appendChild(notifWrap);

    const refreshNotifications = async () => {
      try {
        const res = await fetch('/api/notifications', {
          headers: { Authorization: `Bearer ${getToken()}` },
        });
        if (res.status === 401) {
          clearSession();
          window.location.replace('/login.html');
          return;
        }
        if (!res.ok) return;
        const data = await res.json();
        const unread = data.unread_count || 0;
        badge.textContent = unread > 9 ? '9+' : String(unread);
        badge.classList.toggle('hidden', unread === 0);

        popList.textContent = '';
        const list = data.notifications || [];
        if (list.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'small muted';
          empty.style.padding = '16px';
          empty.textContent = 'No notifications yet.';
          popList.appendChild(empty);
          return;
        }
        for (const n of list) {
          const item = document.createElement('div');
          item.className = `notif-item${n.is_read ? '' : ' unread'}`;
          const t = document.createElement('strong');
          t.className = 'small';
          t.textContent = n.title;
          const msg = document.createElement('span');
          msg.className = 'small muted';
          msg.textContent = n.message;
          item.append(t, msg);
          item.addEventListener('click', async () => {
            if (!n.is_read) {
              await fetch(`/api/notifications/${encodeURIComponent(n.id)}/read`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${getToken()}` },
              });
              await refreshNotifications();
            }
          });
          popList.appendChild(item);
        }
      } catch {
        // Silent background refresh
      }
    };

    bellBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const willOpen = popover.classList.contains('hidden');
      popover.classList.toggle('hidden');
      if (willOpen) await refreshNotifications();
    });

    readAllBtn.addEventListener('click', async () => {
      await fetch('/api/notifications/read-all', {
        method: 'POST',
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      await refreshNotifications();
    });

    document.addEventListener('click', (e) => {
      if (!notifWrap.contains(e.target)) {
        popover.classList.add('hidden');
      }
    });

    refreshNotifications();
    setInterval(refreshNotifications, 15000);

    const initials = (user.name || user.email || 'U')
      .split(/\s+/)
      .slice(0, 2)
      .map((s) => s[0]?.toUpperCase() || '')
      .join('');
    const chip = document.createElement('div');
    chip.className = 'profile-chip';
    const av = document.createElement('span');
    av.className = 'profile-avatar';
    av.textContent = initials || 'U';
    const meta = document.createElement('div');
    meta.className = 'profile-meta';
    const pName = document.createElement('span');
    pName.className = 'profile-name';
    pName.textContent = user.name || user.email;
    const pRole = document.createElement('span');
    pRole.className = 'profile-role';
    pRole.textContent = ROLE_LABELS[role] || role;
    meta.append(pName, pRole);
    chip.append(av, meta);
    right.appendChild(chip);

    topbarEl.append(left, right);
  }
}

export function setActiveSidebarKey(key) {
  document.querySelectorAll('.sidebar-item[data-nav-key]').forEach((node) => {
    node.classList.toggle('active', node.dataset.navKey === key);
  });
}
