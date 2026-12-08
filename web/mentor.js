// Один и тот же чат для личного проекта и занятия.
let me, home, chat, lesson, mode, folder, active, pulse, generation = 0, sending = false;
const folders = new Map();
const modesHelp = {
  agent: 'Полный код в чате. Для записи файлов откройте папку.',
  explain: 'Агент объясняет и разбирает файлы без изменений.',
  hints: 'Агент подсказывает следующий шаг без изменения файлов.',
};
const visible = (id, yes) => $(id).classList.toggle('hidden', !yes);
const fail = e => toast(e.message, 'bad');
const endpoint = () => '/api/ws/projects/' + chat.id;
const stateUrl = () => '/api/mentor/chats/' + chat.id + '/state';

function sidebar() {
  if (!home) return;
  const box = $('#lessons');
  const query = $('#search').value.trim().toLowerCase();
  const lessons = home.lessons.filter(l => (l.course + ' ' + l.title).toLowerCase().includes(query));
  const history = home.chats.filter(c => !c.lesson_id && c.title.toLowerCase().includes(query));
  visible('#noMatches', query && !lessons.length && !history.length);
  box.innerHTML = lessons.length ? '<span class="eyebrow">Мои уроки</span>' : '';
  let last;
  for (const l of lessons) {
    if (last !== l.course_id) box.append(h('<div class="course small muted">' + esc(l.course) + '</div>'));
    last = l.course_id;
    const prev = home.chats.find(c => c.lesson_id === l.id);
    const a = h('<a></a>');
    a.href = prev ? '#chat/' + prev.id : '#lesson/' + l.id;
    a.textContent = l.title;
    a.title = l.title;
    a.classList.toggle('current', lesson?.id === l.id);
    box.append(a);
  }
  $('#history').innerHTML = history.length ? '<span class="eyebrow">Личные чаты</span>' : '';
  for (const c of history) {
    const a = h('<a class="recent"></a>');
    a.href = '#chat/' + c.id;
    a.textContent = c.title;
    a.title = c.title;
    a.classList.toggle('current', chat?.id === c.id);
    $('#history').append(a);
  }
}

function updateMode(next) {
  mode = next;
  $('#mode').innerHTML = '<span class="badge">' + esc(home.modes[mode]) + '</span>';
  if (me.role !== 'student' && !chat?.readonly) {
    const sel = h('<select aria-label="Режим помощи"></select>');
    for (const [k,v] of Object.entries(home.modes)) sel.add(new Option(v, k, false, k === mode));
    sel.disabled = !!active || sending;
    sel.onchange = async () => {
      try {
        if (chat) await api('PUT', endpoint(), {mode: sel.value});
        updateMode(sel.value);
      } catch (e) { fail(e); updateMode(mode); }
    };
    $('#mode').replaceChildren(sel);
  }
  showRules();
  if (folder && !$('#filePane').classList.contains('hidden')) filePermission(folder);
}

function showRules() {
  $('#rules').textContent = mode === 'agent' && folder
    ? 'Полный код и правки в папке. Каждую запись вы подтверждаете.' : modesHelp[mode];
}

function displayFolder() {
  showRules();
  $('#folder').innerHTML = icon('folder') + '<span>' + esc(folder ? folder.name : 'Открыть папку') + '</span>';
  visible('#detach', !!folder);
  visible('#files', !!folder);
  $('#notice').open = !!folder;
  $('#notice summary').textContent = folder ? 'Какие данные передаются?' : 'Доступ к файлам';
  visible('#filePane', false);
  $('#fileList').replaceChildren();
}

function setFolder(value) {
  folder = value;
  if (chat) folders.set(chat.id, folder);
  displayFolder();
}

$('#folder').onclick = async () => {
  if (!window.showDirectoryPicker || !window.isSecureContext) {
    return toast('Откройте приложение в Chrome или Edge через localhost либо HTTPS. Обычный HTTP в сети не даёт доступ к папке.', 'bad');
  }
  try {
    const g = generation;
    const dir = await window.showDirectoryPicker({mode: 'read'});
    if (g === generation && !active && !sending) setFolder(localFolder(dir));
  } catch (e) { if (e.name !== 'AbortError') fail(e); }
};
$('#detach').onclick = () => setFolder(null);

