// Unit tests for the like button's logic (web/src/likes.ts): no DOM, a fake
// fetch and a fake localStorage. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { createLikes, LIKE_KEY, likeLabel, type LikeState } from "../web/src/likes.ts";

const API = "https://lab.brightloopapps.com";
const RECEIPT = "0123456789abcdef0123456789abcdef";

function memoryStorage(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, String(v)); },
    removeItem: (k: string) => { m.delete(k); }, m,
  };
}
/** What is stored for the like, without the number that only marks each write. */
const kept = (storage: { getItem: (k: string) => string | null }) => {
  const { v: _, ...rest } = JSON.parse(storage.getItem(LIKE_KEY) ?? "{}");
  return rest;
};
const brokenStorage = () => ({ getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); }, removeItem() { throw new Error("denied"); } });

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Answer = (url: string, init: RequestInit) => Response | Promise<Response>;
type Call = { url: string; method: string; body: unknown; credentials: unknown; init: RequestInit };

/** A fake fetch that answers from a queue of handlers and records every call. */
function fakeFetch(...answers: Answer[]) {
  const calls: Call[] = [];
  const f = async (url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(url), method: init.method ?? "GET", body: init.body, credentials: init.credentials, init });
    const a = answers.shift();
    if (!a) throw new Error(`unexpected request ${init.method ?? "GET"} ${url}`);
    return a(String(url), init);
  };
  return Object.assign(f, { calls });
}
const counts = (total: number, week = total) => () => json(200, { afterstep: { total, week }, inkchime: { total: 3, week: 1 } });

function setup(
  { storage = memoryStorage(), answers = [], timeoutMs }:
    { storage?: ReturnType<typeof memoryStorage> | ReturnType<typeof brokenStorage>; answers?: Answer[]; timeoutMs?: number } = {},
) {
  const fetch = fakeFetch(...answers);
  const seen: LikeState[] = [];
  const likes = createLikes({ fetch, storage, api: API, project: "afterstep", timeoutMs, onChange: (s) => seen.push({ ...s }) });
  return { likes, fetch, storage, seen };
}

test("load asks quietly for the counts, with no cookies, and shows this project's total", async () => {
  const { likes, fetch } = setup({ answers: [counts(12)] });
  assert.equal(likes.state.ready, false);
  await likes.load();
  assert.equal(fetch.calls[0].url, `${API}/api/likes?quiet=1`);
  assert.equal(fetch.calls[0].method, "GET");
  assert.equal(fetch.calls[0].credentials, "omit");
  assert.deepEqual(likes.state, { ready: true, liked: false, count: 12, busy: false, note: "" });
});

test("load stays hidden on 204 (likes resting), 503, a network error, junk or a missing project", async () => {
  const cases = [
    () => new Response(null, { status: 204 }),
    () => json(503, { error: "Likes are resting right now." }),
    () => { throw new TypeError("Failed to fetch"); },
    () => new Response("not json", { status: 200 }),
    () => json(200, ["nope"]),
    () => json(200, { inkchime: { total: 3, week: 1 } }),
    () => json(200, { afterstep: { total: "12" } }),
  ];
  for (const answer of cases) {
    const { likes, seen } = setup({ answers: [answer] });
    await likes.load();
    assert.equal(likes.state.ready, false);
    assert.equal(seen.length, 0, "a hidden button is never re-rendered");
  }
});

test("load gives up on a slow API and stays hidden", async () => {
  const slow: Answer = (_url, init) => new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)));
  const { likes } = setup({ answers: [slow], timeoutMs: 20 });
  await likes.load();
  assert.equal(likes.state.ready, false);
});

test("liking is optimistic, stores the receipt and settles on the server's count", async () => {
  let resolve!: (r: Response) => void;
  const pending = new Promise<Response>((r) => (resolve = r));
  const { likes, fetch, storage, seen } = setup({ answers: [counts(12), () => pending] });
  await likes.load();
  const done = likes.toggle();
  assert.deepEqual({ liked: likes.state.liked, count: likes.state.count, busy: likes.state.busy }, { liked: true, count: 13, busy: true });
  assert.equal(fetch.calls[1].url, `${API}/api/likes/afterstep`);
  assert.equal(fetch.calls[1].method, "POST");
  assert.equal(fetch.calls[1].credentials, "omit");
  resolve(json(200, { receipt: RECEIPT, total: 15, week: 4 }));
  await done;
  assert.deepEqual(likes.state, { ready: true, liked: true, count: 15, busy: false, note: "" });
  assert.deepEqual(kept(storage), { liked: true, receipt: RECEIPT, total: 15 });
  assert.ok(seen.length >= 2);
});

