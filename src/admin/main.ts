// Entry point of the separate admin site (admin/index.html). Built with `npm run build:admin` into dist-admin/.
import '@fontsource-variable/oxanium';              // the site's two fonts, bundled with the build (the security policy allows fonts from this site only)
import '@fontsource-variable/inter';
import './admin.css';
import { boot } from './app.js';
import { realApi } from './api.js';

void boot(document.getElementById('app') as HTMLElement, realApi);
