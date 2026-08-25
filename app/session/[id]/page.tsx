import { CourtroomSession } from "@/components/courtroom/CourtroomSession";
import type { SessionDifficulty } from "@/lib/llm/judge";

export default async function SessionPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ sector?: string; mode?: string; difficulty?: string }>;
}) {
  const { id } = await params;
  const { sector = "constitutional", mode = "interactive", difficulty = "moderate" } = await searchParams;
  return (
    <CourtroomSession
      sessionId={id}
      sectorId={sector}
      mode={mode as "interactive" | "simulate"}
      difficulty={difficulty as SessionDifficulty}
    />
  );
}
