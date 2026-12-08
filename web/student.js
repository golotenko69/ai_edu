// Рабочее место студента: диалог, результат задания и история работы.
let ME = null;
let S = null;            // { session, task, languages }
let STATE = null;        // последнее состояние с сервера
let editor = null, monacoRef = null, agentDecor = null;
let dirty = false, saving = null, pollTimer = null, saveTimer = null;
let lastCopy = { text: '', source: '' };
let pendingPasteSource = null;
let checkModal = null, checkModalId = null;
let controlEntered = false, lastBlurLog = 0;
let routeVersion = 0, asking = false;
let answerLines = [], previousAnswer = '';
let copiedReply = '';
let taskFiles = [];

function taskFormat(task = S?.task) { return task?.format || 'code'; }
function isCode() { return taskFormat() === 'code'; }
function hasFiles() { return ['project', 'document', 'presentation'].includes(taskFormat()); }
function formatTitle(task) {
  return taskFormat(task) === 'code' ? (LANG_TITLES[task.language] || 'Программа') : TASK_FORMAT_TITLES[task.format];
}
function markDirty() { dirty = true; setSaveState('изменено'); }

function selectPane(pane) {
  $('#workView').dataset.pane = pane;
  if (taskFormat() === 'discussion') $('#showResult').textContent = pane === 'result' ? 'Свернуть ответ' : 'Мой ответ';
  $$('[data-pane]', $('.work-tabs')).forEach(btn => {
    btn.classList.toggle('active', btn.dataset.pane === pane);
    btn.setAttribute('aria-pressed', btn.dataset.pane === pane);
  });
  if (pane === 'result' && isCode()) editor?.layout();
}
$$('[data-pane]', $('.work-tabs')).forEach(btn => btn.onclick = () => selectPane(btn.dataset.pane));
$('#showResult').onclick = () => selectPane($('#workView').dataset.pane === 'result' ? 'agent' : 'result');


// ------------------------------------------------------------------ старт
(async function init() {
  try {
    ME = (await api('GET', '/api/me')).user;
  } catch (e) { location.href = '/'; return; }
  if (ME.role !== 'student') { location.href = '/teacher'; return; }
  $('#userName').textContent = ME.name + (ME.group ? ' · ' + ME.group : '');
  $('#toList').onclick = e => { e.preventDefault(); location.hash = ''; };
  $('#toHome').onclick = e => { e.preventDefault(); location.hash = ''; };
  window.addEventListener('hashchange', route);
  route();
})();

