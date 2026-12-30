'use strict';
const app = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LEVELS = { PLE: 'Primary (PLE)', UCE: 'O-Level (UCE)', UACE: 'A-Level (UACE)', University: 'University' };
const MAX_SIZE = 20 * 1024 * 1024;
let config = { levels: ['University'], faculties: [] };

async function api(url, opts = {}) {
  const res = await fetch(url, { credentials: 'same-origin', ...opts });
  let data = null;
  try { data = await res.json(); } catch (_) { /* no body */ }
  if (!res.ok) throw new Error((data && data.error) || 'Something went wrong. Try again.');
  return data;
}
const jsonOpts = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const params = () => new URLSearchParams(location.hash.split('?')[1] || '');
const fmtSize = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
const fmtDate = (s) => new Date(s).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const options = (list, sel) => list.map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(sel) ? ' selected' : ''}>${esc(l)}</option>`).join('');

let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}
function view(html, raw = false) {
  app.innerHTML = raw ? html : `<div class="wrap page">${html}</div>`;
  window.scrollTo(0, 0);
}
const fail = (e) => view(`<div class="msg err" role="alert">${esc(e.message)}</div>`);

/* ---------- Saved papers (kept in this browser only) ---------- */
const SAVED_KEY = 'pv_saved';
const getSaved = () => { try { const v = JSON.parse(localStorage.getItem(SAVED_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (_) { return []; } };
const isSaved = (id) => getSaved().some((p) => p.id === Number(id));
function updateSavedBadge() {
  const n = getSaved().length, el = document.getElementById('savedCount');
  if (el) { el.textContent = n; el.hidden = !n; }
}
function toggleSaved(p) {
  const list = getSaved(), i = list.findIndex((x) => x.id === Number(p.id));
  if (i >= 0) list.splice(i, 1);
  else list.unshift({ id: Number(p.id), title: p.title, faculty: p.faculty, subject: p.subject, year: p.year, level: p.level, institution: p.institution || '' });
  try { localStorage.setItem(SAVED_KEY, JSON.stringify(list.slice(0, 100))); } catch (_) { /* storage blocked */ }
  updateSavedBadge();
  return i < 0;
}

/* ---------- Cards and rows ---------- */
const seen = new Map();
const tone = (f) => 't' + (Math.max(0, config.faculties.indexOf(f)) % 8);
const card = (p) => {
  seen.set(Number(p.id), p);
  const on = isSaved(p.id);
  return `<article class="card ${tone(p.faculty)}">
  <a class="cardlink" href="#/paper/${p.id}">
    <div class="cover"><span class="yr">${p.year}</span><span class="cu">${esc(p.subject)}</span></div>
    <div class="cbody"><h3>${esc(p.title)}</h3>
    <p class="meta"><span>${esc(config.levels.length > 1 ? LEVELS[p.level] : (p.faculty || 'University'))}</span>${p.downloads != null ? `<span>${p.downloads} download${p.downloads === 1 ? '' : 's'}</span>` : ''}</p></div>
  </a>
  <button class="save${on ? ' on' : ''}" type="button" data-save="${p.id}" aria-pressed="${on}" aria-label="Save this paper">${on ? '&#9829;' : '&#9825;'}</button>
</article>`;
};
const row = (title, papers, more) => `<section class="rowsec">
  <div class="rowhead"><h2>${esc(title)}</h2>${more ? `<a class="more" href="${more}">View more</a>` : ''}</div>
  <div class="rowwrap"><button class="arr l" type="button" data-scroll="-1" aria-label="Scroll left">&#8249;</button>
  <div class="rail">${papers.map(card).join('')}</div>
  <button class="arr r" type="button" data-scroll="1" aria-label="Scroll right">&#8250;</button></div></section>`;
const waUrl = (text) => 'https://wa.me/?text=' + encodeURIComponent(text);

document.addEventListener('click', (e) => {
  const s = e.target.closest('button[data-save]');
  if (s) {
    const p = seen.get(Number(s.dataset.save)); if (!p) return;
    const on = toggleSaved(p);
    s.classList.toggle('on', on); s.setAttribute('aria-pressed', String(on)); s.innerHTML = on ? '&#9829;' : '&#9825;';
    toast(on ? 'Saved to your list' : 'Removed from your list');
    if (location.hash.startsWith('#/saved')) savedPage();
    return;
  }
  const a = e.target.closest('button[data-scroll]');
  if (a) { const rail = a.parentElement.querySelector('.rail'); rail.scrollBy({ left: Number(a.dataset.scroll) * rail.clientWidth * 0.85, behavior: 'smooth' }); }
});

