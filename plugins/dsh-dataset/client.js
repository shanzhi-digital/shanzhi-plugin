window.__ModuleLoader__.load({
  id: 'dsh-question-set',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useEffect, useRef, useState } = React;
    const pageSize = 10;
    const active = (task) => ['queued', 'running', 'cancelling'].includes(task?.status);
    const persisted = (items) => items.map((item) => ({ id: item.id, question: item.question, answer: item.answer || '', origin: item.origin, sourceId: item.sourceId || null, tableIds: [...(item.tableIds || [])], queried: item.queried ?? Boolean(item.answer?.trim() && item.tableIds?.length), selected: false }));
    const snapshot = (items) => JSON.stringify(persisted(items));
    const normalize = (text) => text.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
    const savable = (item) => !item.error && typeof item.answer === 'string' && !!item.answer.trim();
    const errorText = (error) => typeof error === 'string' ? error : error?.message || '操作失败，请重试。';
    const matches = (search, ...values) => values.some((value) => String(value ?? '').toLowerCase().includes(search.trim().toLowerCase()));
    const withChecked = (current, ids, checked) => {
      const next = new Set(current);
      for (const id of ids) { if (checked) next.add(id); else next.delete(id); }
      return next;
    };
    const css = `
.dsh-qs{height:100%;overflow:auto;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:14px/1.5 "Segoe UI","Microsoft YaHei",sans-serif}
.dsh-qs,.dsh-qs *{box-sizing:border-box}.dsh-qs .qs-wrap{width:100%;min-width:0}.dsh-qs .qs-content{padding:22px 24px 32px;background:var(--dsw-alias-bg-module-platform);min-height:calc(100% - 78px)}
.dsh-qs h1,.dsh-qs h2,.dsh-qs h3,.dsh-qs p{margin:0}.dsh-qs h1{font-size:22px;font-weight:600}.dsh-qs h2{font-size:17px;font-weight:600}.dsh-qs .qs-related-title{font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary);margin-bottom:8px}
.dsh-qs button,.dsh-qs input,.dsh-qs select,.dsh-qs textarea{font:inherit;color-scheme:inherit}.dsh-qs button{cursor:pointer}.dsh-qs button:disabled{cursor:default;opacity:.5}
.dsh-qs :is(button,input,select,textarea):focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.dsh-qs input:not([type=checkbox]),.dsh-qs select,.dsh-qs textarea{width:100%;min-width:0;border:1px solid var(--dsw-alias-border-l4);border-radius:7px;padding:7px 10px;background:var(--dsw-specific-input-major);color:var(--dsw-alias-label-primary)}
.dsh-qs select option{background:var(--dsw-specific-input-major);color:var(--dsw-alias-label-primary)}.dsh-qs textarea{resize:vertical}
.dsh-qs input[type=checkbox]{width:16px;height:16px;accent-color:var(--dsw-alias-brand-primary);cursor:pointer;margin:0}
.dsh-qs .qs-header,.dsh-qs .qs-row,.dsh-qs .qs-actions,.dsh-qs .qs-filters,.dsh-qs .qs-pagination{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dsh-qs .qs-header,.dsh-qs .qs-row,.dsh-qs .qs-toolbar,.dsh-qs .qs-pagination{justify-content:space-between}.dsh-qs .qs-header{padding:22px 24px;border-bottom:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base)}.dsh-qs .qs-toolbar{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px}.dsh-qs .qs-filters{gap:10px}.dsh-qs .qs-filters input{width:min(260px,100%)}.dsh-qs .qs-filters select{width:auto;max-width:260px}.dsh-qs .qs-selection{margin-bottom:10px;min-height:30px}
.dsh-qs .qs-selection-search{display:flex;align-items:center;gap:20px;flex:1;min-width:0;flex-wrap:wrap}.dsh-qs .qs-selection-search input{width: min(376px,100%);height:36px}.dsh-qs .qs-selection>.qs-actions{margin-left:auto}
.dsh-qs .qs-source-row{margin-bottom:12px}.dsh-qs .qs-source-row select{width:auto;max-width:100%;height:36px}.dsh-qs .qs-toolbar input,.dsh-qs .qs-toolbar-actions>.qs-button{height:36px}.dsh-qs .qs-toolbar-actions{flex-wrap:nowrap;margin-left:auto}.dsh-qs .qs-filters{flex-shrink:0}
.dsh-qs .qs-origin-filter{display:inline-flex;align-items:stretch;height:36px;flex-shrink:0;gap:2px;padding:3px;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;background:var(--dsw-alias-bg-base)}.dsh-qs .qs-origin-filter button{border:1px solid transparent;border-radius:5px;padding:4px 12px;background:transparent;color:var(--dsw-alias-label-secondary);white-space:nowrap;line-height:1.5}.dsh-qs .qs-origin-filter button:hover{background:var(--dsw-alias-interactive-bg-hover)}.dsh-qs .qs-origin-filter button[aria-pressed=true]{background:var(--dsw-alias-bg-layer-1);border-color:var(--dsw-alias-border-l4);color:var(--dsw-alias-label-primary);font-weight:500}
.dsh-qs .qs-muted{color:var(--dsw-alias-label-secondary);font-size:12px}.dsh-qs .qs-button{display:inline-flex;align-items:center;justify-content:center;border:1px solid var(--dsw-alias-border-l4);border-radius:7px;padding:6px 12px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);white-space:nowrap;line-height:1.5}
.dsh-qs .qs-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}.dsh-qs .qs-button.primary{background:var(--dsw-alias-button-primary-fill);border-color:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}.dsh-qs .qs-button.danger{color:var(--dsw-alias-state-error-primary)}
.dsh-qs .qs-table-wrap{overflow:auto;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-layer-1)}.dsh-qs table{border-collapse:collapse;width:100%;min-width:780px;text-align:left;font-size:13px;table-layout:fixed;color:var(--dsw-alias-label-primary)}
.dsh-qs th{font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-module-platform);white-space:nowrap}.dsh-qs th,.dsh-qs td{padding:12px 14px;border-bottom:1px solid var(--dsw-alias-border-l2);vertical-align:middle;overflow-wrap:anywhere}.dsh-qs tbody tr:last-child td{border-bottom:0}.dsh-qs tbody tr:nth-child(even){background:var(--dsw-alias-bg-base)}.dsh-qs th:first-child{width:44px}.dsh-qs th:last-child{width:240px}.dsh-qs .qs-main-table th:nth-child(4){width:140px}.dsh-qs .qs-main-table th:nth-child(5){width:100px}.dsh-qs .qs-results th:last-child{width:28%}
.dsh-qs .qs-empty{padding:32px 12px;text-align:center;color:var(--dsw-alias-label-secondary)}.dsh-qs .qs-text{white-space:pre-wrap;overflow-wrap:anywhere}.dsh-qs .qs-tag{display:inline-block;border:1px solid var(--dsw-alias-border-l2);border-radius:5px;padding:1px 6px;font-size:11px;color:var(--dsw-alias-label-secondary);margin:4px 5px 0 0}
.dsh-qs .qs-pagination{margin-top:10px}.dsh-qs .qs-notice{padding:9px 12px;border:1px solid var(--dsw-alias-state-error-primary);border-radius:7px;background:var(--dsw-alias-interactive-bg-hover-danger);margin:8px 0 12px;overflow-wrap:anywhere}.dsh-qs .qs-error{color:var(--dsw-alias-state-error-primary)}
.dsh-qs .qs-answer-preview{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;line-clamp:3;overflow:hidden}.dsh-qs .qs-status{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:12px 14px;margin:0 0 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-layer-1)}.dsh-qs .qs-status-main{display:grid;gap:6px;flex:1;min-width:200px}.dsh-qs .qs-status progress{width:min(360px,100%);height:6px;accent-color:var(--dsw-alias-brand-primary)}.dsh-qs .qs-status .qs-notice{margin:0}.dsh-qs .qs-links{display:grid;gap:7px}.dsh-qs .qs-links strong{font-weight:500}.dsh-qs .qs-row-actions{display:flex;gap:6px}.dsh-qs .qs-row-actions button{padding:3px 8px;font-size:12px}
.dsh-qs .qs-modal{width:min(620px,calc(100% - 24px));max-height:calc(100dvh - 24px);border:1px solid var(--dsw-alias-border-l4);border-radius:12px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);padding:0;box-shadow:0 20px 80px rgb(0 0 0 / .24)}.dsh-qs .qs-modal.qs-result-dialog{width:min(1040px,calc(100% - 24px))}.dsh-qs .qs-protocol{white-space:pre-wrap;overflow-wrap:anywhere;margin-top:10px;color:var(--dsw-alias-label-secondary)}.dsh-qs .qs-protocol summary{cursor:pointer}.dsh-qs .qs-protocol p{margin-top:8px}.dsh-qs .qs-modal::backdrop{background:rgb(0 0 0 / .43)}.dsh-qs .qs-modal[open]{display:flex;flex-direction:column}.dsh-qs .qs-modal>form,.dsh-qs .qs-modal>div{display:flex;flex-direction:column;min-height:0}.dsh-qs .qs-modal-head,.dsh-qs .qs-modal-body,.dsh-qs .qs-modal-footer{padding:16px 20px}.dsh-qs .qs-modal-head{border-bottom:1px solid var(--dsw-alias-border-l2)}.dsh-qs .qs-modal-body{overflow:auto}.dsh-qs .qs-modal-footer{border-top:1px solid var(--dsw-alias-border-l2);justify-content:flex-end}.dsh-qs .qs-field{display:block;margin-bottom:14px}.dsh-qs .qs-field>span{display:block;font-size:12px;color:var(--dsw-alias-label-secondary);margin-bottom:5px}.dsh-qs .qs-delete-list{padding-left:22px;max-height:240px;overflow:auto}
.dsh-qs .qs-content{min-height:100%}.dsh-qs .qs-main-table{min-width:1050px}.dsh-qs .qs-main-table th:nth-child(2){width:22%}.dsh-qs .qs-main-table th:nth-child(3){width:26%}.dsh-qs .qs-main-table th:nth-child(4){width:75px}.dsh-qs .qs-main-table th:nth-child(5){width:15%}.dsh-qs .qs-main-table th:nth-child(6){width:12%}.dsh-qs .qs-main-table th:last-child{width:210px}.dsh-qs .qs-selected-filter{display:flex;align-items:center;gap:7px;white-space:nowrap}.dsh-qs .qs-table-summary{border:0;padding:0;background:transparent;color:inherit;text-align:left;max-width:100%;overflow-wrap:anywhere}.dsh-qs .qs-table-picker{border:0;padding:0;margin:0;min-width:0}.dsh-qs .qs-table-picker legend{font-size:12px;color:var(--dsw-alias-label-secondary);margin-bottom:6px}.dsh-qs .qs-table-options{max-height:240px;overflow:auto;display:grid;gap:8px;margin-top:10px}.dsh-qs .qs-table-options label{display:flex;align-items:center;gap:8px}.dsh-qs .qs-table-options label input{flex-shrink:0}
@media(max-width:650px){.dsh-qs .qs-header{padding:16px}.dsh-qs .qs-content{padding:16px 12px 24px}.dsh-qs .qs-toolbar>div{width:100%}.dsh-qs .qs-toolbar-actions{flex-wrap:wrap;margin-left:0}.dsh-qs .qs-filters{flex-shrink:1}.dsh-qs th,.dsh-qs td{padding:8px 10px}.dsh-qs .qs-modal-head,.dsh-qs .qs-modal-body,.dsh-qs .qs-modal-footer{padding:12px}}
    `;
    async function api(operation, input, signal) {
      const options = input === undefined ? { method: 'GET' } : { method: operation === 'save' ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) };
      const response = await fetch(`/api/question-set/${operation}`, { ...options, credentials: 'same-origin', cache: 'no-store', signal });
      let value;
      try { value = await response.json(); } catch { throw new Error('无法读取问题集服务的响应，请重试。'); }
      if (!response.ok) throw Object.assign(new Error(errorText(value?.error)), { status: response.status });
      return value;
    }
    const button = (label, onClick, props = {}) => h('button', { type: 'button', className: 'qs-button', onClick, ...props }, label);
    const check = (label, checked, onChange, props = {}) => h('input', { type: 'checkbox', 'aria-label': label, checked, onChange: (event) => onChange(event.target.checked), ...props });
    const cell = (value, props) => h('td', props, value);
    const notice = (error) => error && h('div', { className: 'qs-notice', role: 'alert' }, errorText(error));
    const origin = (question) => question.origin === 'ai' ? 'AI' : '用户';
    function SelectAll({ label, rows, chosen, onChange, disabled }) {
      const count = rows.filter(({ id }) => chosen.has(id)).length;
      return check(label, !!rows.length && count === rows.length, onChange, { disabled: disabled || !rows.length,
        ref: (input) => { if (input) input.indeterminate = count > 0 && count < rows.length; } });
    }
    function DataTable({ labels, rows, testId, results }) {
      return h('div', { className: 'qs-table-wrap' }, h('table', { 'data-testid': testId, className: results ? 'qs-results' : 'qs-main-table' },
        h('thead', null, h('tr', null, labels.map((label, index) => h('th', { key: index, scope: 'col' }, label)))),
        h('tbody', null, rows.length ? rows : h('tr', null, cell('暂无问题', { colSpan: labels.length, className: 'qs-empty' })))));
    }
    function TableLinks({ tableIds = [], tables = [], sourceId, loadSchema }) {
      const [open, setOpen] = useState(false), [error, setError] = useState(null);
      useEffect(() => {
        if (!open || !sourceId || tables.length) return;
        let current = true;
        loadSchema(sourceId).catch((cause) => { if (current) setError(cause); });
        return () => { current = false; };
      }, [open, sourceId]);
      const names = tableIds.map((id) => tables.find((table) => table.tableId === id)?.name || id);
      return names.length ? h('div', null,
        button(h(React.Fragment, null, names[0], names.length > 1 && h('span', { className: 'qs-tag' }, `+${names.length - 1}`)), () => setOpen(!open), { className: 'qs-table-summary', 'aria-label': `查看涉及的 ${names.length} 张表`, 'aria-expanded': open }),
        open && h('div', { className: 'qs-links', role: 'region', 'aria-label': '涉及表详情' }, notice(error), names.map((name, index) => h('span', { key: index }, name)))) : h('span', { className: 'qs-muted' }, '未关联');
    }
    function Dialog({ title, onClose, busy, children, footer, formProps, testId, wide }) {
      const ref = useRef(null);
      useEffect(() => {
        const previous = document.activeElement, dialog = ref.current;
        dialog.showModal();
        return () => { dialog.close(); previous?.focus?.(); };
      }, []);
      return h('dialog', { ref, className: `qs-modal${wide ? ' qs-result-dialog' : ''}`, 'aria-label': title, 'data-testid': testId,
        onCancel: (event) => { event.preventDefault(); if (!busy) onClose(); } },
      h('header', { className: 'qs-modal-head' }, h('h2', null, title)),
      h(formProps ? 'form' : 'div', formProps, h('div', { className: 'qs-modal-body' }, children), h('footer', { className: 'qs-modal-footer qs-actions' }, footer)));
    }
    function QuestionDialog({ question, sources, onClose, onSaved, onDirty, loadSchema }) {
      const [draft, setDraft] = useState(() => question ? { ...question, tableIds: [...question.tableIds] } : { id: crypto.randomUUID(), question: '', answer: '', origin: 'user', selected: true, queried: false, sourceId: null, tableIds: [] });
      const [tables, setTables] = useState([]), [search, setSearch] = useState('');
      const [loading, setLoading] = useState(false), [error, setError] = useState(null);
      useEffect(() => {
        if (!draft.sourceId) { setTables([]); return; }
        let current = true; setLoading(true); setError(null); setTables([]);
        loadSchema(draft.sourceId).then((tables) => {
          if (current) setTables(tables);
        }).catch((cause) => { if (current) setError(cause); })
          .finally(() => { if (current) setLoading(false); });
        return () => { current = false; };
      }, [draft.sourceId]);
      const change = (values) => { setDraft((current) => ({ ...current, ...values })); onDirty(true); };
      const save = (event) => {
        event.preventDefault();
        if (!draft.question.trim()) { setError('请填写问题。'); return; }
        if (draft.sourceId && draft.tableIds.some((id) => !tables.some((table) => table.tableId === id))) { setError('请选择当前数据源内的表。'); return; }
        const issue = onSaved({ ...draft, question: draft.question.trim(), answer: draft.answer.trim() });
        if (issue) setError(issue);
      };
      const field = (label, name, rows, maxLength) => h('label', { className: 'qs-field' }, h('span', null, label),
        h('textarea', { 'aria-label': label, value: draft[name], rows, maxLength, required: name === 'question', autoFocus: name === 'question', onChange: (event) => change({ [name]: event.target.value }) }));
      return h(Dialog, { title: question ? '编辑问答' : '新增问答', onClose, busy: false, testId: 'question-dialog', formProps: { onSubmit: save },
        footer: h(React.Fragment, null, button('取消', onClose), h('button', { type: 'submit', className: 'qs-button primary', disabled: loading }, '确定')) },
      notice(error), field('问题', 'question', 3, 2000), field('答案', 'answer', 5, 10000),
      h('label', { className: 'qs-field' }, h('span', null, '数据源'), h('select', { 'aria-label': '编辑数据源', value: draft.sourceId || '', onChange: (event) => { change({ sourceId: event.target.value || null, tableIds: [] }); setSearch(''); } },
        h('option', { value: '' }, '未关联'), sources.map((source) => h('option', { key: source.id, value: source.id }, source.name)))),
      h('fieldset', { className: 'qs-table-picker', disabled: !draft.sourceId || loading || !!error }, h('legend', null, '涉及表'),
        h('input', { type: 'search', 'aria-label': '搜索涉及表', placeholder: loading ? '正在加载…' : '搜索并选择表', value: search, onChange: (event) => setSearch(event.target.value) }),
        h('div', { className: 'qs-table-options' }, tables.filter((table) => matches(search, table.name, table.schema)).map((table) => h('label', { key: table.tableId },
          check(`选择表 ${table.name}`, draft.tableIds.includes(table.tableId), (checked) => change({ tableIds: [...withChecked(new Set(draft.tableIds), [table.tableId], checked)] })), table.name)),
        !loading && !tables.length && h('span', { className: 'qs-muted' }, draft.sourceId ? '暂无可选表' : '未关联'))));
    }
    function DeleteDialog({ items, onClose, onRemoved }) {
      return h(Dialog, { title: items.length > 1 ? '批量删除问答' : '删除问答', onClose, busy: false, testId: 'delete-dialog', footer: h(React.Fragment, null,
        button('取消', onClose), button('删除', () => onRemoved(items.map(({ id }) => id)), { className: 'qs-button danger' })) },
      h('p', null, `确定删除 ${items.length} 条问答？${items.length > 1 ? '包含当前筛选隐藏的已选项。' : ''}`), h('ul', { className: 'qs-delete-list' }, items.map((item) => h('li', { key: item.id }, item.question))));
    }
    function PromptDialog({ onClose }) {
      const [settings, setSettings] = useState(null), [draft, setDraft] = useState('');
      const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState(null);
      const request = useRef(null);
      useEffect(() => {
        const controller = new AbortController(); request.current = controller;
        api('prompt-settings', undefined, controller.signal).then((value) => {
          if (!controller.signal.aborted) { setSettings(value); setDraft(value.prompt); }
        }).catch((cause) => { if (!controller.signal.aborted) setError(cause); })
          .finally(() => { if (!controller.signal.aborted) { request.current = null; setLoading(false); } });
        return () => request.current?.abort();
      }, []);
      const save = async (event) => {
        event.preventDefault();
        if (request.current) return;
        if (!draft.trim()) { setError('请填写泛化提示词。'); return; }
        const controller = new AbortController(); request.current = controller; setBusy(true); setError(null);
        try { await api('prompt-settings', { prompt: draft }, controller.signal); if (!controller.signal.aborted) onClose(); }
        catch (cause) { if (!controller.signal.aborted) setError(cause); }
        finally { if (!controller.signal.aborted) { request.current = null; setBusy(false); } }
      };
      return h(Dialog, { title: '泛化提示词', onClose, busy, testId: 'prompt-dialog', formProps: { onSubmit: (event) => void save(event) },
        footer: h(React.Fragment, null, button('恢复默认', () => setDraft(settings.defaultPrompt), { disabled: !settings || busy }),
          button('取消', onClose, { disabled: busy }), h('button', { type: 'submit', className: 'qs-button primary', disabled: loading || !settings || busy }, busy ? '正在保存…' : '保存')) },
      notice(error), loading ? h('p', { role: 'status' }, '正在加载…') : settings && h(React.Fragment, null,
        h('label', { className: 'qs-field' }, h('span', null, '提示词'), h('textarea', { 'aria-label': '提示词', value: draft, rows: 12, maxLength: 20000, disabled: busy, onChange: (event) => setDraft(event.target.value) })),
        h('details', { className: 'qs-protocol' }, h('summary', null, '工具调用说明'), h('p', null, settings.protocol))));
    }
    function TaskStatus({ task, onCancel, onOpenSession, busy, onView, onRetry, onDiscard, resultCount, hasFailures, dirty }) {
      const [now, setNow] = useState(Date.now);
      useEffect(() => {
        if (!active(task)) return;
        setNow(Date.now());
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
      }, [task.taskId, task.status]);
      const labels = { queued: '等待处理', running: task.kind === 'answer' ? '正在查询答案' : '正在处理', cancelling: '正在取消', succeeded: '处理完成', failed: task.kind === 'answer' ? '查询任务失败' : '任务失败', cancelled: '已取消' };
      const phases = { reading: task.kind === 'answer' ? '正在准备查询' : '正在读取结构', planning: task.kind === 'answer' ? '正在准备查询' : '正在生成候选问题', answering: '正在查询答案', done: '查询完成' };
      const progress = task.progress;
      const elapsed = Math.max(0, Math.floor(((active(task) ? now : Date.parse(task.finishedAt)) - Date.parse(task.startedAt)) / 1000));
      const measured = ['answering', 'done'].includes(progress?.phase) && progress.total > 0;
      const completed = Math.min(progress?.completed || 0, progress?.total || 0);
      const terminal = !active(task);
      const summary = terminal && progress ? ` · 成功 ${progress.success} · 失败 ${progress.failed}` : '';
      return h('section', { className: 'qs-status', 'data-testid': 'task-status' },
        h('div', { className: 'qs-status-main' }, h('span', { role: 'status' }, `${task.status === 'running' ? phases[progress?.phase] || labels.running : labels[task.status] || task.status}${measured ? ` · ${completed}/${progress.total}` : ''}${summary}${Number.isFinite(elapsed) ? ` · ${elapsed} 秒` : ''}`),
          measured && h('progress', { value: completed, max: progress.total, 'aria-label': '任务进度' }), notice(task.error || task.result?.reason)),
        h('div', { className: 'qs-actions' },
          terminal && resultCount > 0 && button('查看结果', onView, { disabled: busy }),
          terminal && (hasFailures || task.status === 'failed' || task.status === 'cancelled') && button(task.status === 'cancelled' ? '继续未完成项' : '重试失败', onRetry, { disabled: busy || dirty, title: dirty ? '请先保存未保存的修改' : '' }),
          terminal && button('丢弃', onDiscard, { disabled: busy }),
          active(task) && button(task.status === 'cancelling' ? '正在取消…' : '取消操作', onCancel, { disabled: busy || task.status === 'cancelling' }),
          onOpenSession && [...new Set([task.sessionId, ...(task.sessions || [])].filter(Boolean))].map((id, index) => button(index ? `查看对话 ${index + 1}` : '查看对话', () => onOpenSession(id), { key: id }))));
    }
    function ResultDialog({ items, chosen, onChoose, onClose, onSave, disabled, canSave, error, kind, schemas, loadSchema }) {
      const valid = items.filter(savable);
      return h(Dialog, { title: kind === 'answer' ? '查询结果' : '泛化结果', onClose, busy: disabled, wide: true, testId: 'result-dialog',
        footer: h(React.Fragment, null, button('关闭', onClose, { disabled }), button('应用所选结果', onSave, { className: 'qs-button primary', disabled: disabled || !canSave || !valid.some(({ key }) => chosen.has(key)) })) },
      notice(error), h(DataTable, { results: true, testId: 'combined-results', labels: [
        h(SelectAll, { label: '全选结果', rows: valid.map((item) => ({ id: item.key })), chosen, disabled, onChange: (value) => onChoose(valid.map(({ key }) => key), value) }), '问题', '答案', '关联表'],
      rows: items.map((item) => h('tr', { key: item.key },
        cell(check(`选择结果 ${item.question}`, chosen.has(item.key), (value) => onChoose([item.key], value), { disabled: disabled || !savable(item) })),
        cell(h('div', null, h('div', { className: 'qs-text' }, item.question), kind !== 'answer' && h('span', { className: 'qs-tag' }, item.kind === 'updates' ? '补答' : '泛化'))),
        cell(h('div', { className: `qs-text${item.error ? ' qs-error' : ''}` }, item.error ? errorText(item.error) : item.answer || '—')),
        cell(h(TableLinks, { tableIds: item.tableIds, sourceId: item.sourceId, tables: schemas[item.sourceId], loadSchema })))) }));
    }
    function QuestionSetPage({ openSession }) {
      const [items, setItems] = useState([]), [sources, setSources] = useState([]), [schemas, setSchemas] = useState({});
      const [sourceId, setSourceId] = useState(''), [originFilter, setOriginFilter] = useState('all'), [onlySelected, setOnlySelected] = useState(false);
      const [page, setPage] = useState(1), [chosen, setChosen] = useState(() => new Set());
      const [loading, setLoading] = useState(true), [loaded, setLoaded] = useState(false), [busy, setBusy] = useState(''), [error, setError] = useState(null), [success, setSuccess] = useState('');
      const [baseline, setBaseline] = useState('[]'), [editing, setEditing] = useState(null), [editorDirty, setEditorDirty] = useState(false), [deleting, setDeleting] = useState(null);
      const [task, setTask] = useState(null), [monitor, setMonitor] = useState(0), [restoring, setRestoring] = useState(true), [dialog, setDialog] = useState(null);
      const [updateIds, setUpdateIds] = useState(() => new Set()), [candidateIds, setCandidateIds] = useState(() => new Set());
      const alive = useRef(true), action = useRef(null), taskRef = useRef(null), revision = useRef(0), proof = useRef(null), requestVersion = useRef(0);
      const seen = useRef({ taskId: null, updates: new Set(), candidates: new Set() });
      const schemaCache = useRef(new Map()), schemaRequests = useRef(new Map());
      const loadSchema = (id) => {
        if (schemaCache.current.has(id)) return Promise.resolve(schemaCache.current.get(id));
        if (schemaRequests.current.has(id)) return schemaRequests.current.get(id).promise;
        const controller = new AbortController();
        const promise = api(`schema?sourceId=${encodeURIComponent(id)}`, undefined, controller.signal).then((value) => {
          if (!controller.signal.aborted && alive.current) {
            schemaCache.current.set(id, value.tables);
            setSchemas((current) => ({ ...current, [id]: value.tables }));
          }
          return value.tables;
        }).finally(() => { schemaRequests.current.delete(id); });
        schemaRequests.current.set(id, { controller, promise });
        return promise;
      };
      useEffect(() => () => { for (const request of schemaRequests.current.values()) request.controller.abort(); }, []);
      const dirty = snapshot(items) !== baseline;
      const unsaved = useRef(false); unsaved.current = dirty || editorDirty || busy === 'save';
      useEffect(() => {
        const beforeUnload = (event) => { if (unsaved.current) { event.preventDefault(); event.returnValue = ''; } };
        const leave = (event) => {
          const link = event.target.closest?.('a[href]');
          if (unsaved.current && link && link.target !== '_blank' && !link.hasAttribute('download') && link.href !== window.location?.href && !window.confirm('有未保存的修改，确定离开吗？')) { event.preventDefault(); event.stopImmediatePropagation(); }
        };
        window.addEventListener('beforeunload', beforeUnload);
        document.addEventListener('click', leave, true);
        return () => { window.removeEventListener('beforeunload', beforeUnload); document.removeEventListener('click', leave, true); };
      }, []);
      const acceptTask = (value) => {
        const next = value?.resultState && value.resultState !== 'ready' ? null : value;
        taskRef.current = next; setTask(next);
        const fresh = next?.taskId !== seen.current.taskId;
        if (fresh) seen.current = { taskId: next?.taskId, updates: new Set(), candidates: new Set() };
        for (const [kind, setter] of [['updates', setUpdateIds], ['candidates', setCandidateIds]]) {
          const valid = (next?.result?.[kind] || []).filter(savable), known = seen.current[kind];
          const additions = valid.filter(({ id }) => !known.has(id)).map(({ id }) => id);
          valid.forEach(({ id }) => known.add(id));
          setter((current) => withChecked(fresh ? new Set() : current, additions, true));
        }
      };
      const acceptSaved = (value) => {
        revision.current = value.revision; proof.current = null;
        const next = persisted(value.questions); setItems(next); setBaseline(snapshot(next)); setLoaded(true);
        const ids = new Set(next.map(({ id }) => id)); setChosen((current) => new Set([...current].filter((id) => ids.has(id))));
      };
      useEffect(() => {
        alive.current = true; const controller = new AbortController();
        const questionsRequest = api('questions', undefined, controller.signal).then((value) => {
          if (!controller.signal.aborted) acceptSaved(value);
        });
        const sourcesRequest = api('sources', undefined, controller.signal).then((catalog) => {
          if (!controller.signal.aborted) setSources(catalog.items);
        });
        Promise.allSettled([questionsRequest, sourcesRequest]).then((results) => {
          if (controller.signal.aborted) return;
          const failures = results.filter((result) => result.status === 'rejected');
          if (failures.length) setError(failures.map((result) => errorText(result.reason)).join('；'));
          setLoading(false);
        });
        return () => { alive.current = false; controller.abort(); action.current?.abort(); };
      }, []);
      useEffect(() => {
        const controller = new AbortController(); let timer;
        const poll = async () => {
          if (action.current) { timer = window.setTimeout(poll, 1000); return; }
          const version = requestVersion.current;
          try {
            const value = await api(taskRef.current ? `ai-tasks?taskId=${encodeURIComponent(taskRef.current.taskId)}` : 'ai-tasks?latest=true', undefined, controller.signal);
            if (controller.signal.aborted) return;
            if (version !== requestVersion.current) { timer = window.setTimeout(poll, 1000); return; }
            acceptTask(value.task); setRestoring(false);
            if (active(value.task)) timer = window.setTimeout(poll, 1000);
          } catch (cause) { if (!controller.signal.aborted) { setRestoring(false); setError(cause); } }
        };
        void poll(); return () => { controller.abort(); window.clearTimeout(timer); };
      }, [monitor]);
      const perform = async (name, operation, input, onSuccess) => {
        if (action.current) return;
        const controller = new AbortController(); action.current = controller; requestVersion.current++; setBusy(name); setError(null); setSuccess('');
        try {
          const value = await api(operation, input, controller.signal);
          if (!controller.signal.aborted && alive.current) await onSuccess(value);
        } catch (cause) {
          if (!controller.signal.aborted && alive.current) {
            setError(cause);
            if ((name === 'start' || name === 'retry') && !cause.status) { taskRef.current = null; setMonitor((value) => value + 1); }
          }
        } finally { action.current = null; if (!controller.signal.aborted && alive.current) setBusy(''); }
      };
      const selected = items.filter(({ id }) => chosen.has(id));
      const filtered = items.filter((item) => (originFilter === 'all' || item.origin === originFilter) && (!sourceId || item.sourceId === sourceId) && (!onlySelected || chosen.has(item.id)));
      const lastPage = Math.max(1, Math.ceil(filtered.length / pageSize)), currentPage = Math.min(page, lastPage);
      const pageItems = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);
      const visibleSourceIds = [...new Set(pageItems.filter((item) => item.sourceId && item.tableIds.length).map((item) => item.sourceId))].sort().join('\n');
      useEffect(() => {
        let current = true;
        for (const id of visibleSourceIds.split('\n').filter(Boolean)) {
          loadSchema(id).catch((cause) => { if (current && alive.current) setError(cause); });
        }
        return () => { current = false; };
      }, [visibleSourceIds]);
      const locked = !!busy || loading || !loaded || restoring || active(task);
      const updates = task?.result?.updates || [], candidates = task?.result?.candidates || [];
      const results = [...updates.map((item) => ({ ...item, kind: 'updates', key: `updates:${item.id}` })), ...candidates.map((item) => ({ ...item, kind: 'candidates', key: `candidates:${item.id}` }))];
      const resultChosen = new Set([...updateIds].map((id) => `updates:${id}`).concat([...candidateIds].map((id) => `candidates:${id}`)));
      const chooseResults = (keys, value) => {
        setUpdateIds((current) => withChecked(current, keys.filter((key) => key.startsWith('updates:')).map((key) => key.slice(8)), value));
        setCandidateIds((current) => withChecked(current, keys.filter((key) => key.startsWith('candidates:')).map((key) => key.slice(11)), value));
      };
      const aiReason = (questions) => dirty ? '请先保存未保存的修改' : locked ? '请等待当前操作完成' : task ? '请先处理当前任务结果' : !questions.length ? '请先勾选问题' : questions.some((item) => !item.sourceId) ? '请先编辑问题并关联数据源' : questions.some((item) => !sources.some((source) => source.id === item.sourceId && source.queryable)) ? '所选问题的数据源暂不可查询' : '';
      const start = (kind = 'generalize', questions = selected) => {
        if (aiReason(questions)) return;
        void perform('start', 'ai-tasks', { kind, revision: revision.current, questionIds: questions.map(({ id }) => id) }, (value) => { acceptTask(value.task); setMonitor((value) => value + 1); });
      };
      const retry = () => { if (dirty) return; void perform('retry', 'ai-tasks/retry', { taskId: task.taskId }, (value) => { acceptTask(value.task); setMonitor((value) => value + 1); }); };
      const applyResults = () => {
        if (dirty || task.status !== 'succeeded') return;
        void perform('results-apply', 'results-apply', { taskId: task.taskId,
          candidateIds: candidates.filter((item) => savable(item) && candidateIds.has(item.id)).map(({ id }) => id),
          updateIds: updates.filter((item) => savable(item) && updateIds.has(item.id)).map(({ id }) => id) }, (value) => {
          revision.current = value.revision; proof.current = value.proofId; setItems(persisted(value.questions)); setDialog(null); acceptTask(null); setSuccess('结果已应用，请保存');
        });
      };
      const discard = () => void perform('discard', 'results-discard', { taskId: task.taskId }, () => { setDialog(null); acceptTask(null); });
      const save = () => {
        if (locked || !dirty) return;
        void perform('save', 'save', { revision: revision.current, questions: persisted(items), ...(proof.current ? { proofId: proof.current } : {}) }, (value) => { acceptSaved(value); setSuccess('已保存'); });
      };
      const closeEditor = () => { if (!editorDirty || window.confirm('有未保存的编辑，确定关闭吗？')) { setEditing(null); setEditorDirty(false); } };
      const upsert = (item) => {
        if (items.some((other) => other.id !== item.id && normalize(other.question) === normalize(item.question))) return '该问题已存在';
        const existing = items.find((other) => other.id === item.id);
        setItems((current) => existing ? current.map((other) => other.id === item.id ? { ...item, origin: existing.origin } : other) : [{ ...item, origin: 'user' }, ...current]);
        if (!existing) setChosen((current) => withChecked(current, [item.id], true));
        setEditing(null); setEditorDirty(false); setSuccess(''); return '';
      };
      const sourceName = (id) => sources.find((source) => source.id === id)?.name || (id ? '数据源不可用' : '未关联');
      const rows = pageItems.map((item) => {
        const queryLabel = (item.queried ?? Boolean(item.answer?.trim() && item.tableIds.length)) ? '重新查询' : '查询', reason = aiReason([item]);
        return h('tr', { key: item.id },
          cell(check(`选择问题 ${item.question}`, chosen.has(item.id), (value) => setChosen((current) => withChecked(current, [item.id], value)), { disabled: locked })),
          cell(h('div', { className: 'qs-text qs-answer-preview' }, item.question)), cell(h('div', { className: 'qs-text qs-answer-preview' }, item.answer || '未填写')),
          cell(origin(item)), cell(sourceName(item.sourceId)), cell(h(TableLinks, { tableIds: item.tableIds, sourceId: item.sourceId, tables: schemas[item.sourceId], loadSchema })),
          cell(h('div', { className: 'qs-row-actions' }, button('编辑', () => { setEditing({ question: item }); setEditorDirty(false); }, { disabled: locked, 'aria-label': `编辑 ${item.question}` }),
            button(queryLabel, () => start('answer', [item]), { disabled: !!reason, title: reason, 'aria-label': `${queryLabel} ${item.question}` }),
            button('删除', () => setDeleting([item]), { disabled: locked, 'aria-label': `删除 ${item.question}`, className: 'qs-button danger' }))));
      });
      return h('div', { className: 'dsh-qs', 'data-testid': 'question-set-page' }, h('style', null, css),
        h('div', { className: 'qs-content' }, h('div', { className: 'qs-wrap' },
        h('div', { className: 'qs-source-row' }, h('select', { 'aria-label': '按数据源筛选', value: sourceId, disabled: !!busy || loading, onChange: (event) => { setSourceId(event.target.value); setPage(1); } },
          h('option', { value: '' }, '全部数据源'), sources.map((source) => h('option', { key: source.id, value: source.id }, source.name)))),
        h('div', { className: 'qs-toolbar' },
          h('div', { className: 'qs-filters' }, h('div', { className: 'qs-origin-filter', role: 'group', 'aria-label': '问题来源' },
            [['all', '全部'], ['user', '用户'], ['ai', 'AI']].map(([value, label]) => button(label, () => { setOriginFilter(value); setPage(1); }, { key: value, disabled: !!busy || loading, 'aria-pressed': originFilter === value }))),
            h('label', { className: 'qs-selected-filter' }, check('只看已选', onlySelected, (value) => { setOnlySelected(value); setPage(1); }, { disabled: !!busy || loading }), '只看已选')),
          h('div', { className: 'qs-actions qs-toolbar-actions' },
            button('泛化提示词', () => setDialog('prompt'), { disabled: locked }), button('AI 泛化', () => start(), { disabled: !!aiReason(selected), title: aiReason(selected) }),
            button(busy === 'save' ? '保存中…' : '保存', save, { disabled: locked || !dirty, title: dirty ? '有未保存修改' : '' }),
            button('新增问答', () => { setEditing({ question: null }); setEditorDirty(false); }, { disabled: locked, className: 'qs-button primary' }))),
        error && h('div', { className: 'qs-notice', role: 'alert' }, errorText(error), button('重新加载', () => { if (!dirty || window.confirm('重新加载会丢弃当前未保存修改，确定继续吗？')) void perform('reload', 'questions', undefined, (value) => { acceptSaved(value); setMonitor((current) => current + 1); }); }, { disabled: !!busy || loading })),
        success && h('p', { role: 'status', className: 'qs-muted' }, success),
        task && h(TaskStatus, { task, busy: !!busy, onOpenSession: openSession, resultCount: results.length, hasFailures: results.some((item) => item.error),
          onView: () => setDialog('results'), onRetry: retry, onDiscard: discard, dirty,
          onCancel: () => void perform('cancel', 'ai-tasks/cancel', { taskId: task.taskId }, (value) => { acceptTask(value.task); setMonitor((current) => current + 1); }) }),
        h('div', { className: 'qs-row qs-selection' }, h('span', { className: 'qs-muted' }, `已选 ${selected.length} / ${items.length} 个问题${dirty ? ' · 未保存' : ''}`),
          h('div', { className: 'qs-actions' }, button('批量重新查询', () => start('answer'), { disabled: !!aiReason(selected), title: aiReason(selected) }),
            button('批量删除', () => setDeleting(selected), { disabled: locked || !selected.length, className: 'qs-button danger' }))),
        loading ? h('p', { role: 'status' }, '正在加载…') : h(DataTable, { testId: 'questions-table', labels: [
          h(SelectAll, { label: '勾选全部筛选结果', rows: filtered, chosen, disabled: locked, onChange: (value) => setChosen((current) => withChecked(current, filtered.map(({ id }) => id), value)) }),
          '问题', '答案', '来源', '数据源', '涉及表', '操作'], rows }),
        h('nav', { className: 'qs-pagination', 'aria-label': '问答分页' }, h('span', { className: 'qs-muted' }, `筛选结果 ${filtered.length} 条 · 每页 10 条`),
          h('div', { className: 'qs-actions' }, button('上一页', () => setPage(currentPage - 1), { disabled: !!busy || currentPage === 1 }), h('span', null, `${currentPage} / ${lastPage}`), button('下一页', () => setPage(currentPage + 1), { disabled: !!busy || currentPage === lastPage }))),
        dialog === 'prompt' && h(PromptDialog, { onClose: () => setDialog(null) }),
        dialog === 'results' && task && h(ResultDialog, { kind: task.kind, items: results, chosen: resultChosen, onChoose: chooseResults, onClose: () => setDialog(null), onSave: applyResults, disabled: !!busy, canSave: !dirty && task.status === 'succeeded', error, schemas, loadSchema }),
        editing && h(QuestionDialog, { question: editing.question, sources, onClose: closeEditor, onSaved: upsert, onDirty: setEditorDirty, loadSchema }),
        deleting && h(DeleteDialog, { items: deleting, onClose: () => setDeleting(null), onRemoved: (ids) => { setItems((current) => current.filter((item) => !ids.includes(item.id))); setChosen((current) => withChecked(current, ids, false)); setDeleting(null); setSuccess(''); } }))));
    }

    function apply(ctx) {
      const openSession = (id) => ctx.get?.('uiWorkspace')?.openSession?.(id);
      const Page = () => h(QuestionSetPage, { openSession });
      const QuestionIcon = () => h('svg', { width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.65, 'aria-hidden': true },
        h('path', { d: 'M5 3h14v18H5zM8 7h8M8 11h8M8 15h5' }));
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'question-set' }, Page));
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'question-set', order: 5.5, label: '数据集' }, QuestionIcon));
    }
    return { name: 'question-set', inject: ['slots', 'layout'], apply };
  },
});
