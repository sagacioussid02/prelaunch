/**
 * "Fix it for me" in the GitHub Action: full runs of action/index.mjs with
 * fix-pr: true against a stub Prelaunch server and a stub GitHub API that
 * keeps branches, commits, trees and pull requests in memory.
 *
 * - First run on a PR's preview: one commit on top of the PR's branch, a
 *   prelaunch/fixes-<branch> ref, and one PR into that branch with the
 *   files for headers (vercel.json merged), robots and llms.txt; CSP left
 *   for a person. The PR comment links the fix PR and carries the fix
 *   prompt under each blocker; output fix-pr-url is set.
 * - Second run with the same findings: nothing pushed, same PR.
 * - A closed, unmerged fix PR is never reopened.
 * - A branch with someone else's commits is left alone.
 * - Runs on Prelaunch's own fix branch and on fork PRs do nothing.
 * - GitHub refusing PR creation is a warning, never a failed step.
 * - fix-pr off (the default): no GitHub writes besides the comment.
 *
 * Run: node scripts/test-fix-pr.ts
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs, mkdtempSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

let failures = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) console.log(`PASS ${name}`);
  else {
    failures++;
    console.log(`FAIL ${name} ${detail}`);
  }
}

const actionDir = fileURLToPath(new URL("../action/", import.meta.url));
const result = {
  id: "s1", url: "https://app-git-feat.vercel.app", grade: "D", score: 60, status: "done",
  stack: { framework: "nextjs", router: "app", host: "vercel" },
  findings: [
    { checkId: "exposed-env", severity: "blocker", title: "/.env is publicly reachable and looks like an env file", location: "https://app-git-feat.vercel.app/.env", fix: "Remove it" },
    { checkId: "security-headers", severity: "warning", title: "Missing Content-Security-Policy", location: "content-security-policy", fix: "Add a CSP" },
    { checkId: "security-headers", severity: "warning", title: "Missing X-Frame-Options", location: "x-frame-options", fix: "Send it" },
    { checkId: "security-headers", severity: "warning", title: "Missing Referrer-Policy", location: "referrer-policy", fix: "Send it" },
    { checkId: "seo-basics", severity: "info", title: "No robots.txt", location: "https://app-git-feat.vercel.app/", fix: "Add one" },
    { checkId: "agent-discovery", severity: "info", title: "No llms.txt", location: "https://app-git-feat.vercel.app/llms.txt", fix: "Add one" },
  ],
  progress: [],
};

// ---------- in-memory GitHub ----------
type Commit = { sha: string; tree: string; parents: string[]; message: string };
const blobs = new Map<string, Record<string, string>>(); // tree sha → files
const commits = new Map<string, Commit>();
const refs = new Map<string, string>(); // branch → sha
type Pull = { number: number; state: string; merged_at: string | null; head: string; base: string; title: string; body: string; html_url: string };
const pulls: Pull[] = [];
const comments: { id: number; body: string }[] = [];
const writes: string[] = [];
let prHeadRepo = "octo/app";
let refusePulls = false;

const sha = (s: string) => createHash("sha1").update(s).digest("hex");
function putTree(files: Record<string, string>): string {
  const t = sha(JSON.stringify(Object.entries(files).sort()));
  blobs.set(t, files);
  return t;
}
function reset() {
  blobs.clear(); commits.clear(); refs.clear(); pulls.length = 0; comments.length = 0; writes.length = 0;
  prHeadRepo = "octo/app";
  refusePulls = false;
  const files = {
    "package.json": JSON.stringify({ name: "app", dependencies: { next: "^16.1.0" } }),
    "tsconfig.json": "{}",
    "next.config.ts": "export default {};",
    "vercel.json": JSON.stringify({ crons: [{ path: "/api/cron", schedule: "0 6 * * *" }] }, null, 2) + "\n",
    "app/layout.tsx": "x",
    "app/page.tsx": "x",
    "app/pricing/page.tsx": "x",
  };
  const tree = putTree(files);
  const c: Commit = { sha: "deadbeef", tree, parents: [], message: "feat" };
  commits.set(c.sha, c);
  refs.set("feat", c.sha);
  refs.set("main", c.sha);
}

const readBody = (req: IncomingMessage) =>
  new Promise<string>((r) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => r(b)); });
const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

const server = createServer(async (req, res) => {
  const raw = await readBody(req);
  const body = raw ? JSON.parse(raw) : {};
  const u = new URL(req.url ?? "", "http://x");
  const path = u.pathname;
  const m = req.method ?? "GET";
  if (m !== "GET") writes.push(`${m} ${path}`);

  if (path.startsWith("/oidc")) return json(res, 200, { value: "a.b.c" });
  if (path === "/api/ci/scan") return json(res, 200, { id: "s1", statusUrl: "/api/scan/s1", resultUrl: "/api/report/s1?format=json", reportUrl: "/r/s1" });
  if (path === "/api/scan/s1") return json(res, 200, { status: "done" });
  if (path === "/api/report/s1" && u.searchParams.get("format") === "json") return json(res, 200, result);
  if (path === "/api/report/s1" && u.searchParams.get("format") === "fixes") {
    return json(res, 200, { fixes: result.findings.filter((f) => f.severity === "blocker").map((f) => ({ ...f, prompt: `Fix ${f.title}\n\`\`\`evil\nstep two` })) });
  }
  if (path === "/site") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<title>Acme App</title><meta name=\"description\" content=\"Invoices fast.\">"); }

  // GitHub
  if (path === "/repos/octo/app" && m === "GET") return json(res, 200, { default_branch: "main", homepage: "https://acme.dev" });
  if (path === "/repos/octo/app/commits/deadbeef/pulls") return json(res, 200, [{ number: 12, state: "open", head: { sha: "deadbeef" } }]);
  if (path === "/repos/octo/app/pulls/12") return json(res, 200, { number: 12, state: "open", head: { ref: "feat", sha: refs.get("feat"), repo: { full_name: prHeadRepo } } });
  let mm = /^\/repos\/octo\/app\/git\/commits\/(\w+)$/.exec(path);
  if (mm && m === "GET") {
    const c = commits.get(mm[1]);
    return c ? json(res, 200, { sha: c.sha, message: c.message, tree: { sha: c.tree }, parents: c.parents.map((p) => ({ sha: p })) }) : json(res, 404, { message: "Not Found" });
  }
  mm = /^\/repos\/octo\/app\/git\/trees\/(\w+)$/.exec(path);
  if (mm && m === "GET") {
    const files = blobs.get(mm[1]) ?? {};
    return json(res, 200, { tree: Object.keys(files).map((p) => ({ path: p, type: "blob" })), truncated: false });
  }
  mm = /^\/repos\/octo\/app\/contents\/(.+)$/.exec(path);
  if (mm && m === "GET") {
    const c = commits.get(u.searchParams.get("ref") ?? "");
    const content = c ? blobs.get(c.tree)?.[decodeURIComponent(mm[1])] : undefined;
    return content === undefined ? json(res, 404, { message: "Not Found" }) : json(res, 200, { encoding: "base64", content: Buffer.from(content).toString("base64") });
  }
  mm = /^\/repos\/octo\/app\/git\/ref\/heads\/(.+)$/.exec(path);
  if (mm && m === "GET") {
    const s = refs.get(decodeURIComponent(mm[1]));
    return s ? json(res, 200, { object: { sha: s } }) : json(res, 404, { message: "Not Found" });
  }
  if (path === "/repos/octo/app/git/trees" && m === "POST") {
    const files = { ...(blobs.get(body.base_tree) ?? {}) };
    for (const e of body.tree) files[e.path] = e.content;
    return json(res, 201, { sha: putTree(files) });
  }
  if (path === "/repos/octo/app/git/commits" && m === "POST") {
    const c: Commit = { sha: sha(body.message + body.tree + body.parents.join()), tree: body.tree, parents: body.parents, message: body.message };
    commits.set(c.sha, c);
    return json(res, 201, { sha: c.sha });
  }
  if (path === "/repos/octo/app/git/refs" && m === "POST") {
    refs.set(body.ref.replace("refs/heads/", ""), body.sha);
    return json(res, 201, {});
  }
  mm = /^\/repos\/octo\/app\/git\/refs\/heads\/(.+)$/.exec(path);
  if (mm && m === "PATCH") {
    refs.set(decodeURIComponent(mm[1]), body.sha);
    return json(res, 200, {});
  }
  if (path === "/repos/octo/app/pulls" && m === "GET") {
    const head = (u.searchParams.get("head") ?? "").replace("octo:", "");
    const state = u.searchParams.get("state");
    return json(res, 200, pulls.filter((p) => p.head === head && p.state === state));
  }
  if (path === "/repos/octo/app/pulls" && m === "POST") {
    if (refusePulls) return json(res, 403, { message: "GitHub Actions is not permitted to create or approve pull requests." });
    const p: Pull = { number: 40 + pulls.length, state: "open", merged_at: null, head: body.head, base: body.base, title: body.title, body: body.body, html_url: `https://github.com/octo/app/pull/${40 + pulls.length}` };
    pulls.push(p);
    return json(res, 201, p);
  }
  mm = /^\/repos\/octo\/app\/pulls\/(\d+)$/.exec(path);
  if (mm && m === "PATCH") {
    const p = pulls.find((x) => x.number === Number(mm![1]));
    if (p) Object.assign(p, body);
    return json(res, 200, p ?? {});
  }
  if (path.startsWith("/repos/octo/app/issues/12/comments") && m === "GET") return json(res, 200, comments);
  if (path === "/repos/octo/app/issues/12/comments" && m === "POST") {
    comments.push({ id: 100 + comments.length, body: body.body });
    return json(res, 201, {});
  }
  mm = /^\/repos\/octo\/app\/issues\/comments\/(\d+)$/.exec(path);
  if (mm && m === "PATCH") {
    const c = comments.find((x) => x.id === Number(mm![1]));
    if (c) c.body = body.body;
    return json(res, 200, {});
  }
  json(res, 404, { message: `no stub for ${m} ${path}` });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const addr = server.address();
if (!addr || typeof addr === "string") throw new Error("no port");
const base = `http://127.0.0.1:${addr.port}`;

async function runAction(inputs: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pl-fixpr-"));
  const eventPath = join(dir, "event.json");
  const outPath = join(dir, "output");
  await fs.writeFile(eventPath, JSON.stringify({ deployment: { sha: "deadbeef" }, deployment_status: { state: "success", environment_url: `${base}/site` } }));
  await fs.writeFile(outPath, "");
  const all = { "prelaunch-url": base, "github-token": "gh-token", "fail-on": "never", "fix-pr": "true", ...inputs };
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "test",
    PATH: process.env.PATH ?? "",
    GITHUB_EVENT_NAME: "deployment_status",
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_OUTPUT: outPath,
    GITHUB_REPOSITORY: "octo/app",
    GITHUB_SHA: "deadbeef",
    GITHUB_API_URL: base,
    PRELAUNCH_ACTION_POLL_MS: "20",
    ACTIONS_ID_TOKEN_REQUEST_URL: `${base}/oidc`,
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "t",
  };
  for (const [k, v] of Object.entries(all)) env[`INPUT_${k.toUpperCase()}`] = v;
  const child = spawn(process.execPath, [join(actionDir, "index.mjs")], { env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  child.stdout.on("data", (d: Buffer) => (stdout += d));
  child.stderr.on("data", (d: Buffer) => (stdout += d));
  const code = await new Promise<number>((r) => child.on("close", (c: number | null) => r(c ?? -1)));
  return { code, stdout, outputs: await fs.readFile(outPath, "utf8") };
}

const fixFiles = () => blobs.get(commits.get(refs.get("prelaunch/fixes-feat") ?? "")?.tree ?? "") ?? {};

try {
  // 1. First run opens the fix PR into the PR's branch.
  reset();
  const r1 = await runAction();
  const head = commits.get(refs.get("prelaunch/fixes-feat") ?? "");
  check("run 1: exit 0", r1.code === 0, r1.stdout);
  check("run 1: branch created on top of the PR's head", !!head && head.parents[0] === "deadbeef" && head.message.includes("Prelaunch-Fix-PR: true"), r1.stdout);
  const files = fixFiles();
  const vj = JSON.parse(files["vercel.json"] ?? "{}");
  check("run 1: vercel.json merged (crons kept, two headers added, no CSP)",
    vj.crons?.length === 1 && vj.headers?.[0]?.headers?.map((h: { key: string }) => h.key).join() === "X-Frame-Options,Referrer-Policy", files["vercel.json"]);
  check("run 1: app/robots.ts and public/llms.txt", !!files["app/robots.ts"] && files["public/llms.txt"]?.startsWith("# Acme App\n\n> Invoices fast.") && files["public/llms.txt"].includes("(https://acme.dev/pricing)"), files["public/llms.txt"]);
  check("run 1: original files untouched", files["next.config.ts"] === "export default {};" && files["app/page.tsx"] === "x");
  check("run 1: one PR into feat", pulls.length === 1 && pulls[0].base === "feat" && pulls[0].head === "prelaunch/fixes-feat" && pulls[0].title === "Prelaunch: fix 4 launch findings", JSON.stringify(pulls));
  check("run 1: PR body lists each change", pulls[0].body.includes("**Security headers** in `vercel.json`") && pulls[0].body.includes("**robots.txt** in `app/robots.ts`") && pulls[0].body.includes("**llms.txt** in `public/llms.txt`"), pulls[0].body);
  check("run 1: fix-pr-url output", r1.outputs.includes("fix-pr-url=https://github.com/octo/app/pull/40"), r1.outputs);
  check("run 1: comment links the fix PR", comments.length === 1 && comments[0].body.includes("opened [#40](https://github.com/octo/app/pull/40) with fixes for 4 findings"), comments[0]?.body);
  check("run 1: comment has the blocker's fix prompt, fence-safe", comments[0].body.includes("<details><summary>Fix prompt for Claude Code</summary>") && comments[0].body.includes("  Fix /.env is publicly") && (comments[0].body.match(/```/g) ?? []).length === 2, comments[0]?.body);

  // 2. Same findings again: nothing pushed, same PR.
  const before = refs.get("prelaunch/fixes-feat");
  writes.length = 0;
  const r2 = await runAction();
  check("run 2: nothing pushed", refs.get("prelaunch/fixes-feat") === before && !writes.some((w) => /git\/(commits|refs)/.test(w)), writes.join(", "));
  check("run 2: still one PR, reported unchanged", pulls.length === 1 && /fix PR #40: unchanged/.test(r2.stdout), r2.stdout);

  // 3. A fix PR closed without merging is not reopened.
  pulls[0].state = "closed";
  const r3 = await runAction();
  check("run 3: closed fix PR not reopened", pulls.length === 1 && /closed without merging/.test(r3.stdout), r3.stdout);

  // 4. Someone else's commits on the branch: left alone.
  reset();
  const theirs: Commit = { sha: "c0ffee", tree: commits.get("deadbeef")!.tree, parents: ["deadbeef"], message: "my own work" };
  commits.set(theirs.sha, theirs);
  refs.set("prelaunch/fixes-feat", theirs.sha);
  const r4 = await runAction();
  check("run 4: foreign branch left alone", refs.get("prelaunch/fixes-feat") === "c0ffee" && pulls.length === 0 && /aren't Prelaunch's/.test(r4.stdout), r4.stdout);

  // 5. Fork PRs are skipped.
  reset();
  prHeadRepo = "someone/fork";
  const r5 = await runAction();
  check("run 5: fork PR skipped", pulls.length === 0 && /fork/.test(r5.stdout) && r5.code === 0, r5.stdout);

  // 6. GitHub refuses PR creation: a warning, never a failure.
  reset();
  refusePulls = true;
  const r6 = await runAction();
  check("run 6: refusal explained as a warning", r6.code === 0 && /::warning::could not open the fix pull request: GitHub Actions may not open pull requests/.test(r6.stdout), r6.stdout);

  // 7. fix-pr off: no git writes, comment still posted.
  reset();
  const r7 = await runAction({ "fix-pr": "false" });
  check("run 7: fix-pr off writes no git data", r7.code === 0 && !writes.some((w) => /git\/|\/pulls/.test(w)) && comments.length === 1, writes.join(", "));
  check("run 7: comment without a fix PR line", !comments[0].body.includes("🛠️"));
} finally {
  server.close();
}

console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
