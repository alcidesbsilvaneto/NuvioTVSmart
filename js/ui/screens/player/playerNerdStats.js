import { PlayerController } from "../../../core/player/playerController.js";
import { PlayerSettingsStore } from "../../../data/local/playerSettingsStore.js";
import { runNetworkSpeedTest } from "../../../core/network/networkSpeedTestService.js";
import { I18n } from "../../../i18n/index.js";
import {
  buildNerdStatsRows,
  createBufferThroughputEstimator,
  isSpeedTestRunning,
  readEngineBandwidthBps,
  renderNerdStatsRows,
  resolveDownloadProgress
} from "./playerNerdStatsModel.js";

const REFRESH_INTERVAL_MS = 1000;
const TORRENT_STATS_INTERVAL_MS = 2000;

const translate = (key, fallback) => I18n.t(key, {}, { fallback });

export function readNerdStatsOptions(settings = PlayerSettingsStore.get()) {
  const enabled = settings?.nerdStatsEnabled === true;
  return {
    enabled,
    networkSpeed: enabled && settings.nerdStatsNetworkSpeed !== false,
    downloadProgress: enabled && settings.nerdStatsDownloadProgress !== false,
    playbackDetails: enabled && settings.nerdStatsPlaybackDetails !== false,
    speedTestButton: enabled && settings.nerdStatsSpeedTestButton !== false
  };
}

