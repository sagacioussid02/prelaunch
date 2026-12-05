/**
 * Issue #5 self-test: live-browser availability, honest partial results,
 * and the in-browser SSRF guard.
 *
 * A. Serverless launch path (@sparticuz/chromium + playwright-core),
 *    forced via PRELAUNCH_BROWSER=serverless: a session snapshot of the
 *    local fixture actually runs and saves a screenshot.
 * B. Full scan with a launchable Chromium: all three viewport
 *    screenshots are captured, at least one real sim finding fires,
 *    the result is NOT partial.
 * C. Kill switch (PRELAUNCH_BROWSER=off): the scan completes, carries
 *    `partial`, shows the "Browser checks unavailable" warning, and the
 *    rendered report contains the partial banner + partial grade mark.
 * D. SSRF in the browser: the fixture's SSRF page tries to load
 *    http://169.254.169.254/ — the context.route guard must abort it
 *    (ERR_BLOCKED_BY_CLIENT, no response), while a loopback subresource
 *    still loads under the self-test escape hatch.
 *
 * Usage: node scripts/test-browser.ts
 */
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { existsSync } from "node:fs";
import { runScan } from "../lib/scanner.ts";
import { renderReportBody } from "../lib/report.ts";
import { BLANK_TEXT_MIN, closeSession, getBrowserAvailability, getSession } from "../lib/checks/browser.ts";
import type { ScanContext } from "../lib/checks/types.ts";

// Fixture binds 127.0.0.1; loopback is permitted for self-tests only
// (metadata/link-local/private ranges stay blocked). Never in production.
process.env.PRELAUNCH_ALLOW_LOOPBACK = "1";

const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function handler(req: IncomingMessage, res: ServerResponse) {
  const url = req.url ?? "/";
  if (url === "/pixel.png") {
    res.writeHead(200, { "Content-Type": "image/png" });
    res.end(PIXEL);
    return;
  }
  if (url === "/api/session" && req.method === "POST") {
    // Stands in for an auth widget's client API (Clerk does a POST on load).
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ greeting: "Sign in to continue to the fixture app" }));
    return;
  }
  res.writeHead(200, { "Content-Type": "text/html" });
  if (url === "/late") {
    // Client-rendered: nothing to read at "load", text appears a moment later.
    res.end(
      `<html><head><title>late</title></head><body><div id="app"></div><script>` +
        `setTimeout(() => { document.getElementById("app").textContent = "Rendered on the client after load, like most SPAs"; }, 800);` +
        `</script></body></html>`,
    );
    return;
  }
  if (url === "/needs-post") {
    // Renders only after a POST made on load, like a hosted sign-in page.
    res.end(
      `<html><head><title>sign in</title></head><body><div id="app"></div><script>` +
        `fetch("/api/session", { method: "POST" }).then((r) => r.json()).then((d) => { document.getElementById("app").textContent = d.greeting; });` +
        `</script></body></html>`,
    );
    return;
  }
  if (url === "/elements") {
    // Issue #67: findings must name the elements behind their counts.
    res.end(
      `<html lang="en"><head><title>elements</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>` +
        `<h1>Elements fixture</h1><p>Some visible text for the scanner to read, render and measure.</p>` +
        `<button id="tiny" style="display:block;width:14px;height:14px;padding:0">x</button>` +
        `<input name="email" type="email">` +
        `<div class="wide-banner" style="width:900px">too wide</div></body></html>`,
    );
    return;
  }
  if (url === "/blank") {
    res.end(`<html><head><title>blank</title></head><body><div id="app"></div></body></html>`);
    return;
  }
  if (url === "/ssrf") {
    // No lang attribute etc. is irrelevant here; the point is the two imgs.
    res.end(
      `<html><head><title>ssrf</title></head><body><h1>ssrf fixture</h1>` +
        `<img id="meta" src="http://169.254.169.254/latest/meta-data">` +
        `<img id="loop" src="/pixel.png"></body></html>`,
    );
    return;
  }
  // No lang attribute on purpose: guarantees a real sim-a11y finding.
  res.end(
    `<html><head><title>browser fixture</title></head><body><h1>Browser fixture</h1>` +
      `<p>Some visible text for the scanner to read, render and measure.</p>` +
      `<img src="/pixel.png" alt="pixel"><a href="/ssrf">ssrf page</a></body></html>`,
  );
}

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

function freshCtx(target: string, scanId: string): ScanContext {
  return { target, mode: "passive", cache: new Map(), scanId, screenshots: [] };
}

