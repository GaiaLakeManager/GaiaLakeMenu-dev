/* Gaia Lake Menu — order receiver (Google Apps Script).
   Deploy: Deploy > New deployment > Web app > Execute as: Me, Who has access: Anyone.
   Script Properties (Project Settings): MENU_FILE_ID, ORDERS_FOLDER_ID, ORDER_EMAIL, TELEGRAM_TOKEN, TELEGRAM_CHAT, GUESTLOGIN_FILE_ID (v3.0; set by setupGuestLoginTest) */
function out(o){ return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function reject(msg){ return out({ ok:false, reject:true, error:msg }); }
function doGet(){ return out({ ok:true, service:'gaia-lake-orders' }); }
function killFlags(P){                                                     // v3.1.1 stop switch: { live:bool, dev:bool } from the menu file (cached 20 s)
  const cache = CacheService.getScriptCache(), c = cache.get('killflags');
  if (c){ try{ return JSON.parse(c); }catch(e){} }
  let k = { live:false, dev:false };
  try{
    const m = JSON.parse(DriveApp.getFileById(P.getProperty('MENU_FILE_ID')).getBlob().getDataAsString()), x = (m.settings || {}).kill || {};
    k = { live:!!(x.live && x.live.on), dev:!!(x.dev && x.dev.on) };
  }catch(err){ return k; }                                                 // cannot read the menu file: do not block (ordering needs it anyway)
  cache.put('killflags', JSON.stringify(k), 20); return k;
}
function doPost(e){
  try{
    const P = PropertiesService.getScriptProperties(), o = JSON.parse(e.postData.contents);
    if (killFlags(P)[o.env === 'dev' ? 'dev' : 'live']) return out({ ok:false, reject:true, killed:true, error:'404 – Page not found. The page you are looking for could not be found. It may have been moved or removed.' });   // v3.1.1 stop switch
    if (o.action === 'myorders') return myOrders(o, P);                    // v3.1.0 guest order history
    if (o.k && (o.action === 'check' || o.action === 'linkcode')) return linkLogin(o, P);   // v3.3.0 personal link
    if (o.action === 'login' || o.action === 'check') return guestLogin(o, P);   // v3.0 guest login (separate from ordering)
    if (o.website) return out({ ok:true, id:o.id });                       // hidden trap field filled = bot; pretend success
    if (!/^GL-[A-Z0-9]{6,10}$/.test(o.id || '')) return reject('Invalid order reference.');
    let name = String(o.name||'').trim(), room = String(o.room||'').trim(), phone = String(o.phone||'').replace(/[\s\-()]/g,'');
    if (name.length < 2 || name.length > 60) return reject('Please enter your name.');
    if (room.length < 1 || room.length > 40 || /[<>]/.test(room)) return reject('Please choose where you are staying.');
    if (!o.k && !/^\+?\d{7,15}$/.test(phone)) return reject('Please enter a valid phone number.');
    if (!Array.isArray(o.items) || !o.items.length || o.items.length > 40) return reject('The order is empty.');
    const lock = LockService.getScriptLock(); lock.waitLock(25000);       // a retry waits here until the first attempt has saved the order
    let rec;
    try{
    const folder = DriveApp.getFolderById(P.getProperty('ORDERS_FOLDER_ID'));
    if (folder.getFilesByName(o.id + '.json').hasNext()) return out({ ok:true, id:o.id });   // already received (retry)
    const menu = JSON.parse(DriveApp.getFileById(P.getProperty('MENU_FILE_ID')).getBlob().getDataAsString());
    const S = menu.settings || {};
    if (S.acceptingOrders === false) return reject('Ordering is paused right now — please call us.');
    let G = null;                                                          // login mode — the guest's own booking record is the source of truth
    if (S.requireGuestLogin === true || o.k){
      let rec;
      if (o.k){ rec = lkFind(P, o.k); if (!rec) return reject('This link is not valid. Please contact Gaia Lake.'); }
      else { const f = glFind(P, String(o.gc || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), glName(o.name), glPhone(o.phone));
        if (!f || !f.match || !glPhone(o.phone)) return reject('Your login is no longer valid. Please log in again.'); rec = f.rec; }
      const st = glState(rec); if (st !== 'ok') return reject(st === 'expired' ? 'Your login code has expired.' : 'Your login code is no longer active.');
      G = rec;
      const did = glDid(o);
      if (!G.demo){ if (did.length < 8) return reject('Your browser could not be identified. Please turn off private browsing and try again.'); if (G.device && G.device !== did) return reject(GL_DEVICE); }
      if (o.k && (G.demo || !G.device)){ const t = lkTry(P, G, did, o.gc); if (!t.ok) return reject(t.error); }
      name = G.name; if (glPhone(G.phone)) phone = '+' + glPhone(G.phone); room = G.group ? (G.groupLabel || 'Group') : (G.room || '');
      if (!/^\+?\d{7,15}$/.test(phone)) return reject('Please enter a valid phone number.');
    }
    const nowSL = Utilities.formatDate(new Date(), 'Asia/Colombo', 'HH:mm'), today = Utilities.formatDate(new Date(), 'Asia/Colombo', 'yyyy-MM-dd');
    const ask = true, slot = { B:S.breakfastTime || '07:30', L:S.lunchTime || '12:30', D:S.dinnerTime || '19:30' };
    const cutoff = S.sameDayCutoff || '19:00', openT = S.kitchenOpen || '06:00', lastT = S.lastDining || '21:00';
    const dayN = n => Utilities.formatDate(new Date(Date.now() + n * 86400000), 'Asia/Colombo', 'yyyy-MM-dd'), advOn = !!S.advanceOn, advCut = S.advanceCutoff || '20:00';
    const minDate = advOn ? (nowSL >= advCut ? dayN(2) : dayN(1)) : (nowSL >= cutoff ? dayN(1) : today);      // v3.2.0: advanceOn = orders must be placed by advCut the day before
    const dt = /^\d{4}-\d{2}-\d{2}$/, tm = /^\d{2}:\d{2}$/;
    const bbCats = new Set((menu.categories || []).filter(c => c.bbIncluded).map(c => c.id));
    const isGroup = G ? !!G.group : (S.groupLabels || []).some(g => String(g).trim().toLowerCase() === room.toLowerCase()), sitting = {}, MNAME = { B:'Breakfast', L:'Lunch', D:'Dinner' };   // group orders: one item per Breakfast/Lunch/Dinner sitting
    const hiddenCat = {}; (menu.categories || []).forEach(k => { if (k.active === false) hiddenCat[k.id] = 1; });   // v3.1.0: a hidden category's items cannot be ordered
    const catMeal = {}; (menu.categories || []).forEach(c => { const m = (c.meal !== undefined ? c.meal : (c.bfOnly !== undefined ? (c.bfOnly ? 'B' : '') : (c.bbIncluded ? 'B' : ''))); if (m) catMeal[c.id] = m; });   // category -> fixed meal (B/L/D)
    const planIncluded = G ? (GL_PLAN[G.basis] || []).length > 0 : !!o.planIncluded;   // Room Only: nothing included
    let total = 0, bbValue = 0;                                            // all amounts are USD
    const items = [];
    for (const it of o.items){                                             // prices always come from the live menu, never from the guest's device
      const d = (menu.dishes || []).find(x => x.active !== false && !hiddenCat[x.categoryId] && Number(x.code) === Number(it.c));
      if (!d) return reject('An item is no longer on the menu (#' + it.c + ').');
      const sub = it.s ? (d.subOptions || []).find(x => x.name === it.s) : null;
      if ((d.subOptions || []).length && !sub) return reject('Please choose an option for ' + d.name + '.');
      const unit = Number(((sub || d).price || {}).usd) || 0, q = Math.floor(Number(it.q));
      if (!(unit > 0)) return reject('The price of ' + d.name + ' is not available.');
      if (!(q >= 1 && q <= 50)) return reject('Invalid quantity.');
      let date = '', time = '', meal = '';
      if (ask){
        date = it.d || o.date;
        meal = catMeal[d.categoryId] || String(it.m || o.meal || '');   // a fixed-meal category is always served at that meal's time
        if (['B','L','D','T'].indexOf(meal) < 0) return reject('Please choose Breakfast, Lunch, Dinner or a specific time.');
        time = meal === 'T' ? (it.t || o.time) : slot[meal];                // Specific time = the guest's clock time; otherwise the meal's reference time
        if (!dt.test(date || '') || !tm.test(time || '') || date < today) return reject('Please check the dining date and time.');
        if (date < minDate) return reject(advOn ? 'Orders must be placed by ' + advCut + ' the day before. Please choose ' + minDate + ' or a later date.' : 'Same-day orders are closed for today. Please choose tomorrow or a later date.');
        if (catMeal[d.categoryId] && date === today && nowSL >= slot[catMeal[d.categoryId]]) return reject('Today\u2019s ' + MNAME[catMeal[d.categoryId]] + ' time (' + slot[catMeal[d.categoryId]] + ') has passed. Please choose tomorrow or a later date.');
        if (meal === 'T' && (time < openT || time > lastT)) return reject('A specific time must be between ' + openT + ' and ' + lastT + '. For any other time, please add a note.');
        if (meal === 'T' && date === today && time < nowSL) return reject('That time has already passed today. Please choose a later time or another date.');
        if (G){                                                            // login mode: stay window and set-menu rules
          if (G.checkin && date < G.checkin) return reject('Please choose a date from your check-in date (' + G.checkin + ').');
          if (date > G.checkout) return reject('Orders can only be placed up to your check-out date (' + G.checkout + ').');
          if (catMeal[d.categoryId] && today === G.checkout) return reject('Breakfast, Lunch and Dinner can no longer be ordered today (check-out day).');
          if ((G.fixed || []).indexOf(d.categoryId) >= 0) return reject('That category is a set menu for your stay — no selection needed.');
        }
      }
      if (isGroup){                                                        // group orders: one item per Breakfast/Lunch/Dinner sitting
        if (ask && catMeal[d.categoryId]){
          const sk = date + '|' + meal, ik = d.code + '|' + (sub ? sub.name : '');
          if (sitting[sk] && sitting[sk] !== ik) return reject('Group orders can include only one item for each ' + MNAME[meal] + ' sitting. To order differently, please call the manager' + ((menu.profile || {}).phone ? ' on ' + menu.profile.phone : '') + '.');
          sitting[sk] = ik;
        }
      }
      const isBB = G ? (GL_PLAN[G.basis] || []).indexOf(catMeal[d.categoryId]) >= 0 : planIncluded && bbCats.has(d.categoryId), lineTotal = unit * q;
      items.push({ code:d.code, name:d.name, sub:sub ? sub.name : '', qty:q, unit:unit, date:date, time:time, meal:meal, bbWaived:isBB });
      if (isBB) bbValue += lineTotal; else total += lineTotal;
    }
    total = Math.round(total * 100) / 100; bbValue = Math.round(bbValue * 100) / 100;
    const outsideHours = !(openT <= (S.kitchenClose || '22:00') ? (nowSL >= openT && nowSL < (S.kitchenClose || '22:00')) : (nowSL >= openT || nowSL < (S.kitchenClose || '22:00')));
    rec = { id:o.id, amend:o.amend || '', received:new Date().toISOString(), status:'Pending', currency:'USD', name:name, room:room, phone:phone,
      date:o.date || '', meal:String(o.meal || ''), time:o.time || '', note:String(o.note || '').slice(0,300), items:items, total:total, planIncluded:planIncluded, bbValue:bbValue, basis:G ? G.basis : '', verified:!!G,
      priceAdjusted:Math.round(Number(o.total) * 100) !== Math.round(total * 100), via:'web', receivedOutsideHours:outsideHours };
    if (G && G.demo) return out({ ok:true, id:o.id, demo:true });             // demo guest (for showing management): fully checked like a real order, but nothing is saved, locked or sent
    const full = orderLimit(P, G, phone); if (full) return reject(full);     // v3.3.0: only orders that passed every check are counted
    folder.createFile(o.id + '.json', JSON.stringify(rec), 'application/json');
    if (G && !G.demo){ try{ glLinkOrder(P, G, o.id); }catch(e){ Logger.log('Order link failed: ' + e); } }   // v3.1.0: remember this order on the guest record; a link problem never blocks an order
    if (G && !G.demo && !G.device){ try{ G.newPhone = phone; glLockDevice(P, G, glDid(o)); }catch(e){ Logger.log('Device lock failed: ' + e); } }   // the order is already saved; a lock problem never blocks it
    }finally{ lock.releaseLock(); }                                        // released before the slow email/Telegram calls
    notify(rec, P);
    return out({ ok:true, id:o.id });
  }catch(err){ return out({ ok:false, error:'Server error' }); }
}
function notify(r, P){
  const MN = { B:'FOR BREAKFAST', L:'FOR LUNCH', D:'FOR DINNER' };
  const text = (r.verified ? '✔ VERIFIED GUEST LOGIN — plan ' + r.basis + (r.bbValue ? ' (plan-included value USD ' + Number(r.bbValue).toFixed(2) + ' waived)' : '') + '\n' : r.planIncluded ? '⚠ GUEST MARKED BB — VERIFY ROOM PLAN WITH MANAGER BEFORE BILLING (breakfast value USD ' + Number(r.bbValue).toFixed(2) + ' waived)\n' : '') +
    (r.receivedOutsideHours ? '⚠ Received outside kitchen hours\n' : '') +
    'NEW ORDER ' + r.id + (r.amend ? ' (AMENDS ' + r.amend + ')' : '') + '\n' + r.name + ' · ' + r.room + ' · ' + r.phone + '\n' +
    r.items.map(i => i.qty + 'x #' + ('00' + i.code).slice(-3) + ' ' + i.name + (i.sub ? ' – ' + i.sub : '') + (i.bbWaived ? ' (BB — included)' : '') + (i.date ? ' [' + i.date + ' ' + (MN[i.meal] || i.time) + ']' : '')).join('\n') +
    '\nTotal USD ' + Number(r.total).toFixed(2) + (r.note ? '\nGuest Note: ' + r.note : '') + (r.priceAdjusted ? '\n⚠ Price differed from guest screen — menu price used' : '');
  try{ UrlFetchApp.fetch('https://api.telegram.org/bot' + P.getProperty('TELEGRAM_TOKEN') + '/sendMessage',
        { method:'post', payload:{ chat_id:P.getProperty('TELEGRAM_CHAT'), text:text }, muteHttpExceptions:true }); }catch(e){}
  try{ MailApp.sendEmail(P.getProperty('ORDER_EMAIL'), 'Food order ' + r.id + ' – ' + r.room, text); }catch(e){}
}

/* ===================== Guest login (v3.0) =====================
   Records live in a PRIVATE guestlogin.json (id in Script Property GUESTLOGIN_FILE_ID); the browser never reads it.
   Record: { id, code, name, phone, checkin, checkout, basis:'RO|BB|HB|FB', group:bool, room, groupLabel, fixed:[category ids], revoked:bool } */
const GL_PLAN = { RO:[], BB:['B'], HB:['B','D'], FB:['B','L','D'] };   // meals included in each booking basis
const GL_CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', GL_CUTOFF = '09:00', GL_GLOBAL_MAX = 20;
const GL_BAD = 'Name, phone number or code doesn\u2019t match our records.', GL_CONTACT = 'Too many failed attempts. Please contact Gaia Lake management for a new code.';
const GL_DEVICE = 'Orders for this booking are placed from another device. Please ask the manager to clear the device lock.';
function glDid(o){ return String(o.did || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 40); }          // random id of the guest's browser (sent by the page)
function glLockDevice(P, g, did){                                          // group codes: remember the device that placed the first order (admin can clear it in Guest Codes)
  const f = DriveApp.getFileById(P.getProperty('GUESTLOGIN_FILE_ID')), data = JSON.parse(f.getBlob().getDataAsString());   // re-read just before writing so admin edits are kept
  const r = (data.guests || []).find(x => (g.id && x.id === g.id) || (!g.id && String(x.code).toUpperCase() === String(g.code).toUpperCase()));
  if (!r || r.device) return;
  if (!glPhone(r.phone) && g.newPhone) r.phone = g.newPhone;
  r.device = did; r.deviceAt = new Date().toISOString();
  (r.history = r.history || []).push({ type:'device locked', date:new Date().toISOString(), by:'first order' });
  f.setContent(JSON.stringify(data));
}
function glName(s){ return String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''); }
function glPhone(s){ return String(s || '').replace(/\D/g, '').replace(/^00/, ''); }
function glAnswer(g){ return { ok:true, guest:{ name:g.name, phone:g.phone, room:g.room || '', groupLabel:g.groupLabel || '', group:!!g.group, demo:!!g.demo, basis:g.basis, checkin:g.checkin || '', checkout:g.checkout, fixed:g.fixed || [], expires:g.checkout + ' ' + GL_CUTOFF } }; }
function glFind(P, code, nm, ph){                                          // -> { rec (code exists), match (all three agree) }
  const id = P.getProperty('GUESTLOGIN_FILE_ID'); if (!id) return null;
  const list = (JSON.parse(DriveApp.getFileById(id).getBlob().getDataAsString()).guests) || [];
  const rec = list.find(g => String(g.code).toUpperCase() === code) || null;
  return { rec:rec, match: !!rec && glName(rec.name) === nm && glPhone(rec.phone) === ph };
}
function glState(g){                                                       // 'ok' | 'revoked' | 'expired'
  if (g.revoked) return 'revoked';
  const now = new Date(), d = Utilities.formatDate(now, 'Asia/Colombo', 'yyyy-MM-dd'), t = Utilities.formatDate(now, 'Asia/Colombo', 'HH:mm');
  return (d > g.checkout || (d === g.checkout && t >= GL_CUTOFF)) ? 'expired' : 'ok';
}
function guestLogin(o, P){
  const quiet = o.action === 'check';                                      // quiet re-check: never counts failures
  const code = String(o.code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), nm = glName(o.name), ph = glPhone(o.phone);
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try{
    const cache = CacheService.getScriptCache(), fk = 'glf_' + (code || 'x'), now = Date.now();
    const found = glFind(P, code, nm, ph);
    if (!found) return out({ ok:false, error:'Guest login is not set up yet.' });
    if (!(quiet && found.match)){                                          // v3.3.0: a wrong re-check now counts too
      if (cache.get('glp')) return out({ ok:false, error:'Login is busy right now. Please try again in about 10 minutes, or contact Gaia Lake management.' });
      const did = String(o.did || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 40), dk = 'gldv_' + did, blank = '{"n":0,"stage":1,"until":0}';
      const dv = did.length >= 8 ? JSON.parse(cache.get(dk) || blank) : null;            // per-device counter (any code); the code has its own counter too
      const st = JSON.parse(cache.get(fk) || blank), both = dv ? [dv, st] : [st];
      if (both.some(x => x.stage > 2) || P.getProperty('gld_' + code)) return out({ ok:false, error:GL_CONTACT });
      const wait = Math.max.apply(null, both.map(x => x.until)) - now;
      if (wait > 0) return out({ ok:false, error:'Too many attempts. Please try again in ' + Math.ceil(wait / 60000) + ' minutes.' });
      if (!found.match){
        let msg = GL_BAD;
        both.forEach(x => { x.n++; if (x.n >= 3){
          if (x.stage === 1){ x.stage = 2; x.n = 0; x.until = now + 10 * 60000; msg = 'Too many attempts. Please try again in 10 minutes.'; }   // 3 wrong -> 10 minutes
          else { x.stage = 3; msg = GL_CONTACT; }                                                                                             // 3 more wrong -> stopped
        } });
        if (st.stage === 3 && found.rec && !found.rec.demo) P.setProperty('gld_' + code, '1');   // demo codes only pause for a few hours, never lock for good                // a real code that was attacked stays locked until a new code is issued
        cache.put(fk, JSON.stringify(st), 21600); if (dv) cache.put(dk, JSON.stringify(dv), 21600);
        const gn = Number(cache.get('glg') || 0) + 1; cache.put('glg', String(gn), 600);
        if (gn >= GL_GLOBAL_MAX){ cache.put('glp', '1', 600); cache.remove('glg'); }       // too many failures overall: everyone pauses 10 minutes
        return out({ ok:false, error:msg });
      }
      cache.remove(fk); if (dv) cache.remove(dk);
    }
    const s = glState(found.rec);
    if (s === 'expired') return out({ ok:false, reason:'expired', error:'This code has expired (valid until ' + GL_CUTOFF + ' on the check-out date).' });
    if (s === 'revoked') return out({ ok:false, reason:'revoked', error:'This code is no longer active. Please contact reception for a new code.' });
    const ans = glAnswer(found.rec);
    if (!found.rec.demo && found.rec.device && glDid(o) !== found.rec.device) ans.guest.viewOnly = true;   // locked group code on another device: may log in and browse, but cannot order
    return out(ans);
  }finally{ lock.releaseLock(); }
}
/* ONE-TIME TEST HELPER: add Script Property GUESTLOGIN_FOLDER_ID (the private folder), run once, read the code in the Execution log. */
function setupGuestLoginTest(){
  const P = PropertiesService.getScriptProperties(), folder = DriveApp.getFolderById(P.getProperty('GUESTLOGIN_FOLDER_ID'));
  let code = ''; for (let i = 0; i < 6; i++) code += GL_CODE_CHARS.charAt(Math.floor(Math.random() * GL_CODE_CHARS.length));
  const rec = { code:code, name:'Test Guest', phone:'+94771234567', checkin:'2026-10-03', checkout:'2026-10-20', basis:'BB', group:false, room:'Room 1', groupLabel:'', fixed:[], revoked:false };
  const f = folder.createFile('guestlogin.json', JSON.stringify({ guests:[rec] }), 'application/json');
  P.setProperty('GUESTLOGIN_FILE_ID', f.getId());
  Logger.log('File ID ' + f.getId() + ' | Test login: Test Guest / +94771234567 / ' + code);
}