function positive(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

export const NerdStatsMethods = {
  isNerdStatsSpeedTestButtonVisible() {
    return readNerdStatsOptions().speedTestButton;
  },

  shouldShowNerdStats(options = readNerdStatsOptions()) {
    return Boolean(
      options.enabled &&
      this.uiRefs?.nerdStats &&
      !this.isExternalFrameMode?.() &&
      !this.isStartupErrorVisible?.() &&
      !this.isPostPlayVisible?.() &&
      // The parental guide uses the same corner for a few seconds at start.
      this.uiRefs?.parentalGuide?.classList?.contains("hidden") !== false
    );
  },

  getNerdStatsFileBitrateBps(durationSeconds) {
    const stream = this.getCurrentStreamCandidate?.() || {};
    const raw = stream.raw || {};
    const size = positive(
      stream.behaviorHints?.videoSize ??
        raw.behaviorHints?.videoSize ??
        stream.videoSize ??
        raw.videoSize
    );
    const duration = positive(durationSeconds);
    return size && duration ? (size * 8) / duration : null;
  },

  refreshNerdStatsTorrentSnapshot() {
    if (!this.currentEngineFsStream) {
      this.nerdStatsTorrentSnapshot = null;
      return;
    }
    const now = Date.now();
    if (
      this.nerdStatsTorrentFetchInFlight ||
      now - Number(this.nerdStatsTorrentFetchedAt || 0) < TORRENT_STATS_INTERVAL_MS
    ) {
      return;
    }
    this.nerdStatsTorrentFetchInFlight = true;
    this.nerdStatsTorrentFetchedAt = now;
    const mountToken = this.playerMountToken;
    void Promise.resolve(this.fetchCurrentEngineFsStats?.({ timeoutMs: 1500 }))
      .then((stats) => {
        if (this.playerMountToken !== mountToken) return;
        this.nerdStatsTorrentSnapshot = stats
          ? this.getEngineFsStallSnapshot?.(stats) || null
          : null;
      })
      .catch(() => {
        if (this.playerMountToken === mountToken) this.nerdStatsTorrentSnapshot = null;
      })
      .finally(() => {
        this.nerdStatsTorrentFetchInFlight = false;
      });
  },

  collectNerdStats(options) {
    const controller = PlayerController;
    const stats = { speedTest: this.nerdStatsSpeedTest || null };
    const usingAvPlay = Boolean(controller.isUsingAvPlay?.());
    const current = Number(this.getPlaybackCurrentSeconds?.() || 0);
    const duration = Number(this.getPlaybackDurationSeconds?.() || 0);
    const bufferedEnd = this.getPlaybackBufferedSeconds?.();
    const fileBitrateBps = this.getNerdStatsFileBitrateBps(duration);

    if (options.networkSpeed || options.downloadProgress) {
      this.refreshNerdStatsTorrentSnapshot();
    }
    const torrent = this.currentEngineFsStream ? this.nerdStatsTorrentSnapshot : null;

    if (options.networkSpeed) {
      if (torrent) {
        stats.torrentDownloadBytesPerSecond = Math.max(0, Number(torrent.downloadSpeed) || 0);
        const peers = Number(torrent.peers);
        stats.torrentPeers = Number.isFinite(peers) ? Math.max(0, Math.trunc(peers)) : null;
        const seeds = Number(torrent.seeds);
        stats.torrentSeeds =
          torrent.seeds != null && Number.isFinite(seeds) ? Math.max(0, Math.trunc(seeds)) : null;
      } else {
        const engineBps = readEngineBandwidthBps(controller);
        if (engineBps != null) {
          stats.bandwidthBps = engineBps;
        } else if (!usingAvPlay) {
          if (!this.nerdStatsThroughputEstimator)
            this.nerdStatsThroughputEstimator = createBufferThroughputEstimator();
          const estimate = this.nerdStatsThroughputEstimator.sample({
            nowMs: Date.now(),
            bufferedEndSeconds: bufferedEnd,
            bitrateBps: fileBitrateBps
          });
          if (estimate != null) {
            stats.bandwidthBps = Math.max(0, estimate);
            stats.bandwidthEstimated = true;
          }
        }
      }
    }

    if (options.downloadProgress) {
      stats.download = resolveDownloadProgress({
        torrentProgress: torrent ? torrent.progress : null,
        bufferedEndSeconds: bufferedEnd,
        currentSeconds: current,
        durationSeconds: duration,
        avplayBufferingPercent: usingAvPlay ? controller.avplayBufferingProgress : null
      });
    }

    if (options.playbackDetails) {
      stats.engine = controller.playbackEngine || (usingAvPlay ? "AVPlay" : "HTML5");
      const dimensions = usingAvPlay ? controller.getAvPlayVideoDimensions?.() : null;
      const video = controller.video;
      stats.videoWidth = positive(dimensions?.width || video?.videoWidth);
      stats.videoHeight = positive(dimensions?.height || video?.videoHeight);
      stats.fileBitrateBps = fileBitrateBps;
      if (!usingAvPlay && typeof video?.getVideoPlaybackQuality === "function") {
        try {
          const quality = video.getVideoPlaybackQuality();
          stats.droppedFrames = Number(quality?.droppedVideoFrames) || 0;
          stats.totalFrames = Number(quality?.totalVideoFrames) || 0;
        } catch (_) {
          // Not every TV engine implements playback quality.
        }
      }
    }
    return stats;
  },

  refreshNerdStats({ force = false } = {}) {
    const node = this.uiRefs?.nerdStats;
    if (!node) {
      return;
    }
    const options = readNerdStatsOptions();
    const visible = this.shouldShowNerdStats(options);
    if (!visible) {
      if (this.nerdStatsVisible !== false) {
        node.classList.add("hidden");
        node.setAttribute("aria-hidden", "true");
        this.nerdStatsVisible = false;
      }
      this.nerdStatsThroughputEstimator?.reset?.();
      return;
    }
    const now = Date.now();
    if (!force && now - Number(this.nerdStatsRefreshedAt || 0) < REFRESH_INTERVAL_MS) {
      return;
    }
    this.nerdStatsRefreshedAt = now;
    const rows = buildNerdStatsRows(this.collectNerdStats(options), options, translate);
    const markup = rows.length
      ? `<div class="player-nerd-stats-title">${translate("player_nerd_stats_title", "Nerd stats")}</div>${renderNerdStatsRows(rows)}`
      : "";
    if (markup !== this.nerdStatsMarkup) {
      node.innerHTML = markup;
      this.nerdStatsMarkup = markup;
    }
    const shouldShow = Boolean(markup);
    if (this.nerdStatsVisible !== shouldShow) {
      node.classList.toggle("hidden", !shouldShow);
      node.setAttribute("aria-hidden", shouldShow ? "false" : "true");
      this.nerdStatsVisible = shouldShow;
    }
  },

  startPlayerSpeedTest() {
    if (isSpeedTestRunning(this.nerdStatsSpeedTest?.state)) {
      return;
    }
    this.nerdStatsSpeedTestAbort?.abort?.();
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    this.nerdStatsSpeedTestAbort = controller;
    const mountToken = this.playerMountToken;
    const isCurrent = () =>
      this.playerMountToken === mountToken && this.nerdStatsSpeedTestAbort === controller;
    this.nerdStatsSpeedTest = { state: "latency" };
    this.refreshNerdStats({ force: true });
    void runNetworkSpeedTest({
      signal: controller?.signal || null,
      onPhase: (phase) => {
        if (!isCurrent()) return;
        this.nerdStatsSpeedTest = { state: phase };
        this.refreshNerdStats({ force: true });
      }
    })
      .then((result) => {
        if (!isCurrent()) return;
        const error = String(result?.error || "");
        this.nerdStatsSpeedTest = error
          ? { state: "error", error }
          : {
              state: "done",
              downloadMbps: Number(result?.downloadMbps) || 0,
              latencyMs: Number(result?.latencyMs) || 0
            };
      })
      .catch((error) => {
        if (!isCurrent()) return;
        this.nerdStatsSpeedTest = { state: "error", error: String(error?.message || error || "") };
      })
      .finally(() => {
        if (this.nerdStatsSpeedTestAbort === controller) {
          this.nerdStatsSpeedTestAbort = null;
        }
        if (this.playerMountToken === mountToken) {
          this.refreshNerdStats({ force: true });
        }
      });
  },

  cleanupNerdStats() {
    this.nerdStatsSpeedTestAbort?.abort?.();
    this.nerdStatsSpeedTestAbort = null;
    this.nerdStatsSpeedTest = null;
    this.nerdStatsTorrentSnapshot = null;
    this.nerdStatsTorrentFetchedAt = 0;
    this.nerdStatsThroughputEstimator = null;
    this.nerdStatsMarkup = "";
    this.nerdStatsVisible = undefined;
    this.nerdStatsRefreshedAt = 0;
  }
};
