// The Android app ships every page and asset inside the APK, so it has no service worker to update.
export function useRegisterSW() {
  return {
    needRefresh: [false, () => {}],
    offlineReady: [true, () => {}],
    updateServiceWorker: async () => {},
  };
}
