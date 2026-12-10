/* Seite «Privat»: Passwort-Sperre + Glücksrad «Adventskalender».
   Die Namen liegen nur verschlüsselt in js/privat-daten.js (AES-GCM, Schlüssel per PBKDF2 aus dem Passwort). */
(function () {
  'use strict';

  const KEY_PW = 'privat-pw';
  const KEY_DRAWN = 'privat-gezogen';
  const KEY_REMOVE = 'privat-entfernen';

  const lock = document.getElementById('adv-lock');
  const form = document.getElementById('adv-form');
  const pwInput = document.getElementById('adv-pw');
  const msg = document.getElementById('adv-msg');
  const app = document.getElementById('adv-app');

  /* ---------- Schnee ---------- */
  const snow = document.createElement('div');
  snow.className = 'adv-snow';
  snow.setAttribute('aria-hidden', 'true');
  const flakes = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 36;
  for (let i = 0; i < flakes; i++) {
    const f = document.createElement('span');
    f.textContent = Math.random() < 0.25 ? '❄' : '•';
    f.style.left = (Math.random() * 100) + '%';
    f.style.fontSize = (0.5 + Math.random() * 1.1) + 'rem';
    f.style.opacity = (0.35 + Math.random() * 0.55).toFixed(2);
    f.style.animationDuration = (9 + Math.random() * 12) + 's';
    f.style.animationDelay = (-Math.random() * 20) + 's';
    f.style.setProperty('--drift', (Math.random() * 60 - 30) + 'px');
    snow.appendChild(f);
  }
  document.body.prepend(snow);

  /* ---------- Entschlüsseln ---------- */
  const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

  async function decrypt(password) {
    const d = window.PRIVAT;
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.trim().toLowerCase()), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: b64(d.s), iterations: d.it, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']
    );
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(d.iv) }, key, b64(d.c));
    return JSON.parse(new TextDecoder().decode(plain));
  }

  async function tryUnlock(password, fromStore) {
    form.classList.add('is-busy');
    msg.textContent = fromStore ? '' : 'Momänt …';
    try {
      const data = await decrypt(password);
      try { sessionStorage.setItem(KEY_PW, password); } catch (e) { /* egal */ }
      lock.hidden = true;
      app.hidden = false;
      app.classList.add('is-visible');
      startWheel(data);
    } catch (e) {
      try { sessionStorage.removeItem(KEY_PW); } catch (err) { /* egal */ }
      if (!fromStore) {
        msg.textContent = 'Falsches Passwort.';
        form.classList.remove('shake');
        void form.offsetWidth;
        form.classList.add('shake');
        pwInput.select();
      } else {
        msg.textContent = '';
      }
    } finally {
      form.classList.remove('is-busy');
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (pwInput.value.trim()) tryUnlock(pwInput.value, false);
  });

  let stored = null;
  try { stored = sessionStorage.getItem(KEY_PW); } catch (e) { /* egal */ }
  if (!window.crypto || !crypto.subtle) {
    msg.textContent = 'Dä Browser cha die Siite leider nöd ufmache.';
  } else if (stored) {
    tryUnlock(stored, true);
  }

  /* ---------- Glücksrad ---------- */
  function startWheel(data) {
    const all = data.namen.slice();
    document.getElementById('adv-title').textContent = data.titel || 'Adventskalender';

    const canvas = document.getElementById('adv-wheel');
    const ctx = canvas.getContext('2d');
    const spinBtn = document.getElementById('adv-spin');
    const result = document.getElementById('adv-result');
    const removeBox = document.getElementById('adv-remove');
    const resetBtn = document.getElementById('adv-reset');
    const drawnWrap = document.getElementById('adv-drawn-wrap');
    const drawnList = document.getElementById('adv-drawn');

    const COLORS = [
      { bg: '#b3202f', fg: '#fff6e6' },
      { bg: '#1d6b47', fg: '#fff6e6' },
      { bg: '#e8b83d', fg: '#3a1d0d' },
      { bg: '#fbf1dc', fg: '#8e1a26' }
    ];

    let drawn = [];
    try { drawn = JSON.parse(localStorage.getItem(KEY_DRAWN) || '[]').filter((n) => all.includes(n)); } catch (e) { drawn = []; }
    try { const r = localStorage.getItem(KEY_REMOVE); if (r !== null) removeBox.checked = r === '1'; } catch (e) { /* egal */ }

    let rotation = 0;        // Grad, im Uhrzeigersinn
    let spinning = false;
    let stale = false;      // Rad zeigt noch den zuletzt gezogenen Namen

    const current = () => (removeBox.checked ? all.filter((n) => !drawn.includes(n)) : all.slice());

    function colorFor(i, n) {
      let c = i % COLORS.length;
      if (n > 1 && i === n - 1 && c === 0) c = 2; // nie zwei gleiche Farben nebeneinander
      return COLORS[c];
    }

    let shownNames = [];
    function draw(keep) {
      const names = keep ? shownNames : current();
      shownNames = names;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const size = Math.round(canvas.clientWidth * dpr) || 600;
      if (canvas.width !== size) { canvas.width = size; canvas.height = size; }
      const r = size / 2;
      ctx.clearRect(0, 0, size, size);

      // Goldener Rand mit Lämpli
      ctx.beginPath();
      ctx.arc(r, r, r - 1, 0, Math.PI * 2);
      ctx.fillStyle = '#d9a52c';
      ctx.fill();
      const inner = r * 0.9;

      if (!names.length) {
        ctx.beginPath();
        ctx.arc(r, r, inner, 0, Math.PI * 2);
        ctx.fillStyle = '#123d2a';
        ctx.fill();
      }

      const n = names.length;
      const seg = (Math.PI * 2) / Math.max(n, 1);
      const start = -Math.PI / 2; // oben
      for (let i = 0; i < n; i++) {
        const a0 = start + i * seg;
        const col = colorFor(i, n);
        ctx.beginPath();
        ctx.moveTo(r, r);
        ctx.arc(r, r, inner, a0, a0 + seg);
        ctx.closePath();
        ctx.fillStyle = col.bg;
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 246, 230, 0.55)';
        ctx.lineWidth = size * 0.004;
        ctx.stroke();

        // Name
        ctx.save();
        ctx.translate(r, r);
        ctx.rotate(a0 + seg / 2);
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = col.fg;
        let fs = Math.min(size * 0.052, (seg * inner * 0.62) * 0.9);
        if (n <= 2) fs = size * 0.06;
        ctx.font = `800 ${fs}px Inter, system-ui, sans-serif`;
        const maxW = inner * 0.56;
        while (ctx.measureText(names[i]).width > maxW && fs > 10) {
          fs -= 1;
          ctx.font = `800 ${fs}px Inter, system-ui, sans-serif`;
        }
        ctx.fillText(names[i], inner - size * 0.05, 0);
        ctx.restore();
      }

      // Lämpli am Rand
      const bulbs = 24;
      for (let i = 0; i < bulbs; i++) {
        const a = (i / bulbs) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(r + Math.cos(a) * (r * 0.95), r + Math.sin(a) * (r * 0.95), size * 0.011, 0, Math.PI * 2);
        ctx.fillStyle = i % 2 ? '#fff3c4' : '#ffdf7a';
        ctx.fill();
      }

      spinBtn.disabled = !current().length || spinning;
    }

    function renderDrawn(keepResult) {
      drawnList.innerHTML = '';
      drawn.forEach((name) => {
        const li = document.createElement('li');
        li.textContent = name;
        drawnList.appendChild(li);
      });
      drawnWrap.hidden = !drawn.length;
      resetBtn.hidden = !drawn.length;
      if (!current().length && !keepResult) {
        result.innerHTML = '<span class="adv-done">Alli sind dra gsi 🎉</span>';
      }
    }

    function save() {
      try { localStorage.setItem(KEY_DRAWN, JSON.stringify(drawn)); } catch (e) { /* egal */ }
    }

    function refreshWheel() {
      if (!stale) return;
      stale = false;
      rotation = rotation % 360;
      canvas.style.transition = 'none';
      canvas.style.transform = `rotate(${rotation}deg)`;
      draw();
    }

    function randomInt(max) {
      const a = new Uint32Array(1);
      crypto.getRandomValues(a);
      return a[0] % max;
    }

    function spin() {
      if (spinning) return;
      refreshWheel();
      const names = current();
      if (!names.length) return;
      spinning = true;
      spinBtn.disabled = true;
      result.textContent = '';
      result.classList.remove('is-shown');

      const n = names.length;
      const segDeg = 360 / n;
      const winner = randomInt(n);
      const within = segDeg * (0.15 + Math.random() * 0.7);
      const targetMod = (360 - (winner * segDeg + within)) % 360;
      const base = rotation - (rotation % 360);
      let target = base + 360 * (6 + randomInt(3)) + targetMod;
      if (target - rotation < 360 * 5) target += 360;

      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const dur = reduce ? 600 : 5200 + randomInt(1200);
      canvas.style.transition = `transform ${dur}ms cubic-bezier(0.12, 0.62, 0.08, 1)`;
      requestAnimationFrame(() => { canvas.style.transform = `rotate(${target}deg)`; });
      rotation = target;

      window.setTimeout(() => {
        spinning = false;
        const name = names[winner];
        result.innerHTML = '';
        const small = document.createElement('span');
        small.className = 'adv-result-label';
        small.textContent = 'Hüt isch dra:';
        const big = document.createElement('span');
        big.className = 'adv-result-name';
        big.textContent = name;
        result.append(small, big);
        result.classList.add('is-shown');
        burst();
        party();
        if (navigator.vibrate) navigator.vibrate([40, 40, 80]);
        if (removeBox.checked && !drawn.includes(name)) {
          drawn.push(name);
          save();
          stale = true; // Rad bleibt so stehen, bis wieder dräit wird
          renderDrawn(true);
        }
        spinBtn.disabled = !current().length;
        if (!current().length) {
          const done = document.createElement('span');
          done.className = 'adv-done';
          done.textContent = 'Das isch de Letschti gsi 🎉';
          result.appendChild(done);
        }
      }, dur + 80);
    }

    function burst() {
      const wrap = document.querySelector('.adv-wheel-wrap');
      const icons = ['⭐', '🎁', '❄', '✨', '🎄'];
      for (let i = 0; i < 22; i++) {
        const s = document.createElement('span');
        s.className = 'adv-burst';
        s.textContent = icons[i % icons.length];
        const ang = Math.random() * Math.PI * 2;
        const dist = 120 + Math.random() * 140;
        s.style.setProperty('--dx', Math.cos(ang) * dist + 'px');
        s.style.setProperty('--dy', Math.sin(ang) * dist + 'px');
        s.style.setProperty('--rot', (Math.random() * 360 - 180) + 'deg');
        s.style.animationDelay = (Math.random() * 0.15) + 's';
        wrap.appendChild(s);
        s.addEventListener('animationend', () => s.remove());
      }
    }

    /* Weihnachtlichs flügt über d Siite */
    function party() {
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const layer = document.createElement('div');
      layer.className = 'adv-party';
      layer.setAttribute('aria-hidden', 'true');
      const items = ['🎄', '🎁', '⭐', '❄️', '🔔', '🎅', '☃️', '🍪', '🦌', '🕯️', '🧦', '🍬', '✨', '🌟'];
      const count = window.innerWidth < 600 ? 34 : 56;
      for (let i = 0; i < count; i++) {
        const s = document.createElement('span');
        s.textContent = items[i % items.length];
        const fromLeft = Math.random() < 0.5;
        s.style.left = (Math.random() * 100) + 'vw';
        s.style.fontSize = (1.4 + Math.random() * 1.8) + 'rem';
        s.style.setProperty('--x', ((fromLeft ? 1 : -1) * (20 + Math.random() * 160)) + 'px');
        s.style.setProperty('--peak', -(45 + Math.random() * 55) + 'vh');
        s.style.setProperty('--spin', (Math.random() * 720 - 360) + 'deg');
        s.style.animationDuration = (2.6 + Math.random() * 1.8) + 's';
        s.style.animationDelay = (Math.random() * 0.9) + 's';
        layer.appendChild(s);
      }
      // Schlitte flügt dur s Bild
      const sleigh = document.createElement('div');
      sleigh.className = 'adv-sleigh';
      sleigh.textContent = '🦌🦌🛷🎅';
      sleigh.style.top = (8 + Math.random() * 18) + 'vh';
      layer.appendChild(sleigh);
      document.body.appendChild(layer);
      window.setTimeout(() => layer.remove(), 6500);
    }

    spinBtn.addEventListener('click', spin);
    canvas.addEventListener('click', spin);

    removeBox.addEventListener('change', () => {
      try { localStorage.setItem(KEY_REMOVE, removeBox.checked ? '1' : '0'); } catch (e) { /* egal */ }
      if (spinning) return;
      stale = false;
      result.textContent = '';
      result.classList.remove('is-shown');
      draw();
      renderDrawn();
    });

    resetBtn.addEventListener('click', () => {
      if (spinning) return;
      drawn = [];
      stale = false;
      save();
      result.textContent = '';
      result.classList.remove('is-shown');
      draw();
      renderDrawn();
    });

    let rt;
    window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => draw(true), 120); });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => draw(true));
    draw();
    renderDrawn();
  }
})();
