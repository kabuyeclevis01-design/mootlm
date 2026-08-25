// Per-sector guided reading paths for Ugandan law students.

export type StudyGuide = {
  sectorId: string;
  intro: string;
  readingOrder: { step: string; why: string }[];
  anchors: string[]; // anchor authorities to read first
  mootTips: string[];
};

const COMMON_METHOD = [
  {
    step: "Skim the statute's arrangement of sections before reading any section in full",
    why: "The arrangement is the map — you learn where duties, rights, exceptions and remedies live, so later reading is targeted, not linear.",
  },
  {
    step: "Read cases with IRAC in hand: Issue, Rule, Application, Conclusion",
    why: "You extract the ratio (the binding rule) instead of memorising facts. One accurate ratio beats five recalled anecdotes in a moot.",
  },
  {
    step: "For every provision you learn, note one case that applied it",
    why: "Moot judges test provisions through authority — 'What is your authority for that, Counsel?' should never find you empty-handed.",
  },
];

export const STUDY_GUIDES: StudyGuide[] = [
  {
    sectorId: "constitutional",
    intro:
      "Constitutional law in Uganda starts and ends with the 1995 Constitution. Read it as a living instrument: Chapter Four (rights) and the interpretation articles do the heaviest lifting in moots.",
    readingOrder: [
      {
        step: "Read the National Objectives, then Chapters 1–2 (supremacy, the Republic)",
        why: "Article 2 (supremacy) is the foundation of nearly every constitutional argument.",
      },
      {
        step: "Master Chapter Four — especially Articles 20–29, 43 and 50",
        why: "Rights, the general limitation clause (Art. 43) and enforcement (Art. 50) form the standard analysis skeleton: right → infringement → justification.",
      },
      ...COMMON_METHOD,
    ],
    anchors: [
      "Attorney General v Salvatori Abuki (1998)",
      "Charles Onyango-Obbo & Mwenda v Attorney General (2004)",
      "Susan Kigula & 416 Others v Attorney General (2009)",
      "Mabirizi & Others v Attorney General (2019)",
    ],
    mootTips: [
      "Frame every submission as: the right, the infringement, then why Art. 43 justification fails (or succeeds).",
      "Cite the article number precisely — 'Article 29(1)(a)' lands; 'the free speech provision' does not.",
    ],
  },
  {
    sectorId: "land",
    intro:
      "Ugandan land law is a layered system: constitutional foundations (Arts. 26, 237), the Land Act's four tenure systems, and the Registration of Titles Act's Torrens machinery.",
    readingOrder: [
      {
        step: "Start with Articles 26 and 237 of the Constitution",
        why: "Property protection and the vesting of land in citizens frame every land dispute.",
      },
      {
        step: "Learn the four tenures in the Land Act: customary, freehold, mailo, leasehold",
        why: "Identifying the tenure is always step one of the analysis — remedies differ by tenure.",
      },
      ...COMMON_METHOD,
    ],
    anchors: ["Amodu Tijani v Secretary, Southern Nigeria (1921)"],
    mootTips: [
      "In compulsory acquisition problems, the sequence is: public purpose → prompt payment of fair compensation → prior compensation (Art. 26(2)).",
      "Never conflate registered proprietorship with beneficial ownership — judges probe that line.",
    ],
  },
  {
    sectorId: "company",
    intro:
      "Company law reasoning is anchored on separate legal personality and its exceptions. The Companies Act 2012 codifies much of the common law — read them together.",
    readingOrder: [
      {
        step: "Internalise Salomon before anything else",
        why: "Separate personality is the default rule; every veil-lifting argument is an exception you must justify.",
      },
      {
        step: "Map directors' duties in the Companies Act 2012 against their common law origins",
        why: "Moot problems usually turn on whether a duty was owed to the company or to shareholders.",
      },
      ...COMMON_METHOD,
    ],
    anchors: ["Salomon v A Salomon & Co Ltd (1897)", "Foss v Harbottle (1843)"],
    mootTips: [
      "State whose interests the duty protects before arguing breach — company, members, or creditors.",
      "For minority actions, address Foss v Harbottle first, then bring yourself within an exception.",
    ],
  },
  {
    sectorId: "criminal",
    intro:
      "Criminal law in Uganda is statutory (Penal Code Act) read against constitutional fair-trial guarantees (Art. 28). The burden of proof runs through everything.",
    readingOrder: [
      {
        step: "Start with Article 28 (fair hearing) and the presumption of innocence",
        why: "Woolmington's golden thread is constitutionalised in Art. 28(3)(a) — it frames every burden argument.",
      },
      {
        step: "For each offence, separate actus reus, mens rea, and statutory defences",
        why: "Moot judges dismantle submissions that blur elements of the offence.",
      },
      ...COMMON_METHOD,
    ],
    anchors: [
      "Woolmington v DPP (1935)",
      "Attorney General v Salvatori Abuki (1998)",
      "Susan Kigula & 416 Others v Attorney General (2009)",
    ],
    mootTips: [
      "Always state the standard: beyond reasonable doubt for the prosecution, balance of probabilities for statutory reverse burdens.",
      "Sentencing arguments after Kigula must address judicial discretion — mandatory language is a red flag.",
    ],
  },
  {
    sectorId: "tax",
    intro:
      "Tax law rewards precise statutory reading above all else. The Income Tax Act and VAT Act are construed strictly — no intendment, no equity of the statute.",
    readingOrder: [
      {
        step: "Learn the charging provisions first: what is taxed, on whom, when",
        why: "Every tax dispute begins with whether the charging section catches the transaction.",
      },
      {
        step: "Read Cape Brandy Syndicate before your first tax case",
        why: "Strict construction is the interpretive default judges expect you to invoke.",
      },
      ...COMMON_METHOD,
    ],
    anchors: ["Cape Brandy Syndicate v IRC (1921)"],
    mootTips: [
      "Anchor on the words of the charging section; ambiguity is resolved in favour of the taxpayer.",
      "Know the procedural path: objection → Tax Appeals Tribunal → High Court — judges test jurisdiction.",
    ],
  },
  {
    sectorId: "contract",
    intro:
      "The Contracts Act 2010 restates the common law core: formation, vitiating factors, breach, remedies. English classics remain highly persuasive.",
    readingOrder: [
      {
        step: "Master formation: offer, acceptance, consideration, intention",
        why: "Most contract moots are won or lost on whether a contract existed at all.",
      },
      {
        step: "Pair every remedy with its limiting doctrine",
        why: "Damages ↔ remoteness (Hadley), specific performance ↔ adequacy of damages, rescission ↔ affirmation.",
      },
      ...COMMON_METHOD,
    ],
    anchors: ["Carlill v Carbolic Smoke Ball Co (1893)", "Hadley v Baxendale (1854)"],
    mootTips: [
      "Walk the judge through formation chronologically — date by date — before touching breach.",
      "On damages, always address both limbs of Hadley v Baxendale explicitly.",
    ],
  },
];

export function getGuide(sectorId: string): StudyGuide | undefined {
  return STUDY_GUIDES.find((g) => g.sectorId === sectorId);
}
