const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");

const {
  normalizeChannelIdInput,
  normalizeKeywordList,
} = require("./youtube_analysis_utils");

const PORT = Number(process.env.PORT || 4173);
const ROOT = __dirname;
const jobs = new Map();

function sendJson(response, statusCode, body) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(body));
}

function sendError(response, statusCode, message) {
  sendJson(response, statusCode, { error: { message } });
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";

    request.on("data", (chunk) => {
      body += chunk;

      if (body.length > 1_000_000) {
        request.destroy();
        reject(new Error("request-too-large"));
      }
    });

    request.on("end", () => resolve(body));
    request.on("error", reject);
  });
}

function toPublicJob(job) {
  return {
    id: job.id,
    status: job.status,
    stage: job.stage,
    progress: job.progress,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    errorMessage: job.errorMessage,
    channelInfo: job.channelInfo,
    summary: job.summary,
  };
}

function validateJobRequest(payload) {
  if (!payload || typeof payload !== "object") {
    return "요청 body가 올바르지 않습니다.";
  }

  if (!payload.apiKey || typeof payload.apiKey !== "string" || !payload.apiKey.trim()) {
    return "YouTube Data API Key가 필요합니다.";
  }

  if (!payload.channelInput || typeof payload.channelInput !== "string") {
    return "채널 ID가 필요합니다.";
  }

  try {
    normalizeChannelIdInput(payload.channelInput);
  } catch (error) {
    return error.message;
  }

  return "";
}

function getYoutubeApiErrorMessage(payload, fallback = "YouTube API 요청에 실패했습니다.") {
  return payload?.error?.message || fallback;
}

async function fetchYoutubeJson(url) {
  let youtubeResponse;
  let youtubePayload;

  try {
    youtubeResponse = await fetch(url);
    youtubePayload = await youtubeResponse.json();
  } catch {
    throw new Error("YouTube API 호출에 실패했습니다. 네트워크 또는 Google API 접근 상태를 확인해주세요.");
  }

  if (!youtubeResponse.ok) {
    const error = new Error(getYoutubeApiErrorMessage(youtubePayload));
    error.statusCode = youtubeResponse.status;
    throw error;
  }

  return youtubePayload;
}

async function resolveChannelInfo(apiKey, channelIdInput) {
  const normalized = normalizeChannelIdInput(channelIdInput);
  const url = new URL("https://www.googleapis.com/youtube/v3/channels");
  url.searchParams.set("part", "snippet,contentDetails");
  url.searchParams.set("forHandle", normalized.value);
  url.searchParams.set("maxResults", "1");
  url.searchParams.set("fields", "items(id,snippet(title),contentDetails(relatedPlaylists(uploads)))");
  url.searchParams.set("key", apiKey);

  const payload = await fetchYoutubeJson(url);
  const channel = payload.items?.[0];

  if (!channel) {
    throw new Error(`채널 ID를 찾지 못했습니다: ${normalized.value}`);
  }

  return {
    inputChannelId: normalized.value,
    channelId: channel.id,
    channelTitle: channel.snippet?.title || channel.id,
    uploadsPlaylistId: channel.contentDetails?.relatedPlaylists?.uploads || null,
  };
}

async function handleDiagnoseKey(request, response) {
  let payload;

  try {
    payload = JSON.parse((await readBody(request)) || "{}");
  } catch {
    sendError(response, 400, "JSON 요청을 해석하지 못했습니다.");
    return;
  }

  const apiKey = typeof payload.apiKey === "string" ? payload.apiKey.trim() : "";

  if (!apiKey) {
    sendError(response, 400, "YouTube Data API Key가 필요합니다.");
    return;
  }

  const url = new URL("https://www.googleapis.com/youtube/v3/videos");
  url.searchParams.set("part", "snippet");
  url.searchParams.set("id", "dQw4w9WgXcQ");
  url.searchParams.set("maxResults", "1");
  url.searchParams.set("fields", "items(id,snippet(title))");
  url.searchParams.set("key", apiKey);

  let youtubeResponse;
  let youtubePayload;

  try {
    youtubeResponse = await fetch(url);
    youtubePayload = await youtubeResponse.json();
  } catch {
    sendError(response, 502, "YouTube API 진단 호출에 실패했습니다. 네트워크 또는 Google API 접근 상태를 확인해주세요.");
    return;
  }

  if (!youtubeResponse.ok) {
    const message =
      youtubePayload?.error?.message ||
      "YouTube Data API Key 진단에 실패했습니다.";
    sendError(response, youtubeResponse.status, message);
    return;
  }

  sendJson(response, 200, {
    ok: true,
    message: "API Key 진단 성공: videos.list 호출이 가능합니다.",
  });
}

