import { redirect } from "next/navigation";

export default async function NewSession({
  searchParams,
}: {
  searchParams: Promise<{ sector?: string; mode?: string; difficulty?: string }>;
}) {
  const { sector = "constitutional", mode = "interactive", difficulty = "moderate" } = await searchParams;
  redirect(`/session/${crypto.randomUUID()}?sector=${sector}&mode=${mode}&difficulty=${difficulty}`);
}
