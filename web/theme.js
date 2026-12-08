// Применяем сохранённую тему до отрисовки страницы.
(() => {
  const root = document.documentElement;
  try { if (localStorage.getItem('aiedu-theme') === 'light') root.dataset.theme = 'light'; } catch {}
  document.addEventListener('DOMContentLoaded', () => {
    const button = document.getElementById('theme');
    function render() {
      const light = root.dataset.theme === 'light';
      button.innerHTML = icon(light ? 'moon' : 'sun');
      button.title = light ? 'Включить тёмную тему' : 'Включить светлую тему';
      button.setAttribute('aria-label', button.title);
    }
    button.onclick = () => {
      root.dataset.theme = root.dataset.theme === 'light' ? 'dark' : 'light';
      try { localStorage.setItem('aiedu-theme', root.dataset.theme); } catch {}
      render();
    };
    render();
  });
})();
