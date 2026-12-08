const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname,'../web/review.js'),'utf8');
const diff = vm.runInNewContext(source + '\nlineDiff');

test('Сравнение сохраняет контекст и нумерацию между двумя заменами', () => {
  const d = diff('a\nb\nc\nd\n', 'x\nb\ny\nd\n');
  assert.equal(d.added,2);
  assert.equal(d.removed,2);
  assert.equal(d.rows.map(r => r.kind).join(''), '-+ -+ ');
  assert.equal(d.rows[2].left,2);
  assert.equal(d.rows[2].right,2);
  assert.equal(d.rows[3].text,'c\n');
});

test('Новый файл, удаление текста, CRLF и отсутствие последнего перевода строки', () => {
  assert.equal(diff(null,'').added,0);
  assert.equal(diff(null,'строка\n\n').added,2);
  assert.equal(diff('abc','').removed,1);
  assert.equal(diff('x\r\n','x\n').removed,1);
  assert.equal(diff('x\n','x').added,1);
});

test('Большая замена ограничивает объём сравнения и сохраняет строки', () => {
  const src = 'a\n'.repeat(5000);
  const d = diff(src, 'b\n'.repeat(5000));
  assert.equal(d.removed,5000);
  assert.equal(d.added,5000);
  assert.equal(diff(src,src+'новая').rows.length,4);
});

test('Окно сравнения показывает обе версии и требует разрешение только после подтверждения', async () => {
  const nodes = {
    select:{selectedIndex:0},
    pre:{replaceChildren(){ this.rows = []; }, append(span){ this.rows.push(span); }},
    '[data-no]':{focus(){}}, '[data-yes]':{},
  };
  let requests = 0, closed = 0;
  const review = vm.runInNewContext(source + '\nreview', {
    document:{createElement:() => ({})},
    modal:() => ({close(){ closed++; }}), $:selector => nodes[selector], esc:String,
  });
  const open = permission => review('index.html','старое','<b>новое</b>', {
    name:'demo', requestPermission:async ({mode}) => {
      assert.equal(mode,'readwrite');
      requests++;
      return permission;
    },
  });
  const first = open('granted');
  assert.equal(nodes.pre.rows[0].className,'removed');
  assert.equal(nodes.pre.rows[1].className,'added');
  assert.match(nodes.pre.rows[1].textContent,/<b>новое<\/b>/);
  nodes.select.selectedIndex = 1;
  nodes.select.onchange();
  assert.equal(nodes.pre.textContent,'<b>новое</b>');
  nodes.select.selectedIndex = 2;
  nodes.select.onchange();
  assert.equal(nodes.pre.textContent,'старое');
  nodes['[data-no]'].onclick();
  assert.equal(await first,false);
  assert.equal(requests,0);
  for (const permission of ['denied','granted']) {
    const result = open(permission);
    await nodes['[data-yes]'].onclick();
    assert.equal(await result,permission === 'granted');
  }
  assert.equal(requests,2);
  assert.equal(closed,3);
});
