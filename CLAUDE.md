# CLAUDE.md — 팀 예산관리

구글 시트를 DB로, Apps Script 웹앱을 API로, GitHub Pages 정적 페이지를 화면으로 쓰는 팀 예산관리 도구.
요구사항은 `prd.md`, 단계는 `plan.md`, 진행 상황은 `status.md`.

## 작업 규칙

1. **작업을 시작하면 `prd.md` → `plan.md` → `status.md` 를 먼저 읽는다.** 현재 단계와 남은 질문을 확인한 뒤 움직인다.
2. **구현 전에 계획을 확인받는다.** `plan.md` 가 사용자 확인을 받기 전에는 코드를 쓰지 않는다. 진행 중 계획을 바꿔야 하면 먼저 `plan.md` 를 고치고 다시 확인받는다.
3. **한 번에 한 단계.** 단계를 끝내면 👤 표시된 사용자 할 일을 안내하고, 사용자 확인 결과를 받은 뒤 다음 단계로 간다.
4. **단계가 끝나면 `status.md` 를 갱신한다.** 체크리스트 상태, 작업 기록(날짜), 결정 사항, 남은 질문.
5. **가상 데이터만 쓴다.** 실제 이름·부서·금액·개인정보를 코드, 시트 예시, 문서, 커밋에 넣지 않는다. 사용자가 실제 데이터를 주면 쓰지 말고 이유(prd.md 7장)를 설명한다.
6. **비밀값을 파일에 쓰지 않는다.** API 키, 토큰, 비밀번호, 개인 계정 정보는 어떤 파일에도 적지 않는다. 웹앱 주소는 `docs/config.js` 에만 두고 다른 문서·로그에 복사하지 않는다.
   - v2 로그인: 비밀번호 확인은 **서버(Apps Script)에서만** 한다. 화면에 비밀번호·해시를 두지 않는다. 시험용 계정 비밀번호를 받아도 코드·문서·커밋·로그에 적지 않는다.
   - **유일한 예외 (2026-12-14 사용자 지시):** 프로젝트 루트의 `accounts.local.json` 에 처음 계정(admin·tadmin·tester)의 비밀번호를 둔다. `.gitignore` 대상이라 커밋하지 않는다. 이 파일의 내용을 다른 파일·문서·커밋·로그에 옮기지 않고, `.gitignore` 에서 빼지 않는다. 커밋 전에는 `git status` 에 이 파일이 없는지 확인한다. 실제 웹앱 시험에 필요하면 이 파일에서 읽되 값을 출력하지 않는다.
   - 계정은 시트 메뉴(`팀예산`)로만 만든다. 비밀번호 원문은 저장하지 않고 솔트 + SHA-256 반복 해시만 `사용자` 시트에 둔다.
7. **모르면 묻는다.** 요구사항이 애매하거나, 사용자 환경(구글 계정, 배포 상태, 저장소)에 대한 가정이 필요하면 추측하지 말고 질문한다.

## 구조

```
apps-script/Code.gs          Apps Script: API·로그인·권한·시트 메뉴 (clasp 로 올림. 로컬 파일이 원본)
apps-script/appsscript.json  웹앱 설정 (함부로 바꾸지 않음)
apps-script/.clasp.json      스크립트 ID (.gitignore 대상)
docs/index.html              화면
docs/app.js                  화면 로직 (로그인·지출 관리·SVG 시각화)
docs/config.js               WEB_APP_URL 한 줄
accounts.local.json          처음 계정 비밀번호 (.gitignore 대상, 규칙 6 예외)
README.md prd.md plan.md status.md CLAUDE.md .gitignore
```

## 기술 규칙

