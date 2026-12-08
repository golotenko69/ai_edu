// Проверка браузерного адаптера на настоящих временных файлах через Node.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');

function directory(base) {
  return {
    async *entries() {
      for (const entry of await fs.readdir(base, {withFileTypes:true})) {
        yield [entry.name, entry.isDirectory() ? {...directory(path.join(base,entry.name)),kind:'directory'} : {kind:'file'}];
      }
    },
    async getDirectoryHandle(name, {create}) {
      const sub = path.join(base,name);
      if (create) await fs.mkdir(sub, {recursive:true});
      return directory(sub);
    },
    async getFileHandle(name, {create}) {
      const target = path.join(base,name);
      if (create) await fs.appendFile(target,'');
      try { await fs.access(target); }
      catch { throw new DOMException('Нет файла', 'NotFoundError'); }
      return {
        async getFile() {
          const data = await fs.readFile(target);
          return {size:data.length, arrayBuffer:async () => data};
        },
        async createWritable() {
          let pending;
          return {
            write:async text => {pending = text;},
            close:async () => fs.writeFile(target,pending),
            abort:async () => {},
          };
        },
      };
    },
  };
}

test('Правки в выбранной папке, поиск, отзыв доступа и конфликт версий', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'mentor-files-'));
  const target = path.join(root,'docs','note.txt');
  t.after(async () => {
    await fs.unlink(target).catch(() => {});
    await fs.rmdir(path.join(root,'docs')).catch(() => {});
    await fs.rmdir(root);
  });
  const create = vm.runInNewContext(await fs.readFile(path.join(__dirname,'../web/folder.js'),'utf8') +
    '\nlocalFolder', {TextDecoder,TextEncoder});
  const folder = create(directory(root));
  const run = (name,args,mode='agent',approve=async () => true,verify=async () => {}) =>
    folder.execute({name,args},mode,approve,verify);
  const a = {path:'docs/note.txt',content:'Привет, мир!'};
  await assert.rejects(run('write_file',a,'hints'), /Нет права/);
  await assert.rejects(run('write_file',a,'agent',async () => false), /отклонил/);
  await assert.rejects(run('write_file',a,'agent',undefined,async () => {throw Error('отмена');}), /отмена/);
  await assert.rejects(fs.access(target));
  await run('write_file',a);
  assert.deepEqual(Array.from(await folder.files()), [a.path]);
  assert.equal(await folder.preview(a.path), a.content);
  await assert.rejects(folder.preview('../foo'), /недоступен/);
  assert.equal(await fs.readFile(target,'utf8'),a.content);
  assert.equal(await run('list_files',{}),a.path);
  assert.match(await run('search',{query:'привет'}), /note.txt:1/);
  assert.equal(await run('read_file',{path:a.path},'explain'),a.content);
  await run('replace_in_file',{path:a.path,old:'мир',new:'проект'});
  assert.equal(await fs.readFile(target,'utf8'),'Привет, проект!');
  await assert.rejects(run('write_file',a,'agent',async () => {
    await fs.writeFile(target,'Ручная правка');
    return true;
  }), /изменён/);
  assert.equal(await fs.readFile(target,'utf8'),'Ручная правка');
  for (const name of ['../foo','.git/config','C:\\Users\\secret','file.key','/foo','.env']) {
    await assert.rejects(run('read_file',{path:name}),/недоступен/);
  }
  await assert.rejects(run('run_file',{path:'main.py'}));
});
