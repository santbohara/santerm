import { isMac } from "../lib/platform";
import { shortcutHelp } from "../lib/shortcuts";
import { useStore } from "../lib/store";
import { PanelHead } from "./PanelParts";

export function ShortcutsPanel() {
  const settings = useStore((s) => s.settings);
  return (
    <div className="panel">
      <PanelHead title="Shortcuts" />
      <div className="panel-scroll padded">
        {shortcutHelp(settings).map(({ title, items }) => (
          <section key={title}>
            <h3>{title}</h3>
            <dl className="shortcut-list">
              {items.map(({ action, keys }) => (
                <div key={action}>
                  <dt>{action}</dt>
                  <dd>
                    {keys.map((k) => (
                      <kbd key={k}>{k}</kbd>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        {!isMac && (
          <p className="faint small shortcut-note">
            In full-screen programs such as tmux, vim or nano, Ctrl+B, Ctrl+S, Ctrl+, and Ctrl+Backspace go to the program.
          </p>
        )}
      </div>
    </div>
  );
}
