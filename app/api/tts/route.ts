import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/tts
 *
 * Proxies text-to-speech requests to the Rime AI TTS API.
 * Returns raw audio bytes (MP3) to the browser so
 * the client never loads the ~80 MB ONNX model locally.
 *
 * Body: { text: string; voice?: string }
 * Returns: audio/mp3 (binary)
 */
export async function POST(req: NextRequest) {
  const token = process.env.RIME_API_KEY;
  if (!token) {
    return NextResponse.json(
      { error: "RIME_API_KEY not set — falling back to local TTS" },
      { status: 501 }
    );
  }

  let body: { text: string; voice?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!body.text?.trim()) {
    return NextResponse.json({ error: "text is required" }, { status: 400 });
  }

    // Rime AI payload
  const payload = {
    text: body.text,
    // Note: The frontend may send Kokoro voice names (e.g., "af_heart").
    // We pass them to Rime if present, otherwise default to a standard Rime speaker.
    speaker: body.voice || "astra", 
    modelId: "mistv2",
  };

  try {
    const res = await fetch("https://users.rime.ai/v1/rime-tts", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "audio/mp3",
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      console.error(`[TTS API] Rime API error ${res.status}: ${errText}`);
      return NextResponse.json(
        { error: `Rime API error: ${res.status}` },
        { status: 502 }
      );
    }

    const audioBytes = await res.arrayBuffer();
    return new NextResponse(audioBytes, {
      status: 200,
      headers: {
        "Content-Type": res.headers.get("Content-Type") || "audio/mp3",
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    console.error("[TTS API] fetch failed:", err);
    return NextResponse.json(
      { error: "Failed to reach Rime API" },
      { status: 502 }
    );
  }
}
