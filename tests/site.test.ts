// Crawlers and unknown addresses: a real robots.txt and sitemap, and the 404 page (not the game with a 200)
// for an address that isn't there. Routes are in the hash (#/puzzle/…), so no path needs the game.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("unknown paths get the 404 page, not the game", () => {
  const wrangler = read("wrangler.jsonc");
  assert.match(wrangler, /"not_found_handling":\s*"404-page"/);
  assert.doesNotMatch(wrangler, /single-page-application/);
  const page = read("web/404.html");
  assert.match(page, /<meta name="robots" content="noindex" \/>/);
  assert.match(page, /class="bl-nav bl-nav--flow"/);
  assert.match(page, /class="bl-footer bl-footer--compact"/);
  assert.match(page, /Nothing here\./);
  assert.match(read("package.json"), /vite build web --config web\/vite\.404\.config\.ts/);
});

test("robots.txt points at the sitemap, which lists the game", () => {
  assert.equal(read("web/public/robots.txt"), "User-agent: *\nAllow: /\nSitemap: https://afterstep.brightloopapps.com/sitemap.xml\n");
  assert.match(read("web/public/sitemap.xml"), /<loc>https:\/\/afterstep\.brightloopapps\.com\/<\/loc>/);
});
