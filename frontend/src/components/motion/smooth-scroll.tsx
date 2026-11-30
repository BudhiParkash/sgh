"use client";

import { useEffect } from "react";

/**
 * Lenis smooth scrolling — desktop pointer devices only, never on touch or reduced motion.
 * Libraries are imported lazily, so phones never download them.
 */
export function SmoothScroll() {
  useEffect(() => {
    if (!window.matchMedia("(pointer: fine)").matches || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let cleanup = () => {};
    let cancelled = false;
    void Promise.all([import("lenis"), import("gsap"), import("gsap/ScrollTrigger")]).then(([{ default: Lenis }, { default: gsap }, { ScrollTrigger }]) => {
      if (cancelled) return;
      gsap.registerPlugin(ScrollTrigger);
      const lenis = new Lenis({
        duration: 1.05,
        smoothWheel: true,
        // Let dialogs, popovers and anything marked data-lenis-prevent scroll natively. Without this, Lenis eats the
        // mouse wheel and scrollable popups (e.g. "New post") can't be scrolled on desktop.
        prevent: (node) => Boolean(node.closest?.('[role="dialog"], [role="alertdialog"], [data-radix-popper-content-wrapper], [data-lenis-prevent]')),
      });
      lenis.on("scroll", ScrollTrigger.update);
      const tick = (time: number) => lenis.raf(time * 1000);
      gsap.ticker.add(tick);
      gsap.ticker.lagSmoothing(0);
      cleanup = () => {
        gsap.ticker.remove(tick);
        lenis.destroy();
      };
    });
    return () => {
      cancelled = true;
      cleanup();
    };
  }, []);
  return null;
}
