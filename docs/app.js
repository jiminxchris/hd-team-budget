// 팀 예산관리 — 화면 로직
// 모든 API 요청은 POST + Content-Type: text/plain (CORS 사전 요청을 피하기 위해)
// 사용자 입력·시트 값은 항상 textContent 로 넣는다 (HTML 주입 방지)
// 로그인 토큰은 sessionStorage 에 두고 요청 본문의 token 으로 보낸다 (헤더를 쓰면 사전 요청이 생김)
// 권한은 서버가 최종 판단한다. 화면의 버튼 숨김·부서 고정은 안내용이다.

(function () {
  'use strict';

  const PLACEHOLDER = 'PASTE_WEB_APP_URL_HERE';
  const API_URL = (window.APP_CONFIG && window.APP_CONFIG.WEB_APP_URL) || '';

  const TOKEN_KEY = 'teamBudget.token';
  const NOTICE_KEY = 'teamBudget.notice'; // 새로고침 뒤 로그인 화면에 보여 줄 안내
  const ROLE_ADMIN = '관리자';

  const state = {
    user: null,        // 로그인 사용자 { 아이디, 이름, 팀, 역할 }
    usersById: {},     // 아이디 → 사용자 (이름 표시용)
    meta: null,        // { budgets, depts, items, users }
    requestSeq: 0,     // 늦게 도착한 예전 응답을 무시하기 위한 번호
    saving: false,     // 저장 중 중복 제출 방지
    expenses: {},      // 현재 목록 (ID → 지출)
    editing: null,     // 수정 중이면 { id, updatedAt, original }
    historySeq: 0,     // 변경이력 요청 번호 (늦은 응답 무시)
    authLost: false,   // 로그인 만료를 한 번만 처리
    viz: { seq: 0, dirty: true, data: null }, // 시각화 탭 데이터 (저장·삭제 뒤 dirty)
  };

  const $ = function (id) { return document.getElementById(id); };
  const el = {
    msg: $('msg'),
    status: $('status'),
    dept: $('f-dept'),
    item: $('f-item'),
    from: $('f-from'),
    to: $('f-to'),
    search: $('btn-search'),
    reset: $('btn-reset'),
    summaryBody: $('summary-body'),
    expenseBody: $('expense-body'),
    expenseCount: $('expense-count'),
    form: $('expense-form'),
    formMsg: $('form-msg'),
    xDate: $('x-date'),
    xDept: $('x-dept'),
    xItem: $('x-item'),
    xAmount: $('x-amount'),
    xMemo: $('x-memo'),
    save: $('btn-save'),
    clear: $('btn-clear'),
    formCard: $('form-card'),
    formTitle: $('form-title'),
    editBadge: $('edit-badge'),
    historyBody: $('history-body'),
    historyCount: $('history-count'),
    historyBtn: $('btn-history'),
    loginView: $('login-view'),
    loginForm: $('login-form'),
    loginId: $('login-id'),
    loginPw: $('login-pw'),
    loginBtn: $('btn-login'),
    loginMsg: $('login-msg'),
    appView: $('app-view'),
    userBox: $('user-box'),
    userName: $('user-name'),
    userTeam: $('user-team'),
    userRole: $('user-role'),
    logoutBtn: $('btn-logout'),
    passwordBtn: $('btn-password'),
    formHint: $('form-hint'),
    pwDialog: $('pw-dialog'),
    pwForm: $('pw-form'),
    pwOld: $('pw-old'),
    pwNew: $('pw-new'),
    pwNew2: $('pw-new2'),
    pwMsg: $('pw-msg'),
    pwSave: $('pw-save'),
    pwCancel: $('pw-cancel'),
    tabBtnManage: $('tab-btn-manage'),
    tabBtnViz: $('tab-btn-viz'),
    tabManage: $('tab-manage'),
    tabViz: $('tab-viz'),
    vFrom: $('v-from'),
    vTo: $('v-to'),
    vYear: $('v-year'),
    vAll: $('v-all'),
    vStatus: $('v-status'),
    vizTip: $('viz-tip'),
  };

  const HISTORY_LIMIT = 50;
  const HISTORY_FIELDS = ['일자', '부서', '항목', '금액', '내용', '작성자', '상태'];
  const HISTORY_COLS = 5;                     // 변경이력 열 수

  const MAX_LEN = { memo: 200 };              // 서버(Code.gs MAX_LEN)와 맞춘다
  const PASSWORD_RULE = { MIN: 8, MAX: 64 };  // 서버(Code.gs PASSWORD_RULE)와 맞춘다
  const EXPENSE_COLS = 8;                     // 지출 목록 열 수

  // ───────────── API ─────────────

  function getToken() {
    try { return sessionStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; }
  }

  function setToken(token) {
    try {
      if (token) sessionStorage.setItem(TOKEN_KEY, token);
      else sessionStorage.removeItem(TOKEN_KEY);
    } catch (e) { /* 저장소를 못 쓰면 새로고침 때 다시 로그인 */ }
  }

  /** 로그인 화면으로 돌아간다. 화면 상태를 확실히 지우려고 새로 불러온다. */
  function backToLogin(notice) {
    setToken('');
    try {
      if (notice) sessionStorage.setItem(NOTICE_KEY, notice);
    } catch (e) { /* 무시 */ }
    location.reload();
  }

  async function api(action, params) {
    const payload = Object.assign({ action: action }, params || {});
    if (action !== 'login') payload.token = getToken();
    const body = JSON.stringify(payload);
    let res;
    try {
      res = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: body,
        redirect: 'follow',
      });
    } catch (err) {
      throw new Error('서버에 연결하지 못했습니다. 웹앱 주소와 배포 설정(액세스: 모든 사용자)을 확인하세요.');
    }
    if (!res.ok) throw new Error('서버 응답 오류 (HTTP ' + res.status + ')');
    let json;
    try {
      json = await res.json();
    } catch (err) {
      throw new Error('서버 응답이 JSON 이 아닙니다. 웹앱 주소가 …/exec 로 끝나는지, 배포가 최신 버전인지 확인하세요.');
    }
    if (!json.ok) {
      const err = new Error(json.error || '알 수 없는 오류');
      if (json.code === 'AUTH') {
        err.auth = true;
        if (!state.authLost && state.user) { // 로그인한 상태에서 만료된 경우만 되돌린다
          state.authLost = true;
          backToLogin('로그인이 끝났습니다(시간 만료·로그아웃·비밀번호 변경·계정 중지). 다시 로그인하세요.');
        }
      }
      throw err;
    }
    return json;
  }

  // ───────────── 메시지·상태 ─────────────

  function showMessage(text, kind) {
    el.msg.textContent = text;
    el.msg.className = 'msg show ' + (kind || 'info');
  }

  function clearMessage() {
    el.msg.textContent = '';
    el.msg.className = 'msg';
  }

  function showFormMessage(text, kind) {
    el.formMsg.textContent = text;
    el.formMsg.className = 'msg show ' + (kind || 'info');
  }

  function clearFormMessage() {
    el.formMsg.textContent = '';
    el.formMsg.className = 'msg';
  }

  function setBusy(busy, text) {
    el.search.disabled = busy;
    el.reset.disabled = busy;
    el.status.textContent = text || '';
  }

  // ───────────── 형식 ─────────────

  function won(n) {
    return Number(n || 0).toLocaleString('ko-KR');
  }

  /** 아이디 → 이름 (모르는 아이디는 그대로) */
  function userName(id) {
    const u = state.usersById[id];
    return u ? u['이름'] : (id || '');
  }

  function isAdmin() {
    return !!state.user && state.user['역할'] === ROLE_ADMIN;
  }

  /** 화면 안내용 권한 판단 (최종 판단은 서버) */
  function canModify(x) {
    return isAdmin() || (!!state.user && x['작성자'] === state.user['아이디']);
  }

  function td(text, className) {
    const cell = document.createElement('td');
    cell.textContent = text;
    if (className) cell.className = className;
    return cell;
  }

  function emptyRow(colspan, text) {
    const tr = document.createElement('tr');
    const cell = td(text, 'empty');
    cell.colSpan = colspan;
    tr.appendChild(cell);
    return tr;
  }

  function fillSelect(select, values) {
    const keep = select.value;
    while (select.options.length > 1) select.remove(1); // '전체' 유지
    values.forEach(function (v) {
      const opt = document.createElement('option');
      opt.value = v;
      opt.textContent = v;
      select.appendChild(opt);
    });
    if (values.indexOf(keep) >= 0) select.value = keep;
  }

  // ───────────── 렌더링 ─────────────

  function rateCell(rate) {
    const cell = document.createElement('td');
    if (rate === null || rate === undefined) {
      cell.textContent = '-';
      return cell;
    }
    const over = rate > 100;
    const bar = document.createElement('span');
    bar.className = 'bar' + (over ? ' over' : '');
    const fill = document.createElement('span');
    fill.style.width = Math.min(rate, 100) + '%';
    bar.appendChild(fill);
    const label = document.createElement('span');
    label.textContent = rate.toFixed(1) + '%' + (over ? ' 초과' : '');
    if (over) label.className = 'over-text';
    cell.appendChild(bar);
    cell.appendChild(label);
    return cell;
  }

  function renderSummary(summary) {
    const body = el.summaryBody;
    body.replaceChildren();
    if (!summary.length) {
      body.appendChild(emptyRow(5, '표시할 항목이 없습니다.'));
      return;
    }
    let tBudget = 0, tSpent = 0;
    summary.forEach(function (s) {
      tBudget += s['예산'];
      tSpent += s['집행액'];
      const tr = document.createElement('tr');
      if (s['집행률'] !== null && s['집행률'] > 100) tr.className = 'over';
      tr.appendChild(td(s['항목']));
      tr.appendChild(td(won(s['예산']), 'num'));
      tr.appendChild(td(won(s['집행액']), 'num'));
      tr.appendChild(td(won(s['잔액']), 'num' + (s['잔액'] < 0 ? ' over-text' : '')));
      tr.appendChild(rateCell(s['집행률']));
      body.appendChild(tr);
    });
    if (summary.length > 1) {
      const tr = document.createElement('tr');
      tr.className = 'total';
      const tRate = tBudget ? Math.round((tSpent / tBudget) * 1000) / 10 : null;
      tr.appendChild(td('합계'));
      tr.appendChild(td(won(tBudget), 'num'));
      tr.appendChild(td(won(tSpent), 'num'));
      tr.appendChild(td(won(tBudget - tSpent), 'num' + (tBudget - tSpent < 0 ? ' over-text' : '')));
      tr.appendChild(rateCell(tRate));
      body.appendChild(tr);
    }
  }

  function renderExpenses(expenses) {
    const body = el.expenseBody;
    body.replaceChildren();
    state.expenses = {};
    el.expenseCount.textContent = expenses.length + '건';
    if (!expenses.length) {
      body.appendChild(emptyRow(EXPENSE_COLS, '조건에 맞는 지출이 없습니다.'));
      return;
    }
    const frag = document.createDocumentFragment();
    expenses.forEach(function (x) {
      state.expenses[x['ID']] = x;
      const tr = document.createElement('tr');
      tr.dataset.id = x['ID'];
      if (state.editing && state.editing.id === x['ID']) tr.className = 'editing-row';
      tr.appendChild(td(x['일자']));
      tr.appendChild(td(x['부서']));
      tr.appendChild(td(x['항목']));
      tr.appendChild(td(won(x['금액']), 'num'));
      tr.appendChild(td(x['내용'], 'wrap-text'));
      const writer = td(userName(x['작성자']));
      writer.title = x['작성자'];
      tr.appendChild(writer);
      tr.appendChild(td(x['ID']));
      const actions = document.createElement('td');
      if (!canModify(x)) {
        actions.textContent = '-';
        actions.title = '본인이 등록한 지출만 수정·삭제할 수 있습니다.';
        actions.className = 'count';
        tr.appendChild(actions);
        frag.appendChild(tr);
        return;
      }
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'small';
      editBtn.dataset.action = 'edit';
      editBtn.dataset.id = x['ID'];
      editBtn.textContent = '수정';
      actions.appendChild(editBtn);
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'small danger';
      delBtn.dataset.action = 'delete';
      delBtn.dataset.id = x['ID'];
      delBtn.textContent = '삭제';
      actions.appendChild(delBtn);
      tr.appendChild(actions);
      frag.appendChild(tr);
    });
    body.appendChild(frag);
  }

  function markEditingRow() {
    Array.prototype.forEach.call(el.expenseBody.rows, function (tr) {
      tr.classList.toggle('editing-row', !!state.editing && tr.dataset.id === state.editing.id);
    });
  }

  // ───────────── 데이터 불러오기 ─────────────

  function currentFilters() {
    return {
      dept: el.dept.value,
      item: el.item.value,
      from: el.from.value,
      to: el.to.value,
    };
  }

  async function loadMeta() {
    const res = await api('getMeta');
    state.meta = res.data;
    state.usersById = {};
    (state.meta.users || []).forEach(function (u) { state.usersById[u['아이디']] = u; });
    if (res.data.me) setUser(res.data.me);
    fillSelect(el.dept, state.meta.depts);
    fillSelect(el.item, state.meta.items);
    fillSelect(el.xDept, formDepts());
    if (!isAdmin()) el.xDept.value = state.user['팀'];
    fillFormItems();
    el.save.disabled = false;
  }

  /** 등록 폼에서 고를 수 있는 부서: 관리자는 전체, 일반은 본인 팀 */
  function formDepts() {
    if (isAdmin()) return state.meta.depts;
    return state.meta.depts.filter(function (d) { return d === state.user['팀']; });
  }

  /** 등록 폼의 항목 목록: 선택한 부서에 예산이 있는 항목만 */
  function fillFormItems() {
    const dept = el.xDept.value;
    const items = !state.meta ? [] : state.meta.items.filter(function (item) {
      return !dept || state.meta.budgets.some(function (b) {
        return b['부서'] === dept && b['항목'] === item;
      });
    });
    fillSelect(el.xItem, items);
  }

  // ───────────── 등록 폼 ─────────────

  function todayText() {
    const d = new Date();
    const pad = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function readForm() {
    return {
      '일자': el.xDate.value,
      '부서': el.xDept.value,
      '항목': el.xItem.value,
      '금액': el.xAmount.value.trim(),
      '내용': el.xMemo.value.trim(),
    };
  }

  /** 서버와 같은 규칙으로 미리 검사 (최종 판단은 서버) */
  function validateForm(x) {
    const errors = [];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(x['일자'])) errors.push('일자를 선택하세요.');
    if (!x['부서'] || !x['항목']) {
      errors.push('부서와 항목을 선택하세요.');
    } else if (!state.meta.budgets.some(function (b) {
      return b['부서'] === x['부서'] && b['항목'] === x['항목'];
    })) {
      errors.push('등록되지 않은 부서·항목입니다.');
    }
    if (!/^\d+$/.test(x['금액']) || Number(x['금액']) <= 0 || !Number.isSafeInteger(Number(x['금액']))) {
      errors.push('금액은 0보다 큰 정수(원)여야 합니다.');
    }
    if (!x['내용']) errors.push('내용을 입력하세요.');
    if (x['내용'].length > MAX_LEN.memo) errors.push('내용은 ' + MAX_LEN.memo + '자 이하로 입력하세요.');
    if (/^[=+\-@]/.test(x['내용'])) errors.push('내용은 =, +, -, @ 로 시작할 수 없습니다.');
    if (x['부서'] && !isAdmin() && x['부서'] !== state.user['팀']) {
      errors.push('일반 사용자는 본인 팀(' + state.user['팀'] + ') 부서로만 등록·수정할 수 있습니다.');
    }
    return errors;
  }

  /** 금액·내용만 비운다 (일자·부서·항목은 연속 입력을 위해 유지) */
  function clearFormAfterSave() {
    el.xAmount.value = '';
    el.xMemo.value = '';
    el.xAmount.focus();
  }

  /** 폼을 등록 모드의 빈 상태로 되돌린다 (메시지는 keepMessage 가 참이면 유지) */
  function clearFormAll(keepMessage) {
    exitEditMode();
    el.xDate.value = todayText();
    el.xDept.value = isAdmin() || !state.user ? '' : state.user['팀'];
    fillFormItems();
    el.xItem.value = '';
    el.xAmount.value = '';
    el.xMemo.value = '';
    if (keepMessage !== true) clearFormMessage();
  }

  /** 저장·삭제 처리 중(목록 갱신 포함)에 다른 버튼을 누르면 무시하지 말고 알린다 */
  function showBusyNotice() {
    showMessage('이전 작업을 처리하는 중입니다. 목록이 새로 고쳐진 뒤 다시 눌러 주세요.', 'info');
  }

  // ───────────── 수정 모드 ─────────────

  /** 목록의 '수정' 버튼 → 해당 지출을 폼에 불러온다 */
  function startEdit(id) {
    const x = state.expenses[id];
    if (!x) return;
    if (state.saving) { showBusyNotice(); return; }
    if (!canModify(x)) return;
    state.editing = { id: id, updatedAt: x['수정일시'], original: x };

    el.xDate.value = x['일자'];
    el.xDept.value = x['부서'];
    fillFormItems();
    el.xItem.value = x['항목'];
    el.xAmount.value = String(x['금액']);
    el.xMemo.value = x['내용'];

    el.formTitle.textContent = '지출 수정';
    el.editBadge.textContent = id + ' · 작성자 ' + userName(x['작성자']) + ' (마지막 수정 ' + x['수정일시'] + ')';
    el.save.textContent = '수정 저장';
    el.clear.textContent = '수정 취소';
    el.formCard.classList.add('editing');
    clearFormMessage();
    markEditingRow();
    el.formCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
    el.xAmount.focus({ preventScroll: true });
  }

  /** 화면 표시만 등록 모드로 되돌린다 (입력값은 건드리지 않음) */
  function exitEditMode() {
    state.editing = null;
    el.formTitle.textContent = '지출 등록';
    el.editBadge.textContent = '';
    el.save.textContent = '등록';
    el.clear.textContent = '입력 지우기';
    el.formCard.classList.remove('editing');
    markEditingRow();
  }

  /** 폼 값이 원래 지출과 같은지 (수정할 내용이 없는지) */
  function isUnchanged(x, original) {
    return ['일자', '부서', '항목', '금액', '내용'].every(function (f) {
      return x[f] === original[f];
    });
  }

  function savedMessage(verb, saved, warnings) {
    const head = verb + ': ' + saved['ID'] + ' (' + saved['부서'] + ' ' + saved['항목'] + ' ' + won(saved['금액']) + '원)';
    if (warnings && warnings.length) {
      showFormMessage(head + '\n⚠ ' + warnings.join('\n⚠ '), 'warn');
    } else {
      showFormMessage(head, 'success');
    }
  }

  async function submitForm(ev) {
    ev.preventDefault();
    if (state.saving || !state.meta) return;
    const x = readForm();
    const errors = validateForm(x);
    if (errors.length) {
      showFormMessage(errors.join('\n'), 'error');
      return;
    }
    x['금액'] = Number(x['금액']);

    const editing = state.editing;
    if (editing && isUnchanged(x, editing.original)) {
      showFormMessage('바뀐 값이 없습니다.', 'info');
      return;
    }

    state.saving = true;
    el.save.disabled = true;
    showFormMessage('저장 중…', 'info');
    try {
      if (editing) {
        const res = await api('updateExpense', {
          id: editing.id,
          expense: x,
          baseUpdatedAt: editing.updatedAt,
        });
        clearFormAll(true);
        savedMessage('수정했습니다', res.data.expense, res.warnings);
      } else {
        const res = await api('createExpense', { expense: x });
        savedMessage('등록했습니다', res.data.expense, res.warnings);
        clearFormAfterSave();
      }
      state.viz.dirty = true;
      await Promise.all([loadExpenses(), loadHistory()]);
    } catch (err) {
      if (err.auth) return;
      showFormMessage('저장하지 못했습니다.\n' + err.message, 'error');
      if (editing) loadExpenses(); // 다른 사람이 바꿨을 수 있으니 최신 목록을 보여 준다
    } finally {
      state.saving = false;
      el.save.disabled = false;
    }
  }

  // ───────────── 변경이력 ─────────────

  function fieldText(field, v) {
    if (v === null || v === undefined || v === '') return '(없음)';
    if (field === '작성자') return userName(String(v));
    return field === '금액' ? won(v) + '원' : String(v);
  }

  /** 지출 한 건 요약: "기획팀 회의비 100,000원 · 내용" */
  function expenseSummary(x) {
    return x['부서'] + ' ' + x['항목'] + ' ' + won(x['금액']) + '원 · ' + x['내용'] +
      ' (' + x['일자'] + ', ' + userName(x['작성자']) + ')';
  }

  /** 변경 내용 칸: 등록·삭제는 요약, 수정은 바뀐 필드만 "이전 → 새값" */
  function changeCell(h) {
    const cell = document.createElement('td');
    cell.className = 'wrap-text';
    const before = h['이전값'], after = h['새값'];
    const isObj = function (v) { return v && typeof v === 'object'; };

    if (h['작업'] === '수정' && isObj(before) && isObj(after)) {
      const ul = document.createElement('ul');
      ul.className = 'change-list';
      HISTORY_FIELDS.forEach(function (f) {
        if (before[f] === after[f]) return;
        const li = document.createElement('li');
        li.appendChild(document.createTextNode(f + ': '));
        const old = document.createElement('span');
        old.className = 'old';
        old.textContent = fieldText(f, before[f]);
        li.appendChild(old);
        li.appendChild(document.createTextNode(' → ' + fieldText(f, after[f])));
        ul.appendChild(li);
      });
      if (!ul.children.length) cell.textContent = '(바뀐 값 없음)';
      else cell.appendChild(ul);
      return cell;
    }
    const target = isObj(after) ? after : isObj(before) ? before : null;
    if (target) {
      cell.textContent = expenseSummary(target) +
        (h['작업'] === '삭제' ? ' — 상태 ' + fieldText('상태', isObj(before) ? before['상태'] : '') + ' → 삭제' : '');
      return cell;
    }
    // JSON 이 아닌 값이 들어 있으면 원문 그대로
    cell.textContent = '이전: ' + fieldText('', before) + ' / 새값: ' + fieldText('', after);
    return cell;
  }

  function renderHistory(data) {
    const body = el.historyBody;
    body.replaceChildren();
    el.historyCount.textContent = data.total > data.history.length
      ? '최근 ' + data.history.length + '건 / 전체 ' + data.total + '건'
      : data.history.length + '건';
    if (!data.history.length) {
      body.appendChild(emptyRow(HISTORY_COLS, '아직 변경이력이 없습니다.'));
      return;
    }
    const TAG = { '등록': 'create', '수정': 'update', '삭제': 'delete' };
    const frag = document.createDocumentFragment();
    data.history.forEach(function (h) {
      const tr = document.createElement('tr');
      tr.appendChild(td(h['일시']));
      const actionCell = document.createElement('td');
      const tag = document.createElement('span');
      tag.className = 'tag ' + (TAG[h['작업']] || '');
      tag.textContent = h['작업'];
      actionCell.appendChild(tag);
      tr.appendChild(actionCell);
      tr.appendChild(td(h['대상ID']));
      const actor = td(h['작업자'] ? userName(h['작업자']) : '-');
      actor.title = h['작업자'] || '';
      tr.appendChild(actor);
      tr.appendChild(changeCell(h));
      frag.appendChild(tr);
    });
    body.appendChild(frag);
  }

  async function loadHistory() {
    const seq = ++state.historySeq;
    el.historyBtn.disabled = true;
    try {
      const res = await api('getHistory', { limit: HISTORY_LIMIT });
      if (seq !== state.historySeq) return;
      renderHistory(res.data);
    } catch (err) {
      if (seq !== state.historySeq) return;
      if (err.auth) return;
      el.historyBody.replaceChildren(emptyRow(HISTORY_COLS, '변경이력을 불러오지 못했습니다: ' + err.message));
    } finally {
      if (seq === state.historySeq) el.historyBtn.disabled = false;
    }
  }

  // ───────────── 삭제 ─────────────

  /** 확인 창을 띄운 뒤 삭제(상태만 '삭제'로). 결과는 목록 위 메시지로 알린다. */
  async function deleteExpense(id, btn) {
    const x = state.expenses[id];
    if (!x) return;
    if (state.saving) { showBusyNotice(); return; }
    if (!canModify(x)) return;
    const ok = window.confirm(
      '이 지출을 삭제할까요?\n\n' +
      id + ' · ' + x['일자'] + ' · ' + x['부서'] + ' ' + x['항목'] + ' · ' + won(x['금액']) + '원\n' +
      x['내용'] + '\n\n' +
      '시트에서 행이 지워지지는 않고 상태만 \'삭제\'로 바뀝니다.'
    );
    if (!ok) return;

    state.saving = true;
    btn.disabled = true;
    try {
      await api('deleteExpense', { id: id, baseUpdatedAt: x['수정일시'] });
      if (state.editing && state.editing.id === id) clearFormAll(); // 수정 중이던 건이면 폼 정리
      state.viz.dirty = true;
      showMessage('삭제했습니다: ' + id + ' (' + x['부서'] + ' ' + x['항목'] + ' ' + won(x['금액']) + '원)', 'success');
    } catch (err) {
      if (err.auth) return;
      showMessage('삭제하지 못했습니다.\n' + err.message, 'error');
    } finally {
      state.saving = false;
      btn.disabled = false;
    }
    await Promise.all([loadExpenses({ keepMessage: true }), loadHistory()]); // 위 메시지는 유지
  }

  /** 목록·집행률 다시 불러오기. opts.keepMessage 가 참이면 위쪽 메시지를 유지한다. */
  async function loadExpenses(opts) {
    const keepMessage = !!(opts && opts.keepMessage === true); // 이벤트 객체로 불려도 false
    const f = currentFilters();
    if (f.from && f.to && f.from > f.to) {
      showMessage('시작일이 종료일보다 늦습니다.', 'error');
      return;
    }
    const seq = ++state.requestSeq;
    setBusy(true, '불러오는 중…');
    try {
      const res = await api('listExpenses', f);
      if (seq !== state.requestSeq) return; // 더 최근 요청이 있음
      if (!keepMessage) clearMessage();
      renderSummary(res.data.summary);
      renderExpenses(res.data.expenses);
      el.status.textContent = '갱신: ' + new Date().toLocaleTimeString('ko-KR');
    } catch (err) {
      if (seq !== state.requestSeq || err.auth) return;
      showMessage(err.message, 'error');
      el.status.textContent = '';
    } finally {
      if (seq === state.requestSeq) {
        el.search.disabled = false;
        el.reset.disabled = false;
      }
    }
  }

  // ───────────── 로그인 ─────────────

  function showLoginMessage(text, kind) {
    el.loginMsg.textContent = text;
    el.loginMsg.className = 'msg show ' + (kind || 'info');
  }

  function setUser(u) {
    state.user = u;
    const admin = u['역할'] === ROLE_ADMIN;
    el.userName.textContent = u['이름'];
    el.userTeam.textContent = u['팀'] + ' · ' + u['아이디'];
    el.userRole.textContent = u['역할'];
    el.userRole.className = 'role' + (admin ? ' admin' : '');
    el.userBox.hidden = false;
    el.formHint.textContent = admin
      ? '관리자: 모든 부서로 등록하고 모든 지출을 수정·삭제할 수 있습니다. 작성자는 로그인 계정으로 기록됩니다.'
      : '본인 팀(' + u['팀'] + ') 부서로 등록하고, 본인이 등록한 지출만 수정·삭제할 수 있습니다. 가상 데이터만 입력하세요.';
  }

  function showLogin(notice, kind) {
    el.appView.hidden = true;
    el.userBox.hidden = true;
    el.loginView.hidden = false;
    if (notice) showLoginMessage(notice, kind || 'info');
    el.loginId.focus();
  }

  async function submitLogin(ev) {
    ev.preventDefault();
    const id = el.loginId.value.trim().toLowerCase();
    const pw = el.loginPw.value;
    if (!id || !pw) {
      showLoginMessage('아이디와 비밀번호를 입력하세요.', 'error');
      return;
    }
    el.loginBtn.disabled = true;
    showLoginMessage('확인하는 중…', 'info');
    try {
      const res = await api('login', { id: id, password: pw });
      setToken(res.data.token);
      el.loginPw.value = '';
      el.loginMsg.className = 'msg';
      await enterApp(res.data.user);
    } catch (err) {
      showLoginMessage(err.message, 'error');
      el.loginPw.value = '';
      el.loginPw.focus();
    } finally {
      el.loginBtn.disabled = false;
    }
  }

  async function enterApp(user) {
    setUser(user);
    el.loginView.hidden = true;
    el.appView.hidden = false;
    setBusy(true, '불러오는 중…');
    try {
      await loadMeta();
    } catch (err) {
      if (err.auth) return;
      showMessage(err.message, 'error');
      setBusy(false);
      el.summaryBody.replaceChildren(emptyRow(5, '불러오지 못했습니다.'));
      el.expenseBody.replaceChildren(emptyRow(EXPENSE_COLS, '불러오지 못했습니다.'));
      el.historyBody.replaceChildren(emptyRow(HISTORY_COLS, '불러오지 못했습니다.'));
      return;
    }
    clearFormAll();
    await Promise.all([loadExpenses(), loadHistory()]);
  }

  async function logout() {
    el.logoutBtn.disabled = true;
    state.authLost = true; // 이미 만료된 토큰이어도 한 번만 되돌린다
    try { await api('logout'); } catch (e) { /* 만료돼도 로그아웃은 진행 */ }
    backToLogin('로그아웃했습니다.');
  }

  // ───────────── 비밀번호 변경 ─────────────

  function showPwMessage(text, kind) {
    el.pwMsg.textContent = text;
    el.pwMsg.className = 'msg show ' + (kind || 'info');
  }

  function openPasswordDialog() {
    el.pwForm.reset();
    el.pwMsg.className = 'msg';
    el.pwDialog.showModal();
    el.pwOld.focus();
  }

  async function submitPassword(ev) {
    ev.preventDefault();
    const oldPw = el.pwOld.value, newPw = el.pwNew.value;
    const errors = [];
    if (!oldPw) errors.push('지금 비밀번호를 입력하세요.');
    if (newPw.length < PASSWORD_RULE.MIN || newPw.length > PASSWORD_RULE.MAX) {
      errors.push('새 비밀번호는 ' + PASSWORD_RULE.MIN + '~' + PASSWORD_RULE.MAX + '자여야 합니다.');
    } else if (!/[A-Za-z]/.test(newPw) || !/[0-9]/.test(newPw)) {
      errors.push('새 비밀번호에는 영문과 숫자가 모두 들어가야 합니다.');
    }
    if (newPw !== el.pwNew2.value) errors.push('새 비밀번호 확인이 맞지 않습니다.');
    if (oldPw && oldPw === newPw) errors.push('새 비밀번호가 지금 비밀번호와 같습니다.');
    if (errors.length) { showPwMessage(errors.join('\n'), 'error'); return; }

    el.pwSave.disabled = true;
    showPwMessage('바꾸는 중…', 'info');
    try {
      const res = await api('changePassword', { oldPassword: oldPw, newPassword: newPw });
      setToken(res.data.token);
      el.pwForm.reset();
      el.pwDialog.close();
      showMessage('비밀번호를 바꿨습니다. 다른 곳(다른 브라우저·탭)의 로그인은 끝났습니다.', 'success');
    } catch (err) {
      if (err.auth) return;
      showPwMessage(err.message, 'error');
    } finally {
      el.pwSave.disabled = false;
    }
  }

  // ───────────── 탭 ─────────────

  function showTab(name) {
    const viz = name === 'viz';
    el.tabBtnManage.setAttribute('aria-selected', String(!viz));
    el.tabBtnViz.setAttribute('aria-selected', String(viz));
    el.tabManage.hidden = viz;
    el.tabViz.hidden = !viz;
    hideTip();
    if (!viz) return;
    if (!el.vFrom.value && !el.vTo.value && !state.viz.touched) setYearRange();
    if (state.viz.dirty || !state.viz.data) loadViz();
    else renderViz(); // 숨겨져 있던 동안 폭이 바뀌었을 수 있다
  }

  // ───────────── 시각화 ─────────────
  // 차트는 외부 라이브러리 없이 SVG 로 그린다. 집계는 listExpenses + getMeta 로 화면에서 한다.
  // 팀 색: 범주 팔레트 1~8번을 예산 시트의 부서 순서대로 고정 배정한다(필터·순위로 색이 바뀌지 않음).
  // 글자는 항상 글자색, 색은 막대·견본에만. 색만으로 구분하지 않도록 범례·직접 라벨·표를 함께 둔다.

  const SERIES_COLORS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
  const OTHER_COLOR = '#9c9c9c';
  const SVG_NS = 'http://www.w3.org/2000/svg';

  function teamColor(team) {
    const i = state.meta ? state.meta.depts.indexOf(team) : -1;
    return i >= 0 && i < SERIES_COLORS.length ? SERIES_COLORS[i] : OTHER_COLOR;
  }

  function svgEl(tag, attrs, text) {
    const node = document.createElementNS(SVG_NS, tag);
    Object.keys(attrs || {}).forEach(function (k) { node.setAttribute(k, attrs[k]); });
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function pct(spent, budget) {
    return budget ? Math.round((spent / budget) * 1000) / 10 : null;
  }

  function pctText(p) {
    return p === null ? '-' : p.toFixed(1) + '%';
  }

  /** 축 눈금용 짧은 금액: 1,500,000 → 150만 */
  function compactWon(n) {
    if (n === 0) return '0';
    if (n >= 100000000) return (Math.round(n / 10000000) / 10).toLocaleString('ko-KR') + '억';
    if (n >= 10000) return (Math.round(n / 1000) / 10).toLocaleString('ko-KR') + '만';
    return won(n);
  }

  function niceStep(max) {
    const raw = max / 5;
    const pow = Math.pow(10, Math.floor(Math.log10(raw)));
    const m = [1, 2, 2.5, 5, 10].find(function (k) { return k * pow >= raw; });
    return m * pow;
  }

  function shorten(text, n) {
    return text.length > n ? text.slice(0, n - 1) + '…' : text;
  }

  /** 오른쪽 끝만 둥근(4px) 막대 — 기준선 쪽은 각지게 */
  function barPath(x, y, w, h, rounded) {
    const r = rounded ? Math.min(4, w, h / 2) : 0;
    if (!r) return 'M' + x + ',' + y + 'h' + w + 'v' + h + 'h' + (-w) + 'Z';
    return 'M' + x + ',' + y + 'H' + (x + w - r) + 'A' + r + ',' + r + ' 0 0 1 ' + (x + w) + ',' + (y + r) +
      'V' + (y + h - r) + 'A' + r + ',' + r + ' 0 0 1 ' + (x + w - r) + ',' + (y + h) + 'H' + x + 'Z';
  }

  /**
   * 가로 막대 차트 (누적 가능)
   * rows: [{ label, segments: [{ value, color }], ref?, valueText, over?, tip: { title, lines: [{ color?, name, value }] } }]
   */
  function drawHBar(container, rows, opts) {
    container.replaceChildren();
    if (!rows.length) {
      const p = document.createElement('p');
      p.className = 'empty';
      p.textContent = opts.emptyText || '표시할 데이터가 없습니다.';
      container.appendChild(p);
      return;
    }
    const width = Math.max(340, Math.floor(container.clientWidth || 640));
    const LABEL_W = 92, VALUE_W = 76, ROW_H = 34, BAR_H = 20, TOP = 4, AXIS_H = 22;
    const plotW = width - LABEL_W - VALUE_W;
    const total = function (r) { return r.segments.reduce(function (a, s) { return a + s.value; }, 0); };
    const max = Math.max(1, Math.max.apply(null, rows.map(function (r) { return Math.max(total(r), r.ref || 0); })));
    const step = niceStep(max);
    const axisMax = Math.ceil(max / step) * step;
    const sx = function (v) { return LABEL_W + (v / axisMax) * plotW; };
    const plotH = rows.length * ROW_H;
    const height = TOP + plotH + AXIS_H;

    const svg = svgEl('svg', { viewBox: '0 0 ' + width + ' ' + height, role: 'img', 'aria-label': opts.title });

    // 격자(가는 실선)와 눈금. 좁은 화면에서는 눈금 글자를 건너뛰어 겹치지 않게 한다.
    const labelEvery = Math.max(1, Math.ceil(56 / ((step / axisMax) * plotW)));
    for (let t = 0, k = 0; t <= axisMax + 1e-9; t += step, k++) {
      const gx = sx(t);
      svg.appendChild(svgEl('line', {
        x1: gx, x2: gx, y1: TOP, y2: TOP + plotH,
        stroke: t === 0 ? 'var(--axis)' : 'var(--grid)', 'stroke-width': 1,
      }));
      if (k % labelEvery) continue;
      svg.appendChild(svgEl('text', {
        x: gx, y: TOP + plotH + 15, 'text-anchor': 'middle', class: 'tick',
      }, compactWon(t)));
    }

    rows.forEach(function (r, i) {
      const y0 = TOP + i * ROW_H;
      const by = y0 + (ROW_H - BAR_H) / 2;
      const cy = y0 + ROW_H / 2;

      // 행 전체가 마우스·키보드 대상 (막대보다 넓게)
      const hit = svgEl('rect', { x: 0, y: y0, width: width, height: ROW_H, class: 'hit', tabindex: 0, rx: 4 });
      hit.setAttribute('aria-label', r.tip.title + ': ' + r.tip.lines.map(function (l) { return l.name + ' ' + l.value; }).join(', '));
      bindTip(hit, r.tip);
      svg.appendChild(hit);

      const g = svgEl('g', { 'pointer-events': 'none' });
      g.appendChild(svgEl('text', {
        x: LABEL_W - 8, y: cy, 'text-anchor': 'end', 'dominant-baseline': 'middle', class: 'row-label',
      }, shorten(r.label, 9)));

      // 누적 조각: 사이 2px 는 바탕색 틈, 마지막 조각만 끝을 둥글게
      const segs = r.segments.filter(function (s) { return s.value > 0; });
      let acc = 0;
      segs.forEach(function (s, k) {
        const x1 = sx(acc), x2 = sx(acc + s.value);
        const last = k === segs.length - 1;
        const w = Math.max(0, x2 - x1 - (last ? 0 : 2));
        if (w > 0) g.appendChild(svgEl('path', { d: barPath(x1, by, w, BAR_H, last), fill: s.color }));
        acc += s.value;
      });

      // 예산 표시선(점선)
      if (r.ref > 0) {
        const rx = sx(r.ref);
        g.appendChild(svgEl('line', {
          x1: rx, x2: rx, y1: y0 + 3, y2: y0 + ROW_H - 3,
          stroke: 'var(--text-secondary)', 'stroke-width': 1.5, 'stroke-dasharray': '4 3',
        }));
      }

      // 값은 막대 끝에. 예산 점선과 겹치면 점선 뒤로 민다.
      const LABEL_GAP = 6, LABEL_EST = 7 * r.valueText.length + 4;
      let end = sx(acc);
      if (r.ref > 0) {
        const rx = sx(r.ref);
        if (rx >= end - 2 && rx <= end + LABEL_GAP + LABEL_EST) end = rx;
      }
      g.appendChild(svgEl('text', {
        x: end + LABEL_GAP, y: cy, 'dominant-baseline': 'middle', class: 'value' + (r.over ? ' over' : ''),
      }, r.valueText));
      svg.appendChild(g);
    });

    container.appendChild(svg);
  }

  // ── 말풍선 (값이 먼저, 이름은 뒤) ──

  function bindTip(node, tip) {
    node.addEventListener('pointermove', function (ev) { showTip(tip, ev.clientX, ev.clientY); });
    node.addEventListener('pointerleave', hideTip);
    node.addEventListener('focus', function () {
      const b = node.getBoundingClientRect();
      showTip(tip, b.left + Math.min(b.width / 2, 240), b.top + b.height);
    });
    node.addEventListener('blur', hideTip);
  }

  function showTip(tip, cx, cy) {
    const box = el.vizTip;
    box.replaceChildren();
    const title = document.createElement('div');
    title.className = 't-title';
    title.textContent = tip.title;
    box.appendChild(title);
    tip.lines.forEach(function (l) {
      const row = document.createElement('div');
      row.className = 't-row';
      const key = document.createElement('span');
      key.className = 't-key';
      if (l.color) key.style.background = l.color;
      const name = document.createElement('span');
      name.className = 't-name';
      name.textContent = l.name;
      const val = document.createElement('span');
      val.className = 't-val' + (l.over ? ' over-flag' : '');
      val.textContent = l.value;
      row.appendChild(key);
      row.appendChild(name);
      row.appendChild(val);
      box.appendChild(row);
    });
    box.hidden = false;
    const w = box.offsetWidth, h = box.offsetHeight;
    let left = cx + 14, top = cy + 14;
    if (left + w > window.innerWidth - 8) left = Math.max(8, cx - w - 14);
    if (top + h > window.innerHeight - 8) top = Math.max(8, cy - h - 14);
    box.style.left = left + 'px';
    box.style.top = top + 'px';
  }

  function hideTip() {
    el.vizTip.hidden = true;
  }

  // ── 범례·표 ──

  function swatch(color) {
    const sw = document.createElement('span');
    sw.className = 'sw';
    sw.style.background = color;
    return sw;
  }

  function renderLegend(id, teams, withRef) {
    const ul = $(id);
    ul.replaceChildren();
    teams.forEach(function (t) {
      const li = document.createElement('li');
      li.appendChild(swatch(teamColor(t)));
      li.appendChild(document.createTextNode(t));
      ul.appendChild(li);
    });
    if (withRef) {
      const li = document.createElement('li');
      const ref = document.createElement('span');
      ref.className = 'ref';
      li.appendChild(ref);
      li.appendChild(document.createTextNode('연간예산'));
      ul.appendChild(li);
    }
  }

  /** headers: [{ text, num? }], rows: [[{ text, num?, cls?, color? }]], foot: 합계 행(선택) */
  function renderTable(id, headers, rows, foot) {
    const table = $(id);
    table.replaceChildren();
    const thead = document.createElement('thead');
    const htr = document.createElement('tr');
    headers.forEach(function (h) {
      const th = document.createElement('th');
      th.textContent = h.text;
      if (h.num) th.className = 'num';
      htr.appendChild(th);
    });
    thead.appendChild(htr);
    table.appendChild(thead);
    const tbody = document.createElement('tbody');
    const addRow = function (cells, cls) {
      const tr = document.createElement('tr');
      if (cls) tr.className = cls;
      cells.forEach(function (c) {
        const cell = td('', (c.num ? 'num' : '') + (c.cls ? ' ' + c.cls : ''));
        if (c.color) {
          const sw = swatch(c.color);
          sw.style.marginRight = '6px';
          cell.appendChild(sw);
        }
        cell.appendChild(document.createTextNode(c.text));
        tr.appendChild(cell);
      });
      tbody.appendChild(tr);
    };
    rows.forEach(function (r) { addRow(r); });
    if (foot) addRow(foot, 'total');
    if (!rows.length) tbody.appendChild(emptyRow(headers.length, '데이터가 없습니다.'));
    table.appendChild(tbody);
  }

  // ── 집계 ──

  function vizAggregate(expenses) {
    const meta = state.meta;
    const budgetSum = function (pred) {
      return meta.budgets.filter(pred).reduce(function (a, b) { return a + Number(b['연간예산'] || 0); }, 0);
    };
    const teams = meta.depts.map(function (d) {
      const list = expenses.filter(function (x) { return x['부서'] === d; });
      return {
        team: d,
        budget: budgetSum(function (b) { return b['부서'] === d; }),
        spent: list.reduce(function (a, x) { return a + x['금액']; }, 0),
        count: list.length,
      };
    });
    const items = meta.items.map(function (it) {
      const byTeam = {};
      meta.depts.forEach(function (d) { byTeam[d] = 0; });
      let spent = 0;
      expenses.forEach(function (x) {
        if (x['항목'] !== it) return;
        byTeam[x['부서']] = (byTeam[x['부서']] || 0) + x['금액'];
        spent += x['금액'];
      });
      return { item: it, budget: budgetSum(function (b) { return b['항목'] === it; }), byTeam: byTeam, spent: spent };
    });
    const users = {};
    (meta.users || []).forEach(function (u) {
      users[u['아이디']] = { id: u['아이디'], name: u['이름'], team: u['팀'], spent: 0, count: 0 };
    });
    expenses.forEach(function (x) {
      const id = x['작성자'];
      if (!users[id]) users[id] = { id: id, name: id, team: '', spent: 0, count: 0 };
      users[id].spent += x['금액'];
      users[id].count += 1;
    });
    const userList = Object.keys(users).map(function (k) { return users[k]; }).sort(function (a, b) {
      return b.spent - a.spent || a.name.localeCompare(b.name, 'ko');
    });
    const totalSpent = expenses.reduce(function (a, x) { return a + x['금액']; }, 0);
    return { teams: teams, items: items, users: userList, totalSpent: totalSpent, count: expenses.length };
  }

  // ── 그리기 ──

  function renderViz() {
    const d = state.viz.data;
    if (!d || el.tabViz.hidden) return;
    const depts = state.meta.depts;

    // 1. 팀별
    renderLegend('v-team-legend', [], true);
    drawHBar($('v-team-chart'), d.teams.map(function (t) {
      const p = pct(t.spent, t.budget);
      const over = p !== null && p > 100;
      return {
        label: t.team,
        segments: [{ value: t.spent, color: teamColor(t.team) }],
        ref: t.budget,
        valueText: (over ? '⚠ ' : '') + pctText(p),
        over: over,
        tip: {
          title: t.team + ' · ' + t.count + '건',
          lines: [
            { color: teamColor(t.team), name: '집행액', value: won(t.spent) + '원' },
            { name: '연간예산', value: won(t.budget) + '원' },
            { name: '집행률', value: pctText(p) + (over ? ' 초과' : ''), over: over },
          ],
        },
      };
    }), { title: '팀별 예산 대비 집행 막대 차트' });
    const tb = d.teams.reduce(function (a, t) { return a + t.budget; }, 0);
    renderTable('v-team-table',
      [{ text: '팀' }, { text: '연간예산', num: true }, { text: '집행액', num: true }, { text: '잔액', num: true }, { text: '집행률', num: true }, { text: '건수', num: true }],
      d.teams.map(function (t) {
        const p = pct(t.spent, t.budget);
        return [
          { text: t.team, color: teamColor(t.team) },
          { text: won(t.budget), num: true },
          { text: won(t.spent), num: true },
          { text: won(t.budget - t.spent), num: true, cls: t.budget - t.spent < 0 ? 'over-text' : '' },
          { text: pctText(p) + (p > 100 ? ' 초과' : ''), num: true, cls: p > 100 ? 'over-text' : '' },
          { text: String(t.count), num: true },
        ];
      }),
      [{ text: '합계' }, { text: won(tb), num: true }, { text: won(d.totalSpent), num: true },
        { text: won(tb - d.totalSpent), num: true }, { text: pctText(pct(d.totalSpent, tb)), num: true }, { text: String(d.count), num: true }]);

    // 2. 항목별 (팀별 누적)
    renderLegend('v-item-legend', depts, true);
    drawHBar($('v-item-chart'), d.items.map(function (it) {
      const p = pct(it.spent, it.budget);
      const over = p !== null && p > 100;
      return {
        label: it.item,
        segments: depts.map(function (t) { return { value: it.byTeam[t] || 0, color: teamColor(t) }; }),
        ref: it.budget,
        valueText: (over ? '⚠ ' : '') + pctText(p),
        over: over,
        tip: {
          title: it.item + ' · 집행 ' + won(it.spent) + '원 / 예산 ' + won(it.budget) + '원 (' + pctText(p) + ')',
          lines: depts.map(function (t) {
            return { color: teamColor(t), name: t, value: won(it.byTeam[t] || 0) + '원' };
          }),
        },
      };
    }), { title: '항목별 팀 누적 집행 막대 차트' });
    renderTable('v-item-table',
      [{ text: '항목' }, { text: '연간예산', num: true }]
        .concat(depts.map(function (t) { return { text: t, num: true }; }))
        .concat([{ text: '합계', num: true }, { text: '집행률', num: true }]),
      d.items.map(function (it) {
        const p = pct(it.spent, it.budget);
        return [{ text: it.item }, { text: won(it.budget), num: true }]
          .concat(depts.map(function (t) { return { text: won(it.byTeam[t] || 0), num: true }; }))
          .concat([{ text: won(it.spent), num: true },
            { text: pctText(p) + (p > 100 ? ' 초과' : ''), num: true, cls: p > 100 ? 'over-text' : '' }]);
      }));

    // 3. 사용자별 (집행이 있는 사용자만 차트, 표에는 모두)
    const userTeams = depts.filter(function (t) { return d.users.some(function (u) { return u.team === t && u.spent > 0; }); });
    renderLegend('v-user-legend', userTeams, false);
    drawHBar($('v-user-chart'), d.users.filter(function (u) { return u.spent > 0; }).map(function (u) {
      const share = pct(u.spent, d.totalSpent);
      return {
        label: u.name,
        segments: [{ value: u.spent, color: teamColor(u.team) }],
        valueText: compactWon(u.spent),
        tip: {
          title: u.name + ' (' + u.id + ')',
          lines: [
            { color: teamColor(u.team), name: '집행액', value: won(u.spent) + '원' },
            { name: '팀', value: u.team || '-' },
            { name: '건수', value: u.count + '건' },
            { name: '전체 중 비중', value: pctText(share) },
          ],
        },
      };
    }), { title: '사용자별 집행액 막대 차트', emptyText: '이 기간에 등록된 지출이 없습니다.' });
    renderTable('v-user-table',
      [{ text: '이름' }, { text: '아이디' }, { text: '팀' }, { text: '건수', num: true }, { text: '집행액', num: true }, { text: '비중', num: true }],
      d.users.map(function (u) {
        return [
          { text: u.name, color: teamColor(u.team) },
          { text: u.id },
          { text: u.team || '-' },
          { text: String(u.count), num: true },
          { text: won(u.spent), num: true },
          { text: pctText(pct(u.spent, d.totalSpent)), num: true },
        ];
      }));
  }

  async function loadViz() {
    const f = { from: el.vFrom.value, to: el.vTo.value };
    if (f.from && f.to && f.from > f.to) {
      el.vStatus.textContent = '시작일이 종료일보다 늦습니다.';
      return;
    }
    const seq = ++state.viz.seq;
    el.tabViz.classList.add('loading'); // 이전 그림을 흐리게 유지 (깜빡임 없이)
    el.vStatus.textContent = '불러오는 중…';
    try {
      const res = await api('listExpenses', f);
      if (seq !== state.viz.seq) return;
      state.viz.data = vizAggregate(res.data.expenses);
      state.viz.dirty = false;
      renderViz();
      el.vStatus.textContent = res.data.expenses.length + '건 · 갱신 ' + new Date().toLocaleTimeString('ko-KR');
    } catch (err) {
      if (seq !== state.viz.seq || err.auth) return;
      el.vStatus.textContent = '';
      showMessage('시각화 데이터를 불러오지 못했습니다.\n' + err.message, 'error');
    } finally {
      if (seq === state.viz.seq) el.tabViz.classList.remove('loading');
    }
  }

  function setYearRange() {
    const y = new Date().getFullYear();
    el.vFrom.value = y + '-01-01';
    el.vTo.value = y + '-12-31';
  }

  // ───────────── 시작 ─────────────

  function bindEvents() {
    el.search.addEventListener('click', loadExpenses);
    el.reset.addEventListener('click', function () {
      el.dept.value = '';
      el.item.value = '';
      el.from.value = '';
      el.to.value = '';
      loadExpenses();
    });
    [el.dept, el.item, el.from, el.to].forEach(function (input) {
      input.addEventListener('change', loadExpenses);
    });
    el.form.addEventListener('submit', submitForm);
    el.xDept.addEventListener('change', fillFormItems);
    el.clear.addEventListener('click', function () { clearFormAll(); });
    el.expenseBody.addEventListener('click', function (ev) {
      const btn = ev.target.closest('button[data-action]');
      if (!btn) return;
      if (btn.dataset.action === 'edit') startEdit(btn.dataset.id);
      if (btn.dataset.action === 'delete') deleteExpense(btn.dataset.id, btn);
    });
    el.historyBtn.addEventListener('click', function () { loadHistory(); });

    el.loginForm.addEventListener('submit', submitLogin);
    el.logoutBtn.addEventListener('click', logout);
    el.passwordBtn.addEventListener('click', openPasswordDialog);
    el.pwForm.addEventListener('submit', submitPassword);
    el.pwCancel.addEventListener('click', function () { el.pwForm.reset(); el.pwDialog.close(); });
    el.pwDialog.addEventListener('close', function () { el.pwForm.reset(); }); // Esc 로 닫아도 비밀번호를 남기지 않는다

    el.tabBtnManage.addEventListener('click', function () { showTab('manage'); });
    el.tabBtnViz.addEventListener('click', function () { showTab('viz'); });
    [el.vFrom, el.vTo].forEach(function (input) {
      input.addEventListener('change', function () { state.viz.touched = true; loadViz(); });
    });
    el.vYear.addEventListener('click', function () { setYearRange(); loadViz(); });
    el.vAll.addEventListener('click', function () {
      state.viz.touched = true;
      el.vFrom.value = '';
      el.vTo.value = '';
      loadViz();
    });
    let resizeTimer = 0;
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(renderViz, 150);
    });
  }

  async function init() {
    if (!API_URL || API_URL === PLACEHOLDER) {
      showMessage('웹앱 주소가 설정되지 않았습니다.\ndocs/config.js 의 WEB_APP_URL 에 Apps Script 웹앱 주소(…/exec)를 붙여 넣으세요.', 'error');
      return;
    }
    bindEvents();
    let notice = '';
    try {
      notice = sessionStorage.getItem(NOTICE_KEY) || '';
      sessionStorage.removeItem(NOTICE_KEY);
    } catch (e) { /* 무시 */ }

    if (getToken()) {
      try {
        const res = await api('me'); // 새로고침: 토큰이 아직 유효한지 확인
        await enterApp(res.data.user);
        return;
      } catch (err) {
        if (err.auth) setToken('');
        else notice = err.message;
      }
    }
    showLogin(notice);
  }

  init();
})();
