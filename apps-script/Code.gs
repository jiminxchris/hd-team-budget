/**
 * 팀 예산관리 — Apps Script (구글 시트에 연결된 스크립트)
 *
 * ⚠ 가상 데이터 전용. 웹앱 주소를 아는 사람은 누구나 읽고 쓸 수 있다. (prd.md 7장)
 *
 * 이 파일이 원본이다. 고친 뒤에는 Apps Script 편집기에 붙여 넣고 저장한다.
 */

// ───────────────────────── 상수 ─────────────────────────

const TZ = 'Asia/Seoul';

const SHEET = {
  BUDGET: '예산',
  EXPENSE: '지출',
  HISTORY: '변경이력',
  USERS: '사용자',
  LOGINS: '로그인기록',
};

const HEADERS = {
  BUDGET: ['부서', '항목', '연간예산'],
  EXPENSE: ['ID', '일자', '부서', '항목', '금액', '내용', '작성자', '상태', '수정일시'],
  HISTORY: ['일시', '작업', '대상ID', '이전값', '새값', '작업자'],
  USERS: ['아이디', '이름', '팀', '역할', '상태', '비밀번호해시', '솔트', '비밀번호변경일시', '생성일시'],
  LOGINS: ['일시', '아이디', '결과'],
};

const ROLE = { ADMIN: '관리자', USER: '일반' };
const USER_STATUS = { ACTIVE: '사용', DISABLED: '중지' };

// 비밀번호 해시: 솔트 + SHA-256 반복. 저장 형식 "v1$<반복횟수>$<base64>" (횟수를 바꿔도 기존 해시 검증 가능)
const PASSWORD_ITERATIONS = 2000; // Apps Script 측정: 1000회≈0.65s, 3000회≈2.0s
const PASSWORD_RULE = { MIN: 8, MAX: 64 };
const USER_ID_PATTERN = /^[a-z0-9._-]{3,20}$/;

const STATUS = { ACTIVE: '정상', DELETED: '삭제' };
const ACTION = { CREATE: '등록', UPDATE: '수정', DELETE: '삭제' };
const ID_PREFIX = 'EXP-';

const LOCK_WAIT_MS = 10000;   // 잠금 대기 최대 시간
const MAX_LEN = { '내용': 200, '작성자': 30 };
const EDITABLE_FIELDS = ['일자', '부서', '항목', '금액', '내용']; // 화면에서 바꿀 수 있는 값 (작성자는 서버가 채움)

const SESSION_TTL_SEC = 6 * 60 * 60;          // 로그인 유지 6시간 (CacheService 최대값)
const LOGIN_FAIL = { MAX: 5, LOCK_SEC: 600 }; // 5번 연속 실패 → 10분 잠금

// 지출 한 행을 쓸 때의 셀 서식. 금액만 숫자, 나머지는 텍스트('@').
// 텍스트 서식이면 '=…' 로 시작하는 입력도 수식이 아니라 글자로 저장된다(수식 주입 방지).
const EXPENSE_FORMATS = ['@', '@', '@', '@', '#,##0', '@', '@', '@', '@'];

// ───────────────────── 1단계: 시트 초기화 ─────────────────────

/**
 * 시트 3개를 만들고 가상 데이터를 넣는다.
 * 지출 시트에 이미 데이터가 있으면 덮어쓰지 않고 멈춘다.
 * 모두 지우고 다시 만들려면 resetSheets() 를 실행한다.
 */
function setupSheets() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const existing = ss.getSheetByName(SHEET.EXPENSE);
  if (existing && existing.getLastRow() > 1) {
    throw new Error(
      '지출 시트에 이미 데이터가 있어 멈췄습니다. ' +
      '모두 지우고 가상 데이터로 다시 만들려면 resetSheets() 를 실행하세요.'
    );
  }
  buildSheets_(ss);
}

/**
 * 주의: 예산·지출·변경이력·사용자·로그인기록 시트를 모두 지우고 가상 데이터로 다시 만든다.
 * 비밀번호가 설정된 계정이 하나라도 있으면 멈춘다(계정 보호).
 * 그때는 시트의 '팀예산 → 전체 초기화' 메뉴(확인 창 있음)를 쓴다.
 */
function resetSheets() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (countUsersWithPassword_(ss) > 0) {
    throw new Error(
      '비밀번호가 설정된 계정이 있어 멈췄습니다. 계정까지 모두 지우려면 ' +
      '스프레드시트의 "팀예산 → 전체 초기화" 메뉴를 쓰세요.'
    );
  }
  buildSheets_(ss);
}

function countUsersWithPassword_(ss) {
  const sh = ss.getSheetByName(SHEET.USERS);
  if (!sh || sh.getLastRow() < 2) return 0;
  const col = HEADERS.USERS.indexOf('비밀번호해시') + 1;
  return sh.getRange(2, col, sh.getLastRow() - 1, 1).getValues()
    .filter(function (r) { return text_(r[0]); }).length;
}

function buildSheets_(ss) {
  ss.setSpreadsheetTimeZone(TZ);

  // 예산
  const budget = prepareSheet_(ss, SHEET.BUDGET, HEADERS.BUDGET);
  const budgetRows = sampleBudgets_();
  budget.getRange(2, 1, budgetRows.length, HEADERS.BUDGET.length).setValues(budgetRows);
  budget.getRange(2, 3, budgetRows.length, 1).setNumberFormat('#,##0');

  // 지출 — ID·일자·수정일시는 텍스트 서식 (시간대 변환 방지)
  const expense = prepareSheet_(ss, SHEET.EXPENSE, HEADERS.EXPENSE);
  const expenseRows = sampleExpenses_();
  const n = expenseRows.length;
  expense.getRange(2, 1, n, 2).setNumberFormat('@');  // ID, 일자
  expense.getRange(2, 9, n, 1).setNumberFormat('@');  // 수정일시
  expense.getRange(2, 1, n, HEADERS.EXPENSE.length).setValues(expenseRows);
  expense.getRange(2, 5, n, 1).setNumberFormat('#,##0');  // 금액

  // 변경이력 — 머리글만. 초기 데이터는 이력에 남기지 않는다.
  const history = prepareSheet_(ss, SHEET.HISTORY, HEADERS.HISTORY);
  history.getRange('A:A').setNumberFormat('@');

  // 사용자 — 가상 계정 5개. 비밀번호는 비워 둔다(로그인 불가, 관리자가 메뉴로 설정).
  const users = prepareSheet_(ss, SHEET.USERS, HEADERS.USERS);
  const userRows = sampleUsers_();
  users.getRange(2, 1, userRows.length, HEADERS.USERS.length)
    .setNumberFormat('@')
    .setValues(userRows);

  // 로그인기록 — 머리글만
  const logins = prepareSheet_(ss, SHEET.LOGINS, HEADERS.LOGINS);
  logins.getRange('A:C').setNumberFormat('@');

  removeEmptyDefaultSheet_(ss);

  Logger.log('완료: 예산 %s행, 지출 %s건, 사용자 %s명(비밀번호 미설정), 변경이력·로그인기록 0건',
    budgetRows.length, n, userRows.length);
}

/** 시트를 만들거나 비우고, 머리글을 넣는다. */
function prepareSheet_(ss, name, headers) {
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
  } else {
    sh.clear();
  }
  sh.getRange(1, 1, 1, headers.length)
    .setValues([headers])
    .setFontWeight('bold')
    .setBackground('#f1f3f4');
  sh.setFrozenRows(1);
  return sh;
}