async function route() {
  const version = ++routeVersion;
  stopTimers();
  if (S && !(await flushDraft())) {
    if (version === routeVersion) {
      history.replaceState(null, '', '#task/' + S.task.id);
      startTimers();
      toast('Не удалось сохранить работу. Попробуйте ещё раз.', 'bad');
    }
    return;
  }
  if (version !== routeVersion) return;
  S = null;
  STATE = null;
  const m = location.hash.match(/^#task\/(\d+)/);
  if (m) openTask(+m[1], version); else showList(version);
}

// ------------------------------------------------------------------ список заданий
async function showList(version) {
  $('#workView').classList.add('hidden');
  $('#listView').classList.remove('hidden');
  $('#crumbTask').textContent = '';
  $('#modeBadge').classList.add('hidden');
  $('#controlOverlay').classList.add('hidden');
  const box = $('#courses');
  box.innerHTML = LOADING('Загрузка заданий');
  let courses;
  try { ({ courses } = await api('GET', '/api/student/tasks')); }
  catch (e) { if (version === routeVersion) box.textContent = e.message; return; }
  if (version !== routeVersion) return;
  if (!courses.length) { box.innerHTML = '<div class="empty">Для вашей группы пока нет курсов.</div>'; return; }
  box.innerHTML = '';
  for (const c of courses) {
    const done = c.tasks.filter(t => t.submission).length;
    const head = stagger(h(`<div class="course-head">
      <div class="t"><span class="eyebrow">Курс · ${esc(ME.group || '')}</span><h1>${esc(c.title)}</h1></div>
      <div class="meta"><span class="course-progress">Сдано ${done} из ${c.tasks.length}</span> ${esc(c.description || '')}</div></div>`));
    const list = h('<div class="task-list"></div>');
    c.tasks.forEach(t => {
      const sub = t.submission;
      let status = t.started ? '<span class="badge warn">в работе</span>' : '<span class="badge">не начато</span>';
      if (sub) status = `<span class="badge ${sub.passed === sub.total ? 'ok' : 'warn'}">сдано${taskFormat(t) === 'code' && sub.total ? ' · ' + sub.passed + '/' + sub.total : ''}</span>`
        + (sub.grade ? `<span class="badge bad">оценка ${esc(sub.grade)}</span>` : '');
      if (sub?.comment) status += `<div class="small">От преподавателя · ${esc(sub.comment)}</div>`;
      const kind = t.kind === 'control' ? `<span class="badge bad">контрольная${t.control_active ? ' · идёт' : ''}</span>` : '';
      const row = h(`<a class="task-row" href="#task/${t.id}">
        <div><div class="title">${esc(t.title)}</div><div class="sub"><span class="badge">${esc(formatTitle(t))}</span>${kind}</div></div>
        <div class="mode"><span class="label muted">агент</span><div>${esc(MODE_TITLES[t.mode])}</div></div>
        <div class="status">${status}</div>
        <span class="go">${icon('arrow')}</span></a>`);
      list.appendChild(row);
    });
    stagger(list);
    box.appendChild(head);
    box.appendChild(list);
  }
}

// ------------------------------------------------------------------ рабочее место
async function openTask(taskId, version) {
  $('#listView').classList.add('hidden');
  $('#workView').classList.remove('hidden');
  let data;
  try {
    data = await api('POST', `/api/student/tasks/${taskId}/session`, { workplace: navigator.platform || '' });
  } catch (e) {
    if (version === routeVersion) { toast(e.message, 'bad'); location.hash = ''; }
    return;
  }
  if (version !== routeVersion) return;
  S = data;
  asking = false;
  copiedReply = '';
  taskFiles = [];
  $('#askBtn').disabled = true;
  $('#btnRun').disabled = $('#btnTest').disabled = false;
  $('#agentMx').classList.add('idle');
  $('#askInput').value = '';
  $('#workView').dataset.format = taskFormat();
  selectPane('agent');
  const code = isCode();
  $('#codeWork').classList.toggle('hidden', !code);
  $('#examples').classList.toggle('hidden', !code);
  $('#textWork').classList.toggle('hidden', code);
  $('#fileSection').classList.toggle('hidden', !hasFiles());
  $('#fileList').replaceChildren();
  $('#projectRun').classList.add('hidden');
  $('#projectOutput').textContent = '';
  $('#projectInput').value = '';
  $('#resultTitle').textContent = code ? 'Редактор' : (taskFormat() === 'discussion' ? 'Мой ответ' : 'Моя работа');
  $('#resultTab').textContent = $('#showResult').textContent = $('#resultTitle').textContent;
  $('#answerLabel').textContent = ({project: 'Комментарий к проекту (по желанию)', presentation: 'Содержание слайдов', document: 'Текст документа'})[taskFormat()] || 'Итоговый ответ';
  const extension = { document: 'docx', presentation: 'pptx' }[taskFormat()];
  $('#exportWork').classList.toggle('hidden', !extension);
  $('#exportWork').textContent = extension ? 'Скачать .' + extension : 'Скачать проект (.zip)';
  $('#answer').placeholder = taskFormat() === 'presentation' ? 'Начните каждый слайд со строки «# Заголовок». Ниже запишите тезисы.' : '';
  $('#modeInfo').textContent = '';
  $('#pendingBanner').classList.add('hidden');
  controlEntered = false;
  const t = S.task;
  $('#crumbTask').textContent = t.title;
  $('#taskTitle').textContent = t.title;
  $('#taskMeta').textContent = formatTitle(t) + (t.kind === 'control' ? ' · контрольная' : ' · учебное задание');
  $('#taskDesc').textContent = t.description;
  const r = t.rules;
  const rule = (k, v) => `<div class="r"><span class="label">${k}</span><span>${v}</span></div>`;
  let rules = '';
  if (code && r.forbidden.length) rules += rule('Агенту запрещено', r.forbidden.map(f => esc(f.title)).join(', '));
  if (r.hint_limit) rules += rule('Лимит обращений', r.hint_limit);
  if (code) rules += rule('Фрагменты агента', `до ${r.max_fragment_lines} строк`);
  rules += rule('Проверка понимания', { block: 'обязательная, без ответа работа блокируется', soft: 'мягкая, можно ответить позже', off: 'выключена' }[r.understanding]);
  $('#taskRules').innerHTML = `<span class="eyebrow">Правила</span><div class="rules">${rules}</div>`;
  $('#taskTests').innerHTML = t.tests_public.map((x, i) => `<div class="test-ex">
      <div><span class="label">Ввод ${i + 1}</span><pre>${esc(x.input)}</pre></div>
      <div><span class="label">Вывод</span><pre>${esc(x.expected)}</pre></div></div>`).join('')
    + (t.tests_hidden ? `<span class="label muted">+ скрытых тестов: ${t.tests_hidden}</span>` : '')
    + (!S.languages[t.language]?.available ? `<div class="badge bad" style="white-space:normal">${esc(S.languages[t.language]?.info || '')}</div>` : '');
  stagger($('#taskPane'));
  $('#stdin').value = t.tests_public[0]?.input || '';

  // чат
  $('#chat').innerHTML = '';
  if (!S.messages.length) {
    const starter = { discussion: 'Какие позиции стоит рассмотреть?', project: 'Как разбить проект на этапы?',
      document: 'Как выстроить структуру документа?', presentation: 'Какую главную мысль вынести на слайды?',
      code: 'Как подступиться к задаче?' }[taskFormat()];
    const button = h(`<button class="starter hidden">${esc(starter)}</button>`);
    button.onclick = () => { $('#askInput').value = starter; $('#askInput').focus(); };
    $('#chat').appendChild(button);
  }
  S.messages.forEach(m => addMsg(m.role, m.text, m));
  $('#output').textContent = 'Нажмите «Запустить», чтобы выполнить программу.';
  $('#output').className = 'console muted';
  $('#testResults').innerHTML = '<span class="muted">Тесты ещё не запускались.</span>';

  if (code) {
    await ensureEditor();
    if (version !== routeVersion) return;
    monacoRef.editor.setModelLanguage(editor.getModel(), t.language === 'cpp' ? 'cpp' : 'python');
    editor.setValue(S.session.code || '');
    setAgentLines(S.session.agent_lines || []);
  } else {
    previousAnswer = $('#answer').value = S.session.code || '';
    answerLines = S.session.agent_lines || [];
  }
  dirty = false;
  setSaveState('сохранено');
  await poll();
  if (version !== routeVersion) return;
  if (hasFiles()) refreshFiles();
  startTimers();
}

function startTimers() {
  pollTimer = setInterval(poll, 3000);
  saveTimer = setInterval(() => { if (dirty) saveCode(); }, 2500);
}

function stopTimers() {
  clearInterval(pollTimer); clearInterval(saveTimer);
  pollTimer = saveTimer = null;
  if (checkModal) { checkModal.close(); checkModal = null; checkModalId = null; }
}

function ensureEditor() {
  if (editor) return Promise.resolve();
  return new Promise(resolve => {
    require.config({ paths: { vs: '/vendor/vs' } });
    require(['vs/editor/editor.main'], () => {
      monacoRef = monaco;
      defineMonoTheme(monaco);
      editor = monaco.editor.create($('#editor'), {
        value: '', language: 'python', theme: 'mono',
        fontFamily: '"JetBrains Mono", Consolas, monospace', fontLigatures: false, lineHeight: 22,
        cursorStyle: 'block', cursorBlinking: 'phase', padding: { top: 14 },
        automaticLayout: true, fontSize: 14, minimap: { enabled: false }, tabSize: 4,
        scrollBeyondLastLine: false, renderWhitespace: 'selection', glyphMargin: false,
        lineDecorationsWidth: 8,
      });
      agentDecor = editor.createDecorationsCollection([]);
      editor.onDidChangeModelContent(() => { dirty = true; setSaveState('изменено'); });
      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => runCode());
      setupClipboardTracking();
      resolve();
    });
  });
}