async function getVideoIdsFromUploadsPlaylist(apiKey, playlistId, maxVideos, onProgress) {
  const videoIds = [];
  let nextPageToken = "";

  while (true) {
    const remaining = maxVideos === null ? null : maxVideos - videoIds.length;
    if (remaining !== null && remaining <= 0) {
      break;
    }

    const url = new URL("https://www.googleapis.com/youtube/v3/playlistItems");
    url.searchParams.set("part", "contentDetails");
    url.searchParams.set("playlistId", playlistId);
    url.searchParams.set("maxResults", String(remaining === null ? 50 : Math.min(50, remaining)));
    url.searchParams.set("fields", "nextPageToken,items(contentDetails(videoId))");
    url.searchParams.set("key", apiKey);

    if (nextPageToken) {
      url.searchParams.set("pageToken", nextPageToken);
    }

    const payload = await fetchYoutubeJson(url);

    for (const item of payload.items || []) {
      const videoId = item.contentDetails?.videoId;
      if (videoId) {
        videoIds.push(videoId);
      }
    }

    onProgress(videoIds.length);
    nextPageToken = payload.nextPageToken || "";

    if (!nextPageToken) {
      break;
    }
  }

  return videoIds;
}

function chunkList(items, chunkSize) {
  const chunks = [];
  for (let index = 0; index < items.length; index += chunkSize) {
    chunks.push(items.slice(index, index + chunkSize));
  }
  return chunks;
}

function parseIsoDuration(duration) {
  if (!duration) {
    return { readable: "", seconds: null };
  }

  const match = duration.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!match) {
    return { readable: "", seconds: null };
  }

  const hours = Number(match[1] || 0);
  const minutes = Number(match[2] || 0);
  const seconds = Number(match[3] || 0);
  const totalSeconds = hours * 3600 + minutes * 60 + seconds;

  if (hours > 0) {
    return {
      readable: `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`,
      seconds: totalSeconds,
    };
  }

  return {
    readable: `${minutes}:${String(seconds).padStart(2, "0")}`,
    seconds: totalSeconds,
  };
}

function formatCount(value) {
  if (value == null) {
    return "";
  }

  const number = Number(value);
  return Number.isFinite(number) ? number.toLocaleString("ko-KR") : "";
}

