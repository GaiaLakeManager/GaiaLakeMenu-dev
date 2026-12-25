/* Gaia Lake Menu — Admin "Guest Codes" tab (v3.0.9). Loaded by admin.html after config.js.
   Reads/writes the private guestlogin.json directly with the admin's Google sign-in (the guest page never reads it). */
const GC = { data:null, q:'', edit:null, hist:{} };
const GC_CH = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';           // no 0/O, 1/I/L
const GC_CUT = '09:00', GC_PLAN = { RO:'Room Only', BB:'Bed & Breakfast', HB:'Half Board', FB:'Full Board' };
const GC_MEALS = { RO:[], BB:['B'], HB:['B','D'], FB:['B','L','D'] };
const gcCatMeal = k => k.meal !== undefined ? k.meal : (k.bfOnly !== undefined ? (k.bfOnly ? 'B' : '') : (k.bbIncluded ? 'B' : ''));
const gcToday = () => new Date().toLocaleDateString('en-CA', { timeZone:'Asia/Colombo' });
const gcNow = () => new Date().toLocaleTimeString('en-GB', { timeZone:'Asia/Colombo', hour:'2-digit', minute:'2-digit', hour12:false });
const gcEl = id => document.getElementById(id);

function gcFixedHtml(basis, sel){                                   // plan categories that can be flipped to "set meal"
  const cats = ((typeof state !== 'undefined' && state.categories) || []).filter(k => (GC_MEALS[basis] || []).includes(gcCatMeal(k)));
  return cats.length ? cats.map(k => `<label style="display:inline-flex;align-items:center;gap:6px;margin:4px 14px 4px 0;font-weight:500;"><input type="checkbox" class="gfFix" value="${esc(k.id)}" ${(sel || []).includes(k.id) ? 'checked' : ''} style="width:auto;"> ${esc(k.name)}</label>`).join('')
    : `<span class="hint">${basis === 'RO' ? 'Room Only has no included meals — the whole menu is orderable.' : 'No categories are set to Breakfast, Lunch or Dinner in Admin → Categories ("Served at"), so there is nothing to mark as a set meal.'}</span>`;
}
function gcCode(taken){
  for (;;){
    let c = ''; const b = new Uint8Array(12); crypto.getRandomValues(b);
    for (const x of b){ if (x < 248 && c.length < 6) c += GC_CH[x % 31]; }          // 248 = 31 × 8, so no bias
    if (c.length === 6 && !taken.has(c)) return c;
  }
}
function gcTaken(list){ const s = new Set(); list.forEach(g => { s.add(g.code); (g.history || []).forEach(h => { if (h.old) s.add(h.old); if (h.new) s.add(h.new); }); }); return s; }
const gcCreated = g => g.created || ((g.history || []).find(h => h.type === 'created') || {}).date || '';
function gcStatus(g){
  if (g.revoked) return 'Revoked';
  const d = gcToday(); return (d > g.checkout || (d === g.checkout && gcNow() >= GC_CUT)) ? 'Expired' : 'Active';
}
const gcOld = list => list.filter(g => gcStatus(g) !== 'Active');
function gcPhone(s){ let p = String(s || '').replace(/[\s\-().]/g, ''); if (p.startsWith('00')) p = '+' + p.slice(2); return /^\+\d{8,15}$/.test(p) ? p : ''; }

async function gcLoad(){
  const box = gcEl('gcBody');
  if (!CONFIG.GUESTLOGIN_FILE_ID){ box.innerHTML = '<div class="panel-box"><p class="hint">Guest login file is not connected yet. Add <code>GUESTLOGIN_FILE_ID</code> to <code>config.js</code> (the file ID shown in the Apps Script log after running <code>setupGuestLoginTest</code>).</p></div>'; return; }
  box.innerHTML = '<p class="hint">Loading guest codes…</p>';
  try{ GC.data = await downloadJsonFile(CONFIG.GUESTLOGIN_FILE_ID); if (!Array.isArray(GC.data.guests)) GC.data.guests = []; GC.data.guests.forEach(g => { if (!g.id) g.id = uid(); }); gcRender(); }
  catch(e){ box.innerHTML = `<div class="panel-box"><p class="hint">Couldn't open the guest file: ${esc(e.message)}. Check that it is shared as Editor with your account.</p></div>`; }
}
/* Backups of guestlogin.json go into a "Backup" sub-folder of the private GuestLog folder (the live file stays alone in GuestLog):
   guestlogin-backup-daily-YYYY-MM-DD.json (newest 7 kept) and guestlogin-backup-weekly-W##.json (ISO week number, newest 4 kept). */