test("a like survives a reload, and unliking sends the stored receipt, even on a later day", async () => {
  const storage = memoryStorage();
  const first = setup({ storage, answers: [counts(12), () => json(200, { receipt: RECEIPT, total: 13, week: 13 })] });
  await first.likes.load();
  await first.likes.toggle();

  // Reload (any later day: the receipt has no date).
  const again = setup({ storage, answers: [counts(13), () => json(200, { ok: true, total: 12, week: 0 })] });
  await again.likes.load();
  assert.deepEqual({ liked: again.likes.state.liked, count: again.likes.state.count }, { liked: true, count: 13 });
  const done = again.likes.toggle();
  assert.deepEqual({ liked: again.likes.state.liked, count: again.likes.state.count }, { liked: false, count: 12 });
  await done;
  const del = again.fetch.calls[1];
  assert.equal(del.method, "DELETE");
  assert.equal(del.url, `${API}/api/likes/afterstep`);
  assert.equal((del.init.headers as Record<string, string>)["content-type"], "application/json");
  assert.deepEqual(JSON.parse(String(del.body)), { receipt: RECEIPT });
  assert.deepEqual(kept(storage), { liked: false, total: 12 }, "the receipt is gone; the count stays for the other tabs");
  assert.deepEqual(again.likes.state, { ready: true, liked: false, count: 12, busy: false, note: "" });
});

test("unliking a like the server no longer has (404) still unlikes here", async () => {
  const storage = memoryStorage({ [LIKE_KEY]: JSON.stringify({ liked: true, receipt: RECEIPT }) });
  const { likes } = setup({ storage, answers: [counts(5), () => json(404, { error: "That like wasn't found.", total: 4, week: 0 })] });
  await likes.load();
  await likes.toggle();
  assert.deepEqual({ liked: likes.state.liked, count: likes.state.count, note: likes.state.note }, { liked: false, count: 4, note: "" });
  assert.deepEqual(kept(storage), { liked: false, total: 4 });
});

test("409 (this network already liked it today) rolls back and says so politely", async () => {
  const { likes, storage } = setup({ answers: [counts(12), () => json(409, { error: "This network already liked it today.", total: 14, week: 2 })] });
  await likes.load();
  await likes.toggle();
  assert.equal(likes.state.liked, false);
  assert.equal(likes.state.count, 14, "takes the server's count when it sends one");
  assert.match(likes.state.note, /already liked .*today/i);
  assert.equal(storage.getItem(LIKE_KEY), null);
});

test("429 rolls back a like or an unlike and asks to try again in a minute", async () => {
  const like = setup({ answers: [counts(12), () => json(429, { error: "That's a lot of likes." })] });
  await like.likes.load();
  await like.likes.toggle();
  assert.deepEqual({ liked: like.likes.state.liked, count: like.likes.state.count }, { liked: false, count: 12 });
  assert.match(like.likes.state.note, /in a minute/);

  const storage = memoryStorage({ [LIKE_KEY]: JSON.stringify({ liked: true, receipt: RECEIPT }) });
  const unlike = setup({ storage, answers: [counts(12), () => json(429, { error: "That's a lot of likes." })] });
  await unlike.likes.load();
  await unlike.likes.toggle();
  assert.deepEqual({ liked: unlike.likes.state.liked, count: unlike.likes.state.count }, { liked: true, count: 12 });
  assert.match(unlike.likes.state.note, /in a minute/);
  assert.deepEqual(kept(storage), { liked: true, receipt: RECEIPT }, "the receipt is kept");
});

test("a failed like (503, offline, slow) rolls back and keeps the last known count", async () => {
  const slow: Answer = (_url, init) => new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)));
  for (const fail of [() => json(503, { error: "Likes are resting right now." }), () => { throw new TypeError("Failed to fetch"); }, slow]) {
    const { likes } = setup({ answers: [counts(12), fail], timeoutMs: 20 });
    await likes.load();
    await likes.toggle();
    assert.deepEqual({ ready: likes.state.ready, liked: likes.state.liked, count: likes.state.count, busy: likes.state.busy }, { ready: true, liked: false, count: 12, busy: false });
    assert.ok(likes.state.note.length > 0);
  }
});