function formatPublishedAt(value) {
  if (!value) {
    return "";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
}

function getLocalDateRange(dateText, endOfDay = false) {
  if (!dateText) {
    return null;
  }

  const suffix = endOfDay ? "T23:59:59.999+09:00" : "T00:00:00.000+09:00";
  const timestamp = new Date(`${dateText}${suffix}`);

  if (Number.isNaN(timestamp.getTime())) {
    return null;
  }

  return timestamp;
}

function applyDateFilter(rows, publishedAfter, publishedBefore) {
  const after = getLocalDateRange(publishedAfter, false);
  const before = getLocalDateRange(publishedBefore, true);

  if (!after && !before) {
    return rows;
  }

  return rows.filter((row) => {
    const publishedAt = new Date(row.publishedAtRaw);

    if (Number.isNaN(publishedAt.getTime())) {
      return false;
    }

    if (after && publishedAt < after) {
      return false;
    }

    if (before && publishedAt > before) {
      return false;
    }

    return true;
  });
}

function getKeywordSearchText(row, target) {
  if (target === "title") {
    return row.title || "";
  }

  if (target === "description") {
    return row.description || "";
  }

  return `${row.title || ""}\n${row.description || ""}`;
}

function applyKeywordFilter(rows, keywords, target, matchMode, caseSensitive) {
  const keywordList = normalizeKeywordList(keywords);

  if (!keywordList.length) {
    return rows;
  }

  const normalizedKeywords = caseSensitive
    ? keywordList
    : keywordList.map((keyword) => keyword.toLowerCase());

  return rows.filter((row) => {
    const rawText = getKeywordSearchText(row, target);
    const searchText = caseSensitive ? rawText : rawText.toLowerCase();
    const matches = normalizedKeywords.map((keyword) => searchText.includes(keyword));

    return matchMode === "all"
      ? matches.every(Boolean)
      : matches.some(Boolean);
  });
}

function applyResultFilters(rows, request) {
  const beforeDateCount = rows.length;
  const dateFilteredRows = applyDateFilter(rows, request.publishedAfter, request.publishedBefore);
  const beforeKeywordCount = dateFilteredRows.length;
  const keywordFilteredRows = applyKeywordFilter(
    dateFilteredRows,
    request.keywords,
    request.keywordTarget,
    request.keywordMatchMode,
    request.caseSensitive,
  );

  return {
    rows: keywordFilteredRows,
    counts: {
      beforeDateCount,
      afterDateCount: dateFilteredRows.length,
      beforeKeywordCount,
      afterKeywordCount: keywordFilteredRows.length,
    },
  };
}

function getSortValue(row, sortBy) {
  const sortMap = {
    search_rank: "searchRank",
    published_at: "publishedAtRaw",
    duration_readable: "durationSeconds",
    view_count: "view_count",
    comment_count: "comment_count",
    like_count: "like_count",
    dislike_count: "dislikeCount",
  };

  const key = sortMap[sortBy] || "view_count";
  return row[key];
}

function sortResultRows(rows, sortBy, sortOrder) {
  const direction = sortOrder === "asc" ? 1 : -1;

  return [...rows].sort((left, right) => {
    const leftValue = getSortValue(left, sortBy);
    const rightValue = getSortValue(right, sortBy);

    if (leftValue == null && rightValue == null) {
      return 0;
    }

    if (leftValue == null) {
      return 1;
    }

    if (rightValue == null) {
      return -1;
    }

    if (sortBy === "published_at") {
      return (new Date(leftValue) - new Date(rightValue)) * direction;
    }

    if (typeof leftValue === "number" && typeof rightValue === "number") {
      return (leftValue - rightValue) * direction;
    }

    return String(leftValue).localeCompare(String(rightValue), "ko-KR") * direction;
  });
}

function selectOutputRows(rows) {
  return rows.map((row) => ({
    title: row.title,
    description: row.description,
    published_at: row.published_at,
    duration_readable: row.duration_readable,
    view_count: row.view_count,
    comment_count: row.comment_count,
    like_count: row.like_count,
  }));
}

async function getVideoDetails(apiKey, videoIds, onProgress) {
  const rows = [];
  const foundVideoIds = new Set();
  const chunks = chunkList(videoIds, 50);

  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    const url = new URL("https://www.googleapis.com/youtube/v3/videos");
    url.searchParams.set("part", "snippet,statistics,contentDetails");
    url.searchParams.set("id", chunk.join(","));
    url.searchParams.set(
      "fields",
      "items(id,snippet(title,description,publishedAt),contentDetails(duration),statistics(viewCount,commentCount,likeCount))",
    );
    url.searchParams.set("key", apiKey);

    const payload = await fetchYoutubeJson(url);

    for (const item of payload.items || []) {
      const videoId = item.id;
      foundVideoIds.add(videoId);

      const duration = parseIsoDuration(item.contentDetails?.duration);
      rows.push({
        searchRank: rows.length + 1,
        title: item.snippet?.title || "",
        description: item.snippet?.description || "",
        published_at: formatPublishedAt(item.snippet?.publishedAt),
        publishedAtRaw: item.snippet?.publishedAt || "",
        duration_readable: duration.readable,
        durationSeconds: duration.seconds,
        view_count: item.statistics?.viewCount == null ? null : Number(item.statistics.viewCount),
        comment_count: item.statistics?.commentCount == null ? null : Number(item.statistics.commentCount),
        like_count: item.statistics?.likeCount == null ? null : Number(item.statistics.likeCount),
      });
    }

    onProgress(rows.length, index + 1, chunks.length);
  }

  return {
    rows,
    missingVideoIds: videoIds.filter((videoId) => !foundVideoIds.has(videoId)),
  };
}

