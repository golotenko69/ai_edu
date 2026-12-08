// Сохраняем окончания строк, чтобы отличать смену CRLF и отсутствие перевода в конце.
function lineDiff(before, after) {
  const lines = text => (text || '').match(/[^\n]*\n|[^\n]+$/g) || [];
  const a = lines(before), b = lines(after);
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA-1] === b[endB-1]) { endA--; endB--; }
  const rows = [];
  let i = start, j = start, added = 0, removed = 0;
  function push(kind) {
    const text = kind === '+' ? b[j] : a[i];
    rows.push({kind, text, left:kind === '+' ? '' : i+1, right:kind === '-' ? '' : j+1});
    if (kind !== '+') i++; else added++;
    if (kind !== '-') j++; else removed++;
  }
  i = j = Math.max(0, start - 3);
  while (i < start) push(' ');
  const m = endA-start, n = endB-start;
  // Для больших замен ограничиваем память и показываем весь заменённый блок.
  if (m && n && m*n <= 1500000) {
    const width = n+1, lengths = new Uint16Array((m+1)*width);
    for (let x = m-1; x >= 0; x--) {
      for (let y = n-1; y >= 0; y--) {
        const k = x*width+y;
        lengths[k] = a[start+x] === b[start+y] ? lengths[k+width+1]+1 :
          Math.max(lengths[k+width],lengths[k+1]);
      }
    }
    while (i < endA && j < endB) {
      const k = (i-start)*width + j-start;
      push(a[i] === b[j] ? ' ' : lengths[k+width] >= lengths[k+1] ? '-' : '+');
    }
  }
  while (i < endA) push('-');
  while (j < endB) push('+');
  while (i < Math.min(a.length,endA+3)) push(' ');
  return {rows,added,removed};
}

function review(path, before, after, root) {
  return new Promise(resolve => {
    const {rows,added,removed} = lineDiff(before,after);
    const m = modal(`<div class="review">
      <span class="eyebrow">${before === null ? 'Новый файл' : 'Изменения на вашем ПК'}</span>
      <h2>${esc(root.name + '/' + path)}</h2>
      <div class="row wrap"><span class="status-ok">+${added}</span><span class="status-error">−${removed}</span>
      <div class="spacer"></div><select aria-label="Просмотр файла"><option>Изменения</option>
      <option>После правки</option>${before === null ? '' : '<option>До правки</option>'}</select></div>
      <pre class="diff"></pre></div>
      <div class="actions"><button data-no>Отклонить</button><button class="primary" data-yes>Сохранить в папке</button></div>`,
      {wide:true, closable:false});
    const select = $('select',m.el), pre = $('pre',m.el);
    select.onchange = () => {
      if (select.selectedIndex) pre.textContent = select.selectedIndex === 1 ? after : before;
      else {
        // Соседние строки одного типа выводим одним узлом даже в длинном файле.
        pre.replaceChildren();
        let last, span, chunk = [];
        for (const {kind,text,left,right} of rows) {
          if (kind !== last) {
            if (span) span.textContent = chunk.join('');
            span = document.createElement('span');
            span.className = kind === '+' ? 'added' : kind === '-' ? 'removed' : '';
            pre.append(span);
            last = kind;
            chunk = [];
          }
          const end = text.endsWith('\r\n') ? ' ↵ CRLF' : text.endsWith('\n') ? '' : ' ⏎ нет переноса';
          chunk.push(String(left).padStart(4) + ' ' + String(right).padStart(4) + ' ' + kind + ' ' +
            text.replace(/\r?\n$/, '') + end + '\n');
        }
        if (span) span.textContent = chunk.join('');
        else pre.textContent = 'Пустой файл';
      }
      pre.scrollTop = 0;
    };
    select.onchange();
    const no = $('[data-no]',m.el), yes = $('[data-yes]',m.el);
    no.focus();
    no.onclick = () => { m.close(); resolve(false); };
    yes.onclick = async () => {
      no.disabled = yes.disabled = true;
      try { resolve(await root.requestPermission({mode:'readwrite'}) === 'granted'); }
      catch { resolve(false); }
      m.close();
    };
  });
}