test("a press while one is in flight does nothing; the next press clears the note", async () => {
  let resolve!: (r: Response) => void;
  const { likes, fetch } = setup({ answers: [counts(1), () => json(429, {}), () => new Promise<Response>((r) => (resolve = r))] });
  await likes.load();
  await likes.toggle();
  assert.ok(likes.state.note);
  const second = likes.toggle();
  assert.equal(likes.state.note, "");
  await likes.toggle(); // ignored while busy
  assert.equal(fetch.calls.length, 3);
  resolve(json(200, { receipt: RECEIPT, total: 2, week: 2 }));
  await second;
  assert.deepEqual({ liked: likes.state.liked, count: likes.state.count }, { liked: true, count: 2 });
});

test("toggle before the counts load does nothing", async () => {
  const { likes, fetch } = setup();
  await likes.toggle();
  assert.equal(fetch.calls.length, 0);
});

test("a liked count never shows below 1, an unliked one never below 0", async () => {
  const storage = memoryStorage({ [LIKE_KEY]: JSON.stringify({ liked: true, receipt: RECEIPT }) });
  const { likes } = setup({ storage, answers: [counts(0)] });
  await likes.load();
  assert.equal(likes.state.count, 1);
});

test("storage that can't be used still likes and unlikes within this page", async () => {
  const { likes, fetch } = setup({ storage: brokenStorage(), answers: [counts(3), () => json(200, { receipt: RECEIPT, total: 4, week: 4 }), () => json(200, { ok: true, total: 3, week: 3 })] });
  await likes.load();
  await likes.toggle();
  assert.equal(likes.state.liked, true);
  await likes.toggle();
  assert.deepEqual(JSON.parse(String(fetch.calls[2].body)), { receipt: RECEIPT });
  assert.equal(likes.state.liked, false);
});

test("stored junk reads as not liked", async () => {
  for (const raw of ["not json", "null", "[]", JSON.stringify({ liked: true }), JSON.stringify({ liked: true, receipt: "short" })]) {
    const { likes } = setup({ storage: memoryStorage({ [LIKE_KEY]: raw }), answers: [counts(2)] });
    await likes.load();
    assert.equal(likes.state.liked, false, raw);
  }
});

test("the label names the game and the count", () => {
  assert.equal(likeLabel(12), "Like Afterstep, 12 likes");
  assert.equal(likeLabel(1), "Like Afterstep, 1 like");
  assert.equal(likeLabel(0), "Like Afterstep, 0 likes");
});

// ── Open tabs (lab#37) ──────────────────────────────────────────────────────
// Two pages share one storage, as two tabs share localStorage. The page calls
// sync() on a `storage` event for LIKE_KEY; sync() re-reads the stored receipt.
const RECEIPT_B = "fedcba9876543210fedcba9876543210";

test("a like in another tab shows here, +1, and unliking here sends that tab's receipt", async () => {
  const storage = memoryStorage();
  const a = setup({ storage, answers: [counts(12), () => json(200, { receipt: RECEIPT, total: 13, week: 13 })] });
  const b = setup({ storage, answers: [counts(12), () => json(200, { ok: true, total: 12, week: 12 })] });
  await a.likes.load();
  await b.likes.load();
  await a.likes.toggle();
  b.likes.sync();
  assert.deepEqual(b.likes.state, { ready: true, liked: true, count: 13, busy: false, note: "" });
  assert.equal(b.fetch.calls.length, 1, "nothing is asked of the API");
  await b.likes.toggle();
  assert.equal(b.fetch.calls[1].method, "DELETE");
  assert.deepEqual(JSON.parse(String(b.fetch.calls[1].body)), { receipt: RECEIPT });
  a.likes.sync();
  assert.deepEqual(a.likes.state, { ready: true, liked: false, count: 12, busy: false, note: "" });
});

test("sync changes nothing when the liked state is the same, and never re-renders for it", async () => {
  const storage = memoryStorage({ [LIKE_KEY]: JSON.stringify({ liked: true, receipt: RECEIPT }) });
  const { likes, seen, fetch } = setup({ storage, answers: [counts(7), () => json(200, { ok: true, total: 6, week: 0 })] });
  await likes.load();
  const renders = seen.length;
  likes.sync();
  assert.equal(seen.length, renders);
  // Another tab swapped the receipt (unliked and liked again): this page unlikes with the new one.
  storage.setItem(LIKE_KEY, JSON.stringify({ liked: true, receipt: RECEIPT_B }));
  likes.sync();
  assert.deepEqual({ liked: likes.state.liked, count: likes.state.count }, { liked: true, count: 7 });
  assert.equal(seen.length, renders);
  await likes.toggle();
  assert.deepEqual(JSON.parse(String(fetch.calls[1].body)), { receipt: RECEIPT_B });
});

