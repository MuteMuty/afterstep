#!/bin/sh
# Compile the Rust engine to WebAssembly and generate JS bindings for the web app.
# Their types are the hand-written web/src/wasm/afterstep_engine.d.ts, kept in git.
set -e
export PATH="$HOME/.cargo/bin:$PATH"
cd "$(dirname "$0")/.."
cargo build --release --target wasm32-unknown-unknown --manifest-path engine/Cargo.toml
wasm-bindgen --target web --out-dir web/src/wasm --no-typescript \
  engine/target/wasm32-unknown-unknown/release/afterstep_engine.wasm
ls -la web/src/wasm/*.wasm | awk '{print "wasm size:", $5}'