/** 새 스프레드시트에 기본으로 있는 빈 시트(시트1/Sheet1)가 비어 있으면 지운다. */
function removeEmptyDefaultSheet_(ss) {
  ['시트1', 'Sheet1'].forEach(function (name) {
    const sh = ss.getSheetByName(name);
    if (sh && sh.getLastRow() === 0 && ss.getSheets().length > 1) {
      ss.deleteSheet(sh);
    }
  });
}

// ───────────────────────── 가상 데이터 ─────────────────────────

/** 부서 3 × 항목 4 = 12행. 금액은 모두 가상. */
function sampleBudgets_() {
  return [
    ['기획팀', '회의비', 2000000],
    ['기획팀', '교육비', 3000000],
    ['기획팀', '출장비', 2500000],
    ['기획팀', '소모품비', 1000000],
    ['개발팀', '회의비', 1500000],
    ['개발팀', '교육비', 5000000],
    ['개발팀', '출장비', 2000000],
    ['개발팀', '소모품비', 1200000],
    ['영업팀', '회의비', 3000000],
    ['영업팀', '교육비', 2000000],
    ['영업팀', '출장비', 3000000],
    ['영업팀', '소모품비', 800000],
  ];
}

/**
 * 지출 30건 (가상).
 * - 개발팀 소모품비: 1,340,000 / 1,200,000 → 이미 예산 초과 (강조 표시 확인용)
 * - 영업팀 출장비: 2,720,000 / 3,000,000 → 90.7% (다음 등록 시 초과 경고 확인용)
 */
function sampleExpenses_() {
  const raw = [
    ['2026-01-08', '기획팀', '회의비', 180000, '신년 기획회의 다과', '작성자A'],
    ['2026-01-15', '개발팀', '교육비', 600000, '클라우드 온라인 강의', '작성자B'],
    ['2026-01-22', '영업팀', '출장비', 450000, '부산 고객사 방문', '작성자C'],
    ['2026-02-03', '영업팀', '회의비', 320000, '거래처 미팅 식대', '작성자C'],
    ['2026-02-12', '개발팀', '소모품비', 350000, '키보드·마우스 교체', '작성자D'],
    ['2026-02-20', '기획팀', '소모품비', 120000, '문구류 구매', '작성자A'],
    ['2026-03-05', '기획팀', '교육비', 700000, '데이터 분석 교육', '작성자A'],
    ['2026-03-11', '영업팀', '출장비', 520000, '대구 영업 출장', '작성자C'],
    ['2026-03-18', '개발팀', '회의비', 90000, '스프린트 회고 다과', '작성자B'],
    ['2026-03-27', '개발팀', '출장비', 380000, '기술 컨퍼런스 교통비', '작성자D'],
    ['2026-04-02', '영업팀', '교육비', 400000, '협상 스킬 워크숍', '작성자C'],
    ['2026-04-14', '기획팀', '출장비', 610000, '제주 현장 조사', '작성자A'],
    ['2026-04-23', '개발팀', '소모품비', 420000, '모니터 거치대', '작성자D'],
    ['2026-05-07', '영업팀', '회의비', 280000, '분기 실적 회의', '작성자E'],
    ['2026-05-15', '개발팀', '교육비', 1200000, '보안 인증 과정', '작성자B'],
    ['2026-05-28', '영업팀', '출장비', 690000, '광주·전주 순회 영업', '작성자C'],
    ['2026-06-04', '기획팀', '회의비', 150000, '상반기 점검 회의', '작성자A'],
    ['2026-06-17', '영업팀', '소모품비', 210000, '판촉물 포장재', '작성자E'],
    ['2026-06-25', '개발팀', '소모품비', 310000, 'USB 허브·케이블', '작성자D'],
    ['2026-07-09', '기획팀', '교육비', 450000, '기획서 작성 교육', '작성자A'],
    ['2026-07-21', '영업팀', '출장비', 580000, '대전 고객사 방문', '작성자C'],
    ['2026-08-06', '개발팀', '출장비', 450000, '협력사 기술 미팅', '작성자B'],
    ['2026-08-19', '영업팀', '회의비', 360000, '신규 고객 설명회', '작성자E'],
    ['2026-09-02', '기획팀', '소모품비', 95000, '프린터 토너', '작성자A'],
    ['2026-09-16', '개발팀', '교육비', 800000, '사내 세미나 강사료', '작성자B'],
    ['2026-09-30', '영업팀', '출장비', 480000, '울산 공장 방문', '작성자C'],
    ['2026-10-13', '개발팀', '소모품비', 260000, '노트북 가방', '작성자D'],
    ['2026-10-28', '기획팀', '출장비', 540000, '서울 박람회 참관', '작성자A'],
    ['2026-11-10', '영업팀', '교육비', 350000, 'CS 교육', '작성자E'],
    ['2026-11-24', '기획팀', '회의비', 210000, '연간 계획 회의', '작성자A'],
  ];
  return raw.map(function (r, i) {
    return [
      formatId_(i + 1), // ID
      r[0],             // 일자
      r[1],             // 부서
      r[2],             // 항목
      r[3],             // 금액
      r[4],             // 내용
      SAMPLE_WRITER_IDS[r[5]], // 작성자 → 가상 계정 아이디
      STATUS.ACTIVE,    // 상태
      r[0] + ' 09:00:00', // 수정일시
    ];
  });
}

/** 가상 데이터의 작성자 이름 → 가상 계정 아이디 */
const SAMPLE_WRITER_IDS = {
  '작성자A': 'user.a', '작성자B': 'user.b', '작성자C': 'user.c', '작성자D': 'user.d', '작성자E': 'user.e',
};

/** 가상 일반 계정 5개 (팀 = 각자 지출을 등록한 부서). 비밀번호·솔트는 비움. */
function sampleUsers_() {
  const now = nowText_();
  return [
    ['user.a', '작성자A', '기획팀'],
    ['user.b', '작성자B', '개발팀'],
    ['user.c', '작성자C', '영업팀'],
    ['user.d', '작성자D', '개발팀'],
    ['user.e', '작성자E', '영업팀'],
  ].map(function (u) {
    return [u[0], u[1], u[2], ROLE.USER, USER_STATUS.ACTIVE, '', '', '', now];
  });
}

// ───────────────────── 2단계: 웹앱 진입점 ─────────────────────

/** 상태 확인용. 브라우저 주소창에서 웹앱 주소를 열면 alive 가 나온다. */
function doGet() {
  return json_({ ok: true, data: 'alive' });
}

/**
 * 화면의 모든 요청은 POST + Content-Type: text/plain 으로 온다.
 * 본문: {"action": "...", ...}
 * 응답: {ok:true, data, warnings?} 또는 {ok:false, error}
 */
function doPost(e) {
  let req;
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '');
  } catch (err) {
    return json_({ ok: false, error: '요청 본문이 올바른 JSON 이 아닙니다.' });
  }
  return json_(handle_(req));
}

/** 토큰 없이 부를 수 있는 action */
const PUBLIC_ROUTES = {
  login: login_,
};

/** 로그인 토큰이 있어야 하는 action. 처리 함수는 (req, user) 를 받는다. */
const ROUTES = {
  logout: logout_,
  me: me_,
  changePassword: changePassword_,
  getMeta: getMeta_,
  listExpenses: listExpenses_,
  createExpense: createExpense_,
  updateExpense: updateExpense_,
  deleteExpense: deleteExpense_,
  getHistory: getHistory_,
};