/* ---------- Pages ---------- */
async function home() {
  const saved = getSaved();
  const shareText = 'Past papers for university students, free: ' + location.origin;
  view(`<section class="hero"><div class="wrap">
    <p class="kicker">Free for university students</p>
    <h1>Find the past paper you need before exam day.</h1>
    <form class="search" id="hs"><input name="q" aria-label="Search papers" placeholder="Search a course unit, title or university"><button>Search</button></form>
    <div class="chips" aria-label="Browse by faculty">${config.faculties.map((f) => `<a class="chip" href="#/browse?faculty=${encodeURIComponent(f)}">${esc(f.replace(' and ', ' & '))}</a>`).join('')}</div>
  </div></section>
  <div class="wrap page"><div id="rows"><div class="empty">Loading papers…</div></div>
    <div class="sharebar"><span>Know someone with an exam coming up?</span>
    <a class="btn wa" target="_blank" rel="noopener" href="${esc(waUrl(shareText))}">Share on WhatsApp</a></div></div>`, true);
  document.getElementById('hs').onsubmit = (e) => {
    e.preventDefault();
    location.hash = '#/browse?' + new URLSearchParams({ q: e.target.q.value.trim() });
  };
  try {
    const [recent, ...byFaculty] = await Promise.all([
      api('/api/papers'),
      ...config.faculties.map((f) => api('/api/papers?faculty=' + encodeURIComponent(f))),
    ]);
    let html = '';
    if (saved.length) html += row('Your saved papers', saved.slice(0, 12), '#/saved');
    if (recent.papers.length) html += row('Recently added', recent.papers, '#/browse');
    config.faculties.forEach((f, i) => {
      if (byFaculty[i].papers.length) html += row(f, byFaculty[i].papers, '#/browse?faculty=' + encodeURIComponent(f));
    });
    document.getElementById('rows').innerHTML = html || '<div class="empty">The vault is empty. <a href="#/upload">Upload the first paper.</a></div>';
  } catch (e) { document.getElementById('rows').innerHTML = `<div class="msg err">${esc(e.message)}</div>`; }
}

async function browse() {
  const sp = params();
  let meta;
  try { meta = await api('/api/meta'); } catch (e) { return fail(e); }
  view(`<h1>Browse papers</h1>
  <form id="f" class="filters">
    <input name="q" value="${esc(sp.get('q') || '')}" aria-label="Search" placeholder="Search title, subject or school">
    ${config.levels.length > 1 ? `<select name="level" aria-label="Level"><option value="">All levels</option>${options(config.levels.map((k) => [k, LEVELS[k]]), sp.get('level'))}</select>` : ''}
    <select name="faculty" aria-label="Faculty"><option value="">All faculties</option>${options(config.faculties.map((f) => [f, f]), sp.get('faculty'))}</select>
    <select name="subject" aria-label="Subject"><option value="">All subjects</option>${options(meta.subjects.map((s) => [s.subject, s.subject]), sp.get('subject'))}</select>
    <select name="year" aria-label="Year"><option value="">All years</option>${options(meta.years.map((y) => [y, y]), sp.get('year'))}</select>
    <button>Apply</button></form><div id="res">Loading…</div>`);
  const form = document.getElementById('f');
  const apply = () => {
    const p = new URLSearchParams();
    new FormData(form).forEach((v, k) => { if (String(v).trim()) p.set(k, String(v).trim()); });
    location.hash = '#/browse?' + p;
  };
  form.onsubmit = (e) => { e.preventDefault(); apply(); };
  form.querySelectorAll('select').forEach((s) => (s.onchange = apply));
  try {
    const d = await api('/api/papers?' + sp);
    const link = (n) => { const p = new URLSearchParams(sp); p.set('page', n); return '#/browse?' + p; };
    document.getElementById('res').innerHTML = d.papers.length
      ? `<p class="meta">${d.total} paper${d.total === 1 ? '' : 's'} found</p><div class="grid">${d.papers.map(card).join('')}</div>
         <div class="pager">${d.page > 1 ? `<a class="btn ghost small" href="${link(d.page - 1)}">Previous</a>` : ''}
         <span class="meta">Page ${d.page} of ${d.pages}</span>
         ${d.page < d.pages ? `<a class="btn ghost small" href="${link(d.page + 1)}">Next</a>` : ''}</div>`
      : '<div class="empty">No papers match these filters. Clear a filter or <a href="#/upload">upload one</a>.</div>';
  } catch (e) { document.getElementById('res').innerHTML = `<div class="msg err">${esc(e.message)}</div>`; }
}

