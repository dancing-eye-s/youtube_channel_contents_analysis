const form = document.getElementById("collector-form");
const apiKeyInput = document.getElementById("api-key");
const channelInput = document.getElementById("channel-input");
const keywordsInput = document.getElementById("keywords");
const submitButton = document.getElementById("submit-button");
const diagnoseButton = document.getElementById("diagnose-key");
const maxVideosInput = document.getElementById("max-videos");
const collectAllInput = document.getElementById("collect-all");
const statusPanel = document.querySelector(".status-panel");
const statusMessage = document.getElementById("status-message");
const resultsContent = document.getElementById("results-content");

let activePoll = null;
let currentResultView = null;

const PAGE_SIZE = 10;

function setStatus(message, tone = "") {
  statusMessage.textContent = message;

  if (tone) {
    statusPanel.dataset.tone = tone;
    return;
  }

  delete statusPanel.dataset.tone;
}

function resetDiagnoseButton() {
  diagnoseButton.textContent = "API Key 진단";
  delete diagnoseButton.dataset.state;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function normalizeKeywords(value) {
  return value
    .split(/[,\n]/)
    .map((keyword) => keyword.trim())
    .filter(Boolean);
}

function isValidChannelId(value) {
  return /^@[a-zA-Z0-9._-]{3,}$/.test(value);
}

function getFormState() {
  const channel = channelInput.value.trim();
  const keywords = normalizeKeywords(keywordsInput.value);

  return {
    apiKeyPresent: Boolean(apiKeyInput.value.trim()),
    channel,
    channelIdValid: isValidChannelId(channel),
    keywords,
  };
}

function getCheckedValue(name, fallback) {
  const checked = form.querySelector(`input[name="${name}"]:checked`);
  return checked ? checked.value : fallback;
}

function buildRequestPayload() {
  const state = getFormState();
  const formData = new FormData(form);
  const collectAll = Boolean(formData.get("collectAll"));

  return {
    apiKey: apiKeyInput.value.trim(),
    apiKeyPresent: state.apiKeyPresent,
    channelInput: state.channel,
    keywords: state.keywords,
    keywordTarget: getCheckedValue("keywordTarget", "title_or_description"),
    keywordMatchMode: getCheckedValue("keywordMatchMode", "any"),
    caseSensitive: Boolean(formData.get("caseSensitive")),
    publishedAfter: formData.get("publishedAfter") || null,
    publishedBefore: formData.get("publishedBefore") || null,
    maxVideos: collectAll ? null : Number(formData.get("maxVideos") || 200),
    collectAll,
    sortBy: formData.get("sortBy") || "view_count",
    sortOrder: formData.get("sortOrder") || "desc",
  };
}

function updateFormState() {
  const state = getFormState();
  submitButton.disabled = !state.apiKeyPresent || !state.channelIdValid;
  maxVideosInput.disabled = collectAllInput.checked;
}

function getPageItems(items, page) {
  const start = (page - 1) * PAGE_SIZE;
  return items.slice(start, start + PAGE_SIZE);
}

function renderPagination(totalItems, page) {
  const totalPages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));

  if (totalPages <= 1) {
    return "";
  }

  return `
    <nav class="pagination" aria-label="결과 페이지">
      <button type="button" data-page="${Math.max(1, page - 1)}" ${page === 1 ? "disabled" : ""}>
        이전
      </button>
      <span>${page} / ${totalPages}</span>
      <button type="button" data-page="${Math.min(totalPages, page + 1)}" ${page === totalPages ? "disabled" : ""}>
        다음
      </button>
    </nav>
  `;
}

