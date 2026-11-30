/* HekkaroEvent - admin panel */
(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const iconSrc = (i) => (/^https:\/\//i.test(i) ? i : `/assets/icons/${encodeURIComponent(i)}.png`);
  const UP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="square"><path d="M5 15l7-7 7 7"/></svg>';
  const DOWN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="square"><path d="M5 9l7 7 7-7"/></svg>';

  function toast(msg, type = 'info') {
    const el = document.createElement('div'); el.className = `toast ${type}`;
    el.innerHTML = `<span>${esc(msg)}</span>`; $('#toasts').appendChild(el);
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 320); }, type === 'error' ? 4600 : 2600);
  }
  async function api(path, method = 'GET', body) {
    const res = await fetch(path, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify(body || {}) });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && !path.endsWith('/login')) { showLogin(); throw new Error('Please sign in again.'); }
    if (!res.ok) throw new Error(data.error || 'Something went wrong.');
    return data;
  }
  const busy = async (btn, fn) => { btn.classList.add('is-loading'); btn.disabled = true; try { return await fn(); } finally { btn.classList.remove('is-loading'); btn.disabled = false; } };

  let tasks = [], icons = [], stats = null;

  function showLogin() { $('#app').classList.add('hidden'); $('#login').classList.remove('hidden'); $('#pw').focus(); }
  async function showApp() {
    $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
    await Promise.all([loadTasks(), loadSettings(), loadStats(), loadCodes()]);
  }

  /* login */
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.submitter || e.target.querySelector('button');
    try { await busy(btn, () => api('/api/admin/login', 'POST', { password: $('#pw').value })); $('#pw').value = ''; showApp(); }
    catch (err) { toast(err.message, 'error'); }
  });
  $('#logout').addEventListener('click', async () => { await api('/api/admin/logout', 'POST').catch(() => {}); showLogin(); });

  /* stats */
  async function loadStats() {
    stats = await api('/api/admin/stats');
    $('#stats').innerHTML = [['Players', stats.players], ['Codes issued', stats.codes], ['Codes in the last 24h', stats.codesToday]]
      .map(([l, n]) => `<div class="stat glass"><b>${n}</b><span>${l}</span></div>`).join('');
    renderTasks();
  }

  /* tasks */
  async function loadTasks() {
    const d = await api('/api/admin/tasks'); tasks = d.tasks;
    if (!icons.length) icons = await fetch('/assets/icons/index.json').then((r) => r.json()).catch(() => []);
    renderTasks();
  }
  function renderTasks() {
    const done = new Map((stats?.tasks || []).map((t) => [t.id, t.done]));
    $('#tlist').innerHTML = tasks.length ? tasks.map((t, i) => `
      <div class="trow glass ${t.enabled ? '' : 'off'}" data-id="${t.id}">
        <div class="ord">
          <button data-a="up" ${i === 0 ? 'disabled' : ''} aria-label="Move ${esc(t.title)} up">${UP}</button>
          <button data-a="down" ${i === tasks.length - 1 ? 'disabled' : ''} aria-label="Move ${esc(t.title)} down">${DOWN}</button>
        </div>
        <div class="ico"><img src="${esc(iconSrc(t.icon))}" alt=""></div>
        <div class="meta"><b>${i + 1}. ${esc(t.title)}${t.enabled ? '' : '<span class="pill">Hidden</span>'}</b>
          <a href="${esc(t.url)}" target="_blank" rel="noopener noreferrer">${esc(t.url)}</a>
          ${done.has(t.id) ? `<span class="done">${done.get(t.id)} completed</span>` : ''}</div>
        <div class="acts">
          <button class="btn ghost small" data-a="edit"><span class="btn-label">Edit</span></button>
          <button class="btn ghost small" data-a="toggle"><span class="btn-label">${t.enabled ? 'Hide' : 'Show'}</span></button>
          <button class="btn danger small" data-a="del"><span class="btn-label">Delete</span></button>
        </div>
      </div>`).join('') : '<div class="glass" style="padding:22px;color:var(--muted)">No tasks yet. Add your first one.</div>';
  }

  $('#tlist').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-a]'); if (!btn) return;
    const id = Number(btn.closest('.trow').dataset.id); const i = tasks.findIndex((t) => t.id === id); const t = tasks[i];
    try {
      if (btn.dataset.a === 'edit') return openDialog(t);
      if (btn.dataset.a === 'toggle') { await api(`/api/admin/tasks/${id}`, 'PUT', { ...t, enabled: !t.enabled }); toast(t.enabled ? 'Task hidden.' : 'Task is live.', 'success'); }
      if (btn.dataset.a === 'del') {
        if (!confirm(`Delete “${t.title}”? Players' progress on this task will be removed. Codes already issued stay valid.`)) return;
        await api(`/api/admin/tasks/${id}`, 'DELETE'); toast('Task deleted.', 'success');
      }
      if (btn.dataset.a === 'up' || btn.dataset.a === 'down') {
        const j = btn.dataset.a === 'up' ? i - 1 : i + 1;
        const ids = tasks.map((x) => x.id); [ids[i], ids[j]] = [ids[j], ids[i]];
        await api('/api/admin/tasks/reorder', 'POST', { ids });
      }
      await Promise.all([loadTasks(), loadStats()]);
    } catch (err) { toast(err.message, 'error'); }
  });

  /* add / edit dialog */
  const dlg = $('#dlg'); let editing = null; let chosenIcon = 'rocket';
  function renderPicker() {
    $('#picker').innerHTML = icons.map((n) => `<button type="button" data-icon="${esc(n)}" aria-pressed="${n === chosenIcon}" title="${esc(n)}"><img src="${esc(iconSrc(n))}" alt="${esc(n)}"></button>`).join('');
  }
  function openDialog(t) {
    editing = t || null; chosenIcon = t?.icon || 'rocket';
    $('#dlg-title').textContent = t ? 'Edit task' : 'Add task';
    $('#f-title').value = t?.title || ''; $('#f-url').value = t?.url || ''; $('#f-desc').value = t?.description || '';
    $('#f-action').value = t?.actionLabel || ''; $('#f-done').value = t?.doneLabel || '';
    $('#f-enabled').checked = t ? t.enabled : true;
    $('#f-icon-url').value = /^https:/i.test(chosenIcon) ? chosenIcon : '';
    renderPicker(); dlg.showModal(); $('#f-title').focus();
  }
  $('#add').addEventListener('click', () => openDialog(null));
  $('#cancel').addEventListener('click', () => dlg.close());
  $('#picker').addEventListener('click', (e) => { const b = e.target.closest('button[data-icon]'); if (!b) return; chosenIcon = b.dataset.icon; $('#f-icon-url').value = ''; renderPicker(); });
  $('#f-icon-url').addEventListener('input', (e) => { if (e.target.value.trim()) { chosenIcon = e.target.value.trim(); renderPicker(); } });
  $('#task-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {
      title: $('#f-title').value, url: $('#f-url').value, description: $('#f-desc').value,
      actionLabel: $('#f-action').value || 'Open', doneLabel: $('#f-done').value || "I've done it",
      icon: $('#f-icon-url').value.trim() || chosenIcon, enabled: $('#f-enabled').checked,
    };
    try {
      await busy($('#save'), () => editing ? api(`/api/admin/tasks/${editing.id}`, 'PUT', body) : api('/api/admin/tasks', 'POST', body));
      dlg.close(); toast(editing ? 'Task saved.' : 'Task added.', 'success');
      await Promise.all([loadTasks(), loadStats()]);
    } catch (err) { toast(err.message, 'error'); }
  });

  /* settings */
  const S = { headline: '#s-headline', subtitle: '#s-subtitle', site_name: '#s-site', code_prefix: '#s-prefix', code_length: '#s-len', min_seconds: '#s-wait', max_codes_per_ip: '#s-ip' };
  async function loadSettings() { const { settings } = await api('/api/admin/settings'); for (const [k, sel] of Object.entries(S)) $(sel).value = settings[k]; }
  $('#settings').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {}; for (const [k, sel] of Object.entries(S)) body[k] = $(sel).value;
    try { await busy(e.submitter, () => api('/api/admin/settings', 'PUT', body)); toast('Settings saved.', 'success'); }
    catch (err) { toast(err.message, 'error'); }
  });

  /* codes */
  async function loadCodes() {
    const { codes } = await api('/api/admin/codes');
    $('#codes').innerHTML = codes.length
      ? `<table><thead><tr><th>Code</th><th>Issued</th></tr></thead><tbody>${codes.map((c) => `<tr><td>${esc(c.code)}</td><td>${new Date(c.createdAt).toLocaleString()}</td></tr>`).join('')}</tbody></table>`
      : '<p style="padding:18px;color:var(--muted);margin:0">No codes issued yet.</p>';
  }
  $('#reload-codes').addEventListener('click', async (e) => { await busy(e.currentTarget, () => Promise.all([loadCodes(), loadStats()])); });

  api('/api/admin/me').then(showApp).catch(showLogin);
})();