function setSaveState(s) { $('#saveState').textContent = s; }

function setWorkReadonly(readonly) {
  editor?.updateOptions({ readOnly: readonly });
  $('#answer').readOnly = readonly;
  $('#newFile').disabled = readonly;
  $$('#fileList [data-delete]').forEach(button => button.disabled = readonly);
  if ($('#runProject').dataset.busy !== 'yes') $('#runProject').disabled = readonly;
}

// Сохраняем происхождение неизменённых строк при редактировании текста.
$('#answer').oninput = () => {
  const next = $('#answer').value;
  const oldLines = previousAnswer.split('\n'), newLines = next.split('\n');
  let head = 0, tail = 0;
  while (head < oldLines.length && head < newLines.length && oldLines[head] === newLines[head]) head++;
  while (tail < oldLines.length - head && tail < newLines.length - head &&
         oldLines[oldLines.length - 1 - tail] === newLines[newLines.length - 1 - tail]) tail++;
  const shift = newLines.length - oldLines.length;
  answerLines = answerLines.flatMap(line => {
    if (line <= head) return [line];
    if (line > oldLines.length - tail) return [line + shift];
    return line <= newLines.length - tail ? [line] : [];
  });
  previousAnswer = next;
  markDirty();
};

async function appendAnswer(text) {
  const session = S;
  if (!session || isCode() || STATE?.readonly || !['free', 'fragments'].includes(STATE?.mode)) return;
  if (!await confirmDialog('Добавить ответ агента?', 'Ответ появится в конце вашей работы. Его происхождение будет отмечено в истории задания.', 'Добавить')) return;
  if (S !== session || !(await flushDraft()) || S !== session) return;
  const field = $('#answer');
  const prefix = field.value ? field.value + '\n\n' : '';
  const from = prefix.split('\n').length;
  const lines = text.split('\n').map((_, i) => from + i);
  const result = prefix + text;
  if (result.length >= 200000) { toast('Текст слишком длинный для итоговой работы', 'bad'); return; }
  const agentLines = answerLines.concat(lines);
  field.disabled = true;
  try {
    const r = await api('POST', `/api/sessions/${session.session.id}/insert`, {
      code: result, agent_lines: agentLines, fragment: text, from_line: from, to_line: lines[lines.length - 1],
    });
    if (S !== session) return;
    previousAnswer = field.value = result;
    answerLines = agentLines;
    setSaveState('сохранено');
    selectPane('result');
    if (r.check) openCheck(r.check);
  } catch (e) { toast(e.message, 'bad'); } finally { field.disabled = false; }
}

// Контрольная разрешает перенос текста внутри одного поля.
function protectControlPaste(field) {
  let copied = '';
  field.addEventListener('copy', () => { copied = field.value.slice(field.selectionStart, field.selectionEnd); });
  field.addEventListener('paste', e => {
    if (S?.task.kind !== 'control') return;
    const text = e.clipboardData?.getData('text') || '';
    if (copied && text === copied) return;
    e.preventDefault();
    sendEvent('paste_blocked', { chars: text.length, source: 'external' });
    toast('На контрольной вставка из внешних источников запрещена', 'bad');
  });
}
protectControlPaste($('#answer'));
document.addEventListener('copy', () => {
  const selection = document.getSelection();
  const origin = selection?.anchorNode?.parentElement;
  copiedReply = origin?.closest('#chat .msg.agent') ? selection.toString().trim() : '';
});
$('#answer').addEventListener('paste', e => {
  const text = e.clipboardData?.getData('text') || '';
  if (e.defaultPrevented || !copiedReply || text.trim() !== copiedReply) return;
  e.preventDefault();
  if (['fragments', 'free'].includes(STATE?.mode)) appendAnswer(text);
  else toast('Преподаватель разрешил использовать ответ агента только для обсуждения.', 'bad');
});

function sessionUrl(action) { return `/api/sessions/${S.session.id}/${action}`; }

async function refreshFiles() {
  const session = S;
  try {
    const { files } = await api('GET', sessionUrl('files'));
    if (S !== session) return;
    taskFiles = files;
    if (taskFormat() === 'project') $('#exportWork').classList.toggle('hidden', files.length === 0);
    const list = $('#fileList');
    list.replaceChildren();
    if (!files.length) list.textContent = 'Файлов пока нет.';
    for (const { path } of files) {
      const row = h(`<div class="file-row"><button class="ghost sm file-name"></button><button class="sm ghost" aria-label="Скачать ${esc(path)}">${icon('download')}</button><button class="sm ghost" data-delete aria-label="Удалить ${esc(path)}">${icon('trash')}</button></div>`);
      const [edit, download, remove] = $$('button', row);
      edit.textContent = path;
      edit.onclick = () => openFile(path);
      download.onclick = () => downloadFile(sessionUrl('download?path=' + encodeURIComponent(path)), path.split('/').pop()).catch(e => toast(e.message, 'bad'));
      remove.disabled = !!STATE?.readonly || !!STATE?.pending_check?.blocking;
      remove.onclick = async () => {
        if (!await confirmDialog('Удалить файл?', `Удалить <b>${esc(path)}</b> из задания?`, 'Удалить', true) || S !== session) return;
        try {
          await api('DELETE', sessionUrl('file?path=' + encodeURIComponent(path)));
          if (S === session) await refreshFiles();
        } catch (e) { toast(e.message, 'bad'); }
      };
      list.appendChild(row);
    }
    const entry = $('#entryFile'), selected = entry.value;
    const runnable = files.filter(f => /\.(py|cpp|cc|cxx)$/i.test(f.path));
    entry.replaceChildren(...runnable.map(f => new Option(f.path, f.path)));
    if (runnable.some(f => f.path === selected)) entry.value = selected;
    $('#projectRun').classList.toggle('hidden', taskFormat() !== 'project' || !runnable.length);
  } catch (e) {
    if (S === session) $('#fileList').textContent = e.message;
  }
}