function scheduleCollectionJob(job) {
  setTimeout(async () => {
    const current = jobs.get(job.id);
    if (!current || current.status !== "pending") {
      return;
    }

    current.status = "running";
    current.stage = "영상 ID 수집 중";
    current.progress = 20;
    current.startedAt = new Date().toISOString();

    try {
      if (!current.channelInfo.uploadsPlaylistId) {
        throw new Error("업로드 플레이리스트 ID를 찾지 못했습니다.");
      }

      current.videoIds = await getVideoIdsFromUploadsPlaylist(
        current.privateApiKey,
        current.channelInfo.uploadsPlaylistId,
        current.request.maxVideos,
        (count) => {
          current.stage = `영상 ID 수집 중 (${count}개)`;
          current.progress = Math.min(65, 20 + Math.floor(count / 10));
        },
      );

      current.stage = "영상 상세 정보 수집 중";
      current.progress = 72;

      const detailResult = await getVideoDetails(
        current.privateApiKey,
        current.videoIds,
        (count, batch, totalBatches) => {
          current.stage = `영상 상세 정보 수집 중 (${batch}/${totalBatches} 배치, ${count}개)`;
          current.progress = Math.min(95, 72 + Math.floor((batch / totalBatches) * 23));
        },
      );

      current.stage = "게시일 및 키워드 필터 적용 중";
      current.progress = 96;
      const filterResult = applyResultFilters(detailResult.rows, current.request);
      const sortedRows = sortResultRows(
        filterResult.rows,
        current.request.sortBy,
        current.request.sortOrder,
      );

      current.status = "succeeded";
      current.stage = "필터 적용 완료";
      current.progress = 100;
      current.finishedAt = new Date().toISOString();
      current.results = selectOutputRows(sortedRows);
      current.missingVideoIds = detailResult.missingVideoIds;
      current.summary = {
        channelId: current.channelInfo.channelId,
        channelTitle: current.channelInfo.channelTitle,
        uploadsPlaylistId: current.channelInfo.uploadsPlaylistId,
        collectedCount: current.videoIds.length,
        detailedCount: detailResult.rows.length,
        filteredCount: filterResult.rows.length,
        beforeDateFilterCount: filterResult.counts.beforeDateCount,
        afterDateFilterCount: filterResult.counts.afterDateCount,
        beforeKeywordFilterCount: filterResult.counts.beforeKeywordCount,
        afterKeywordFilterCount: filterResult.counts.afterKeywordCount,
        missingCount: detailResult.missingVideoIds.length,
        keywords: current.request.keywords,
        keywordTarget: current.request.keywordTarget,
        keywordMatchMode: current.request.keywordMatchMode,
        sortBy: current.request.sortBy,
        sortOrder: current.request.sortOrder,
        publishedAfter: current.request.publishedAfter,
        publishedBefore: current.request.publishedBefore,
      };
    } catch (error) {
      current.status = "failed";
      current.stage = "영상 ID 수집 실패";
      current.progress = 100;
      current.errorMessage = error.message;
      current.finishedAt = new Date().toISOString();
    } finally {
      delete current.privateApiKey;
    }
  }, 250);
}

async function handleCreateJob(request, response) {
  let payload;

  try {
    payload = JSON.parse((await readBody(request)) || "{}");
  } catch {
    sendError(response, 400, "JSON 요청을 해석하지 못했습니다.");
    return;
  }

  const validationError = validateJobRequest(payload);
  if (validationError) {
    sendError(response, 400, validationError);
    return;
  }

  const id = crypto.randomUUID();
  let channelInfo;

  try {
    channelInfo = await resolveChannelInfo(payload.apiKey.trim(), payload.channelInput);
  } catch (error) {
    sendError(response, error.statusCode || 400, error.message);
    return;
  }

  const job = {
    id,
    status: "pending",
    stage: "작업 대기 중",
    progress: 0,
    createdAt: new Date().toISOString(),
    startedAt: null,
    finishedAt: null,
    errorMessage: null,
    request: {
      ...payload,
      apiKey: undefined,
      apiKeyPresent: true,
      keywords: normalizeKeywordList(payload.keywords),
    },
    channelInfo,
    privateApiKey: payload.apiKey.trim(),
    summary: null,
    results: [],
    videoIds: [],
  };

  jobs.set(id, job);
  scheduleCollectionJob(job);
  sendJson(response, 201, toPublicJob(job));
}

function handleGetJob(response, jobId) {
  const job = jobs.get(jobId);

  if (!job) {
    sendError(response, 404, "작업을 찾지 못했습니다.");
    return;
  }

  sendJson(response, 200, toPublicJob(job));
}