/** 요청 객체를 받아 응답 객체를 돌려준다. (테스트 함수에서도 직접 부른다) */
function handle_(req) {
  try {
    if (!req || typeof req !== 'object') throw userError_('요청 형식이 잘못되었습니다.');
    // 목록에 직접 적은 이름만 허용 ('constructor'·'toString' 같은 기본 속성 차단)
    const action = typeof req.action === 'string' ? req.action : '';
    const own = function (o) { return Object.prototype.hasOwnProperty.call(o, action) ? o[action] : null; };
    let result;
    if (own(PUBLIC_ROUTES)) {
      result = own(PUBLIC_ROUTES)(req) || {};
    } else {
      const fn = own(ROUTES);
      if (!fn) throw userError_('알 수 없는 action: ' + (action || '(없음)'));
      const user = getSessionUser_(req.token); // 권한 검사는 서버에서만
      if (!user) throw authError_('로그인이 필요합니다. 다시 로그인하세요.');
      result = fn(req, user) || {};
    }
    const res = { ok: true, data: result.data };
    if (result.warnings && result.warnings.length) res.warnings = result.warnings;
    return res;
  } catch (err) {
    if (!err.isUserError) console.error(err && err.stack ? err.stack : err);
    const res = { ok: false, error: err.isUserError ? err.message : '서버 오류: ' + err.message };
    if (err.code) res.code = err.code;
    return res;
  }
}

// ───────────────────── 2단계: 조회 API ─────────────────────

/** 예산 목록, 부서·항목 목록, 사용자 목록(해시 제외), 내 정보 */
function getMeta_(req, user) {
  const budgets = readBudgets_();
  return {
    data: {
      budgets: budgets,
      depts: unique_(budgets.map(function (b) { return b['부서']; })),
      items: unique_(budgets.map(function (b) { return b['항목']; })),
      users: readUserRows_().map(function (r) { return publicUser_(r.u); }),
      me: user || null,
    },
  };
}

/**
 * 지출 목록 + 항목별 집행률.
 * 입력: { dept?, item?, from?, to? }  (from·to 는 yyyy-MM-dd, 둘 다 포함)
 * - 목록: 상태 '정상' 만, 일자 내림차순
 * - 집행률: 예산은 부서 필터만 반영한 연간예산 합, 집행액은 모든 필터 반영
 */
function listExpenses_(req) {
  const dept = optText_(req.dept);
  const item = optText_(req.item);
  const from = optDate_(req.from, '시작일');
  const to = optDate_(req.to, '종료일');
  if (from && to && from > to) throw userError_('시작일이 종료일보다 늦습니다.');

  const expenses = readExpenses_().filter(function (x) {
    return x['상태'] === STATUS.ACTIVE &&
      (!dept || x['부서'] === dept) &&
      (!item || x['항목'] === item) &&
      (!from || x['일자'] >= from) &&
      (!to || x['일자'] <= to);
  });
  expenses.sort(function (a, b) {
    if (a['일자'] !== b['일자']) return a['일자'] < b['일자'] ? 1 : -1;
    return a['ID'] < b['ID'] ? 1 : -1;
  });

  const budgets = readBudgets_();
  const itemNames = unique_(budgets.map(function (b) { return b['항목']; }))
    .filter(function (name) { return !item || name === item; });

  const summary = itemNames.map(function (name) {
    const budget = sum_(budgets.filter(function (b) {
      return b['항목'] === name && (!dept || b['부서'] === dept);
    }).map(function (b) { return b['연간예산']; }));
    const spent = sum_(expenses.filter(function (x) {
      return x['항목'] === name;
    }).map(function (x) { return x['금액']; }));
    return {
      '항목': name,
      '예산': budget,
      '집행액': spent,
      '잔액': budget - spent,
      '집행률': rate_(spent, budget),
    };
  });

  return { data: { expenses: expenses, summary: summary } };
}

// ───────────────────── 4단계: 등록 ─────────────────────

/**
 * 지출 등록.
 * 입력: { expense: {일자, 부서, 항목, 금액, 내용} }
 * ID·작성자(로그인 아이디)·상태·수정일시는 서버가 채운다. 일반 사용자는 본인 팀 부서만. 예산을 넘으면 저장은 하고 warnings 로 알린다.
 */
function createExpense_(req, user) {
  const input = validateExpense_(req.expense, readBudgets_()); // 잠금 전에 입력부터 검사
  checkTeam_(user, input['부서']);

  return withLock_(function () {
    const sh = getSheet_(SHEET.EXPENSE);
    const all = readExpenses_();
    const now = nowText_();
    const expense = {
      'ID': formatId_(maxIdNumber_(all) + 1),
      '일자': input['일자'],
      '부서': input['부서'],
      '항목': input['항목'],
      '금액': input['금액'],
      '내용': input['내용'],
      '작성자': user['아이디'], // 로그인 아이디 (화면 입력 아님)
      '상태': STATUS.ACTIVE,
      '수정일시': now,
    };

    writeExpenseRow_(sh, sh.getLastRow() + 1, expense);
    appendHistory_(now, ACTION.CREATE, expense['ID'], null, expense, user['아이디']);
    SpreadsheetApp.flush();

    return {
      data: { expense: expense },
      warnings: budgetWarnings_(all.concat([expense]), expense),
    };
  });
}

// ───────────────────── 5단계: 수정 ─────────────────────

/**
 * 지출 수정.
 * 입력: { id, expense: {일자, 부서, 항목, 금액, 내용}, baseUpdatedAt? } — 작성자는 바뀌지 않는다
 * - baseUpdatedAt: 화면이 불러왔을 때의 수정일시. 그 사이 다른 사람이 바꿨으면 거부(덮어쓰기 방지).
 * - '삭제' 상태는 수정 불가. 바뀐 값이 없으면 거부.
 * ID·상태는 그대로, 수정일시는 갱신. 변경이력에 이전값·새값을 남긴다.
 */
function updateExpense_(req, user) {
  const id = text_(req.id);
  if (!id) throw userError_('수정할 지출 ID 가 없습니다.');
  const input = validateExpense_(req.expense, readBudgets_());
  checkTeam_(user, input['부서']);
  const baseUpdatedAt = text_(req.baseUpdatedAt);

  return withLock_(function () {
    const sh = getSheet_(SHEET.EXPENSE);
    const rows = readExpenseRows_();
    const found = findExpenseRow_(rows, id);
    const before = found.x;

    checkOwner_(user, before);
    if (before['상태'] === STATUS.DELETED) throw userError_('삭제된 지출은 수정할 수 없습니다: ' + id);
    if (baseUpdatedAt && baseUpdatedAt !== before['수정일시']) {
      throw userError_('다른 사람이 먼저 이 지출을 수정했습니다. 목록을 새로 불러온 뒤 다시 수정하세요.');
    }
    const changed = EDITABLE_FIELDS.some(function (f) { return input[f] !== before[f]; });
    if (!changed) throw userError_('바뀐 값이 없습니다.');

    const now = nowText_();
    const after = Object.assign({}, before, input, { '수정일시': now }); // 작성자는 그대로

    writeExpenseRow_(sh, found.row, after);
    appendHistory_(now, ACTION.UPDATE, id, before, after, user['아이디']);
    SpreadsheetApp.flush();

    const all = rows.map(function (r) { return r.x['ID'] === id ? after : r.x; });
    return {
      data: { expense: after },
      warnings: budgetWarnings_(all, after),
    };
  });
}

// ───────────────────── 6단계: 삭제 ─────────────────────

/**
 * 지출 삭제. 행을 지우지 않고 상태를 '삭제'로 바꾼다.
 * 입력: { id, baseUpdatedAt? }  (baseUpdatedAt 의미는 수정과 같다)
 * 이미 '삭제'면 거부. 변경이력에 이전값·새값을 남긴다.
 */
