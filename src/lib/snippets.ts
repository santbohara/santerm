// Saved commands that are sent to the terminal with one click.

import { api } from "./api";
import { confirmAction, toast } from "./dialogs";
import { errorText } from "./format";
import { getTab, useStore } from "./store";
import { focusTerminal, pasteText, pressEnter } from "./terminals";
import type { Snippet } from "./types";

/** Types the command into the current terminal (every pane, while typing in all of them). */
export async function sendSnippet(snippet: Snippet) {
  const { activeTabId: id, newTab } = useStore.getState();
  if (!id || newTab === "active" || getTab(id)?.status !== "connected") {
    return toast("info", "Open a terminal first, then choose a snippet.");
  }
  const sent = await pasteText(id, snippet.command.trimEnd());
  if (sent && snippet.run) pressEnter(id);
  focusTerminal(id);
}

export async function saveSnippet(snippet: Snippet) {
  useStore.setState({ snippets: await api.snippets.save(snippet) });
}

export async function deleteSnippet(snippet: Snippet) {
  const ok = await confirmAction({
    title: `Delete “${snippet.name}”?`,
    message: "The snippet is removed for good.",
    confirmLabel: "Delete",
    danger: true,
  });
  if (!ok) return;
  try {
    useStore.setState({ snippets: await api.snippets.remove(snippet.id) });
  } catch (e) {
    toast("error", `Couldn't delete the snippet. ${errorText(e)}`);
  }
}