function handleGetResults(response, jobId) {
  const job = jobs.get(jobId);

  if (!job) {
    sendError(response, 404, "작업을 찾지 못했습니다.");
    return;
  }

  sendJson(response, 200, {
    jobId,
    items: job.results,
    total: job.results.length,
  });
}

function makeSafeFilename(value) {
  return String(value || "youtube_channel")
    .trim()
    .replace(/[^\w가-힣@.-]+/g, "_")
    .replace(/_+/g, "_")
    .slice(0, 80);
}

function escapeCsvValue(value) {
  const text = value == null ? "" : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

function buildCsv(job) {
  const columns = [
    ["title", "title"],
    ["description", "description"],
    ["published_at", "published_at"],
    ["duration_readable", "duration_readable"],
    ["view_count", "view_count"],
    ["comment_count", "comment_count"],
    ["like_count", "like_count"],
  ];

  const header = columns.map(([, label]) => escapeCsvValue(label)).join(",");
  const rows = job.results.map((row) =>
    columns.map(([key]) => escapeCsvValue(row[key])).join(","),
  );

  return `\ufeff${[header, ...rows].join("\r\n")}`;
}

function getCsvFilename(job) {
  const channelTitle = makeSafeFilename(job.channelInfo?.channelTitle);
  const keywords = makeSafeFilename((job.request?.keywords || []).join("_") || "all");
  const filterTarget = makeSafeFilename(job.request?.keywordTarget || "title_or_description");
  const filterMode = makeSafeFilename(job.request?.keywordMatchMode || "any");

  return `${channelTitle}_${keywords}_${filterTarget}-${filterMode}.csv`;
}

function handleDownloadCsv(response, jobId) {
  const job = jobs.get(jobId);

  if (!job) {
    sendError(response, 404, "작업을 찾지 못했습니다.");
    return;
  }

  if (job.status !== "succeeded") {
    sendError(response, 409, "완료된 작업만 CSV로 다운로드할 수 있습니다.");
    return;
  }

  const csv = buildCsv(job);
  const filename = getCsvFilename(job);

  response.writeHead(200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    "Cache-Control": "no-store",
  });
  response.end(csv);
}

