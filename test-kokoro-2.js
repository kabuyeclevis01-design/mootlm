import { KokoroTTS } from "kokoro-js";
import { env } from "@huggingface/transformers";
env.backends.onnx.wasm.numThreads = 1;
async function run() {
  try {
    const tts = await KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", {
      dtype: "q8",
      device: "cpu",
    });
    console.log("Loaded");
    const raw = await tts.generate("Hello", { voice: "af_bella" });
    console.log("Audio", raw.audio.length);
  } catch (err) {
    console.error("ERROR", err);
  }
}
run();