- **통신:** 화면 → Apps Script 는 항상 `POST` + `Content-Type: text/plain;charset=utf-8`, 본문은 `JSON.stringify({action, token, ...})`. 로그인 토큰은 `sessionStorage` 에 두고 **본문의 `token`** 으로 보낸다(`login` 만 토큰 없음). `application/json`·커스텀 헤더(Authorization 포함) 금지(preflight 로 CORS 실패).
- **응답 형식:** `{ok:true, data, warnings?}` / `{ok:false, error, code?}`. 로그인이 필요하면(토큰 없음·만료·비밀번호 변경으로 무효) `code:'AUTH'` 를 보내고, 화면은 이 값을 보고 로그인 화면으로 돌아간다. `ContentService.createTextOutput(JSON.stringify(...)).setMimeType(ContentService.MimeType.JSON)`.
- **서버가 최종 검증.** 화면 검증은 안내용일 뿐 서버에서 같은 검사를 반드시 다시 한다.
- **권한은 서버에서만.** 새 action 은 `Code.gs` 의 `PUBLIC_ROUTES`(토큰 불필요, 지금은 `login` 뿐)나 `ROUTES`(토큰 필요, 처리 함수는 `(req, user)`)에 직접 넣는다. 일반 사용자 제한은 `checkTeam_`(본인 팀 부서만)·`checkOwner_`(본인 건만 수정·삭제)로 서버에서 검사하고, 작성자는 서버가 로그인 아이디로 채운다. 화면에서 버튼을 숨기는 것은 편의일 뿐이다.
- **시트 쓰기는 `LockService.getScriptLock()` 안에서**(`withLock_`). 지출은 대상 행 재조회 → 검증 → 쓰기 → 변경이력 추가 → `finally` 에서 잠금 해제. `사용자` 시트 쓰기(계정 추가·비밀번호·상태)도 잠금 안에서 하지만 변경이력은 남기지 않는다. 예외: `로그인기록` 은 잠금 없이 `appendRow` 한 줄(실패해도 로그인은 막지 않음). 세션·로그인 실패 횟수는 시트가 아니라 `CacheService` 에 둔다.
- **삭제는 상태만 `삭제`로.** 행을 지우는 코드(`deleteRow` 등)를 쓰지 않는다.
- **날짜는 텍스트**(`yyyy-MM-dd`, 일시는 `yyyy-MM-dd HH:mm:ss`, 시간대 `Asia/Seoul`)로 저장해 시간대 변환 문제를 피한다.
- 시트(예산·지출·변경이력·사용자·로그인기록)·열 이름과 보안 값(`PASSWORD_ITERATIONS`=2000, `SESSION_TTL_SEC`=6시간, `LOGIN_FAIL` 5번/10분)은 `Code.gs` 상단 상수로 한 곳에서 관리한다. 해시는 `v1$<반복횟수>$…` 형식이라 반복 횟수를 바꿔도 기존 계정은 그대로 검증된다(속도는 편집기 `testHashSpeed()` 로 측정).
- 화면은 순수 HTML/CSS/JS. 외부 라이브러리·빌드 도구 없이. 사용자 입력은 `textContent` 로 넣어 HTML 주입을 막는다.
- Apps Script 는 로컬에서 실행할 수 없다. 배포는 clasp 로 Claude 가 한다(2026-12-14 사용자 지시, 아래 "배포").

## 배포 (clasp)

- 설정: `apps-script/.clasp.json`(스크립트 ID, `.gitignore` 대상), 로그인 토큰은 사용자 홈 폴더의 `.clasprc.json`(프로젝트 밖). 둘 다 저장소·문서에 내용을 옮기지 않는다.
- `apps-script/appsscript.json` 은 웹앱 설정(`executeAs: USER_DEPLOYING`, `access: ANYONE_ANONYMOUS`)을 담고 있으니 함부로 바꾸지 않는다.
- 절차 (`apps-script/` 에서):
  1. `clasp push -f` — Code.gs·appsscript.json 업로드
  2. `clasp create-version "<설명>"` — 새 버전 번호 확인
  3. `clasp redeploy <배포ID> -V <버전> -d "<설명>"` — **기존 배포**를 새 버전으로. 배포 ID 는 `docs/config.js` 웹앱 주소의 `/s/` 와 `/exec` 사이. `clasp deploy`(새 배포)는 주소가 바뀌므로 쓰지 않는다.
  4. 실제 웹앱에 요청을 보내 확인. Windows 명령줄 인자로 한글을 보내면 깨지므로 Node `fetch` 로 보낸다.
     재배포 직후 몇 초 동안은 이전 버전이 응답할 수 있다. 실패하면 잠시 뒤 다시 확인하고 판단한다.
- 출력에 배포 ID·토큰이 나오면 잘라서 보여 준다.

## 보안 한계 (항상 기억)

- 웹앱 주소는 공개다. v2 부터 `login` 외의 요청은 토큰이 있어야 하지만, 누구나 `login` 에 비밀번호를 대입해 볼 수 있다(5번 실패 → 10분 잠금으로 늦출 뿐) → 가상 데이터만, 다른 곳에서 쓰는 비밀번호 금지.
- 시트 편집 권한이 있는 사람은 `사용자` 시트의 해시·솔트까지 모두 본다 → 시트 공유는 관리자에게만.
- 정적 페이지의 JS·HTML 은 누구나 볼 수 있다 → 비밀번호 확인·권한 검사는 서버에서만 하고, 화면에 비밀번호·해시·권한 판단을 두지 않는다.
- 자세한 내용은 `prd.md` 7장.
