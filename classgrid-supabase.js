/* ClassGrid ⇄ Supabase bridge
 * Loaded in <head> of app.html, before ClassGrid's own scripts.
 * ClassGrid asks for shared storage through window.claude.use('db' | 'user' | 'downloads' | 'sample').
 * This file answers those calls with Supabase: Google sign-in, a document table (cg_docs)
 * with live updates, and the member list (cg_members). ClassGrid itself is not changed.
 */
(function () {
  'use strict';
  var CFG = window.CLASSGRID_SUPABASE || {};
  var AUTH_KEY = 'classgrid-auth';
  var NEVER = new Promise(function () {});

  function page() { return location.pathname.split('/').pop() || 'app.html'; }
  function toLogin(m) {
    var u = new URL('index.html', location.href);
    if (m) u.searchParams.set('m', m);
    u.searchParams.set('next', page() + location.hash);
    document.documentElement.style.visibility = 'hidden';
    location.replace(u.href);
  }
  function onReady(fn) { if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn); else fn(); }
  function showError(msg, withSignOut) {
    onReady(function () {
      var old = document.getElementById('cg-sb-err'); if (old) old.remove();
      var d = document.createElement('div');
      d.id = 'cg-sb-err';
      d.setAttribute('role', 'alertdialog');
      d.style.cssText = 'position:fixed;inset:0;z-index:9999;display:grid;place-items:center;background:rgba(15,20,30,.55);font:15px/1.5 system-ui,sans-serif;padding:20px';
      d.innerHTML = '<div style="background:#fff;color:#1a1f29;max-width:520px;border-radius:14px;padding:22px 24px;box-shadow:0 20px 50px rgba(0,0,0,.3)">' +
        '<h2 style="margin:0 0 8px;font-size:18px">ClassGrid can\'t reach its database</h2><p style="margin:0 0 14px"></p>' +
        '<div style="display:flex;gap:8px;justify-content:flex-end"><button id="cg-sb-retry" style="padding:8px 14px;border-radius:8px;border:1px solid #ccd;background:#fff;cursor:pointer">Try again</button>' +
        (withSignOut ? '<button id="cg-sb-out" style="padding:8px 14px;border-radius:8px;border:0;background:#3b5bdb;color:#fff;cursor:pointer">Sign out</button>' : '') + '</div></div>';
      d.querySelector('p').textContent = msg;
      document.body.appendChild(d);
      d.querySelector('#cg-sb-retry').onclick = function () { location.reload(); };
      var o = d.querySelector('#cg-sb-out'); if (o) o.onclick = function () { signOutAll('signedout'); };
    });
  }

  // ---- configuration and sign-in gate --------------------------------------
  if (!window.supabase || !window.supabase.createClient) {
    showError('The Supabase library did not load. Check your internet connection and reload the page.');
    window.claude = { use: function () { return NEVER; } };
    return;
  }
  if (!CFG.url || !CFG.anonKey || /YOUR-/.test(CFG.url + CFG.anonKey)) {
    showError('Supabase is not set up yet. Put your project URL and anon key in supabase-config.js (or the SUPABASE_URL and SUPABASE_ANON_KEY repository variables) and deploy again.');
    window.claude = { use: function () { return NEVER; } };
    return;
  }
  var hasToken = false;
  try { hasToken = !!localStorage.getItem(AUTH_KEY); } catch (e) {}
  if (!hasToken) { toLogin(); window.claude = { use: function () { return NEVER; } }; return; }

  var sb = window.supabase.createClient(CFG.url, CFG.anonKey, {
    auth: { storageKey: AUTH_KEY, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, flowType: 'pkce' }
  });
  window.classgridSupabase = sb;

  var manualSignOut = false;
  function signOutAll(m) {
    manualSignOut = true;
    sb.auth.signOut().catch(function () {}).then(function () { toLogin(m || 'signedout'); });
  }
  sb.auth.onAuthStateChange(function (ev) { if (ev === 'SIGNED_OUT' && !manualSignOut) toLogin('expired'); });

  var ready = (async function () {
    var s = await sb.auth.getSession();
    var session = s.data && s.data.session;
    if (!session) { toLogin('expired'); return NEVER; }
    var j = await sb.rpc('cg_join');
    if (j.error) { showError('Signed in, but the database isn\'t ready: ' + j.error.message + '. Run supabase/schema.sql in the Supabase SQL editor.', true); return NEVER; }
    if (j.data === 'denied') { manualSignOut = true; await sb.auth.signOut(); toLogin('denied'); return NEVER; }
    return { user: session.user, role: j.data };
  })().catch(function (e) {
    showError('Could not connect to Supabase: ' + ((e && e.message) || e), true);
    return NEVER;
  });

  // ---- helpers ---------------------------------------------------------------
  function perr(e) {
    var msg = (e && e.message) || String(e), code = (e && e.code) || '';
    var x = new Error(msg);
    x.code = (code === '42501' || /row-level security|permission denied/i.test(msg)) ? 'invalid_argument' : (code || 'error');
    return x;
  }
  function stable(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
    return '{' + Object.keys(v).sort().filter(function (k) { return v[k] !== undefined; })
      .map(function (k) { return JSON.stringify(k) + ':' + stable(v[k]); }).join(',') + '}';
  }
  function plain(v) { return v === undefined ? null : JSON.parse(JSON.stringify(v)); }
  function docSnap(id, data, exists) {
    return { id: id, exists: !!exists, data: function () { return exists ? plain(data) : undefined; }, metadata: { fromCache: false, hasPendingWrites: false } };
  }
  function colSnap(map) {
    var docs = []; map.forEach(function (d, id) { docs.push(docSnap(id, d, true)); });
    return { docs: docs, size: docs.length, empty: !docs.length };
  }

  async function fetchDoc(col, id) {
    var r = await sb.from('cg_docs').select('data').eq('collection', col).eq('id', id).maybeSingle();
    if (r.error) throw r.error;
    return r.data ? { exists: true, data: r.data.data } : { exists: false, data: null };
  }
  async function fetchCol(col) {
    var map = new Map(), from = 0, size = 500;
    for (;;) {
      var r = await sb.from('cg_docs').select('id,data').eq('collection', col).order('id').range(from, from + size - 1);
      if (r.error) throw r.error;
      r.data.forEach(function (row) { map.set(row.id, row.data); });
      if (r.data.length < size) break;
      from += size;
    }
    return map;
  }

  // ---- live updates ------------------------------------------------------------
  var docSubs = {};   // 'col/id' -> {col,id,fns:Set,last}
  var colSubs = {};   // col -> {fns:Set,map:Map,sig:Map}
  var channel = null, joinedOnce = false, timers = {};

  function deliverDoc(key, data, exists) {
    var s = docSubs[key]; if (!s || !s.fns.size) return;
    var sig = exists ? stable(data) : null;
    if (s.last !== undefined && sig === s.last) return;
    s.last = sig;
    s.fns.forEach(function (fn) { try { fn(docSnap(s.id, data, exists)); } catch (e) { console.error(e); } });
  }
  function deliverCol(col, id, data, exists) {
    var c = colSubs[col]; if (!c) return;
    var sig = exists ? stable(data) : null;
    if ((c.sig.get(id) || null) === sig) return;
    if (exists) { c.map.set(id, plain(data)); c.sig.set(id, sig); } else { c.map.delete(id); c.sig.delete(id); }
    c.fns.forEach(function (fn) { try { fn(colSnap(c.map)); } catch (e) { console.error(e); } });
  }
  function remoteChange(col, id, type) {
    var key = col + '/' + id;
    if (!docSubs[key] && !colSubs[col]) return;
    clearTimeout(timers[key]);
    timers[key] = setTimeout(function () {
      if (type === 'DELETE') { deliverDoc(key, null, false); deliverCol(col, id, null, false); return; }
      fetchDoc(col, id).then(function (r) { deliverDoc(key, r.data, r.exists); deliverCol(col, id, r.data, r.exists); })
        .catch(function (e) { console.warn('ClassGrid sync', e); });
    }, 120);
  }
  function refreshAll() {
    Object.keys(docSubs).forEach(function (k) {
      var s = docSubs[k]; if (!s.fns.size) return;
      fetchDoc(s.col, s.id).then(function (r) { deliverDoc(k, r.data, r.exists); }).catch(function () {});
    });
    Object.keys(colSubs).forEach(function (col) {
      var c = colSubs[col]; if (!c.fns.size) return;
      fetchCol(col).then(function (m) {
        var changed = false;
        m.forEach(function (d, id) { var sg = stable(d); if (c.sig.get(id) !== sg) { c.map.set(id, d); c.sig.set(id, sg); changed = true; } });
        Array.from(c.map.keys()).forEach(function (id) { if (!m.has(id)) { c.map.delete(id); c.sig.delete(id); changed = true; } });
        if (changed) c.fns.forEach(function (fn) { fn(colSnap(c.map)); });
      }).catch(function () {});
    });
  }
  function ensureChannel() {
    if (channel) return;
    channel = sb.channel('classgrid-docs')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'cg_docs' }, function (p) {
        var row = (p.new && p.new.collection) ? p.new : p.old;
        if (row && row.collection) remoteChange(row.collection, row.id, p.eventType);
      })
      .subscribe(function (status) {
        if (status === 'SUBSCRIBED') { if (joinedOnce) refreshAll(); joinedOnce = true; }
      });
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible' && channel) refreshAll(); });

  // ---- Firestore-style API that ClassGrid expects ---------------------------------
  function docRef(col, id) {
    var key = col + '/' + id;
    return {
      id: id,
      get: async function () { await ready; try { var r = await fetchDoc(col, id); return docSnap(id, r.data, r.exists); } catch (e) { throw perr(e); } },
      set: async function (data) {
        var me = await ready, clean = plain(data);
        var r = await sb.from('cg_docs').upsert({ collection: col, id: id, data: clean, updated_at: new Date().toISOString(), updated_by: me.user.id }, { onConflict: 'collection,id' });
        if (r.error) throw perr(r.error);
        deliverDoc(key, clean, true); deliverCol(col, id, clean, true);
      },
      update: async function (patch) {
        var cur = await this.get(); return this.set(Object.assign({}, cur.exists ? cur.data() : {}, patch));
      },
      delete: async function () {
        await ready;
        var r = await sb.from('cg_docs').delete().eq('collection', col).eq('id', id);
        if (r.error) throw perr(r.error);
        deliverDoc(key, null, false); deliverCol(col, id, null, false);
      },
      onSnapshot: function (cb, onErr) {
        var s = docSubs[key] || (docSubs[key] = { col: col, id: id, fns: new Set(), last: undefined });
        s.fns.add(cb);
        ready.then(function () { ensureChannel(); return fetchDoc(col, id); })
          .then(function (r) { s.last = r.exists ? stable(r.data) : null; cb(docSnap(id, r.data, r.exists)); })
          .catch(function (e) { if (onErr) onErr(perr(e)); });
        return function () { s.fns.delete(cb); };
      }
    };
  }
  function colRef(col) {
    return {
      doc: function (id) { return docRef(col, id || Math.random().toString(36).slice(2, 12)); },
      add: async function (data) { var d = docRef(col, Math.random().toString(36).slice(2, 12)); await d.set(data); return d; },
      get: async function () { await ready; try { return colSnap(await fetchCol(col)); } catch (e) { throw perr(e); } },
      onSnapshot: function (cb, onErr) {
        var c = colSubs[col] || (colSubs[col] = { fns: new Set(), map: new Map(), sig: new Map() });
        c.fns.add(cb);
        ready.then(function () { ensureChannel(); return fetchCol(col); })
          .then(function (m) {
            c.map = m; c.sig = new Map(); m.forEach(function (d, id) { c.sig.set(id, stable(d)); });
            cb(colSnap(c.map));
          })
          .catch(function (e) { if (onErr) onErr(perr(e)); });
        return function () { c.fns.delete(cb); };
      }
    };
  }
  var db = {
    doc: function (path) { var p = String(path).split('/'); return docRef(p[0], p.slice(1).join('/')); },
    collection: function (name) { return colRef(name); }
  };

  function label(m) { return (m.name || m.email || 'Member') + (m.name && m.email && m.name !== m.email ? ' (' + m.email + ')' : ''); }
  var userCap = {
    id: async function () { return (await ready).user.id; },
    email: async function () { return (await ready).user.email; },
    name: async function () { var u = (await ready).user; return (u.user_metadata && (u.user_metadata.full_name || u.user_metadata.name)) || u.email; },
    role: async function () { return (await ready).role; },
    canEdit: async function () { var r = (await ready).role; return r === 'owner' || r === 'editor'; },
    isOwner: async function () { return (await ready).role === 'owner'; },
    search: async function (q) {
      await ready;
      q = String(q || '').replace(/[%_,()]/g, ' ').trim();
      var qb = sb.from('cg_members').select('user_id,name,email').order('name').limit(12);
      if (q) qb = qb.or('name.ilike.%' + q + '%,email.ilike.%' + q + '%');
      var r = await qb; if (r.error) throw perr(r.error);
      return r.data.map(function (m) { return { id: m.user_id, name: label(m) }; });
    },
    profiles: async function (ids) {
      await ready;
      var r = await sb.from('cg_members').select('user_id,name,email').in('user_id', ids || []);
      if (r.error) throw perr(r.error);
      var o = {}; r.data.forEach(function (m) { o[m.user_id] = { name: label(m) }; }); return o;
    }
  };

  var MIME = { html: 'text/html;charset=utf-8', htm: 'text/html;charset=utf-8', csv: 'text/csv;charset=utf-8', json: 'application/json',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', txt: 'text/plain;charset=utf-8' };
  var downloads = {
    save: function (o) {
      return new Promise(function (resolve) {
        var ext = String(o.filename || '').split('.').pop().toLowerCase();
        var blob = new Blob([o.data], { type: MIME[ext] || 'application/octet-stream' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = o.filename || 'classgrid-download';
        document.body.appendChild(a); a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
        resolve();
      });
    }
  };

  window.claude = {
    use: async function (name) {
      await ready;
      if (name === 'db') return db;
      if (name === 'user') return userCap;
      if (name === 'downloads') return downloads;
      return null;   // 'sample' (the AI assistant) is not available outside Claude
    }
  };

  // ---- small page touches ------------------------------------------------------------
  var autoDone = false, linkDone = false;
  onReady(function () {
    document.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('#signout')) setTimeout(function () { signOutAll('signedout'); }, 0);
    }, true);
    var touch = function () {
      var b = document.getElementById('lg-cl');
      if (b) {
        var t = b.firstChild;
        if (t && t.nodeType === 3 && /Claude account/.test(t.nodeValue)) t.nodeValue = 'Continue with Google · ';
        var wrap = document.getElementById('lg-claude');
        if (!autoDone && !manualSignOut && wrap && !wrap.hidden && b.offsetParent !== null) { autoDone = true; setTimeout(function () { b.click(); }, 0); }
      }
      var foot = document.querySelector('.sb-foot');
      if (foot && !linkDone) {
        linkDone = true;
        ready.then(function (me) {
          if (!me || me.role !== 'owner') return;
          var a = document.createElement('a');
          a.href = 'members.html'; a.textContent = 'Manage members';
          a.style.cssText = 'color:#c9d6ff;font-size:12.5px;text-decoration:underline;text-underline-offset:2px';
          foot.appendChild(a);
        });
      }
    };
    new MutationObserver(touch).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
    touch();
  });
})();
