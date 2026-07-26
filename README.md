# 학습 허브 (study-hub)

대표님이 슬랙 비공개 채널 **#ceoworkplace** 에 던져둔 링크를, 요나단이 **원문을 한 글자도 안 흘리고** 긁어와
번역·검토해 날짜별 학습 카드로 쌓아두는 도구입니다. 대표님은 읽고 버튼 하나만 누르면 됩니다.

화면: https://kevintheeco.github.io/study-hub/

---

## 왜 만들었나

슬랙 기본 "워크스페이스 분석하기"로는 안 되는 게 세 가지 있었습니다.

- **노션이 통째로 비어 옵니다.** 노션 페이지는 브라우저에서 자바스크립트로 그려져서, 주소를 그냥 받아오면 껍데기만 옵니다.
- **일반 웹은 요약본만 옵니다.** 원문 대신 3줄 요약이 돌아오고, 그 과정에서 코드·프롬프트가 사라집니다.
- 영어 번역, 원본 링크 보존, "우리가 이미 가진 것과 대조"는 애초에 없습니다.

## 흐름

```
슬랙 #ceoworkplace
   ↓ study-collect.js      링크만 걷어 정제·중복제거 (단축링크 최종 주소까지 추적)
   ↓ study-fetch-all.js    종류별로 원문을 무손실 추출 → local/raw/*.md
   ↓ 요나단(Opus 5)         PROMPT.md 규칙대로 번역·CTO 검토 → cards/*.json
   ↓ study-push.js         검사 통과한 카드만 파이어베이스로
학습 허브 화면 (index.html)
```

### 종류별 추출 통로

| 종류 | 통로 |
|---|---|
| 노션 | 노션 내부 API(`loadPageChunk`)로 블록 원본을 받아 마크다운으로 직접 조립 — 코드블록 언어까지 보존 |
| 유튜브 | `yt-fetch.py`(자막) → 실패 시 `yt.js` |
| 구글 문서·슬라이드·시트 | 공식 내보내기 주소 |
| 깃허브 | README 원본 + 저장소 메타 |
| 일반 웹 | HTML → 마크다운 (`<pre>` 코드 보존) |
| 로그인 필요(드라이브 등) | 링크만 남기고 "직접 열어보세요" 표시 |

## 쓰는 법

```bash
node tools/study-collect.js --all      # 채널 처음부터 링크 걷기 (--save 로 체크포인트 기록)
node tools/study-fetch-all.js          # 아직 안 뽑은 원문 전부 추출
node tools/study-fetch-all.js --report # 뽑힌 것/실패한 것 요약
node tools/study-push.js --check cards # 카드 검사만 (규칙 위반 잡아냄)
node tools/study-push.js cards         # 검사 통과한 카드 올리기
node tools/study-push.js --stats       # 지금 올라가 있는 카드 현황
```

## 규칙 문서

- **`PROMPT.md`** — 분석할 때 반드시 따르는 규칙(무손실 3원칙·번역·대조·판정 4단계)과 카드 JSON 스키마
- **`ASSETS.md`** — 우리가 이미 가진 자산 목록. "이미 비슷한 게 있다" 판정은 여기 실제 이름을 짚을 수 있을 때만

## 보관 원칙

원문과 번역본은 **저장소에 올라가지 않습니다**(`local/`, `cards/` 는 gitignore). 남의 글이라 공개 저장소에 두지 않고
파이어베이스에만 둡니다. 이 저장소에는 화면과 도구 코드만 있습니다.
