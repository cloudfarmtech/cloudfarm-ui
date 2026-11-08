"use client";

/**
 * useCreateScrollSpy — shared scroll-spy for full-page accordion create
 * screens (Servers/Volumes/Images). All of them share the same 140px
 * activation threshold, `document.querySelector("main")` scroll container,
 * `#grp-<id>` element-id convention and smooth-scroll on `goTo`, so none of
 * these is configurable.
 *
 * `CreateShell` calls this internally to drive its own rail. It is also
 * exported standalone so a caller (e.g. Volumes' Summary "Edit" links) can
 * get its own independent `goTo` — both instances read/write the same DOM
 * `#grp-<id>` ids, so they stay in sync without needing to share state.
 */

import { useCallback, useEffect, useRef, useState } from "react";

const ACTIVATION_THRESHOLD_PX = 140;

export interface UseCreateScrollSpyResult {
  /** id of the section currently considered "active" per scroll position. */
  active: string;
  /** Smooth-scrolls the `#grp-<id>` section into view under the scroll container. */
  goTo: (id: string) => void;
}

export function useCreateScrollSpy(sectionIds: string[]): UseCreateScrollSpyResult {
  const [active, setActive] = useState<string>(sectionIds[0] ?? "");
  const scrollerRef = useRef<HTMLElement | null>(null);
  const idsRef = useRef(sectionIds);
  useEffect(() => {
    idsRef.current = sectionIds;
  }, [sectionIds]);

  useEffect(() => {
    const scroller = document.querySelector("main");
    scrollerRef.current = scroller;
    if (!scroller) return;
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const cTop = scroller.getBoundingClientRect().top;
        const ids = idsRef.current;
        let next = ids[0] ?? "";
        for (const id of ids) {
          const el = document.getElementById("grp-" + id);
          if (!el) continue;
          if (el.getBoundingClientRect().top - cTop <= ACTIVATION_THRESHOLD_PX) next = id;
        }
        setActive((prev) => (prev === next ? prev : next));
      });
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
    // sectionIds changing identity doesn't need to re-bind the scroll listener —
    // the scroll handler reads the latest ids via idsRef.
  }, []);

  const goTo = useCallback((id: string) => {
    requestAnimationFrame(() => {
      const scroller = scrollerRef.current ?? document.querySelector("main");
      const el = document.getElementById("grp-" + id);
      if (scroller && el) {
        scroller.scrollTo({
          top: scroller.scrollTop + (el.getBoundingClientRect().top - scroller.getBoundingClientRect().top) - 16,
          behavior: "smooth",
        });
      }
    });
  }, []);

  return { active, goTo };
}
