const assert = require("node:assert/strict");
const test = require("node:test");

const {
  normalizeChannelIdInput,
  normalizeKeywordList,
} = require("./youtube_analysis_utils");

test("normalizeChannelIdInput supports @OOO channel ids", () => {
  assert.deepEqual(normalizeChannelIdInput("@GoogleDevelopers"), {
    type: "channel_id",
    value: "@GoogleDevelopers",
  });
  assert.deepEqual(normalizeChannelIdInput("@official_GS25"), {
    type: "channel_id",
    value: "@official_GS25",
  });
});

test("normalizeChannelIdInput rejects URLs and non-channel-id values", () => {
  assert.throws(
    () => normalizeChannelIdInput("https://www.youtube.com/@GoogleDevelopers"),
    /채널 URL이 아니라 채널 ID를 입력해주세요/,
  );
  assert.throws(
    () => normalizeChannelIdInput("GoogleDevelopers"),
    /채널 ID는 채널 URL 속 @OOO 형식이어야 합니다/,
  );
  assert.throws(
    () => normalizeChannelIdInput("UC_x5XG1OV2P6uZZ5FSM9Ttw"),
    /채널 ID는 채널 URL 속 @OOO 형식이어야 합니다/,
  );
});

test("normalizeKeywordList supports strings and arrays", () => {
  assert.deepEqual(normalizeKeywordList("cafe 25, 커피\n라떼"), ["cafe 25", "커피", "라떼"]);
  assert.deepEqual(normalizeKeywordList([" cafe 25 ", "", "커피"]), ["cafe 25", "커피"]);
  assert.deepEqual(normalizeKeywordList(null), []);
});
