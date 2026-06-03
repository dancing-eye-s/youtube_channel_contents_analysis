# YouTube Analysis

YouTube Data API v3를 사용해 채널의 업로드 영상 데이터를 수집하고, 제목/설명 키워드와 게시일 기준으로 필터링한 뒤 CSV/XLSX로 다운로드하는 웹 서비스입니다.

## Local Run

```bash
npm start
```

기본 주소는 `http://localhost:4173`입니다.

## Test

```bash
npm test
```

## Vercel

Vercel은 `vercel.json` 설정에 따라 `youtube_analysis_server.js`를 Node 서버리스 함수로 실행합니다.

## Input

채널 ID는 YouTube 채널 URL 속 `@OOO` 형식만 입력합니다.

예:

```text
@abcdefg
```