function renderResults({ request, job, items, page = 1 }) {
  currentResultView = { request, job, items, page };

  const keywordList = request.keywords.length ? request.keywords : ["전체"];
  const keywordHtml = keywordList
    .map((keyword) => `<span class="keyword-chip">${escapeHtml(keyword)}</span>`)
    .join(" ");
  const pageItems = getPageItems(items, page);

  const rows = pageItems
    .map(
      (video) => `
        <tr>
          <td class="title-cell">${escapeHtml(video.title)}</td>
          <td class="description-cell">
            <details>
              <summary>${escapeHtml((video.description || "").slice(0, 90))}${(video.description || "").length > 90 ? "..." : ""}</summary>
              <p>${escapeHtml(video.description || "")}</p>
            </details>
          </td>
          <td>${escapeHtml(video.published_at)}</td>
          <td>${escapeHtml(video.duration_readable)}</td>
          <td>${escapeHtml(video.view_count ?? "")}</td>
          <td>${escapeHtml(video.comment_count ?? "")}</td>
          <td>${escapeHtml(video.like_count ?? "")}</td>
        </tr>
      `,
    )
    .join("");
  const tableContent = items.length
    ? `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>제목</th>
              <th>설명</th>
              <th>게시일</th>
              <th>길이</th>
              <th>조회수</th>
              <th>댓글수</th>
              <th>좋아요수</th>
            </tr>
          </thead>
          <tbody>
            ${rows}
          </tbody>
        </table>
      </div>
      ${renderPagination(items.length, page)}
    `
    : `
      <div class="empty-state result-empty">
        <p>조건에 맞는 영상이 없습니다. 키워드, 날짜, 매칭 방식을 조정해보세요.</p>
      </div>
    `;

  resultsContent.className = "";
  resultsContent.innerHTML = `
    <div class="result-actions">
      <a class="export-button" href="/api/jobs/${encodeURIComponent(job.id)}/exports/csv">
        CSV 다운로드
      </a>
      <a class="export-button" href="/api/jobs/${encodeURIComponent(job.id)}/exports/xlsx">
        XLSX 다운로드
      </a>
    </div>

    <div class="result-summary" aria-label="작업 요약">
      <div class="metric">
        <span>입력 채널 ID</span>
        <strong>${escapeHtml(request.channelInput.slice(0, 24))}${request.channelInput.length > 24 ? "..." : ""}</strong>
      </div>
      <div class="metric">
        <span>채널명</span>
        <strong>${escapeHtml(job.channelInfo?.channelTitle || "-")}</strong>
      </div>
      <div class="metric">
        <span>실제 채널 ID</span>
        <strong>${escapeHtml(job.channelInfo?.channelId || "-")}</strong>
      </div>
      <div class="metric">
        <span>업로드 목록 ID</span>
        <strong>${escapeHtml(job.channelInfo?.uploadsPlaylistId || "-")}</strong>
      </div>
      <div class="metric">
        <span>수집 영상</span>
        <strong>${escapeHtml(job.summary?.collectedCount ?? request.maxVideos ?? "전체")}</strong>
      </div>
      <div class="metric">
        <span>상세 수집</span>
        <strong>${escapeHtml(job.summary?.detailedCount ?? items.length)}</strong>
      </div>
      <div class="metric">
        <span>날짜 필터 후</span>
        <strong>${escapeHtml(job.summary?.afterDateFilterCount ?? items.length)}</strong>
      </div>
      <div class="metric">
        <span>키워드 필터 후</span>
        <strong>${escapeHtml(job.summary?.afterKeywordFilterCount ?? items.length)}</strong>
      </div>
      <div class="metric">
        <span>누락 영상</span>
        <strong>${escapeHtml(job.summary?.missingCount ?? 0)}</strong>
      </div>
      <div class="metric">
        <span>키워드</span>
        <strong>${keywordHtml}</strong>
      </div>
      <div class="metric">
        <span>필터 조건</span>
        <strong>${escapeHtml(request.keywordTarget)} / ${escapeHtml(request.keywordMatchMode)}</strong>
      </div>
      <div class="metric">
        <span>게시일</span>
        <strong>${escapeHtml(request.publishedAfter || "시작 없음")}</strong>
      </div>
    </div>

    ${tableContent}
  `;
}

