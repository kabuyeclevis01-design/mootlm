import Link from "next/link";
import { LAW_SECTORS, getSector } from "@/lib/sectors";
import { getGuide } from "@/lib/study-guides";

export default async function Study({
  searchParams,
}: {
  searchParams: Promise<{ sector?: string }>;
}) {
  const { sector: sectorId } = await searchParams;
  const sector = sectorId ? getSector(sectorId) : undefined;
  const guide = sector ? getGuide(sector.id) : undefined;

  if (!sector || !guide) {
    return (
      <main className="flex-1 bg-[#0d0b09] px-6 py-16 text-stone-100">
        <div className="mx-auto max-w-3xl">
          <Link href="/dashboard" className="text-sm text-stone-500 hover:text-stone-300">
            ← Chambers
          </Link>
          <h1 className="mt-4 text-3xl font-semibold">Study guides</h1>
          <p className="mt-2 text-stone-400">
            How to read each area of law efficiently — reading order, anchor
            authorities, and moot-ready habits.
          </p>
          <div className="mt-8 grid gap-4 sm:grid-cols-2">
            {LAW_SECTORS.map((s) => (
              <Link
                key={s.id}
                href={`/study?sector=${s.id}`}
                className="group rounded-xl border border-stone-800 bg-stone-900/30 p-5 transition hover:border-amber-600/60"
              >
                <div className="mb-2 text-2xl">{s.emoji}</div>
                <h3 className="font-medium group-hover:text-amber-300">{s.name}</h3>
                <p className="mt-1 text-sm text-stone-500">{s.description}</p>
              </Link>
            ))}
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="flex-1 bg-[#0d0b09] px-6 py-16 text-stone-100">
      <div className="mx-auto max-w-3xl">
        <Link href="/study" className="text-sm text-stone-500 hover:text-stone-300">
          ← All guides
        </Link>
        <h1 className="mt-4 text-3xl font-semibold">
          {sector.emoji} Reading {sector.name}
        </h1>
        <p className="mt-3 leading-relaxed text-stone-300">{guide.intro}</p>

        <h2 className="mt-10 mb-4 text-xl font-semibold text-amber-300">Reading order</h2>
        <ol className="space-y-4">
          {guide.readingOrder.map((r, i) => (
            <li key={i} className="rounded-lg border border-stone-800 bg-stone-900/40 p-4">
              <div className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-500/20 text-sm font-semibold text-amber-400">
                  {i + 1}
                </span>
                <div>
                  <p className="font-medium">{r.step}</p>
                  <p className="mt-1 text-sm text-stone-400">{r.why}</p>
                </div>
              </div>
            </li>
          ))}
        </ol>

        <h2 className="mt-10 mb-4 text-xl font-semibold text-amber-300">
          Anchor authorities
        </h2>
        <ul className="space-y-2">
          {guide.anchors.map((a) => (
            <li key={a} className="rounded-lg border border-stone-800 bg-stone-900/40 px-4 py-3 text-sm">
              ⚖️ {a}
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-stone-600">
          Summaries of these are in the <Link href="/library" className="underline">Law Library</Link>;
          read the full texts on <a href="https://ulii.org" className="underline">ULII</a> or BAILII.
        </p>

        <h2 className="mt-10 mb-4 text-xl font-semibold text-amber-300">On your feet</h2>
        <ul className="space-y-2">
          {guide.mootTips.map((t) => (
            <li key={t} className="rounded-lg border border-amber-900/40 bg-amber-950/20 px-4 py-3 text-sm">
              {t}
            </li>
          ))}
        </ul>

        <div className="mt-12 flex gap-3">
          <Link
            href={`/session/new?sector=${sector.id}`}
            className="rounded-lg bg-amber-500 px-5 py-3 text-sm font-medium text-stone-950 hover:bg-amber-400"
          >
            Practice this in a moot session
          </Link>
          <Link
            href="/library"
            className="rounded-lg border border-stone-700 px-5 py-3 text-sm hover:border-stone-500"
          >
            Search the library
          </Link>
        </div>
      </div>
    </main>
  );
}