const gcBk = { done:{} };
function gcWeek(){ const d = new Date(gcToday() + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 4 - ((d.getUTCDay() + 6) % 7 + 1)); const y = Date.UTC(d.getUTCFullYear(), 0, 1); return String(Math.ceil(((d - y) / 86400000 + 1) / 7)).padStart(2, '0'); }
async function gcBackupFolder(parent){
  const q = encodeURIComponent(`'${parent}' in parents and name='Backup' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
  const hit = ((await (await driveFetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)`)).json()).files || [])[0]; if (hit) return hit.id;
  const r = await driveFetch('https://www.googleapis.com/drive/v3/files?fields=id', { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify({ name:'Backup', mimeType:'application/vnd.google-apps.folder', parents:[parent] }) });
  return (await r.json()).id;
}
async function gcBackup(snapshot){
  const tiers = [{ id:'daily', prefix:'guestlogin-backup-daily-', key:gcToday(), keep:7 }, { id:'weekly', prefix:'guestlogin-backup-weekly-', key:'W' + gcWeek(), keep:4 }];
  const due = tiers.filter(t => gcBk.done[t.id] !== t.key); if (!due.length) return 0;
  const meta = await (await driveFetch(`https://www.googleapis.com/drive/v3/files/${CONFIG.GUESTLOGIN_FILE_ID}?fields=parents`)).json();
  const parent = (meta.parents || [])[0]; if (!parent) throw new Error('guest file folder not found');
  const folder = await gcBackupFolder(parent), q = encodeURIComponent(`'${folder}' in parents and trashed=false`);
  const files = ((await (await driveFetch(`https://www.googleapis.com/drive/v3/files?q=${q}&pageSize=200&fields=files(id,name,createdTime)`)).json()).files || []);
  let made = 0;
  for (const t of due){
    const name = `${t.prefix}${t.key}.json`;
    if (!files.some(f => f.name === name)){ const id = await createJsonFile(folder, name, snapshot); files.push({ id:id, name:name, createdTime:new Date().toISOString() }); made++; }
    gcBk.done[t.id] = t.key;
    const mine = files.filter(f => f.name.startsWith(t.prefix)).sort((x, y) => String(y.createdTime).localeCompare(String(x.createdTime)));
    for (const old of mine.slice(t.keep)){ try{ await trashFile(old.id); }catch(e){} }
  }
  return made;
}
async function gcSave(mutate, okMsg){                         // re-reads the file first so two admins don't overwrite each other
  try{
    const fresh = await downloadJsonFile(CONFIG.GUESTLOGIN_FILE_ID); if (!Array.isArray(fresh.guests)) fresh.guests = [];
    fresh.guests.forEach(g => { if (!g.id) g.id = uid(); });
    const r0 = JSON.stringify(fresh);
    const r = mutate(fresh.guests); if (r === false) return false;
    try{ await gcBackup(JSON.parse(r0)); }catch(e){ toast('Backup of guest file failed: ' + e.message); }   // state before this change
    await updateJsonFile(CONFIG.GUESTLOGIN_FILE_ID, fresh); GC.data = fresh; GC.edit = null; gcRender(); if (okMsg) toast(okMsg); return true;
  }catch(e){ toast('Not saved: ' + e.message); return false; }
}
const gcLog = (g, type, extra) => { (g.history = g.history || []).push(Object.assign({ type:type, date:new Date().toISOString(), by:userEmail }, extra || {})); };

