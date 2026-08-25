// Phonetic keys for case-name matching.
//
// Speech recognition is the reason this exists. A student says "Fisher v Bell"
// and Chrome writes "Fischer v Bell"; they say "Onyango-Obbo" and it writes
// "onion go obo". Edit distance handles the first (one substitution) and is
// hopeless on the second, because the error is in how the name SOUNDS being
// re-spelled, not in how it is typed.
//
// This is a compact Metaphone-style reduction rather than a full Double
// Metaphone: it targets the substitutions an English recogniser actually makes
// on Ugandan and Commonwealth party names, and is tested against real
// manglings in scripts/test-case-matching.ts.

/** Digraphs collapsed before anything else, longest first. */
const DIGRAPHS: [RegExp, string][] = [
  [/sch/g, "X"], // Fischer → FiXer, matching Fisher's "sh"
  [/sh/g, "X"],
  [/ch/g, "X"],
  [/ph/g, "F"],
  [/th/g, "0"],
  [/gh/g, "G"],
  [/ck/g, "K"],
  [/kn/g, "N"],
  [/gn/g, "N"],
  [/wr/g, "R"],
  [/ps/g, "S"],
  [/qu/g, "KW"],
];

/**
 * A rough phonetic key. Same sound → same key, so two spellings of one name
 * collide. Deliberately lossy: it is a candidate generator, never a decision.
 */
export function phoneticKey(input: string): string {
  let s = input
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // strip diacritics
    .replace(/[^a-z]/g, "");
  if (!s) return "";

  // Collapse doubled letters ("Obbo" → "Obo") before digraph rules, or "bb"
  // survives to inflate the key.
  s = s.replace(/(.)\1+/g, "$1");

  for (const [re, to] of DIGRAPHS) s = s.replace(re, to);

  const first = s[0];
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    let mapped: string;
    switch (c) {
      case "b": mapped = "B"; break;
      case "c": mapped = /[eiy]/.test(s[i + 1] ?? "") ? "S" : "K"; break;
      case "d": mapped = "T"; break;
      case "f": case "v": mapped = "F"; break;
      case "g": case "k": case "q": mapped = "K"; break;
      case "j": mapped = "J"; break;
      case "l": mapped = "L"; break;
      case "m": case "n": mapped = "N"; break;
      case "p": mapped = "P"; break;
      case "r": mapped = "R"; break;
      case "s": case "z": mapped = "S"; break;
      case "t": mapped = "T"; break;
      case "w": case "h": mapped = ""; break;
      case "x": mapped = "KS"; break;
      case "y": mapped = ""; break;
      // Vowels are kept only in first position — they are the least reliable
      // part of a transcribed name.
      case "a": case "e": case "i": case "o": case "u":
        mapped = i === 0 ? c.toUpperCase() : "";
        break;
      default:
        mapped = c.toUpperCase(); // already-mapped digraph output (X, F, 0, …)
    }
    out += mapped;
  }
  if (!out) out = (first ?? "").toUpperCase();
  // Collapse repeats introduced by mapping ("nn" from m+n).
  return out.replace(/(.)\1+/g, "$1");
}

/** Phonetic key for each word of a name, ignoring connectives. */
const STOP = new Set(["v", "vs", "versus", "and", "the", "of", "for", "ex", "parte", "others", "another"]);

export function phoneticTokens(name: string): string[] {
  return name
    .split(/[\s&,.-]+/)
    .map((w) => w.toLowerCase())
    .filter((w) => w && !STOP.has(w))
    .map(phoneticKey)
    .filter(Boolean);
}

/** Fraction of the shorter token list that has a phonetic match in the other. */
export function phoneticOverlap(a: string, b: string): number {
  const ta = phoneticTokens(a);
  const tb = phoneticTokens(b);
  if (ta.length === 0 || tb.length === 0) return 0;
  const setB = new Set(tb);
  const hits = ta.filter((t) => setB.has(t)).length;
  return hits / Math.min(ta.length, tb.length);
}
