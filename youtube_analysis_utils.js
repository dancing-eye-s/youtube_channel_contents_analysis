const CHANNEL_ID_PATTERN = /^@[a-zA-Z0-9._-]{3,}$/;

function normalizeChannelIdInput(channelIdInput) {
  if (!channelIdInput || !String(channelIdInput).trim()) {
    throw new Error("채널 ID가 비어 있습니다.");
  }

  const value = String(channelIdInput).trim();

  if (value.startsWith("http://") || value.startsWith("https://")) {
    throw new Error("채널 URL이 아니라 채널 ID를 입력해주세요. 예: @abcdefg");
  }

  if (!CHANNEL_ID_PATTERN.test(value)) {
    throw new Error("채널 ID는 채널 URL 속 @OOO 형식이어야 합니다. 예: @abcdefg");
  }

  return {
    type: "channel_id",
    value,
  };
}

function normalizeKeywordList(keywords) {
  if (keywords == null) {
    return [];
  }

  if (typeof keywords === "string") {
    return keywords
      .split(/[,\n]/)
      .map((keyword) => keyword.trim())
      .filter(Boolean);
  }

  if (Array.isArray(keywords)) {
    return keywords.map((keyword) => String(keyword).trim()).filter(Boolean);
  }

  const text = String(keywords).trim();
  return text ? [text] : [];
}

module.exports = {
  normalizeChannelIdInput,
  normalizeKeywordList,
};
