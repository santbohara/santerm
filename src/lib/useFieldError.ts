import { useCallback, useEffect, useRef, useState } from "react";

/**
 * A password form's error message. Put `field` on its first input: each time an
 * error is shown the keyboard goes back there, unless it is already in one of
 * the form's inputs.
 */
export function useFieldError() {
  const field = useRef<HTMLInputElement>(null);
  // A new object every time, so the same message twice still counts.
  const [error, setError] = useState({ text: "" });

  useEffect(() => {
    const input = field.current;
    if (!error.text || !input) return;
    const active = document.activeElement;
    if (!(active instanceof HTMLInputElement && input.form?.contains(active))) input.focus();
  }, [error]);

  const show = useCallback((text: string) => setError({ text }), []);
  return { error: error.text, setError: show, field };
}