function escapeXmlValue(value) {
  return String(value == null ? "" : value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function getSpreadsheetRows(job) {
  const columns = [
    ["title", "title"],
    ["description", "description"],
    ["published_at", "published_at"],
    ["duration_readable", "duration_readable"],
    ["view_count", "view_count"],
    ["comment_count", "comment_count"],
    ["like_count", "like_count"],
  ];

  return [
    columns.map(([, label]) => label),
    ...job.results.map((row) => columns.map(([key]) => row[key] ?? "")),
  ];
}

function getColumnName(index) {
  let value = index + 1;
  let name = "";

  while (value > 0) {
    const remainder = (value - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    value = Math.floor((value - 1) / 26);
  }

  return name;
}

function buildSheetXml(rows) {
  const widths = [42, 70, 22, 18, 14, 14, 14];
  const columnXml = widths
    .map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`)
    .join("");
  const rowXml = rows
    .map((row, rowIndex) => {
      const cells = row
        .map((value, columnIndex) => {
          const ref = `${getColumnName(columnIndex)}${rowIndex + 1}`;
          const style = rowIndex === 0 ? ' s="1"' : "";
          return `<c r="${ref}" t="inlineStr"${style}><is><t>${escapeXmlValue(value)}</t></is></c>`;
        })
        .join("");
      return `<row r="${rowIndex + 1}">${cells}</row>`;
    })
    .join("");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cols>${columnXml}</cols>
  <sheetData>${rowXml}</sheetData>
</worksheet>`;
}

function makeCrcTable() {
  const table = [];

  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }

  return table;
}

const CRC_TABLE = makeCrcTable();

function crc32(buffer) {
  let crc = 0xffffffff;

  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }

  return (crc ^ 0xffffffff) >>> 0;
}

function getDosDateTime(date = new Date()) {
  const time =
    (date.getHours() << 11) |
    (date.getMinutes() << 5) |
    Math.floor(date.getSeconds() / 2);
  const day =
    ((date.getFullYear() - 1980) << 9) |
    ((date.getMonth() + 1) << 5) |
    date.getDate();

  return { time, day };
}

function makeZip(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const { time, day } = getDosDateTime();

  for (const file of files) {
    const nameBuffer = Buffer.from(file.name);
    const contentBuffer = Buffer.from(file.content);
    const checksum = crc32(contentBuffer);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(time, 10);
    localHeader.writeUInt16LE(day, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(contentBuffer.length, 18);
    localHeader.writeUInt32LE(contentBuffer.length, 22);
    localHeader.writeUInt16LE(nameBuffer.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuffer, contentBuffer);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(time, 12);
    centralHeader.writeUInt16LE(day, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(contentBuffer.length, 20);
    centralHeader.writeUInt32LE(contentBuffer.length, 24);
    centralHeader.writeUInt16LE(nameBuffer.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuffer);
    offset += localHeader.length + nameBuffer.length + contentBuffer.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const localFiles = Buffer.concat(localParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(localFiles.length, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([localFiles, centralDirectory, end]);
}

function buildXlsx(job) {
  const rows = getSpreadsheetRows(job);
  const files = [
    {
      name: "[Content_Types].xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`,
    },
    {
      name: "_rels/.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="videos" sheetId="1" r:id="rId1"/></sheets>
</workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
    },
    {
      name: "xl/styles.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font></fonts>
  <fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0"/></cellXfs>
</styleSheet>`,
    },
    {
      name: "xl/worksheets/sheet1.xml",
      content: buildSheetXml(rows),
    },
  ];

  return makeZip(files);
}

function getXlsxFilename(job) {
  return getCsvFilename(job).replace(/\.csv$/, ".xlsx");
}

function handleDownloadXlsx(response, jobId) {
  const job = jobs.get(jobId);

  if (!job) {
    sendError(response, 404, "작업을 찾지 못했습니다.");
    return;
  }

  if (job.status !== "succeeded") {
    sendError(response, 409, "완료된 작업만 XLSX로 다운로드할 수 있습니다.");
    return;
  }

  const xlsx = buildXlsx(job);
  const filename = getXlsxFilename(job);

  response.writeHead(200, {
    "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    "Cache-Control": "no-store",
  });
  response.end(xlsx);
}

function getContentType(filePath) {
  const extension = path.extname(filePath);
  const types = {
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
  };

  return types[extension] || "application/octet-stream";
}

async function serveStatic(request, response) {
  const url = new URL(request.url, `http://${request.headers.host}`);
  const requestedPath = url.pathname === "/" ? "/youtube_analysis_index.html" : url.pathname;
  const filePath = path.normalize(path.join(ROOT, requestedPath));

  if (!filePath.startsWith(ROOT)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }

  try {
    const content = await fs.readFile(filePath);
    response.writeHead(200, {
      "Content-Type": getContentType(filePath),
    });
    response.end(content);
  } catch {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
  }
}

async function appHandler(request, response) {
  const url = new URL(request.url, `http://${request.headers.host}`);

  try {
    if (request.method === "POST" && url.pathname === "/api/jobs") {
      await handleCreateJob(request, response);
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/youtube/diagnose-key") {
      await handleDiagnoseKey(request, response);
      return;
    }

    const jobMatch = url.pathname.match(/^\/api\/jobs\/([^/]+)$/);
    if (request.method === "GET" && jobMatch) {
      handleGetJob(response, jobMatch[1]);
      return;
    }

    const resultsMatch = url.pathname.match(/^\/api\/jobs\/([^/]+)\/results$/);
    if (request.method === "GET" && resultsMatch) {
      handleGetResults(response, resultsMatch[1]);
      return;
    }

    const csvMatch = url.pathname.match(/^\/api\/jobs\/([^/]+)\/exports\/csv$/);
    if (request.method === "GET" && csvMatch) {
      handleDownloadCsv(response, csvMatch[1]);
      return;
    }

    const xlsxMatch = url.pathname.match(/^\/api\/jobs\/([^/]+)\/exports\/xlsx$/);
    if (request.method === "GET" && xlsxMatch) {
      handleDownloadXlsx(response, xlsxMatch[1]);
      return;
    }

    if (url.pathname.startsWith("/api/")) {
      sendError(response, 404, "API 경로를 찾지 못했습니다.");
      return;
    }

    await serveStatic(request, response);
  } catch (error) {
    console.error(error);
    sendError(response, 500, "서버 오류가 발생했습니다.");
  }
}

if (require.main === module) {
  const server = http.createServer(appHandler);

  server.listen(PORT, () => {
    console.log(`YouTube collector dev server: http://localhost:${PORT}`);
  });
}

module.exports = appHandler;