const gcToken = () => [...crypto.getRandomValues(new Uint8Array(20))].map(x => x.toString(16).padStart(2, '0')).join('');
const gcLinkMsg = g => `Welcome to Gaia Lake! Here is your menu: ${CONFIG.GUEST_MENU_URL.replace(/index\.html$/, '')}#k=${g.token}\nShare it with your group to choose your meals together.`;
const gcCodeMsg = g => `Your order code: ${g.code}\nPlease keep it private and do not share it until you have placed your first order. Only the phone used for that order can order afterwards.`;
async function gcShare(g, act){
  if (!g.token){ const t = gcToken(); if (!await gcSave(list => { const x = list.find(r => r.id === g.id); if (!x) return false; x.token = x.token || t; g.token = x.token; }, 'Link created')) return; }
  const text = /link/.test(act) ? gcLinkMsg(g) : gcCodeMsg(g);
  if (act.startsWith('wa')) window.open('https://wa.me/' + String(g.phone || '').replace(/\D/g, '') + '?text=' + encodeURIComponent(text), '_blank');
  else try{ await navigator.clipboard.writeText(text); toast('Copied'); }catch(e){ prompt('Copy this message:', text); }
}
function gcBlockInfo(g){                             // v3.3.1: the reason and Unblock button, only while something is blocked
  const b = g.blocks || {}, now = Date.now(), since = Date.parse(g.unblockAt || '') || 0;
  const on = k => b[k] && b[k].at > since && (!b[k].until || b[k].until > now);
  const t = k => new Date(b[k].until).toLocaleString('en-GB', { day:'numeric', month:'short', hour:'2-digit', minute:'2-digit' });
  const msg = [];
  if (on('order')) msg.push('Orders paused: more than 3 in 10 minutes');
  if (on('device')) msg.push('Device blocked: wrong codes, until ' + t('device'));
  if (on('link')) msg.push('Code entry paused until ' + t('link'));
  if (!msg.length) return '';
  const color = on('order') || on('device') ? '#c0392b' : '#d97706';
  return `<button class="btn btn-sm" data-gc="unblock" data-id="${g.id}" style="background:${color};border-color:${color};color:#fff">Unblock</button> <span style="color:${color};font-weight:600">${msg.join('. ')}</span>`;
}
function gcMessage(g){
  const img = (typeof state !== 'undefined' && state.profile && state.profile.waImage) ? state.profile.waImage + '\n\n' : '';   // picture link first, so WhatsApp shows it as the preview
  return img + `Welcome to ${(typeof state !== 'undefined' && state.profile && state.profile.name) || 'Gaia Lake'}! To view our menu and order meals, open ${CONFIG.GUEST_MENU_URL.replace(/index\.html$/, '')} and log in with your name, phone number and this code: ${g.code}\nYour code works until ${GC_CUT} AM on ${g.checkout}.`;
}

function gcRender(){
  const box = gcEl('gcBody'), all = GC.data.guests, q = GC.q.trim().toLowerCase();
  const list = all.filter(g => !q || [g.name, g.phone, g.code, g.room, g.groupLabel].join(' ').toLowerCase().includes(q))
    .sort((a, b) => gcCreated(b).localeCompare(gcCreated(a)));                       // newest added first
  const on = (state.settings || {}).requireGuestLogin === true;
  box.innerHTML = `<div class="panel-box"><div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
      <label class="switch"><input type="checkbox" id="gcReq" ${on ? 'checked' : ''}><span class="slider"></span></label>
      <span><strong>Require guest login</strong><br><span class="hint">On: guests must log in with name, phone and code to view the menu and order. Off: the menu stays open as before. Applies at once, no redeploy.</span></span></div></div>
    <div class="panel-box"><div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
      <button class="btn btn-primary" id="gcAdd">+ Add guest</button>
      <button class="btn btn-sm" id="gcBkNow" title="Save a backup copy of the guest list now">Back up now</button>
      <input id="gcSearch" placeholder="Search name, phone, code, room…" value="${esc(GC.q)}" style="flex:1;min-width:180px;padding:9px 12px;border:1px solid var(--line);border-radius:10px;background:var(--panel);color:var(--ink);">
      ${gcOld(all).length ? `<button class="btn btn-sm btn-danger" id="gcClean">Delete all expired / revoked (${gcOld(all).length})</button>` : ''}
      <span class="hint">${list.length} of ${all.length}</span></div></div>
    ${GC.edit ? gcForm(GC.edit) : ''}
    ${list.map(gcCard).join('') || '<p class="hint">No guests yet.</p>'}`;
  gcEl('gcReq').onchange = async e => { state.settings.requireGuestLogin = e.target.checked; try{ await persist(false); toast(e.target.checked ? 'Guest login is now required' : 'Guest login is off — menu is open'); }catch(x){ toast('Not saved: ' + x.message); } };
  gcEl('gcAdd').onclick = () => { GC.edit = { id:'', group:false, basis:'BB', checkin:gcToday(), checkout:'' }; gcRender(); gcEl('gcForm').scrollIntoView({ behavior:'smooth' }); };
  gcEl('gcBkNow').onclick = async () => {
    try{ toast('Backing up…'); gcBk.done = {}; const n = await gcBackup(await downloadJsonFile(CONFIG.GUESTLOGIN_FILE_ID)); toast(n ? 'Backup saved in the GuestLog → Backup folder' : "Today's backups already exist"); }
    catch(e){ toast('Backup failed: ' + e.message); }
  };
  if (gcEl('gcClean')) gcEl('gcClean').onclick = async () => {
    const n = gcOld(GC.data.guests).length;
    if (!confirm('Permanently delete ' + n + ' expired or revoked guest record(s)? Active guests are not touched. This cannot be undone.')) return;
    await gcSave(list => { for (let i = list.length - 1; i >= 0; i--) if (gcStatus(list[i]) !== 'Active') list.splice(i, 1); }, n + ' record(s) deleted');
  };
  gcEl('gcSearch').oninput = e => { GC.q = e.target.value; const p = e.target.selectionStart; gcRender(); const s = gcEl('gcSearch'); s.focus(); s.setSelectionRange(p, p); };
  if (GC.edit) gcWireForm();
  box.querySelectorAll('[data-gc]').forEach(b => b.onclick = () => gcAct(b.dataset.gc, b.dataset.id));
}

