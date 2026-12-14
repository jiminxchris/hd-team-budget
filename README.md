# 팀 예산관리 (구글 시트 + Apps Script + GitHub Pages)

구글 스프레드시트를 DB로 쓰는 팀 예산관리 페이지입니다. 부서·항목별 연간예산 대비 집행률을 보고, 지출을 등록·수정·삭제합니다.

> ⚠ **가상 데이터 전용 데모입니다.** 로그인이 없고, API 주소를 아는 사람은 누구나 데이터를 읽고 쓸 수 있습니다. 실제 예산·지출·개인정보를 넣지 마세요. 자세한 내용은 아래 [보안 한계](#보안-한계)를 보세요.

## 기능

- **조회:** 부서·항목·기간 필터, 항목별 예산 대비 집행률 표(100% 초과 강조), 지출 목록
- **등록·수정·삭제:** 삭제는 행을 지우지 않고 상태만 `삭제`로 바꿈
- **검증(서버에서 최종 판단):** 금액은 양의 정수, 예산 시트에 있는 부서·항목만, 실제 날짜만. 예산을 넘으면 저장 후 경고 표시
- **변경이력:** 모든 등록·수정·삭제를 `변경이력` 시트에 이전값·새값과 함께 기록, 화면에서 최근 50건 확인
- **동시 저장 보호:** `LockService` 로 쓰기를 하나씩 처리, 수정·삭제는 불러온 뒤 다른 사람이 바꿨으면 거부

## 구조

```
[브라우저: GitHub Pages]                    [Google]
docs/index.html  ──fetch POST(text/plain)──▶ Apps Script 웹앱 (apps-script/Code.gs)
docs/app.js      ◀────────── JSON ──────────      │
docs/config.js   (웹앱 주소)                       ▼
                                              구글 시트 (예산 / 지출 / 변경이력)
```

| 경로 | 내용 |
|---|---|
| `apps-script/Code.gs` | 웹앱 API (시트 읽기·쓰기, 검증, 잠금, 이력) |
| `apps-script/appsscript.json` | 웹앱 설정 (실행: 소유자, 액세스: 모든 사용자) |
| `docs/` | GitHub Pages 로 공개되는 화면 (순수 HTML/CSS/JS) |
| `prd.md` · `plan.md` · `status.md` | 요구사항 · 단계 계획 · 진행 기록 |

화면 → API 요청은 모두 `POST` + `Content-Type: text/plain` 입니다. `application/json` 을 쓰면 브라우저가 사전 요청(OPTIONS)을 보내는데 Apps Script 가 이를 처리하지 못해 CORS 오류가 납니다.

## 직접 만들어 보기

1. 새 구글 스프레드시트를 만들고 **확장 프로그램 → Apps Script** 를 엽니다.
2. `apps-script/Code.gs` 내용을 붙여 넣고 저장한 뒤, 함수 `setupSheets` 를 실행합니다. 시트 3개와 가상 데이터(부서 3 × 항목 4, 지출 30건)가 만들어집니다.
3. **배포 → 새 배포 → 웹 앱**, 실행: **나**, 액세스: **모든 사용자** 로 배포하고 웹앱 주소(`…/exec`)를 복사합니다.
4. `docs/config.js` 의 `WEB_APP_URL` 을 그 주소로 바꿉니다.
5. `docs/index.html` 을 브라우저로 열거나, 저장소 **Settings → Pages** 에서 `main` 브랜치 `/docs` 폴더로 공개합니다.

코드를 고친 뒤에는 **배포 관리 → 수정 → 새 버전** 으로 배포해야 반영됩니다. "새 배포"를 만들면 주소가 바뀝니다.
[clasp](https://github.com/google/clasp) 를 쓰면 `clasp push` → `clasp create-version` → `clasp redeploy <배포ID> -V <버전>` 으로 같은 일을 명령줄에서 할 수 있습니다(`apps-script/.clasp.json` 은 직접 만들고, 저장소에는 올리지 않습니다).

## API

요청 본문 `{"action": "...", ...}`, 응답 `{"ok": true, "data": ..., "warnings"?: [...]}` 또는 `{"ok": false, "error": "..."}`

| action | 입력 |
|---|---|
| `getMeta` | — |
| `listExpenses` | `dept?`, `item?`, `from?`, `to?` (yyyy-MM-dd) |
| `createExpense` | `expense: {일자, 부서, 항목, 금액, 내용, 작성자}` |
| `updateExpense` | `id`, `expense`, `baseUpdatedAt?` |
| `deleteExpense` | `id`, `baseUpdatedAt?` |
| `getHistory` | `limit?`(기본 50, 최대 200), `id?` |

## 보안 한계

1. **웹앱 주소를 아는 사람은 누구나 읽고 쓸 수 있습니다.** 웹앱은 소유자 권한으로 실행되고 호출자를 확인하지 않습니다. 주소는 `docs/config.js` 에 들어 있어 이 저장소와 페이지에서 누구나 볼 수 있습니다. 그래서 **가상 데이터만** 씁니다.
2. **페이지에 넣는 비밀번호는 보안이 아닙니다.** 정적 페이지의 코드는 누구나 볼 수 있고, API 를 직접 호출하면 화면을 거치지 않아도 됩니다. 그래서 비밀번호 기능을 넣지 않았습니다.
3. **작성자 값은 신원을 보장하지 않습니다.** 누구나 아무 이름이나 입력할 수 있습니다.
4. **변경이력은 감사 증적이 아닙니다.** 시트 편집 권한이 있는 사람은 시트를 직접 고칠 수 있습니다.

실제 데이터를 다루려면 Google 계정 로그인(액세스: 도메인 내 사용자)과 서버측 권한 검사가 필요합니다. 더 이상 쓰지 않을 때는 Apps Script 배포를 보관(archive)해 주소를 막으세요.