test("a sync clears a leftover note; stored junk from another tab reads as unliked", async () => {
  const storage = memoryStorage();
  const { likes } = setup({ storage, answers: [counts(3), () => json(429, {})] });
  await likes.load();
  await likes.toggle();
  assert.ok(likes.state.note);
  storage.setItem(LIKE_KEY, JSON.stringify({ liked: true, receipt: RECEIPT }));
  likes.sync();
  assert.deepEqual({ liked: likes.state.liked, count: likes.state.count, note: likes.state.note }, { liked: true, count: 4, note: "" });
  storage.setItem(LIKE_KEY, "junk");
  likes.sync();
  assert.deepEqual({ liked: likes.state.liked, count: likes.state.count }, { liked: false, count: 3 });
});

test("a sync before the counts load stays hidden, and the load then shows the stored state", async () => {
  const storage = memoryStorage();
  const { likes, seen } = setup({ storage, answers: [counts(5)] });
  storage.setItem(LIKE_KEY, JSON.stringify({ liked: true, receipt: RECEIPT }));
  likes.sync();
  assert.equal(seen.length, 0);
  await likes.load();
  assert.deepEqual({ ready: likes.state.ready, liked: likes.state.liked, count: likes.state.count }, { ready: true, liked: true, count: 5 });
});

test("a like in flight here isn't disturbed by another tab's; a 409 then shows that tab's like, counted once", async () => {
  let resolve!: (r: Response) => void;
  const storage = memoryStorage();
  const { likes, seen } = setup({ storage, answers: [counts(12), () => new Promise<Response>((r) => (resolve = r))] });
  await likes.load();
  const done = likes.toggle();
  const during = seen.length;
  // The other tab's like lands while this one is on its way.
  storage.setItem(LIKE_KEY, JSON.stringify({ liked: true, receipt: RECEIPT_B }));
  likes.sync();
  assert.equal(seen.length, during, "no re-render while the press is in flight");
  assert.deepEqual({ liked: likes.state.liked, count: likes.state.count, busy: likes.state.busy }, { liked: true, count: 13, busy: true });
  resolve(json(409, { error: "This network already liked it today.", total: 13, week: 1 }));
  await done;
  assert.deepEqual(likes.state, { ready: true, liked: true, count: 13, busy: false, note: "" });
  assert.ok(seen.slice(1).every((s) => s.liked), "never flickers back to unliked after the press");
  assert.deepEqual(kept(storage), { liked: true, receipt: RECEIPT_B }, "the other tab's receipt is kept");
});

test("after a missed sync, a failure with no count settles one step from where it was", async () => {
  let resolve!: (r: Response) => void;
  const storage = memoryStorage();
  const { likes, fetch } = setup({ storage, answers: [counts(12), () => new Promise<Response>((r) => (resolve = r)), counts(13), () => json(200, { ok: true, total: 12, week: 0 })] });
  await likes.load();
  const done = likes.toggle();
  storage.setItem(LIKE_KEY, JSON.stringify({ liked: true, receipt: RECEIPT_B }));
  likes.sync();
  resolve(json(503, { error: "Likes are resting right now." }));
  await done;
  assert.deepEqual(likes.state, { ready: true, liked: true, count: 13, busy: false, note: "" });
  await likes.toggle();
  assert.deepEqual(JSON.parse(String(fetch.calls[3].body)), { receipt: RECEIPT_B });
});

test("an unlike in flight here settles on its own when another tab unlikes first", async () => {
  let resolve!: (r: Response) => void;
  const storage = memoryStorage({ [LIKE_KEY]: JSON.stringify({ liked: true, receipt: RECEIPT }) });
  const { likes, seen } = setup({ storage, answers: [counts(9), () => new Promise<Response>((r) => (resolve = r))] });
  await likes.load();
  const done = likes.toggle();
  storage.removeItem(LIKE_KEY);
  likes.sync();
  assert.deepEqual({ liked: likes.state.liked, count: likes.state.count, busy: likes.state.busy }, { liked: false, count: 8, busy: true });
  resolve(json(404, { error: "That like wasn't found.", total: 8, week: 0 }));
  await done;
  assert.deepEqual(likes.state, { ready: true, liked: false, count: 8, busy: false, note: "" });
  assert.ok(seen.slice(1).every((s) => !s.liked));
});