function deleteExpense_(req, user) {
  const id = text_(req.id);
  if (!id) throw userError_('삭제할 지출 ID 가 없습니다.');
  const baseUpdatedAt = text_(req.baseUpdatedAt);

  return withLock_(function () {
    const sh = getSheet_(SHEET.EXPENSE);
    const found = findExpenseRow_(readExpenseRows_(), id);
    const before = found.x;

    checkOwner_(user, before);
    if (before['상태'] === STATUS.DELETED) throw userError_('이미 삭제된 지출입니다: ' + id);
    if (baseUpdatedAt && baseUpdatedAt !== before['수정일시']) {
      throw userError_('다른 사람이 먼저 이 지출을 수정했습니다. 목록을 새로 불러온 뒤 다시 시도하세요.');
    }

    const now = nowText_();
    const after = Object.assign({}, before, { '상태': STATUS.DELETED, '수정일시': now });

    writeExpenseRow_(sh, found.row, after);
    appendHistory_(now, ACTION.DELETE, id, before, after, user['아이디']);
    SpreadsheetApp.flush();

    return { data: { id: id, expense: after } };
  });
}

// ───────────────────── 7단계: 변경이력 ─────────────────────

const HISTORY_LIMIT = { DEFAULT: 50, MAX: 200 };

/**
 * 변경이력 조회 (최신순).
 * 입력: { limit?, id? }  limit 기본 50·최대 200, id 를 주면 그 지출의 이력만.
 * 이전값·새값은 JSON 을 풀어 객체로 돌려준다(풀 수 없으면 원래 글자 그대로).
 */
function getHistory_(req) {
  let limit = Number(req.limit);
  if (!Number.isInteger(limit) || limit <= 0) limit = HISTORY_LIMIT.DEFAULT;
  limit = Math.min(limit, HISTORY_LIMIT.MAX);
  const id = text_(req.id);

  const rows = readObjects_(SHEET.HISTORY, HEADERS.HISTORY).map(function (r) {
    return {
      '일시': dateTimeText_(r['일시']),
      '작업': text_(r['작업']),
      '대상ID': text_(r['대상ID']),
      '이전값': parseJsonCell_(r['이전값']),
      '새값': parseJsonCell_(r['새값']),
      '작업자': text_(r['작업자']),
    };
  }).filter(function (h) {
    return h['작업'] && (!id || h['대상ID'] === id);
  });

  const total = rows.length;
  // 시트에는 추가 순서대로 쌓이므로 뒤에서부터 = 최신순
  const history = rows.slice(Math.max(0, total - limit)).reverse();
  return { data: { history: history, total: total } };
}

function parseJsonCell_(v) {
  const s = text_(v);
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch (err) {
    return s;
  }
}

/** ID 로 지출 행을 찾는다. 없거나 중복이면 오류. */
function findExpenseRow_(rows, id) {
  const hits = rows.filter(function (r) { return r.x['ID'] === id; });
  if (!hits.length) throw userError_('지출을 찾을 수 없습니다: ' + id);
  if (hits.length > 1) throw new Error('지출 ID 가 중복되어 있습니다: ' + id);
  return hits[0];
}

/**
 * 등록·수정 입력 검사. 통과하면 정리된 값을 돌려주고, 아니면 사용자용 오류를 던진다.
 * - 일자: yyyy-MM-dd 실제 날짜
 * - 부서·항목: 예산 시트에 있는 (부서, 항목) 조합
 * - 금액: 0보다 큰 정수
 * - 내용: 필수, 길이 제한 (작성자는 서버가 로그인 아이디로 채우므로 받지 않는다)
 */
function validateExpense_(raw, budgets) {
  if (!raw || typeof raw !== 'object') throw userError_('지출 정보가 없습니다.');
  const errors = [];

  const date = text_(raw['일자']);
  if (!isValidDate_(date)) errors.push('일자는 yyyy-MM-dd 형식의 실제 날짜여야 합니다.');

  const dept = text_(raw['부서']);
  const item = text_(raw['항목']);
  if (!dept || !item) {
    errors.push('부서와 항목을 선택하세요.');
  } else if (!budgets.some(function (b) { return b['부서'] === dept && b['항목'] === item; })) {
    errors.push('등록되지 않은 부서·항목입니다: ' + dept + ' / ' + item);
  }

  const amount = parseAmount_(raw['금액']);
  if (amount === null) errors.push('금액은 0보다 큰 정수(원)여야 합니다.');

  const memo = text_(raw['내용']);
  if (!memo) errors.push('내용을 입력하세요.');
  if (memo.length > MAX_LEN['내용']) errors.push('내용은 ' + MAX_LEN['내용'] + '자 이하로 입력하세요.');
  // 시트가 수식으로 해석할 수 있는 시작 글자는 받지 않는다 (수식 주입 방지)
  if (/^[=+\-@]/.test(memo)) errors.push('내용은 =, +, -, @ 로 시작할 수 없습니다.');

  if (errors.length) throw userError_(errors.join('\n'));
  return { '일자': date, '부서': dept, '항목': item, '금액': amount, '내용': memo };
}

/** 숫자 또는 숫자 문자열(쉼표 허용)을 양의 정수로. 아니면 null. */
function parseAmount_(v) {
  let n;
  if (typeof v === 'number') {
    n = v;
  } else {
    const s = text_(v).replace(/,/g, '');
    if (!/^\d+$/.test(s)) return null;
    n = Number(s);
  }
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * 해당 지출의 (부서, 항목) 연간 집행액이 연간예산을 넘으면 경고 문구 배열을 돌려준다.
 * 연간 = 지출 일자와 같은 해. 상태 '정상' 만 합산.
 */
function budgetWarnings_(expenses, target) {
  const dept = target['부서'], item = target['항목'], year = target['일자'].slice(0, 4);
  const budget = sum_(readBudgets_().filter(function (b) {
    return b['부서'] === dept && b['항목'] === item;
  }).map(function (b) { return b['연간예산']; }));
  const spent = sum_(expenses.filter(function (x) {
    return x['상태'] === STATUS.ACTIVE && x['부서'] === dept && x['항목'] === item &&
      x['일자'].slice(0, 4) === year;
  }).map(function (x) { return x['금액']; }));
  if (spent <= budget) return [];
  return [
    dept + ' ' + item + ' ' + year + '년 예산을 초과했습니다. ' +
    '예산 ' + won_(budget) + '원 / 집행 ' + won_(spent) + '원 (' + rate_(spent, budget) + '%, ' +
    won_(spent - budget) + '원 초과)',
  ];
}

// ───────────────────── 쓰기 도우미 ─────────────────────

/** 스크립트 잠금을 잡고 fn 을 실행한 뒤 반드시 푼다. 못 잡으면 사용자용 오류. */
function withLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) {
    throw userError_('다른 사람이 저장 중입니다. 잠시 후 다시 시도하세요.');
  }
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

/** 지출 한 행 쓰기. rowIndex 는 시트 행 번호(머리글=1). */
function writeExpenseRow_(sh, rowIndex, x) {
  const range = sh.getRange(rowIndex, 1, 1, HEADERS.EXPENSE.length);
  range.setNumberFormats([EXPENSE_FORMATS]);
  range.setValues([HEADERS.EXPENSE.map(function (h) { return x[h]; })]);
}

/** 변경이력 한 행 추가. before·after 는 객체 또는 null (JSON 문자열로 저장). actor = 작업한 사용자 아이디. */
function appendHistory_(when, action, id, before, after, actor) {
  const sh = getSheet_(SHEET.HISTORY);
  const range = sh.getRange(sh.getLastRow() + 1, 1, 1, HEADERS.HISTORY.length);
  range.setNumberFormat('@');
  range.setValues([[
    when,
    action,
    id,
    before ? JSON.stringify(before) : '',
    after ? JSON.stringify(after) : '',
    text_(actor),
  ]]);
}

