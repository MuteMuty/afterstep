// The like button's logic (lab#17), kept free of the DOM so tests/likes.test.ts
// can run it in Node. Counts come from the lab hub's like API. This browser keeps
// only its own receipt (to take the like back on any later day): no cookies, and
// nothing about the visitor is sent. Every open tab shares that receipt, and the
// page calls sync() when another tab changes it (lab#37). A tab stores the server's
// count with the receipt, so the others show that count rather than guess (lab#68).

export const LIKE_KEY = "afterstep:like";
const RECEIPT = /^[0-9a-f]{32}$/;

export type LikeState = {
  /** The counts loaded: the button may show. Until then (or if they never load) it stays hidden. */
  ready: boolean;
  liked: boolean;
  count: number;
  /** A like or unlike is on its way. */
  busy: boolean;
  /** A short note after a like or unlike didn't go through; "" otherwise. */
  note: string;
};

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Options = {
  fetch: typeof fetch;
  storage: Store | null;
  /** The lab hub's origin, e.g. "https://lab.brightloopapps.com". */
  api: string;
  project: string;
  onChange: (state: LikeState) => void;
  /** Give up on a request after this long. */
  timeoutMs?: number;
};

export const likeLabel = (n: number) => `Like Afterstep, ${n} ${n === 1 ? "like" : "likes"}`;

const NOTES = {
  409: "Someone on this network already liked it today. Thank you!",
  429: "That's a lot of taps. Try again in a minute.",
  other: "That didn't go through. Try again later.",
};
const noteFor = (status: number) => (status === 409 || status === 429 ? NOTES[status] : NOTES.other);

const isReceipt = (r: unknown): r is string => typeof r === "string" && RECEIPT.test(r);
const num = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? n : null);

/** This browser's like: its receipts (more than one only if two tabs' likes both went
 *  through and the extra couldn't be taken back), and the server's count when it was stored. */
function readStored(storage: Store | null): { receipts: string[]; total: number | null } {
  try {
    const v = JSON.parse(storage?.getItem(LIKE_KEY) ?? "null");
    if (!v || v.liked !== true || !isReceipt(v.receipt)) return { receipts: [], total: null };
    const extra: string[] = Array.isArray(v.extra) ? v.extra.filter((r: unknown) => isReceipt(r) && r !== v.receipt) : [];
    return { receipts: [v.receipt, ...extra], total: num(v.total) };
  } catch {
    return { receipts: [], total: null };
  }
}