async function openFile(path = '') {
  const session = S;
  try {
    const content = path ? (await api('GET', sessionUrl('file?path=' + encodeURIComponent(path)))).content : '';
    if (S !== session) return;
    const m = modal(`<h2>${path ? 'Файл задания' : 'Создать файл'}</h2><div class="col">
      <label class="field"><span>Путь в задании</span><input data-path placeholder="src/main.cpp"></label>
      <label class="field"><span>Содержимое</span><textarea rows="14" class="mono" data-content spellcheck="false"></textarea></label>
      </div><div class="actions"><button data-close>Закрыть</button><button class="primary" data-save>Сохранить</button></div>`, { wide: true });
    const name = $('[data-path]', m.el), body = $('[data-content]', m.el), save = $('[data-save]', m.el);
    name.value = path; name.readOnly = !!path;
    body.value = content;
    protectControlPaste(body);
    save.disabled = body.readOnly = !!STATE?.readonly || !!STATE?.pending_check?.blocking;
    save.onclick = async () => {
      if (S !== session || STATE?.readonly || STATE?.pending_check?.blocking) { m.close(); return; }
      const dest = name.value.trim();
      if (!dest) { name.focus(); return; }
      if (!path && taskFiles.some(f => f.path === dest)) { toast('Файл с таким именем уже есть. Откройте его в списке.', 'bad'); return; }
      save.disabled = true;
      try {
        await api('POST', sessionUrl('file'), { path: dest, content: body.value });
        m.close();
        if (S === session) await refreshFiles();
      } catch (e) { toast(e.message, 'bad'); save.disabled = false; }
    };
    (path ? body : name).focus();
  } catch (e) { toast(e.message, 'bad'); }
}

async function applyFile(eventId, path) {
  const session = S;
  const ok = await confirmDialog('Сохранить файл агента?', `Путь в задании — <b>${esc(path)}</b>. Если файл уже существует, его содержимое будет заменено.`, 'Сохранить');
  if (!ok || S !== session || STATE?.readonly || STATE?.mode !== 'free') return;
  try {
    const r = await api('POST', sessionUrl('apply-file'), { event_id: eventId, path });
    if (S !== session) return;
    await refreshFiles();
    toast('Файл сохранён');
    if (r.check) openCheck(r.check);
  } catch (e) { toast(e.message, 'bad'); }
}

$('#newFile').onclick = () => openFile();
$('#exportWork').onclick = async () => {
  const session = S;
  if (!await flushDraft() || S !== session) return;
  const ext = { project: 'zip', document: 'docx', presentation: 'pptx' }[taskFormat()];
  try { await downloadFile(sessionUrl('export'), S.task.title + '.' + ext); }
  catch (e) { toast(e.message, 'bad'); }
};
$('#runProject').onclick = async () => {
  const session = S, button = $('#runProject'), out = $('#projectOutput');
  if (taskFormat() !== 'project' || STATE?.readonly) return;
  button.dataset.busy = 'yes'; button.disabled = true;
  out.textContent = 'Выполняется…';
  try {
    const r = await api('POST', sessionUrl('run-file'), { path: $('#entryFile').value, stdin: $('#projectInput').value });
    if (S === session) out.textContent = [r.stdout, r.stderr, `Код завершения ${r.exit_code}`].filter(Boolean).join('\n');
  } catch (e) { if (S === session) out.textContent = e.message; }
  finally { delete button.dataset.busy; button.disabled = !!STATE?.readonly; }
};

// ------------------------------------------------------------------ пометка строк агента
const AGENT_DECO = () => ({
  isWholeLine: true, className: 'agent-line-bg', linesDecorationsClassName: 'agent-line-gutter',
  stickiness: monacoRef.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
  hoverMessage: { value: 'Строка написана ИИ-агентом' },
});

function getAgentLines() {
  if (!agentDecor) return [];
  const set = new Set();
  for (const r of agentDecor.getRanges()) {
    if (r.isEmpty() && editor.getModel().getLineContent(r.startLineNumber).trim() === '') continue;
    for (let l = r.startLineNumber; l <= r.endLineNumber; l++) set.add(l);
  }
  return [...set].sort((a, b) => a - b);
}

function setAgentLines(lines) {
  const model = editor.getModel();
  const max = model.getLineCount();
  const decos = [];
  const sorted = [...new Set(lines)].filter(l => l >= 1 && l <= max).sort((a, b) => a - b);
  let start = null, prev = null;
  const flush = () => { if (start !== null) decos.push({ range: new monacoRef.Range(start, 1, prev, model.getLineMaxColumn(prev)), options: AGENT_DECO() }); };
  for (const l of sorted) {
    if (start === null) { start = prev = l; continue; }
    if (l === prev + 1) { prev = l; continue; }
    flush(); start = prev = l;
  }
  flush();
  agentDecor.set(decos);
}

function addAgentRange(from, to) {
  setAgentLines([...getAgentLines(), ...Array.from({ length: to - from + 1 }, (_, i) => from + i)]);
}

