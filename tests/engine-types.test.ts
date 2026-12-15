// The game is type-checked against web/src/wasm/afterstep_engine.d.ts, a hand-written declaration
// kept in git so `npm run typecheck` needs no build first (lab#78). wasm-bindgen writes only the
// JavaScript beside it. This test keeps the declaration honest: every method it promises must be
// one the Rust engine really exports.
// Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const declaration = readFileSync(join(repo, "web/src/wasm/afterstep_engine.d.ts"), "utf8");
const rust = readFileSync(join(repo, "engine/src/wasm.rs"), "utf8");

test("every WasmGame method the declaration promises is exported by the Rust engine", () => {
  const exported = new Set([...rust.matchAll(/pub fn (\w+)\s*\(/g)].map((m) => m[1]));
  const body = declaration.match(/export class WasmGame \{([\s\S]*?)\n\}/);
  assert.ok(body, "the declaration has a WasmGame class");
  const declared = [...body[1].matchAll(/^\s*(\w+)\s*\(/gm)].map((m) => m[1]);
  assert.ok(declared.length > 10, `found ${declared.length} methods`);
  for (const name of declared) {
    if (name === "free") continue; // wasm-bindgen adds free() to every exported class
    const rustName = name === "constructor" ? "new" : name;
    assert.ok(exported.has(rustName), `${name}() is declared but engine/src/wasm.rs exports no ${rustName}`);
  }
});
