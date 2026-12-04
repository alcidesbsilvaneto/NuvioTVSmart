// Pure helpers for the player "nerd stats" panel. No DOM or platform imports,
// so the node tests can load this file directly.

const finite = (value) => {
  if (value == null || value === "") {
    return null;
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

const positive = (value) => {
  const number = finite(value);
  return number != null && number > 0 ? number : null;
};

export function formatBitsPerSecond(bps) {
  const value = positive(bps);
  if (value == null) {
    return "";
  }
  if (value >= 1e9) {
    return `${(value / 1e9).toFixed(2)} Gbps`;
  }
  if (value >= 1e6) {
    return `${(value / 1e6).toFixed(1)} Mbps`;
  }
  return `${Math.round(value / 1e3)} kbps`;
}

export function formatPercent(fraction) {
  const value = finite(fraction);
  if (value == null) {
    return "";
  }
  const percent = Math.max(0, Math.min(100, value * 100));
  return `${percent >= 10 || percent === 0 ? Math.round(percent) : percent.toFixed(1)}%`;
}

export function formatSecondsShort(seconds) {
  const value = finite(seconds);
  if (value == null || value < 0) {
    return "";
  }
  if (value < 60) {
    return `${value.toFixed(value < 10 ? 1 : 0)} s`;
  }
  const minutes = Math.floor(value / 60);
  const rest = Math.round(value % 60);
  return `${minutes}m ${String(rest).padStart(2, "0")}s`;
}

// Torrent stats report progress as 0..1 or 0..100.
export function normalizeProgressFraction(progress) {
  const value = finite(progress);
  if (value == null || value < 0) {
    return null;
  }
  if (value <= 1) {
    return value;
  }
  return value <= 100 ? value / 100 : null;
}

// Bandwidth the active engine reports, in bits per second.
export function readEngineBandwidthBps(controller) {
  if (!controller) {
    return null;
  }
  try {
    if (controller.isUsingAvPlay?.()) {
      return positive(controller.getAvPlayStreamingProperty?.("CURRENT_BANDWIDTH"));
    }
    const hls = controller.hlsInstance;
    if (hls) {
      return positive(hls.bandwidthEstimate);
    }
    const dash = controller.dashInstance;
    if (dash && typeof dash.getAverageThroughput === "function") {
      // dash.js returns kbit/s.
      const kbps = positive(dash.getAverageThroughput("video"));
      return kbps == null ? null : kbps * 1000;
    }
  } catch (_) {
    // Engine getters are best effort; a throw means "unknown".
  }
  return null;
}

// Native <video> players expose no throughput. Estimate it from how fast the
// buffered end grows, times the file bitrate (size * 8 / duration).
export function createBufferThroughputEstimator({ smoothing = 0.35, maxGapMs = 6000 } = {}) {
  let last = null;
  let estimateBps = null;
  return {
    sample({ nowMs, bufferedEndSeconds, bitrateBps }) {
      const now = finite(nowMs);
      const end = finite(bufferedEndSeconds);
      const bitrate = positive(bitrateBps);
      if (now == null || end == null || bitrate == null) {
        last = null;
        return estimateBps;
      }
      if (!last || now - last.now > maxGapMs || end < last.end) {
        // First sample, a stall in sampling, or a seek that moved the buffer back.
        last = { now, end };
        return estimateBps;
      }
      const elapsedSeconds = (now - last.now) / 1000;
      if (elapsedSeconds <= 0) {
        return estimateBps;
      }
      const grownSeconds = end - last.end;
      // A forward seek can jump the buffered end far ahead; ignore those samples.
      if (grownSeconds > elapsedSeconds * 200) {
        last = { now, end };
        return estimateBps;
      }
      const instant = (grownSeconds / elapsedSeconds) * bitrate;
      estimateBps =
        estimateBps == null ? instant : estimateBps + smoothing * (instant - estimateBps);
      last = { now, end };
      return estimateBps;
    },
    reset() {
      last = null;
      estimateBps = null;
    }
  };
}

export function resolveDownloadProgress({
  torrentProgress = null,
  bufferedEndSeconds = null,
  currentSeconds = null,
  durationSeconds = null,
  avplayBufferingPercent = null
} = {}) {
  const torrentFraction = normalizeProgressFraction(torrentProgress);
  const duration = positive(durationSeconds);
  const bufferedEnd = finite(bufferedEndSeconds);
  const current = finite(currentSeconds);
  const aheadSeconds =
    bufferedEnd != null && current != null ? Math.max(0, bufferedEnd - current) : null;
  if (torrentFraction != null) {
    return { fraction: torrentFraction, aheadSeconds, source: "torrent" };
  }
  if (bufferedEnd != null && duration != null) {
    return {
      fraction: Math.max(0, Math.min(1, bufferedEnd / duration)),
      aheadSeconds,
      source: "buffer"
    };
  }
  const buffering = finite(avplayBufferingPercent);
  if (buffering != null) {
    return { fraction: null, aheadSeconds: null, bufferingPercent: buffering, source: "buffering" };
  }
  return { fraction: null, aheadSeconds: null, source: "none" };
}

export function isSpeedTestRunning(state) {
  return state === "latency" || state === "download";
}

/**
 * Builds the rows for the panel. `t(key, fallback)` translates labels.
 * Values are plain strings; the renderer escapes them.
 */
export function buildNerdStatsRows(stats = {}, options = {}, t = (_key, fallback) => fallback) {
  const rows = [];
  const dash = "—";
  if (options.networkSpeed) {
    const parts = [];
    if (stats.torrentDownloadBytesPerSecond != null) {
      const bps = Number(stats.torrentDownloadBytesPerSecond) * 8;
      parts.push(formatBitsPerSecond(bps) || "0 kbps");
    } else if (stats.bandwidthBps != null) {
      const text = formatBitsPerSecond(stats.bandwidthBps);
      if (text) {
        parts.push(stats.bandwidthEstimated ? `~${text}` : text);
      }
    }
    rows.push({
      key: "network",
      label: t("player_nerd_stats_network", "Network"),
      value: parts.join(" ") || dash
    });
    if (stats.torrentPeers != null) {
      rows.push({
        key: "peers",
        label: t("player_nerd_stats_peers", "Peers"),
        value:
          stats.torrentSeeds != null
            ? `${stats.torrentPeers} (${stats.torrentSeeds} seeds)`
            : String(stats.torrentPeers)
      });
    }
  }
  if (options.downloadProgress) {
    const progress = stats.download || {};
    let value = dash;
    if (progress.fraction != null) {
      value = formatPercent(progress.fraction);
    } else if (progress.bufferingPercent != null) {
      value = `${t("player_nerd_stats_buffering", "Buffering")} ${Math.round(progress.bufferingPercent)}%`;
    }
    rows.push({
      key: "downloaded",
      label: t("player_nerd_stats_downloaded", "Downloaded"),
      value
    });
    if (progress.aheadSeconds != null) {
      rows.push({
        key: "ahead",
        label: t("player_nerd_stats_buffer_ahead", "Buffer ahead"),
        value: formatSecondsShort(progress.aheadSeconds) || dash
      });
    }
  }
  if (options.playbackDetails) {
    if (stats.engine) {
      rows.push({
        key: "engine",
        label: t("player_nerd_stats_engine", "Engine"),
        value: String(stats.engine)
      });
    }
    if (stats.videoWidth && stats.videoHeight) {
      rows.push({
        key: "resolution",
        label: t("player_nerd_stats_resolution", "Resolution"),
        value: `${stats.videoWidth}×${stats.videoHeight}`
      });
    }
    if (stats.fileBitrateBps) {
      rows.push({
        key: "bitrate",
        label: t("player_nerd_stats_bitrate", "Video bitrate"),
        value: formatBitsPerSecond(stats.fileBitrateBps)
      });
    }
    if (stats.droppedFrames != null && stats.totalFrames) {
      rows.push({
        key: "dropped",
        label: t("player_nerd_stats_dropped", "Dropped frames"),
        value: `${stats.droppedFrames} / ${stats.totalFrames}`
      });
    }
  }
  const speedTest = stats.speedTest || {};
  if (options.speedTestButton && speedTest.state && speedTest.state !== "idle") {
    let value = "";
    if (speedTest.state === "latency") {
      value = t("player_nerd_stats_speed_test_latency", "Measuring ping…");
    } else if (speedTest.state === "download") {
      value = t("player_nerd_stats_speed_test_download", "Measuring download…");
    } else if (speedTest.state === "error") {
      value = `${t("player_nerd_stats_speed_test_failed", "Failed")}${speedTest.error ? `: ${speedTest.error}` : ""}`;
    } else if (speedTest.state === "done") {
      const download = formatBitsPerSecond(Number(speedTest.downloadMbps) * 1e6) || "0 kbps";
      value = speedTest.latencyMs
        ? `${download} · ${Math.round(speedTest.latencyMs)} ms`
        : download;
    }
    if (value) {
      rows.push({
        key: "speedTest",
        label: t("player_nerd_stats_speed_test", "Speed test"),
        value
      });
    }
  }
  return rows;
}

const escapeText = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

export function renderNerdStatsRows(rows = []) {
  return rows
    .map(
      (row) =>
        `<div class="player-nerd-stats-row" data-stat="${escapeText(row.key)}"><span class="player-nerd-stats-label">${escapeText(row.label)}</span><span class="player-nerd-stats-value">${escapeText(row.value)}</span></div>`
    )
    .join("");
}
