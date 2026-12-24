// Promise-based helpers for the app's dialogs and toasts.

import { useStore, type Toast } from "./store";

let toastSeq = 0;

export function toast(kind: Toast["kind"], text: string) {
  const id = ++toastSeq;
  useStore.setState((s) => ({ toasts: [...s.toasts, { id, kind, text }].slice(-4) }));
  setTimeout(() => dismissToast(id), kind === "error" ? 8000 : 4000);
}

export function dismissToast(id: number) {
  useStore.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

let lastSecret: Promise<unknown> = Promise.resolve();

/**
 * Asks for a password. Several tabs can need one at the same time, so they take
 * turns. `wanted` is checked when the turn comes.
 */
export function askSecret(opts: {
  title: string;
  message: string;
  kind: "password" | "passphrase";
  rememberable: boolean;
  wanted: () => boolean;
}): Promise<{ value: string; remember: boolean } | null> {
  const answer = lastSecret.then(
    () =>
      new Promise<{ value: string; remember: boolean } | null>((resolve) => {
        const state = useStore.getState().vault?.state;
        if (!opts.wanted() || (state !== "ready" && state !== "memory")) return resolve(null);
        useStore.setState({ secretPrompt: { ...opts, resolve } });
      }),
  );
  lastSecret = answer;
  return answer;
}

export function confirmAction(opts: {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  dontAskAgain?: () => void;
}): Promise<boolean> {
  return new Promise((resolve) => {
    useStore.getState().confirm?.resolve(false);
    useStore.setState({ confirm: { ...opts, resolve } });
  });
}

export function promptText(opts: {
  title: string;
  label: string;
  initial?: string;
  confirmLabel: string;
}): Promise<string | null> {
  return new Promise((resolve) => {
    useStore.getState().textPrompt?.resolve(null);
    useStore.setState({ textPrompt: { ...opts, initial: opts.initial ?? "", resolve } });
  });
}
