import { useEffect, useState } from "react";

/**
 * Returns true when the viewport is at or below `bp` px wide. Used to switch the
 * claim chat between a docked side panel (desktop) and a full-width overlay
 * (small screens), and to decide whether the page reserves room for the panel.
 */
export function useNarrow(bp = 720): boolean {
  const [narrow, setNarrow] = useState(
    () => typeof window !== "undefined" && window.innerWidth <= bp,
  );
  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${bp}px)`);
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [bp]);
  return narrow;
}
