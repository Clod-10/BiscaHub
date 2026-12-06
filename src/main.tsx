import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import '@fontsource/cinzel/latin-600.css';
import '@fontsource/cinzel/latin-700.css';
import '@fontsource/plus-jakarta-sans/latin-400.css';
import '@fontsource/plus-jakarta-sans/latin-500.css';
import '@fontsource/plus-jakarta-sans/latin-600.css';
import '@fontsource/plus-jakarta-sans/latin-700.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import '@fontsource/jetbrains-mono/latin-600.css';
import './index.css';

const isNativeCapacitor =
  typeof window !== 'undefined' &&
  Boolean(
    (
      window as unknown as {
        Capacitor?: { isNativePlatform?: () => boolean };
      }
    ).Capacitor?.isNativePlatform?.()
  );

if (!isNativeCapacitor && typeof window !== 'undefined' && 'caches' in window) {
  void window.caches
    .keys()
    .then((cacheNames) =>
      Promise.all(
        cacheNames.map(async (cacheName) => {
          const cache = await window.caches.open(cacheName);
          const requests = await cache.keys();
          await Promise.all(
            requests
              .filter((req) => req.url.includes('hes_a_pirate.mp3'))
              .map((req) => cache.delete(req))
          );
        })
      )
    )
    .catch(() => {});
}

if (!isNativeCapacitor && typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  let refreshing = false;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || refreshing) return;
    refreshing = true;
    window.location.reload();
  });

  registerSW({
    immediate: true,
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return;
      void registration.update();
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          void registration.update();
        }
      });
    },
  });
}

async function waitForAppFonts(): Promise<void> {
  if (typeof document === 'undefined' || !('fonts' in document)) return;
  try {
    const fontLoads = Promise.allSettled([
      document.fonts.load('700 36px "Cinzel"'),
      document.fonts.load('400 16px "Plus Jakarta Sans"'),
      document.fonts.load('600 16px "Plus Jakarta Sans"'),
      document.fonts.load('500 12px "JetBrains Mono"'),
    ]);
    const timeout = new Promise<void>((resolve) => {
      window.setTimeout(resolve, 220);
    });
    await Promise.race([fontLoads, timeout]);
  } catch {
    // Fallback to immediate mount if FontFaceSet API throws
  }
}

void waitForAppFonts().finally(() => {
  createRoot(document.getElementById('root')!).render(
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  );
});