// ------------------------------------------------------------------ буфер обмена: внешний код и код из чата
function setupClipboardTracking() {
  const container = $('#editor');
  document.addEventListener('copy', onCopy, true);
  document.addEventListener('cut', onCopy, true);
  function onCopy() {
    const inEditor = container.contains(document.activeElement);
    const inChat = $('#chat').contains(window.getSelection()?.anchorNode || null);
    if (inEditor) {
      const sel = editor.getSelection();
      lastCopy = { text: editor.getModel().getValueInRange(sel), source: 'editor' };
    } else if (inChat) {
      lastCopy = { text: String(window.getSelection()), source: 'agent_chat' };
    } else {
      lastCopy = { text: String(window.getSelection() || ''), source: 'page' };
    }
  }
  container.addEventListener('paste', e => {
    const text = (e.clipboardData || window.clipboardData)?.getData('text') || '';
    const norm = s => s.replace(/\r\n/g, '\n').trim();
    let source = 'external';
    if (lastCopy.text && norm(lastCopy.text) === norm(text)) source = lastCopy.source;
    const lines = text.split('\n').length;
    if (S && S.task.kind === 'control' && source !== 'editor') {
      e.preventDefault(); e.stopPropagation();
      sendEvent('paste_blocked', { lines, chars: text.length, source });
      toast('На контрольной вставка из внешних источников запрещена', 'bad');
      return;
    }
    if (source === 'agent_chat' && !['fragments', 'free'].includes(STATE?.mode)) {
      e.preventDefault(); e.stopPropagation();
      toast('В текущем режиме код агента вставлять нельзя', 'bad');
      return;
    }
    pendingPasteSource = { source, text, lines };
    sendEvent('paste', { lines, chars: text.length, external: source === 'external' || source === 'page', source });
  }, true);
  editor.onDidPaste(e => {
    const p = pendingPasteSource; pendingPasteSource = null;
    if (p && p.source === 'agent_chat') {
      // код агента, скопированный из чата вручную, — та же вставка с пометкой и проверкой
      addAgentRange(e.range.startLineNumber, e.range.endLineNumber);
      afterInsert(p.text, e.range.startLineNumber, e.range.endLineNumber);
    }
  });
}

function sendEvent(type, payload) {
  if (!S) return;
  api('POST', `/api/sessions/${S.session.id}/event`, { type, payload }).catch(() => { });
}

// ------------------------------------------------------------------ сохранение, запуск, тесты
function codePayload() {
  if (isCode()) return { code: editor.getValue(), agent_lines: getAgentLines() };
  return { code: $('#answer').value, agent_lines: answerLines };
}

async function saveCode() {
  if (saving) return saving;
  if (!S || STATE?.readonly || !dirty) return true;
  const session = S;
  const payload = codePayload();
  dirty = false;
  setSaveState('сохранение…');
  saving = api('POST', `/api/sessions/${session.session.id}/code`, payload).then(() => {
    if (!dirty && S === session) setSaveState('сохранено');
    return true;
  }).catch(e => {
    if (S === session) { dirty = true; setSaveState('не сохранено · ' + e.message); }
    return false;
  }).finally(() => { saving = null; });
  return saving;
}

async function flushDraft() {
  if (saving && !(await saving)) return false;
  while (S && dirty && !STATE?.readonly) {
    if (!(await saveCode())) return false;
  }
  return true;
}

