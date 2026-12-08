// Дескриптор остаётся во вкладке. Сервер получает только результаты запрошенных операций.
function localFolder(root) {
  const maxBytes = 200000;
  const snapshots = new Map();

  function allowed(part) {
    return part && !part.startsWith('.') && part === part.trim() && !part.endsWith('.') &&
      !/[/\\<>:"|?*\x00-\x1f]|\.(pem|key|pfx|p12|env|kdbx)$/i.test(part) &&
      !/^(node_modules|__pycache__|venv|id_rsa|id_ed25519)$/i.test(part);
  }

  function parts(path) {
    const items = path.replaceAll('\\', '/').split('/');
    if (path.length > 500 || items.length > 30 || !items.every(allowed)) throw Error('Путь недоступен');
    return items;
  }

  async function handle(path, create = false) {
    const names = parts(path);
    const file = names.pop();
    let dir = root;
    for (const name of names) dir = await dir.getDirectoryHandle(name, { create });
    return dir.getFileHandle(file, { create });
  }

  async function read(path) {
    const file = await (await handle(path)).getFile();
    if (file.size > maxBytes) throw Error('Файл больше 200 КБ');
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
    if (text.includes('\0')) throw Error('Доступны только текстовые файлы UTF-8');
    return text;
  }

  async function* walk(dir, prefix = '', depth = 0, budget = { count: 0 }) {
    for await (const [name, entry] of dir.entries()) {
      if (++budget.count > 3000) return;
      if (!allowed(name)) continue;
      const path = prefix + name;
      if (entry.kind === 'directory') {
        if (depth < 12) yield* walk(entry, path + '/', depth + 1, budget);
      } else yield path;
    }
  }

  async function inspect(name, args) {
    if (name === 'read_file') {
      const text = await read(args.path);
      snapshots.set(args.path, text);
      const offset = Number(args.offset || 0);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length) throw Error('Некорректная позиция');
      const end = offset + 23500;
      return text.slice(offset, end) + (text.length > end ? '\n[продолжение: offset=' + end + ']' : '');
    }
    const lines = [];
    const query = args.query?.toLowerCase();
    if (name === 'search' && !query) throw Error('Пустой поиск');
    for await (const path of walk(root)) {
      if (name === 'list_files') lines.push(path);
      else {
        let text;
        try { text = await read(path); } catch { continue; }
        for (const [i, line] of text.split('\n').entries()) {
          if (line.toLowerCase().includes(query)) lines.push(path + ':' + (i + 1) + ' ' + line.slice(0, 220));
          if (lines.length >= 60) break;
        }
      }
      if (lines.length >= (query ? 60 : 500)) { lines.push('…показана часть результатов'); break; }
    }
    return lines.join('\n') || (query ? 'Совпадений нет' : 'Папка пуста');
  }

  async function existing(path) {
    try { return await read(path); }
    catch (e) { if (e.name === 'NotFoundError') return null; throw e; }
  }

  async function execute(ticket, mode, approve, verify) {
    const { name, args } = ticket;
    if (['read_file', 'list_files', 'search'].includes(name)) return inspect(name, args);
    if (mode !== 'agent' || !['write_file', 'replace_in_file'].includes(name)) throw Error('Нет права записи');
    const path = args.path;
    const before = await existing(path);
    if (snapshots.has(path) && snapshots.get(path) !== before) throw Error('Файл изменился. Прочитайте его заново.');
    let after = args.content;
    if (name === 'replace_in_file') {
      if (!args.old || before === null || before.split(args.old).length !== 2) throw Error('Нужен один точный фрагмент');
      after = before.replace(args.old, () => args.new);
    }
    if (typeof after !== 'string' || after.includes('\0') || new TextEncoder().encode(after).length > maxBytes) {
      throw Error('Допустим текст UTF-8 до 200 КБ');
    }
    if (before !== null && before.length > 23500 && name === 'write_file') {
      throw Error('Для длинного файла используйте точечную замену replace_in_file.');
    }
    if (before === after) return 'Изменений нет';
    if (!await approve(path, before, after, root)) throw Error('Пользователь отклонил правку. Не повторяйте её.');
    await verify();
    if (await existing(path) !== before) throw Error('Файл изменён в другой программе. Повторите чтение.');
    const entry = await handle(path, true);
    const writer = await entry.createWritable();
    try {
      if (await read(path) !== (before ?? '')) throw Error('Содержимое изменилось');
      await writer.write(after);
      await writer.close();
    } catch (e) {
      await writer.abort().catch(() => {});
      throw e;
    }
    snapshots.set(path, after);
    return 'Сохранено в выбранной папке: ' + path;
  }

  // Локальный просмотр не меняет снимки, на основании которых пишет агент.
  async function files() {
    const paths = [];
    for await (const path of walk(root)) {
      paths.push(path);
      if (paths.length > 500) break;
    }
    return paths;
  }
  return { execute, name: root.name, files, preview: read,
    canWrite: async () => await root.queryPermission({mode:'readwrite'}) === 'granted' };
}