/** 기존 ID(EXP-0001 형식) 중 가장 큰 번호. 없으면 0. */
function maxIdNumber_(expenses) {
  return expenses.reduce(function (max, x) {
    const m = /^EXP-(\d+)$/.exec(x['ID']);
    return m ? Math.max(max, Number(m[1])) : max;
  }, 0);
}

function nowText_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
}

function won_(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

// ───────────────────── 10단계: 계정 (사용자 시트) ─────────────────────

/** 사용자 시트를 행 번호와 함께 읽는다: [{ row, u }] (해시·솔트 포함 — 화면으로 보내지 말 것) */
function readUserRows_() {
  return readObjects_(SHEET.USERS, HEADERS.USERS).map(function (r, i) {
    const u = {};
    HEADERS.USERS.forEach(function (h) { u[h] = text_(r[h]); });
    return { row: i + 2, u: u };
  }).filter(function (r) { return r.u['아이디']; });
}

function findUserRow_(rows, id) {
  const hits = rows.filter(function (r) { return r.u['아이디'] === id; });
  if (hits.length > 1) throw new Error('사용자 아이디가 중복되어 있습니다: ' + id);
  return hits[0] || null;
}

/** 화면으로 보내도 되는 사용자 정보 (해시·솔트 제외) */
function publicUser_(u) {
  return { '아이디': u['아이디'], '이름': u['이름'], '팀': u['팀'], '역할': u['역할'], '상태': u['상태'] };
}

function writeUserRow_(sh, rowIndex, u) {
  const range = sh.getRange(rowIndex, 1, 1, HEADERS.USERS.length);
  range.setNumberFormat('@');
  range.setValues([HEADERS.USERS.map(function (h) { return u[h] || ''; })]);
}

/** 비밀번호 규칙: 8~64자, 영문과 숫자 포함. 어기면 사용자용 오류. */
function checkPasswordRule_(pw) {
  if (typeof pw !== 'string' || pw.length < PASSWORD_RULE.MIN || pw.length > PASSWORD_RULE.MAX) {
    throw userError_('비밀번호는 ' + PASSWORD_RULE.MIN + '~' + PASSWORD_RULE.MAX + '자여야 합니다.');
  }
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) {
    throw userError_('비밀번호에는 영문과 숫자가 모두 들어가야 합니다.');
  }
}

function newSalt_() {
  return Utilities.base64Encode(Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Utilities.getUuid(), Utilities.Charset.UTF_8));
}

/** 솔트 + SHA-256 반복 해시. 결과 "v1$<횟수>$<base64>" */
function hashPassword_(pw, salt, iterations) {
  const n = iterations || PASSWORD_ITERATIONS;
  const saltBytes = Utilities.newBlob(salt).getBytes();
  let d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '\u0000' + pw, Utilities.Charset.UTF_8);
  for (let i = 1; i < n; i++) {
    d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, d.concat(saltBytes));
  }
  return 'v1$' + n + '$' + Utilities.base64Encode(d);
}

/** 저장된 해시와 비교. 저장 형식의 반복 횟수를 그대로 쓴다. */
function verifyPassword_(pw, salt, stored) {
  const m = /^v1\$(\d+)\$(.+)$/.exec(stored || '');
  if (!m || !salt || typeof pw !== 'string') return false;
  return safeEqual_(hashPassword_(pw, salt, Number(m[1])), stored);
}

/** 길이가 같으면 끝까지 비교 (비교 시간으로 일치 위치가 드러나지 않게) */
function safeEqual_(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function budgetDepts_() {
  return unique_(readBudgets_().map(function (b) { return b['부서']; }));
}

/**
 * 계정 추가 (관리자 메뉴에서 호출).
 * f: {아이디, 이름, 팀, 역할, 비밀번호}
 */
function addUser_(f) {
  const id = text_(f['아이디']).toLowerCase();
  const name = text_(f['이름']);
  const team = text_(f['팀']);
  const role = text_(f['역할']);
  if (!USER_ID_PATTERN.test(id)) throw userError_('아이디는 영문 소문자·숫자·._- 로 3~20자여야 합니다.');
  if (!name || name.length > MAX_LEN['작성자']) throw userError_('이름은 1~' + MAX_LEN['작성자'] + '자로 입력하세요.');
  if (/^[=+\-@]/.test(name)) throw userError_('이름은 =, +, -, @ 로 시작할 수 없습니다.');
  if (budgetDepts_().indexOf(team) < 0) throw userError_('팀은 예산 시트의 부서 중 하나여야 합니다.');
  if (role !== ROLE.ADMIN && role !== ROLE.USER) throw userError_('역할은 관리자 또는 일반이어야 합니다.');
  checkPasswordRule_(f['비밀번호']);

  return withLock_(function () {
    const sh = getSheet_(SHEET.USERS);
    if (findUserRow_(readUserRows_(), id)) throw userError_('이미 있는 아이디입니다: ' + id);
    const now = nowText_();
    const salt = newSalt_();
    writeUserRow_(sh, sh.getLastRow() + 1, {
      '아이디': id, '이름': name, '팀': team, '역할': role, '상태': USER_STATUS.ACTIVE,
      '비밀번호해시': hashPassword_(f['비밀번호'], salt), '솔트': salt,
      '비밀번호변경일시': now, '생성일시': now,
    });
    SpreadsheetApp.flush();
    return id + ' (' + name + ', ' + team + ', ' + role + ') 계정을 만들었습니다.';
  });
}

/** 비밀번호 설정·재설정 (관리자 메뉴). 비밀번호 미설정 가상 계정에도 쓴다. */
function setUserPassword_(id, pw) {
  checkPasswordRule_(pw);
  return withLock_(function () {
    const sh = getSheet_(SHEET.USERS);
    const found = findUserRow_(readUserRows_(), text_(id));
    if (!found) throw userError_('없는 아이디입니다: ' + id);
    const salt = newSalt_();
    const u = Object.assign({}, found.u, {
      '비밀번호해시': hashPassword_(pw, salt), '솔트': salt, '비밀번호변경일시': nowText_(),
    });
    writeUserRow_(sh, found.row, u);
    SpreadsheetApp.flush();
    return u['아이디'] + ' 의 비밀번호를 설정했습니다.';
  });
}

/** 사용 / 중지 전환 (관리자 메뉴) */
function setUserStatus_(id, status) {
  if (status !== USER_STATUS.ACTIVE && status !== USER_STATUS.DISABLED) throw userError_('상태는 사용 또는 중지입니다.');
  return withLock_(function () {
    const sh = getSheet_(SHEET.USERS);
    const found = findUserRow_(readUserRows_(), text_(id));
    if (!found) throw userError_('없는 아이디입니다: ' + id);
    writeUserRow_(sh, found.row, Object.assign({}, found.u, { '상태': status }));
    SpreadsheetApp.flush();
    return found.u['아이디'] + ' → ' + status;
  });
}

// ───────────────────── 11단계: 로그인 API ─────────────────────
// 세션은 CacheService(스크립트 캐시)에 둔다: 'sess:'+토큰 → {id, pwAt}
// 요청마다 사용자 시트를 다시 읽어 중지·역할 변경·비밀번호 재설정이 바로 반영되게 한다.

const LOGIN_RESULT = {
  OK: '성공', FAIL: '실패', LOCKED: '잠김', DISABLED: '중지계정', LOGOUT: '로그아웃', PASSWORD: '비밀번호변경',
};
const LOGIN_FAIL_MESSAGE = '아이디 또는 비밀번호가 맞지 않습니다.';
const TOKEN_PATTERN = /^[0-9a-f]{64}$/;

function cache_() {
  return CacheService.getScriptCache();
}

function newToken_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').toLowerCase();
}