test("a sync during a press that then goes through keeps this page's result", async () => {
  let resolve!: (r: Response) => void;
  const storage = memoryStorage();
  const { likes } = setup({ storage, answers: [counts(12), () => new Promise<Response>((r) => (resolve = r))] });
  await likes.load();
  const done = likes.toggle();
  storage.setItem(LIKE_KEY, "junk"); // some other write to the key while this one is on its way
  likes.sync();
  resolve(json(200, { receipt: RECEIPT, total: 13, week: 1 }));
  await done;
  assert.deepEqual(likes.state, { ready: true, liked: true, count: 13, busy: false, note: "" });
  assert.deepEqual(kept(storage), { liked: true, receipt: RECEIPT, total: 13 });
});

// ── Races between tabs (lab#68) ─────────────────────────────────────────────

test("a like that lands after another tab's takes itself back, so the server counts one", async () => {
  // Tab B's like landed (stored) while this one was on its way; the server took both.
  let resolve!: (r: Response) => void;
  const storage = memoryStorage();
  const { likes, fetch, seen } = setup({ storage, answers: [
    counts(12),
    () => new Promise<Response>((r) => (resolve = r)),
    () => json(200, { ok: true, total: 13, week: 1 }),
  ] });
  await likes.load();
  const done = likes.toggle();
  storage.setItem(LIKE_KEY, JSON.stringify({ liked: true, receipt: RECEIPT_B, total: 13 }));
  likes.sync();
  resolve(json(200, { receipt: RECEIPT, total: 14, week: 2 }));
  await done;
  assert.equal(fetch.calls[2].method, "DELETE", "takes its own extra like back");
  assert.deepEqual(JSON.parse(String(fetch.calls[2].body)), { receipt: RECEIPT });
  assert.deepEqual(likes.state, { ready: true, liked: true, count: 13, busy: false, note: "" });
  assert.equal(kept(storage).receipt, RECEIPT_B, "the other tab's receipt is kept");
  assert.ok(seen.slice(1).every((s) => s.liked && s.count === 13), "never shows 14 on the way");
});

test("the tab whose like landed first follows the other's take-back to the server's count", async () => {
  // This tab's like landed first (13 stored, server already 14 with the other's). The other
  // tab then took its like back and stored the server's new count with this tab's receipt.
  const storage = memoryStorage();
  const { likes } = setup({ storage, answers: [counts(12), () => json(200, { receipt: RECEIPT, total: 14, week: 2 })] });
  await likes.load();
  await likes.toggle();
  assert.deepEqual({ liked: likes.state.liked, count: likes.state.count }, { liked: true, count: 14 });
  storage.setItem(LIKE_KEY, JSON.stringify({ liked: true, receipt: RECEIPT, total: 13 }));
  likes.sync();
  assert.deepEqual(likes.state, { ready: true, liked: true, count: 13, busy: false, note: "" });
});

test("if taking the extra like back fails, both receipts are kept and one unlike takes back both", async () => {
  let resolve!: (r: Response) => void;
  const storage = memoryStorage();
  const { likes, fetch } = setup({ storage, answers: [
    counts(12),
    () => new Promise<Response>((r) => (resolve = r)),
    () => { throw new TypeError("Failed to fetch"); },
    counts(14),
  ] });
  await likes.load();
  const done = likes.toggle();
  storage.setItem(LIKE_KEY, JSON.stringify({ liked: true, receipt: RECEIPT_B, total: 13 }));
  likes.sync();
  resolve(json(200, { receipt: RECEIPT, total: 14, week: 2 }));
  await done;
  assert.deepEqual(likes.state, { ready: true, liked: true, count: 14, busy: false, note: "" });
  const stored = kept(storage);
  assert.deepEqual([stored.receipt, stored.extra], [RECEIPT_B, [RECEIPT]]);

  // Any tab (here a reload) unlikes both.
  const again = setup({ storage, answers: [counts(14), () => json(200, { ok: true, total: 13, week: 1 }), () => json(200, { ok: true, total: 12, week: 0 })] });
  await again.likes.load();
  assert.deepEqual({ liked: again.likes.state.liked, count: again.likes.state.count }, { liked: true, count: 14 });
  await again.likes.toggle();
  assert.deepEqual(again.fetch.calls.slice(1).map((c) => JSON.parse(String(c.body)).receipt), [RECEIPT_B, RECEIPT]);
  assert.deepEqual(again.likes.state, { ready: true, liked: false, count: 12, busy: false, note: "" });
  assert.deepEqual(kept(storage), { liked: false, total: 12 });
  assert.equal(fetch.calls.length, 4);
});