function welcome(on) {
  visible('#welcome', on);
  const target = on ? $('#startCompose') : $('main');
  if ($('#bottom').parentNode !== target) target.append($('#bottom'));
  $('#scroll').classList.toggle('start', on);
}

function showFeedback(text) {
  const box = $('#feedback');
  if (text && text !== $('div',box).textContent) box.open = true;
  $('div',box).textContent = text || '';
  visible('#feedback', !!text);
}

async function filePermission(current) {
  const write = await current.canWrite().catch(() => false);
  if (current !== folder) return;
  $('#permission').textContent = current.name + ' · ' + (mode !== 'agent' ? 'Только чтение' :
    write ? 'Каждую правку нужно подтвердить' : 'Для записи потребуется разрешение браузера');
}

async function showFiles() {
  const current = folder;
  if (!current) return;
  visible('#filePane', true);
  filePermission(current);
  const list = $('#fileList');
  list.textContent = 'Читаем папку…';
  try {
    const paths = await current.files();
    if (folder !== current) return;
    list.textContent = paths.length ? '' : 'Нет доступных файлов';
    for (const path of paths.slice(0,500).sort()) {
      const button = h('<button class="ghost sm">' + icon('doc') + '<span></span></button>');
      $('span',button).textContent = path;
      button.onclick = async () => {
        try {
          const text = await current.preview(path);
          if (current !== folder) return;
          const m = modal('<div class="review"><span class="eyebrow">Локальный просмотр</span><h2></h2><pre></pre></div>' +
            '<div class="actions"><button data-close>Закрыть</button></div>', {wide:true});
          $('h2',m.el).textContent = path;
          $('pre',m.el).textContent = text;
          $('button',m.el).focus();
        } catch (e) { fail(e); }
      };
      list.append(button);
    }
    if (paths.length > 500) list.append('Показаны первые 500 файлов');
  } catch (e) { if (current === folder) list.textContent = e.message; }
}
$('#files').onclick = () => $('#filePane').classList.contains('hidden') ? showFiles() : visible('#filePane', false);
$('#reloadFiles').onclick = showFiles;
$('#closeFiles').onclick = () => visible('#filePane', false);

function message(type, text, replyMode) {
  welcome(false);
  const node = document.createElement('article');
  if (type === 'chat_agent') {
    const label = home.modes[replyMode];
    node.innerHTML = '<div class="byline">' + aiMx(3,true) + 'G-Mentor' +
      (label ? '<span class="small muted">· ' + esc(label) + '</span>' : '') + '</div>' + renderMd(text);
  }
  else if (type === 'step') {
    let group = $('#messages').lastElementChild;
    if (group?.tagName !== 'DETAILS') {
      group = h('<details class="operations"><summary></summary></details>');
      $('#messages').append(group);
    }
    node.textContent = text;
    group.append(node);
    $('summary',group).textContent = 'Действия с файлами · ' + (group.childElementCount - 1);
  } else {
    node.className = type === 'chat_user' ? 'mine' : 'status-error';
    node.textContent = text;
  }
  if (type !== 'step') $('#messages').append(node);
  $('#scroll').scrollTop = $('#scroll').scrollHeight;
}

function status(data) {
  if (mode !== data.mode) updateMode(data.mode);
  showFeedback(data.feedback);
  visible('#waiting', data.help);
  $('#help').textContent = data.help ? 'Отменить просьбу' : 'Позвать преподавателя';
  $('#help').dataset.on = data.help ? '1' : '';
}

async function heartbeat(change = {}) {
  if (!chat || !lesson || chat.readonly) return;
  const id = chat.id;
  const data = await api('POST', stateUrl(), change);
  if (id === chat?.id) status(data);
}
$('#help').onclick = () => heartbeat({help: !$('#help').dataset.on}).catch(fail);

