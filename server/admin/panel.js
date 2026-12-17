const generate = document.querySelector('#generate');
const copy = document.querySelector('#copy');
const panel = document.querySelector('#pairing');
const status = document.querySelector('#status');
const qr = document.querySelector('#qr');
const address = document.querySelector('#address');
const code = document.querySelector('#code');

let timer;
function showExpiry(expiresAt) {
  function update() {
    const seconds = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
    if (seconds === 0) {
      panel.hidden = true;
      qr.removeAttribute('src');
      code.value = '';
      status.textContent = 'Код истёк. Создай новый.';
      clearInterval(timer);
      return;
    }
    status.textContent = 'Действует ещё ' + Math.floor(seconds / 60) + ':' +
      String(seconds % 60).padStart(2, '0');
  }
  clearInterval(timer);
  timer = setInterval(update, 1000);
  update();
}

generate.addEventListener('click', async () => {
  generate.disabled = true;
  try {
    const response = await fetch('/codes', { method: 'POST' });
    if (!response.ok) throw new Error('request_failed');
    const pairing = await response.json();
    qr.src = pairing.qr;
    code.value = pairing.code;
    address.value = pairing.url;
    panel.hidden = false;
    generate.textContent = 'Создать новый код';
    copy.textContent = 'Копировать код';
    showExpiry(Date.parse(pairing.expires_at));
  } catch {
    clearInterval(timer);
    panel.hidden = true;
    qr.removeAttribute('src');
    code.value = '';
    status.textContent = 'Сервер не смог выпустить код. Попробуй ещё раз.';
  } finally {
    generate.disabled = false;
  }
});

copy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(code.value);
    copy.textContent = 'Код скопирован';
  } catch {
    code.select();
  }
});
