/** Plain-language copy shown in the UI: what each check looks for and why it matters. */

export interface CheckMeta {
  /** What we look for */
  looksFor: string;
  /** Why a failure matters */
  why: string;
  /**
   * For owner-only checks (issue #63): how to check it by hand when a
   * public scan skipped it, and a page with more detail.
   */
  selfCheck?: { steps: string; link?: string };
}

export const CHECK_META: Record<string, CheckMeta> = {
  "client-bundle-secrets": {
    looksFor: "Downloads your JavaScript bundles and hunts for API keys, tokens and passwords that anyone can read.",
    why: "Anything in client JS is public. A leaked secret key lets attackers run up your bills or read your data.",
    selfCheck: {
      steps:
        "Run `next build`, then search .next/static for key prefixes such as sk_live_, sk-, AKIA, ghp_ and service_role. Only variables named NEXT_PUBLIC_ reach the browser, so make sure no secret has that prefix.",
      link: "https://nextjs.org/docs/app/guides/environment-variables#bundling-environment-variables-for-the-browser",
    },
  },
  "exposed-env": {
    looksFor: "Requests common paths like /.env and /.git/config to see if config files are publicly reachable.",
    why: "An exposed .env file hands over every credential your app uses.",
  },
  "sourcemap-leak": {
    looksFor: "Checks whether source maps are published next to your bundles.",
    why: "Source maps reveal your original source code, comments and internal routes.",
  },
  "supabase-anon-exposed": {
    looksFor: "Finds Supabase keys in the page and checks they are the safe 'anon' kind, not 'service-role'.",
    why: "A service-role key bypasses all row-level security and exposes the whole database.",
    selfCheck: {
      steps:
        "Search your page source and JavaScript files for Supabase keys. A key starting with sb_secret_ must never appear; a legacy key starting with eyJ must decode (in any JWT decoder) to role anon, never service_role. Then confirm row-level security is on for every table in the Supabase dashboard.",
      link: "https://supabase.com/docs/guides/api/api-keys",
    },
  },
  "supabase-data-exposure": {
    looksFor: "For a site you've verified you own: uses the public Supabase key in your page to try a one-row read on each table your code uses and to list each storage bucket, then names what anyone can read. Only row counts and column names are kept, never the data.",
    why: "Your public key is in every visitor's browser. Any table or bucket it can read without row-level security is open to the whole internet.",
    selfCheck: {
      steps:
        "In the Supabase dashboard, open Advisors, then Security Advisor, and fix every \"RLS disabled\" or \"policy\" warning. Then, signed out, run `curl \"https://<your-ref>.supabase.co/rest/v1/<table>?select=*&limit=1\" -H \"apikey: <your publishable key>\"` for each table: a private table should answer [] or 401, not a row.",
      link: "https://supabase.com/docs/guides/database/database-advisors",
    },
  },
  "unprotected-api": {
    looksFor: "Calls common API paths without credentials to see which ones answer with data.",
    why: "Open API routes let strangers read or change data without logging in.",
    selfCheck: {
      steps:
        "In a private browser window, signed out, open each route under /api that returns user or account data. Every one should answer 401 or 403, not data.",
      link: "https://nextjs.org/docs/app/guides/authentication",
    },
  },
  "preview-protection": {
    looksFor: "Checks whether this deployment looks like an unprotected Vercel preview.",
    why: "Unprotected previews leak unreleased work and are indexed by search engines.",
    selfCheck: {
      steps:
        "In your Vercel project, open Settings, then Deployment Protection, and check that Vercel Authentication covers preview deployments. Then open a preview URL in a private window: it should ask you to log in.",
      link: "https://vercel.com/docs/deployment-protection",
    },
  },
  "security-headers": {
    looksFor: "Reads response headers: CSP, HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy and HTTPS redirect.",
    why: "These headers block clickjacking, script injection and downgrade attacks with almost no effort.",
  },
  "seo-basics": {
    looksFor: "Looks for title, meta description, Open Graph tags, robots.txt, sitemap.xml and favicon.",
    why: "Without them your launch link previews badly and search engines index you poorly.",
  },
  "agent-access": {
    looksFor: "Checks that AI agents can read your home page: no bot challenge, real text without JavaScript, and robots.txt that lets ChatGPT-User, Claude-User, Perplexity-User and AI search crawlers in.",
    why: "When someone asks an AI assistant about your product, the assistant reads your site for them. If it's turned away, it answers from somewhere else.",
  },
  "agent-discovery": {
    looksFor: "Looks for llms.txt, llms-full.txt, a Markdown version of your pages, structured data, and an MCP server card if you mention MCP.",
    why: "These tell AI agents where your content is and let them read it cheaply, so answers about you are accurate and link back.",
  },
  "commercial-pricing": {
    looksFor: "Looks for a pricing page linked from your home page (or at /pricing) and checks that it shows a price or a free tier.",
    why: "Visitors who can't find a price usually leave rather than ask, and launch traffic is the most expensive kind to lose.",
  },
  "commercial-checkout": {
    looksFor: "Looks for a signup, trial or buy link on your home and pricing pages, and spots hosted checkouts such as Stripe, Paddle and Lemon Squeezy. It never clicks Buy.",
    why: "Launch visitors who like what they see need one obvious next step.",
  },
  "commercial-legal": {
    looksFor: "Finds your terms, privacy and refund pages and checks that they load and aren't unfilled templates.",
    why: "Payment providers, app stores and privacy law all expect these before you take money or collect emails.",
  },
  "commercial-contact": {
    looksFor: "Looks for a support email or a contact page linked from your home page.",
    why: "A customer with a billing problem and no way to reach you files a chargeback instead.",
  },
  "commercial-email-dns": {
    looksFor: "Looks up your domain's MX, SPF and DMARC records.",
    why: "Without them, receipts, password resets and replies from your domain land in spam or bounce.",
  },
  "commercial-analytics": {
    looksFor: "Looks for an analytics script in your page and its first few JavaScript bundles.",
    why: "Without analytics you can't tell where launch visitors came from or where they dropped off.",
  },
  "commercial-consent": {
    looksFor: "When your page loads trackers that set cookies (Google Analytics, Meta Pixel and similar), looks for a cookie consent tool.",
    why: "EU and UK visitors must agree before tracking cookies are set.",
  },
  "custom-404": {
    looksFor: "Requests a page that cannot exist and checks that you return a real, branded 404.",
    why: "Soft-404s hurt SEO and a default error page looks unfinished.",
  },
  "error-verbosity": {
    looksFor: "Sends a malformed request and checks the error does not leak stack traces or file paths.",
    why: "Verbose errors show attackers your framework, file layout and sometimes database details.",
  },
  "sim-load": {
    looksFor: "Opens your site in a real Chrome browser and watches for console errors, crashes, failed requests and blank screens.",
    why: "These are the things your visitors hit first, and they never show up in a header scan.",
  },
  "sim-mobile": {
    looksFor: "Renders your page as a phone and a tablet, then checks for sideways scrolling, missing viewport tag, tiny text and tiny tap targets.",
    why: "More than half of visitors are on mobile; a broken layout loses them immediately.",
  },
  "sim-a11y": {
    looksFor: "Inspects the live DOM for images without alt text, unlabeled inputs and buttons, missing page language and heading structure.",
    why: "Accessibility gaps exclude users, invite legal risk, and usually signal sloppy markup.",
  },
  "sim-perf": {
    looksFor: "Measures real load time, largest contentful paint, layout shift, request count and total download size.",
    why: "Slow, janky pages lose visitors and rank lower in search.",
  },
  "sim-links": {
    looksFor: "Follows a sample of the links on your page and reports any that are broken or redirect forever.",
    why: "Dead links on launch day look careless and break user journeys.",
  },
  "sim-journeys": {
    looksFor: "Generates user journeys from your page: visits key pages, fills forms with test data (never submits) and, in owner mode, clicks safe buttons.",
    why: "Catches pages that crash or forms that accept anything, the way real users will find them.",
  },
  "surge-forecast": {
    looksFor: "Fetches your home page and up to five linked pages twice, a few seconds apart, to see which come from the CDN cache, weighs a real page view, and projects launch traffic against your Vercel plan: Hobby's limits, or Pro's extra cost.",
    why: "A launch spike can use up a free plan's monthly limits in a day, or turn uncached pages into a surprise bill.",
  },
};

export function metaFor(id: string): CheckMeta {
  return (
    CHECK_META[id] ?? {
      looksFor: "Runs an automated check against your site.",
      why: "Reported issues can affect security, quality or reach.",
    }
  );
}