function gcCard(g){
  const st = gcStatus(g), col = st === 'Active' ? '#2e7d32' : st === 'Expired' ? '#8a6d00' : '#c0392b';
  const where = g.group ? '👥 ' + esc(g.groupLabel || 'Group') : '🛏 ' + esc(g.room || '—');
  const h = (g.history || []).slice().reverse();
  return `<div class="panel-box" style="padding:14px 16px;">
    <div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:center;">
      <div><strong>${esc(g.name)}</strong>${g.demo ? ' <span class="hint" style="font-weight:800;color:#8a6d00;">DEMO</span>' : ''} <span class="hint">${esc(g.phone)}</span><br><span class="hint">${where} · ${GC_PLAN[g.basis] || esc(g.basis)} · ${esc(g.checkin || '—')} → ${esc(g.checkout)}</span></div>
      <div style="text-align:right;"><code style="font-size:1.2rem;letter-spacing:.2em;font-weight:800;">${esc(g.code)}</code><br><span style="font-size:.78rem;font-weight:800;color:${col};">${st}</span>${g.device ? ' <span class="hint">· device locked</span>' : ''}</div></div>
    <div class="btn-row" style="margin-top:10px;flex-wrap:wrap;">
      <button class="btn btn-sm" data-gc="cplink" data-id="${g.id}">Copy link</button>
      <button class="btn btn-sm" data-gc="cpcode" data-id="${g.id}">Copy code</button>
      <button class="btn btn-sm" data-gc="walink" data-id="${g.id}">WhatsApp link</button>
      <button class="btn btn-sm" data-gc="wacode" data-id="${g.id}">WhatsApp code</button>
      ${g.phone ? `<button class="btn btn-sm" data-gc="copy" data-id="${g.id}">Copy login message</button>` : ''}
      ${gcBlockInfo(g)}
      <button class="btn btn-sm" data-gc="edit" data-id="${g.id}">Edit</button>
      <button class="btn btn-sm" data-gc="regen" data-id="${g.id}">New code</button>
      ${g.device ? `<button class="btn btn-sm" data-gc="unlock" data-id="${g.id}">Clear device lock</button>` : ''}
      <button class="btn btn-sm ${g.revoked ? '' : 'btn-danger'}" data-gc="revoke" data-id="${g.id}">${g.revoked ? 'Reactivate' : 'Revoke'}</button>
      <button class="btn btn-sm" data-gc="hist" data-id="${g.id}">History (${h.length})</button>
      <button class="btn btn-sm btn-danger" data-gc="del" data-id="${g.id}">Delete</button></div>
    ${GC.hist[g.id] ? `<div class="hint" style="margin-top:10px;">${h.map(x => `${esc(new Date(x.date).toLocaleString('en-GB', { timeZone:'Asia/Colombo' }))} — ${esc(x.type)}${x.old ? ': ' + esc(x.old) + ' → ' + esc(x.new) : ''} · ${esc(x.by || '')}`).join('<br>') || 'No history yet.'}</div>` : ''}</div>`;
}

