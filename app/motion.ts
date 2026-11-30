import { useEffect, useRef, useState, useSyncExternalStore } from "react";

const query = "(prefers-reduced-motion: reduce)";

function subscribe(onChange: () => void) {
  const media = window.matchMedia(query);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

export function useReducedMotion() {
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => true);
}

const easeOut = (progress: number) => 1 - (1 - progress) ** 4;

/** Cuenta desde el valor anterior (0 al entrar) hasta el actual. Termina siempre en el valor real, aunque la pestaña esté oculta. */
export function useCountUp(value: number, duration = 700) {
  const reduced = useReducedMotion();
  const still = reduced || document.visibilityState === "hidden";
  const [shown, setShown] = useState(still ? value : 0);
  const shownRef = useRef(shown);

  useEffect(() => {
    const from = shownRef.current;
    const show = (next: number) => { shownRef.current = next; setShown(next); };
    let frame = 0;
    const started = performance.now();
    const step = (now: number) => {
      const progress = Math.min(Math.max((now - started) / duration, 0), 1);
      show(Math.round(from + (value - from) * easeOut(progress)));
      if (progress < 1) frame = requestAnimationFrame(step);
    };
    if (!still && from !== value) frame = requestAnimationFrame(step);
    const settle = window.setTimeout(() => show(value), still ? 0 : duration + 80);
    return () => { cancelAnimationFrame(frame); window.clearTimeout(settle); };
  }, [value, duration, still]);

  return still ? value : shown;
}
