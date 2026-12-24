// Rounded window corners. macOS and Windows 11 round the window themselves. On
// Linux a window without a system title bar is square, so there it is made
// transparent (tauri.linux.conf.json) and the page rounds itself.

import { getCurrentWindow } from "@tauri-apps/api/window";
import { isLinux } from "./platform";

export function roundCorners(): (() => void) | undefined {
  if (!isLinux) return;
  const root = document.documentElement;
  root.classList.add("own-corners");
  const win = getCurrentWindow();
  let cancelled = false;
  let unlisten: (() => void) | undefined;
  const sync = () =>
    void Promise.all([win.isMaximized(), win.isFullscreen()])
      .then(([maximized, full]) => !cancelled && root.classList.toggle("rounded", !maximized && !full))
      .catch(() => {});
  sync();
  void win
    .onResized(sync)
    .then((fn) => (cancelled ? fn() : (unlisten = fn)))
    .catch(() => {});
  return () => {
    cancelled = true;
    unlisten?.();
  };
}