/** 토큰 → 사용자(공개 정보). 토큰이 없거나, 만료되었거나, 계정이 중지·비밀번호 변경되었으면 null. */
function getSessionUser_(token) {
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return null;
  const raw = cache_().get('sess:' + token);
  if (!raw) return null;
  let sess;
  try { sess = JSON.parse(raw); } catch (e) { return null; }
  const found = findUserRow_(readUserRows_(), sess.id);
  if (!found) return null;
  const u = found.u;
  if (u['상태'] !== USER_STATUS.ACTIVE || !u['비밀번호해시']) return null;
  if (u['비밀번호변경일시'] !== sess.pwAt) return null; // 비밀번호가 바뀌면 이전 로그인은 끝
  return publicUser_(u);
}

/** 로그인기록 시트에 한 줄. 아이디는 규칙에 맞을 때만 그대로 적는다(수식 주입·긴 값 방지). */
function logLogin_(id, result) {
  const safeId = USER_ID_PATTERN.test(id) ? id : '(형식 오류)';
  try {
    getSheet_(SHEET.LOGINS).appendRow([nowText_(), safeId, result]);
  } catch (e) {
    console.error('로그인기록 실패: ' + e.message); // 기록 실패로 로그인까지 막지는 않는다
  }
}

/**
 * 입력: { id, password } → { token, user }
 * - 같은 아이디 5번 연속 실패 → 10분 잠금 (잠긴 동안은 맞는 비밀번호도 거부)
 * - 아이디가 없든 비밀번호가 틀리든 같은 메시지
 */
function login_(req) {
  const id = text_(req.id).toLowerCase();
  const pw = typeof req.password === 'string' ? req.password : '';
  if (!id || !pw) throw userError_('아이디와 비밀번호를 입력하세요.');
  if (!USER_ID_PATTERN.test(id) || pw.length > PASSWORD_RULE.MAX) {
    logLogin_(id, LOGIN_RESULT.FAIL);
    throw userError_(LOGIN_FAIL_MESSAGE);
  }

  const cache = cache_();
  const failKey = 'fail:' + id;
  const fails = Number(cache.get(failKey) || 0);
  if (fails >= LOGIN_FAIL.MAX) {
    logLogin_(id, LOGIN_RESULT.LOCKED);
    throw userError_('로그인 실패가 ' + LOGIN_FAIL.MAX + '번 이어져 잠시 잠겼습니다. ' +
      Math.round(LOGIN_FAIL.LOCK_SEC / 60) + '분 뒤 다시 시도하세요.');
  }

  const found = findUserRow_(readUserRows_(), id);
  const u = found ? found.u : null;
  let ok;
  if (u && u['비밀번호해시']) {
    ok = verifyPassword_(pw, u['솔트'], u['비밀번호해시']);
  } else {
    hashPassword_(pw, 'no-such-user'); // 없는 아이디도 같은 시간이 걸리게
    ok = false;
  }

  if (!ok) {
    // 마지막 실패부터 10분 동안 잠금이 유지된다
    cache.put(failKey, String(fails + 1), LOGIN_FAIL.LOCK_SEC);
    logLogin_(id, LOGIN_RESULT.FAIL);
    throw userError_(LOGIN_FAIL_MESSAGE);
  }
  if (u['상태'] !== USER_STATUS.ACTIVE) {
    logLogin_(id, LOGIN_RESULT.DISABLED);
    throw userError_('사용이 중지된 계정입니다. 관리자에게 문의하세요.');
  }

  cache.remove(failKey);
  const token = newToken_();
  cache.put('sess:' + token, JSON.stringify({ id: id, pwAt: u['비밀번호변경일시'] }), SESSION_TTL_SEC);
  logLogin_(id, LOGIN_RESULT.OK);
  return { data: { token: token, user: publicUser_(u) } };
}

function logout_(req, user) {
  cache_().remove('sess:' + req.token);
  logLogin_(user['아이디'], LOGIN_RESULT.LOGOUT);
  return { data: { loggedOut: true } };
}

/** 새로고침 때 토큰이 아직 유효한지 확인 */
function me_(req, user) {
  return { data: { user: user } };
}

/**
 * 입력: { oldPassword, newPassword } → 새 토큰
 * 비밀번호가 바뀌면 다른 곳의 로그인은 끝나므로(비밀번호변경일시 비교) 이 화면에는 새 토큰을 준다.
 */
function changePassword_(req, user) {
  const oldPw = typeof req.oldPassword === 'string' ? req.oldPassword : '';
  const newPw = typeof req.newPassword === 'string' ? req.newPassword : '';
  checkPasswordRule_(newPw);
  if (oldPw === newPw) throw userError_('새 비밀번호가 지금 비밀번호와 같습니다.');

  const pwAt = withLock_(function () {
    const sh = getSheet_(SHEET.USERS);
    const found = findUserRow_(readUserRows_(), user['아이디']);
    if (!found || !verifyPassword_(oldPw, found.u['솔트'], found.u['비밀번호해시'])) {
      throw userError_('지금 비밀번호가 맞지 않습니다.');
    }
    const salt = newSalt_();
    let now = nowText_();
    // 같은 초 안에 다시 바꾸면 이전 세션과 구분되지 않으므로 1초 기다린다
    if (now === found.u['비밀번호변경일시']) { Utilities.sleep(1000); now = nowText_(); }
    writeUserRow_(sh, found.row, Object.assign({}, found.u, {
      '비밀번호해시': hashPassword_(newPw, salt), '솔트': salt, '비밀번호변경일시': now,
    }));
    SpreadsheetApp.flush();
    return now;
  });

  const cache = cache_();
  cache.remove('sess:' + req.token);
  const token = newToken_();
  cache.put('sess:' + token, JSON.stringify({ id: user['아이디'], pwAt: pwAt }), SESSION_TTL_SEC);
  logLogin_(user['아이디'], LOGIN_RESULT.PASSWORD);
  return { data: { token: token } };
}

// ───────────────────── 12단계: 권한 ─────────────────────

function isAdmin_(user) {
  return user['역할'] === ROLE.ADMIN;
}

/** 일반 사용자는 본인 팀 부서로만 등록·수정 */
function checkTeam_(user, dept) {
  if (!isAdmin_(user) && dept !== user['팀']) {
    throw userError_('일반 사용자는 본인 팀(' + user['팀'] + ') 부서로만 등록·수정할 수 있습니다.');
  }
}

/** 일반 사용자는 본인이 등록한 건만 수정·삭제 */
function checkOwner_(user, expense) {
  if (!isAdmin_(user) && expense['작성자'] !== user['아이디']) {
    throw userError_('본인이 등록한 지출만 수정·삭제할 수 있습니다: ' + expense['ID']);
  }
}

// ───────────────────── 10단계: 시트 메뉴 (관리자용) ─────────────────────
// 스프레드시트를 열 수 있는(편집 권한) 사람만 쓸 수 있다. 웹앱으로는 부를 수 없다.

function onOpen() {
  SpreadsheetApp.getUi().createMenu('팀예산')
    .addItem('사용자 추가', 'menuAddUser')
    .addItem('비밀번호 설정·재설정', 'menuResetPassword')
    .addItem('사용 중지 / 다시 사용', 'menuToggleUser')
    .addSeparator()
    .addItem('전체 초기화 (가상 데이터, 계정 포함)', 'menuResetAll')
    .addToUi();
}

function menuAddUser() { showUserDialog_('add'); }
function menuResetPassword() { showUserDialog_('password'); }
function menuToggleUser() { showUserDialog_('status'); }

