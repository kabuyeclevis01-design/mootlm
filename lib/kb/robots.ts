// robots.txt enforcement for on-demand case lookups.
//
// This is the module that keeps MootLM on the right side of ULII's terms, so
// it is written to be checked rather than trusted. ULII disallows
// /media/judgment/ and /files/, name-blocks AI user agents, and signals
// ai-input=no; their terms prohibit bulk downloading while inviting an email
// for bulk access. So: at most one fetch, only for a case a specific student
// named, only where the origin permits it, and never into the shipped corpus.
//
// A disallowed path is not a failure — it is the expected answer for ULII
// judgments, and the caller falls through to deep-linking the student there
// instead. Linking out is the product promise; fetching is the exception.

export const USER_AGENT =
  "MootLM/0.1 (educational moot-court trainer; single user-initiated lookups)";

type Rules = {
  /** Longest-match wins, per the robots.txt spec. */
  allow: string[];
  disallow: string[];
  /** Content-Signal ai-input=no — an explicit "don't use this to answer". */
  aiInputDenied: boolean;
  fetchedAt: number;
};

const CACHE_MS = 24 * 60 * 60 * 1000;
const cache = new Map<string, Rules>();

/** Our UA plus the generic AI-agent names operators use to name-block us. */
const OUR_AGENT_NAMES = ["mootlm", "anthropic-ai", "claudebot", "claude-web", "*"];

function parseRobots(body: string): Rules {
  const lines = body.split(/\r?\n/);
  // Group directives by the user-agent block they belong to.
  const groups: { agents: string[]; allow: string[]; disallow: string[] }[] = [];
  let current: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  let aiInputDenied = false;

  for (const raw of lines) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const [rawKey, ...rest] = line.split(":");
    const key = rawKey.trim().toLowerCase();
    const value = rest.join(":").trim();

    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], allow: [], disallow: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (key === "content-signal") {
      if (/ai-input\s*=\s*no/i.test(value)) aiInputDenied = true;
      continue;
    }
    if (!current) continue;
    if (key === "disallow") current.disallow.push(value);
    else if (key === "allow") current.allow.push(value);
  }

  // Per the spec, the most specific matching group wins and the others are
  // ignored — so a permissive "User-agent: *" must NOT cancel an explicit
  // "User-agent: anthropic-ai / Disallow: /" elsewhere in the file. Named
  // groups therefore take precedence over the wildcard entirely.
  //
  // Where several named groups could describe us, their rules are unioned:
  // we cannot know which name an operator believes they are blocking, so
  // being blocked under any of them counts as blocked.
  const named = groups.filter((g) =>
    g.agents.some((a) => a !== "*" && OUR_AGENT_NAMES.includes(a))
  );
  const applicable = named.length > 0 ? named : groups.filter((g) => g.agents.includes("*"));
  return {
    allow: applicable.flatMap((g) => g.allow),
    disallow: applicable.flatMap((g) => g.disallow),
    aiInputDenied,
    fetchedAt: Date.now(),
  };
}

/** robots.txt path matching: prefix match with * and $ wildcards. */
function pathMatches(pattern: string, pathname: string): boolean {
  if (pattern === "") return false; // "Disallow:" with no value allows everything
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const rx = new RegExp(
    "^" +
      body
        .split("*")
        .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*") +
      (anchored ? "$" : "")
  );
  return rx.test(pathname);
}

async function rulesFor(origin: string): Promise<Rules | null> {
  const cached = cache.get(origin);
  if (cached && Date.now() - cached.fetchedAt < CACHE_MS) return cached;
  try {
    const res = await fetch(`${origin}/robots.txt`, {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(6000),
    });
    // No robots.txt (404) means no restrictions. A 5xx is ambiguous, and the
    // conservative reading of an ambiguous answer is "don't".
    if (res.status === 404) {
      const empty: Rules = { allow: [], disallow: [], aiInputDenied: false, fetchedAt: Date.now() };
      cache.set(origin, empty);
      return empty;
    }
    if (!res.ok) return null;
    const rules = parseRobots(await res.text());
    cache.set(origin, rules);
    return rules;
  } catch {
    return null; // unreachable — treat as disallowed
  }
}

export type RobotsVerdict = {
  allowed: boolean;
  reason: string;
};

/**
 * May we fetch this URL?
 *
 * Defaults to NO on every uncertainty — unreachable robots.txt, a 5xx, a parse
 * failure. The cost of a wrong "no" is a deep link the student follows
 * themselves; the cost of a wrong "yes" is breaching an operator's stated
 * terms.
 */
export async function isAllowed(url: string): Promise<RobotsVerdict> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { allowed: false, reason: "invalid URL" };
  }
  if (parsed.protocol !== "https:") {
    return { allowed: false, reason: "only https is fetched" };
  }

  const rules = await rulesFor(parsed.origin);
  if (!rules) return { allowed: false, reason: "robots.txt unreachable" };

  if (rules.aiInputDenied) {
    return {
      allowed: false,
      reason: `${parsed.host} signals ai-input=no`,
    };
  }

  const path = parsed.pathname + parsed.search;
  const longest = (patterns: string[]) =>
    patterns.filter((p) => pathMatches(p, path)).reduce((m, p) => Math.max(m, p.length), -1);
  const allowLen = longest(rules.allow);
  const disallowLen = longest(rules.disallow);

  // Longest match wins; Allow wins ties, per the spec.
  if (disallowLen > allowLen) {
    return { allowed: false, reason: `${parsed.host}${path} is disallowed by robots.txt` };
  }
  return { allowed: true, reason: "permitted by robots.txt" };
}

/** Test seam — lets the robots fixtures run without network access. */
export function __setRulesForTesting(origin: string, body: string) {
  cache.set(origin, parseRobots(body));
}

export function __clearRobotsCache() {
  cache.clear();
}
