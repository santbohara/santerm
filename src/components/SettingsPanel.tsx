import { useId, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { Minus, Plus } from "lucide-react";
import {
  DEFAULT_SETTINGS,
  MAX_LINE_HEIGHT,
  MIN_LINE_HEIGHT,
  SCROLLBACK_SIZES,
  type CursorShape,
  type RightClick,
} from "../lib/settings";
import { changeSettings, setTheme, useStore, type SettingsPage, type ThemeChoice } from "../lib/store";
import { fontSizeStore, hasFont } from "../lib/terminals";
import { PALETTES } from "../lib/theme";
import { isOpen } from "../lib/vault";
import { PanelHead } from "./PanelParts";
import { SecurityPage } from "./SecurityPage";

export function SettingsPanel() {
  const page = useStore((s) => s.settingsPage);
  const open = useStore((s) => isOpen(s.vault));

  return (
    <div className="panel settings">
      <PanelHead title="Settings" />
      <Choice<SettingsPage>
        className="settings-tabs"
        label="Settings page"
        value={page}
        options={[
          { value: "appearance", label: "Appearance" },
          { value: "behavior", label: "Behavior" },
          { value: "security", label: "Security" },
        ]}
        onChange={(settingsPage) => useStore.setState({ settingsPage })}
      />
      <div className="panel-scroll padded" key={page}>
        {page === "appearance" && <Appearance />}
        {page === "behavior" && <Behavior />}
        {/* Gone while locked, along with any password typed in it. */}
        {page === "security" && open && <SecurityPage />}
      </div>
    </div>
  );
}

function Appearance() {
  const settings = useStore((s) => s.settings);
  const theme = useStore((s) => s.theme);
  const themeChoice = useStore((s) => s.themeChoice);
  const fontSize = useSyncExternalStore(fontSizeStore.subscribe, fontSizeStore.get);

  return (
    <>
      <Row label="Mode">
        <Choice<ThemeChoice>
          label="Mode"
          value={themeChoice}
          options={[
            { value: "system", label: "Auto" },
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
          ]}
          onChange={setTheme}
        />
      </Row>

      <h3>Colors</h3>
      <div className="palettes" role="radiogroup" aria-label="Colors">
        {PALETTES.map((p) => {
          const c = p[theme];
          return (
            <button
              key={p.id}
              className="palette"
              role="radio"
              aria-checked={settings.palette === p.id}
              aria-label={p.name}
              style={{ background: c.background, color: c.foreground }}
              onClick={() => changeSettings({ palette: p.id })}
            >
              <span className="palette-name">{p.name}</span>
              <span className="palette-colors">
                {[c.red, c.green, c.yellow, c.blue, c.magenta, c.cyan].map((color, i) => (
                  <span key={i} style={{ background: color }} />
                ))}
              </span>
            </button>
          );
        })}
      </div>

      <h3>Text</h3>
      <FontField />
      <Row label="Size">
        <Stepper label="Text size" value={`${fontSize}px`} onStep={(d) => fontSizeStore.zoom(d)} />
      </Row>
      <Row label="Line spacing">
        <Stepper
          label="Line spacing"
          value={settings.lineHeight.toFixed(1)}
          atMin={settings.lineHeight <= MIN_LINE_HEIGHT}
          atMax={settings.lineHeight >= MAX_LINE_HEIGHT}
          onStep={(d) => changeSettings({ lineHeight: Math.round(settings.lineHeight * 10 + d) / 10 })}
        />
      </Row>

      <h3>Cursor</h3>
      <Row label="Shape">
        <Choice<CursorShape>
          label="Cursor shape"
          value={settings.cursorShape}
          options={[
            { value: "bar", label: "Bar" },
            { value: "block", label: "Block" },
            { value: "underline", label: "Line" },
          ]}
          onChange={(cursorShape) => changeSettings({ cursorShape })}
        />
      </Row>
      <Toggle label="Blink" checked={settings.cursorBlink} onChange={(cursorBlink) => changeSettings({ cursorBlink })} />

      <button
        className="btn small settings-reset"
        onClick={() => {
          const { palette, fontFamily, lineHeight, cursorShape, cursorBlink } = DEFAULT_SETTINGS;
          changeSettings({ palette, fontFamily, lineHeight, cursorShape, cursorBlink });
          fontSizeStore.zoom(0);
        }}
      >
        Reset appearance
      </button>
    </>
  );
}

function Behavior() {
  const settings = useStore((s) => s.settings);
  return (
    <>
      <h3>Mouse</h3>
      <Toggle
        label="Copy on select"
        hint="Selecting text copies it"
        checked={settings.copyOnSelect}
        onChange={(copyOnSelect) => changeSettings({ copyOnSelect })}
      />
      <Row label="Right-click" hint={settings.rightClick === "paste" ? "Shift+right-click opens the menu" : undefined}>
        <Choice<RightClick>
          label="Right-click"
          value={settings.rightClick}
          options={[
            { value: "paste", label: "Paste" },
            { value: "menu", label: "Menu" },
          ]}
          onChange={(rightClick) => changeSettings({ rightClick })}
        />
      </Row>

      <h3>Scrolling</h3>
      <Toggle
        label="Jump to the bottom when typing"
        checked={settings.scrollOnType}
        onChange={(scrollOnType) => changeSettings({ scrollOnType })}
      />
      <div className="setting stacked">
        <span className="setting-text">
          Lines to keep
          <span className="faint small">For each terminal. More lines use more memory.</span>
        </span>
        <Choice
          label="Lines to keep"
          value={settings.scrollback}
          options={SCROLLBACK_SIZES.map((n) => ({ value: n, label: n.toLocaleString("en-US") }))}
          onChange={(scrollback) => changeSettings({ scrollback })}
        />
      </div>

      <h3>Tabs</h3>
      <Toggle
        label="Ask before closing"
        hint="When a terminal is still in use"
        checked={settings.confirmClose}
        onChange={(confirmClose) => changeSettings({ confirmClose })}
      />
      <Toggle
        label="Mark tabs with new output"
        hint="A bell always marks its tab"
        checked={settings.markActivity}
        onChange={(markActivity) => changeSettings({ markActivity })}
      />
      <Toggle
        label="Reopen last tabs at startup"
        hint="Connects to their servers again"
        checked={settings.reopenTabs}
        onChange={(reopenTabs) => changeSettings({ reopenTabs })}
      />
      <DefaultSession />

      <h3>Connection</h3>
      <Toggle
        label="Reconnect automatically"
        hint="When a connection drops"
        checked={settings.autoReconnect}
        onChange={(autoReconnect) => changeSettings({ autoReconnect })}
      />

      <button
        className="btn small settings-reset"
        onClick={() => {
          const { palette: _p, fontFamily: _f, lineHeight: _l, cursorShape: _s, cursorBlink: _b, ...behavior } = DEFAULT_SETTINGS;
          changeSettings(behavior);
        }}
      >
        Reset behavior
      </button>
    </>
  );
}

/** The session to open when SanTerm starts. */
function DefaultSession() {
  const { defaultSession, reopenTabs } = useStore((s) => s.settings);
  const sessions = useStore((s) => s.sessions);
  const shells = useStore((s) => s.localShells);
  const saved = useMemo(
    () =>
      sessions
        .map((s) => ({ id: s.id, label: s.folder ? `${s.folder} / ${s.name}` : s.name }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [sessions],
  );
  // One that was deleted or uninstalled opens nothing, so don't show it as chosen.
  const found = [...sessions, ...shells].some((s) => s.id === defaultSession);

  return (
    <label className="setting stacked">
      <span className="setting-text">
        Open at startup
        {reopenTabs && <span className="faint small">Used when there are no last tabs to reopen</span>}
      </span>
      <select
        className="input"
        aria-label="Open at startup"
        value={found ? defaultSession : ""}
        onChange={(e) => changeSettings({ defaultSession: e.target.value })}
      >
        <option value="">New tab page</option>
        {shells.length > 0 && (
          <optgroup label="This computer">
            {shells.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </optgroup>
        )}
        {saved.length > 0 && (
          <optgroup label="Saved sessions">
            {saved.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </optgroup>
        )}
      </select>
    </label>
  );
}

// Suggested if they are on this computer. Any other name can be typed.
const KNOWN_FONTS = [
  "Adwaita Mono", "Cascadia Code", "Cascadia Mono", "Consolas", "DejaVu Sans Mono", "Fira Code", "Hack", "IBM Plex Mono",
  "Inconsolata", "Iosevka", "JetBrains Mono", "Liberation Mono", "Menlo", "Monaco", "Noto Sans Mono", "Roboto Mono",
  "SF Mono", "Source Code Pro", "Ubuntu Mono",
];

function FontField() {
  const saved = useStore((s) => s.settings.fontFamily);
  const [draft, setDraft] = useState<string | null>(null);
  const id = useId();
  const fonts = useMemo(() => KNOWN_FONTS.filter(hasFont), []);
  const missing = useMemo(() => saved !== "" && !hasFont(saved), [saved]);

  function commit() {
    if (draft !== null) changeSettings({ fontFamily: draft.trim() });
    setDraft(null);
  }

  return (
    <div className="setting stacked">
      <label htmlFor={id}>Font</label>
      <input
        id={id}
        className="input"
        list={`${id}-fonts`}
        placeholder="System font"
        spellCheck={false}
        value={draft ?? saved}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
      />
      <datalist id={`${id}-fonts`}>
        {fonts.map((f) => (
          <option key={f} value={f} />
        ))}
      </datalist>
      {missing && (
        <span className="error-text small" role="status">
          This font wasn't found, so the system font is used.
        </span>
      )}
    </div>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="setting">
      <span className="setting-text">
        {label}
        {hint && <span className="faint small">{hint}</span>}
      </span>
      {children}
    </div>
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <Row label={label} hint={hint}>
      <button className="switch" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} />
    </Row>
  );
}

interface StepperProps {
  label: string;
  value: string;
  atMin?: boolean;
  atMax?: boolean;
  onStep: (delta: -1 | 1) => void;
}

function Stepper({ label, value, atMin, atMax, onStep }: StepperProps) {
  return (
    <div className="stepper" role="group" aria-label={label}>
      <button className="icon-btn" aria-label={`Decrease ${label.toLowerCase()}`} disabled={atMin} onClick={() => onStep(-1)}>
        <Minus size={14} />
      </button>
      <output>{value}</output>
      <button className="icon-btn" aria-label={`Increase ${label.toLowerCase()}`} disabled={atMax} onClick={() => onStep(1)}>
        <Plus size={14} />
      </button>
    </div>
  );
}

interface ChoiceProps<T> {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  className?: string;
}

function Choice<T extends string | number>({ label, value, options, onChange, className = "" }: ChoiceProps<T>) {
  return (
    <div className={`seg small ${className}`} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} role="radio" aria-checked={value === o.value} className={value === o.value ? "on" : ""} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