function showTab(name) {
  $$('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  $$('.tab-body').forEach(b => b.classList.toggle('hidden', b.dataset.body !== name));
}
$$('.tab').forEach(b => b.onclick = () => showTab(b.dataset.tab));

async function runCode() {
  if (!S || !isCode() || STATE?.readonly) return;
  const session = S;
  const btn = $('#btnRun'); btn.dataset.busy = 'yes'; btn.disabled = true;
  showTab('out');
  const out = $('#output');
  out.className = 'console muted'; out.innerHTML = 'Выполняется<span class="caret"></span>';
  $('#runProgress').classList.remove('hidden');
  try {
    if (!(await flushDraft()) || S !== session) return;
    const r = await api('POST', `/api/sessions/${S.session.id}/run`, { ...codePayload(), stdin: $('#stdin').value });
    if (S !== session) return;
    out.className = 'console';
    out.innerHTML = (r.stdout ? esc(r.stdout) : '') + (r.stderr ? `<span class="err">${esc(r.stderr)}</span>` : '')
      + `\n<span class="${r.exit_code === 0 ? 'ok' : 'err'}">— завершено с кодом ${r.exit_code} за ${r.time} с</span>`;
    if (!r.stdout && !r.stderr && r.exit_code === 0) out.innerHTML = '<span class="muted">(программа ничего не вывела)</span>\n' + out.innerHTML;
  } catch (e) {
    out.className = 'console'; out.innerHTML = `<span class="err">${esc(e.message)}</span>`;
  } finally { delete btn.dataset.busy; btn.disabled = !!STATE?.readonly; $('#runProgress').classList.add('hidden'); }
}

function renderCases(res, box) {
  const pct = res.total ? Math.round(res.passed / res.total * 100) : 0;
  box.innerHTML = `<div class="row" style="margin-bottom:12px;align-items:baseline;gap:14px"><span class="num" style="font-size:38px">${res.passed}<span class="num dim">/${res.total}</span></span><span class="label muted">тестов пройдено</span></div>
    <div class="meter" style="margin-bottom:14px"><i style="width:${pct}%"></i></div>` + res.cases.map((c, i) => `
    <div class="tcase ${c.ok ? 'ok' : 'bad'} rv" style="--i:${Math.min(i, 6)}">
      <div class="row"><span class="label">${c.ok ? 'пройден' : 'не пройден'} · тест ${c.n}</span>${c.hidden ? '<span class="badge">скрытый</span>' : ''}
        ${c.timeout ? '<span class="badge bad">тайм-аут</span>' : ''}<span class="spacer"></span><span class="label muted">${c.time ?? ''} с</span></div>
      ${c.input !== undefined ? `<div class="grid3">
        <div><span class="label muted">Ввод</span><pre>${esc(c.input)}</pre></div>
        <div><span class="label muted">Ожидалось</span><pre>${esc(c.expected)}</pre></div>
        <div><span class="label muted">Получено</span><pre>${esc(c.actual)}</pre></div></div>` : ''}
      ${c.stderr ? `<pre>${esc(c.stderr)}</pre>` : ''}
    </div>`).join('');
}

async function runTests() {
  if (!S || !isCode() || STATE?.readonly) return;
  const session = S;
  const btn = $('#btnTest'); btn.dataset.busy = 'yes'; btn.disabled = true;
  showTab('tests');
  $('#testResults').innerHTML = `<div class="row">${aiMx(4)}<span class="label muted">Тесты выполняются</span></div>`;
  $('#runProgress').classList.remove('hidden');
  try {
    if (!(await flushDraft()) || S !== session) return;
    const res = await api('POST', `/api/sessions/${S.session.id}/test`, codePayload());
    if (S !== session) return;
    renderCases(res, $('#testResults'));
  } catch (e) {
    $('#testResults').innerHTML = `<span class="err">${esc(e.message)}</span>`;
  } finally { delete btn.dataset.busy; btn.disabled = !!STATE?.readonly; $('#runProgress').classList.add('hidden'); }
}

async function submitWork() {
  if (!S) return;
  const session = S;
  const control = S.task.kind === 'control';
  const ok = await confirmDialog('Сдать работу?',
    (isCode() ? 'Код пройдёт проверку на тестах задания.' : (hasFiles() ? 'Преподаватель получит вашу работу вместе с файлами задания.' : 'Преподаватель получит ваш итоговый ответ.'))
    + ' Преподаватель также увидит диалог с агентом.'
    + (control ? '<br><br><b>После сдачи контрольной изменить работу будет нельзя.</b>' : '<br><br>После сдачи можно продолжить работу и сдать снова.'),
    'Сдать');
  if (!ok || S !== session || !(await flushDraft()) || S !== session) return;
  try {
    const res = await api('POST', `/api/sessions/${S.session.id}/submit`, codePayload());
    if (S !== session) return;
    if (control) { await poll(); return; }
    const m = modal(`<span class="eyebrow">Сдача принята</span><h2>Работа сдана</h2>
      <p class="muted">Оценку выставит преподаватель.</p>
      ${res.forbidden?.length ? `<p class="badge warn" style="white-space:normal">В коде есть конструкции, запрещённые в задании: ${esc([...new Set(res.forbidden.map(f => f.title))].join(', '))}</p>` : ''}
      <div id="subCases" style="max-height:340px;overflow:auto"></div>
      <div class="actions"><button data-close>Продолжить работу</button><button class="primary" data-list>К списку заданий</button></div>`, { wide: true });
    if (isCode()) renderCases(res, $('#subCases', m.el));
    $('[data-list]', m.el).onclick = () => { m.close(); location.hash = ''; };
    poll();
  } catch (e) { toast(e.message, 'bad'); }
}

$('#btnRun').onclick = runCode;
$('#btnTest').onclick = runTests;
$('#btnSubmit').onclick = submitWork;

// ------------------------------------------------------------------ чат с агентом
function addSystemMsg(text) {
  const el = h(`<div class="msg system">${esc(text)}</div>`);
  $('#chat').appendChild(el); scrollChat();
}

function addMsg(role, text, opts = {}) {
  let el;
  if (role === 'user') {
    el = h(`<div class="msg user">${esc(text)}</div>`);
  } else {
    // Показать предложенные файлы как листинги с именем, сохранив экранирование Markdown.
    const display = text.replace(/^`{3}file:([^\r\n]+)\r?$/gm, (_, path) => path.trim() + '\n\n' + '`'.repeat(3));
    const html = renderMd(display);
    let note = '';
    if (opts.blocked) note = '<div class="note badge bad">ответ заблокирован проверкой правил</div>';
    else if (opts.rewritten) note = '<div class="note badge warn">ответ переписан проверкой правил</div>';
    el = h(`<div class="msg agent md"><div class="who label">${aiMx(3, true)}агент</div>${html}${note}</div>`);
    if (!opts.blocked && isCode()) {
      $$('.codeblock', el).forEach(block => {
        const button = h(`<button class="sm insert hidden">${icon('insert')}Вставить в редактор</button>`);
        button.onclick = () => confirmInsert($('code', block).textContent);
        block.appendChild(button);
      });
    } else if (!opts.blocked) {
      const button = h('<button class="sm insert hidden">Добавить в мою работу</button>');
      button.onclick = () => appendAnswer(text);
      el.appendChild(button);
      for (const path of opts.files || []) {
        const apply = h(`<button class="sm apply-file hidden">Сохранить ${esc(path)}</button>`);
        apply.onclick = () => applyFile(opts.event_id, path);
        el.appendChild(apply);
      }
    }

  }
  $('#chat').appendChild(el); refreshInsertButtons(); scrollChat();
  return el;
}
function scrollChat() { const c = $('#chat'); c.scrollTop = c.scrollHeight; }

function refreshInsertButtons() {
  const can = !STATE?.readonly && ['fragments', 'free'].includes(STATE?.mode);
  $$('#chat .msg.agent').forEach(m => {
    if (m.querySelector('.note.bad')) return;
    $$('.apply-file', m).forEach(b => b.classList.toggle('hidden', !can || STATE.mode !== 'free' || S.task.kind === 'control'));
    $$('.insert', m).forEach(b => b.classList.toggle('hidden', !can));
  });
}

async function ask(kind = 'ask') {
  if (!S || !STATE || asking || STATE.readonly || STATE.mode === 'silent') return;
  const session = S;
  const input = $('#askInput');
  const text = input.value.trim();
  if (kind === 'ask' && !text) return;
  if (STATE?.pending_check?.blocking) { openCheck(STATE.pending_check); return; }
  asking = true;
  $('#chat .starter')?.remove();
  input.value = '';
  addMsg('user', kind === 'explain_error' ? (text || 'Объясни ошибку последнего запуска') : text);
  const typing = h(`<div class="thinking fade">${aiMx(5)}<span class="label">агент думает<span class="caret"></span></span></div>`);
  $('#chat').appendChild(typing); scrollChat();
  $('#askBtn').disabled = true;
  $('#agentMx').classList.remove('idle');
  try {
    if (!(await flushDraft()) || S !== session) throw new Error('Вопрос не отправлен');
    const r = await api('POST', `/api/sessions/${S.session.id}/agent`, { message: text, kind, ...codePayload() });
    typing.remove();
    if (S !== session) return;
    addMsg('agent', r.text, r);
    if (r.bypass) addSystemMsg('Попытка обойти правила записана в журнал сессии.');
    poll();
  } catch (e) {
    typing.remove();
    if (S === session) addSystemMsg(e.message);
  } finally {
    if (S === session) {
      asking = false;
      $('#askBtn').disabled = !!STATE?.readonly || STATE?.mode === 'silent';
      $('#agentMx').classList.add('idle');
    }
  }
}

$('#askForm').addEventListener('submit', e => { e.preventDefault(); ask('ask'); });
$('#askInput').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask('ask'); }
});
$('#btnExplainErr').onclick = () => ask('explain_error');

