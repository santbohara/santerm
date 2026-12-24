// Works out the colours of the whole window from a terminal palette, so the bars,
// panels and dialogs around a terminal match it. Every colour is checked for
// contrast against the surface it sits on, whatever the palette.

import type { ITheme } from "@xterm/xterm";

type Rgb = [number, number, number];

const WHITE = "#ffffff";
const BLACK = "#000000";

const parse = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const format = (c: Rgb) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

/** `amount` of `b` in `a`, from 0 to 1. */
const mix = (a: string, b: string, amount: number) => {
  const [x, y] = [parse(a), parse(b)];
  return format(x.map((v, i) => v + (y[i] - v) * amount) as Rgb);
};

/** The colour, see-through: `amount` from 0 to 1. */
const fade = (hex: string, amount: number) => hex + Math.round(amount * 255).toString(16).padStart(2, "0");

function luminance(hex: string): number {
  const [r, g, b] = parse(hex).map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast, from 1 (the same) to 21 (black on white). */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const isDark = (hex: string) => luminance(hex) < 0.18;

/** `color`, moved towards `end` only as far as it takes to be read on `surface`. */
function readable(color: string, surface: string, ratio: number, end = isDark(surface) ? WHITE : BLACK): string {
  let result = color;
  for (let amount = 0.05; contrast(result, surface) < ratio && amount <= 1; amount += 0.05) {
    result = mix(color, end, amount);
  }
  return result;
}

/** A solid button: a fill that shows on `surface`, and the text on it. */
function solid(color: string, surface: string): { fill: string; text: string } {
  const fill = readable(color, surface, 2.5);
  // White text looks best on strong colours, so darken those a little for it if there's room.
  const darker = readable(fill, WHITE, 4.5, BLACK);
  if (contrast(WHITE, fill) >= 3 && contrast(darker, surface) >= 2.5) return { fill: darker, text: WHITE };
  return { fill, text: contrast(BLACK, fill) >= 5.5 ? mix(fill, BLACK, 0.85) : BLACK };
}

/** CSS variables for the window. `accent` is the palette's colour for buttons and the like. */
export function windowColors(palette: ITheme, accent: string): Record<string, string> {
  const background = palette.background!;
  const dark = isDark(background);
  const ink = dark ? WHITE : BLACK;
  // On pure black the same step would hardly show.
  const step = luminance(background) < 0.003 ? 0.1 : 0.055;
  const side = mix(background, ink, dark ? step : 0.045);
  const raised = dark ? mix(background, ink, step + 0.045) : background;
  // Text that can be read here can be read on every surface.
  const worst = dark ? raised : side;

  const text = readable(palette.foreground!, worst, 9);
  const button = solid(accent, side);
  const danger = solid(palette.red!, side);
  return {
    "--bg": background,
    "--bg-side": side,
    "--bg-raised": raised,
    "--bg-hover": fade(ink, 0.07),
    "--bg-active": fade(ink, 0.12),
    "--border": fade(ink, 0.1),
    "--border-strong": fade(ink, 0.2),
    "--text": text,
    "--muted": readable(mix(text, worst, 0.3), worst, 6),
    "--faint": readable(mix(text, worst, 0.5), worst, 4.6),
    "--accent": button.fill,
    "--accent-fg": button.text,
    "--accent-text": readable(accent, worst, 4.6),
    "--accent-soft": fade(button.fill, 0.2),
    "--ok": readable(palette.green!, worst, 3),
    "--warn": readable(palette.yellow!, worst, 4.6),
    "--danger": danger.fill,
    "--danger-fg": danger.text,
    "--danger-text": readable(palette.red!, worst, 4.6),
    "--danger-soft": fade(danger.fill, 0.16),
  };
}
