// "Fix it for me": opens (or updates) one pull request with fixes for the
// config findings of a scan, through GitHub's REST API only (no checkout
// needed). The files come from planConfigFixes in fixes.mjs.
//
// - Base: the pull request's branch when the scan was for a PR (so the fix
//   lands in that PR), otherwise the default branch. Fork PRs are skipped:
//   the token can't push to them.
// - Branch: prelaunch/fixes-<base>. Prelaunch only ever moves a branch whose
//   head commit carries its trailer, and never runs on its own branches.
// - One commit on top of the base, force-moved on later runs; nothing is
//   pushed when the files are already the same.
import {
  cleanText,
  filesToRead,
  findAppRoot,
  FIX_BRANCH_PREFIX,
  FIX_COMMIT_TRAILER,
  FIX_PR_MARKER,
  fixBranchName,
  planConfigFixes,
  renderFixCommitMessage,
  renderFixPrBody,
  renderFixPrTitle,
  siteInfoFromHtml,
  autoFixKind,
} from "./fixes.mjs";

export function ghRaw(token) {
  const api = (process.env.GITHUB_API_URL || "https://api.github.com").replace(/\/$/, "");
  return async (method, path, body) => {
    const res = await fetch(`${api}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text().catch(() => "");
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, ok: res.ok, json, text };
  };
}

class FixPrError extends Error {}

async function must(req, method, path, body) {
  const r = await req(method, path, body);
  if (!r.ok) {
    const detail = cleanText(r.json?.message ?? r.text, 200);
    if (r.status === 403 && /not permitted to create or approve pull requests/i.test(detail)) {
      throw new FixPrError(
        'GitHub Actions may not open pull requests in this repository. Turn on "Allow GitHub Actions to create and approve pull requests" in Settings > Actions > General',
      );
    }
    if (r.status === 403 || r.status === 404) {
      throw new FixPrError(`GitHub refused ${method} ${path.split("?")[0]} (HTTP ${r.status}: ${detail}); give the job "contents: write" and "pull-requests: write"`);
    }
    throw new FixPrError(`GitHub API ${method} ${path.split("?")[0]}: HTTP ${r.status} ${detail}`);
  }
  return r.json;
}

const enc = (s) => s.split("/").map(encodeURIComponent).join("/");

async function fetchSiteInfo(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { "User-Agent": "PrelaunchAction/1.0 (+https://prelaunch-check.vercel.app)" } });
    if (!res.ok) return { title: "", description: "" };
    return siteInfoFromHtml((await res.text()).slice(0, 300_000));
  } catch {
    return { title: "", description: "" };
  }
}

/**
 * Returns { status: "opened" | "updated" | "unchanged" | "none" | "skipped", number?, url?, plan?, reason? }.
 * Throws FixPrError with a readable message when GitHub refuses.
 */
export async function openFixPr({ req, repo, pr, result, targetUrl, reportUrl, root: rootInput }) {
  const fixable = (result.findings ?? []).filter((f) => autoFixKind(f));
  if (!fixable.length) return { status: "none", reason: "no config findings Prelaunch can fix" };

  const repoInfo = await must(req, "GET", `/repos/${repo}`);
  let baseRef;
  let baseSha;
  if (pr) {
    const p = await must(req, "GET", `/repos/${repo}/pulls/${pr}`);
    if (p.state !== "open") return { status: "skipped", reason: `pull request #${pr} isn't open` };
    if (p.head?.repo?.full_name !== repo) return { status: "skipped", reason: "the pull request comes from a fork, which this token can't push to" };
    baseRef = p.head.ref;
    baseSha = p.head.sha;
  } else {
    baseRef = repoInfo.default_branch;
    const ref = await must(req, "GET", `/repos/${repo}/git/ref/heads/${enc(baseRef)}`);
    baseSha = ref.object.sha;
  }
  if (String(baseRef).startsWith(FIX_BRANCH_PREFIX)) return { status: "skipped", reason: "this is Prelaunch's own fix branch" };

  const baseCommit = await must(req, "GET", `/repos/${repo}/git/commits/${baseSha}`);
  const treeRes = await must(req, "GET", `/repos/${repo}/git/trees/${baseCommit.tree.sha}?recursive=1`);
  const tree = (treeRes.tree ?? []).filter((e) => e.type === "blob").map((e) => e.path);
  const root = findAppRoot(tree, rootInput);

  const files = {};
  if (root !== null) {
    for (const path of filesToRead(tree, root)) {
      const r = await req("GET", `/repos/${repo}/contents/${enc(path)}?ref=${encodeURIComponent(baseSha)}`);
      if (r.ok && r.json?.encoding === "base64" && typeof r.json.content === "string") {
        files[root ? path.slice(root.length + 1) : path] = Buffer.from(r.json.content, "base64").toString("utf8");
      }
    }
  }
  const needsSite = fixable.some((f) => ["llms", "og-image"].includes(autoFixKind(f)));
  const site = needsSite ? await fetchSiteInfo(targetUrl) : {};
  const homepage = /^https:\/\/[^\s]+$/.test(repoInfo.homepage ?? "") ? repoInfo.homepage : undefined;
  const plan = planConfigFixes({
    findings: result.findings,
    tree,
    files,
    root,
    site: { ...site, homepage, host: result.stack?.host },
  });
  if (!plan.changes.length) return { status: "none", plan, reason: "nothing Prelaunch could change safely" };

  const branch = fixBranchName(baseRef);
  const existing = await req("GET", `/repos/${repo}/git/ref/heads/${enc(branch)}`);
  let existingCommit = null;
  if (existing.ok) {
    existingCommit = await must(req, "GET", `/repos/${repo}/git/commits/${existing.json.object.sha}`);
    if (!String(existingCommit.message ?? "").includes(FIX_COMMIT_TRAILER)) {
      return { status: "skipped", plan, reason: `the branch ${branch} already exists and has commits that aren't Prelaunch's` };
    }
  } else if (existing.status !== 404) {
    await must(req, "GET", `/repos/${repo}/git/ref/heads/${enc(branch)}`);
  }

  const owner = repo.split("/")[0];
  const head = encodeURIComponent(`${owner}:${branch}`);
  const open = await must(req, "GET", `/repos/${repo}/pulls?state=open&head=${head}`);
  const current = (open ?? [])[0];
  if (!current) {
    // A fix PR the person closed without merging stays closed.
    const closed = await must(req, "GET", `/repos/${repo}/pulls?state=closed&head=${head}`);
    const declined = (closed ?? []).find((p) => !p.merged_at);
    if (declined) {
      return {
        status: "skipped",
        plan,
        reason: `pull request #${declined.number} with these fixes was closed without merging, so Prelaunch won't open another; delete the branch ${branch} to get a new one`,
      };
    }
  }

  const newTree = await must(req, "POST", `/repos/${repo}/git/trees`, {
    base_tree: baseCommit.tree.sha,
    tree: plan.changes.map((c) => ({ path: c.path, mode: "100644", type: "blob", content: c.content })),
  });
  const upToDate = !!existingCommit && existingCommit.tree?.sha === newTree.sha && existingCommit.parents?.[0]?.sha === baseSha;
  if (!upToDate) {
    const commit = await must(req, "POST", `/repos/${repo}/git/commits`, {
      message: renderFixCommitMessage(plan),
      tree: newTree.sha,
      parents: [baseSha],
    });
    if (existing.ok) await must(req, "PATCH", `/repos/${repo}/git/refs/heads/${enc(branch)}`, { sha: commit.sha, force: true });
    else await must(req, "POST", `/repos/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: commit.sha });
  }

  const title = renderFixPrTitle(plan);
  const body = renderFixPrBody(plan, { reportUrl, baseRef, scannedUrl: targetUrl });
  if (current) {
    if ((current.body !== body || current.title !== title) && String(current.body ?? "").startsWith(FIX_PR_MARKER)) {
      await must(req, "PATCH", `/repos/${repo}/pulls/${current.number}`, { title, body });
    }
    return { status: upToDate ? "unchanged" : "updated", number: current.number, url: current.html_url, plan, branch };
  }
  const created = await must(req, "POST", `/repos/${repo}/pulls`, {
    title,
    head: branch,
    base: baseRef,
    body,
    maintainer_can_modify: true,
  });
  return { status: "opened", number: created.number, url: created.html_url, plan, branch };
}

export { FixPrError };