async function detail(id) {
  try {
    const p = await api('/api/papers/' + id);
    seen.set(Number(p.id), p);
    const share = `${p.title} (${p.subject}, ${p.year}) on PaperVault (Uni): ${location.origin}/#/paper/${p.id}`;
    view(`<a href="#/browse">Back to papers</a>
    <h1 style="margin-top:1rem">${esc(p.title)}</h1>
    <div class="facts">${config.levels.length > 1 ? `<span><b>${esc(LEVELS[p.level])}</b></span>` : ''}${p.faculty ? `<span><b>${esc(p.faculty)}</b></span>` : ''}<span><b>${esc(p.subject)}</b></span><span>Year <b>${p.year}</b></span>
      ${p.institution ? `<span>${esc(p.institution)}</span>` : ''}<span>${fmtSize(p.size)}</span><span>${p.downloads} download${p.downloads === 1 ? '' : 's'}</span>
      <span>Added ${fmtDate(p.created_at)}</span></div>
    ${p.status !== 'approved' ? `<div class="msg err">This paper is ${esc(p.status)} and only visible to admins.</div>` : ''}
    ${p.description ? `<p>${esc(p.description)}</p>` : ''}
    <div class="actions"><a class="btn" href="/api/papers/${p.id}/file?download=1">Download PDF</a>
      <button class="ghost" id="sv" type="button"></button>
      <a class="btn wa" target="_blank" rel="noopener" href="${esc(waUrl(share))}">Share on WhatsApp</a></div>
    <iframe class="pdf" title="Preview of ${esc(p.title)}" src="/api/papers/${p.id}/file#view=FitH"></iframe>`);
    const sv = document.getElementById('sv');
    const paint = () => { sv.textContent = isSaved(p.id) ? 'Saved (tap to remove)' : 'Save paper'; };
    paint();
    sv.onclick = () => { const on = toggleSaved(p); paint(); toast(on ? 'Saved to your list' : 'Removed from your list'); };
  } catch (e) { fail(e); }
}

function savedPage() {
  const list = getSaved();
  view(`<h1>Saved papers</h1><p class="meta">Kept in this browser only. Clearing your browser data removes them.</p>
  ${list.length ? `<div class="grid" style="margin-top:1.25rem">${list.map(card).join('')}</div>`
    : '<div class="empty" style="margin-top:1.25rem">Nothing saved yet. Tap the heart on any paper to keep it here. <a href="#/browse">Browse papers</a></div>'}`);
}

function uploadPage() {
  const year = new Date().getFullYear();
  view(`<h1>Upload a paper</h1><p class="meta">PDF only, up to 20 MB. An admin reviews every paper before it is listed.</p>
  <form id="uf" class="form panel" novalidate>
    <div><label for="title">Title</label><input id="title" name="title" required maxlength="150" placeholder="Linear Modelling, End of Semester 1"></div>
    <div class="two">
      ${config.levels.length > 1 ? `<div><label for="level">Level</label><select id="level" name="level" required><option value="">Choose level</option>${options(config.levels.map((k) => [k, LEVELS[k]]))}</select></div>` : ''}<div><label for="faculty">Faculty</label><select id="faculty" name="faculty" required><option value="">Choose faculty</option>${options(config.faculties.map((f) => [f, f]))}</select></div>
      <div><label for="year">Exam year</label><input id="year" name="year" type="number" min="1950" max="${year}" required value="${year}"></div>
    </div>
    <div class="two">
      <div><label for="subject">Course unit</label><input id="subject" name="subject" required maxlength="80" list="subjects" placeholder="Linear Modelling"></div>
      <div><label for="institution">University <span class="hint">(optional)</span></label><input id="institution" name="institution" maxlength="120"></div>
    </div>
    <div><label for="description">Notes <span class="hint">(optional)</span></label><textarea id="description" name="description" maxlength="500" placeholder="Includes marking guide, scanned copy, and so on"></textarea></div>
    <div><label for="file">PDF file</label><input id="file" name="file" type="file" accept="application/pdf" required></div>
    <div id="out" role="status"></div>
    <div><button id="go">Upload paper</button></div>
  </form><datalist id="subjects"></datalist>`);
  api('/api/meta').then((m) => { document.getElementById('subjects').innerHTML = m.subjects.map((s) => `<option value="${esc(s.subject)}">`).join(''); }).catch(() => {});
  const form = document.getElementById('uf'), out = document.getElementById('out'), go = document.getElementById('go');
  const say = (cls, msg) => { out.innerHTML = `<div class="msg ${cls}">${esc(msg)}</div>`; };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = form.file.files[0];
    if (!form.title.value.trim() || !form.faculty.value || !form.subject.value.trim()) return say('err', 'Fill in the title, level and subject.');
    if (!f) return say('err', 'Choose a PDF to upload.');
    if (f.type !== 'application/pdf' && !/\.pdf$/i.test(f.name)) return say('err', 'Only PDF files are accepted.');
    if (f.size > MAX_SIZE) return say('err', 'That file is larger than 20 MB.');
    go.disabled = true; go.textContent = 'Uploading…'; out.innerHTML = '';
    try {
      const init = await api('/api/papers/init', jsonOpts('POST', {
        title: form.title.value, level: form.level ? form.level.value : '', faculty: form.faculty.value,
        subject: form.subject.value, year: form.year.value, institution: form.institution.value,
        description: form.description.value, size: f.size, originalName: f.name,
      }));
      let put;
      try { put = await fetch(init.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: f }); }
      catch (_) { throw new Error('Could not reach file storage. Check your connection and try again.'); }
      if (!put.ok) throw new Error('The file could not be saved to storage. Try again.');
      await api(`/api/papers/${init.id}/complete`, jsonOpts('POST', { token: init.token }));
      form.reset(); form.year.value = year;
      say('ok', 'Paper uploaded. It will appear in the vault once an admin approves it.');
    } catch (err) { say('err', err.message); }
    go.disabled = false; go.textContent = 'Upload paper';
  };
}