test("an unlike that takes back only some of this browser's likes stays liked, keeps the rest and says so", async () => {
  const storage = memoryStorage({ [LIKE_KEY]: JSON.stringify({ liked: true, receipt: RECEIPT_B, extra: [RECEIPT] }) });
  const { likes } = setup({ storage, answers: [counts(14), () => json(200, { ok: true, total: 13, week: 1 }), () => json(429, {})] });
  await likes.load();
  await likes.toggle();
  assert.deepEqual({ liked: likes.state.liked, count: likes.state.count }, { liked: true, count: 13 });
  assert.match(likes.state.note, /in a minute/);
  const stored = kept(storage);
  assert.equal(stored.receipt, RECEIPT);
  assert.equal(stored.extra, undefined);
});

test("a 409 that already counted the other tab's like isn't counted again when that like lands", async () => {
  // B's like reached the server first but its answer is slow; this tab's 409 total (13)
  // already includes it. When B's answer lands and is stored, this tab stays on 13.
  const storage = memoryStorage();
  const { likes } = setup({ storage, answers: [counts(12), () => json(409, { error: "This network already liked it today.", total: 13, week: 1 })] });
  await likes.load();
  await likes.toggle();
  assert.deepEqual({ liked: likes.state.liked, count: likes.state.count }, { liked: false, count: 13 });
  assert.ok(likes.state.note);
  storage.setItem(LIKE_KEY, JSON.stringify({ liked: true, receipt: RECEIPT_B, total: 13 }));
  likes.sync();
  assert.deepEqual(likes.state, { ready: true, liked: true, count: 13, busy: false, note: "" });
});

test("a like stores the server's count with its receipt, for the other tabs", async () => {
  const { likes, storage } = setup({ answers: [counts(12), () => json(200, { receipt: RECEIPT, total: 13, week: 1 })] });
  await likes.load();
  await likes.toggle();
  assert.deepEqual(kept(storage), { liked: true, receipt: RECEIPT, total: 13 });
});

test("stored extra receipts that aren't receipts are ignored", async () => {
  const storage = memoryStorage({ [LIKE_KEY]: JSON.stringify({ liked: true, receipt: RECEIPT, extra: ["short", 7, RECEIPT], total: "9" }) });
  const { likes, fetch } = setup({ storage, answers: [counts(5), () => json(200, { ok: true, total: 4, week: 0 })] });
  await likes.load();
  await likes.toggle();
  assert.equal(fetch.calls.length, 2, "one DELETE, for the one real receipt");
  assert.equal(likes.state.count, 4);
});

// ── Unlikes and three-way races (lab#151) ───────────────────────────────────
// `server` answers like the live API and gives each request's answer when the test calls
// its `answer()`, so the races below run in a fixed order. Each tab hears of every other
// tab's writes to the shared storage, as with the browser's `storage` event.
const RECEIPTS = ["a", "b", "c", "d"].map((c) => c.repeat(32));

function openTabs(total: number, held: string[] = []) {
  const server = { total, receipts: [...held], made: 0, holdCounts: false, lose: [] as string[], waiting: [] as { what: string; answer: () => void }[] };
  const tabs: ReturnType<typeof createLikes>[] = [];
  const m = new Map<string, string>();
  if (held.length) m.set(LIKE_KEY, JSON.stringify({ liked: true, receipt: held[0], extra: held.slice(1), total }));
  const open = async () => {
    const changed = (k: string, before: string | undefined) => {
      if (m.get(k) !== before) for (const t of tabs) if (t !== likes) t.sync();
    };
    const storage = {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => { const was = m.get(k); m.set(k, v); changed(k, was); },
      removeItem: (k: string) => { const was = m.get(k); m.delete(k); changed(k, was); },
    };
    const fetch = async (_url: string | URL | Request, init: RequestInit = {}) => {
      if (!init.method) {
        const now = json(200, { afterstep: { total: server.total } });
        return server.holdCounts ? new Promise<Response>((r) => server.waiting.push({ what: "GET", answer: () => r(now) })) : now;
      }
      // The server acts at once; the answer waits for the test.
      let res: Response;
      if (init.method === "POST") {
        const receipt = RECEIPTS[server.made++];
        server.receipts.push(receipt);
        res = json(200, { receipt, total: ++server.total });
      } else if (server.lose.includes(JSON.parse(String(init.body)).receipt)) {
        res = json(503, { error: "Likes are resting right now." }); // and it did nothing
      } else {
        const { receipt } = JSON.parse(String(init.body));
        const had = server.receipts.includes(receipt);
        server.receipts = server.receipts.filter((r) => r !== receipt);
        if (had) server.total--;
        res = json(had ? 200 : 404, { total: server.total });
      }
      return new Promise<Response>((r) => server.waiting.push({ what: init.method!, answer: () => r(res) }));
    };
    const likes = createLikes({ fetch: fetch as typeof globalThis.fetch, storage, api: API, project: "afterstep", onChange: () => {} });
    await likes.load();
    tabs.push(likes);
    return likes;
  };
  /** Answer a waiting request, the oldest unless `at` says otherwise (it must be a `what`), and let the tab act on it. */
  const answer = async (what: string, at = 0) => {
    const [next] = server.waiting.splice(at, 1);
    assert.equal(next?.what, what);
    next!.answer();
    await new Promise((r) => setTimeout(r));
  };
  const show = () => tabs.map((t) => `${t.state.liked ? "liked" : "not"} ${t.state.count}${t.state.busy ? " busy" : ""}${t.state.note && " " + t.state.note}`);
  return { server, open, answer, show, stored: () => kept({ getItem: (k) => m.get(k) ?? null }) };
}

