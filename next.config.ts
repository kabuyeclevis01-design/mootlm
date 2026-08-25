import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // transformers.js ships native/wasm onnxruntime binaries — keep it out of
  // the webpack bundle and load it from node_modules at runtime.
  // better-sqlite3 and sqlite-vec ship native .node binaries, and unpdf pulls
  // in pdf.js — webpack must not try to bundle any of them.
  webpack: (config) => {
    config.resolve.alias = {
      ...config.resolve.alias,
    };
    return config;
  },
  serverExternalPackages: [
    
    "@huggingface/transformers",
    "kokoro-js",
    "better-sqlite3",
    "sqlite-vec",
    "unpdf",
  ],
  // Cross-origin isolation unlocks SharedArrayBuffer, which lets the
  // onnxruntime WASM backend run Kokoro TTS multithreaded instead of on a
  // single core — a large cut to time-to-first-audio. "credentialless"
  // (rather than require-corp) keeps CORS fetches like the Hugging Face
  // model download working. Voice already requires Chrome, which supports it.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Cross-Origin-Embedder-Policy", value: "credentialless" },
        ],
      },
    ];
  },
};

export default nextConfig;
