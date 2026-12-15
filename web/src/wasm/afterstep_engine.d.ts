// Types for the engine's browser bindings. wasm-bindgen generates the JavaScript beside this file
// (npm run wasm); this declaration is written by hand and kept in git, so the game type-checks
// before any build. Keep it in step with engine/src/wasm.rs (tests/engine-types.test.ts checks it).
export default function init(input?: unknown): Promise<unknown>;
export class WasmGame {
  constructor(rows: string, delay: number);
  step(action: number): boolean;
  undo(): boolean;
  reset(): void;
  player(): number;
  echo(): number;
  echo_in(): number;
  open_doors(): number;
  moves(): number;
  won(): boolean;
  echo_blocked_last(): boolean;
  echo_next(): number;
  history(): string;
  load(moves: string): boolean;
  /** 0-4: next action; -n: lost, undo n moves; 5: won; 6: no answer. */
  hint(): number;
  /** A short sentence about the puzzle's idea, for the first hint. */
  nudge(): string;
  free(): void;
}
