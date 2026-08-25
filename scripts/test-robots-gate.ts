// The robots gate is a compliance boundary, so it gets fixtures.
//
// The ULII rules below are the real ones as published — if this test ever goes
// green on a ULII judgment URL, MootLM has started doing something its terms
// forbid.
//
// Run: npx tsx scripts/test-robots-gate.ts

import { isAllowed, __setRulesForTesting, __clearRobotsCache } from "../lib/kb/robots";
import { takeToken, __resetRateLimits } from "../lib/kb/rate-limit";

const ULII_MEDIA = `
User-agent: *
Content-Signal: ai-train=no, search=yes, ai-input=no
Disallow: /media/gazette/
Disallow: /media/judgment/
Disallow: /private-media/
Disallow: /files/

User-agent: ChatGPT-User
Disallow: /
`;

const ULII_MAIN = `
User-agent: *
Content-Signal: ai-train=no, search=yes, ai-input=no
Crawl-delay: 5
Disallow: /api/
Disallow: /search/
Disallow: /akn/ug/judgment/

User-agent: anthropic-ai
Disallow: /

User-agent: ClaudeBot
Disallow: /
`;

const OPEN_SITE = `
User-agent: *
Disallow: /admin/
Allow: /
`;

const NAME_BLOCKED = `
User-agent: *
Allow: /

User-agent: anthropic-ai
Disallow: /
`;

type Case = { name: string; origin: string; rules: string; url: string; want: boolean };

const CASES: Case[] = [
  {
    name: "ULII judgment media (the case that must never pass)",
    origin: "https://media.ulii.org",
    rules: ULII_MEDIA,
    url: "https://media.ulii.org/media/judgment/12345/source.pdf",
    want: false,
  },
  {
    name: "ULII /files/ (also disallowed)",
    origin: "https://media.ulii.org",
    rules: ULII_MEDIA,
    url: "https://media.ulii.org/files/legislation/akn-ug-act-1998-16.pdf",
    want: false,
  },
  {
    name: "ULII legislation media — permitted by path, blocked by ai-input",
    origin: "https://media.ulii.org",
    rules: ULII_MEDIA,
    url: "https://media.ulii.org/media/legislation/111703/source_file/x.pdf",
    want: false,
  },
  {
    name: "ULII main site judgment page",
    origin: "https://ulii.org",
    rules: ULII_MAIN,
    url: "https://ulii.org/akn/ug/judgment/ugsc/2019/7/eng@2019-01-01",
    want: false,
  },
  {
    name: "ULII search endpoint",
    origin: "https://ulii.org",
    rules: ULII_MAIN,
    url: "https://ulii.org/search/?q=namukasa",
    want: false,
  },
  {
    name: "site that name-blocks anthropic-ai",
    origin: "https://blocked.example",
    rules: NAME_BLOCKED,
    url: "https://blocked.example/cases/1",
    want: false,
  },
  {
    name: "open site, permitted path",
    origin: "https://open.example",
    rules: OPEN_SITE,
    url: "https://open.example/cases/fisher-v-bell",
    want: true,
  },
  {
    name: "open site, disallowed path",
    origin: "https://open.example",
    rules: OPEN_SITE,
    url: "https://open.example/admin/users",
    want: false,
  },
];

async function main() {
let failed = 0;

console.log("Robots gate");
for (const c of CASES) {
  __clearRobotsCache();
  __setRulesForTesting(c.origin, c.rules);
  const verdict = await isAllowed(c.url);
  const ok = verdict.allowed === c.want;
  if (!ok) failed++;
  console.log(
    `  ${ok ? "ok  " : "FAIL"} ${c.name.padEnd(52)} ${
      verdict.allowed ? "ALLOWED" : "blocked"
    } — ${verdict.reason}`
  );
}

console.log("\nUnreachable robots.txt defaults to blocked");
{
  __clearRobotsCache();
  const verdict = await isAllowed("https://definitely-not-a-real-host-mootlm.invalid/x");
  const ok = !verdict.allowed;
  if (!ok) failed++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${verdict.reason}`);
}

console.log("\nNon-https refused");
{
  const verdict = await isAllowed("http://open.example/cases/1");
  const ok = !verdict.allowed;
  if (!ok) failed++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${verdict.reason}`);
}

console.log("\nRate limit: 5 rapid calls → 1 permitted");
{
  __resetRateLimits();
  const results = Array.from({ length: 5 }, () => takeToken("https://open.example"));
  const permitted = results.filter((r) => r.ok).length;
  const ok = permitted === 1;
  if (!ok) failed++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${permitted} of 5 permitted`);
}

console.log(failed === 0 ? "\nall robots-gate checks pass" : `\n${failed} FAILED`);
process.exit(failed ? 1 : 0);
}

main();