function menuResetAll() {
  const ui = SpreadsheetApp.getUi();
  const ok = ui.alert(
    '전체 초기화',
    '예산·지출·변경이력·사용자·로그인기록 시트를 모두 지우고 가상 데이터로 다시 만듭니다.\n' +
    '관리자 계정을 포함한 모든 계정이 지워집니다. 계속할까요?',
    ui.ButtonSet.OK_CANCEL);
  if (ok !== ui.Button.OK) return;
  buildSheets_(SpreadsheetApp.getActiveSpreadsheet());
  ui.alert('초기화했습니다. "팀예산 → 사용자 추가" 로 관리자 계정을 다시 만드세요.');
}

/** 대화상자에서 부르는 함수 (google.script.run). 이름 끝에 _ 가 없어야 호출 가능. */
function dialogSubmit(mode, f) {
  try {
    if (mode === 'add') return { ok: true, message: addUser_(f) };
    if (mode === 'password') return { ok: true, message: setUserPassword_(f['아이디'], f['비밀번호']) };
    if (mode === 'status') return { ok: true, message: setUserStatus_(f['아이디'], f['상태']) };
    return { ok: false, error: '알 수 없는 작업' };
  } catch (err) {
    return { ok: false, error: err.isUserError ? err.message : '오류: ' + err.message };
  }
}

/** 대화상자용 목록 (팀·사용자). 해시는 보내지 않는다. */
function dialogLists() {
  return {
    teams: budgetDepts_(),
    users: readUserRows_().map(function (r) {
      return Object.assign(publicUser_(r.u), { '비밀번호': r.u['비밀번호해시'] ? '설정됨' : '미설정' });
    }),
  };
}

function showUserDialog_(mode) {
  const title = { add: '사용자 추가', password: '비밀번호 설정·재설정', status: '사용 중지 / 다시 사용' }[mode];
  const html = HtmlService.createHtmlOutput(USER_DIALOG_HTML.replace('__MODE__', mode))
    .setWidth(380).setHeight(mode === 'add' ? 470 : 330);
  SpreadsheetApp.getUi().showModalDialog(html, title);
}

// 계정 대화상자 (비밀번호 칸은 type=password 로 가려진다). 값은 textContent·value 로만 다룬다.
const USER_DIALOG_HTML = [
  '<!DOCTYPE html><html><head><base target="_top"><meta charset="utf-8"><style>',
  'body{font-family:system-ui,"Malgun Gothic",sans-serif;font-size:13px;margin:12px}',
  'label{display:block;margin:8px 0 2px;color:#555}input,select{width:100%;box-sizing:border-box;padding:6px;font:inherit}',
  '.row{display:none}.show{display:block}button{margin-top:14px;padding:7px 16px;font:inherit}',
  '#msg{margin-top:10px;white-space:pre-line}.err{color:#c62828}.ok{color:#2e7d32}.hint{color:#777;font-size:12px}',
  '</style></head><body>',
  '<div class="row" data-for="add"><label>아이디 <span class="hint">(영문 소문자·숫자·._- 3~20자)</span></label><input id="id"></div>',
  '<div class="row" data-for="password status"><label>사용자</label><select id="pick"></select></div>',
  '<div class="row" data-for="add"><label>이름</label><input id="name" maxlength="30"></div>',
  '<div class="row" data-for="add"><label>팀</label><select id="team"></select></div>',
  '<div class="row" data-for="add"><label>역할</label><select id="role"><option>일반</option><option>관리자</option></select></div>',
  '<div class="row" data-for="status"><label>상태</label><select id="status"><option>사용</option><option>중지</option></select></div>',
  '<div class="row" data-for="add password"><label>비밀번호 <span class="hint">(8자 이상, 영문+숫자)</span></label><input id="pw" type="password" autocomplete="new-password"></div>',
  '<div class="row" data-for="add password"><label>비밀번호 확인</label><input id="pw2" type="password" autocomplete="new-password"></div>',
  '<button id="go">확인</button> <button onclick="google.script.host.close()">닫기</button><div id="msg"></div>',
  '<script>',
  'var MODE="__MODE__";',
  'document.querySelectorAll(".row").forEach(function(r){if(r.dataset.for.split(" ").indexOf(MODE)>=0)r.classList.add("show");});',
  'function opt(sel,v,t){var o=document.createElement("option");o.value=v;o.textContent=t;sel.appendChild(o);}',
  'function msg(t,c){var m=document.getElementById("msg");m.textContent=t;m.className=c;}',
  'google.script.run.withSuccessHandler(function(L){',
  '  L.teams.forEach(function(t){opt(document.getElementById("team"),t,t);});',
  '  L.users.forEach(function(u){opt(document.getElementById("pick"),u["아이디"],u["아이디"]+" · "+u["이름"]+" · "+u["역할"]+" · "+u["상태"]+" · 비번 "+u["비밀번호"]);});',
  '}).dialogLists();',
  'document.getElementById("go").onclick=function(){',
  '  var g=function(i){return document.getElementById(i).value;};',
  '  if(MODE!=="status"&&g("pw")!==g("pw2")){msg("비밀번호 확인이 다릅니다.","err");return;}',
  '  var f={"아이디":MODE==="add"?g("id"):g("pick"),"이름":g("name"),"팀":g("team"),"역할":g("role"),"상태":g("status"),"비밀번호":g("pw")};',
  '  this.disabled=true;var b=this;msg("처리 중…","");',
  '  google.script.run.withSuccessHandler(function(r){b.disabled=false;',
  '    if(r.ok){msg(r.message,"ok");document.getElementById("pw").value="";document.getElementById("pw2").value="";}else msg(r.error,"err");',
  '  }).withFailureHandler(function(e){b.disabled=false;msg(String(e),"err");}).dialogSubmit(MODE,f);',
  '};',
  '</script></body></html>',
].join('\n');

/**
 * 해시 속도 측정 (편집기에서 실행). 로그인 한 번에 걸리는 시간을 보고 PASSWORD_ITERATIONS 를 정한다.
 * 시트에 쓰지 않는다.
 */
function testHashSpeed() {
  [1000, 3000, 5000].forEach(function (n) {
    const t = Date.now();
    hashPassword_('Sample1234', newSalt_(), n);
    Logger.log('반복 %s회: %s ms', n, Date.now() - t);
  });
}

// ───────────────────── 시트 읽기 ─────────────────────

function readBudgets_() {
  return readObjects_(SHEET.BUDGET, HEADERS.BUDGET).map(function (r) {
    return { '부서': text_(r['부서']), '항목': text_(r['항목']), '연간예산': Number(r['연간예산']) || 0 };
  }).filter(function (b) { return b['부서'] && b['항목']; });
}

function readExpenses_() {
  return readExpenseRows_().map(function (r) { return r.x; });
}

/** 지출을 시트 행 번호와 함께 읽는다: [{ row, x }]. ID 가 빈 행은 건너뛴다. */
function readExpenseRows_() {
  return readObjects_(SHEET.EXPENSE, HEADERS.EXPENSE).map(function (r, i) {
    return {
      row: i + 2, // 머리글이 1행
      x: {
        'ID': text_(r['ID']),
        '일자': dateText_(r['일자']),
        '부서': text_(r['부서']),
        '항목': text_(r['항목']),
        '금액': Number(r['금액']) || 0,
        '내용': text_(r['내용']),
        '작성자': text_(r['작성자']),
        '상태': text_(r['상태']),
        '수정일시': dateTimeText_(r['수정일시']),
      },
    };
  }).filter(function (r) { return r.x['ID']; });
}

