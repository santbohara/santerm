import type { ITheme } from "@xterm/xterm";

export type Theme = "dark" | "light";

const dark: ITheme = {
  background: "#0e1218",
  foreground: "#d9dee8",
  cursor: "#4cc9f0",
  cursorAccent: "#0e1218",
  selectionBackground: "rgba(76, 201, 240, 0.28)",
  black: "#1b212b",
  red: "#ef6a6a",
  green: "#5fcf8b",
  yellow: "#e5c07b",
  blue: "#6aa8f7",
  magenta: "#c792ea",
  cyan: "#4cc9f0",
  white: "#c9d1de",
  brightBlack: "#5b667a",
  brightRed: "#ff8a8a",
  brightGreen: "#86e3a8",
  brightYellow: "#f2d38e",
  brightBlue: "#8cbcff",
  brightMagenta: "#dcaaf5",
  brightCyan: "#7ddcf8",
  brightWhite: "#f1f4f9",
};

const light: ITheme = {
  background: "#fbfcfd",
  foreground: "#2b3340",
  cursor: "#0b7fb0",
  cursorAccent: "#fbfcfd",
  selectionBackground: "rgba(11, 127, 176, 0.22)",
  black: "#2b3340",
  red: "#c93c3c",
  green: "#1f8a4c",
  yellow: "#a06a00",
  blue: "#2563c9",
  magenta: "#8e44ad",
  cyan: "#0b7fb0",
  white: "#6b7688",
  brightBlack: "#7a8599",
  brightRed: "#e05555",
  brightGreen: "#2aa561",
  brightYellow: "#b97d0a",
  brightBlue: "#3b7ae0",
  brightMagenta: "#a259c4",
  brightCyan: "#1a97cc",
  brightWhite: "#9aa4b5",
};

export const terminalTheme = (theme: Theme): ITheme => (theme === "dark" ? dark : light);

// Match highlights keep the text colour, so each theme needs a background that
// stays readable under its own foreground.
export const searchDecorations = (theme: Theme) =>
  theme === "dark"
    ? {
        matchBackground: "#4a5a1a",
        matchOverviewRuler: "#e5c07b",
        activeMatchBackground: "#b8741a",
        activeMatchColorOverviewRuler: "#ffb454",
      }
    : {
        matchBackground: "#f3dc7a",
        matchOverviewRuler: "#d9a400",
        activeMatchBackground: "#f2a65a",
        activeMatchColorOverviewRuler: "#e07b00",
      };
