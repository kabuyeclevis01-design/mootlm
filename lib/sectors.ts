export type LawSector = {
  id: string;
  name: string;
  description: string;
  /**
   * Chapter numbers follow the 2023 Revised Edition of the Laws of Uganda —
   * the same edition the ingested corpus uses. These strings go straight into
   * the judge's system prompt (lib/llm/judge.ts) and the problem generator
   * (app/api/problem/route.ts), so a stale Cap here contradicts the citations
   * in the retrieved authorities block. The 2023 revision renumbered nearly
   * everything (Land Act Cap 227 → 236, Income Tax Cap 340 → 338, Penal Code
   * Cap 120 → 128), and pre-2023 consolidations in the corpus still cite the
   * old numbers in their cross-references.
   *
   * Verify against data/acts-manifest.json (`citation` field) or the
   * hand-verified OVERRIDES table in scripts/ingest-acts-pdf.ts before
   * changing one. Never guess a Cap number — omit it instead.
   */
  keyStatutes: string[];
  emoji: string;
};

export const LAW_SECTORS: LawSector[] = [
  {
    id: "constitutional",
    name: "Constitutional Law",
    description:
      "Fundamental rights, separation of powers, judicial review under the 1995 Constitution of Uganda.",
    keyStatutes: ["Constitution of the Republic of Uganda, 1995"],
    emoji: "📜",
  },
  {
    id: "land",
    name: "Land Law",
    description:
      "Land tenure systems, compulsory acquisition, landlord–tenant relations, registration of titles.",
    keyStatutes: [
      "Land Act, Cap 236",
      "Registration of Titles Act, Cap 240",
      "Land Acquisition Act, Cap 235",
    ],
    emoji: "🏞️",
  },
  {
    id: "company",
    name: "Company Law",
    description:
      "Incorporation, directors' duties, shareholder remedies, corporate governance and insolvency.",
    keyStatutes: ["Companies Act, Cap 106", "Insolvency Act, Cap 108"],
    emoji: "🏢",
  },
  {
    id: "criminal",
    name: "Criminal Law",
    description:
      "Offences, criminal procedure, evidence, bail and sentencing before Ugandan courts.",
    keyStatutes: ["Penal Code Act, Cap 128", "Magistrates Courts Act, Cap 19"],
    emoji: "⚖️",
  },
  {
    id: "tax",
    name: "Tax Law",
    description:
      "Income tax, VAT, customs, tax disputes and appeals to the Tax Appeals Tribunal.",
    // The Value Added Tax Act is not in the ingested corpus, so its 2023 Cap
    // number could not be verified — named without one rather than guessed.
    keyStatutes: [
      "Income Tax Act, Cap 338",
      "Value Added Tax Act",
      "Tax Procedures Code Act, Cap 343",
      "Tax Appeals Tribunals Act, Cap 341",
    ],
    emoji: "🧾",
  },
  {
    id: "contract",
    name: "Contract Law",
    description:
      "Formation, breach, remedies, and commercial agreements under Ugandan contract law.",
    keyStatutes: [
      "Contracts Act, Cap 284",
      "Sale of Goods and Supply of Services Act, Cap 292",
    ],
    emoji: "🤝",
  },
];

export function getSector(id: string): LawSector | undefined {
  return LAW_SECTORS.find((s) => s.id === id);
}