/* ===================== v3.1.0 — guest order history + overdue reminder ===================== */
const OD_END = { B:'09:00', L:'14:30', D:'22:00' }, OD_MN = { B:'Breakfast', L:'Lunch', D:'Dinner' };   // default "meal ends" times (Admin → Settings can change them)
function glLinkOrder(P, g, orderId){                                       // add the order id to the guest record (read again just before writing so admin edits are kept)
  const f = DriveApp.getFileById(P.getProperty('GUESTLOGIN_FILE_ID')), data = JSON.parse(f.getBlob().getDataAsString());
  const r = (data.guests || []).find(x => (g.id && x.id === g.id) || (!g.id && String(x.code).toUpperCase() === String(g.code).toUpperCase()));
  if (!r) return;
  r.orders = (r.orders || []).filter(x => x !== orderId); r.orders.push(orderId); r.orders = r.orders.slice(-60);
  f.setContent(JSON.stringify(data));
}
function ordSittings(r){                                                   // one sitting = date + meal (B/L/D), or date + requested time (T)
  const m = {}; (r.items || []).forEach(i => { if (!i.date) return; const k = i.meal === 'T' ? i.date + '|T|' + i.time : i.date + '|' + i.meal; (m[k] = m[k] || { k:k, date:i.date, meal:i.meal, time:i.time, items:[] }).items.push(i); });
  return Object.keys(m).map(k => m[k]);
}
const ordDone = (r, s) => !!(r.served && r.served[s.k]) || ['Served', 'Billed', 'Paid'].indexOf(r.status) >= 0;
function ordEnd(S, s){                                                     // time after which a Pending sitting is overdue
  if (s.meal === 'T'){ const p = String(s.time).split(':').map(Number), t = Math.min(p[0] * 60 + p[1] + (isNaN(parseInt(S.timedGrace, 10)) ? 60 : parseInt(S.timedGrace, 10)), 1439); return ('0' + Math.floor(t / 60)).slice(-2) + ':' + ('0' + t % 60).slice(-2); }
  return S[{ B:'breakfastEnd', L:'lunchEnd', D:'dinnerEnd' }[s.meal]] || OD_END[s.meal];
}
function myOrders(o, P){                                                   // re-verifies name + phone + code, then returns only this guest's own orders (guest-visible fields only)
  const code = String(o.code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), nm = glName(o.name), ph = glPhone(o.phone);
  let rec;
  if (o.k){ rec = lkFind(P, o.k); if (!rec || glState(rec) !== 'ok') return out({ ok:false, error:'This link is no longer active.' }); }
  else {
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try{
    const cache = CacheService.getScriptCache();
    if (cache.get('glp') || P.getProperty('gld_' + code)) return out({ ok:false, error:GL_CONTACT });
    const found = glFind(P, code, nm, ph);
    if (!found) return out({ ok:false, error:'Guest login is not set up yet.' });
    if (!found.match){                                                     // wrong details count toward the same global pause as login
      const gn = Number(cache.get('glg') || 0) + 1; cache.put('glg', String(gn), 600);
      if (gn >= GL_GLOBAL_MAX){ cache.put('glp', '1', 600); cache.remove('glg'); }
      return out({ ok:false, reason:'invalid', error:GL_BAD });
    }
    const s = glState(found.rec); if (s !== 'ok') return out({ ok:false, reason:s, error:'This code is no longer active.' });
    rec = found.rec;
  }finally{ lock.releaseLock(); }
  }
  if (rec.demo) return out({ ok:true, orders:[] });
  const folder = DriveApp.getFolderById(P.getProperty('ORDERS_FOLDER_ID')), recs = [];
  (rec.orders || []).slice(-30).forEach(id => { try{ const it = folder.getFilesByName(id + '.json'); if (it.hasNext()) recs.push(JSON.parse(it.next().getBlob().getDataAsString())); }catch(e){} });
  const replaced = {}; recs.forEach(r => { if (r.amend) replaced[r.amend] = 1; });   // an amended order is shown only as its latest version
  const orders = recs.filter(r => !replaced[r.id]).map(r => ({ id:r.id, received:r.received, note:r.note || '', total:Number(r.total) || 0, paid:r.status === 'Paid',
    sittings:ordSittings(r).map(s => ({ date:s.date, meal:s.meal, time:s.time, done:ordDone(r, s),
      items:s.items.map(i => ({ code:i.code, name:i.name, sub:i.sub || '', qty:i.qty, unit:i.unit, bbWaived:!!i.bbWaived })) })) }));
  return out({ ok:true, orders:orders });
}
function tgSend(P, text){ try{ UrlFetchApp.fetch('https://api.telegram.org/bot' + P.getProperty('TELEGRAM_TOKEN') + '/sendMessage', { method:'post', payload:{ chat_id:P.getProperty('TELEGRAM_CHAT'), text:text }, muteHttpExceptions:true }); }catch(e){} }
/* Runs every 15 minutes (trigger made by setupOverdueTrigger). One Telegram message per sitting that is past its end time and still Pending. Each sitting is reported once. */
function checkOverdue(){
  const P = PropertiesService.getScriptProperties(), S = (JSON.parse(DriveApp.getFileById(P.getProperty('MENU_FILE_ID')).getBlob().getDataAsString()).settings) || {};
  const now = new Date(), today = Utilities.formatDate(now, 'Asia/Colombo', 'yyyy-MM-dd'), nowT = Utilities.formatDate(now, 'Asia/Colombo', 'HH:mm');
  const oldest = Utilities.formatDate(new Date(now.getTime() - 4 * 864e5), 'Asia/Colombo', 'yyyy-MM-dd');
  const since = Utilities.formatDate(new Date(now.getTime() - 45 * 864e5), 'UTC', "yyyy-MM-dd'T'00:00:00");
  const sent = JSON.parse(P.getProperty('OD_SENT') || '[]'), groups = {};
  const ofolder = DriveApp.getFolderById(P.getProperty('ORDERS_FOLDER_ID')); let files;
  try{ files = ofolder.searchFiles("modifiedDate > '" + since + "'"); files.hasNext(); }catch(e){ Logger.log('Date search failed (' + e + ') — reading every order instead'); files = ofolder.getFiles(); }
  let scanned = 0, pend = 0, already = 0;
  while (files.hasNext()){
    let r; try{ r = JSON.parse(files.next().getBlob().getDataAsString()); }catch(e){ continue; }
    scanned++; if (!r || !r.id || r.archived || (r.status || 'Pending') !== 'Pending') continue; pend++;
    Logger.log('  Pending ' + r.id + ': ' + (ordSittings(r).map(s => s.k + (ordDone(r, s) ? ' (served)' : '') + ' ends ' + ordEnd(S, s)).join('; ') || 'NO dated meals — nothing to remind'));
    ordSittings(r).forEach(s => {
      if (ordDone(r, s) || s.date < oldest) return;
      const end = ordEnd(S, s), late = s.date < today || (s.date === today && nowT >= end), key = r.id + '|' + s.k;
      if (!late) return; if (sent.indexOf(key) >= 0){ already++; return; }
      const gk = s.meal === 'T' ? s.date + '|T|' + s.time : s.date + '|' + s.meal;
      (groups[gk] = groups[gk] || { s:s, end:end, list:[] }).list.push({ key:key, line:r.id + ' · ' + r.room + ' · ' + r.name });
    });
  }
  Object.keys(groups).forEach(gk => {
    const g = groups[gk], label = g.s.meal === 'T' ? 'Order for ' + g.s.time : OD_MN[g.s.meal];
    tgSend(P, '⏰ ' + label + ' (' + g.s.date + ') ended ' + g.end + ' — ' + g.list.length + ' still Pending:\n' + g.list.map(x => x.line).join('\n') + '\nPlease mark each meal Served in Admin → Orders.');
    g.list.forEach(x => sent.push(x.key));
  });
  P.setProperty('OD_SENT', JSON.stringify(sent.slice(-500)));
  Logger.log('Overdue check ' + today + ' ' + nowT + ': ' + scanned + ' orders read, ' + pend + ' Pending, ' + Object.keys(groups).length + ' reminder message(s) sent, ' + already + ' already reported earlier.');
}
function setupOverdueTrigger(){                                            // ONE-TIME: run once from the Apps Script editor and approve the permission
  ScriptApp.getProjectTriggers().forEach(t => { if (t.getHandlerFunction() === 'checkOverdue') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('checkOverdue').timeBased().everyMinutes(15).create();
  Logger.log('Overdue reminder is on: checks every 15 minutes.');
}

/* ---- v3.3.0 personal guest link ---- */
function lkFind(P, k){
  const id = P.getProperty('GUESTLOGIN_FILE_ID'); k = String(k || ''); if (!id || k.length < 32) return null;
  return ((JSON.parse(DriveApp.getFileById(id).getBlob().getDataAsString()).guests) || []).find(g => g.token === k) || null;
}
function lkState(P, key, rec){                      // a stored counter, cleared by admin's Unblock
  let x = JSON.parse(P.getProperty(key) || 'null'); const now = Date.now();
  if (!x || Date.parse(rec.unblockAt || '') > x.t || (now - x.t > 86400000 && now > x.until) || (x.n >= 12 && key.indexOf('lb_') === 0 && now > x.until)) x = { n:0, t:now, start:now, until:0 };
  return x;
}
function lkTry(P, rec, did, code){                  // checks the order code; 10-min pauses at 3/6/9 wrong, 24 h block at 12
  const now = Date.now(), dk = 'lb_' + did, lk = 'lk_' + rec.id, x = lkState(P, dk, rec), l = lkState(P, lk, rec);
  if (x.n >= 12) return { ok:false, blocked:x.until, error:'This device is blocked for 24 hours after too many wrong codes.' };
  if (l.until > now) return { ok:false, error:'Code entry is paused for this link. Please try again in ' + Math.ceil((l.until - now) / 60000) + ' minutes.' };
  if (x.until > now) return { ok:false, error:'Too many wrong tries. Please try again in ' + Math.ceil((x.until - now) / 60000) + ' minutes.' };
  code = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!code) return { ok:false, error:'Please enter your order code.' };
  if (code === String(rec.code).toUpperCase()){ P.deleteProperty(dk); return { ok:true }; }
  x.n++; x.t = now; if (x.n >= 12) x.until = now + 86400000; else if (x.n % 3 === 0) x.until = now + 600000;
  if (now - l.start > 86400000){ l.n = 0; l.start = now; }
  l.n++; l.t = now; if (l.n >= 24){ l.until = now + 3600000; l.n = 0; l.start = now; }
  const all = P.getProperties(); Object.keys(all).forEach(k => { if (/^l[bk]_/.test(k) && now - JSON.parse(all[k]).t > 172800000) P.deleteProperty(k); });
  P.setProperty(dk, JSON.stringify(x)); P.setProperty(lk, JSON.stringify(l));
  const linkPaused = l.until > now;
  if (x.n >= 12) glBlock(P, rec, 'device', x.until);
  if (linkPaused) glBlock(P, rec, 'link', l.until);
  if (x.n >= 12) return { ok:false, blocked:x.until, error:'This device is now blocked for 24 hours.' };
  return { ok:false, error:'Wrong code. Please ask the person who received it. ' + (x.n >= 9 ? 'Final warning: 3 more wrong tries and' : 'After too many wrong tries,') + ' this device will be blocked for 24 hours and you won\u2019t be able to see the menu.' };
}
function linkLogin(o, P){
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try{
    const rec = lkFind(P, o.k);
    if (!rec) return out({ ok:false, error:'This link is not valid. Please contact Gaia Lake.' });
    const s = glState(rec); if (s !== 'ok') return out({ ok:false, reason:s, error:'This link is no longer active. Please contact Gaia Lake.' });
    const did = glDid(o), owner = !rec.demo && !!rec.device && rec.device === did;
    if (did.length >= 8 && !owner){ const x = lkState(P, 'lb_' + did, rec); if (x.n >= 12) return out({ ok:false, blocked:x.until, error:'This device is blocked for 24 hours after too many wrong codes.' }); }
    if (o.action === 'linkcode') return out(did.length < 8 ? { ok:false, error:'Please turn off private browsing and try again.' } : lkTry(P, rec, did, o.code));
    const a = glAnswer(rec), g = a.guest;
    g.link = true; g.hasPhone = !!glPhone(rec.phone); g.viewOnly = !rec.demo && !!rec.device && !owner; g.needCode = !owner && !g.viewOnly;
    if (!owner) g.phone = '';
    return out(a);
  }finally{ lock.releaseLock(); }
}

/* ---- v3.3.0 order limit: 3 per 10 min per booking, the 4th pauses that booking until admin presses Unblock ---- */
function orderLimit(P, g, phone){                   // -> '' (accept) or the message for the guest
  const cache = CacheService.getScriptCache(), key = g ? String(g.id || g.code) : phone, now = Date.now();
  const since = g ? (Date.parse(g.unblockAt || '') || 0) : 0, pk = 'op_' + key, rk = 'rl_' + key;
  const msg = 'Ordering is paused for this booking because of too many orders. Please contact Gaia Lake.';
  if (g){ const at = Number(P.getProperty(pk) || 0); if (at){ if (since > at) P.deleteProperty(pk); else return msg; } }
  const times = JSON.parse(cache.get(rk) || '[]').filter(t => t > since && now - t < 600000);
  if (times.length >= (g ? 3 : 5)){
    if (!g) return 'Too many orders in a short time \u2014 please call us.';
    P.setProperty(pk, String(now)); glBlock(P, g, 'order', 0);
    tgSend(P, '\u26D4 Ordering paused for ' + g.name + ' (' + (g.group ? g.groupLabel : g.room) + '): more than 3 orders in 10 minutes. Check the orders, then press Unblock or Revoke in Admin, Guest Codes.');
    return msg;
  }
  times.push(now); cache.put(rk, JSON.stringify(times), 600);
  return '';
}

/* ---- v3.3.1 record a block on the guest record (shown in Admin) and alert by Telegram ---- */
function glBlock(P, g, type, until){
  const who = g.name + ' (' + (g.group ? g.groupLabel : g.room) + ')';
  const fmt = t => Utilities.formatDate(new Date(t), 'Asia/Colombo', 'd MMM HH:mm');
  try{
    const f = DriveApp.getFileById(P.getProperty('GUESTLOGIN_FILE_ID')), d = JSON.parse(f.getBlob().getDataAsString());
    const r = (d.guests || []).find(x => x.id === g.id);
    if (r){ r.blocks = r.blocks || {}; r.blocks[type] = { at:Date.now(), until:until || 0 }; f.setContent(JSON.stringify(d)); }
  }catch(e){ Logger.log('Block record failed: ' + e); }
  if (type === 'order') return;                      // orderLimit sends its own alert
  tgSend(P, '\u26D4 ' + (type === 'device' ? 'A device is blocked for ' : 'Code entry is paused for ') + who + ' until ' + fmt(until) + ': too many wrong order codes. Press Unblock in Admin, Guest Codes, if this is your guest.');
}
