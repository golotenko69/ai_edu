// Урок задаёт контекст чата. Работа остаётся в папке студента.
const lessonModes = {explain:'Объяснение', hints:'Подсказки', agent:'Агент'};
function lessonOptions(value, groupMode) {
  const options = {group:'Как у группы · ' + lessonModes[groupMode], ...lessonModes};
  return Object.entries(options).map(([k,v]) =>
    '<option value="' + k + '"' + (k === value ? ' selected' : '') + '>' + v + '</option>').join('');
}

function courseLessons() {
  const view = V();
  view.innerHTML = '<div class="view-head"><h1>Курсы и уроки</h1><div class="spacer"></div>' +
    '<button class="primary" id="createCourse">' + icon('plus') + 'Новый курс</button></div>';
  $('#createCourse').onclick = () => courseForm(null);
  if (!OV.courses.length) view.append(h('<p>Создайте курс и выберите группу, чтобы добавить первый урок.</p>'));
  for (const c of OV.courses) {
    const card = h(`<section class="card section">
      <div class="row wrap"><div class="grow"><span class="eyebrow">${esc(c.group_name || 'Без группы')}</span>
      <h2>${esc(c.title)}</h2></div>
      <button class="sm" data-edit>Настройки курса</button>
      <button class="sm primary" data-new>${icon('plus')}Урок</button></div>
      <p class="muted">${esc(c.description)}</p></section>`);
    $('[data-edit]',card).onclick = () => courseForm(c.id);
    $('[data-new]',card).onclick = () => lessonForm(c);
    for (const l of c.lessons) {
      const row = h(`<div class="lesson-row row wrap"><strong class="grow">${esc(l.title)}</strong>
        <span class="badge">${l.inherit_mode ? 'От группы · ' : ''}${esc(lessonModes[l.effective_mode])}</span>
        <button class="sm">Изменить</button><a class="btn sm" href="#activity/${l.id}">Активность ${icon('arrow')}</a></div>`);
      $('button',row).onclick = () => lessonForm(c,l);
      card.append(row);
    }
    if (!c.lessons.length) card.append(h('<p class="muted small">Добавьте урок. Студенты группы увидят его в меню агента.</p>'));
    view.append(card);
  }
}

function lessonForm(course, lesson = {}) {
  const m = modal(`<span class="eyebrow">${esc(course.title)}</span><h2>${lesson.id ? 'Изменить урок' : 'Новый урок'}</h2>
    <div class="col">
      <label class="field"><span>Тема</span><input id="subject" maxlength="150" value="${esc(lesson.title)}" placeholder="Например, прототип приложения"></label>
      <label class="field"><span>Что нужно сделать</span><textarea rows="6" maxlength="10000" id="instructions"
        placeholder="Цель урока, материалы и ожидаемый результат. Этот текст увидят студент и агент.">${esc(lesson.instructions)}</textarea></label>
      <label class="field"><span>Режим на этом уроке</span><select id="lessonMode">${lessonOptions(lesson.inherit_mode ? 'group' : lesson.mode || 'group', course.group_mode)}</select></label>
      <div class="small muted" id="modeNote"></div></div>
    <div class="actions"><button data-close>Отмена</button><button class="primary" data-save>Сохранить</button></div>`);
  const select = $('#lessonMode');
  select.onchange = () => {
    const inherit = select.value === 'group';
    const mode = inherit ? course.group_mode : select.value;
    const help = {
      agent: 'Показывает полный код. Студент подтверждает запись в подключённую папку.',
      explain: 'Объясняет ошибки без готового решения и записи файлов.',
      hints: 'Помогает по шагам без готового решения и записи файлов.',
    };
    $('#modeNote').textContent = (inherit
      ? 'Режим меняется вместе с настройками в разделе «Права агента». '
      : 'Этот выбор имеет приоритет над настройками группы. ') + help[mode];
  };
  select.onchange();
  $('[data-save]',m.el).onclick = async () => {
    try {
      await api(lesson.id ? 'PUT' : 'POST','/api/teacher/lessons' + (lesson.id ? '/' + lesson.id : ''),
        {course_id:course.id, title:$('#subject').value, instructions:$('#instructions').value, mode:select.value});
      m.close(); route();
    } catch (e) { toast(e.message,'bad'); }
  };
}