test("unliking two receipts in one tab leaves every tab on the server's count", async () => {
  const { server, open, answer, show, stored } = openTabs(14, [RECEIPTS[0], RECEIPTS[1]]);
  const a = await open();
  await open();
  assert.deepEqual(show(), ["liked 14", "liked 14"]);
  const done = a.toggle();
  await answer("DELETE");
  await answer("DELETE");
  await done;
  assert.equal(server.total, 12);
  assert.deepEqual(show(), ["not 12", "not 12"]);
  assert.deepEqual(stored(), { liked: false, total: 12 });
});

test("a tab that loads during another tab's unlike doesn't count that unlike twice", async () => {
  const { open, answer, show } = openTabs(13, [RECEIPTS[0]]);
  const b = await open();
  const done = b.toggle(); // the server has acted, its answer is still on its way
  await open();
  assert.deepEqual(show(), ["not 12 busy", "liked 12"]);
  await answer("DELETE");
  await done;
  assert.deepEqual(show(), ["not 12", "not 12"]);
});

test("three tabs liking at once: the server and every tab end one higher", async () => {
  const { server, open, answer, show, stored } = openTabs(12);
  const tabs = [await open(), await open(), await open()];
  const done = tabs.map((t) => t.toggle());
  for (const what of ["POST", "POST", "POST", "DELETE", "DELETE"]) await answer(what);
  await Promise.all(done);
  assert.equal(server.total, 13);
  assert.deepEqual(show(), ["liked 13", "liked 13", "liked 13"]);
  assert.deepEqual(stored(), { liked: true, receipt: server.receipts[0], total: 13 });
  // And the one like left can be taken back.
  const undo = tabs[2].toggle();
  await answer("DELETE");
  await undo;
  assert.deepEqual([server.total, server.receipts], [12, []]);
  assert.deepEqual(show(), ["not 12", "not 12", "not 12"]);
});

test("a take-back stores both receipts before its DELETE is sent, so closing the tab then leaves no like behind", async () => {
  const { server, open, answer, stored, show } = openTabs(12);
  const a = await open(), b = await open();
  void b.toggle();
  void a.toggle();
  await answer("POST");
  await answer("POST");
  assert.equal(server.waiting[0].what, "DELETE");
  const { receipt, extra } = stored();
  assert.deepEqual([receipt, ...extra], [RECEIPTS[0], RECEIPTS[1]]);
  assert.equal(show()[1], "liked 13", "the other tab doesn't jump to 14 and back");
  // Tab A closes here, before the server saw its DELETE: another tab takes back both.
  server.receipts = [RECEIPTS[0], RECEIPTS[1]];
  server.total = 14;
  server.waiting = [];
  const done = b.toggle();
  await answer("DELETE");
  await answer("DELETE");
  await done;
  assert.deepEqual([server.total, server.receipts], [12, []]);
  assert.equal(show()[1], "not 12");
});

test("an unlike while another tab's take-back is in flight ends every tab unliked, on the server's count", async () => {
  const { server, open, answer, show, stored } = openTabs(12);
  const a = await open(), b = await open();
  const liking = [b.toggle(), a.toggle()];
  await answer("POST");
  await answer("POST"); // A's like met B's: A's take-back is on its way
  const unliking = b.toggle();
  await answer("DELETE"); // A's take-back
  await answer("DELETE"); // B's own like
  if (server.waiting.length) await answer("DELETE"); // A's like again, if B still held it: a 404
  await Promise.all([...liking, unliking]);
  assert.deepEqual([server.total, server.receipts, server.waiting.length], [12, [], 0]);
  assert.deepEqual(show(), ["not 12", "not 12"]);
  assert.deepEqual(stored(), { liked: false, total: 12 });
});

