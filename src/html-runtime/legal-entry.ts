import { renderLegalPage } from './legal-pages';

renderLegalPage(location.pathname.endsWith('/privacy.html') ? 'privacy' : 'terms');
