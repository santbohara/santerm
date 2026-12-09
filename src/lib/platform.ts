const platform = (navigator.platform || navigator.userAgent || "").toLowerCase();

export const isMac = platform.includes("mac");
export const isWindows = platform.includes("win");

/** Label for the main modifier key in menus and hints. */
export const modLabel = isMac ? "⌘" : "Ctrl+Shift+";
