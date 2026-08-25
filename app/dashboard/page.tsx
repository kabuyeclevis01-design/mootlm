import Link from "next/link";
import { LAW_SECTORS } from "@/lib/sectors";
import { PastSessions } from "@/components/dashboard/PastSessions";
import { SectorCard } from "@/components/dashboard/SectorCard";

export default async function Dashboard({
  searchParams,
}: {
  searchParams: Promise<{ sector?: string }>;
}) {
  const { sector: selected } = await searchParams;

  return (
    <main className="flex-1 bg-[#0d0b09] px-6 py-16 text-stone-100">
      <div className="mx-auto max-w-5xl">
        <Link href="/" className="text-sm text-stone-500 hover:text-stone-300">
          ← MootLM
        </Link>
        <div className="mt-4 flex items-end justify-between">
          <h1 className="text-3xl font-semibold">Chambers</h1>
          <div className="flex gap-4 text-sm">
            <Link href="/library" className="text-stone-400 underline-offset-4 hover:text-amber-300 hover:underline">
              Law Library
            </Link>
            <Link href="/study" className="text-stone-400 underline-offset-4 hover:text-amber-300 hover:underline">
              Study guides
            </Link>
          </div>
        </div>
        <p className="mt-2 text-stone-400">
          Choose an area of law and difficulty level, then step into the courtroom.
        </p>

        <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {LAW_SECTORS.map((s) => (
            <SectorCard key={s.id} sector={s} isSelected={s.id === selected} />
          ))}
        </div>

        <PastSessions />
      </div>
    </main>
  );
}
