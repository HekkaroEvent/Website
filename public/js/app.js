/* HekkaroEvent - player page */
(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const iconSrc = (i) => (/^https:\/\//i.test(i) ? i : `/assets/icons/${encodeURIComponent(i)}.png`);
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const SVG = {
    lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="square" aria-hidden="true"><rect x="5" y="11" width="14" height="10"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="square" aria-hidden="true"><path d="M4 12.5l5 5L20 6.5"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5" stroke-linecap="round"/></svg>',
    err: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M15 9l-6 6M9 9l6 6"/></svg>',
    copy: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="square" aria-hidden="true"><rect x="8" y="8" width="12" height="12"/><path d="M16 8V4H4v12h4"/></svg>',
  };

  /* ───────── api ───────── */
  async function api(path, method = 'GET') {
    let res;
    try {
      res = await fetch(path, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
    } catch {
      const e = new Error('Can’t reach the server. Check your connection and try again.'); e.network = true; throw e;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || 'Something went wrong. Try again.'); e.status = res.status; e.data = data; throw e; }
    return data;
  }

  /* ───────── toasts ───────── */
  function toast(msg, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.innerHTML = (type === 'success' ? SVG.check : type === 'error' ? SVG.err : SVG.info) + `<span>${esc(msg)}</span>`;
    const box = $('#toasts');
    box.appendChild(el);
    while (box.children.length > 3) box.firstChild.remove();
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 320); }, type === 'error' ? 4600 : 3200);
  }

  /* ───────── confetti (pixel squares) ───────── */
  const confetti = (() => {
    const cv = $('#confetti'); const ctx = cv.getContext('2d');
    let parts = [], raf = 0;
    const colors = ['#8b5cf6', '#38bdf8', '#e879f9', '#4ade80', '#fbbf24', '#ffffff'];
    function size() { const d = devicePixelRatio || 1; cv.width = innerWidth * d; cv.height = innerHeight * d; ctx.setTransform(d, 0, 0, d, 0, 0); }
    function burst(n = 170) {
      if (reduceMotion) return;
      size();
      const w = innerWidth;
      for (let i = 0; i < n; i++) {
        const side = i % 3; // left cannon, right cannon, sky
        const x = side === 0 ? 0 : side === 1 ? w : Math.random() * w;
        const y = side === 2 ? -20 : innerHeight * 0.75;
        const dir = side === 0 ? 1 : side === 1 ? -1 : 0;
        parts.push({
          x, y, s: 6 + Math.random() * 8, c: colors[(Math.random() * colors.length) | 0],
          vx: dir * (4 + Math.random() * 9) + (Math.random() - .5) * 4, vy: side === 2 ? 2 + Math.random() * 4 : -(10 + Math.random() * 13),
          g: .32 + Math.random() * .14, life: 0, max: 170 + Math.random() * 90,
        });
      }
      if (!raf) raf = requestAnimationFrame(tick);
    }
    function tick() {
      ctx.clearRect(0, 0, innerWidth, innerHeight);
      parts = parts.filter((p) => p.life < p.max && p.y < innerHeight + 30);
      for (const p of parts) {
        p.life++; p.vy += p.g; p.vx *= .992; p.x += p.vx; p.y += p.vy;
        ctx.globalAlpha = Math.min(1, (p.max - p.life) / 40);
        ctx.fillStyle = p.c;
        ctx.fillRect(Math.round(p.x / 3) * 3, Math.round(p.y / 3) * 3, p.s, p.s); // snapped = pixel feel
      }
      ctx.globalAlpha = 1;
      raf = parts.length ? requestAnimationFrame(tick) : (ctx.clearRect(0, 0, innerWidth, innerHeight), 0);
    }
    addEventListener('resize', () => parts.length && size());
    return { burst };
  })();

  /* ───────── state + rendering ───────── */
  let state = null;
  let firstRender = true;
  const deadlines = new Map();       // taskId -> ms timestamp when "I've done it" unlocks
  let busy = false;                  // blocks overlapping actions
  let ticker = 0;
  let codeJustRevealed = false;

  function applyState(next) {
    const prev = state;
    state = next;
    for (const t of next.tasks) {
      if (t.status === 'active' && t.started && !deadlines.has(t.id)) deadlines.set(t.id, Date.now() + t.remainingMs);
      if (t.status !== 'active') deadlines.delete(t.id);
    }
    render(prev);
  }

  function setProgress(st) {
    $('#count').textContent = st.total ? `${st.completed} of ${st.total} tasks done` : 'No tasks yet';
    const pct = $('#pct');
    const from = parseInt(pct.textContent, 10) || 0;
    const to = st.percent;
    if (reduceMotion || from === to) pct.textContent = to + '%';
    else {
      const t0 = performance.now();
      const step = (t) => { const k = Math.min(1, (t - t0) / 800); pct.textContent = Math.round(from + (to - from) * (1 - Math.pow(1 - k, 3))) + '%'; if (k < 1) requestAnimationFrame(step); };
      requestAnimationFrame(step);
    }
    const bar = $('#bar'); bar.setAttribute('aria-valuenow', to);
    const fill = $('#bar-fill'); fill.style.width = to + '%'; fill.classList.toggle('full', to === 100);
    fill.style.visibility = to === 0 ? 'hidden' : 'visible';
  }

  function stepHTML(t, i, prevStatus) {
    const cls = ['step', 'is-' + t.status];
    if (prevStatus === 'locked' && t.status === 'active') cls.push('just-unlocked');
    if (prevStatus === 'active' && t.status === 'completed') cls.push('just-done');
    const badge = t.status === 'locked' ? SVG.lock : t.status === 'completed' ? SVG.check : '';
    let body = '';
    if (t.status === 'active') {
      body = `<div class="actions">
          <button class="btn primary" data-act="open" data-id="${t.id}"><span class="btn-label">${esc(t.actionLabel)}</span></button>
          <button class="btn ghost" data-act="done" data-id="${t.id}" disabled><span class="btn-label">${esc(t.doneLabel)}</span></button>
        </div>
        <p class="hint" data-hint="${t.id}">Open the link, finish the task, then come back and confirm.</p>`;
    } else if (t.status === 'locked') {
      body = `<p class="note locked">${SVG.lock}<span>Locked. Finish step ${i} to unlock this one.</span></p>`;
    } else {
      body = `<p class="note done">${SVG.check}<span>Completed</span></p>`;
    }
    return `<li class="${cls.join(' ')}" data-task="${t.id}" style="--i:${i}">
      <div class="node"><img src="${esc(iconSrc(t.icon))}" alt="" width="44" height="44">${badge ? `<span class="badge">${badge}</span>` : ''}</div>
      <article class="card glass">
        <p class="step-no">Step ${i + 1}</p>
        <h3>${esc(t.title)}</h3>
        ${t.description ? `<p class="desc">${esc(t.description)}</p>` : ''}
        ${body}
      </article></li>`;
  }

  function rewardHTML(st, prevReady) {
    const claimed = !!st.code;
    const ready = st.allDone || claimed;
    const cls = ['step', 'reward', claimed ? 'is-claimed' : ready ? 'is-ready' : 'is-locked'];
    if (ready && !prevReady && !firstRender) cls.push('just-unlocked');
    let body;
    if (claimed) {
      const chars = [...st.code].map((c, k) => `<span style="--k:${k}">${esc(c)}</span>`).join('');
      body = `<div class="code-box">
          <p class="code-label">Your event code</p>
          <p class="code ${codeJustRevealed ? '' : 'no-anim'}" id="code" aria-label="${esc(st.code)}">${chars}</p>
        </div>
        <div class="copy-row"><button class="btn primary" id="copy" data-act="copy">${SVG.copy}<span class="btn-label">COPY CODE</span></button></div>
        <p class="saved">Saved to your browser. This is your only code, so it stays the same every time you visit.</p>`;
    } else if (ready) {
      body = `<h3>Congratulations!</h3>
        <p class="desc">You've completed all tasks. Your reward is ready!</p>
        <button class="btn get" id="claim" data-act="claim"><span class="btn-label">GET YOUR CODE</span></button>`;
    } else {
      body = `<h3>Your reward</h3>
        <p class="desc">Your Minecraft event code is waiting at the end of the quest.</p>
        <p class="note locked">${SVG.lock}<span>Complete every task to unlock it.</span></p>`;
    }
    if (claimed) body = `<h3>Congratulations!</h3><p class="desc">You've completed all tasks. Your reward is ready!</p>` + body;
    const badge = ready ? '' : `<span class="badge">${SVG.lock}</span>`;
    return `<li class="${cls.join(' ')}" id="reward" style="--i:${st.tasks.length}">
      <div class="node"><img src="/assets/icons/coin.png" alt="" width="44" height="44">${badge}</div>
      <article class="card glass">${body}</article></li>`;
  }

  function render(prev) {
    $('#headline').textContent = state.site.headline;
    $('#subtitle').textContent = state.site.subtitle;
    const name = state.site.name || 'HekkaroEvent';
    document.title = `${name} - ${state.site.headline}`;
    const m = name.match(/^(.*?)(Event)$/);
    $('#logo-word').innerHTML = m && m[1] ? `${esc(m[1])}<span class="ev">${esc(m[2])}</span>` : esc(name);
    setProgress(state);

    const rail = $('#rail');
    if (!state.tasks.length) {
      rail.innerHTML = '<li class="empty glass">No tasks are live yet. Check back soon.</li>';
      return;
    }
    const prevStatus = new Map((prev?.tasks || []).map((t) => [t.id, t.status]));
    const prevReady = !!prev && (prev.allDone || !!prev.code);
    rail.classList.toggle('boot', firstRender);
    rail.innerHTML = state.tasks.map((t, i) => stepHTML(t, i, prevStatus.get(t.id))).join('') + rewardHTML(state, prevReady);
    firstRender = false;
    startTicker();
  }

  /* countdown that unlocks "I've done it" */
  function startTicker() {
    clearInterval(ticker);
    if (!deadlines.size) return;
    const run = () => {
      let pending = false;
      for (const [id, at] of deadlines) {
        const left = at - Date.now();
        const done = document.querySelector(`[data-act="done"][data-id="${id}"]`);
        const hint = document.querySelector(`[data-hint="${id}"]`);
        if (!done || !hint) continue;
        const task = state.tasks.find((t) => t.id === id);
        if (left > 0) {
          pending = true; done.disabled = true;
          hint.classList.remove('ready'); hint.textContent = `Finish the task, then confirm in ${Math.ceil(left / 1000)}s.`;
        } else if (!done.classList.contains('is-loading')) {
          done.disabled = false; hint.classList.add('ready'); hint.textContent = `All set? Tap “${task.doneLabel}”.`;
        }
      }
      if (!pending) clearInterval(ticker);
    };
    run(); ticker = setInterval(run, 250);
  }

  const setLoading = (btn, on) => { btn.classList.toggle('is-loading', on); btn.setAttribute('aria-busy', on ? 'true' : 'false'); if (on) btn.disabled = true; };

  /* ───────── actions ───────── */
  async function onOpen(btn) {
    const id = Number(btn.dataset.id);
    const task = state.tasks.find((t) => t.id === id);
    if (!task || !task.url) return;
    window.open(task.url, '_blank', 'noopener,noreferrer'); // must happen synchronously in the click
    if (deadlines.has(id)) { toast('Link opened. Finish the task, then confirm.', 'info'); return; }
    if (busy) return; busy = true;
    try {
      const next = await api(`/api/tasks/${id}/start`, 'POST');
      deadlines.delete(id);
      applyState(next);
    } catch (e) { toast(e.message, 'error'); }
    finally { busy = false; }
  }

  async function onDone(btn) {
    if (busy) return;
    const id = Number(btn.dataset.id);
    busy = true; setLoading(btn, true);
    const wasLast = state.completed + 1 === state.total;
    try {
      const next = await api(`/api/tasks/${id}/complete`, 'POST');
      deadlines.delete(id);
      applyState(next);
      if (next.allDone) {
        toast('All tasks complete! Your reward is ready.', 'success'); confetti.burst(); scrollTo_('#reward');
      } else {
        toast('Task complete! Next one unlocked.', 'success');
        scrollTo_('.step.is-active');
      }
    } catch (e) {
      setLoading(btn, false);
      if (e.status === 429 && e.data?.remainingMs) deadlines.set(id, Date.now() + e.data.remainingMs);
      if (e.status === 409) { deadlines.delete(id); }
      toast(e.message, 'error');
      startTicker();
    } finally { busy = false; }
  }

  async function onClaim(btn) {
    if (busy || state.code) return;
    busy = true; setLoading(btn, true);
    try {
      const next = await api('/api/claim', 'POST');
      codeJustRevealed = true;
      applyState(next);
      confetti.burst(220);
      toast('Your code is ready!', 'success');
      scrollTo_('#reward');
    } catch (e) { setLoading(btn, false); btn.disabled = false; toast(e.message, 'error'); }
    finally { busy = false; }
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back */ }
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:-100px;opacity:0';
    document.body.appendChild(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch {}
    ta.remove(); return ok;
  }
  let copyTimer = 0;
  async function onCopy(btn) {
    if (!state.code) return;
    const ok = await copyText(state.code);
    if (!ok) { toast('Couldn’t copy automatically. Press and hold the code to copy it.', 'error'); return; }
    toast('Code copied successfully!', 'success');
    btn.classList.add('copied'); btn.querySelector('.btn-label').textContent = 'COPIED';
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => { btn.classList.remove('copied'); const l = btn.querySelector('.btn-label'); if (l) l.textContent = 'COPY CODE'; }, 2200);
  }

  function scrollTo_(sel) {
    setTimeout(() => { const el = $(sel); if (el) el.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' }); }, 350);
  }

  $('#rail').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn || btn.disabled) return;
    ({ open: onOpen, done: onDone, claim: onClaim, copy: onCopy })[btn.dataset.act]?.(btn);
  });

  /* ───────── boot ───────── */
  async function load() {
    try { applyState(await api('/api/state')); }
    catch (e) {
      $('#rail').innerHTML = `<li class="error-state glass"><p>${esc(e.message)}</p><button class="btn primary" id="retry"><span class="btn-label">Try again</span></button></li>`;
      $('#retry').addEventListener('click', load);
    }
  }
  load();
})();
