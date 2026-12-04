import test from "node:test";
import assert from "node:assert/strict";
import {
  buildNerdStatsRows,
  createBufferThroughputEstimator,
  formatBitsPerSecond,
  normalizeProgressFraction,
  readEngineBandwidthBps,
  renderNerdStatsRows,
  resolveDownloadProgress
} from "./playerNerdStatsModel.js";

const ALL = {
  networkSpeed: true,
  downloadProgress: true,
  playbackDetails: true,
  speedTestButton: true
};
const byKey = (rows) => Object.fromEntries(rows.map((row) => [row.key, row.value]));

test("formats bit rates", () => {
  assert.equal(formatBitsPerSecond(850_000), "850 kbps");
  assert.equal(formatBitsPerSecond(42_300_000), "42.3 Mbps");
  assert.equal(formatBitsPerSecond(1_250_000_000), "1.25 Gbps");
  assert.equal(formatBitsPerSecond(0), "");
  assert.equal(formatBitsPerSecond("nope"), "");
});

test("torrent progress accepts 0..1 and 0..100", () => {
  assert.equal(normalizeProgressFraction(0.25), 0.25);
  assert.equal(normalizeProgressFraction(40), 0.4);
  assert.equal(normalizeProgressFraction(-1), null);
  assert.equal(normalizeProgressFraction(null), null);
});

test("reads bandwidth from each engine in bits per second", () => {
  assert.equal(
    readEngineBandwidthBps({
      isUsingAvPlay: () => true,
      getAvPlayStreamingProperty: () => "12000000"
    }),
    12_000_000
  );
  assert.equal(
    readEngineBandwidthBps({ isUsingAvPlay: () => false, hlsInstance: { bandwidthEstimate: 5e6 } }),
    5e6
  );
  assert.equal(
    readEngineBandwidthBps({
      isUsingAvPlay: () => false,
      dashInstance: { getAverageThroughput: () => 8000 }
    }),
    8_000_000
  );
  assert.equal(
    readEngineBandwidthBps({ isUsingAvPlay: () => true, getAvPlayStreamingProperty: () => "" }),
    null
  );
  assert.equal(
    readEngineBandwidthBps({
      isUsingAvPlay: () => true,
      getAvPlayStreamingProperty: () => {
        throw new Error("bridge");
      }
    }),
    null
  );
  assert.equal(readEngineBandwidthBps({ isUsingAvPlay: () => false }), null);
});

test("estimates native throughput from buffer growth and file bitrate", () => {
  const estimator = createBufferThroughputEstimator({ smoothing: 1 });
  const bitrateBps = 10e6;
  assert.equal(estimator.sample({ nowMs: 0, bufferedEndSeconds: 10, bitrateBps }), null);
  // 4 s of media buffered in 1 s at 10 Mbps -> 40 Mbps.
  assert.equal(estimator.sample({ nowMs: 1000, bufferedEndSeconds: 14, bitrateBps }), 40e6);
  // A seek back resets the baseline and keeps the last estimate.
  assert.equal(estimator.sample({ nowMs: 2000, bufferedEndSeconds: 3, bitrateBps }), 40e6);
  // A forward jump far beyond what a network could fetch is ignored.
  assert.equal(estimator.sample({ nowMs: 3000, bufferedEndSeconds: 900, bitrateBps }), 40e6);
  assert.equal(estimator.sample({ nowMs: 4000, bufferedEndSeconds: 902, bitrateBps }), 20e6);
  // Without a known bitrate there is nothing to estimate from.
  const unknown = createBufferThroughputEstimator();
  unknown.sample({ nowMs: 0, bufferedEndSeconds: 1, bitrateBps: null });
  assert.equal(unknown.sample({ nowMs: 1000, bufferedEndSeconds: 5, bitrateBps: null }), null);
});

test("download progress prefers torrent stats, then the buffer, then AVPlay buffering", () => {
  assert.deepEqual(
    resolveDownloadProgress({
      torrentProgress: 55,
      bufferedEndSeconds: 120,
      currentSeconds: 100,
      durationSeconds: 1000
    }),
    { fraction: 0.55, aheadSeconds: 20, source: "torrent" }
  );
  assert.deepEqual(
    resolveDownloadProgress({
      bufferedEndSeconds: 250,
      currentSeconds: 200,
      durationSeconds: 1000
    }),
    { fraction: 0.25, aheadSeconds: 50, source: "buffer" }
  );
  assert.equal(resolveDownloadProgress({ avplayBufferingPercent: 30 }).bufferingPercent, 30);
  assert.equal(resolveDownloadProgress({}).source, "none");
});

test("builds the rows the options ask for", () => {
  const rows = byKey(
    buildNerdStatsRows(
      {
        bandwidthBps: 24e6,
        bandwidthEstimated: true,
        download: { fraction: 0.42, aheadSeconds: 75 },
        engine: "native-file",
        videoWidth: 3840,
        videoHeight: 2160,
        fileBitrateBps: 18e6,
        droppedFrames: 3,
        totalFrames: 9000,
        speedTest: { state: "done", downloadMbps: 312.4, latencyMs: 14.2 }
      },
      ALL
    )
  );
  assert.deepEqual(rows, {
    network: "~24.0 Mbps",
    downloaded: "42%",
    ahead: "1m 15s",
    engine: "native-file",
    resolution: "3840×2160",
    bitrate: "18.0 Mbps",
    dropped: "3 / 9000",
    speedTest: "312.4 Mbps · 14 ms"
  });
});

test("shows torrent speed and peers, and placeholders when nothing is known", () => {
  const torrent = byKey(
    buildNerdStatsRows(
      { torrentDownloadBytesPerSecond: 2_500_000, torrentPeers: 12, torrentSeeds: 4 },
      { networkSpeed: true }
    )
  );
  assert.deepEqual(torrent, { network: "20.0 Mbps", peers: "12 (4 seeds)" });
  const empty = byKey(
    buildNerdStatsRows({ download: { fraction: null, aheadSeconds: null } }, ALL)
  );
  assert.deepEqual(empty, { network: "—", downloaded: "—" });
});

test("speed test row follows the test state and hides when the button is off", () => {
  const running = byKey(
    buildNerdStatsRows({ speedTest: { state: "download" } }, { speedTestButton: true })
  );
  assert.equal(running.speedTest, "Measuring download…");
  const failed = byKey(
    buildNerdStatsRows(
      { speedTest: { state: "error", error: "HTTP 403" } },
      { speedTestButton: true }
    )
  );
  assert.equal(failed.speedTest, "Failed: HTTP 403");
  assert.deepEqual(buildNerdStatsRows({ speedTest: { state: "done", downloadMbps: 1 } }, {}), []);
});

test("escapes row text", () => {
  const html = renderNerdStatsRows([{ key: "x", label: "<b>", value: 'a"&' }]);
  assert.ok(html.includes("&lt;b&gt;"));
  assert.ok(html.includes("a&quot;&amp;"));
});