async function main() {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const target = `http://127.0.0.1:${port}`;
  console.log(`fixture server on ${target}`);

  // --- A. Serverless launch path -------------------------------------
  process.env.PRELAUNCH_BROWSER = "serverless";
  {
    const ctx = freshCtx(target, "browser-test-serverless");
    const avail = await getBrowserAvailability(ctx);
    check("A1 serverless availability", avail.state === "available", JSON.stringify(avail));
    const session = await getSession(ctx);
    check("A2 serverless session created", !!session);
    if (session) {
      const snap = await session.snapshot("desktop");
      check("A3 serverless snapshot ran", snap.status === 200 && !snap.navError, `status=${snap.status}`);
      check("A4 serverless screenshot saved", ctx.screenshots.some((s) => s.name === "desktop"));
      // The desktop context is closed by now. With Chromium's --single-process
      // flag, closing a context killed the whole browser, so on Vercel every
      // later page failed with "Target page, context or browser has been closed".
      const mobile = await session.snapshot("mobile").catch((e: unknown) => ({ navError: String(e), status: 0 }));
      check("A4b serverless browser survives a closed context (next snapshot runs)", mobile.status === 200 && !mobile.navError, mobile.navError ?? "");
      const visit = await session.visit(`${target}/ssrf`).catch((e: unknown) => ({ status: 0, error: String(e) }));
      check("A4c serverless browser still opens pages after that", visit.status === 200, visit.error ?? "");
      // Linked pages are judged blank only once they have had time to render.
      const late = await session.visit(`${target}/late`);
      check("A4d a page that renders after load is not read as blank", late.textLength >= BLANK_TEXT_MIN, `textLength=${late.textLength}`);
      const post = await session.visit(`${target}/needs-post`);
      check("A4e a page that needs a POST on load to render is not read as blank", post.textLength >= BLANK_TEXT_MIN, `textLength=${post.textLength}`);
      const blank = await session.visit(`${target}/blank`);
      check("A4f a page that never renders is still read as blank", blank.textLength < BLANK_TEXT_MIN, `textLength=${blank.textLength}`);
    }
    await closeSession(ctx);
  }
  {
    const ctx = freshCtx(`${target}/elements`, "browser-test-elements");
    const session = await getSession(ctx);
    if (session) {
      const m = await session.snapshot("mobile");
      const smp = m.samples ?? {};
      check("A5a small tap targets are named with their size", (smp.smallTapTargets ?? []).some((x) => /^button#tiny "x" \(14×14px\)$/.test(x)), JSON.stringify(smp.smallTapTargets));
      check("A5b unlabeled fields are named", (smp.inputsNoLabel ?? []).some((x) => x.startsWith('input[name="email"]')), JSON.stringify(smp.inputsNoLabel));
      check("A5c the element wider than the screen is named", (smp.overflow ?? []).some((x) => x.startsWith("div.wide-banner")), JSON.stringify(smp.overflow));
    }
    await closeSession(ctx);
  }
  {
    // The production path end to end: a whole scan opens and closes several
    // browser contexts. With Chromium's --single-process flag the browser died
    // when the first context closed, and every live check failed with
    // "Target page, context or browser has been closed".
    const result = await runScan(target, "passive", "browser-test-serverless-scan");
    const sims = (result.progress ?? []).filter((p) => p.id.startsWith("sim-"));
    check(
      "A5 serverless full scan: no browser check failed or was skipped",
      sims.length > 0 && sims.every((p) => p.outcome === "passed" || p.outcome === "issues"),
      JSON.stringify(sims.map((p) => [p.id, p.outcome, p.reason])),
    );
    check("A6 serverless full scan is not partial", result.partial === undefined, result.partial ?? "");
  }
  delete process.env.PRELAUNCH_BROWSER;

  // --- B. Full scan with a working browser ----------------------------
  // Prefer the VM's Chromium when present; otherwise whatever the
  // default resolution finds (bundled / channel / serverless fallback).
  if (!process.env.PRELAUNCH_CHROMIUM_PATH && existsSync("/opt/meta-chromium/chrome")) {
    process.env.PRELAUNCH_CHROMIUM_PATH = "/opt/meta-chromium/chrome";
  }
  {
    const result = await runScan(target, "full", "browser-test-full");
    const shotNames = (result.screenshots ?? []).map((s) => s.name).sort();
    check(
      "B1 three viewport screenshots",
      ["desktop", "mobile", "tablet"].every((n) => shotNames.includes(n)),
      shotNames.join(","),
    );
    check("B2 result not partial", result.partial === undefined, result.partial ?? "");
    check(
      "B3 no unavailable warning",
      !result.findings.some((f) => f.title.startsWith("Browser checks unavailable")),
    );
    check(
      "B4 real sim findings fired",
      result.findings.some((f) => f.checkId.startsWith("sim-")),
      result.findings.filter((f) => f.checkId.startsWith("sim-")).map((f) => f.checkId).join(","),
    );
  }

  // --- C. Kill switch: honest partial ---------------------------------
  process.env.PRELAUNCH_BROWSER = "off";
  {
    const result = await runScan(target, "full", "browser-test-off");
    check("C1 partial flagged", typeof result.partial === "string" && result.partial.includes("PRELAUNCH_BROWSER=off"), result.partial ?? "(none)");
    check(
      "C2 unavailable warning present",
      result.findings.some((f) => f.checkId === "sim-load" && f.severity === "warning" && f.title.startsWith("Browser checks unavailable")),
    );
    check("C3 no screenshots", (result.screenshots ?? []).length === 0);
    const prog = (id: string) => (result.progress ?? []).find((x) => x.id === id);
    check(
      "C3a browser checks show as didn't run, with the reason",
      ["sim-mobile", "sim-a11y", "sim-perf", "sim-journeys"].every((id) => prog(id)?.outcome === "not_run" && /browser couldn't start/.test(prog(id)?.reason ?? "")),
      JSON.stringify((result.progress ?? []).filter((x) => x.id.startsWith("sim-")).map((x) => [x.id, x.outcome, x.reason])),
    );
    check("C3b sim-load is didn't run but keeps its graded warning", prog("sim-load")?.outcome === "not_run" && prog("sim-load")?.findingCount === 1);
    const html = renderReportBody(result, { baseUrl: "http://localhost:3000" });
    check("C4 report shows partial banner", html.includes("Partial result — browser checks unavailable"));
    check("C5 grade marked partial", html.includes("· partial"));
    // Same partial result with every finding cleared: still no launch verdict.
    const clean = renderReportBody({ ...result, findings: [] }, { baseUrl: "http://localhost:3000" });
    check("C6 partial report with no blockers never says ready to launch", !clean.includes("Ready to launch"));
    check("C7 partial report with no blockers says it's not a launch verdict", clean.includes("not a launch verdict yet"));
    const { partial: _p, ...complete } = result;
    // Clearing the findings also clears their points: a clean scan scores 100.
    const full = renderReportBody({ ...complete, findings: [], score: 100, grade: "A+" }, { baseUrl: "http://localhost:3000" });
    check("C8 complete report with no blockers says ready to launch", full.includes("Ready to launch"));
    // No blockers but a failing grade: "Ready to launch" next to an F contradicts itself.
    const failing = renderReportBody({ ...complete, findings: [], score: 54, grade: "F" }, { baseUrl: "http://localhost:3000" });
    check("C9 report with no blockers but a grade F never says ready to launch", !failing.includes("Ready to launch"));
    check("C10 report with no blockers but a grade F names the grade", failing.includes("add up to a grade F"));
  }
  delete process.env.PRELAUNCH_BROWSER;

  // --- D. In-browser SSRF guard ---------------------------------------
  {
    const ctx = freshCtx(target, "browser-test-ssrf");
    const session = await getSession(ctx);
    check("D1 session available for SSRF test", !!session);
    if (session) {
      const outcome = await session.withPage("desktop", true, async (page) => {
        const failed: Array<{ url: string; why: string }> = [];
        const responded: string[] = [];
        page.on("requestfailed", (r) => failed.push({ url: r.url(), why: r.failure()?.errorText ?? "" }));
        page.on("response", (r) => responded.push(r.url()));
        await page.goto(`${target}/ssrf`, { waitUntil: "load", timeout: 15000 });
        await page.waitForTimeout(600);
        const imgs = await page.evaluate(() => {
          const m = document.querySelector<HTMLImageElement>("#meta");
          const l = document.querySelector<HTMLImageElement>("#loop");
          return {
            meta: { complete: !!m?.complete, width: m?.naturalWidth ?? -1 },
            loop: { complete: !!l?.complete, width: l?.naturalWidth ?? -1 },
          };
        });
        return { failed, responded, imgs };
      });
      const metaFailure = outcome.failed.find((f) => f.url.includes("169.254.169.254"));
      check("D2 metadata request aborted by guard", !!metaFailure && metaFailure.why.includes("BLOCKED_BY_CLIENT"), JSON.stringify(metaFailure ?? {}));
      check("D3 no response from metadata address", !outcome.responded.some((u) => u.includes("169.254.169.254")));
      check("D4 metadata image never rendered", outcome.imgs.meta.width === 0, JSON.stringify(outcome.imgs.meta));
      check("D5 loopback subresource allowed under hatch", outcome.imgs.loop.width > 0, JSON.stringify(outcome.imgs.loop));
    }
    await closeSession(ctx);
  }

  server.close();
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
