/* Shared shopping list. Plain JavaScript, no build step.
 *
 * Sync model
 * - Every change is applied to the screen immediately and added to a queue saved on the phone.
 * - The queue is sent to Supabase in order; if there's no signal it waits and retries.
 * - Supabase Realtime pushes everyone else's changes; a full refresh runs on reconnect.
 */
(function () {
  'use strict';

  const CFG = window.APP_CONFIG;
  const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabasePublishableKey, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: 'shopping-auth' },
  });

  const BASKET_HOURS = 12;
  const CACHE_KEY = 'shopping-cache-v1';
  const QUEUE_KEY = 'shopping-queue-v1';

  // Rough UK supermarket order
  const CATEGORIES = [
    'Fruit & veg', 'Bakery', 'Meat & fish', 'Dairy & eggs', 'Chilled', 'Cupboard',
    'Frozen', 'Drinks', 'Snacks', 'Household', 'Toiletries', 'Other',
  ];
  const KEYWORDS = {
    'Fruit & veg': 'apple banana orange lemon lime grape berry berries strawberr raspberr blueberr melon pear peach plum mango pineapple kiwi avocado tomato potato onion garlic carrot broccoli cauliflower spinach lettuce salad cucumber pepper courgette aubergine mushroom leek celery cabbage kale sprout pea bean herb basil coriander parsley mint ginger chilli squash sweetcorn beetroot rocket spring onion fruit veg',
    'Bakery': 'bread loaf roll bagel croissant bun wrap tortilla pitta naan crumpet muffin baguette sourdough cake',
    'Meat & fish': 'chicken beef pork lamb mince sausage bacon ham turkey steak salmon cod fish prawn tuna mackerel haddock chorizo burger',
    'Dairy & eggs': 'milk butter cheese cheddar mozzarella parmesan yoghurt yogurt cream egg eggs creme fraiche halloumi feta',
    'Chilled': 'hummus houmous tofu pesto dip ready meal fresh pasta pizza quiche coleslaw',
    'Cupboard': 'pasta rice flour sugar oil vinegar salt pepper spice stock cereal oats porridge tin tinned chopped tomatoes beans lentil chickpea noodle sauce ketchup mayo mustard jam honey peanut butter tea coffee biscuit soup',
    'Frozen': 'frozen ice cream ice lolly chips peas',
    'Drinks': 'juice water squash cola lemonade beer wine gin tonic soda',
    'Snacks': 'crisps chocolate sweets popcorn nuts snack',
    'Household': 'toilet roll kitchen roll bin bag washing up liquid detergent dishwasher tablet sponge cleaner bleach foil cling film battery bulb',
    'Toiletries': 'shampoo conditioner soap shower gel toothpaste toothbrush deodorant razor tissues cotton plaster sun cream',
  };

  // ---------- state ----------
  const state = {
    session: null,
    household: null,           // { id, name }
    members: new Map(),        // user_id -> display_name
    items: new Map(),          // id -> item row (server row with local changes applied)
    queue: loadJSON(QUEUE_KEY, []),
    knownNames: new Map(),     // lowercase name -> { name, category, count }
    online: navigator.onLine,
    live: false,
    flushing: false,
    channel: null,
    tab: 'list',
    historyFilter: 'bought',
  };

  const $ = (id) => document.getElementById(id);
  function el(tag, attrs, ...children) {
    const n = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children) if (c !== null && c !== undefined) n.append(c);
    return n;
  }
  function loadJSON(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
  }
  function saveQueue() { localStorage.setItem(QUEUE_KEY, JSON.stringify(state.queue)); }
  function saveCache() {
    if (!state.household) return;
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      userId: state.session?.user?.id,
      household: state.household,
      members: [...state.members],
      items: [...state.items.values()],
      knownNames: [...state.knownNames],
    }));
  }
  function nowIso() { return new Date().toISOString(); }
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  // ---------- views ----------
  function show(view) {
    for (const v of ['signin', 'nohousehold', 'main']) $('view-' + v).hidden = v !== view;
  }

  // ---------- auth ----------
  $('signin-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('signin-error').textContent = '';
    $('signin-button').disabled = true;
    const { error } = await sb.auth.signInWithPassword({
      email: $('signin-email').value.trim(),
      password: $('signin-password').value,
    });
    $('signin-button').disabled = false;
    if (error) {
      $('signin-error').textContent = error.message === 'Invalid login credentials'
        ? 'That email and password don\'t match.' : error.message;
    }
  });

  async function signOut() {
    if (state.queue.length && !confirm(`${state.queue.length} change(s) haven't synced yet and will be lost. Sign out anyway?`)) return;
    state.queue = []; saveQueue();
    localStorage.removeItem(CACHE_KEY);
    if (state.channel) await sb.removeChannel(state.channel);
    state.channel = null; state.household = null; state.items.clear();
    await sb.auth.signOut();
    $('menu-dialog').close();
  }
  $('signout-2').addEventListener('click', signOut);
  $('menu-signout').addEventListener('click', signOut);

  sb.auth.onAuthStateChange((event, session) => {
    const prevUser = state.session?.user?.id;
    state.session = session;
    if (!session) { show('signin'); return; }
    if (prevUser !== session.user.id) setTimeout(start, 0); // outside the auth callback
  });

  // ---------- startup ----------
  async function start() {
    // Show cached list straight away so the app works with no signal
    const cache = loadJSON(CACHE_KEY, null);
    if (cache && cache.userId === state.session.user.id && cache.household) {
      state.household = cache.household;
      state.members = new Map(cache.members);
      state.items = new Map(cache.items.map((i) => [i.id, i]));
      state.knownNames = new Map(cache.knownNames || []);
      applyQueueLocally();
      enterMain();
    }
    await loadHousehold();
  }

  async function loadHousehold() {
    try {
      await sb.rpc('accept_invites');
      const { data: households, error } = await sb.from('households').select('id,name').order('created_at').limit(1);
      if (error) throw error;
      if (!households.length) { show('nohousehold'); return; }
      state.household = households[0];
      enterMain();
      await refresh();
      subscribe();
      flush();
      loadKnownNames();
    } catch (err) {
      console.warn('load failed', err);
      if (!state.household) show('nohousehold');
      setSync();
    }
  }
  $('retry-household').addEventListener('click', loadHousehold);

  function enterMain() {
    $('household-name').textContent = state.household.name;
    show('main');
    render();
  }

  async function refresh() {
    if (!state.household) return;
    const since = new Date(Date.now() - BASKET_HOURS * 3600e3).toISOString();
    const hid = state.household.id;
    const [items, members] = await Promise.all([
      sb.from('shopping_items').select('*').eq('household_id', hid)
        .or(`status.eq.needed,and(status.eq.bought,bought_at.gte.${since})`),
      sb.from('household_members').select('user_id,display_name').eq('household_id', hid),
    ]);
    if (items.error) throw items.error;
    if (members.error) throw members.error;
    state.members = new Map(members.data.map((m) => [m.user_id, m.display_name || 'Someone']));
    state.items = new Map(items.data.map((i) => [i.id, i]));
    applyQueueLocally();
    saveCache();
    render();
  }

  let membersLoading = false;
  async function loadMembers() {
    if (membersLoading) return;
    membersLoading = true;
    const { data } = await sb.from('household_members').select('user_id,display_name').eq('household_id', state.household.id);
    membersLoading = false;
    if (!data) return;
    state.members = new Map(data.map((m) => [m.user_id, m.display_name || 'Someone']));
    saveCache();
    render();
  }

  async function loadKnownNames() {
    // Names used before, for suggestions and remembering each item's aisle
    const { data, error } = await sb.from('shopping_items')
      .select('name,category,added_at').eq('household_id', state.household.id)
      .order('added_at', { ascending: false }).limit(1000);
    if (error) return;
    const map = new Map();
    for (const r of data) {
      const k = r.name.toLowerCase();
      const cur = map.get(k);
      if (cur) cur.count++;
      else map.set(k, { name: r.name, category: r.category, count: 1 });
    }
    state.knownNames = map;
    saveCache();
  }

  // ---------- realtime ----------
  function subscribe() {
    if (state.channel) sb.removeChannel(state.channel);
    const hid = state.household.id;
    let firstSubscribe = true;
    state.channel = sb.channel('items-' + hid)
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'shopping_items', filter: `household_id=eq.${hid}` },
        (payload) => {
          const row = payload.new;
          if (!row || !row.id) return;
          state.items.set(row.id, row);
          applyQueueLocally(row.id);
          if (row.name) rememberName(row.name, row.category);
          const unknown = [row.added_by, row.bought_by, row.updated_by].some((u) => u && !state.members.has(u));
          if (unknown) loadMembers();
          saveCache();
          render();
        })
      .subscribe((status) => {
        state.live = status === 'SUBSCRIBED';
        setSync();
        if (status === 'SUBSCRIBED') {
          if (!firstSubscribe) refresh().catch(() => {});
          firstSubscribe = false;
          flush();
        }
      });
  }

  // ---------- local changes + queue ----------
  function applyOp(op) {
    if (op.type === 'insert') {
      if (!state.items.has(op.row.id)) state.items.set(op.row.id, { ...op.row, _pending: true });
    } else if (op.type === 'update') {
      const cur = state.items.get(op.id);
      if (cur) state.items.set(op.id, { ...cur, ...op.fields, _pending: true });
    }
  }
  function applyQueueLocally(onlyId) {
    for (const op of state.queue) {
      const id = op.type === 'insert' ? op.row.id : op.id;
      if (!onlyId || id === onlyId) applyOp(op);
    }
  }
  function enqueue(op) {
    state.queue.push(op);
    saveQueue();
    applyOp(op);
    saveCache();
    render();
    flush();
  }

  async function flush() {
    if (state.flushing || !state.queue.length || !state.session) return;
    state.flushing = true;
    setSync();
    try {
      while (state.queue.length) {
        const op = state.queue[0];
        let res;
        if (op.type === 'insert') {
          res = await sb.from('shopping_items').insert(op.row);
          if (res.error && res.error.code === '23505') res = { error: null }; // already saved earlier
        } else {
          res = await sb.from('shopping_items').update(op.fields).eq('id', op.id);
        }
        if (res.error) {
          if (isNetworkError(res.error)) break; // keep it, try again later
          console.warn('change rejected', res.error);
          toast('A change couldn\'t be saved: ' + res.error.message);
        }
        state.queue.shift();
        saveQueue();
      }
    } finally {
      state.flushing = false;
      setSync();
    }
    if (!state.queue.length) {
      // Clear the pending marks
      for (const [id, it] of state.items) if (it._pending) { const c = { ...it }; delete c._pending; state.items.set(id, c); }
      render();
    }
  }
  function isNetworkError(err) {
    const m = String(err.message || err).toLowerCase();
    return !navigator.onLine || m.includes('fetch') || m.includes('network') || m.includes('load failed')
      || err.code === '' || err.status === 0 || (err.status >= 500);
  }

  // ---------- actions ----------
  function guessCategory(name) {
    const known = state.knownNames.get(name.toLowerCase());
    if (known && known.category) return known.category;
    const n = ' ' + name.toLowerCase() + ' ';
    let best = null, bestLen = 0;
    for (const [cat, words] of Object.entries(KEYWORDS)) {
      for (const w of words.split(' ')) {
        if (w.length > bestLen && n.includes(w)) { best = cat; bestLen = w.length; }
      }
    }
    return best || 'Other';
  }
  function rememberName(name, category) {
    const k = name.toLowerCase();
    const cur = state.knownNames.get(k);
    state.knownNames.set(k, { name, category: category || cur?.category || null, count: (cur?.count || 0) + (cur ? 0 : 1) });
  }

  function parseEntry(text) {
    let name = text.trim().replace(/\s+/g, ' ');
    let quantity = null;
    let m = name.match(/^(\d+(?:\.\d+)?\s*(?:x|kg|g|l|ml|pack|packs|tins?|bottles?)?)\s+(.+)$/i);
    if (m) { quantity = m[1].replace(/\s*x$/i, ''); name = m[2]; }
    else if ((m = name.match(/^(.+?)\s+x\s*(\d+)$/i))) { name = m[1]; quantity = m[2]; }
    if (name) name = name.charAt(0).toUpperCase() + name.slice(1);
    return { name, quantity };
  }

  function addItems(text) {
    const parts = text.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
    let skipped = [];
    for (const part of parts) {
      const { name, quantity } = parseEntry(part);
      if (!name) continue;
      const dup = [...state.items.values()].find((i) => i.status === 'needed' && i.name.toLowerCase() === name.toLowerCase());
      if (dup) {
        if (quantity && quantity !== dup.quantity) updateItem(dup.id, { quantity });
        else skipped.push(name);
        continue;
      }
      const row = {
        id: uuid(), household_id: state.household.id, name, quantity,
        category: guessCategory(name), status: 'needed', added_at: nowIso(),
        added_by: state.session.user.id,
      };
      rememberName(name, row.category);
      enqueue({ type: 'insert', row: stripLocal(row) });
    }
    if (skipped.length) toast(`${skipped.join(', ')} already on the list`);
  }
  function stripLocal(row) {
    const { added_by, ...rest } = row; // set by the database
    state.items.set(row.id, { ...row, _pending: true });
    return rest;
  }

  function updateItem(id, fields, undoLabel) {
    const before = state.items.get(id);
    if (!before) return;
    const at = nowIso();
    const f = { ...fields, updated_at: at };
    if (fields.status === 'bought') f.bought_at = at;
    enqueue({ type: 'update', id, fields: f });
    if (fields.status === 'bought') {
      // keep the local copy showing who bought it
      const cur = state.items.get(id);
      state.items.set(id, { ...cur, bought_by: state.session.user.id });
    }
    if (undoLabel) {
      const prev = { status: before.status };
      toast(undoLabel, () => updateItem(id, prev));
    }
  }

  // ---------- rendering ----------
  function itemsByStatus() {
    const since = Date.now() - BASKET_HOURS * 3600e3;
    const needed = [], basket = [];
    for (const it of state.items.values()) {
      if (it.status === 'needed') needed.push(it);
      else if (it.status === 'bought' && new Date(it.bought_at || it.updated_at).getTime() >= since) basket.push(it);
    }
    needed.sort((a, b) => a.added_at.localeCompare(b.added_at));
    basket.sort((a, b) => (b.bought_at || '').localeCompare(a.bought_at || ''));
    return { needed, basket };
  }

  function whoName(uid) {
    if (!uid) return 'Claude';
    if (uid === state.session?.user?.id) return 'You';
    return state.members.get(uid) || 'Someone';
  }

  function itemRow(it, inBasket) {
    const meta = [it.quantity, it.note].filter(Boolean).join(' · ');
    const by = inBasket ? whoName(it.bought_by) : whoName(it.added_by);
    const row = el('div', { class: 'item' + (inBasket ? ' done' : '') + (it._pending ? ' pending' : '') },
      el('button', {
        class: 'tick', type: 'button', 'aria-label': inBasket ? `Put ${it.name} back on the list` : `Tick off ${it.name}`,
        onclick: () => inBasket
          ? updateItem(it.id, { status: 'needed' }, `${it.name} back on the list`)
          : updateItem(it.id, { status: 'bought' }, `${it.name} ticked off`),
      }, el('span', { class: 'circle' })),
      el('button', { class: 'item-body', type: 'button', onclick: () => openEdit(it.id) },
        el('span', { class: 'item-name', text: it.name }),
        meta ? el('span', { class: 'item-meta', text: meta }) : null),
      el('span', { class: 'who', title: (inBasket ? 'Bought by ' : 'Added by ') + by, text: by === 'You' ? '' : by.slice(0, 1) }),
    );
    return row;
  }

  function render() {
    if (!state.household) return;
    const { needed, basket } = itemsByStatus();
    const list = $('list');
    list.replaceChildren();
    const groups = new Map();
    for (const it of needed) {
      const c = CATEGORIES.includes(it.category) ? it.category : 'Other';
      if (!groups.has(c)) groups.set(c, []);
      groups.get(c).push(it);
    }
    for (const cat of CATEGORIES) {
      const items = groups.get(cat);
      if (!items) continue;
      list.append(el('h3', { class: 'group', text: cat }), ...items.map((i) => itemRow(i, false)));
    }
    $('empty-list').hidden = needed.length > 0;
    $('basket').hidden = basket.length === 0;
    $('basket-count').textContent = `(${basket.length})`;
    $('basket-list').replaceChildren(...basket.map((i) => itemRow(i, true)));
    renderSuggestions();
    setSync();
  }

  function renderSuggestions() {
    const q = $('add-input').value.trim().toLowerCase();
    const box = $('suggestions');
    box.replaceChildren();
    if (!q) return;
    const onList = new Set([...state.items.values()].filter((i) => i.status === 'needed').map((i) => i.name.toLowerCase()));
    const matches = [...state.knownNames.values()]
      .filter((k) => k.name.toLowerCase().includes(q) && !onList.has(k.name.toLowerCase()) && k.name.toLowerCase() !== q)
      .sort((a, b) => (b.name.toLowerCase().startsWith(q) - a.name.toLowerCase().startsWith(q)) || b.count - a.count)
      .slice(0, 6);
    for (const m of matches) {
      box.append(el('button', {
        class: 'chip', type: 'button', text: m.name,
        onclick: () => { addItems(m.name); $('add-input').value = ''; renderSuggestions(); $('add-input').focus(); },
      }));
    }
  }

  function setSync() {
    const n = state.queue.length;
    const btn = $('sync-status');
    let cls, text;
    if (!state.online) { cls = 'offline'; text = n ? `Offline · ${n} waiting` : 'Offline'; }
    else if (n) { cls = 'busy'; text = `Saving ${n}`; }
    else if (state.live) { cls = 'live'; text = 'Live'; }
    else { cls = 'busy'; text = 'Connecting'; }
    btn.className = 'sync ' + cls;
    btn.querySelector('.sync-text').textContent = text;
  }
  $('sync-status').addEventListener('click', () => { flush(); refresh().catch(() => {}); });

  // ---------- add bar ----------
  $('add-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('add-input').value;
    if (!v.trim()) return;
    addItems(v);
    $('add-input').value = '';
    renderSuggestions();
  });
  $('add-input').addEventListener('input', renderSuggestions);

  // ---------- edit dialog ----------
  let editingId = null;
  const catSelect = $('edit-category');
  for (const c of CATEGORIES) catSelect.append(el('option', { value: c, text: c }));

  function openEdit(id) {
    const it = state.items.get(id);
    if (!it) return;
    editingId = id;
    $('edit-name').value = it.name;
    $('edit-quantity').value = it.quantity || '';
    $('edit-note').value = it.note || '';
    catSelect.value = CATEGORIES.includes(it.category) ? it.category : 'Other';
    const added = new Date(it.added_at);
    $('edit-meta').textContent = `Added by ${whoName(it.added_by)}, ${added.toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })}`;
    $('edit-dialog').showModal();
  }
  $('edit-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const it = state.items.get(editingId);
    if (!it) return $('edit-dialog').close();
    const fields = {
      name: $('edit-name').value.trim() || it.name,
      quantity: $('edit-quantity').value.trim() || null,
      note: $('edit-note').value.trim() || null,
      category: catSelect.value,
    };
    const changed = Object.fromEntries(Object.entries(fields).filter(([k, v]) => (it[k] ?? null) !== v));
    if (Object.keys(changed).length) {
      updateItem(editingId, changed);
      rememberName(fields.name, fields.category);
      const k = state.knownNames.get(fields.name.toLowerCase());
      if (k) k.category = fields.category;
    }
    $('edit-dialog').close();
  });
  $('edit-cancel').addEventListener('click', () => $('edit-dialog').close());
  $('edit-delete').addEventListener('click', () => {
    const it = state.items.get(editingId);
    $('edit-dialog').close();
    if (it) updateItem(it.id, { status: 'removed' }, `${it.name} deleted`);
  });

  // ---------- menu ----------
  $('menu-button').addEventListener('click', () => {
    $('menu-signed-in').textContent = 'Signed in as ' + (state.session?.user?.email || '');
    $('menu-name').value = state.members.get(state.session.user.id) || '';
    $('menu-password').value = '';
    $('menu-message').textContent = '';
    $('menu-dialog').showModal();
  });
  $('menu-save-name').addEventListener('click', async () => {
    const name = $('menu-name').value.trim();
    if (!name) return;
    const { error } = await sb.from('household_members').update({ display_name: name })
      .eq('household_id', state.household.id).eq('user_id', state.session.user.id);
    $('menu-message').textContent = error ? 'Couldn\'t save: ' + error.message : 'Name saved.';
    if (!error) { state.members.set(state.session.user.id, name); saveCache(); }
  });
  $('menu-save-password').addEventListener('click', async () => {
    const pw = $('menu-password').value;
    if (pw.length < 8) { $('menu-message').textContent = 'Use at least 8 characters.'; return; }
    const { error } = await sb.auth.updateUser({ password: pw });
    $('menu-message').textContent = error ? 'Couldn\'t change it: ' + error.message : 'Password changed.';
    if (!error) $('menu-password').value = '';
  });

  // ---------- tabs + history ----------
  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
    state.tab = b.dataset.tab;
    document.querySelectorAll('.tabs button').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    $('tab-list').hidden = state.tab !== 'list';
    $('tab-history').hidden = state.tab !== 'history';
    if (state.tab === 'history') loadHistory();
  }));
  document.querySelectorAll('.history-filters .chip').forEach((b) => b.addEventListener('click', () => {
    state.historyFilter = b.dataset.filter;
    document.querySelectorAll('.history-filters .chip').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    loadHistory();
  }));

  const VERB = { added: 'added', bought: 'bought', removed: 'deleted', restored: 'put back', edited: 'edited' };
  async function loadHistory() {
    const list = $('history-list');
    let q = sb.from('shopping_history').select('at,action,item_name,quantity,who')
      .eq('household_id', state.household.id).order('at', { ascending: false }).limit(300);
    if (state.historyFilter === 'bought') q = q.eq('action', 'bought').eq('undone', false);
    const { data, error } = await q;
    if (error) {
      list.replaceChildren(el('p', { class: 'empty', text: state.online ? 'Couldn\'t load history.' : 'History needs a connection.' }));
      $('top-items').replaceChildren();
      return;
    }
    $('history-empty').hidden = data.length > 0;
    list.replaceChildren();
    let day = null;
    for (const r of data) {
      const d = new Date(r.at);
      const dayLabel = d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
      if (dayLabel !== day) { day = dayLabel; list.append(el('h3', { class: 'group', text: dayLabel })); }
      const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
      list.append(el('div', { class: 'history-row' },
        el('span', { class: 'history-time', text: time }),
        el('span', { class: 'history-text', text: `${r.who} ${VERB[r.action] || r.action} ${r.item_name}${r.quantity ? ' (' + r.quantity + ')' : ''}` }),
      ));
    }
    // Most bought in the last 90 days
    const top = $('top-items');
    top.replaceChildren();
    if (state.historyFilter === 'bought' && data.length) {
      const cutoff = Date.now() - 90 * 86400e3;
      const counts = new Map();
      for (const r of data) if (new Date(r.at).getTime() >= cutoff) {
        const k = r.item_name.toLowerCase();
        counts.set(k, { name: r.item_name, n: (counts.get(k)?.n || 0) + 1 });
      }
      const best = [...counts.values()].sort((a, b) => b.n - a.n).slice(0, 8);
      if (best.length) {
        top.append(el('h3', { class: 'group', text: 'Most bought, last 90 days' }),
          el('p', { class: 'top-line', text: best.map((b) => `${b.name} ×${b.n}`).join(' · ') }));
      }
    }
  }

  // ---------- toast ----------
  let toastTimer = null, toastUndo = null;
  function toast(text, undo) {
    $('toast-text').textContent = text;
    toastUndo = undo || null;
    $('toast-undo').hidden = !undo;
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').hidden = true; toastUndo = null; }, 4000);
  }
  $('toast-undo').addEventListener('click', () => {
    if (toastUndo) toastUndo();
    toastUndo = null;
    $('toast').hidden = true;
  });

  // ---------- connectivity ----------
  window.addEventListener('online', () => { state.online = true; setSync(); flush(); refresh().catch(() => {}); });
  window.addEventListener('offline', () => { state.online = false; setSync(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.household) {
      state.online = navigator.onLine;
      flush();
      refresh().catch(() => {});
    }
  });
  setInterval(() => { if (state.queue.length) flush(); }, 15000);

  // ---------- offline app shell ----------
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('sw', e));
  }

  // Initial screen: getSession fires onAuthStateChange(INITIAL_SESSION)
  sb.auth.getSession().then(({ data }) => { if (!data.session) show('signin'); });

  // Expose for automated tests only
  window.__shopping = { state, refresh, flush };
})();
