/**
 * One message on monitoring (issue #70): the homepage and the report's
 * monitoring form describe the same live product, and the homepage no
 * longer offers a waitlist for something reports let you turn on now.
 *
 * Reads the source files; no packages or network.
 * Run: node scripts/test-monitoring-copy.ts
 */
import { readFileSync } from "node:fs";

let failures = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) console.log(`PASS ${name}`);
  else {
    failures++;
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const home = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
const cta = readFileSync(new URL("../app/components/MonitorCta.tsx", import.meta.url), "utf8");
const text = (src: string) => src.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\s+/g, " ");

check("homepage has no waitlist or early-access offer", !/WaitlistForm|early access|waitlist/i.test(text(home)));
check("homepage points to monitoring from the report", /turn on monitoring from your report/.test(text(home)));
check("both say what monitoring does the same way", [home, cta].every((s) => /re-audit the site after each production deploy and alert you to new blockers/.test(text(s))));
check("both state the Free allowance the same way", [home, cta].every((s) => /Free includes 1 monitor\./.test(text(s))));

console.log(failures ? `\n${failures} failure(s)` : "\nall passed");
process.exit(failures ? 1 : 0);
