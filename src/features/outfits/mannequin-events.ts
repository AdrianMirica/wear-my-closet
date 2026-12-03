import type { MannequinSettings } from "./mannequin-geometry";

// Settings and the outfit creator live on the same page; a saved mannequin is
// announced so an open creator redraws the figure without losing its pieces.
const mannequinChange = "wmc:mannequin-change";

export function announceMannequin(settings: MannequinSettings) {
  window.dispatchEvent(
    new CustomEvent<MannequinSettings>(mannequinChange, { detail: settings }),
  );
}

export function onMannequinChange(
  listener: (settings: MannequinSettings) => void,
) {
  const handle = (event: Event) =>
    listener((event as CustomEvent<MannequinSettings>).detail);
  window.addEventListener(mannequinChange, handle);
  return () => window.removeEventListener(mannequinChange, handle);
}
