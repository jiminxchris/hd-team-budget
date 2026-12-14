// 팀 예산관리 — 화면 로직
// 모든 API 요청은 POST + Content-Type: text/plain (CORS 사전 요청을 피하기 위해)
// 사용자 입력·시트 값은 항상 textContent 로 넣는다 (HTML 주입 방지)

(function () {
  'use strict';

  const PLACEHOLDER = 'PASTE_WEB_APP_URL_HERE';
  const API_URL = (window.APP_CONFIG && window.APP_CONFIG.WEB_APP_URL) || '';

  const state = {
    meta: null,        // { budgets, depts, items }
    requestSeq: 0,     // 늦게 도착한 예전 응답을 무시하기 위한 번호
    saving: false,     // 저장 중 중복 제출 방지
    expenses: {},      // 현재 목록 (ID → 지출)
    editing: null,     // 수정 중이면 { id, updatedAt, original }
    historySeq: 0,     // 변경이력 요청 번호 (늦은 응답 무시)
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
    xWriter: $('x-writer'),
    save: $('btn-save'),
    clear: $('btn-clear'),
    formCard: $('form-card'),
    formTitle: $('form-title'),
    editBadge: $('edit-badge'),
    historyBody: $('history-body'),
    historyCount: $('history-count'),
    historyBtn: $('btn-history'),
  };

  const HISTORY_LIMIT = 50;
  const HISTORY_FIELDS = ['일자', '부서', '항목', '금액', '내용', '작성자', '상태'];

  const MAX_LEN = { memo: 200, writer: 30 }; // 서버(Code.gs MAX_LEN)와 맞춘다
  const EXPENSE_COLS = 8;                     // 지출 목록 열 수

  // ───────────── API ─────────────

  async function api(action, params) {
    const body = JSON.stringify(Object.assign({ action: action }, params || {}));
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
    if (!json.ok) throw new Error(json.error || '알 수 없는 오류');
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
      tr.appendChild(td(x['작성자']));
      tr.appendChild(td(x['ID']));
      const actions = document.createElement('td');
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
    fillSelect(el.dept, state.meta.depts);
    fillSelect(el.item, state.meta.items);
    fillSelect(el.xDept, state.meta.depts);
    fillFormItems();
    el.save.disabled = false;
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
      '작성자': el.xWriter.value.trim(),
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
    if (!x['작성자']) errors.push('작성자를 입력하세요.');
    if (x['작성자'].length > MAX_LEN.writer) errors.push('작성자는 ' + MAX_LEN.writer + '자 이하로 입력하세요.');
    if (/^[=+\-@]/.test(x['내용']) || /^[=+\-@]/.test(x['작성자'])) {
      errors.push('내용·작성자는 =, +, -, @ 로 시작할 수 없습니다.');
    }
    return errors;
  }

  /** 금액·내용만 비운다 (일자·부서·항목·작성자는 연속 입력을 위해 유지) */
  function clearFormAfterSave() {
    el.xAmount.value = '';
    el.xMemo.value = '';
    el.xAmount.focus();
  }

  /** 폼을 등록 모드의 빈 상태로 되돌린다 (메시지는 keepMessage 가 참이면 유지) */
  function clearFormAll(keepMessage) {
    exitEditMode();
    el.xDate.value = todayText();
    el.xDept.value = '';
    fillFormItems();
    el.xItem.value = '';
    el.xAmount.value = '';
    el.xMemo.value = '';
    el.xWriter.value = '';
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
    state.editing = { id: id, updatedAt: x['수정일시'], original: x };

    el.xDate.value = x['일자'];
    el.xDept.value = x['부서'];
    fillFormItems();
    el.xItem.value = x['항목'];
    el.xAmount.value = String(x['금액']);
    el.xMemo.value = x['내용'];
    el.xWriter.value = x['작성자'];

    el.formTitle.textContent = '지출 수정';
    el.editBadge.textContent = id + ' (마지막 수정 ' + x['수정일시'] + ')';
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
    return ['일자', '부서', '항목', '금액', '내용', '작성자'].every(function (f) {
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
      await Promise.all([loadExpenses(), loadHistory()]);
    } catch (err) {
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
    return field === '금액' ? won(v) + '원' : String(v);
  }

  /** 지출 한 건 요약: "기획팀 회의비 100,000원 · 내용" */
  function expenseSummary(x) {
    return x['부서'] + ' ' + x['항목'] + ' ' + won(x['금액']) + '원 · ' + x['내용'] +
      ' (' + x['일자'] + ', ' + x['작성자'] + ')';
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
      body.appendChild(emptyRow(4, '아직 변경이력이 없습니다.'));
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
      el.historyBody.replaceChildren(emptyRow(4, '변경이력을 불러오지 못했습니다: ' + err.message));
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
      showMessage('삭제했습니다: ' + id + ' (' + x['부서'] + ' ' + x['항목'] + ' ' + won(x['금액']) + '원)', 'success');
    } catch (err) {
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
      if (seq !== state.requestSeq) return;
      showMessage(err.message, 'error');
      el.status.textContent = '';
    } finally {
      if (seq === state.requestSeq) {
        el.search.disabled = false;
        el.reset.disabled = false;
      }
    }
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
  }

  async function init() {
    if (!API_URL || API_URL === PLACEHOLDER) {
      showMessage('웹앱 주소가 설정되지 않았습니다.\ndocs/config.js 의 WEB_APP_URL 에 Apps Script 웹앱 주소(…/exec)를 붙여 넣으세요.', 'error');
      el.summaryBody.replaceChildren(emptyRow(5, '설정 필요'));
      el.expenseBody.replaceChildren(emptyRow(EXPENSE_COLS, '설정 필요'));
      el.historyBody.replaceChildren(emptyRow(4, '설정 필요'));
      el.search.disabled = true;
      el.reset.disabled = true;
      el.historyBtn.disabled = true;
      return;
    }
    bindEvents();
    el.xDate.value = todayText();
    setBusy(true, '불러오는 중…');
    try {
      await loadMeta();
    } catch (err) {
      showMessage(err.message, 'error');
      setBusy(false);
      el.summaryBody.replaceChildren(emptyRow(5, '불러오지 못했습니다.'));
      el.expenseBody.replaceChildren(emptyRow(EXPENSE_COLS, '불러오지 못했습니다.'));
      el.historyBody.replaceChildren(emptyRow(4, '불러오지 못했습니다.'));
      return;
    }
    await Promise.all([loadExpenses(), loadHistory()]);
  }

  init();
})();