async function route() {
  if (active || sending) {
    history.replaceState(null, '', chat ? '#chat/' + chat.id : location.pathname);
    toast('Дождитесь ответа или остановите агента');
    return;
  }
  clearInterval(pulse);
  const g = ++generation;
  if (narrow.matches) menu(false);
  $('#send').disabled = true;
  visible('#help', false);
  $('#progress').textContent = '';
  $('#prompt').value = '';
  $('#messages').replaceChildren();
  visible('#waiting', false);
  visible('#brief', false);
  showFeedback('');
  visible('#filePane', false);
  $('#search').value = '';
  chat = lesson = folder = null;
  let [,kind,id] = location.hash.match(/^#(chat|lesson)\/(\d+)$/) || [];
  if (kind === 'lesson') {
    const created = await api('POST','/api/mentor/chats',{lesson_id:+id});
    if (g !== generation) return;
    kind = 'chat';
    id = created.id;
    history.replaceState(null, '', '#chat/' + id);
  }
  const [data, current] = await Promise.all([api('GET','/api/mentor'),
    kind === 'chat' ? api('GET','/api/ws/projects/' + id) : null]);
  if (g !== generation) return;
  if (current && current.language !== 'local') throw Error('Этот проект открывается в архиве.');
  home = data;
  chat = current;
  lesson = chat?.lesson;
  folder = folders.get(chat?.id);
  sidebar();
  $('#scope').textContent = lesson ? (chat.readonly ? 'Урок · Только просмотр' : 'Урок · Преподаватель видит диалог и названия операций') : 'Личный чат';
  $('#title').textContent = lesson?.title || chat?.title || 'Новый чат';
  visible('#brief', !!lesson);
  $('#brief div').textContent = lesson ? lesson.course + '\n' + lesson.instructions : '';
  $('#brief').open = !chat?.chat.length;
  showFeedback(lesson?.feedback);
  const latest = home.chats.find(c => c.lesson_id && home.lessons.some(l => l.id === c.lesson_id));
  visible('#resume', !!latest);
  if (latest) {
    $('#resume').href = '#chat/' + latest.id;
    $('#resume').textContent = 'Продолжить урок · ' + home.lessons.find(l => l.id === latest.lesson_id).title + ' →';
  }
  visible('#demo', home.mock);
  visible('#archive', home.archive && me.role === 'student');
  welcome(!lesson && !chat?.chat.length && !chat?.readonly);
  visible('#bottom', !chat?.readonly);
  visible('#help', !!lesson && !!chat && !chat.readonly);
  updateMode(chat?.effective_mode || home.mode);
  displayFolder();
  for (const e of chat?.chat || []) {
    if (e.type === 'tool') message('step', e.summary);
    if (e.type === 'agent_error') message('error', e.error);
    else if (e.type.startsWith('chat_')) message(e.type, e.text, e.mode);
  }
  if (chat?.readonly) {
    $('#title').textContent = chat.owner.name + ' · ' + chat.title;
    return;
  }
  if (chat?.active_run) {
    $('#progress').textContent = 'Агент работает в другой вкладке. Можно остановить запрос и начать заново.';
    watch(chat.active_run, false);
  } else $('#send').disabled = false;
  if (me.role === 'student') {
    if (lesson) heartbeat().catch(fail);
    pulse = setInterval(refreshMode, 10000);
  }
}

async function refreshMode() {
  if (document.hidden || me?.role !== 'student' || !home || chat?.readonly) return;
  const g = generation;
  try {
    if (lesson) return await heartbeat();
    const data = await api('GET', '/api/mentor/mode');
    if (g === generation && data.mode !== mode) updateMode(data.mode);
  } catch (e) { fail(e); }
}
document.addEventListener('visibilitychange', refreshMode);

function busy(on) {
  for (const id of ['#send','#folder','#detach','#newChat']) $(id).disabled = on;
  visible('#stop', on && !!active);
  visible('#send', !on);
  updateMode(mode);
}

async function watch(id, initiator) {
  active = id;
  busy(true);
  let after = 0;
  const url = '/api/ws/runs/' + id;
  try {
    while (active === id) {
      const r = await api('GET', url + '?after=' + after);
      after = r.total;
      for (const s of r.steps) {
        if (s.kind === 'message') message('chat_agent', s.text, r.mode);
        if (s.kind === 'error' || s.kind === 'note') message('error', s.text);
        if (s.kind === 'tool_result') {
          message('step', (s.changed ? 'Сохранено · ' : '') + s.summary);
          if (s.changed && !$('#filePane').classList.contains('hidden')) showFiles();
        }
        if (s.kind === 'thinking') $('#progress').textContent = 'Агент думает…';
      }
      if (r.status !== 'running') break;
      if (r.ticket && initiator) {
        const ticket = r.ticket;
        $('#progress').textContent = 'Работа с папкой…';
        let reply;
        try {
          const text = await folder.execute(ticket, r.mode, review, async () => {
            const check = await api('GET', url + '?after=' + after);
            if (check.ticket?.id !== ticket.id || check.mode !== 'agent') throw Error('Запрос отменён');
          });
          reply = {ok:true, text};
        } catch (e) { reply = {ok:false, text:e.message}; }
        await api('POST', '/api/mentor/runs/' + id + '/result', {id:ticket.id, ...reply});
      }
      await new Promise(resolve => setTimeout(resolve, 450));
    }
  } catch (e) {
    message('error', e.message);
    await api('POST', url + '/cancel', {}).catch(() => {});
  } finally {
    active = null;
    busy(false);
    $('#progress').textContent = '';
  }
}

$('#compose').onsubmit = async e => {
  e.preventDefault();
  const text = $('#prompt').value.trim();
  if (!text || active || $('#send').disabled) return;
  sending = true;
  busy(true);
  try {
    if (!chat) {
      const created = await api('POST','/api/mentor/chats',{title:text.slice(0,70), lesson_id:lesson?.id});
      chat = {id:created.id, title:lesson?.title || text.slice(0,70)};
      history.replaceState(null, '', '#chat/' + chat.id);
      if (folder) folders.set(chat.id, folder);
      home.chats.unshift({...chat, lesson_id:lesson?.id});
      sidebar();
      $('#title').textContent = chat.title;
      if (me.role !== 'student' && mode !== 'agent') await api('PUT', endpoint(), {mode});
    }
    const r = await api('POST', endpoint() + '/agent', {message:text, connected:!!folder});
    message('chat_user', text);
    $('#prompt').value = '';
    updateMode(r.mode);
    $('#progress').textContent = 'Агент думает…';
    await watch(r.run_id, true);
  } catch (err) { busy(false); fail(err); }
  finally { sending = false; updateMode(mode); }
};
$('#prompt').onkeydown = e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#compose').requestSubmit(); }
};
$('#stop').onclick = () => api('POST','/api/ws/runs/' + active + '/cancel',{}).catch(fail);
$('#brand').insertAdjacentHTML('afterbegin', logoMx());
$('#newChat').insertAdjacentHTML('afterbegin', icon('plus'));
$('#send').insertAdjacentHTML('beforeend', icon('send'));
$('#newChat').onclick = () => { if (location.hash) location.hash = ''; else route().catch(fail); };
$('#toggle').innerHTML = icon('menu');
$('.rail-search').insertAdjacentHTML('afterbegin', icon('search'));
$('#search').oninput = sidebar;
const narrow = matchMedia('(max-width: 820px)');
function menu(open) {
  $('#layout').classList.toggle('open', narrow.matches && open);
  $('#layout').classList.toggle('collapsed', !narrow.matches && !open);
  $('#toggle').setAttribute('aria-expanded', String(open));
}
narrow.onchange = () => menu(!narrow.matches);
menu(!narrow.matches);
$('#toggle').onclick = () => menu($('#toggle').getAttribute('aria-expanded') !== 'true');
$('#shade').onclick = () => menu(false);
for (const b of $$('#suggestions button')) b.onclick = () => {
  const prompt = $('#prompt');
  if (!prompt.value.trim() || $$('#suggestions button').some(item => item.dataset.example === prompt.value)) {
    prompt.value = b.dataset.example;
  }
  prompt.focus();
};
window.addEventListener('hashchange', () => route().catch(fail));
(async () => {
  me = (await api('GET','/api/me')).user;
  $('#user').textContent = me.name;
  visible('#panel', me.role !== 'student');
  await route();
})().catch(fail);