function gcForm(e){
  const rooms = ((state.settings || {}).rooms || []), isNew = !e.id;
  return `<div class="panel-box" id="gcForm"><h3>${isNew ? 'Add guest' : 'Edit guest'}</h3>
    <div class="field-row"><div class="field"><label>Guest name</label><input id="gfName" value="${esc(e.name || '')}"></div>
      <div class="field"><label>Phone (optional, with country code)</label><input id="gfPhone" placeholder="+94771234567" value="${esc(e.phone || '')}"></div></div>
    <div class="field-row"><div class="field"><label>Check-in date</label><input type="date" id="gfIn" value="${esc(e.checkin || '')}"></div>
      <div class="field"><label>Check-out date</label><input type="date" id="gfOut" value="${esc(e.checkout || '')}"></div></div>
    <div class="field-row"><div class="field"><label>Booking basis</label><select id="gfBasis">${Object.keys(GC_PLAN).map(k => `<option value="${k}" ${e.basis === k ? 'selected' : ''}>${k} — ${GC_PLAN[k]}</option>`).join('')}</select></div>
      <div class="field"><label>Booking type</label><select id="gfType"><option value="0" ${e.group ? '' : 'selected'}>Individual</option><option value="1" ${e.group ? 'selected' : ''}>Group</option></select></div></div>
    <div class="field"><label><input type="checkbox" id="gfDemo" ${e.demo ? 'checked' : ''}> Demo guest <span class="hint">— for showing the menu to management. Orders are checked as normal but are never sent to the kitchen or saved.</span></label></div>
    <div class="field" id="gfCodeF" style="${e.demo ? '' : 'display:none'}"><label>Login code <span class="hint">(demo guests only — choose 4 to 8 letters or numbers; real guests always get a random code)</span></label><input id="gfCode" maxlength="8" placeholder="e.g. GAIA99" value="${esc(e.demo ? (e.code || '') : '')}" style="text-transform:uppercase"></div>
    <div class="field" id="gfRoomF" style="${e.group ? 'display:none' : ''}"><label>Room / villa</label><input id="gfRoom" list="gfRooms" value="${esc(e.room || '')}"><datalist id="gfRooms">${rooms.map(r => `<option value="${esc(r)}">`).join('')}</datalist></div>
    <div class="field" id="gfGroupF" style="${e.group ? '' : 'display:none'}"><label>Group name</label><input id="gfGroup" placeholder="e.g. Hodgson Group" value="${esc(e.groupLabel || '')}"></div>
    <div class="field"><label>Set meals for this guest <span class="hint">(optional — tick a meal only when the kitchen serves this guest a fixed set meal instead of letting them choose; that category is then hidden from ordering and the guest sees "set menu — no selection needed")</span></label><div id="gfFixed">${gcFixedHtml(e.basis || 'BB', e.fixed)}</div></div>
    <p class="hint" id="gfErr" style="color:var(--danger);display:none;"></p>
    <div class="btn-row" style="margin-top:12px;"><button class="btn btn-primary" id="gfSave">${isNew ? 'Save & generate code' : 'Save changes'}</button><button class="btn" id="gfCancel">Cancel</button></div></div>`;
}
function gcWireForm(){
  const e = GC.edit, err = t => { const x = gcEl('gfErr'); x.textContent = t; x.style.display = t ? 'block' : 'none'; };
  gcEl('gfType').onchange = ev => { gcEl('gfRoomF').style.display = ev.target.value === '1' ? 'none' : ''; gcEl('gfGroupF').style.display = ev.target.value === '1' ? '' : 'none'; };
  gcEl('gfDemo').onchange = ev => { gcEl('gfCodeF').style.display = ev.target.checked ? '' : 'none'; };
  gcEl('gfBasis').onchange = ev => { gcEl('gfFixed').innerHTML = gcFixedHtml(ev.target.value, []); };
  gcEl('gfCancel').onclick = () => { GC.edit = null; gcRender(); };
  gcEl('gfSave').onclick = async () => {
    const d = { name:gcEl('gfName').value.trim().replace(/\s+/g, ' '), phone:gcPhone(gcEl('gfPhone').value), checkin:gcEl('gfIn').value, checkout:gcEl('gfOut').value,
      basis:gcEl('gfBasis').value, group:gcEl('gfType').value === '1', room:gcEl('gfRoom').value.trim(), groupLabel:gcEl('gfGroup').value.trim() };
    d.fixed = [...document.querySelectorAll('.gfFix:checked')].map(x => x.value);
    d.demo = gcEl('gfDemo').checked; const custom = d.demo ? gcEl('gfCode').value.trim().toUpperCase() : '';
    if (custom && !/^[A-Z0-9]{4,8}$/.test(custom)) return err('The demo login code must be 4 to 8 letters or numbers.');
    if (d.name.length < 2 || d.name.length > 60) return err('Please enter the guest name.');
    if (!d.phone && gcEl('gfPhone').value.trim()) return err('Phone must include the country code, e.g. +94771234567 (8 to 15 digits).');
    if (!d.checkin || !d.checkout) return err('Please set the check-in and check-out dates.');
    if (d.checkout < d.checkin) return err('Check-out cannot be before check-in.');
    if (!e.id && d.checkout < gcToday()) return err('Check-out date is already in the past.');
    if (d.group ? !d.groupLabel : !d.room) return err(d.group ? 'Please enter the group name.' : 'Please choose the room / villa.');
    if (d.group) d.room = ''; else d.groupLabel = '';
    err(''); gcEl('gfSave').disabled = true;
    let made = '';
    const ok = await gcSave(list => {
      if (e.id){ const g = list.find(x => x.id === e.id); if (!g) { toast('That guest no longer exists.'); return false; } const wasDemo = !!g.demo; Object.assign(g, d); gcLog(g, 'edited');
        if (custom && custom !== String(g.code).toUpperCase()){ if (gcTaken(list).has(custom)){ toast('That login code is already used.'); return false; } const old = g.code; g.code = custom; delete g.device; gcLog(g, 'code changed', { old:old, new:custom }); }
        else if (wasDemo && !d.demo){ const old = g.code; g.code = gcCode(gcTaken(list)); gcLog(g, 'code changed', { old:old, new:g.code }); } }   // no longer a demo guest: back to a random code
      else { if (custom && gcTaken(list).has(custom)){ toast('That login code is already used.'); return false; }
        const g = Object.assign({ id:uid(), code:custom || gcCode(gcTaken(list)), token:gcToken(), created:new Date().toISOString(), revoked:false, history:[] }, d); gcLog(g, 'created'); list.push(g); made = g.code; }
    }, e.id ? 'Guest updated' : 'Saved');
    if (ok && made) alert('Guest code: ' + made + '\n\nUse the link and code buttons on the guest card to send them.'); else if (!ok && gcEl('gfSave')) gcEl('gfSave').disabled = false;
  };
}