test("a like that lands during another tab's unlike isn't lost from storage", async () => {
  const { server, open, answer, show, stored } = openTabs(13, [RECEIPTS[3]]);
  const b = await open();
  const unliking = b.toggle();
  // A tab that thinks it isn't liked (it can't have heard yet) likes meanwhile.
  const a = await open();
  a.state.liked = false;
  const liking = a.toggle();
  server.waiting.reverse(); // A's answer comes first
  await answer("POST");
  await answer("DELETE");
  while (server.waiting.length) await answer("DELETE");
  await Promise.all([unliking, liking]);
  const s = stored();
  assert.deepEqual(s.liked ? [s.receipt, ...(s.extra ?? [])] : [], server.receipts, "storage holds exactly the likes the server has");
  assert.deepEqual(show(), Array(2).fill(`${server.receipts.length ? "liked" : "not"} ${server.total}`));
});

test("a partial unlike settles on what another tab did meanwhile, with no note", async () => {
  // A took back R1, and its DELETE of R2 fails; meanwhile B took back R2.
  const [r1, r2] = RECEIPTS;
  const { server, open, answer, show, stored } = openTabs(14, [r1, r2]);
  const a = await open(), b = await open();
  const ofA = a.toggle();
  server.lose = [r2];
  await answer("DELETE"); // R1 gone, 13; A's DELETE of R2 is out, and lost
  server.lose = [];
  assert.deepEqual(show(), ["not 13 busy", "liked 13"]);
  const ofB = b.toggle();
  await answer("DELETE", 1); // B's DELETE of R2: 12
  await ofB;
  await answer("DELETE"); // A hears that its own failed
  await ofA;
  assert.deepEqual([server.total, server.receipts], [12, []]);
  assert.deepEqual(stored(), { liked: false, total: 12 });
  assert.deepEqual(show(), ["not 12", "not 12"]);
});

test("a take-back that fails keeps the count another tab stored meanwhile, not its own older one", async () => {
  const { server, open, answer, show, stored } = openTabs(12);
  const tabs = [await open(), await open(), await open()];
  const done = tabs.map((t) => t.toggle());
  server.lose = [RECEIPTS[2]];
  server.holdCounts = true; // the re-count is not what this test is about: it never comes
  for (const what of ["POST", "POST", "POST", "DELETE", "DELETE"]) await answer(what);
  assert.equal(server.total, 14);
  assert.deepEqual(show(), ["liked 14", "liked 14", "liked 14"]);
  assert.deepEqual(stored(), { liked: true, receipt: RECEIPTS[0], extra: [RECEIPTS[2]], total: 14 });
  while (server.waiting.length) await answer("GET");
  await Promise.all(done);
  assert.deepEqual(show(), ["liked 14", "liked 14", "liked 14"]);
});

test("an older count that arrives late is ignored (crossed answers)", async () => {
  // B's and C's take-backs reach the server as 14, then 13, but are answered the other way round.
  const { server, open, answer, show, stored } = openTabs(12);
  const tabs = [await open(), await open(), await open()];
  const done = tabs.map((t) => t.toggle());
  for (const what of ["POST", "POST", "POST"]) await answer(what);
  await answer("DELETE", 1);
  await answer("DELETE");
  await Promise.all(done);
  assert.equal(server.total, 13);
  assert.deepEqual(show(), ["liked 13", "liked 13", "liked 13"]);
  assert.deepEqual(stored(), { liked: true, receipt: RECEIPTS[0], total: 13 });
});

test("a count asked for before another tab's like, but answered after it, is asked for again", async () => {
  const { server, open, answer, show } = openTabs(12);
  const b = await open();
  server.holdCounts = true;
  const opening = open(); // its count, 12, is on its way
  await new Promise((r) => setTimeout(r));
  const liking = b.toggle();
  await answer("POST", 1); // B's like lands first: 13
  await liking;
  await answer("GET");
  await answer("GET");
  await opening;
  assert.deepEqual(show(), ["liked 13", "liked 13"]);
});

test("a like another tab stored just before a press here, but heard of during it, isn't missed", async () => {
  const storage = memoryStorage();
  const { likes } = setup({ storage, answers: [counts(12), () => json(503, {}), counts(13)] });
  await likes.load();
  storage.setItem(LIKE_KEY, JSON.stringify({ liked: true, receipt: RECEIPT_B, total: 13 }));
  const done = likes.toggle();
  likes.sync(); // the storage event, late
  await done;
  assert.deepEqual(likes.state, { ready: true, liked: true, count: 13, busy: false, note: "" });
});
