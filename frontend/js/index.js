import { isLoggedIn, renderNavbar } from './auth.js';

if (isLoggedIn()) {
  window.location.replace('/events.html');
} else {
  renderNavbar('home');
}
