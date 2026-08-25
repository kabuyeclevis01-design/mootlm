import { SessionReview } from "@/components/review/SessionReview";

export default async function ReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SessionReview sessionId={id} />;
}
