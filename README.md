# Afterstep

**A daily puzzle where your past self holds the doors.** Play it at **[afterstep.brightloopapps.com](https://afterstep.brightloopapps.com)**.

![A daily Afterstep puzzle: a grid of walls and floor tiles with you, your echo, plates marked A and B, a striped door and the exit ring](docs/screenshot.jpg)

A few moves after you start, an **echo** of you appears and repeats everything you did, always the same number of moves behind. Plates open doors only while someone stands on them, so you plan your route now for the echo to hold a door for you later. If the echo bumps into a closed door, it falls out of sync, and the hardest puzzles need you to do that on purpose.

## Why it exists

The first BrightLoop Lab project, launched on 10 Nov 2026. I designed the game and built the first version with Claude Code (the Rust engine, solver and level generator); the Lab's night shift has maintained and extended it since.

## How it works

| Part | What it does |
|---|---|
| `engine/` (Rust) | The rules, a breadth-first **solver**, and a seeded **level generator**. Compiled to WebAssembly for the browser, so the game and the generator share one source of truth. |
| `engine/src/bin/gen.rs` | CLI that generates each day's puzzle, proves it's solvable, proves it **can't** be solved without the echo, and records par (the optimal move count). |
| `web/` (TypeScript, Vite) | A small, dependency-free front end. |
| `levels/` | Hand-made lessons and generated daily puzzles, all verified by the solver. |
| `web/src/analytics*.ts` | Counts page views and puzzles started and finished through the lab's shared analytics script, with no cookies. The [privacy note](https://lab.brightloopapps.com/privacy) lists what's counted. |

The solver searches states of (you, your echo, your last *k* moves): the echo's future is fully determined by those moves, so nothing else needs remembering. Hard puzzles explore 250k–400k states and still generate in about a second.

## Run it

```sh
# needs Rust (with the wasm32-unknown-unknown target), wasm-bindgen-cli 0.2.130 and Node
npm install
npm run dev                         # local dev server
npm run typecheck && node --test tests/*.test.ts   # no build needed first
cargo test --manifest-path engine/Cargo.toml --features gen
cargo run --release --manifest-path engine/Cargo.toml --features gen -- daily levels/daily 2026-11-10 14
cargo run --release --manifest-path engine/Cargo.toml --features gen -- check levels/daily/*.json
npm run deploy                      # build and deploy to Cloudflare
```

### Install scripts

npm runs no dependency's install script unless `allowScripts` in `package.json` allows it. The three packages here that have one are turned off there, because nothing needs them:

- **`esbuild`** (used by Vite and Wrangler) and **`workerd`** (used by Wrangler) get their program from an optional package for your system, such as `@esbuild/darwin-arm64`. Their scripts only make starting it a little faster, or download it if that package is missing, so don't install with `--omit=optional`.
- **`fsevents`** (file watching on a Mac, used by Vite and Playwright) comes already built.

If a new dependency brings an install script, `npm ci` warns about it. Read the script, then use `npm install-scripts approve <package>` or `deny <package>`.

### Playtest

`tests/playtest.ts` plays the game in a real browser against a running build and saves screenshots to `playtest-out/`. It uses Brave by default; set `PLAYTEST_BROWSER` to another Chromium-based browser's executable.

```sh
npm run build && npx vite preview web --port 4173 --strictPort   # in one terminal
node tests/playtest.ts http://localhost:4173                      # in another
```

Many phone players use Safari, so the playtest can also run in Playwright's WebKit, the engine Safari uses. Install it once (a free download, no account), then set `PLAYTEST_ENGINE=webkit`:

```sh
npx playwright install webkit
PLAYTEST_ENGINE=webkit node tests/playtest.ts http://localhost:4173   # screenshots in playtest-out/webkit/
```

In WebKit, Tab skips buttons and links as Safari's does, so the playtest presses Option-Tab there. It prints each check WebKit can't make, and why, then lists them again at the end.

### Caching

Files in `/assets/` are named after a hash of their content (the font too), so the build writes `web/dist/_headers` to keep each of them for a year (`scripts/headers.ts`). The page and `/levels/*` keep Cloudflare's default and are checked on every visit, so a new daily puzzle shows the same day. After a deploy, check the live headers with GET and HEAD requests only:

```sh
node scripts/check-headers.ts https://afterstep.brightloopapps.com
```

## Tech

- **Rust, compiled to WebAssembly** with wasm-bindgen: the rules, the solver and the level generator.
- **TypeScript and Vite**: the page, with no framework and no runtime dependencies. Node runs the scripts and tests directly.
- **Playwright**: the playtest, in Brave and in WebKit.
- **Cloudflare Workers** (static assets): hosting. There is no server code.

On 23 Dec 2026 the page's script and the engine were 39 KB gzipped together, and everything the page loads from Afterstep to draw a puzzle, styles and font included, was 74 KB.

## Status

Live at [afterstep.brightloopapps.com](https://afterstep.brightloopapps.com) since 10 Nov 2026, with a new puzzle every day. MIT licence. See [`LICENSE`](LICENSE).

### Font

Headings use **Young Serif** by Bastien Sozeau ([noirblancrouge/YoungSerif](https://github.com/noirblancrouge/YoungSerif), listed in [google/fonts `ofl/youngserif`](https://github.com/google/fonts/tree/main/ofl/youngserif)), licensed under the SIL Open Font License 1.1 ([`web/public/fonts/OFL.txt`](web/public/fonts/OFL.txt)). Afterstep serves it itself, so the page asks no other site for fonts. `web/src/_bl/fonts/YoungSerif-latin.woff2` (18,520 bytes, version 1.0; it comes with Afterstep's theme from the BrightLoop design system) is the Latin subset Google Fonts serves, downloaded on 2026-11-13 from `https://fonts.gstatic.com/s/youngserif/v2/3qTpojO2nS2VtkB3KtkQZ1t93kY6ah7E.woff2` (SHA-256 `a46a84bfaa83dea2fa2d034dbf9b8f119a0872d78d28aa2cfe06ced9c1d2ef9e`); the build serves it under a content-hashed name in `/assets/`. `OFL.txt` is from `https://raw.githubusercontent.com/google/fonts/main/ofl/youngserif/OFL.txt`.

Made by [Erik Pahor](https://github.com/MuteMuty) at [BrightLoop Lab](https://lab.brightloopapps.com).