async function admin() {
  try { await api('/api/admin/me'); } catch (_) { return loginView(); }
  const tab = params().get('s') || 'pending';
  try {
    const d = await api('/api/admin/papers?status=' + tab);
    view(`<div class="row" style="border:0;background:none;padding:0"><h1>Moderation</h1><button class="ghost" id="lo">Log out</button></div>
    <div class="subtabs">${['pending', 'approved', 'rejected'].map((s) => `<a class="${s === tab ? 'on' : ''}" href="#/admin?s=${s}">${s[0].toUpperCase() + s.slice(1)} (${d.counts[s]})</a>`).join('')}</div>
    ${d.papers.length ? d.papers.map((p) => `<div class="row"><div><strong>${esc(p.title)}</strong>
      <p class="meta"><span>${esc(p.faculty || LEVELS[p.level])}</span><span>${esc(p.subject)}</span><span>${p.year}</span><span>${fmtSize(p.size)}</span><span>${fmtDate(p.created_at)}</span></p></div>
      <div class="acts"><a class="btn ghost" target="_blank" rel="noopener" href="/api/papers/${p.id}/file">View PDF</a>
      ${tab !== 'approved' ? `<button data-act="approved" data-id="${p.id}">Approve</button>` : ''}
      ${tab !== 'rejected' ? `<button class="ghost" data-act="rejected" data-id="${p.id}">Reject</button>` : ''}
      <button class="danger" data-act="delete" data-id="${p.id}">Delete</button></div></div>`).join('')
      : `<div class="empty">No ${tab} papers.</div>`}`);
    document.getElementById('lo').onclick = async () => { await api('/api/admin/logout', { method: 'POST' }); location.hash = '#/'; };
    app.onclick = async (e) => {
      const b = e.target.closest('button[data-act]'); if (!b) return;
      const { act, id } = b.dataset;
      try {
        if (act === 'delete') {
          if (!confirm('Delete this paper and its file permanently?')) return;
          await api('/api/admin/papers/' + id, { method: 'DELETE' }); toast('Deleted');
        } else { await api('/api/admin/papers/' + id, jsonOpts('PATCH', { status: act })); toast(act === 'approved' ? 'Approved' : 'Rejected'); }
        admin();
      } catch (err) { toast(err.message); }
    };
  } catch (e) { fail(e); }
}

function loginView() {
  view(`<h1>Admin login</h1><form id="lf" class="form panel">
    <div><label for="u">Username</label><input id="u" name="username" autocomplete="username" required></div>
    <div><label for="p">Password</label><input id="p" name="password" type="password" autocomplete="current-password" required></div>
    <div id="out" role="alert"></div><div><button>Log in</button></div></form>`);
  document.getElementById('lf').onsubmit = async (e) => {
    e.preventDefault();
    try { await api('/api/admin/login', jsonOpts('POST', { username: e.target.username.value, password: e.target.password.value })); admin(); }
    catch (err) { document.getElementById('out').innerHTML = `<div class="msg err">${esc(err.message)}</div>`; }
  };
}

/* ---------- Router ---------- */
const routes = [[/^#\/?$/, home], [/^#\/browse/, browse], [/^#\/paper\/(\d+)/, detail], [/^#\/saved/, savedPage], [/^#\/upload/, uploadPage], [/^#\/admin/, admin]];
function route() {
  app.onclick = null;
  const h = location.hash || '#/';
  updateSavedBadge();
  const base = '#/' + (h.split('?')[0].split('/')[1] || '');
  document.querySelectorAll('.bar nav a:not(.btn)').forEach((a) => a.classList.toggle('on', a.getAttribute('href') === (base === '#/paper' ? '#/browse' : base)));
  for (const [re, fn] of routes) { const m = h.match(re); if (m) return fn(...m.slice(1)); }
  view('<h1>Page not found</h1><p><a href="#/">Go to the home page</a></p>');
}
window.addEventListener('hashchange', route);
api('/api/config').then((c) => { config = c; }).catch(() => {}).finally(route);