export function createLikes({ fetch, storage, api, project, onChange, timeoutMs = 6000 }: Options) {
  const state: LikeState = { ready: false, liked: false, count: 0, busy: false, note: "" };
  // This page's copy of the receipts, so a like can be taken back even where storage can't be used.
  let receipts = readStored(storage).receipts;
  // Another tab changed the stored like while a press here was on its way.
  let missed = false;

  const set = (next: Partial<LikeState>) => {
    Object.assign(state, next);
    state.count = Math.max(state.liked ? 1 : 0, state.count);
    if (state.ready) onChange(state);
  };
  const remember = (rs: string[], total: number | null) => {
    receipts = rs;
    try {
      if (rs.length) storage?.setItem(LIKE_KEY, JSON.stringify({ liked: true, receipt: rs[0], ...(rs.length > 1 && { extra: rs.slice(1) }), ...(total !== null && { total }) }));
      else storage?.removeItem(LIKE_KEY);
    } catch {}
  };
  // Never sends cookies; gives up when the API is slow.
  const call = (path: string, init: RequestInit = {}) =>
    fetch(`${api}/api/likes${path}`, { ...init, credentials: "omit", signal: AbortSignal.timeout(timeoutMs) });
  // One POST or DELETE for this project. Status 0: no answer.
  const ask = async (init: RequestInit) => {
    try {
      const r = await call(`/${project}`, init);
      return { status: r.status, data: (await r.json().catch(() => null)) as unknown };
    } catch {
      return { status: 0, data: null as unknown };
    }
  };
  const unlike = (receipt: string) =>
    ask({ method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ receipt }) });
  const gone = (status: number) => status === 200 || status === 404; // 404: that like is already gone
  const total = (data: unknown) => num((data as { total?: unknown } | null)?.total);

  /** Load the counts. Asked quietly: while the hub's likes are resting it answers 204, not an error. */
  async function load() {
    try {
      const r = await call("?quiet=1");
      if (r.status !== 200) return;
      const n = total((await r.json())?.[project]);
      if (n === null) return;
      receipts = readStored(storage).receipts;
      set({ ready: true, liked: receipts.length > 0, count: n });
    } catch {}
  }

  /** Like, or unlike with the stored receipts. Shows the result right away and settles on the server's count. */
  async function toggle() {
    if (!state.ready || state.busy) return;
    const wasLiked = state.liked;
    const before = state.count;
    const sent = receipts;
    missed = false;
    set({ liked: !wasLiked, count: before + (wasLiked ? -1 : 1), busy: true, note: "" });
    let status = 0;
    let n: number | null = null;
    if (wasLiked && sent.length) {
      // Take back every like this browser holds.
      const kept: string[] = [];
      for (const r of sent) {
        const res = await unlike(r);
        n = total(res.data) ?? n;
        if (!gone(res.status)) {
          kept.push(r);
          status = res.status;
        }
      }
      if (kept.length < sent.length) {
        remember(kept, n);
        set(kept.length
          ? { liked: true, count: n ?? before - (sent.length - kept.length), busy: false, note: noteFor(status) }
          : { liked: false, count: n ?? before - 1, busy: false });
        missed = false;
        return;
      }
    } else {
      const res = await ask({ method: "POST" });
      status = res.status;
      n = total(res.data);
      const mine = (res.data as { receipt?: unknown } | null)?.receipt;
      if (status === 200 && typeof mine === "string") {
        const theirs = readStored(storage).receipts;
        if (!theirs.length || theirs.includes(mine)) {
          remember([mine], n);
          set({ liked: true, count: n ?? before + 1, busy: false });
        } else {
          // Another tab's like landed while this one was on its way, and the server took both:
          // take this one back so the browser holds one like. If that doesn't go through, keep
          // both receipts so an unlike takes back both. Either way, store the server's count
          // so the other tab shows it too.
          const back = await unlike(mine);
          if (gone(back.status)) n = total(back.data) ?? (n === null ? null : n - 1);
          // Read again: the other tab may have unliked meanwhile.
          const keep = gone(back.status) ? readStored(storage).receipts : [...readStored(storage).receipts, mine];
          remember(keep, n);
          set({ liked: keep.length > 0, count: n ?? before + (keep.length ? 1 : 0), busy: false });
        }
        missed = false;
        return;
      }
    }
    const now = readStored(storage).receipts;
    if (missed && !!now.length !== wasLiked) {
      // It didn't go through, but another tab's like or unlike did meanwhile: show that one,
      // on the server's count if it sent one (it already includes that tab's change).
      receipts = now;
      set({ liked: !wasLiked, count: n ?? before + (wasLiked ? -1 : 1), busy: false });
    } else {
      if (missed && now.length) receipts = now;
      set({ liked: wasLiked, count: n ?? before, busy: false, note: noteFor(status) });
    }
    missed = false;
  }

  /** Another tab liked or unliked (a `storage` event for LIKE_KEY): show it here too, on the
   *  server's count that tab stored, or with that tab's change to the count if it stored none.
   *  A press on its way here isn't disturbed; it catches up when it settles. */
  function sync() {
    if (state.busy) {
      missed = true;
      return;
    }
    const stored = readStored(storage);
    receipts = stored.receipts;
    const liked = receipts.length > 0;
    if (!state.ready) return;
    if (liked !== state.liked) set({ liked, count: stored.total ?? state.count + (liked ? 1 : -1), note: "" });
    else if (stored.total !== null && stored.total !== state.count) set({ count: stored.total });
  }

  return { state, load, toggle, sync };
}
