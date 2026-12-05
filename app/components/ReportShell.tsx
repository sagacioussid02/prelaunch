"use client";

import { memo, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import MonitorCta from "./MonitorCta";

// Memoized: a parent re-render must not re-apply innerHTML, or the portal slot and tilt targets get replaced.
const StaticHtml = memo(function StaticHtml({ html }: { html: string }) {
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
});

/** Renders the server-built report HTML and layers on counters, 3D tilt and the monitoring form. */
export default function ReportShell({ html, url }: { html: string; url: string }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);

  useEffect(() => {
    setSlot(document.getElementById("monitor-slot"));
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const cleanups: Array<() => void> = [];

    // Count-up for the score. It must always land on the real score: a
    // background tab or a headless screenshot can stop animation frames
    // part-way (issue #66 saw the number stuck at 64 under a 65 ring), so a
    // timer sets the final value whatever the frames did.
    document.querySelectorAll<HTMLElement>("[data-count]").forEach((el) => {
      const target = Number(el.dataset.count);
      const settle = () => {
        el.textContent = String(target);
      };
      if (document.visibilityState !== "visible") return settle();
      const start = performance.now();
      let frame = 0;
      const step = (t: number) => {
        const p = Math.max(0, Math.min(1, (t - start) / 1300));
        el.textContent = String(Math.round(target * (1 - Math.pow(1 - p, 3))));
        if (p < 1) frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
      const timer = window.setTimeout(settle, 1400);
      const onHide = () => {
        if (document.visibilityState !== "visible") {
          cancelAnimationFrame(frame);
          settle();
        }
      };
      document.addEventListener("visibilitychange", onHide);
      cleanups.push(() => {
        cancelAnimationFrame(frame);
        window.clearTimeout(timer);
        document.removeEventListener("visibilitychange", onHide);
        settle();
      });
    });

    // Pointer-driven 3D tilt on the hero and check cards.
    document.querySelectorAll<HTMLElement>("[data-tilt], .pl-tilt").forEach((el) => {
      const max = el.hasAttribute("data-tilt") ? 6 : 5;
      const move = (e: PointerEvent) => {
        const r = el.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width - 0.5;
        const y = (e.clientY - r.top) / r.height - 0.5;
        el.style.setProperty("--ry", `${x * max * 2}deg`);
        el.style.setProperty("--rx", `${-y * max * 2}deg`);
      };
      const leave = () => {
        el.style.setProperty("--rx", "0deg");
        el.style.setProperty("--ry", "0deg");
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerleave", leave);
      cleanups.push(() => {
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerleave", leave);
      });
    });
    return () => cleanups.forEach((c) => c());
  }, [html]);

  return (
    <>
      <StaticHtml html={html} />
      {slot ? createPortal(<MonitorCta url={url} />, slot) : null}
    </>
  );
}
