import './styles/main.css';
import { initCaptureApp } from './captureApp';
import { initGuide } from './guide';
import { isInstalledAppMode, registerServiceWorker } from './mode';

registerServiceWorker();

if (isInstalledAppMode()) {
  initCaptureApp();
} else {
  initGuide();

  // If the browser transitions this window into standalone mode after install, reload into the capture app
  try {
    const standaloneQuery = window.matchMedia('(display-mode: standalone)');
    standaloneQuery.addEventListener('change', (event) => {
      if (event.matches) {
        window.location.reload();
      }
    });
  } catch {
    // Ignore unsupported matchMedia listeners
  }
}