// ------------------------------------------------------------------ вставка кода агента
async function confirmInsert(code) {
  if (!['fragments', 'free'].includes(STATE?.mode)) { toast('В текущем режиме вставка кода агента недоступна', 'bad'); return; }
  if (STATE?.readonly) return;
  const und = S.task.rules.understanding;
  const ok = await confirmDialog('Вставить код агента?',
    `<pre>${esc(code)}</pre><p class="muted small">Фрагмент будет вставлен в позицию курсора, а его строки помечены как написанные агентом.`
    + (und !== 'off' ? ' После вставки агент задаст вопрос по этому коду' + (und === 'block' ? ' — без ответа работу продолжить нельзя.' : '.') : '') + '</p>',
    'Вставить');
  if (!ok) { sendEvent('agent_reject', { lines: code.split('\n').length }); return; }
  const model = editor.getModel();
  const pos = editor.getPosition() || { lineNumber: model.getLineCount(), column: 1 };
  const line = pos.lineNumber;
  const content = model.getLineContent(line);
  const n = code.split('\n').length;
  let from, edit;
  if (content.trim() === '') {
    const indent = content;
    const text = code.split('\n').map(l => (l ? indent + l : l)).join('\n');
    edit = { range: new monacoRef.Range(line, 1, line, model.getLineMaxColumn(line)), text };
    from = line;
  } else {
    const indent = (content.match(/^\s*/) || [''])[0];
    const text = '\n' + code.split('\n').map(l => (l ? indent + l : l)).join('\n');
    edit = { range: new monacoRef.Range(line, model.getLineMaxColumn(line), line, model.getLineMaxColumn(line)), text };
    from = line + 1;
  }
  editor.executeEdits('agent', [edit]);
  editor.pushUndoStop();
  addAgentRange(from, from + n - 1);
  editor.revealLineInCenter(from);
  afterInsert(code, from, from + n - 1);
}

async function afterInsert(fragment, from, to) {
  dirty = false;
  try {
    const r = await api('POST', `/api/sessions/${S.session.id}/insert`, { fragment, from_line: from, to_line: to, ...codePayload() });
    setSaveState('сохранено');
    if (r.check) openCheck(r.check);
  } catch (e) { toast(e.message, 'bad'); }
}

// ------------------------------------------------------------------ проверка понимания
function openCheck(check) {
  if (checkModal && checkModalId === check.id) return;
  if (checkModal) checkModal.close();
  checkModalId = check.id;
  if (check.blocking) setWorkReadonly(true);
  const from = check.source === 'teacher' ? 'Вопрос от преподавателя' : 'Проверка понимания';
  checkModal = modal(`
    <div class="row">${aiMx(5, true)}<span class="label muted">${from}</span></div>
    <p class="muted small">${check.blocking ? 'Чтобы продолжить работу, ответьте на вопрос своими словами.' : 'Ответьте своими словами — ответ увидит преподаватель.'}</p>
    ${check.fragment ? `<pre style="max-height:180px">${esc(check.fragment)}</pre>` : ''}
    <div class="check-q md">${inlineMd(check.question)}</div>
    <textarea id="checkAnswer" rows="4" placeholder="Мой ответ…"></textarea>
    <div id="checkResult"></div>
    <div class="actions">
      ${check.blocking ? '' : '<button data-later>Ответить позже</button>'}
      <button class="primary" id="checkSend">Ответить</button>
    </div>`, { closable: false });
  const el = checkModal.el;
  setTimeout(() => $('#checkAnswer', el)?.focus(), 50);
  const later = $('[data-later]', el);
  if (later) later.onclick = () => { checkModal.close(); checkModal = null; checkModalId = null; renderPending(); };
  $('#checkSend', el).onclick = async () => {
    const answer = $('#checkAnswer', el).value.trim();
    if (!answer) { toast('Напишите ответ'); return; }
    const btn = $('#checkSend', el); btn.disabled = true; btn.innerHTML = `${aiMx(3)} Оценка`;
    try {
      const g = await api('POST', `/api/checks/${check.id}/answer`, { answer });
      $('#checkAnswer', el).disabled = true;
      $('#checkResult', el).innerHTML = `<div class="check-result ${g.passed ? 'ok' : 'bad'}">
        <div class="row" style="margin-bottom:6px"><span class="label">${g.passed ? 'засчитано' : 'не засчитано'}</span><span class="spacer"></span><span class="num" style="font-size:28px;color:inherit">${Math.round(g.score * 100)}%</span></div>${esc(g.feedback)}
        ${g.passed ? '' : '<div class="small muted" style="margin-top:6px">Результат увидит преподаватель. Разберитесь с этим фрагментом — можно спросить агента.</div>'}</div>`;
      btn.remove();
      if (later) later.remove();
      const cont = h('<button class="primary">Продолжить</button>');
      $('.actions', el).appendChild(cont);
      cont.onclick = () => {
        checkModal.close(); checkModal = null; checkModalId = null;
        if (!STATE?.readonly) setWorkReadonly(false);
        poll();
      };
      addSystemMsg(`Проверка понимания: ${g.passed ? 'засчитано' : 'не засчитано'}`);
    } catch (e) {
      toast(e.message, 'bad'); btn.disabled = false; btn.textContent = 'Ответить';
    }
  };
}

