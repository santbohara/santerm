import { Moon, Sun } from "lucide-react";
import { setTheme, useStore } from "../lib/store";

/** Light / dark switch that lives in the title bar. */
export function ThemeSwitch() {
  const dark = useStore((s) => s.theme === "dark");

  return (
    <button
      className="theme-switch"
      role="switch"
      aria-checked={dark}
      aria-label="Dark mode"
      title={dark ? "Dark mode: switch to light" : "Light mode: switch to dark"}
      onClick={() => setTheme(dark ? "light" : "dark")}
    >
      <span className="thumb" aria-hidden="true" />
      <span className={`ico sun${dark ? "" : " on"}`} aria-hidden="true">
        <Sun size={13} />
      </span>
      <span className={`ico moon${dark ? " on" : ""}`} aria-hidden="true">
        <Moon size={13} />
      </span>
    </button>
  );
}
