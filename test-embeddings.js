const { pipeline, env } = require("@huggingface/transformers");

async function test() {
  env.backends.onnx.wasm.numThreads = 1;
  env.backends.onnx.wasm.proxy = false;
  env.allowLocalModels = false;
  const embed = await pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2", {
    device: "cpu" // fallback is WASM if node is broken
  });
  console.log("Pipeline loaded");
  const result = await embed("Hello world", { pooling: "mean", normalize: true });
  console.log("Embedding generated", result.data.length);
}
test().catch(console.error);