/** 시트의 머리글 아래 행들을 {머리글: 값} 객체 배열로 읽는다. 머리글이 다르면 오류. */
function readObjects_(sheetName, headers) {
  const sh = getSheet_(sheetName);
  const lastRow = sh.getLastRow();
  const head = sh.getRange(1, 1, 1, headers.length).getValues()[0].map(text_);
  headers.forEach(function (h, i) {
    if (head[i] !== h) {
      throw new Error(sheetName + ' 시트 ' + (i + 1) + '열 머리글이 "' + h + '" 가 아닙니다.');
    }
  });
  if (lastRow < 2) return [];
  return sh.getRange(2, 1, lastRow - 1, headers.length).getValues().map(function (row) {
    const o = {};
    headers.forEach(function (h, i) { o[h] = row[i]; });
    return o;
  });
}

function getSheet_(name) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) throw new Error('"' + name + '" 시트가 없습니다. setupSheets() 를 먼저 실행하세요.');
  return sh;
}

// ───────────────────────── 공용 도우미 ─────────────────────────

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/** 로그인 필요 오류. 화면은 code 'AUTH' 를 보고 로그인 화면으로 돌아간다. */
function authError_(message) {
  const err = userError_(message);
  err.code = 'AUTH';
  return err;
}

/** 사용자에게 그대로 보여 줄 오류 (입력 오류 등) */
function userError_(message) {
  const err = new Error(message);
  err.isUserError = true;
  return err;
}

function formatId_(n) {
  return ID_PREFIX + ('0000' + n).slice(-4);
}

function text_(v) {
  return v === null || v === undefined ? '' : String(v).trim();
}

/** 시트가 날짜로 바꿔 놓은 경우에도 yyyy-MM-dd 텍스트로 맞춘다. */
function dateText_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  return text_(v);
}

function dateTimeText_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'yyyy-MM-dd HH:mm:ss');
  return text_(v);
}

/** 선택 입력 텍스트. 비었거나 '전체' 면 빈 문자열(=필터 없음). */
function optText_(v) {
  const s = text_(v);
  return s === '전체' ? '' : s;
}

/** 선택 입력 날짜. 비었으면 '', 형식이 틀리면 오류. */
function optDate_(v, label) {
  const s = text_(v);
  if (!s) return '';
  if (!isValidDate_(s)) throw userError_(label + '은 yyyy-MM-dd 형식의 날짜여야 합니다: ' + s);
  return s;
}

/** yyyy-MM-dd 형식이면서 실제로 있는 날짜인지 (예: 2026-02-30 은 거짓) */
function isValidDate_(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const y = +m[1], mo = +m[2], d = +m[3];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function unique_(arr) {
  const seen = {};
  return arr.filter(function (v) {
    if (seen[v]) return false;
    seen[v] = true;
    return true;
  });
}

function sum_(arr) {
  return arr.reduce(function (a, b) { return a + b; }, 0);
}

/** 집행률(%) 소수 첫째 자리. 예산이 0 이면 null. */
function rate_(spent, budget) {
  if (!budget) return null;
  return Math.round((spent / budget) * 1000) / 10;
}

// ───────────────────── 편집기용 테스트 함수 ─────────────────────
// 편집기에서 함수를 골라 실행하고, '실행 로그' 를 확인한다.

function testGetMeta() {
  const res = { ok: true, data: getMeta_({}, null).data }; // 웹 요청은 토큰이 필요하므로 함수를 직접 부른다
  Logger.log('ok=%s, 부서=%s, 항목=%s, 예산행=%s, 사용자=%s',
    res.ok, JSON.stringify(res.data.depts), JSON.stringify(res.data.items), res.data.budgets.length, res.data.users.length);
}

function testListExpenses() {
  const cases = [
    { label: '전체', req: {} },
    { label: '개발팀', req: { dept: '개발팀' } },
    { label: '영업팀 출장비', req: { dept: '영업팀', item: '출장비' } },
    { label: '2026 상반기', req: { from: '2026-01-01', to: '2026-06-30' } },
    { label: '잘못된 날짜(오류여야 정상)', req: { from: '2026-02-30' } },
  ];
  cases.forEach(function (c) {
    let res;
    try { res = { ok: true, data: listExpenses_(c.req).data }; } catch (e) { res = { ok: false, error: e.message }; }
    if (!res.ok) {
      Logger.log('[%s] 오류: %s', c.label, res.error);
      return;
    }
    Logger.log('[%s] 지출 %s건', c.label, res.data.expenses.length);
    res.data.summary.forEach(function (s) {
      Logger.log('   %s: 예산 %s / 집행 %s / 잔액 %s / %s%',
        s['항목'], s['예산'], s['집행액'], s['잔액'], s['집행률']);
    });
  });
}

/** 등록 검증만 시험한다. 시트에 아무것도 쓰지 않는다. */
function testValidation() {
  const budgets = readBudgets_();
  const ok = { '일자': '2026-12-01', '부서': '영업팀', '항목': '출장비', '금액': 300000, '내용': '시험' };
  const cases = [
    { label: '정상', x: ok },
    { label: '금액 음수', x: Object.assign({}, ok, { '금액': -1000 }) },
    { label: '금액 0', x: Object.assign({}, ok, { '금액': 0 }) },
    { label: '금액 소수', x: Object.assign({}, ok, { '금액': 1000.5 }) },
    { label: '금액 문자', x: Object.assign({}, ok, { '금액': '만원' }) },
    { label: '없는 부서', x: Object.assign({}, ok, { '부서': '인사팀' }) },
    { label: '없는 날짜', x: Object.assign({}, ok, { '일자': '2026-02-30' }) },
    { label: '빈 내용', x: Object.assign({}, ok, { '내용': ' ' }) },
    { label: '수식 시작', x: Object.assign({}, ok, { '내용': '=IMPORTXML("x","y")' }) },
  ];
  cases.forEach(function (c) {
    try {
      validateExpense_(c.x, budgets);
      Logger.log('[%s] 통과', c.label);
    } catch (err) {
      Logger.log('[%s] 거부: %s', c.label, err.message.replace(/\n/g, ' / '));
    }
  });
  // 예산 초과 경고 계산 (쓰지 않고 계산만)
  const all = readExpenses_();
  const fake = Object.assign({}, ok, { 'ID': 'TEST', '작성자': 'test', '상태': STATUS.ACTIVE });
  Logger.log('[초과 경고] %s', JSON.stringify(budgetWarnings_(all.concat([fake]), fake)));
}

/** 최근 변경이력 10건을 로그로 본다. 시트에 쓰지 않는다. */
function testGetHistory() {
  const res = { ok: true, data: getHistory_({ limit: 10 }).data };
  Logger.log('전체 %s건 중 최근 %s건', res.data.total, res.data.history.length);
  res.data.history.forEach(function (h) {
    Logger.log('%s %s %s', h['일시'], h['작업'], h['대상ID']);
  });
}

/** doPost 를 웹 요청처럼 흉내 내 본다 (JSON 파싱·응답 형식 확인) */
function testDoPost() {
  const out = doPost({ postData: { contents: JSON.stringify({ action: 'login', id: 'nobody', password: 'x' }) } });
  Logger.log('없는 계정 로그인(거부여야 정상): ' + out.getContent());
  const bad = doPost({ postData: { contents: 'not json' } });
  Logger.log(bad.getContent());
  const unknown = doPost({ postData: { contents: JSON.stringify({ action: 'nope' }) } });
  Logger.log(unknown.getContent());
  const noToken = doPost({ postData: { contents: JSON.stringify({ action: 'getMeta' }) } });
  Logger.log('토큰 없음(AUTH 여야 정상): ' + noToken.getContent());
}
