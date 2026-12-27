"use client";

import { memo, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import MonitorCta from "./MonitorCta";
import LaunchPassForm from "./LaunchPassForm";

// Memoized: a parent re-render must not re-apply innerHTML, or the portal slot and tilt targets get replaced.
const StaticHtml = memo(function StaticHtml({ html }: { html: string }) {
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
});

/** Renders the server-built report HTML and layers on counters, 3D tilt and the monitoring form. */
export default function ReportShell({
  html,
  url,
  launchPassPriceUsd,
}: {
  html: string;
  url: string;
  /** Shows the Launch Pass reservation under the monitoring form when set. */
  launchPassPriceUsd?: number;
}) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);

  // Share block (issue #65): fill in this site's address where the server
  // didn't know it, then wire Share and the copy buttons.
  useEffect(() => {
    document.querySelectorAll<HTMLElement>("[data-origin]").forEach((el) => {
      if (el.textContent?.includes("{origin}")) el.textContent = el.textContent.replaceAll("{origin}", location.origin);
    });
    const flash = (btn: HTMLElement, text: string) => {
      const before = btn.dataset.label ?? btn.textContent ?? "";
      btn.dataset.label = before;
      btn.textContent = text;
      window.setTimeout(() => {
        btn.textContent = before;
      }, 2000);
    };
    const copy = async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    };
    const reportLink = () => document.getElementById("pl-share-link")?.textContent?.trim() || location.href;
    const onClick = async (e: MouseEvent) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-share], [data-copy-target]");
      if (!btn) return;
      if (btn.hasAttribute("data-share")) {
        const url = reportLink();
        if (navigator.share) {
          await navigator.share({ title: document.title, url }).catch(() => {});
          return;
        }
        flash(btn, (await copy(url)) ? "Link copied" : "Copy failed");
        return;
      }
      const target = document.getElementById(btn.dataset.copyTarget ?? "");
      if (!target) return;
      // "Fix it with AI": the tool button also shows that tool's prompt.
      if (btn.dataset.fxShow) {
        const block = btn.closest(".pl-fx");
        block?.querySelectorAll<HTMLElement>("[data-fx-prompt]").forEach((el) => (el.hidden = el.id !== btn.dataset.fxShow));
        block?.querySelectorAll<HTMLElement>("[data-fx-show]").forEach((el) => el.setAttribute("aria-pressed", String(el === btn)));
      }
      flash(btn, (await copy(target.textContent ?? "")) ? (btn.dataset.copied ?? "Copied") : "Copy failed");
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [html]);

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
      {slot
        ? createPortal(
            <>
              <MonitorCta url={url} />
              {launchPassPriceUsd ? (
                <LaunchPassForm priceUsd={launchPassPriceUsd} source="report" url={url} />
              ) : null}
            </>,
            slot,
          )
        : null}
    </>
  );
}