async function classActivity(id) {
  const lessons = OV.courses.flatMap(c => c.lessons.map(l => ({...l,course:c})));
  const lesson = lessons.find(l => l.id === +id) || lessons[0];
  V().innerHTML = '<div class="view-head"><h1>Активность</h1></div>';
  if (!lesson) { V().append(h('<p>Создайте урок в разделе «Курсы и уроки».</p>')); return; }
  const bar = h('<div class="row wrap section"><select class="grow" aria-label="Урок"></select><button>Настроить урок</button></div>');
  const sel = $('select',bar);
  for (const l of lessons) sel.add(new Option(l.course.title + ' · ' + l.title,l.id,false,l.id === lesson.id));
  sel.onchange = () => location.hash = '#activity/' + sel.value;
  $('button',bar).onclick = () => lessonForm(lesson.course, lesson);
  const box = h(`<section class="activity">
    <div class="row wrap activity-counts" aria-live="polite"></div>
    <div class="activity-grid">
      <div class="roster">
        <input type="search" placeholder="Найти студента" aria-label="Найти студента">
        <div class="row wrap filters"><button class="sm" aria-pressed="true">Все</button>
          <button class="sm" aria-pressed="false">Ждут помощи</button></div>
        <div class="people"></div>
      </div>
      <div class="conversation">
        <div class="person"></div>
        <div class="transcript" aria-label="Диалог урока"></div>
        <form class="response hidden">
          <label class="field"><span>Комментарий к уроку</span>
            <textarea rows="3" maxlength="3000" required placeholder="Подскажите следующий шаг…"></textarea>
          </label>
          <div class="row wrap"><span class="grow small muted" role="status"></span>
            <button type="submit" class="primary">Ответить ${icon('send')}</button></div>
        </form>
      </div>
    </div></section>`);
  V().append(bar,box);
  const people = $('.people',box), person = $('.person',box), transcript = $('.transcript',box);
  const form = $('.response',box), reply = $('textarea',form), info = $('[role=status]',form);
  const search = $('input',box), filters = $$('.filters button',box);
  const drafts = new Map(), pending = new Set();
  let selected, waitingOnly = false, rows = [], now = 0, refreshId = 0, readId = 0;
  let lastChat = '', rosterHtml = '';
  const online = r => now - r.seen < 30;
  const current = () => rows.find(r => r.student_id === selected);
  const status = r => !r.id ? 'Не приступил' : online(r) ? 'На уроке' : ago(r.updated_at);

  function list() {
    const query = search.value.trim().toLowerCase();
    const filtered = rows.filter(r => (!waitingOnly || r.help_requested) && r.name.toLowerCase().includes(query));
    const html = filtered.map(r => `<button data-person="${r.student_id}" aria-pressed="${r.student_id === selected}">
      <span>${esc(r.name)}</span><small class="${r.help_requested ? 'status-wait' : online(r) ? 'status-ok' : 'muted'}">
      ${r.help_requested ? 'Ждёт помощи' : esc(status(r))}</small></button>`).join('') ||
      '<p class="small muted">Нет подходящих студентов</p>';
    if (html !== rosterHtml) {
      const focused = document.activeElement?.dataset.person;
      people.innerHTML = rosterHtml = html;
      if (focused) $('[data-person="' + focused + '"]',people)?.focus({preventScroll:true});
    }
  }

  async function showChat(reset) {
    const r = current(), token = ++readId;
    if (reset) {
      lastChat = '';
      transcript.textContent = r?.id ? 'Загрузка диалога…' : r ? 'Студент ещё не открыл этот урок.' : 'В группе пока нет студентов.';
      reply.value = drafts.get(r?.id) ?? r?.feedback ?? '';
    }
    form.classList.toggle('hidden', !r?.id);
    person.innerHTML = r ? `<div class="row wrap"><h3 class="grow">${esc(r.name)}</h3>
      ${r.help_requested ? '<span class="status-wait small">Ждёт помощи</span>' : ''}
      ${r.id ? '<a class="small" href="/agent#chat/' + r.id + '">Открыть диалог →</a>' : ''}</div>
      <div class="small muted">${esc(status(r))}${r.id ? ' · Запросов ' + r.requests + ' · Действий с файлами ' + r.actions : ''}</div>` : '';
    if (!r?.id) return;
    if (!drafts.has(r.id) && reply.value !== (r.feedback || '')) reply.value = r.feedback || '';
    $('button',form).disabled = pending.has(r.id);
    info.textContent = pending.has(r.id) ? 'Отправляем…' : r.feedback ?
      'Новый ответ заменит предыдущий комментарий' : 'Комментарий увидит только этот студент';
    try {
      const data = await api('GET','/api/ws/projects/' + r.id);
      if (!box.isConnected || token !== readId) return;
      const events = data.chat.filter(e => ['chat_agent','chat_user','tool','agent_error'].includes(e.type));
      const key = JSON.stringify(events);
      if (key === lastChat) return;
      const bottom = !lastChat || transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 38;
      lastChat = key;
      transcript.innerHTML = events.map(e => {
        if (e.type === 'tool' || e.type === 'agent_error') return '<p class="muted small">' + esc(e.summary || e.error) + '</p>';
        return e.type === 'chat_user' ? '<article class="student-msg">' + esc(e.text) + '</article>' :
          '<article><div class="eyebrow">G-Mentor</div>' + renderMd(e.text) + '</article>';
      }).join('') || '<p class="muted">В диалоге пока нет сообщений.</p>';
      if (bottom) transcript.scrollTop = transcript.scrollHeight;
    } catch (e) {
      if (token === readId) { lastChat = ''; transcript.textContent = e.message; }
    }
  }

  people.onclick = e => {
    const b = e.target.closest('[data-person]');
    if (!b || selected === +b.dataset.person) return;
    selected = +b.dataset.person;
    list();
    showChat(true);
  };
  search.oninput = list;
  filters.forEach((b,i) => b.onclick = () => {
    waitingOnly = !!i;
    filters.forEach(f => f.setAttribute('aria-pressed',String(f === b)));
    list();
    if (waitingOnly && !current()?.help_requested) $('[data-person]',people)?.click();
  });
  reply.oninput = () => drafts.set(current().id,reply.value);
  form.onsubmit = async e => {
    e.preventDefault();
    const r = current(), text = reply.value;
    if (!r?.id || pending.has(r.id)) return;
    if (!text.trim()) { reply.focus(); return; }
    pending.add(r.id);
    $('button',form).disabled = true;
    info.textContent = 'Отправляем…';
    try {
      await api('POST','/api/mentor/chats/' + r.id + '/feedback',{text});
      if (drafts.get(r.id) === text) drafts.delete(r.id);
      if (box.isConnected) {
        r.feedback = text.trim();
        if (current()?.id === r.id) info.textContent = 'Комментарий отправлен';
        toast('Ответ отправлен · ' + r.name);
      }
    } catch (err) { toast(err.message,'bad'); }
    finally {
      pending.delete(r.id);
      if (box.isConnected) {
        if (current()?.id === r.id) $('button',form).disabled = false;
        refresh().catch(err => toast(err.message,'bad'));
      }
    }
  };

  async function refresh() {
    const token = ++refreshId;
    const data = await api('GET','/api/teacher/lessons/' + lesson.id + '/activity');
    if (!box.isConnected || token !== refreshId) return;
    const prev = current(), firstStart = !rows.some(r => r.id) && data.rows.some(r => r.id);
    rows = data.rows;
    now = data.now;
    if (!current() || firstStart) {
      selected = rows[0]?.student_id;
    }
    const waiting = rows.filter(r => r.help_requested).length;
    $('.activity-counts',box).innerHTML = `<span>${esc(lesson.course.group_name)} · На уроке ${rows.filter(online).length} из ${rows.length}</span>
      <span class="${waiting ? 'status-wait' : 'muted'}">Ждут помощи · ${waiting}</span>
      <span class="muted small">Не приступили · ${rows.filter(r => !r.id).length}</span>
      <span class="muted small">Обновлено ${fmtTime(now)}</span>`;
    list();
    await showChat(!prev || prev.student_id !== selected || prev.id !== current()?.id);
  }
  await refresh();
  if (box.isConnected) liveTimer = setInterval(() => {
    if (!document.hidden) refresh().catch(e => toast(e.message,'bad'));
  }, 6000);
}
