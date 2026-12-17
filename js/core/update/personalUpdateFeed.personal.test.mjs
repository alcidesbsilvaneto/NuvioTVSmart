import test from "node:test";
import assert from "node:assert/strict";
import { getLatestAppUpdate, parseWebosPackage, updateFeedUrl } from "./appUpdateService.js";

const HASH = "cd".repeat(32);
const FEED = "http://192.168.0.8:8787/latest.json";
const LOCAL = "http://192.168.0.8:8787/NuvioTV-webOS-1.6.2.ipk";
const OFFICIAL =
  "https://github.com/NuvioMedia/NuvioTVSmart/releases/download/1.6.2/NuvioTV-webOS-1.6.2.ipk";

async function withFeed(url, run) {
  const previous = globalThis.__NUVIO_ENV__;
  globalThis.__NUVIO_ENV__ = url ? { NUVIO_UPDATE_FEED_URL: url } : {};
  try {
    return await run();
  } finally {
    globalThis.__NUVIO_ENV__ = previous;
  }
}

const release = (url) => ({
  tag_name: "1.6.2",
  name: "1.6.2",
  draft: false,
  prerelease: false,
  assets: [{ name: "NuvioTV-webOS-1.6.2.ipk", browser_download_url: url, digest: `sha256:${HASH}` }]
});

test("without a feed the updater keeps upstream's release and URL rule", () =>
  withFeed("", () => {
    assert.equal(updateFeedUrl(), "");
    assert.equal(parseWebosPackage(release(OFFICIAL), "1.6.2").sha256, HASH);
    assert.equal(parseWebosPackage(release(LOCAL), "1.6.2"), null);
  }));

test("with a feed only packages from the feed's own origin are accepted", () =>
  withFeed(FEED, () => {
    assert.equal(updateFeedUrl(), FEED);
    assert.deepEqual(parseWebosPackage(release(LOCAL), "1.6.2"), { url: LOCAL, sha256: HASH });
    assert.equal(parseWebosPackage(release(OFFICIAL), "1.6.2"), null);
    assert.equal(
      parseWebosPackage(release("http://192.168.0.8:9999/NuvioTV-webOS-1.6.2.ipk"), "1.6.2"),
      null
    );
    assert.equal(parseWebosPackage(release("not a url"), "1.6.2"), null);
  }));

test("the update check reads the feed instead of GitHub", () =>
  withFeed(FEED, async () => {
    const seen = [];
    const fetchImpl = async (url) => {
      seen.push(url);
      return { ok: true, json: async () => release(LOCAL) };
    };
    const update = await getLatestAppUpdate({ currentVersion: "1.6.0", fetchImpl });
    assert.equal(update.tag, "1.6.2");
    assert.equal(update.webosPackage.url, LOCAL);
    assert.equal(await getLatestAppUpdate({ currentVersion: "1.6.2", fetchImpl }), null);
    assert.deepEqual(seen, [FEED, FEED]);
  }));
