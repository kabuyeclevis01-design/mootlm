import Link from "next/link";
import { LAW_SECTORS } from "@/lib/sectors";

export default function Landing() {
  return (
    <main className="flex-1 bg-[#0d0b09] text-stone-100">
      {/* Hero */}
      <section className="relative overflow-hidden">
        <div
          className="absolute inset-0 opacity-30"
          style={{
            background:
              "radial-gradient(ellipse 80% 60% at 50% -10%, #7c5a2b 0%, transparent 60%)",
          }}
        />
        <div className="relative mx-auto max-w-5xl px-6 pt-24 pb-20 text-center">
          <p className="mb-4 text-sm uppercase tracking-[0.3em] text-amber-500/80">
            MootLM
          </p>
          <h1 className="mx-auto max-w-3xl text-5xl font-semibold leading-tight tracking-tight sm:text-6xl">
            Argue before the bench.
            <br />
            <span className="text-amber-400">Any time. Any case.</span>
          </h1>
          <p className="mx-auto mt-6 max-w-2xl text-lg text-stone-400">
            A lifelike AI judge presides over your moot session, interjects like a
            real bench, and a live coach panel tells you what to say and how to
            say it — grounded in real constitutions, statutes and judgments.
          </p>
          <div className="mt-10 flex items-center justify-center gap-4">
            <Link
              href="/dashboard"
              className="rounded-lg bg-amber-500 px-6 py-3 font-medium text-stone-950 transition hover:bg-amber-400"
            >
              Enter the courtroom
            </Link>
            <Link
              href="/study"
              className="rounded-lg border border-stone-700 px-6 py-3 font-medium text-stone-200 transition hover:border-stone-500"
            >
              Study guides
            </Link>
          </div>
        </div>
      </section>

      {/* Pillars */}
      <section className="mx-auto max-w-5xl px-6 pb-20">
        <div className="grid gap-6 sm:grid-cols-3">
          {[
            {
              title: "A judge that pushes back",
              body: "A 3D judge who speaks, listens and interrupts — probing your authority, testing hypotheticals, keeping you to the issues.",
            },
            {
              title: "Live coaching & scores",
              body: "A side panel scores your legal reasoning, use of authority, structure and responsiveness in real time — and suggests your next submission.",
            },
            {
              title: "Real law, real cases",
              body: "Grounded in the Constitution of Uganda, Ugandan statutes via Laws.Africa, and landmark judgments from ULII.",
            },
          ].map((f) => (
            <div
              key={f.title}
              className="rounded-xl border border-stone-800 bg-stone-900/50 p-6"
            >
              <h3 className="mb-2 font-semibold text-amber-300">{f.title}</h3>
              <p className="text-sm leading-relaxed text-stone-400">{f.body}</p>
            </div>
          ))}
        </div>

        <h2 className="mt-20 mb-6 text-center text-2xl font-semibold">
          Pick your battleground
        </h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {LAW_SECTORS.map((s) => (
            <Link
              key={s.id}
              href={`/dashboard?sector=${s.id}`}
              className="group rounded-xl border border-stone-800 bg-stone-900/30 p-5 transition hover:border-amber-600/60"
            >
              <div className="mb-2 text-2xl">{s.emoji}</div>
              <h3 className="font-medium group-hover:text-amber-300">{s.name}</h3>
              <p className="mt-1 text-sm text-stone-500">{s.description}</p>
            </Link>
          ))}
        </div>
      </section>

      <footer className="border-t border-stone-800 py-8 text-center text-sm text-stone-600">
        MootLM — training advocates, one objection at a time.
      </footer>
    </main>
  );
}