async function postJson(url, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  const payload = await response.json();

  if (!response.ok) {
    throw new Error(payload.error?.message || "요청에 실패했습니다.");
  }

  return payload;
}

async function getJson(url) {
  const response = await fetch(url);
  const payload = await response.json();

  if (!response.ok) {
    throw new Error(payload.error?.message || "요청에 실패했습니다.");
  }

  return payload;
}

async function renderCompletedJob(job, request) {
  const resultPayload = await getJson(`/api/jobs/${job.id}/results`);
  renderResults({
    request,
    job,
    items: resultPayload.items,
  });
}

resultsContent.addEventListener("click", (event) => {
  const button = event.target.closest("[data-page]");

  if (!button || !currentResultView) {
    return;
  }

  renderResults({
    ...currentResultView,
    page: Number(button.dataset.page),
  });
});

function pollJob(jobId, request) {
  if (activePoll) {
    clearInterval(activePoll);
  }

  activePoll = setInterval(async () => {
    try {
      const job = await getJson(`/api/jobs/${jobId}`);
      setStatus(`${job.stage} (${job.progress}%)`, job.status === "failed" ? "warning" : "");

      if (job.status === "succeeded") {
        clearInterval(activePoll);
        activePoll = null;
        setStatus("영상 상세 정보 수집이 완료되었습니다.", "success");
        await renderCompletedJob(job, request);
      }

      if (job.status === "failed") {
        clearInterval(activePoll);
        activePoll = null;
        setStatus(job.errorMessage || "작업이 실패했습니다.", "warning");
      }
    } catch (error) {
      clearInterval(activePoll);
      activePoll = null;
      setStatus(error.message, "warning");
    }
  }, 450);
}

channelInput.addEventListener("input", updateFormState);
apiKeyInput.addEventListener("input", updateFormState);
apiKeyInput.addEventListener("input", resetDiagnoseButton);
keywordsInput.addEventListener("input", updateFormState);
form.addEventListener("change", updateFormState);

diagnoseButton.addEventListener("click", async () => {
  const apiKey = apiKeyInput.value.trim();

  if (!apiKey) {
    setStatus("진단할 YouTube Data API Key를 입력해주세요.", "warning");
    apiKeyInput.focus();
    return;
  }

  diagnoseButton.disabled = true;
  delete diagnoseButton.dataset.state;
  diagnoseButton.textContent = "진단 중";
  setStatus("API Key 접근 가능 여부를 진단하는 중입니다.");

  try {
    const result = await postJson("/api/youtube/diagnose-key", { apiKey });
    diagnoseButton.textContent = "API KEY 사용 가능";
    diagnoseButton.dataset.state = "success";
    setStatus(result.message, "success");
  } catch (error) {
    diagnoseButton.textContent = "API KEY 확인 요망";
    diagnoseButton.dataset.state = "failure";
    setStatus(error.message, "warning");
  } finally {
    diagnoseButton.disabled = false;
  }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();

  const apiKey = apiKeyInput.value.trim();
  const channel = channelInput.value.trim();

  if (!apiKey) {
    setStatus("YouTube Data API Key를 입력해주세요.", "warning");
    apiKeyInput.focus();
    return;
  }

  if (!channel) {
    setStatus("채널 ID를 입력해주세요. 예: @abcdefg", "warning");
    channelInput.focus();
    return;
  }

  if (!isValidChannelId(channel)) {
    setStatus("채널 ID는 채널 URL 속 @OOO 형식이어야 합니다. 예: @abcdefg", "warning");
    channelInput.focus();
    return;
  }

  const request = buildRequestPayload();
  setStatus("채널 정보와 업로드 영상 목록을 준비하는 중입니다.");
  submitButton.disabled = true;

  try {
    const job = await postJson("/api/jobs", request);
    setStatus(`${job.stage} (${job.progress}%)`);
    pollJob(job.id, request);
  } catch (error) {
    setStatus(error.message, "warning");
  } finally {
    updateFormState();
  }
});

updateFormState();
