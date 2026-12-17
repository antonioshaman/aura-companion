import { useEffect, useRef, useState } from "react";
import { secondaryButtonClass } from "./buttons.js";

/**
 * Shared copy action for chat and sign-in. `navigator.clipboard` exists only
 * in a secure context: on `http://<server-ip>:3456` (how a remote first run
 * looks) it is undefined, and calling it threw inside the click handler, so
 * the wizard's Copy silently did nothing (council review 2026-11-15, abramov
 * A4). Here a missing or refused clipboard says "select it by hand".
 */
export function CopyButton({ value, label, ariaLabel, className }: { value: string; label: string; ariaLabel?: string; className?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const attempt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    setState("idle");
    return () => {
      ++attempt.current;
      clearTimeout(timer.current);
    };
  }, [value]);
  const onClick = async () => {
    const current = ++attempt.current;
    clearTimeout(timer.current);
    const finish = (result: "copied" | "failed") => {
      if (current !== attempt.current) return;
      clearTimeout(timer.current);
      setState(result);
      timer.current = setTimeout(() => setState("idle"), 3000);
    };
    const clip = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
    if (!clip?.writeText) return finish("failed");
    // The global HTTP clipboard fallback may stay pending if execCommand fails.
    timer.current = setTimeout(() => finish("failed"), 5000);
    try {
      await clip.writeText(value);
      finish("copied");
    } catch {
      finish("failed");
    }
  };
  const text = state === "copied" ? "Copied" : state === "failed" ? "Copy failed — select it by hand" : label;
  return (
    <>
      <button type="button" className={className ?? secondaryButtonClass} onClick={onClick} aria-label={state === "idle" ? ariaLabel : undefined}>
        {text}
      </button>
      {/* A focused button's changed name is rarely re-announced: say the
          result in a status region mounted with the button (watson P3-2). */}
      <span aria-live="polite" role={state === "idle" ? undefined : "status"} className="sr-only">{state === "copied" ? "Copied" : state === "failed" ? "Copy failed — select it by hand" : ""}</span>
    </>
  );
}
