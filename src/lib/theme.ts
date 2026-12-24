import type { ITheme } from "@xterm/xterm";
import { windowColors } from "./colors";

export type Theme = "dark" | "light";

const santermDark: ITheme = {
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

const santermLight: ITheme = {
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

export interface Palette {
  id: string;
  name: string;
  dark: ITheme;
  light: ITheme;
  /** Which of its colours the window uses for buttons and highlights; blue if unset. */
  accent?: "red" | "magenta" | "cyan" | "brightBlue";
}

const ANSI = [
  "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const;

/** `ansi` is the 16 terminal colours in their usual order, without the #. */
function colors(background: string, foreground: string, ansi: string): ITheme {
  const list = ansi.split(" ");
  return {
    background,
    foreground,
    cursor: foreground,
    cursorAccent: background,
    selectionBackground: `${foreground}40`,
    ...Object.fromEntries(ANSI.map((name, i) => [name, `#${list[i]}`])),
  };
}

const GNOME = "241f31 c01c28 2ec27e f5c211 1e78e4 9841bb 0ab9dc c0bfbc 5e5c64 ed333b 57e389 f8e45c 51a1ff c061cb 4fd2fd f6f5f4";
const TANGO = "2e3436 cc0000 4e9a06 c4a000 3465a4 75507b 06989a d3d7cf 555753 ef2929 8ae234 fce94f 729fcf ad7fa8 34e2e2 eeeeec";
// Bright black is officially the dark background itself, which hides any text drawn in it.
const SOLARIZED = "073642 dc322f 859900 b58900 268bd2 d33682 2aa198 eee8d5 586e75 cb4b16 586e75 657b83 839496 6c71c4 93a1a1 fdf6e3";
const CAMPBELL = "0c0c0c c50f1f 13a10e c19c00 0037da 881798 3a96dd cccccc 767676 e74856 16c60c f9f1a5 3b78ff b4009e 61d6d6 f2f2f2";
const LINUX = "000000 aa0000 00aa00 aa5500 0000aa aa00aa 00aaaa aaaaaa 555555 ff5555 55ff55 ffff55 5555ff ff55ff 55ffff ffffff";
const NORD = "3b4252 bf616a a3be8c ebcb8b 81a1c1 b48ead 88c0d0 e5e9f0 4c566a bf616a a3be8c ebcb8b 81a1c1 b48ead 8fbcbb eceff4";
const XTERM = "000000 cd0000 00cd00 cdcd00 0000ee cd00cd 00cdcd e5e5e5 7f7f7f ff0000 00ff00 ffff00 5c5cff ff00ff 00ffff ffffff";

export const PALETTES: Palette[] = [
  { id: "gnome", name: "GNOME", dark: colors("#1e1e1e", "#ffffff", GNOME), light: colors("#ffffff", "#1e1e1e", GNOME) },
  { id: "santerm", name: "SanTerm", dark: santermDark, light: santermLight, accent: "cyan" },
  {
    id: "campbell",
    name: "Campbell",
    dark: colors("#0c0c0c", "#cccccc", CAMPBELL),
    light: colors("#f2f2f2", "#0c0c0c", CAMPBELL),
    accent: "brightBlue",
  },
  {
    id: "dracula",
    name: "Dracula",
    dark: colors("#282a36", "#f8f8f2", "21222c ff5555 50fa7b f1fa8c bd93f9 ff79c6 8be9fd f8f8f2 6272a4 ff6e6e 69ff94 ffffa5 d6acff ff92df a4ffff ffffff"),
    light: colors("#fffbeb", "#1f1f1f", "1f1f1f cb3a2a 14710a 846e15 644ac9 a3144d 036a96 6c664b 6c664b d74c3d 198d0c 9e841a 7862d0 bf185a 047fb4 3d3a2b"),
  },
  {
    id: "linux",
    name: "Linux",
    dark: colors("#000000", "#aaaaaa", LINUX),
    light: colors("#ffffff", "#000000", LINUX),
    accent: "brightBlue",
  },
  {
    id: "nord",
    name: "Nord",
    dark: colors("#2e3440", "#d8dee9", NORD),
    light: colors("#eceff4", "#2e3440", NORD),
    accent: "cyan",
  },
  {
    id: "red",
    name: "Red",
    dark: colors("#2b0a0e", "#f6e3e3", "3d1216 ff6b6b 8fd694 f4c95d 8ab4f8 e08ad8 7fd6d6 f0d5d5 8f5a5f ff9a9a b4e8b7 ffe08a b3cffb f0b0ea a8eaea ffffff"),
    light: colors("#ffeceb", "#3d1216", "3d1216 b3191f 1c7a35 8a5a00 1f57b5 8a2b8f 0b6f80 7a5558 9a6f72 cc2b32 2a8f45 a06a00 2f6ad0 a03fa6 148295 5c3a3d"),
    accent: "red",
  },
  { id: "solarized", name: "Solarized", dark: colors("#002b36", "#839496", SOLARIZED), light: colors("#fdf6e3", "#657b83", SOLARIZED) },
  { id: "tango", name: "Tango", dark: colors("#2e3436", "#d3d7cf", TANGO), light: colors("#ffffff", "#2e3436", TANGO) },
  {
    id: "vscode",
    name: "VS Code",
    dark: colors("#1e1e1e", "#cccccc", "000000 cd3131 0dbc79 e5e510 2472c8 bc3fbc 11a8cd e5e5e5 666666 f14c4c 23d18b f5f543 3b8eea d670d6 29b8db e5e5e5"),
    light: colors("#ffffff", "#3b3b3b", "000000 cd3131 00bc00 949800 0451a5 bc05bc 0598bc 555555 666666 cd3131 14ce14 b5ba00 0451a5 bc05bc 0598bc a5a5a5"),
  },
  {
    id: "xterm",
    name: "XTerm",
    dark: colors("#000000", "#e5e5e5", XTERM),
    light: colors("#ffffff", "#000000", XTERM),
    accent: "brightBlue",
  },
];

const paletteById = (id: string) => PALETTES.find((p) => p.id === id) ?? PALETTES[0];

export const terminalTheme = (paletteId: string, theme: Theme): ITheme => paletteById(paletteId)[theme];

const known = new Map<string, Record<string, string>>();

/** The palette's colours for bars, panels, buttons and text, as CSS variables. */
export function paletteStyle(paletteId: string, theme: Theme): Record<string, string> {
  const palette = paletteById(paletteId);
  const key = `${palette.id} ${theme}`;
  let style = known.get(key);
  if (!style) {
    style = windowColors(palette[theme], palette[theme][palette.accent ?? "blue"]!);
    known.set(key, style);
  }
  return style;
}

/** Puts a palette's colours on the whole window. */
export function applyWindowColors(paletteId: string, theme: Theme) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  for (const [name, value] of Object.entries(paletteStyle(paletteId, theme))) root.style.setProperty(name, value);
}

// Match highlights keep the text colour, so light and dark terminals each need a
// background that stays readable under their own foreground.
export const searchDecorations = (light: boolean) =>
  light
    ? {
        matchBackground: "#f3dc7a",
        matchOverviewRuler: "#d9a400",
        activeMatchBackground: "#f2a65a",
        activeMatchColorOverviewRuler: "#e07b00",
      }
    : {
        matchBackground: "#4a5a1a",
        matchOverviewRuler: "#e5c07b",
        activeMatchBackground: "#b8741a",
        activeMatchColorOverviewRuler: "#ffb454",
      };