function renderPending() {
  const pc = STATE?.pending_check;
  const b = $('#pendingBanner');
  if (pc && !checkModal) {
    b.innerHTML = `${aiMx(4)}<span>Вас ждёт вопрос по работе</span><span class="spacer"></span><button class="sm primary">Ответить</button>`;
    $('button', b).onclick = () => openCheck(pc);
    b.classList.remove('hidden');
  } else b.classList.add('hidden');
}

// ------------------------------------------------------------------ опрос состояния (живое управление с пары)
async function poll() {
  if (!S) return;
  const session = S;
  let st;
  try { st = await api('GET', `/api/sessions/${S.session.id}/state`); } catch (e) { return; }
  if (S !== session) return;
  const prevMode = STATE?.mode;
  STATE = st;
  // режим агента
  $('#modeBadge').textContent = st.mode_title;
  $('#modeBadge').classList.remove('hidden');
  const src = { student: 'изменён лично для вас', live: 'переключён преподавателем на паре', task: 'режим задания' }[st.mode_source];
  if (prevMode !== st.mode || !$('#modeInfo').innerHTML) {
    $('#modeInfo').innerHTML = `<div><b>${esc(st.mode_title)}</b>${esc(MODE_HELP[st.mode])}<span class="label">${src}</span></div>`;
  }
  if (prevMode && prevMode !== st.mode) {
    const mi = $('#modeInfo'); mi.classList.remove('changed'); void mi.offsetWidth; mi.classList.add('changed');
    addSystemMsg(`Режим агента изменён: ${MODE_TITLES[st.mode]}`);
    toast(`Режим агента: ${MODE_TITLES[st.mode]}`);
  }
  refreshInsertButtons();
  $('#hintCounter').textContent = st.hint_limit ? `обращений: ${st.hints_used}/${st.hint_limit}` : `обращений: ${st.hints_used}`;
  $('#hintCounter').className = 'badge' + (st.hint_limit && st.hints_used >= st.hint_limit ? ' bad' : '');
  const silent = st.mode === 'silent';
  $('#chat .starter')?.classList.toggle('hidden', silent || st.readonly);
  $('#askInput').placeholder = silent ? 'Агент в режиме «Молчание»' : 'Вопрос агенту. Enter — отправить, Shift+Enter — новая строка';
  // проверка понимания
  if (st.pending_check) {
    if (st.pending_check.blocking && checkModalId !== st.pending_check.id) openCheck(st.pending_check);
  }
  renderPending();
  // только чтение
  const ro = st.readonly;
  setWorkReadonly(ro || !!st.pending_check?.blocking);
  $('#askInput').disabled = ro || silent;
  $('#askBtn').disabled = ro || silent || asking;
  $('#btnExplainErr').disabled = ro || silent || asking;
  for (const btn of [$('#btnRun'), $('#btnTest')]) btn.disabled = ro || btn.dataset.busy === 'yes';
  $('#btnSubmit').disabled = ro || (S.task.kind === 'control' && st.status !== 'active');
  updateControl(st);
}

// ------------------------------------------------------------------ контрольный режим (киоск в браузере)
function updateControl(st) {
  const ov = $('#controlOverlay');
  if (S.task.kind !== 'control') { ov.classList.add('hidden'); return; }
  if (st.status === 'closed' || st.status === 'submitted') {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => { });
    const sub = st.submission;
    ov.innerHTML = `<div class="box"><span class="eyebrow">Контрольная работа</span><h1>Работа сдана</h1>
      <p>${sub && isCode() ? `Тесты: ${sub.passed} из ${sub.total}. ` : ''}Результат объявит преподаватель.</p>
      <button class="primary" id="ovList">К списку заданий ${icon('arrow')}</button></div>`;
    $('#ovList').onclick = () => location.hash = '';
    ov.classList.remove('hidden'); return;
  }
  if (!st.control_active) {
    ov.innerHTML = `<div class="box"><span class="eyebrow">Контрольная работа · ${esc(S.task.title)}</span><h1>Ожидание старта<span class="caret"></span></h1>
      <p>Дождитесь, когда преподаватель запустит контрольную. Страница обновится сама.</p>
      <div class="progress"></div>
      <button id="ovList">${icon('back')} К списку заданий</button></div>`;
    $('#ovList').onclick = () => location.hash = '';
    ov.classList.remove('hidden'); controlEntered = false; return;
  }
  if (!document.fullscreenElement) {
    ov.innerHTML = controlEntered
      ? `<div class="box"><span class="eyebrow">Нарушение записано в журнал</span><h1>Вы вышли из полноэкранного режима</h1>
         <p>Вернитесь, чтобы продолжить работу.</p>
         <button class="primary" id="ovFs">Вернуться к контрольной ${icon('arrow')}</button></div>`
      : `<div class="box"><span class="eyebrow">Контрольная работа · агент: ${esc(st.mode_title)}</span><h1>${esc(S.task.title)}</h1>
         <p>Работа идёт в полноэкранном режиме. Выход из него, переключение на другие окна и вставка внешнего текста записываются и видны преподавателю.</p>
         <button class="primary" id="ovFs">Начать ${icon('arrow')}</button></div>`;
    $('#ovFs').onclick = async () => {
      try { await document.documentElement.requestFullscreen(); } catch (e) { toast('Браузер не разрешил полноэкранный режим', 'bad'); }
    };
    ov.classList.remove('hidden');
  } else ov.classList.add('hidden');
}

document.addEventListener('fullscreenchange', () => {
  if (!S || S.task.kind !== 'control') return;
  if (document.fullscreenElement) {
    controlEntered = true; sendEvent('fullscreen_enter', {});
  } else if (controlEntered && STATE?.control_active && STATE?.status === 'active') {
    sendEvent('fullscreen_exit', {});
  }
  if (STATE) updateControl(STATE);
});
window.addEventListener('blur', () => {
  if (!S || S.task.kind !== 'control' || !STATE?.control_active || STATE?.status !== 'active') return;
  if (Date.now() - lastBlurLog < 2000) return;
  lastBlurLog = Date.now();
  sendEvent('focus_lost', {});
});
window.addEventListener('beforeunload', () => {
  if (S && dirty) navigator.sendBeacon && saveCode();
});
