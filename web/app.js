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

  // Used until the household's own list loads from the database (same as the database default:
  // Bring-style aisles in a typical UK Aldi walk order).
  const DEFAULT_CATEGORIES = [
    ['Fruits & Vegetables', '🥦'], ['Bread & Pastries', '🥖'], ['Meat & Fish', '🥩'],
    ['Milk & Cheese', '🧀'], ['Chilled & Convenience', '🥗'], ['Grain Products', '🍝'],
    ['Ingredients & Spices', '🧂'], ['Snacks & Sweets', '🍫'], ['Beverages', '🥤'],
    ['Household', '🧻'], ['Personal Care', '🧴'], ['Pet Supplies', '🐾'],
    ['Home & Garden', '🪴'], ['Frozen', '🧊'], ['Other', '📦'],
  ].map(([name, emoji], i) => ({ name, emoji, sort_order: i + 1 }));
  // Names from the first version of the app
  const LEGACY = {
    'Fruit & veg': 'Fruits & Vegetables', 'Bakery': 'Bread & Pastries', 'Meat & fish': 'Meat & Fish',
    'Dairy & eggs': 'Milk & Cheese', 'Chilled': 'Chilled & Convenience', 'Cupboard': 'Ingredients & Spices',
    'Drinks': 'Beverages', 'Snacks': 'Snacks & Sweets', 'Toiletries': 'Personal Care',
  };

  // Catalogue lookup: longest keyword that starts a word in the item name
  const CATALOG = [];
  for (const [category, emoji, words] of window.CATALOG || []) {
    for (const w of words.split('|')) CATALOG.push({ w, category, emoji });
  }
  CATALOG.sort((a, b) => b.w.length - a.w.length);
  const catalogCache = new Map();
  function lookup(name) {
    const key = name.toLowerCase().replace(/[^a-z0-9& ]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (catalogCache.has(key)) return catalogCache.get(key);
    const padded = ' ' + key + ' ';
    let hit = CATALOG.find((c) => padded.includes(' ' + c.w)) || null;
    // Words that move an item to a different aisle whatever it is ("tinned tomatoes", "frozen peas")
    const moved = /\b(frozen)\b/.test(key) ? 'Frozen'
      : /\b(tinned|canned|tin of|can of|dried|jar of)\b/.test(key) ? 'Ingredients & Spices' : null;
    if (moved) {
      const emoji = moved === 'Frozen' ? (hit ? hit.emoji : '🧊')
        : /\b(tinned|canned|tin of|can of)\b/.test(key) ? '🥫'
        : (hit && hit.emoji === '🌿') ? 'img:icons/jar-herb.svg'
        : (hit && (hit.category === 'Ingredients & Spices' || hit.category === 'Fruits & Vegetables')) ? hit.emoji : '🫙';
      hit = { w: '', emoji, category: moved };
    }
    catalogCache.set(key, hit);
    return hit;
  }

  // ---------- state ----------
  const state = {
    session: null,
    household: null,           // { id, name }
    members: new Map(),        // user_id -> display_name
    items: new Map(),          // id -> item row (server row with local changes applied)
    categories: DEFAULT_CATEGORIES, // [{ name, emoji, sort_order }] in walk order
    queue: loadJSON(QUEUE_KEY, []),
    knownNames: new Map(),     // lowercase name -> { name, category, count }
    pantry: new Map(),         // item key -> pantry_estimate row (what's probably at home)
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
      categories: state.categories,
      knownNames: [...state.knownNames],
      pantry: [...state.pantry],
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
      state.pantry = new Map(cache.pantry || []);
      if (cache.categories && cache.categories.length) state.categories = cache.categories;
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
    const [items, members, cats] = await Promise.all([
      sb.from('shopping_items').select('*').eq('household_id', hid)
        .or(`status.eq.needed,and(status.eq.bought,bought_at.gte.${since})`),
      sb.from('household_members').select('user_id,display_name').eq('household_id', hid),
      sb.from('shopping_categories').select('name,emoji,sort_order').eq('household_id', hid).order('sort_order'),
    ]);
    if (items.error) throw items.error;
    if (members.error) throw members.error;
    if (!cats.error && cats.data.length) state.categories = cats.data;
    state.members = new Map(members.data.map((m) => [m.user_id, m.display_name || 'Someone']));
    state.items = new Map(items.data.map((i) => [i.id, i]));
    applyQueueLocally();
    saveCache();
    render();
    loadPantry();
  }

  // Same as private.item_key in the database: "Bananas", "banana " and "BANANA" match
  function itemKey(name) {
    return String(name).trim().toLowerCase().replace(/\s+/g, ' ').replace(/(es|s)$/, '');
  }

  async function loadPantry() {
    // Extra, never blocks the list: what's probably at home, and staples that have run out
    const { data, error } = await sb.from('pantry_estimate')
      .select('item_key,name,category,likely_status,staple,last_bought,told_status,told_at,times_bought')
      .eq('household_id', state.household.id);
    if (error || !data) return;
    state.pantry = new Map(data.map((r) => [r.item_key, r]));
    saveCache();
    renderUsual();
  }

  async function loadCategories() {
    const { data, error } = await sb.from('shopping_categories').select('name,emoji,sort_order')
      .eq('household_id', state.household.id).order('sort_order');
    if (error || !data.length) return;
    state.categories = data;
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
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'shopping_categories', filter: `household_id=eq.${hid}` },
        () => loadCategories())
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
  function categoryNames() { return state.categories.map((c) => c.name); }
  function normCategory(cat) {
    const c = LEGACY[cat] || cat;
    return categoryNames().includes(c) ? c : 'Other';
  }
  function guessCategory(name) {
    const known = state.knownNames.get(name.toLowerCase());
    if (known && known.category && categoryNames().includes(normCategory(known.category))
        && normCategory(known.category) !== 'Other') return normCategory(known.category);
    const hit = lookup(name);
    return hit ? normCategory(hit.category) : 'Other';
  }
  function iconEl(icon) {
    if (icon.startsWith('img:')) return el('span', { class: 'icon', 'aria-hidden': 'true' }, el('img', { src: icon.slice(4), alt: '' }));
    return el('span', { class: 'icon', 'aria-hidden': 'true', text: icon });
  }
  function iconFor(item) {
    const hit = lookup(item.name);
    if (hit) return hit.emoji;
    const cat = state.categories.find((c) => c.name === normCategory(item.category));
    return (cat && cat.emoji) || '🛒';
  }
  function rememberName(name, category) {
    const k = name.toLowerCase();
    const cur = state.knownNames.get(k);
    state.knownNames.set(k, { name, category: category || cur?.category || null, count: (cur?.count || 0) + (cur ? 0 : 1) });
  }

  const UNITS = { g: 'g', gram: 'g', grams: 'g', kg: 'kg', ml: 'ml', l: 'l', litre: 'l', litres: 'l', liter: 'l',
    pack: 'pack', packs: 'pack', tin: 'tin', tins: 'tin', bottle: 'bottle', bottles: 'bottle', jar: 'jar', jars: 'jar',
    bag: 'bag', bags: 'bag', box: 'box', boxes: 'box' };
  function parseEntry(text) {
    let name = text.trim().replace(/\s+/g, ' ');
    let quantity = null, unit = null;
    let m = name.match(/^(\d+(?:\.\d+)?)\s*(x|kg|g|grams?|ml|l|litres?|liter|packs?|tins?|bottles?|jars?|bags?|box(?:es)?)?\s+(.+)$/i);
    if (m) { quantity = m[1]; unit = m[2] ? (UNITS[m[2].toLowerCase()] || null) : null; name = m[3]; }
    else if ((m = name.match(/^(.+?)\s+x\s*(\d+)$/i))) { name = m[1]; quantity = m[2]; }
    if (name) name = name.charAt(0).toUpperCase() + name.slice(1);
    return { name, quantity, unit };
  }

  function addItems(text) {
    const parts = text.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
    let skipped = [];
    const atHome = [];
    for (const part of parts) {
      const { name, quantity, unit } = parseEntry(part);
      if (!name) continue;
      const dup = [...state.items.values()].find((i) => i.status === 'needed' && i.name.toLowerCase() === name.toLowerCase());
      if (dup) {
        if (quantity && (quantity !== dup.quantity || unit !== (dup.unit || null))) updateItem(dup.id, { quantity, unit });
        else skipped.push(name);
        continue;
      }
      const row = {
        id: uuid(), household_id: state.household.id, name, quantity, unit,
        category: guessCategory(name), status: 'needed', added_at: nowIso(),
        added_by: state.session.user.id,
      };
      rememberName(name, row.category);
      enqueue({ type: 'insert', row: stripLocal(row) });
      const p = state.pantry.get(itemKey(name));
      if (p && p.likely_status === 'have') atHome.push({ id: row.id, name, p });
    }
    if (skipped.length) toast(`${skipped.join(', ')} already on the list`);
    else if (atHome.length) {
      // Just a heads-up: the item is still added, Undo takes it off again
      const why = atHome.length === 1 ? ` (${haveReason(atHome[0].p)})` : '';
      toast(`Probably at home: ${atHome.map((a) => a.name).join(', ')}${why}`,
        () => atHome.forEach((a) => updateItem(a.id, { status: 'removed' })));
    }
  }
  function haveReason(p) {
    const told = p.told_status === 'have' && p.told_at && (!p.last_bought || p.told_at.slice(0, 10) >= p.last_bought);
    if (told) return `noted ${shortDay(p.told_at.slice(0, 10))}`;
    if (p.last_bought) return `bought ${shortDay(p.last_bought)}`;
    return 'noted';
  }
  function shortDay(isoDate) {
    const d = new Date(isoDate + 'T12:00:00');
    const days = Math.round((Date.now() - d.getTime()) / 864e5);
    if (days <= 0) return 'today';
    if (days === 1) return 'yesterday';
    if (days < 7) return d.toLocaleDateString('en-GB', { weekday: 'short' });
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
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
      // and count it as at home now, until the estimate reloads
      const k = itemKey(cur.name), p = state.pantry.get(k) || { item_key: k, name: cur.name, category: cur.category };
      state.pantry.set(k, { ...p, likely_status: 'have', last_bought: at.slice(0, 10), told_status: null });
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
    const qty = it.quantity ? (it.unit && it.unit !== 'each' ? `${it.quantity}${/^(g|kg|ml|l)$/.test(it.unit) ? '' : ' '}${it.unit}` : it.quantity) : null;
    const meta = [qty, it.brand, it.note, it.photo_path ? '📷' : null].filter(Boolean).join(' · ');
    const by = inBasket ? whoName(it.bought_by) : whoName(it.added_by);
    const toggle = () => inBasket
      ? updateItem(it.id, { status: 'needed' }, `${it.name} back on the list`)
      : updateItem(it.id, { status: 'bought' }, `${it.name} ticked off`);
    return el('div', { class: 'item' + (inBasket ? ' done' : '') + (it._pending ? ' pending' : '') },
      el('button', {
        class: 'item-main', type: 'button',
        'aria-label': inBasket ? `Put ${it.name} back on the list` : `Tick off ${it.name}`,
        onclick: toggle,
      },
        iconEl(iconFor(it)),
        el('span', { class: 'item-body' },
          el('span', { class: 'item-name', text: it.name }),
          meta ? el('span', { class: 'item-meta', text: meta }) : null),
        el('span', { class: 'who', title: (inBasket ? 'Bought by ' : 'Added by ') + by, text: by === 'You' ? '' : by.slice(0, 1) }),
      ),
      el('button', { class: 'edit', type: 'button', 'aria-label': `Edit ${it.name}`, onclick: () => openEdit(it.id), text: '⋯' }),
    );
  }

  function render() {
    if (!state.household) return;
    const { needed, basket } = itemsByStatus();
    const list = $('list');
    list.replaceChildren();
    const groups = new Map();
    for (const it of needed) {
      const c = normCategory(it.category);
      if (!groups.has(c)) groups.set(c, []);
      groups.get(c).push(it);
    }
    for (const cat of state.categories) {
      const items = groups.get(cat.name);
      if (!items) continue;
      list.append(
        el('h3', { class: 'group' }, el('span', { class: 'group-icon', 'aria-hidden': 'true', text: cat.emoji || '' }), cat.name),
        ...items.map((i) => itemRow(i, false)));
    }
    $('empty-list').hidden = needed.length > 0;
    $('basket').hidden = basket.length === 0;
    $('basket-count').textContent = `(${basket.length})`;
    $('basket-list').replaceChildren(...basket.map((i) => itemRow(i, true)));
    renderSuggestions();
    renderUsual();
    setSync();
  }

  // Items usually bought that have probably run out and aren't on the list
  function renderUsual() {
    const box = $('usual');
    if (!box || !state.household) return;
    const since = Date.now() - BASKET_HOURS * 3600e3;
    const onList = new Set();
    for (const i of state.items.values()) {
      if (i.status === 'needed' || (i.status === 'bought' && new Date(i.bought_at || i.updated_at).getTime() >= since)) onList.add(itemKey(i.name));
    }
    const rows = [...state.pantry.values()]
      .filter((p) => (p.staple || ['low', 'out'].includes(p.told_status)) && p.likely_status !== 'have' && !onList.has(p.item_key))
      .sort((a, b) => (b.times_bought || 0) - (a.times_bought || 0) || a.name.localeCompare(b.name))
      .slice(0, 30);
    box.hidden = rows.length === 0;
    $('usual-count').textContent = `(${rows.length})`;
    $('usual-list').replaceChildren(...rows.map((p) => {
      const sub = p.told_status && p.likely_status === p.told_status && (!p.last_bought || (p.told_at || '').slice(0, 10) >= p.last_bought)
        ? (p.told_status === 'low' ? 'Running low' : 'Run out') + ` · noted ${shortDay(p.told_at.slice(0, 10))}`
        : p.last_bought ? `Last bought ${shortDay(p.last_bought)}` : '';
      const add = () => { addItems(p.name); };
      return el('div', { class: 'item usual-item' },
        el('button', { class: 'item-main', type: 'button', 'aria-label': `Add ${p.name} to the list`, onclick: add },
          iconEl(iconFor({ name: p.name, category: p.category })),
          el('span', { class: 'item-body' },
            el('span', { class: 'item-name', text: p.name }),
            sub ? el('span', { class: 'item-meta', text: sub }) : null),
          el('span', { class: 'add-plus', 'aria-hidden': 'true', text: '+' })));
    }));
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
  function fillCategorySelect() {
    catSelect.replaceChildren(...state.categories.map((c) => el('option', { value: c.name, text: `${c.emoji || ''} ${c.name}`.trim() })));
  }

  function openEdit(id) {
    const it = state.items.get(id);
    if (!it) return;
    editingId = id;
    $('edit-name').value = it.name;
    $('edit-quantity').value = it.quantity || '';
    $('edit-unit').value = it.unit || '';
    $('edit-brand').value = it.brand || '';
    $('edit-note').value = it.note || '';
    editPhotoPath = it.photo_path || null;
    $('edit-photo-status').textContent = '';
    showEditPhoto();
    fillCategorySelect();
    catSelect.value = normCategory(it.category);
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
      unit: $('edit-unit').value || null,
      brand: $('edit-brand').value.trim() || null,
      note: $('edit-note').value.trim() || null,
      photo_path: editPhotoPath,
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

  // ---------- photos (private storage, signed links) ----------
  let editPhotoPath = null;
  const photoUrls = new Map();
  async function photoUrl(path) {
    const hit = photoUrls.get(path);
    if (hit && hit.expires > Date.now()) return hit.url;
    const { data, error } = await sb.storage.from('shopping-photos').createSignedUrl(path, 3600);
    if (error) return null;
    photoUrls.set(path, { url: data.signedUrl, expires: Date.now() + 3000e3 });
    return data.signedUrl;
  }
  async function showEditPhoto() {
    const img = $('edit-photo-img');
    $('edit-photo-remove').hidden = !editPhotoPath;
    if (!editPhotoPath) { img.hidden = true; img.removeAttribute('src'); return; }
    const url = await photoUrl(editPhotoPath);
    if (url) { img.src = url; img.hidden = false; } else { img.hidden = true; $('edit-photo-status').textContent = 'Photo needs a connection to show.'; }
  }
  function shrinkImage(file, maxSide = 1280) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        c.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not read the photo'))), 'image/jpeg', 0.8);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read the photo')); };
      img.src = url;
    });
  }
  $('edit-photo-input').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file || !editingId) return;
    $('edit-photo-status').textContent = 'Uploading…';
    try {
      const blob = await shrinkImage(file);
      const path = `${state.household.id}/${editingId}/${uuid()}.jpg`;
      const { error } = await sb.storage.from('shopping-photos').upload(path, blob, { contentType: 'image/jpeg' });
      if (error) throw error;
      editPhotoPath = path;
      $('edit-photo-status').textContent = 'Photo added. Tap Save to keep it.';
      showEditPhoto();
    } catch (err) {
      $('edit-photo-status').textContent = state.online ? 'Couldn\'t upload: ' + (err.message || err) : 'Adding a photo needs a connection.';
    }
  });
  $('edit-photo-remove').addEventListener('click', () => {
    editPhotoPath = null;
    $('edit-photo-status').textContent = 'Photo will be removed when you tap Save.';
    showEditPhoto();
  });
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

  // ---------- aisle order ----------
  let orderDraft = [];
  function renderOrder() {
    $('order-list').replaceChildren(...orderDraft.map((c, i) => el('li', { class: 'order-row' },
      el('span', { class: 'order-name', text: `${c.emoji || ''} ${c.name}`.trim() }),
      el('button', { type: 'button', class: 'order-move', 'aria-label': `Move ${c.name} up`, disabled: i === 0,
        onclick: () => { [orderDraft[i - 1], orderDraft[i]] = [orderDraft[i], orderDraft[i - 1]]; renderOrder(); }, text: '↑' }),
      el('button', { type: 'button', class: 'order-move', 'aria-label': `Move ${c.name} down`, disabled: i === orderDraft.length - 1,
        onclick: () => { [orderDraft[i + 1], orderDraft[i]] = [orderDraft[i], orderDraft[i + 1]]; renderOrder(); }, text: '↓' }),
    )));
  }
  $('menu-order').addEventListener('click', () => {
    $('menu-dialog').close();
    orderDraft = state.categories.map((c) => ({ ...c }));
    $('order-message').textContent = '';
    renderOrder();
    $('order-dialog').showModal();
  });
  $('order-cancel').addEventListener('click', () => $('order-dialog').close());
  $('order-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const rows = orderDraft.map((c, i) => ({ household_id: state.household.id, name: c.name, emoji: c.emoji, sort_order: i + 1 }));
    const { error } = await sb.from('shopping_categories').upsert(rows, { onConflict: 'household_id,name' });
    if (error) { $('order-message').textContent = state.online ? 'Couldn\'t save: ' + error.message : 'You need a connection to change the order.'; return; }
    state.categories = rows.map(({ name, emoji, sort_order }) => ({ name, emoji, sort_order }));
    saveCache();
    render();
    $('order-dialog').close();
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
  // What undoing a history entry means, or null if the item has changed since
  const EDITABLE = ['name', 'quantity', 'unit', 'brand', 'note', 'category', 'photo_path'];
  function undoFor(ev, cur, all) {
    if (!cur) return null;
    const name = ev.item_name;
    switch (ev.action) {
      case 'added': return cur.status === 'needed' ? { fields: { status: 'removed' }, label: `${name} taken off the list` } : null;
      case 'bought': return cur.status === 'bought' ? { fields: { status: 'needed' }, label: `${name} back on the list` } : null;
      case 'removed': return cur.status === 'removed' ? { fields: { status: 'needed' }, label: `${name} back on the list` } : null;
      case 'restored': {
        if (cur.status !== 'needed') return null;
        const before = all.find((x) => x.item_id === ev.item_id && new Date(x.at) < new Date(ev.at) && (x.action === 'bought' || x.action === 'removed'));
        if (!before) return null;
        return before.action === 'bought'
          ? { fields: { status: 'bought' }, label: `${name} ticked off again` }
          : { fields: { status: 'removed' }, label: `${name} deleted again` };
      }
      case 'edited': {
        const ch = ev.changes || {};
        const keys = Object.keys(ch).filter((k) => EDITABLE.includes(k));
        if (!keys.length) return null;
        if (!keys.every((k) => JSON.stringify(cur[k] ?? null) === JSON.stringify(ch[k].to ?? null))) return null;
        if (keys.includes('name') && !ch.name.from) return null;
        return { fields: Object.fromEntries(keys.map((k) => [k, ch[k].from ?? null])), label: `edit to ${name}` };
      }
      default: return null;
    }
  }

  async function loadHistory() {
    const spendingMode = state.historyFilter === 'spending';
    $('spending').hidden = !spendingMode;
    $('history-list').hidden = spendingMode;
    $('top-items').hidden = spendingMode;
    $('history-empty').hidden = true;
    if (spendingMode) return loadSpending();
    const list = $('history-list');
    let q = sb.from('shopping_history').select('at,action,item_name,quantity,who,item_id,changes')
      .eq('household_id', state.household.id).order('at', { ascending: false }).limit(300);
    if (state.historyFilter === 'bought') q = q.eq('action', 'bought').eq('undone', false);
    const { data, error } = await q;
    if (error) {
      list.replaceChildren(el('p', { class: 'empty', text: state.online ? 'Couldn\'t load history.' : 'History needs a connection.' }));
      $('top-items').replaceChildren();
      return;
    }
    $('history-empty').hidden = data.length > 0;
    // Current state of each item, to know which changes can still be undone
    const ids = [...new Set(data.map((r) => r.item_id))];
    const current = new Map();
    for (let i = 0; i < ids.length; i += 100) {
      const { data: rows } = await sb.from('shopping_items').select('*').in('id', ids.slice(i, i + 100));
      for (const row of rows || []) current.set(row.id, row);
    }
    const latestSeen = new Set();
    list.replaceChildren();
    let day = null;
    for (const r of data) {
      const isLatest = !latestSeen.has(r.item_id);
      latestSeen.add(r.item_id);
      const undo = isLatest ? undoFor(r, current.get(r.item_id), data) : null;
      const d = new Date(r.at);
      const dayLabel = d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
      if (dayLabel !== day) { day = dayLabel; list.append(el('h3', { class: 'group', text: dayLabel })); }
      const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
      list.append(el('div', { class: 'history-row' },
        el('span', { class: 'history-time', text: time }),
        el('span', { class: 'history-text', text: `${r.who} ${VERB[r.action] || r.action} ${r.item_name}${r.quantity ? ' (' + r.quantity + ')' : ''}` }),
        undo ? el('button', { class: 'undo', type: 'button', 'aria-label': `Undo: ${undo.label}`, text: 'Undo',
          onclick: async (e) => {
            e.currentTarget.disabled = true;
            const row = current.get(r.item_id);
            if (!state.items.has(row.id)) state.items.set(row.id, row);
            updateItem(row.id, undo.fields);
            toast(`Undone: ${undo.label}`);
            setTimeout(loadHistory, 1200);
          } }) : null,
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

  // ---------- spending ----------
  let spendPeriod = 'month';
  document.querySelectorAll('#spend-periods .chip').forEach((b) => b.addEventListener('click', () => {
    spendPeriod = b.dataset.period;
    document.querySelectorAll('#spend-periods .chip').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    loadSpending();
  }));
  const money = (n) => (n < 0 ? '−£' : '£') + (Math.round(Math.abs(n) * 100) / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  function periodStart(p, now = new Date()) {
    if (p === 'month') return new Date(now.getFullYear(), now.getMonth(), 1);
    if (p === '3m') return new Date(now.getFullYear(), now.getMonth() - 2, 1);
    return new Date(now.getFullYear(), now.getMonth() - 11, 1);
  }
  function barList(title, rows, labelOf) {
    if (!rows.length) return null;
    const max = Math.max(...rows.map((r) => r.total), 0.01);
    return el('section', { class: 'spend-section' },
      el('h3', { class: 'group', text: title }),
      ...rows.filter((r) => r.total > 0).map((r) => el('div', { class: 'bar-row', title: `${labelOf(r)}: ${money(r.total)}` },
        el('span', { class: 'bar-label', text: labelOf(r) }),
        el('span', { class: 'bar-track' }, el('span', { class: 'bar', style: `width:${Math.max(2, (r.total / max) * 100)}%` })),
        el('span', { class: 'bar-value', text: money(r.total) }))));
  }
  function groupSum(lines, keyOf) {
    const m = new Map();
    for (const l of lines) {
      const k = keyOf(l);
      const cur = m.get(k) || { key: k, total: 0, count: 0 };
      cur.total += Number(l.line_total) || 0; cur.count++;
      m.set(k, cur);
    }
    return [...m.values()].sort((a, b) => b.total - a.total);
  }
  async function loadSpending() {
    const body = $('spending-body');
    const now = new Date();
    const start = periodStart(spendPeriod, now);
    const prevStart = new Date(start); prevStart.setMonth(prevStart.getMonth() - (spendPeriod === 'month' ? 1 : spendPeriod === '3m' ? 3 : 12));
    const { data, error } = await sb.from('spending')
      .select('purchased_at,retailer,category,item_name,line_total,receipt_id')
      .eq('household_id', state.household.id).gte('purchased_at', prevStart.toISOString())
      .order('purchased_at', { ascending: false }).limit(10000);
    if (error) {
      body.replaceChildren(el('p', { class: 'empty', text: state.online ? 'Couldn\'t load spending.' : 'Spending needs a connection.' }));
      return;
    }
    const cur = data.filter((l) => new Date(l.purchased_at) >= start);
    const prev = data.filter((l) => new Date(l.purchased_at) < start);
    if (!cur.length && !prev.length) {
      body.replaceChildren(el('div', { class: 'empty' },
        el('p', { text: 'No receipts yet.' }),
        el('p', { class: 'small', text: 'After a shop, send a photo of the receipt to Claude and say "add this receipt to the shopping list". Spending by shop, aisle and product appears here.' })));
      return;
    }
    const total = cur.reduce((a, l) => a + (Number(l.line_total) || 0), 0);
    const prevTotal = prev.reduce((a, l) => a + (Number(l.line_total) || 0), 0);
    const receipts = new Set(cur.map((l) => l.receipt_id)).size;
    const label = { month: 'This month', '3m': 'Last 3 months', year: 'Last 12 months' }[spendPeriod];
    const prevLabel = { month: 'last month', '3m': 'the 3 months before', year: 'the 12 months before' }[spendPeriod];
    const catEmoji = new Map(state.categories.map((c) => [c.name, c.emoji || '']));
    const products = groupSum(cur, (l) => l.item_name.toLowerCase()).filter((r) => r.total > 0).slice(0, 10)
      .map((r) => ({ ...r, name: cur.find((l) => l.item_name.toLowerCase() === r.key).item_name }));
    body.replaceChildren(...[
      el('div', { class: 'hero' },
        el('div', { class: 'hero-label', text: label }),
        el('div', { class: 'hero-number', text: money(total) }),
        el('div', { class: 'hero-sub', text: `${receipts} receipt${receipts === 1 ? '' : 's'}` + (prevTotal ? ` · ${money(prevTotal)} ${prevLabel}` : '') })),
      barList('By shop', groupSum(cur, (l) => l.retailer), (r) => r.key),
      barList('By aisle', groupSum(cur, (l) => normCategory(l.category)), (r) => `${catEmoji.get(r.key) || ''} ${r.key}`.trim()),
      barList('Top products', products, (r) => r.name),
    ].filter(Boolean));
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
