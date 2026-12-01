#!/usr/bin/env node

const fs = require("fs");
const https = require("https");
const http = require("http");
const { URL } = require("url");
const path = require("path");

// ANSI color codes for terminal output
const colors = {
  reset: "\x1b[0m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  gray: "\x1b[90m",
};

// Extract all URLs from the nested structure
function extractUrls(obj, path = "") {
  const urls = [];

  for (const [key, value] of Object.entries(obj)) {
    const currentPath = path ? `${path}.${key}` : key;

    if (
      typeof value === "string" &&
      (value.startsWith("http://") || value.startsWith("https://"))
    ) {
      urls.push({ url: value, path: currentPath });
    } else if (typeof value === "object" && value !== null) {
      urls.push(...extractUrls(value, currentPath));
    }
  }

  return urls;
}

// Extract checkable URLs from downloads.json, skipping disabled URLs
//
// Every URL (downloads, links and specializedDevices fields) is a string, or
// `{ "url": "...", "enabled": false }` when it is disabled. A group's links
// (checksums, README, ...) are also hidden once every download in that group
// is disabled, because the site hides them.
// Mirrors `resolveUrl` / `processArchitecturesData` in
// utils/downloadDataProcessor.ts (this CommonJS script can't import TS).
function extractDownloadUrls(data) {
  const urls = [];
  let disabled = 0;
  let hiddenLinks = 0;

  const isUrl = (value) =>
    typeof value === "string" &&
    (value.startsWith("http://") || value.startsWith("https://"));

  // Returns the URL of an enabled entry, "disabled", or null for non-URLs
  const resolveEntry = (entry) => {
    if (isUrl(entry)) {
      return entry;
    }
    if (entry && typeof entry === "object" && isUrl(entry.url)) {
      return entry.enabled === false ? "disabled" : entry.url;
    }
    return null;
  };

  // Collects enabled URLs from a flat object of entries; returns how many
  const collect = (entries, basePath, { hidden = false } = {}) => {
    let enabled = 0;

    for (const [key, entry] of Object.entries(entries)) {
      const url = resolveEntry(entry);

      if (url === "disabled") {
        disabled++;
      } else if (url && hidden) {
        hiddenLinks++;
      } else if (url) {
        urls.push({ url, path: `${basePath}.${key}` });
        enabled++;
      }
    }

    return enabled;
  };

  // Arrays (e.g. specializedDevices) aren't rendered as groups, so they are
  // never hidden; each item's fields still honor their own enabled flag
  const collectArray = (items, basePath) =>
    items.forEach((item, index) => collect(item, `${basePath}.${index}`));

  for (const [arch, archData] of Object.entries(data.architectures || {})) {
    (archData.versions || []).forEach((version, index) => {
      const versionPath = `architectures.${arch}.versions.${index}`;
      const enabledGroups = new Set();

      for (const [group, entries] of Object.entries(
        version.downloadOptions || {}
      )) {
        const groupPath = `${versionPath}.downloadOptions.${group}`;

        if (Array.isArray(entries)) {
          collectArray(entries, groupPath);
        } else if (collect(entries, groupPath) > 0) {
          enabledGroups.add(group);
        }
      }

      for (const [group, links] of Object.entries(version.links || {})) {
        const groupPath = `${versionPath}.links.${group}`;

        if (Array.isArray(links)) {
          collectArray(links, groupPath);
        } else {
          collect(links, groupPath, { hidden: !enabledGroups.has(group) });
        }
      }
    });
  }

  return { urls, disabled, hiddenLinks };
}

// Extract checkable URLs from torrents.json
//
// Only `torrentUrl` is checked. Tracker announce URLs are deliberately skipped:
// they reject parameterless HEAD requests, and tracker uptime is unreliable
// enough that any failure would be noise rather than a signal. A targeted
// extractor is used instead of the generic walk above precisely to keep them
// out, since some trackers are plain http:// URLs.
function extractTorrentUrls(data) {
  const urls = [];

  (data.torrents || []).forEach((torrent, index) => {
    const label = torrent.name || `torrents[${index}]`;

    if (torrent.torrentUrl) {
      urls.push({ url: torrent.torrentUrl, path: `${label}.torrentUrl` });
    }
  });

  return urls;
}

// Tag URLs with the data file they came from so failures are traceable
function withSource(urls, source) {
  return urls.map((entry) => ({ ...entry, path: `${source}:${entry.path}` }));
}

// Deduplicate URLs, keeping the first path each one was found at
function dedupeUrls(urls) {
  const seen = new Map();

  for (const entry of urls) {
    if (!seen.has(entry.url)) {
      seen.set(entry.url, entry);
    }
  }

  return [...seen.values()];
}

// Check if URL is accessible (single attempt)
function checkUrlOnce(urlInfo) {
  return new Promise((resolve) => {
    const url = new URL(urlInfo.url);
    const protocol = url.protocol === "https:" ? https : http;

    const options = {
      method: "HEAD",
      timeout: 10000,
      headers: {
        "User-Agent": "Rocky Linux URL Checker/1.0 (+https://rockylinux.org)",
      },
    };

    const req = protocol.request(url, options, (res) => {
      // Accept 2xx and 3xx status codes
      if (res.statusCode >= 200 && res.statusCode < 400) {
        resolve({ ...urlInfo, status: "OK", statusCode: res.statusCode });
      } else {
        resolve({ ...urlInfo, status: "FAILED", statusCode: res.statusCode });
      }
    });

    req.on("error", (err) => {
      resolve({ ...urlInfo, status: "ERROR", error: err.message });
    });

    req.on("timeout", () => {
      req.destroy();
      resolve({ ...urlInfo, status: "TIMEOUT" });
    });

    req.end();
  });
}

// Retry timed out URLs with exponential backoff
async function retryTimeouts(timedOutResults) {
  if (timedOutResults.length === 0) {
    return [];
  }

  const maxRetries = 10;
  const baseDelay = 1000; // Start with 1 second
  let remaining = [...timedOutResults];
  const successful = [];

  for (
    let attempt = 1;
    attempt <= maxRetries && remaining.length > 0;
    attempt++
  ) {
    // Exponential backoff: 1s, 2s, 4s, 8s, 16s, 32s, 60s (capped), 60s, 60s, 60s
    const delay = Math.min(baseDelay * Math.pow(2, attempt - 1), 60000);

    console.log(
      `\n${colors.yellow}Retry attempt ${attempt}/${maxRetries} for ${remaining.length} timed out URL(s) (waiting ${delay / 1000}s)...${colors.reset}`
    );

    await new Promise((resolve) => setTimeout(resolve, delay));

    const retryResults = await Promise.all(
      remaining.map((r) => checkUrlOnce({ url: r.url, path: r.path }))
    );

    const stillTimedOut = [];
    for (const result of retryResults) {
      if (result.status === "TIMEOUT") {
        stillTimedOut.push(result);
      } else {
        successful.push(result);
        console.log(
          `  ${colors.green}✓${colors.reset} ${result.url} - ${result.status === "OK" ? "OK" : result.status}`
        );
      }
    }

    remaining = stillTimedOut;

    if (remaining.length === 0) {
      console.log(
        `${colors.green}All timed out URLs recovered after ${attempt} retry attempt(s)!${colors.reset}`
      );
    }
  }

  // Return both successful retries and still-failed ones
  return [...successful, ...remaining];
}

// Progress bar
function updateProgress(current, total) {
  const percentage = Math.round((current / total) * 100);
  const barLength = 40;
  const filledLength = Math.round((current / total) * barLength);
  const bar = "█".repeat(filledLength) + "░".repeat(barLength - filledLength);

  process.stdout.write(
    `\r${colors.blue}Checking URLs: [${bar}] ${percentage}% (${current}/${total})${colors.reset}`
  );
}

// Main execution
async function main() {
  console.log(
    `${colors.blue}Rocky Linux Download URL Checker${colors.reset}\n`
  );

  const downloadsPath = path.join(__dirname, "..", "data", "downloads.json");
  const downloadsData = JSON.parse(fs.readFileSync(downloadsPath, "utf8"));

  const torrentsPath = path.join(__dirname, "..", "data", "torrents.json");
  const torrentsData = JSON.parse(fs.readFileSync(torrentsPath, "utf8"));

  const downloads = extractDownloadUrls(downloadsData);
  const downloadUrls = withSource(downloads.urls, "downloads.json");
  const torrentUrls = withSource(
    extractTorrentUrls(torrentsData),
    "torrents.json"
  );
  const urls = dedupeUrls([...downloadUrls, ...torrentUrls]);

  console.log(
    `Found ${colors.yellow}${urls.length}${colors.reset} unique URLs to check ` +
      `${colors.gray}(${downloadUrls.length} from downloads.json, ${downloads.disabled + downloads.hiddenLinks} skipped [${downloads.disabled} disabled, ${downloads.hiddenLinks} hidden links], ${torrentUrls.length} from torrents.json)${colors.reset}\n`
  );

  const results = [];
  const batchSize = 10;
  let processed = 0;

  // Process in batches to avoid overwhelming servers
  for (let i = 0; i < urls.length; i += batchSize) {
    const batch = urls.slice(i, i + batchSize);
    const batchResults = await Promise.all(batch.map(checkUrlOnce));
    results.push(...batchResults);

    processed += batch.length;
    updateProgress(processed, urls.length);

    // Small delay between batches
    if (i + batchSize < urls.length) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }

  // Clear progress bar
  process.stdout.write("\r" + " ".repeat(80) + "\r");

  // Separate timeouts from other failures for retry logic
  const timedOut = results.filter((r) => r.status === "TIMEOUT");
  const otherResults = results.filter((r) => r.status !== "TIMEOUT");

  // Retry timed out URLs with exponential backoff
  let finalResults = [...otherResults];
  if (timedOut.length > 0) {
    console.log(
      `\n${colors.yellow}${timedOut.length} URL(s) timed out. Retrying with exponential backoff...${colors.reset}`
    );
    const retryResults = await retryTimeouts(timedOut);
    finalResults = [...finalResults, ...retryResults];
  }

  // Report results
  const failed = finalResults.filter((r) => r.status !== "OK");
  const successful = finalResults.filter((r) => r.status === "OK");

  console.log("\n" + colors.blue + "=" + "=".repeat(50) + colors.reset);
  console.log(`${colors.blue}URL Check Results${colors.reset}`);
  console.log(colors.blue + "=" + "=".repeat(50) + colors.reset + "\n");

  console.log(
    `Total URLs checked: ${colors.yellow}${finalResults.length}${colors.reset}`
  );
  console.log(`Successful: ${colors.green}${successful.length}${colors.reset}`);
  console.log(`Failed: ${colors.red}${failed.length}${colors.reset}\n`);

  if (failed.length > 0) {
    console.log(`${colors.red}Failed URLs:${colors.reset}`);
    console.log(colors.red + "-".repeat(50) + colors.reset);

    failed.forEach((result) => {
      console.log(`\n${colors.yellow}Path:${colors.reset} ${result.path}`);
      console.log(`${colors.yellow}URL:${colors.reset} ${result.url}`);

      if (result.statusCode) {
        const statusColor =
          result.statusCode >= 400 ? colors.red : colors.yellow;
        console.log(
          `${colors.yellow}Status Code:${colors.reset} ${statusColor}${result.statusCode}${colors.reset}`
        );
      }

      if (result.error) {
        console.log(
          `${colors.yellow}Error:${colors.reset} ${colors.red}${result.error}${colors.reset}`
        );
      }

      if (result.status === "TIMEOUT") {
        console.log(
          `${colors.yellow}Error:${colors.reset} ${colors.red}Request timeout${colors.reset}`
        );
      }
    });

    // Create GitHub issue comment if running in GitHub Actions
    if (process.env.GITHUB_ACTIONS) {
      const summary =
        `## 🚨 URL Check Failed\n\n` +
        `Found ${failed.length} broken URL(s) in downloads.json / torrents.json:\n\n` +
        failed
          .map(
            (r) =>
              `- **${r.path}**: ${r.url} (${r.status}${r.statusCode ? " - " + r.statusCode : ""})`
          )
          .join("\n");

      fs.writeFileSync("url-check-summary.md", summary);
    }

    console.log(
      "\n" + colors.red + "Some URLs are not accessible!" + colors.reset
    );
    process.exit(1);
  } else {
    console.log(`${colors.green}✅ All URLs are accessible!${colors.reset}`);
  }

  // Show some statistics
  console.log(`\n${colors.gray}Response time distribution:${colors.reset}`);
  const statusCodes = {};
  successful.forEach((r) => {
    statusCodes[r.statusCode] = (statusCodes[r.statusCode] || 0) + 1;
  });

  Object.entries(statusCodes)
    .sort()
    .forEach(([code, count]) => {
      console.log(`  ${colors.gray}${code}: ${count} URLs${colors.reset}`);
    });
}

module.exports = { extractDownloadUrls };

// Run the checker when executed directly (not when required by tests)
if (require.main === module) {
  main().catch((err) => {
    console.error(
      `${colors.red}Error running URL checker:${colors.reset}`,
      err
    );
    process.exit(1);
  });
}