async function gcAct(act, id){
  const g = GC.data.guests.find(x => x.id === id); if (!g) return;
  if (/^(cp|wa)(link|code)$/.test(act)) return gcShare(g, act);
  if (act === 'unblock') return gcSave(list => { const x = list.find(r => r.id === id); if (!x) return false; x.unblockAt = new Date().toISOString(); delete x.blocks; gcLog(x, 'unblocked'); }, 'Unblocked');
  if (act === 'copy'){ try{ await navigator.clipboard.writeText(gcMessage(g)); toast('Message copied'); }catch(e){ prompt('Copy this message:', gcMessage(g)); } }
  else if (act === 'wa'){ window.open('https://wa.me/' + g.phone.replace(/\D/g, '') + '?text=' + encodeURIComponent(gcMessage(g)), '_blank'); }
  else if (act === 'edit'){ GC.edit = Object.assign({}, g); gcRender(); gcEl('gcForm').scrollIntoView({ behavior:'smooth' }); }
  else if (act === 'hist'){ GC.hist[id] = !GC.hist[id]; gcRender(); }
  else if (act === 'regen'){
    if (!confirm('Create a new code for ' + g.name + '? The old code stops working immediately.')) return;
    let n = ''; await gcSave(list => { const x = list.find(r => r.id === id); if (!x) return false; const old = x.code; n = gcCode(gcTaken(list)); x.code = n; delete x.device; gcLog(x, 'regenerated', { old:old, new:n }); }, 'New code created');
    if (n) alert('New code for ' + g.name + ': ' + n);
  }
  else if (act === 'revoke'){
    if (!g.revoked && !confirm('Revoke the code for ' + g.name + '? Login stops working immediately.')) return;
    await gcSave(list => { const x = list.find(r => r.id === id); if (!x) return false; x.revoked = !x.revoked; gcLog(x, x.revoked ? 'revoked' : 'reactivated'); }, g.revoked ? 'Reactivated' : 'Revoked');
  }
  else if (act === 'del'){
    const live = gcStatus(g) === 'Active';
    if (!confirm('Permanently delete ' + g.name + ' (' + g.code + ')?' + (live ? '\n\nThis guest is still ACTIVE — they will no longer be able to log in or order.' : '') + '\n\nThis cannot be undone.')) return;
    await gcSave(list => { const i = list.findIndex(r => r.id === id); if (i < 0) return false; list.splice(i, 1); }, 'Guest deleted');
  }
  else if (act === 'unlock'){ await gcSave(list => { const x = list.find(r => r.id === id); if (!x) return false; delete x.device; gcLog(x, 'device lock cleared'); }, 'Device lock cleared'); }
}
function gcOpen(){ gcLoad(); }
