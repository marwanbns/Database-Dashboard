'use strict';
/*  pg·lens — interface.
    Rien n'est jamais écrit en base : chaque action devient une « opération » de brouillon
    qui génère le SQL (et le script Python psycopg2) correspondant.                        */

// ═════════════════════════ utilitaires ═════════════════════════
const $ = (s, el = document) => el.querySelector(s);
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') for (const [sk, sv] of Object.entries(v)) { if (sv == null) continue; if (sk.startsWith('--')) el.style.setProperty(sk, sv); else el.style[sk] = sv; }
    else if (k === 'checked' || k === 'value' || k === 'disabled' || k === 'selected') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(k instanceof Node ? k : String(k));
  return el;
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const trunc = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const uid = () => Math.random().toString(36).slice(2, 10);
const HUES = [228, 262, 188, 160, 300, 335, 18, 42, 205, 280];
const hueOf = s => { let x = 7; for (const c of String(s)) x = (x * 31 + c.charCodeAt(0)) >>> 0; return HUES[x % HUES.length]; };
const human = b => {
  if (b == null) return '—';
  const u = ['o', 'Ko', 'Mo', 'Go', 'To']; let i = 0; let n = Number(b);
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)) + ' ' + u[i];
};
const compact = n => (n == null ? '' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n));
const truthy = v => v === true || /^(t|true|1|yes|on|oui|vrai)$/i.test(String(v));
const same = (a, b) => (a === null || b === null || typeof a === 'object' || typeof b === 'object')
  ? JSON.stringify(a) === JSON.stringify(b) : String(a) === String(b);

function toast(msg, err) {
  const t = h('div', { class: 'toast' + (err ? ' err' : '') }, msg);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), err ? 6000 : 3200);
}

const URLP = new URLSearchParams(location.search);
const MODE = URLP.get('mode');
const DOC = MODE === 'doc';                 // onglet « documents » plein écran
const FIL = MODE === 'fil' || DOC;          // onglet plein écran en lecture seule (fils ou documents)

/** Rendu Markdown sûr (marked + DOMPurify embarqués) ; texte brut si indisponible ou désactivé. */
if (window.DOMPurify) {
  DOMPurify.addHook('afterSanitizeAttributes', n => { if (n.tagName === 'A') { n.setAttribute('target', '_blank'); n.setAttribute('rel', 'noopener noreferrer'); } });
}
function mdNode(text) {
  if (text == null) return h('span', { class: 'null' }, 'NULL');
  const s = String(text);
  if (!S.md || !window.marked || !window.DOMPurify) return h('div', { class: 'txt' }, s);
  const el = h('div', { class: 'txt md' });
  try { el.innerHTML = DOMPurify.sanitize(marked.parse(s, { gfm: true, breaks: true })); } catch { el.textContent = s; el.className = 'txt'; }
  return el;
}

// ═════════════════════════ générateur SQL ═════════════════════════
const RESERVED = new Set(('all analyse analyze and any array as asc asymmetric authorization binary both case cast check collate column ' +
  'concurrently constraint create cross current_catalog current_date current_role current_schema current_time current_timestamp ' +
  'current_user default deferrable desc distinct do else end except false fetch for foreign freeze from full grant group having ilike ' +
  'in initially inner intersect into is isnull join lateral leading left like limit localtime localtimestamp natural not notnull null ' +
  'offset on only or order outer overlaps placing primary references returning right select session_user similar some symmetric table ' +
  'tablesample then to trailing true union unique user using variadic verbose when where window with').split(' '));
const qi = n => (/^[a-z_][a-z0-9_$]*$/.test(n) && !RESERVED.has(n) ? n : '"' + String(n).replace(/"/g, '""') + '"');
const qt = (schema, table) => (schema === 'public' ? '' : qi(schema) + '.') + qi(table);
const isArr = t => /\[\]$/.test(t || '');
const baseType = t => (t || '').toLowerCase().replace(/\[\]$/, '').replace(/\(.*\)/, '').trim();
const NUM = /^(smallint|integer|bigint|numeric|decimal|real|double precision|oid)$/;
const NUMRE = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/;
const sq = s => "'" + s.replace(/'/g, "''") + "'";
const isJson = t => !isArr(t) && /^jsonb?$/.test(baseType(t));

function pgArray(a) {
  return '{' + a.map(x => x === null ? 'NULL' : Array.isArray(x) ? pgArray(x)
    : '"' + String(typeof x === 'object' ? JSON.stringify(x) : x).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"').join(',') + '}';
}
function lit(v, type) {
  if (v === null || v === undefined) return 'NULL';
  const bt = baseType(type);
  if (isArr(type)) return sq(Array.isArray(v) ? pgArray(v) : String(v));
  if (NUM.test(bt) && NUMRE.test(String(v))) return String(v);
  if (bt === 'boolean') return truthy(v) ? 'TRUE' : 'FALSE';
  if (isJson(type) || typeof v === 'object') return sq(JSON.stringify(v));
  return sq(String(v));
}
function pyVal(v, type) {
  if (v === null || v === undefined) return null;
  const bt = baseType(type);
  if (isJson(type)) return JSON.stringify(v);
  if (isArr(type)) return Array.isArray(v) ? v : String(v);
  if (bt === 'boolean') return truthy(v);
  if (NUM.test(bt) && typeof v === 'string' && /^-?\d+$/.test(v)) return { py: v };
  if (typeof v === 'object') return JSON.stringify(v);
  return v;
}
function pyLit(v) {
  if (v === null || v === undefined) return 'None';
  if (v === true) return 'True';
  if (v === false) return 'False';
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v)) return '[' + v.map(pyLit).join(', ') + ']';
  if (typeof v === 'object' && 'py' in v) return v.py;
  return JSON.stringify(String(v));
}
/** Requête paramétrée : morceaux de texte + valeurs typées. */
class Q {
  constructor() { this.parts = []; }
  t(...s) { this.parts.push(...s); return this; }
  p(v, type, cast = false) { this.parts.push({ v, type: type || 'text', cast }); return this; }
}
function render(q, mode) {
  const hasP = q.parts.some(x => typeof x !== 'string');
  let text = ''; const params = [];
  for (const x of q.parts) {
    if (typeof x === 'string') { text += mode === 'py' && hasP ? x.replace(/%/g, '%%') : x; continue; }
    const cast = x.cast || isJson(x.type) ? '::' + x.type : '';
    if (mode === 'sql') text += lit(x.v, x.type) + cast;
    else { text += '%s' + cast; params.push(pyVal(x.v, x.type)); }
  }
  return { text, params, hasP };
}

// ═════════════════════════ état ═════════════════════════
const S = {
  server: null, conn: null, databases: [], selected: new Set(), dbFilter: '',
  schemas: {}, schemaLoading: {}, authDetected: {}, authOverride: {},
  view: 'home', db: null, tab: null, tfilter: '',
  grid: null, users: null, clip: null,
  ops: [], draftTab: 'sql', draftOpen: true, md: true, threadPreset: null,
  labels: {},   // cache des libellés de clés étrangères (ex. assistant_id → assistants.name)
};
const store = {
  load() { try { return JSON.parse(localStorage.getItem('pglens') || '{}'); } catch { return {}; } },
  save() {
    try {
      localStorage.setItem('pglens', JSON.stringify({
        ops: S.ops, selected: [...S.selected], auth: S.authOverride, conn: S.conn, draftTab: S.draftTab, md: S.md,
      }));
    } catch { /* stockage indisponible : pas grave */ }
  },
};

// ═════════════════════════ API ═════════════════════════
async function api(path, opts) {
  const r = await fetch(path, opts);
  const d = await r.json().catch(() => ({ error: r.statusText }));
  if (!r.ok || d.error) throw new Error(d.error || r.statusText);
  return d;
}
const get = (db, ep, params) => api(`/api/db/${encodeURIComponent(db)}/${ep}?` + new URLSearchParams(params));

// ═════════════════════════ schéma ═════════════════════════
const tbl = (db, schema, name) => S.schemas[db]?.tables.find(t => t.schema === schema && t.name === name);
const colOf = (t, n) => t.columns.find(c => c.name === n);
const colType = (t, n) => colOf(t, n)?.type || 'text';
const tkey = t => t.schema + '.' + t.name;
const fkOf = (db, t, col) => S.schemas[db].fks.find(f => f.from_schema === t.schema && f.from_table === t.name && f.from_col === col);
const childFks = (db, schema, table) => S.schemas[db].fks.filter(f => f.to_schema === schema && f.to_table === table);
const autoCol = (t, c) => c.generated || c.identity || /nextval\(/.test(c.default || '') || (t.pk.includes(c.name) && c.default != null);
const insertable = t => t.columns.filter(c => !autoCol(t, c)).map(c => c.name);
const whereFor = (t, row) => Object.fromEntries((t.pk.length ? t.pk
  : t.columns.filter(c => !isJson(c.type) && baseType(c.type) !== 'xml').map(c => c.name)).map(c => [c, row[c]]));
const rowKey = (t, row) => JSON.stringify(whereFor(t, row));

function bestCol(t) {
  const n = t.columns.map(c => c.name);
  return n.find(x => /^(title|titre|name|nom|label|subject|username|email|number|slug)$/i.test(x))
    || n.find(x => /(name|title|content|text|message|body|description)/i.test(x))
    || t.columns.find(c => !t.pk.includes(c.name) && /text|char/.test(c.type))?.name || null;
}
const dateCol = t => t.columns.find(c => /timestamp|date/.test(c.type) && /creat|date|_at$|time/.test(c.name))?.name;
function rowLabel(t, row) {
  const pk = t.pk.length ? t.pk.map(c => row[c] ?? '∅').join('/') : null;
  const b = bestCol(t);
  const s = b && row[b] != null ? trunc(String(row[b]), 42) : '';
  return [pk != null ? '#' + pk : '', s].filter(Boolean).join(' ');
}

function detectAuth(db) {
  const sc = S.schemas[db]; let best = null; let score = 0;
  for (const t of sc.tables) {
    const n = t.name.toLowerCase(); let s = 0;
    if (/^(auth_?)?(users?|accounts?|members?|customers?|profiles?|utilisateurs?|clients?|comptes?)$/.test(n)) s += 10;
    else if (/user|account|utilisateur|member|customer|client|compte/.test(n)) s += 4;
    const cols = t.columns.map(c => c.name.toLowerCase());
    if (cols.some(c => /^(e_?mail|mail|courriel)$/.test(c))) s += 3;
    if (cols.some(c => /^(username|user_name|login|identifiant)$/.test(c))) s += 3;
    if (cols.some(c => /pass|pwd|hash/.test(c))) s += 2;
    if (!t.pk.length) s -= 5;
    s += Math.min(4, childFks(db, t.schema, t.name).length);
    if (s > score) { score = s; best = t; }
  }
  return best && score >= 6 ? { schema: best.schema, table: best.name, ...labelCols(best) } : null;
}
function labelCols(t) {
  const n = t.columns.map(c => c.name);
  const pick = re => n.find(x => re.test(x.toLowerCase()));
  const mail = pick(/^(e_?mail|mail|courriel)$/);
  const label = pick(/^(username|user_name|login|identifiant|tgi|matricule|uid|name|full_name|display_name|nom)$/) || mail
    || n.find(x => !t.pk.includes(x)) || n[0];
  return { label, sub: mail && mail !== label ? mail : null };
}
const authOf = db => S.authOverride[db] || S.authDetected[db] || null;

function ensureSchema(db, refresh) {
  if (S.schemas[db] && !refresh) return Promise.resolve(S.schemas[db]);
  if (S.schemaLoading[db] && !refresh) return S.schemaLoading[db];
  S.schemaLoading[db] = get(db, 'schema', refresh ? { refresh: 1 } : {}).then(sc => {
    S.schemas[db] = sc;
    S.authDetected[db] = detectAuth(db);
    const o = S.authOverride[db];
    if (o && !tbl(db, o.schema, o.table)) delete S.authOverride[db];
    delete S.schemaLoading[db];
    return sc;
  }).catch(e => { delete S.schemaLoading[db]; throw e; });
  return S.schemaLoading[db];
}

// ═════════════════════════ opérations de brouillon ═════════════════════════
function opIndex() { const m = new Map(); for (const o of S.ops) if (o.key) m.set(o.key, o); return m; }
const opKey = (k, db, t, row) => `${k}|${db}|${tkey(t)}|${rowKey(t, row)}`;

function changed(op) {
  store.save();
  renderDraft(op?.id);
  refreshView();
  renderCrumbs();
}
function addOp(op) {
  op.id = op.id || uid();
  compile(op);
  S.ops.push(op);
  changed(op);
}
function removeOp(id) {
  S.ops = S.ops.filter(o => o.id !== id);
  changed();
}

function setCell(db, t, row, col, value) {
  const idx = opIndex();
  const key = opKey('u', db, t, row);
  let op = idx.get(key);
  const fresh = !op;
  if (fresh) op = { kind: 'update', db, key, data: { schema: t.schema, table: t.name, where: whereFor(t, row), changes: {}, orig: {}, label: rowLabel(t, row) } };
  if (same(value, row[col])) delete op.data.changes[col];
  else { op.data.changes[col] = value; op.data.orig[col] = row[col]; }
  if (!Object.keys(op.data.changes).length) { if (!fresh) removeOp(op.id); return; }
  if (fresh) addOp(op);
  else { compile(op); changed(op); }
}
function toggleDelete(db, t, row) {
  const idx = opIndex();
  const key = opKey('d', db, t, row);
  const ex = idx.get(key);
  if (ex) return removeOp(ex.id);
  const up = idx.get(opKey('u', db, t, row));
  if (up) S.ops = S.ops.filter(o => o !== up);
  addOp({ kind: 'delete', db, key, data: { schema: t.schema, table: t.name, where: whereFor(t, row), label: rowLabel(t, row) } });
}
function addInsert(db, t, rows, dup) {
  addOp({ kind: 'insert', db, data: { schema: t.schema, table: t.name, rows, dup: !!dup } });
}
function addAlter(db, t, data) {
  addOp({ kind: 'alter', db, data: { schema: t.schema, table: t.name, ...data } });
}

function addWhere(q, t, where) {
  q.t('\nWHERE ');
  Object.entries(where).forEach(([c, v], i) => {
    if (i) q.t(' AND ');
    if (v === null) q.t(qi(c) + ' IS NULL'); else q.t(qi(c) + ' = ').p(v, colType(t, c));
  });
}

/** Construit les instructions d'une opération (fait une seule fois, puis stocké). */
function compile(op) {
  const d = op.data;
  const t = tbl(op.db, d.schema || d.parent?.schema, d.table || d.parent?.table);
  const T = qt(t.schema, t.name);
  const st = []; const notes = [];
  if (op.kind === 'update') {
    const q = new Q().t(`UPDATE ${T}\nSET `);
    Object.entries(d.changes).forEach(([c, v], i) => { if (i) q.t(',\n    '); q.t(qi(c) + ' = ').p(v, colType(t, c)); });
    addWhere(q, t, d.where); q.t(';');
    st.push({ q });
    op.title = `Modifier ${t.name} ${d.label}`;
    op.sub = Object.keys(d.changes).join(', ');
    if (!t.pk.length) notes.push('⚠ table sans clé primaire : la condition porte sur toutes les colonnes');
  } else if (op.kind === 'delete') {
    const q = new Q().t(`DELETE FROM ${T}`); addWhere(q, t, d.where); q.t(';');
    st.push({ q });
    op.title = `Supprimer ${t.name} ${d.label}`;
    const kids = childFks(op.db, t.schema, t.name);
    if (kids.length) notes.push(`⚠ référencée par : ${[...new Set(kids.map(f => f.from_table))].join(', ')} (vérifiez ON DELETE)`);
  } else if (op.kind === 'insert') {
    const used = new Set(d.rows.flatMap(r => Object.keys(r)));
    const cols = t.columns.map(c => c.name).filter(c => used.has(c));
    const q = new Q();
    if (!cols.length) q.t(d.rows.map(() => `INSERT INTO ${T} DEFAULT VALUES;`).join('\n'));
    else {
      q.t(`INSERT INTO ${T} (${cols.map(qi).join(', ')})\nVALUES `);
      d.rows.forEach((r, ri) => {
        q.t(ri ? ',\n       (' : '(');
        cols.forEach((c, i) => { if (i) q.t(', '); if (c in r) q.p(r[c], colType(t, c)); else q.t('DEFAULT'); });
        q.t(')');
      });
      q.t(';');
    }
    st.push({ q });
    const keptPk = t.pk.filter(c => cols.includes(c) && !autoCol(t, colOf(t, c)));
    if (d.dup && keptPk.length) notes.push(`⚠ clé primaire (${keptPk.join(', ')}) reprise telle quelle : modifiez-la avant d'exécuter`);
    op.title = d.rows.length > 1 ? `Insérer ${d.rows.length} lignes dans ${t.name}` : `Insérer dans ${t.name}`;
    op.sub = d.source || '';
  } else if (op.kind === 'alter') {
    const q = new Q().t(`ALTER TABLE ${T} `);
    const c = d.col && qi(d.col);
    switch (d.action) {
      case 'add':
        q.t(`ADD COLUMN ${qi(d.name)} ${d.type}`);
        if (d.notnull) q.t(' NOT NULL');
        if (d.def) q.t(' DEFAULT ' + d.def);
        op.title = `Ajouter la colonne ${t.name}.${d.name}`; op.sub = d.type;
        if (d.notnull && !d.def) notes.push('⚠ NOT NULL sans DEFAULT échouera si la table contient des lignes');
        break;
      case 'rename': q.t(`RENAME COLUMN ${c} TO ${qi(d.name)}`); op.title = `Renommer ${t.name}.${d.col} → ${d.name}`; break;
      case 'drop': q.t(`DROP COLUMN ${c}`); op.title = `Supprimer la colonne ${t.name}.${d.col}`; break;
      case 'type':
        q.t(`ALTER COLUMN ${c} TYPE ${d.type} USING ${c}::${d.type}`);
        op.title = `Changer le type de ${t.name}.${d.col}`; op.sub = `${colType(t, d.col)} → ${d.type}`; break;
      case 'notnull':
        q.t(`ALTER COLUMN ${c} ${d.value ? 'SET' : 'DROP'} NOT NULL`);
        op.title = `${d.value ? 'Rendre obligatoire' : 'Autoriser NULL sur'} ${t.name}.${d.col}`; break;
      case 'default':
        q.t(`ALTER COLUMN ${c} ` + (d.def ? `SET DEFAULT ${d.def}` : 'DROP DEFAULT'));
        op.title = `Défaut de ${t.name}.${d.col}`; op.sub = d.def || 'supprimé'; break;
      case 'rename_table': q.t(`RENAME TO ${qi(d.name)}`); op.title = `Renommer la table ${t.name} → ${d.name}`; break;
    }
    q.t(';');
    st.push({ q });
  } else if (op.kind === 'copy') {
    compileCopy(op, t, st, notes);
  }
  op.notes = notes;
  op.out = st.map(s => ({ comment: s.comment || null, sql: render(s.q, 'sql').text, py: render(s.q, 'py') }));
}

/** Copie de lignes (ex. conversations) d'un utilisateur vers un autre, enfants (ex. messages) compris. */
/** Expression SQL produisant un nouvel identifiant texte (clé primaire texte sans valeur par défaut). */
function newIdExpr(type) {
  const t = (type || '').toLowerCase();
  if (!/^(text|character varying|varchar|character|char)/.test(t)) return null;
  const n = Number((t.match(/\((\d+)\)/) || [])[1]) || null;
  return !n || n >= 36 ? 'gen_random_uuid()::text' : `left(md5(random()::text), ${n})`;
}
function compileCopy(op, P, st, notes) {
  const d = op.data;
  const sc = S.schemas[op.db];
  const remapped = new Set(sc.fks.filter(f => f.to_schema === d.remap.schema && f.to_table === d.remap.table && f.to_col === d.remap.col)
    .map(f => `${f.from_schema}.${f.from_table}.${f.from_col}`));
  const rv = (t, c, v) => (v != null && remapped.has(`${tkey(t)}.${c}`) && String(v) === String(d.remap.from) ? d.remap.to : v);
  const pcols = insertable(P);
  const pkKept = P.pk.filter(c => pcols.includes(c));
  const genPk = Object.fromEntries(pkKept.map(c => [c, newIdExpr(colType(P, c))]).filter(x => x[1]));
  const manual = pkKept.filter(c => !genPk[c]);
  if (Object.keys(genPk).length) notes.push(`${P.name}.${Object.keys(genPk).join(', ')} : nouvel identifiant généré (${Object.values(genPk)[0]}) — modifiable dans le brouillon`);
  if (manual.length) notes.push(`⚠ ${P.name}.${manual.join(', ')} n'a pas de valeur par défaut : la valeur d'origine est reprise, à remplacer`);
  const childNames = new Map();
  for (const it of d.items) {
    const row = it.row; const q = new Q();
    const ov = it.overrides || {};
    const vals = pcols.map(c => (c in ov ? ov[c] : c === d.parent.fk_col ? d.target.value : rv(P, c, row[c])));
    const kids = (it.children || []).filter(g => g.rows.length);
    const parentInsert = ind => {
      q.t(`${ind}INSERT INTO ${qt(P.schema, P.name)} (${pcols.map(qi).join(', ')})\n${ind}VALUES (`);
      vals.forEach((v, i) => { if (i) q.t(', '); const c = pcols[i]; if (genPk[c] && !(c in ov)) q.t(genPk[c]); else q.p(v, colType(P, c)); });
      q.t(')');
    };
    if (!kids.length) { parentInsert(''); q.t(';'); }
    else {
      const refs = [...new Set(kids.map(g => g.ref_col))];
      q.t('WITH p AS (\n'); parentInsert('  '); q.t(`\n  RETURNING ${refs.map(qi).join(', ')}\n)`);
      kids.forEach((g, gi) => {
        const C = tbl(op.db, g.schema, g.table);
        const cc = insertable(C).filter(c => c !== g.fk_col);
        const kept = C.pk.filter(c => cc.includes(c));
        if (kept.length) notes.push(`⚠ ${C.name}.${kept.join(', ')} n'a pas de valeur par défaut : à remplacer`);
        childNames.set(C.name, (childNames.get(C.name) || 0) + g.rows.length);
        const last = gi === kids.length - 1; const ind = last ? '' : '  ';
        q.t(last ? '\n' : `,\nc${gi + 1} AS (\n`);
        q.t(`${ind}INSERT INTO ${qt(C.schema, C.name)} (${[g.fk_col, ...cc].map(qi).join(', ')})\n`);
        if (!cc.length) q.t(`${ind}SELECT p.${qi(g.ref_col)} FROM p, generate_series(1, ${g.rows.length})`);
        else {
          q.t(`${ind}SELECT p.${qi(g.ref_col)}, ${cc.map(c => 'v.' + qi(c)).join(', ')}\n${ind}FROM p, (VALUES\n`);
          g.rows.forEach((r, ri) => {
            q.t(`${ind}    (`);
            cc.forEach((c, ci) => { if (ci) q.t(', '); q.p(rv(C, c, r[c]), colType(C, c), ri === 0); });
            q.t(ri < g.rows.length - 1 ? '),\n' : ')\n');
          });
          q.t(`${ind}) AS v(${cc.map(qi).join(', ')})`);
        }
        q.t(last ? ';' : '\n  RETURNING 1\n)');
      });
    }
    const kidTxt = kids.map(g => `${g.rows.length} ${g.table}`).join(', ');
    st.push({ q, comment: `« ${rowLabel(P, row)} »` + (kidTxt ? ` + ${kidTxt}` : '') });
  }
  if (d.truncated) notes.push('⚠ plus de 500 lignes enfants : la copie est incomplète, découpez la sélection');
  const n = d.items.length;
  op.title = `Copier ${n} ${P.name} : ${d.src.label} → ${d.target.label}`;
  op.sub = [...childNames].map(([k, v]) => `+ ${v} ${k}`).join(', ');
}

/** Lignes « fantômes » (insertions en brouillon) à afficher pour une table. */
function draftRows(db, t, filter) {
  const out = [];
  for (const o of S.ops) {
    if (o.db !== db) continue;
    if (o.kind === 'insert' && o.data.schema === t.schema && o.data.table === t.name) {
      o.data.rows.forEach((r, i) => out.push({ row: r, op: o, index: i }));
    } else if (o.kind === 'copy' && o.data.parent.schema === t.schema && o.data.parent.table === t.name) {
      o.data.items.forEach((it, i) => out.push({
        row: { ...it.row, ...Object.fromEntries(t.columns.filter(c => autoCol(t, c)).map(c => [c.name, null])), [o.data.parent.fk_col]: o.data.target.value, ...(it.overrides || {}) },
        op: o, item: it, index: i, kids: it.children,
      }));
    }
  }
  return filter ? out.filter(x => String(x.row[filter.col]) === String(filter.val)) : out;
}
/** Modifie un champ d'une ligne en brouillon (INSERT ou élément copié). value === undefined → valeur par défaut / d'origine. */
function setDraftCell(dr, col, value) {
  if (dr.op.kind === 'insert') {
    if (value === undefined) delete dr.row[col]; else dr.row[col] = value;
  } else {
    const ov = dr.item.overrides || (dr.item.overrides = {});
    if (value === undefined) delete ov[col]; else ov[col] = value;
  }
  compile(dr.op); changed(dr.op);
}
function removeDraftRow(dr) {
  const list = dr.op.kind === 'insert' ? dr.op.data.rows : dr.op.data.items;
  if (list.length <= 1) return removeOp(dr.op.id);
  list.splice(dr.index, 1);
  compile(dr.op); changed(dr.op);
}
const draftEditable = (t, dr, c) => !c.generated && !(dr.op.kind === 'copy' && autoCol(t, c));
const draftChanged = (dr, col) => dr.op.kind === 'copy' && dr.item.overrides && col in dr.item.overrides;

function alterState(db, t) {
  const s = { renamed: {}, dropped: new Set(), added: [], typed: {} };
  for (const o of S.ops) {
    if (o.kind !== 'alter' || o.db !== db || o.data.schema !== t.schema || o.data.table !== t.name) continue;
    const d = o.data;
    if (d.action === 'rename') s.renamed[d.col] = d.name;
    if (d.action === 'drop') s.dropped.add(d.col);
    if (d.action === 'add') s.added.push({ name: d.name, type: d.type, op: o });
    if (d.action === 'type') s.typed[d.col] = d.type;
  }
  return s;
}

// ═════════════════════════ sortie SQL / Python ═════════════════════════
function stamp() { return new Date().toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }); }

function sqlChunks() {
  const c = S.conn || {};
  const out = [{ text: `-- pg·lens — brouillon du ${stamp()} — RIEN n'a été exécuté.\n-- Relisez, puis : psql -h ${c.host || 'localhost'} -p ${c.port || 5432} -U ${c.user || 'postgres'} -f brouillon.sql\n` }];
  let cur = null;
  S.ops.forEach((op, i) => {
    if (op.db !== cur) {
      out.push({ text: (cur ? '\nCOMMIT;\n' : '') + `\n\\connect ${op.db}\nBEGIN;\n` });
      cur = op.db;
    }
    let t = `\n-- [${i + 1}] ${op.title}${op.sub ? ' (' + op.sub + ')' : ''}\n`;
    for (const n of op.notes || []) t += `-- ${n}\n`;
    for (const s of op.out) t += (s.comment ? `-- ${s.comment}\n` : '') + s.sql + '\n';
    out.push({ text: t, op: op.id });
  });
  if (cur) out.push({ text: '\nCOMMIT;\n' });
  return out;
}
function pyChunks() {
  const c = S.conn || {};
  const out = [{ text: `"""pg·lens — brouillon du ${stamp()}. RIEN n'a été exécuté : relisez avant de lancer."""
import os
import psycopg2

CONN = dict(
    host=${JSON.stringify(c.host || 'localhost')},
    port=${Number(c.port) || 5432},
    user=${JSON.stringify(c.user || 'postgres')},
    password=os.environ.get("PGPASSWORD"),
)
` }];
  let cur = null;
  const close = () => '\nconn.close()  # le bloc « with » a fait COMMIT (ou ROLLBACK en cas d\'erreur)\n';
  S.ops.forEach((op, i) => {
    if (op.db !== cur) {
      out.push({ text: (cur ? close() : '') + `\n# ── base ${op.db} ${'─'.repeat(Math.max(4, 50 - op.db.length))}\nwith psycopg2.connect(dbname=${JSON.stringify(op.db)}, **CONN) as conn:\n    with conn.cursor() as cur:\n` });
      cur = op.db;
    }
    let t = `        # [${i + 1}] ${op.title}${op.sub ? ' (' + op.sub + ')' : ''}\n`;
    for (const n of op.notes || []) t += `        # ${n}\n`;
    for (const s of op.out) {
      if (s.comment) t += `        # ${s.comment}\n`;
      const body = s.py.text.replace(/\\/g, '\\\\').replace(/"""/g, '\\"\\"\\"').split('\n').join('\n            ');
      if (s.py.hasP) {
        const ps = s.py.params.map(pyLit);
        const args = ps.length === 1 ? `(${ps[0]},)` : ps.length <= 4 && ps.join(', ').length < 70 ? `(${ps.join(', ')})`
          : '(\n                ' + ps.join(',\n                ') + ',\n            )';
        t += `        cur.execute(\n            """${body}""",\n            ${args},\n        )\n`;
      } else t += `        cur.execute("""${body}""")\n`;
    }
    out.push({ text: t + '\n', op: op.id });
  });
  if (cur) out.push({ text: close() });
  return out;
}
function highlight(text, lang) {
  const re = lang === 'py'
    ? /(#[^\n]*)|("""[\s\S]*?"""|"(?:[^"\\\n]|\\.)*")|\b(import|with|as|for|in|None|True|False|dict)\b|\b(\d+)\b|\b(cur|conn|psycopg2|os)\b/g
    : /(--[^\n]*)|('(?:[^']|'')*')|\b(SELECT|INSERT|INTO|VALUES|UPDATE|SET|DELETE|FROM|WHERE|AND|OR|WITH|AS|RETURNING|ALTER|TABLE|ADD|COLUMN|DROP|RENAME|TO|TYPE|USING|DEFAULT|NOT|NULL|IS|BEGIN|COMMIT|TRUE|FALSE)\b|\b(\d+(?:\.\d+)?)\b|(\\connect|::[a-z][a-z0-9_ ]*(?:\[\])?)/g;
  let out = ''; let last = 0; let m;
  while ((m = re.exec(text))) {
    out += esc(text.slice(last, m.index));
    const cls = m[1] ? 'c' : m[2] ? 's' : m[3] ? 'k' : m[4] ? 'nb' : 'p';
    out += `<span class="${cls}">${esc(m[0])}</span>`;
    last = re.lastIndex;
  }
  return out + esc(text.slice(last));
}

// ═════════════════════════ panneau brouillon ═════════════════════════
function renderDraft(flashId) {
  const d = $('#draft');
  const n = S.ops.length;
  d.classList.toggle('collapsed', !S.draftOpen);
  d.classList.toggle('is-empty', !n);
  const chunks = S.draftTab === 'py' ? pyChunks() : sqlChunks();
  const full = () => chunks.map(c => c.text).join('');
  const head = h('div', { class: 'draft-head' },
    h('div', { class: 'ttl', onclick: () => { S.draftOpen = !S.draftOpen; renderDraft(); } },
      h('span', { class: 'dim' }, S.draftOpen ? '▾' : '▸'), 'Brouillon', h('span', { class: 'count' + (n ? '' : ' zero') }, n),
      h('span', { class: 'muted', style: { fontWeight: 400, fontSize: '12.5px' } }, n ? 'opération' + (n > 1 ? 's' : '') + ' à exécuter vous-même' : 'aucune modification')),
    h('div', { class: 'tabs' },
      h('button', { class: S.draftTab === 'sql' ? 'on' : '', onclick: () => { S.draftTab = 'sql'; store.save(); renderDraft(); } }, 'SQL'),
      h('button', { class: S.draftTab === 'py' ? 'on' : '', onclick: () => { S.draftTab = 'py'; store.save(); renderDraft(); } }, 'Python')),
    h('span', { class: 'spacer' }),
    n ? h('span', { class: 'dim', style: { fontSize: '12px' } }, 'Ctrl+Z annule la dernière') : null,
    h('button', {
      class: 'btn sm', disabled: !n, onclick: async () => {
        try { await navigator.clipboard.writeText(full()); toast('Copié dans le presse-papiers'); }
        catch { toast('Copie impossible (contexte non sécurisé) : utilisez Télécharger', true); }
      },
    }, 'Copier'),
    h('button', {
      class: 'btn sm', disabled: !n, onclick: () => {
        const blob = new Blob([full()], { type: 'text/plain' });
        const a = h('a', { href: URL.createObjectURL(blob), download: S.draftTab === 'py' ? 'brouillon_pglens.py' : 'brouillon_pglens.sql' });
        document.body.append(a); a.click(); a.remove();
      },
    }, 'Télécharger'),
    h('button', { class: 'btn sm ghost', disabled: !n, onclick: () => { if (confirm('Vider tout le brouillon ?')) { S.ops = []; changed(); } } }, 'Vider'));
  const body = h('div', { class: 'draft-body' });
  if (!n) {
    body.append(h('div', { class: 'draft-empty' },
      'Cliquez sur une valeur pour la modifier, cochez des lignes pour les copier, ou utilisez les menus de colonnes.', h('br'),
      'Chaque action ajoute ici la commande correspondante — sans jamais toucher la base.'));
  } else {
    const list = h('div', { class: 'oplist' }, S.ops.map((op, i) => h('div', { class: 'op', onclick: () => flash(op.id) },
      h('span', { class: 'n' }, i + 1),
      h('span', { class: 'ic ' + op.kind }, { update: '✎', insert: '+', delete: '−', alter: '⚙', copy: '⧉' }[op.kind]),
      h('div', { class: 'ot' }, op.title, h('small', null, [op.db, op.sub].filter(Boolean).join(' · '))),
      h('button', { class: 'x', title: 'Retirer du brouillon', onclick: e => { e.stopPropagation(); removeOp(op.id); } }, '×'))));
    const code = h('pre', { class: 'code', id: 'code' });
    code.innerHTML = chunks.map(c => c.op ? `<span class="blk" data-op="${c.op}">${highlight(c.text, S.draftTab)}</span>` : highlight(c.text, S.draftTab)).join('');
    body.append(list, code);
  }
  d.replaceChildren(head, body);
  if (flashId) flash(flashId);
}
function flash(id) {
  const el = document.querySelector(`#code .blk[data-op="${id}"]`);
  if (!el) return;
  const box = $('#code');
  if (el.offsetTop < box.scrollTop || el.offsetTop > box.scrollTop + box.clientHeight - 40) box.scrollTo({ top: el.offsetTop - 12, behavior: 'smooth' });
  el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 900);
}

// ═════════════════════════ panneau de droite ═════════════════════════
async function connect(e) {
  e?.preventDefault();
  const f = $('#connForm');
  const conn = { host: f.host.value.trim() || 'localhost', port: Number(f.port.value) || 5432, user: f.user.value.trim() || 'postgres' };
  const btn = $('#connBtn'); btn.disabled = true; btn.textContent = 'Connexion…';
  try {
    const d = await api('/api/connect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...conn, password: f.password.value }) });
    const changedServer = JSON.stringify(conn) !== JSON.stringify(S.conn);
    S.conn = conn; S.server = d.server; S.databases = d.databases;
    if (changedServer) { S.schemas = {}; S.authDetected = {}; S.labels = {}; }
    for (const db of [...S.selected]) if (!S.databases.some(x => x.name === db)) S.selected.delete(db);
    $('#serverInfo').replaceChildren(h('span', { class: 'chip teal' }, `● ${d.server.user}@${d.server.host}:${d.server.port}`), ' ',
      h('span', { class: 'chip' }, 'PG ' + String(d.server.version).split(' ')[0]));
    store.save();
    S.selected.forEach(db => loadSchemaQuiet(db));
    renderSide(); renderView(); renderCrumbs();
  } catch (err) {
    $('#serverInfo').replaceChildren(h('div', { class: 'err' }, err.message));
  } finally { btn.disabled = false; btn.textContent = 'Lister les bases'; }
}
function loadSchemaQuiet(db) {
  ensureSchema(db).then(() => { if (S.view === 'home') renderView(); }).catch(err => toast(`${db} : ${err.message}`, true));
}
function renderSide() {
  const list = $('#dbList');
  $('#dbCount').textContent = S.databases.length ? `(${S.selected.size}/${S.databases.length})` : '';
  if (!S.databases.length) { list.replaceChildren(h('div', { class: 'empty-small' }, S.server ? 'Aucune base visible.' : 'Connectez-vous pour voir les bases.')); return; }
  const q = S.dbFilter.toLowerCase();
  list.replaceChildren(...S.databases.filter(d => d.name.toLowerCase().includes(q)).map(d => {
    const on = S.selected.has(d.name);
    return h('label', { class: 'db-item' + (on ? ' on' : '') + (d.readable ? '' : ' off'), title: d.readable ? '' : 'Pas de droit CONNECT' },
      h('input', { type: 'checkbox', checked: on, disabled: !d.readable, onchange: ev => toggleDb(d.name, ev.target.checked) }),
      h('span', { class: 'swatch', style: { background: `hsl(${hueOf(d.name)} 75% 62%)` } }),
      h('span', { class: 'name' }, d.name),
      h('span', { class: 'size' }, human(d.size)));
  }));
}
function toggleDb(db, on) {
  if (on) { S.selected.add(db); loadSchemaQuiet(db); } else S.selected.delete(db);
  if (!on && S.db === db) goHome();
  store.save(); renderSide(); if (S.view === 'home') renderView(); else renderDock();
}

// ═════════════════════════ navigation ═════════════════════════
function renderCrumbs() {
  const c = $('#crumbs'); const kids = [];
  if (FIL) { c.replaceChildren(h('span', { class: 'cur' }, DOC ? 'Documents' : 'Fils de discussion'), S.db ? h('span', { class: 'sep' }, '·') : null, S.db ? h('span', null, S.db) : null); return; }
  const sep = () => h('span', { class: 'sep' }, '›');
  if (S.view === 'home') kids.push(h('span', { class: 'cur' }, 'Bases'));
  else {
    kids.push(h('button', { onclick: goHome }, 'Bases'), sep());
    if (S.tab) {
      kids.push(h('button', { onclick: () => openDb(S.db) }, S.db), sep(),
        h('span', { class: 'cur' }, { users: 'Utilisateurs', thread: 'Fils de discussion', docs: 'Documents' }[S.tab.kind] || S.tab.table));
    } else kids.push(h('span', { class: 'cur' }, S.db));
  }
  c.replaceChildren(...kids);
}
function goHome() { S.view = 'home'; S.db = null; S.tab = null; renderView(); renderCrumbs(); }
async function openDb(db) {
  S.view = 'db'; S.db = db; S.tab = null; S.tfilter = '';
  renderView(); renderCrumbs();
  try { await ensureSchema(db); } catch (e) { $('#work').replaceChildren(h('div', { class: 'empty err' }, e.message)); return; }
  if (S.db !== db) return;
  if (DOC) return openDocs(URLP.get('db') === db ? { doc: URLP.get('doc'), rel: URLP.get('rel') } : null);
  const a = authOf(db);
  if (a) openUsers(FIL ? 'thread' : 'users');
  else { const t = S.schemas[db].tables[0]; if (t) openTable(t.schema, t.name); else { renderView(); } }
}
function openTable(schema, table, filter) {
  S.tab = { kind: 'table', schema, table };
  S.grid = { key: `${S.db}|${schema}.${table}`, q: '', offset: 0, limit: 100, rows: [], has_more: false, sel: new Set(), loading: true, filter: filter || null };
  renderView(); renderCrumbs(); loadGrid();
}
function openUsers(kind = 'users') {
  S.tab = { kind };
  const a = authOf(S.db);
  const key = `${S.db}|${a.schema}.${a.table}`;
  if (!S.users || S.users.key !== key) S.users = { key, q: '', rows: [], cur: null, related: null, sel: {}, withKids: {}, loading: true };
  renderView(); renderCrumbs(); loadUsers();
}

/** Re-rend la vue courante en gardant la position de défilement. */
function refreshView() {
  const keep = {};
  document.querySelectorAll('[data-scroll]').forEach(el => { keep[el.dataset.scroll] = [el.scrollTop, el.scrollLeft]; });
  if (S.view === 'home') renderView(); else { renderTablesPane(); renderWork(); }
  document.querySelectorAll('[data-scroll]').forEach(el => { const k = keep[el.dataset.scroll]; if (k) { el.scrollTop = k[0]; el.scrollLeft = k[1]; } });
}

// ═════════════════════════ vue : accueil (bulles) ═════════════════════════
function renderView() {
  const v = $('#view');
  if (S.view === 'home') return renderHome(v);
  v.replaceChildren(h('div', { class: 'dock', id: 'dock' }), h('div', { class: 'explorer' },
    h('aside', { class: 'tables-pane', id: 'tpane' }), h('div', { class: 'work', id: 'work' })));
  renderDock(); renderTablesPane(); renderWork();
}
function hero(icon, title, text) {
  return h('div', { class: 'hero-empty' }, h('div', { class: 'big' }, icon), h('h2', null, title), h('p', null, text));
}
function renderHome(v) {
  const wrap = h('div', { class: 'home' });
  if (!S.server) wrap.append(hero('◎', 'Connectez-vous', "Renseignez l'hôte et le port (5432 par défaut) dans le panneau de droite, puis « Lister les bases »."));
  else if (!S.selected.size) wrap.append(hero('◌', 'Aucune base cochée', 'Cochez une ou plusieurs bases à droite : elles apparaîtront ici sous forme de bulles.'));
  else {
    const dbs = S.databases.filter(d => S.selected.has(d.name));
    const logs = dbs.map(d => Math.log10((d.size || 1e6) + 1));
    const lo = Math.min(...logs); const hi = Math.max(...logs);
    const bubbles = h('div', { class: 'bubbles' }, dbs.map((d, i) => {
      const k = hi > lo ? (logs[i] - lo) / (hi - lo) : 0.5;
      const size = Math.round(140 + k * 80);
      const sc = S.schemas[d.name]; const a = sc && authOf(d.name);
      return h('button', {
        class: 'bubble', title: `Explorer ${d.name}`, onclick: () => openDb(d.name),
        style: { width: size + 'px', height: size + 'px', '--hue': hueOf(d.name), animationDelay: `${-i * 1.7}s` },
      },
      h('div', { class: 'b-name' }, d.name),
      h('div', { class: 'b-meta' }, human(d.size) + (sc ? ` · ${sc.tables.length} table${sc.tables.length > 1 ? 's' : ''}` : '')),
      a ? h('div', { class: 'b-auth' }, '◉ ' + a.table) : null);
    }));
    wrap.append(h('div', { class: 'home-head' }, h('h1', null, 'Vos bases'),
      h('p', null, 'Cliquez sur une bulle pour explorer ses tables et ses utilisateurs.')), bubbles);
  }
  v.replaceChildren(wrap);
}
function renderDock() {
  const d = $('#dock'); if (!d) return;
  d.replaceChildren(h('button', { class: 'btn sm ghost', onclick: goHome }, '◂ Bulles'),
    ...S.databases.filter(x => S.selected.has(x.name) || x.name === S.db).map(x =>
      h('button', { class: 'mini' + (x.name === S.db ? ' cur' : ''), style: { '--hue': hueOf(x.name) }, onclick: () => openDb(x.name) },
        h('i'), x.name)));
}

// ═════════════════════════ vue : base (tables) ═════════════════════════
function renderTablesPane() {
  const p = $('#tpane'); if (!p) return;
  const sc = S.schemas[S.db];
  if (!sc) { p.replaceChildren(h('div', { class: 'loading' }, 'Lecture du schéma…')); return; }
  const a = authOf(S.db);
  const pending = new Set(S.ops.filter(o => o.db === S.db).map(o => `${o.data.schema || o.data.parent?.schema}.${o.data.table || o.data.parent?.table}`));
  const q = S.tfilter.toLowerCase();
  const items = [];
  if (a) items.push(h('div', { class: 'titem users' + (S.tab?.kind === 'users' ? ' cur' : ''), onclick: () => openUsers() },
    h('span', null, '◉'), h('span', { class: 'tn' }, 'Utilisateurs'), h('span', { class: 'tc' }, a.table)),
    h('div', { class: 'titem users' + (S.tab?.kind === 'thread' ? ' cur' : ''), onclick: () => openUsers('thread') },
      h('span', null, '☰'), h('span', { class: 'tn' }, 'Fils de discussion'), h('span', { class: 'tc' }, 'lecture')));
  const drel = docRelations(S.db)[0];
  if (drel) items.push(h('div', { class: 'titem users' + (S.tab?.kind === 'docs' ? ' cur' : ''), title: `${drel.parent.table} → ${drel.child.table}`, onclick: () => openDocs() },
    h('span', null, '▤'), h('span', { class: 'tn' }, 'Documents'), h('span', { class: 'tc' }, drel.child.table)));
  let lastSchema = null;
  for (const t of sc.tables) {
    if (q && !t.name.toLowerCase().includes(q)) continue;
    if (t.schema !== lastSchema) { items.push(h('div', { class: 'tgroup' }, t.schema)); lastSchema = t.schema; }
    const cur = S.tab?.kind === 'table' && S.tab.schema === t.schema && S.tab.table === t.name;
    items.push(h('div', { class: 'titem' + (cur ? ' cur' : ''), title: t.comment || tkey(t), onclick: () => openTable(t.schema, t.name) },
      pending.has(tkey(t)) ? h('span', { class: 'dotmark', title: 'Modifications en brouillon' }) : null,
      h('span', { class: 'tn' }, t.name), h('span', { class: 'tc' }, t.readable ? compact(t.estimate) : '🔒')));
  }
  if (!sc.tables.length) items.push(h('div', { class: 'empty-small' }, 'Aucune table.'));
  const input = h('input', { class: 'search', placeholder: 'Filtrer les tables…', value: S.tfilter });
  input.addEventListener('input', () => { S.tfilter = input.value; renderTablesPane(); const i = $('#tpane .search'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); });
  p.replaceChildren(input, h('div', { class: 'tlist', 'data-scroll': 'tlist' }, items));
}
function renderWork() {
  const w = $('#work'); if (!w) return;
  if (!S.schemas[S.db]) { w.replaceChildren(h('div', { class: 'loading' }, 'Chargement…')); return; }
  if (!S.tab) { w.replaceChildren(h('div', { class: 'empty' }, 'Choisissez une table à gauche.')); return; }
  if (S.tab.kind === 'users') renderUsers(w); else if (S.tab.kind === 'thread') renderThread(w);
  else if (S.tab.kind === 'docs') renderDocs(w); else renderGrid(w);
}

// ═════════════════════════ vue : grille d'une table ═════════════════════════
async function loadGrid() {
  const g = S.grid; const key = g.key;
  g.loading = true; renderWork();
  try {
    const params = { schema: S.tab.schema, table: S.tab.table, limit: g.limit, offset: g.offset, q: g.q };
    if (g.filter) Object.assign(params, { col: g.filter.col, val: g.filter.val });
    const d = await get(S.db, 'rows', params);
    if (S.grid?.key !== key) return;
    Object.assign(g, { rows: d.rows, has_more: d.has_more, loading: false, error: null });
  } catch (e) { Object.assign(g, { loading: false, error: e.message, rows: [] }); }
  renderWork();
}
function fmt(v, type) {
  if (v === null || v === undefined) return h('span', { class: 'null' }, 'NULL');
  if (typeof v === 'boolean') return h('span', { class: 'bool ' + (v ? 't' : 'f') }, v ? 'true' : 'false');
  if (typeof v === 'object') return h('span', { class: 'json' }, trunc(JSON.stringify(v), 90));
  const s = String(v);
  if (/timestamp|date|time/.test(type || '')) return h('span', { class: 'ts' }, s.replace('T', ' ').replace(/\.\d+/, ''));
  if (NUM.test(baseType(type))) return h('span', { class: 'num' }, s);
  return trunc(s.replace(/\s+/g, ' '), 90);
}
function renderGrid(w) {
  const t = tbl(S.db, S.tab.schema, S.tab.table); const g = S.grid;
  if (!t) { w.replaceChildren(h('div', { class: 'empty' }, 'Table introuvable.')); return; }
  const idx = opIndex(); const alt = alterState(S.db, t);
  const pkSet = new Set(t.pk);
  const head = h('div', { class: 'work-head' },
    h('h2', null, t.schema !== 'public' ? h('span', { class: 'dim' }, t.schema + '.') : null, t.name),
    h('span', { class: 'chip' }, `${t.columns.length} colonnes`),
    t.pk.length ? h('span', { class: 'chip' }, h('span', { class: 'pk' }, '🔑'), t.pk.join(', ')) : h('span', { class: 'chip warn' }, 'sans clé primaire'),
    t.estimate != null ? h('span', { class: 'chip' }, `≈ ${compact(t.estimate)} lignes`) : null,
    h('span', { class: 'spacer' }),
    h('button', { class: 'btn sm ghost', onclick: e => tableMenu(e.currentTarget, t) }, '⋯ Table'));
  const search = h('input', { class: 'search', placeholder: 'Rechercher dans les lignes… (Entrée)', value: g.q });
  search.addEventListener('keydown', e => { if (e.key === 'Enter') { g.q = search.value; g.offset = 0; loadGrid(); } });
  const selRows = g.rows.filter(r => g.sel.has(rowKey(t, r)));
  const toolbar = h('div', { class: 'toolbar' }, search,
    g.filter ? h('span', { class: 'chip accent' }, `${g.filter.col} = ${g.filter.val}`,
      h('button', { class: 'link', onclick: () => { g.filter = null; g.offset = 0; loadGrid(); } }, '✕')) : null,
    h('button', { class: 'btn sm', onclick: () => rowForm(t, null) }, '＋ Ligne'),
    h('button', { class: 'btn sm', onclick: () => addColumnForm(t) }, '＋ Colonne'),
    selRows.length ? [
      h('span', { class: 'chip accent' }, `${selRows.length} sélectionnée${selRows.length > 1 ? 's' : ''}`),
      h('button', { class: 'btn sm teal', onclick: () => duplicateRows(t, selRows) }, '⧉ Dupliquer'),
      h('button', { class: 'btn sm danger', onclick: () => { selRows.forEach(r => toggleDelete(S.db, t, r)); g.sel.clear(); refreshView(); } }, '− Supprimer'),
    ] : null,
    h('span', { class: 'spacer' }),
    h('span', { class: 'muted', style: { fontSize: '12.5px' } }, g.rows.length ? `${g.offset + 1}–${g.offset + g.rows.length}` : ''),
    h('button', { class: 'btn sm ghost', disabled: !g.offset, onclick: () => { g.offset = Math.max(0, g.offset - g.limit); loadGrid(); } }, '‹'),
    h('button', { class: 'btn sm ghost', disabled: !g.has_more, onclick: () => { g.offset += g.limit; loadGrid(); } }, '›'));

  const cols = t.columns;
  const allOn = g.rows.length && g.rows.every(r => g.sel.has(rowKey(t, r)));
  const thead = h('tr', null,
    h('th', { class: 'sel' }, h('input', { type: 'checkbox', checked: !!allOn, onchange: e => { g.rows.forEach(r => (e.target.checked ? g.sel.add(rowKey(t, r)) : g.sel.delete(rowKey(t, r)))); refreshView(); } })),
    cols.map(c => {
      const fk = fkOf(S.db, t, c.name);
      const nm = alt.renamed[c.name] ? [h('s', { class: 'dim' }, c.name), ' → ', alt.renamed[c.name]] : c.name;
      return h('th', { class: alt.dropped.has(c.name) ? 'col-drop' : '' },
        h('div', { class: 'th', title: 'Options de la colonne', onclick: e => columnMenu(e.currentTarget, t, c) },
          h('span', { class: 'cn' }, pkSet.has(c.name) ? h('span', { class: 'pk' }, '🔑') : null, nm,
            fk ? h('span', { class: 'fk', title: `→ ${fk.to_table}.${fk.to_col}` }, '↗') : null),
          h('span', { class: 'ct', title: c.enum ? c.enum.join(' · ') : null }, alt.typed[c.name] ? `${c.type} → ${alt.typed[c.name]}` : c.type + (c.enum ? ' · liste' : '') + (c.nullable ? '' : ' · not null'))));
    }),
    alt.added.map(a => h('th', { class: 'col-new' }, h('div', { class: 'th', onclick: e => openMenu(e.currentTarget, [['↺ Annuler l\'ajout', () => removeOp(a.op.id)]]) },
      h('span', { class: 'cn' }, '＋ ', a.name), h('span', { class: 'ct' }, a.type)))));
  const ghostCells = () => alt.added.map(() => h('td', { class: 'col-ghost' }, h('div', { class: 'cell' }, h('span', { class: 'null' }, 'défaut'))));

  const body = [];
  for (const dr of draftRows(S.db, t, g.filter)) {
    body.push(h('tr', { class: 'newrow', title: dr.op.title },
      h('td', { class: 'sel' }, h('button', { class: 'link', title: 'Retirer du brouillon', onclick: () => removeDraftRow(dr) }, '✕')),
      cols.map(c => h('td', { class: draftChanged(dr, c.name) ? 'changed' : '' },
        h('div', { class: 'cell' + (draftEditable(t, dr, c) ? ' editable' : ''), onclick: e => editDraftValue(e.currentTarget, t, dr, c.name) },
          !(c.name in dr.row) || (autoCol(t, c) && dr.row[c.name] == null) ? h('span', { class: 'null' }, dr.op.kind === 'insert' && !autoCol(t, c) ? 'défaut' : 'auto') : fmt(dr.row[c.name], c.type)))),
      ghostCells()));
  }
  for (const r of g.rows) {
    const k = rowKey(t, r);
    const up = idx.get(opKey('u', S.db, t, r)); const del = idx.has(opKey('d', S.db, t, r));
    const ch = up ? up.data.changes : {};
    body.push(h('tr', { class: del ? 'deleted' : '' },
      h('td', { class: 'sel' }, h('input', { type: 'checkbox', checked: g.sel.has(k), onchange: e => { e.target.checked ? g.sel.add(k) : g.sel.delete(k); refreshView(); } })),
      cols.map(c => {
        const has = c.name in ch;
        return h('td', { class: has ? 'changed' : '', title: has ? `en base : ${JSON.stringify(r[c.name])}` : null },
          h('div', { class: 'cell', onclick: e => !del && editValue(e.currentTarget, t, r, c.name) }, fmt(has ? ch[c.name] : r[c.name], c.type)));
      }), ghostCells()));
  }
  let content;
  if (g.loading && !g.rows.length) content = h('div', { class: 'loading' }, 'Lecture des lignes…');
  else if (g.error) content = h('div', { class: 'empty err' }, g.error);
  else content = h('div', { class: 'grid-wrap', 'data-scroll': 'grid' }, h('table', { class: 'grid' }, h('thead', null, thead), h('tbody', null, body)),
    !body.length ? h('div', { class: 'empty' }, g.q || g.filter ? 'Aucune ligne ne correspond.' : 'Table vide.') : null);
  w.replaceChildren(head, toolbar, content);
}
function duplicateRows(t, rows) {
  const cols = insertable(t);
  addInsert(S.db, t, rows.map(r => Object.fromEntries(cols.map(c => [c, r[c]]))), true);
  const kept = t.pk.filter(c => cols.includes(c));
  if (kept.length) toast(`⚠ ${kept.join(', ')} sans valeur par défaut : pensez à modifier la valeur dans le SQL`, true);
  S.grid.sel.clear(); refreshView();
}

// ═════════════════════════ vue : utilisateurs ═════════════════════════
async function loadUsers() {
  const u = S.users; const a = authOf(S.db); const key = u.key;
  u.loading = true; renderWork();
  try {
    const d = await get(S.db, 'rows', { schema: a.schema, table: a.table, limit: 300, q: u.q });
    if (S.users?.key !== key) return;
    u.rows = d.rows; u.has_more = d.has_more; u.error = null;
    if (u.cur) { const t = tbl(S.db, a.schema, a.table); u.cur = u.rows.find(r => rowKey(t, r) === rowKey(t, u.cur)) || u.cur; }
  } catch (e) { u.error = e.message; }
  u.loading = false; renderWork();
}
function duplicateUser(t, a, r) {
  const cols = insertable(t);
  const row = Object.fromEntries(cols.map(c => [c, r[c]]));
  if (a.label in row && typeof row[a.label] === 'string') row[a.label] += '_copie';
  addInsert(S.db, t, [row], true);
  const op = S.ops[S.ops.length - 1];
  S.users.cur = null; S.users.related = null; S.users.draftSel = { op: op.id, index: 0 };
  refreshView();
  toast('Copie créée en brouillon : cliquez sur ses champs pour les modifier');
}
async function selectUser(row) {
  const u = S.users; const a = authOf(S.db); const t = tbl(S.db, a.schema, a.table);
  u.draftSel = null;
  u.cur = row; u.related = null; u.sel = {}; renderWork();
  const refCols = [...new Set(childFks(S.db, t.schema, t.name).map(f => f.to_col))];
  try {
    const res = await Promise.all(refCols.map(c => get(S.db, 'related', { schema: t.schema, table: t.name, col: c, values: JSON.stringify([row[c]]) })));
    if (S.users !== u || u.cur !== row) return;
    u.related = res.flatMap(r => r.groups);
  } catch (e) { u.related = []; toast(e.message, true); }
  renderWork();
}
const userLabel = (a, row) => String(row?.[a.label] ?? '#' + row?.id);
const gk = g => `${g.schema}.${g.table}.${g.fk_col}`;

function renderUsers(w) {
  const a = authOf(S.db); const u = S.users; const sc = S.schemas[S.db];
  if (!a) { w.replaceChildren(h('div', { class: 'empty' }, "Aucune table d'utilisateurs détectée dans cette base.")); return; }
  const t = tbl(S.db, a.schema, a.table);
  const picker = h('div', { class: 'picker' }, 'Table',
    h('select', { onchange: e => { const [s, n] = e.target.value.split('\u0001'); const nt = tbl(S.db, s, n); S.authOverride[S.db] = { schema: s, table: n, ...labelCols(nt) }; store.save(); S.users = null; openUsers(); renderTablesPane(); } },
      sc.tables.map(x => h('option', { value: x.schema + '\u0001' + x.name, selected: x === t }, tkey(x).replace(/^public\./, '')))),
    'Libellé',
    h('select', { onchange: e => { S.authOverride[S.db] = { ...a, label: e.target.value }; store.save(); renderWork(); } },
      t.columns.map(c => h('option', { value: c.name, selected: c.name === a.label }, c.name))));
  const head = h('div', { class: 'work-head' }, h('h2', null, 'Utilisateurs'), h('span', { class: 'chip teal' }, '◉ ' + tkey(t).replace(/^public\./, '')),
    h('span', { class: 'spacer' }), picker);

  // liste
  const search = h('input', { class: 'search', placeholder: 'Rechercher un utilisateur… (Entrée)', value: u.q });
  search.addEventListener('keydown', e => { if (e.key === 'Enter') { u.q = search.value; loadUsers(); } });
  const idx = opIndex();
  const list = h('div', { class: 'ulist' }, search, h('div', { class: 'scroll', 'data-scroll': 'ulist' },
    u.loading && !u.rows.length ? h('div', { class: 'loading' }, 'Chargement…') : null,
    u.error ? h('div', { class: 'empty err' }, u.error) : null,
    draftRows(S.db, t).map(dr => {
      const lbl = String(dr.row[a.label] ?? 'nouvel utilisateur');
      const isCur = u.draftSel && u.draftSel.op === dr.op.id && u.draftSel.index === dr.index;
      return h('div', { class: 'uitem draftuser' + (isCur ? ' cur' : ''), onclick: () => { u.cur = null; u.related = null; u.draftSel = { op: dr.op.id, index: dr.index }; renderWork(); } },
        h('div', { class: 'avatar', style: { '--hue': hueOf(lbl) } }, lbl.slice(0, 1).toUpperCase()),
        h('div', { class: 'ul' }, h('b', null, lbl), h('span', null, h('span', { class: 'chip warn' }, 'brouillon'), ' ', a.sub && dr.row[a.sub] ? dr.row[a.sub] : '')));
    }),
    u.rows.map(r => {
      const lbl = userLabel(a, r); const isCur = u.cur && rowKey(t, r) === rowKey(t, u.cur);
      const del = idx.has(opKey('d', S.db, t, r));
      return h('div', { class: 'uitem' + (isCur ? ' cur' : '') + (S.clip && !isCur && S.clip.db === S.db ? ' target' : ''), onclick: () => selectUser(r) },
        h('div', { class: 'avatar', style: { '--hue': hueOf(lbl) } }, lbl.slice(0, 1).toUpperCase()),
        h('div', { class: 'ul' }, h('b', { style: del ? { textDecoration: 'line-through', color: 'var(--danger)' } : null }, lbl),
          h('span', null, [a.sub ? r[a.sub] : null, t.pk.map(c => `#${r[c]}`).join(' ')].filter(Boolean).join(' · '))));
    }),
    u.has_more ? h('div', { class: 'empty-small' }, 'Résultats limités à 300 : affinez la recherche.') : null));

  // détail
  const det = h('div', { class: 'udetail', 'data-scroll': 'udetail' });
  if (S.clip && S.clip.db === S.db && S.clip.authKey === u.key) det.append(clipBar(a, t));
  const dsel = u.draftSel && draftRows(S.db, t).find(x => x.op.id === u.draftSel.op && x.index === u.draftSel.index);
  if (!u.cur && dsel) {
    const r = dsel.row; const lbl = String(r[a.label] ?? 'nouvel utilisateur');
    det.append(h('div', { class: 'ucard' }, h('div', { class: 'avatar lg', style: { '--hue': hueOf(lbl) } }, lbl.slice(0, 1).toUpperCase()),
      h('div', { style: { flex: 1 } }, h('h3', null, lbl, ' ', h('span', { class: 'chip warn' }, 'brouillon')), h('div', { class: 'muted' }, `INSERT INTO ${t.name} — cliquez sur un champ pour le modifier`)),
      h('button', { class: 'btn sm ghost', onclick: () => { u.draftSel = null; removeDraftRow(dsel); } }, '✕ Retirer du brouillon')));
    det.append(h('div', { class: 'fields' }, t.columns.map(c => {
      const editable = draftEditable(t, dsel, c); const absent = !(c.name in r);
      return h('div', { class: 'field' + (editable ? '' : ' ro'), onclick: e => editable && editDraftValue(e.currentTarget, t, dsel, c.name) },
        h('div', { class: 'k' }, t.pk.includes(c.name) ? h('span', { class: 'pk' }, '🔑') : null, c.name, h('span', { class: 'dim mono', style: { fontSize: '10.5px' } }, c.type)),
        h('div', { class: 'v' }, absent ? h('span', { class: 'null' }, autoCol(t, c) ? 'auto' : 'défaut') : fmt(r[c.name], c.type)));
    })));
    det.append(h('div', { class: 'empty' }, 'Utilisateur pas encore créé : ses données liées apparaîtront une fois le SQL exécuté.'));
  } else if (!u.cur) det.append(hero('◉', 'Choisissez un utilisateur', 'Ses données liées (conversations, clés…) s\'afficheront ici. Cochez-les pour les copier vers un autre utilisateur.'));
  else {
    const r = u.cur; const lbl = userLabel(a, r);
    const up = idx.get(opKey('u', S.db, t, r)); const ch = up ? up.data.changes : {};
    const del = idx.has(opKey('d', S.db, t, r));
    det.append(h('div', { class: 'ucard' }, h('div', { class: 'avatar lg', style: { '--hue': hueOf(lbl) } }, lbl.slice(0, 1).toUpperCase()),
      h('div', { style: { flex: 1 } }, h('h3', null, lbl), h('div', { class: 'muted' }, [a.sub ? r[a.sub] : null, `${t.name} ${t.pk.map(c => '#' + r[c]).join(' ')}`].filter(Boolean).join(' · '))),
      h('button', { class: 'btn sm', title: 'Parcourir ses conversations et leurs messages', onclick: () => { S.tab = { kind: 'thread' }; refreshView(); renderCrumbs(); } }, '☰ Voir le fil'),
      h('button', { class: 'btn sm teal', title: 'Créer une copie en brouillon, puis modifier ses champs', onclick: () => duplicateUser(t, a, r) }, '⧉ Dupliquer'),
      h('button', { class: 'btn sm ' + (del ? '' : 'danger'), onclick: () => toggleDelete(S.db, t, r) }, del ? '↺ Annuler la suppression' : '− Supprimer')));
    det.append(h('div', { class: 'fields' }, t.columns.map(c => {
      const has = c.name in ch;
      return h('div', { class: 'field' + (has ? ' changed' : '') + (c.generated ? ' ro' : ''), onclick: e => !c.generated && editValue(e.currentTarget, t, r, c.name) },
        h('div', { class: 'k' }, t.pk.includes(c.name) ? h('span', { class: 'pk' }, '🔑') : null, c.name, h('span', { class: 'dim mono', style: { fontSize: '10.5px' } }, c.type)),
        h('div', { class: 'v' }, fmt(has ? ch[c.name] : r[c.name], c.type)));
    })));
    if (!u.related) det.append(h('div', { class: 'loading' }, 'Recherche des données liées…'));
    else if (!u.related.length) det.append(h('div', { class: 'empty' }, "Aucune table ne référence cet utilisateur par clé étrangère."));
    else u.related.forEach(g => det.append(relatedGroup(g, t, r, idx)));
  }
  w.replaceChildren(head, h('div', { class: 'users' }, list, det));
}
// ═════════════════════════ vue : fils de discussion (lecture) ═════════════════════════
const ORDER_RE = /^(turn_id|turn|turn_index|position|pos|order|ordre|seq|sequence|idx|index|rank|step|message_index|num|numero|chunk_num|chunk_no|chunk_index|chunk_order|ordinal|rang)$|_(order|index|seq|position|num|no)$/i;
function orderCol(t) {
  return t.columns.find(c => ORDER_RE.test(c.name) && NUM.test(baseType(c.type)))?.name
    || t.columns.find(c => /^(created_at|created|creation_date|date_creation|timestamp|sent_at|date)$/i.test(c.name))?.name
    || dateCol(t) || t.pk[0];
}
const cmp = (a, b) => (a == null) - (b == null) || (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), 'fr', { numeric: true }));
function sortRows(rows, col, desc) { return [...rows].sort((x, y) => (desc ? -1 : 1) * cmp(x[col], y[col])); }
/** Repère comment afficher une table comme une conversation. */
function chatShape(t) {
  const n = t.columns.map(c => c.name);
  const find = re => n.find(x => re.test(x));
  const um = find(/^(user_?(message|msg|prompt|question|input|query)|prompt|question|query|request)$/i);
  const am = find(/^((assistant|bot|ai|model|llm)_?(message|msg|response|answer|reply|output)|response|answer|reply|completion|output)$/i);
  if (um && am) return { kind: 'pair', user: um, bot: am };
  const role = find(/^(role|sender|author|speaker|from|source|type)$/i);
  const content = find(/^(content|message|msg|text|body)$/i);
  if (role && content) return { kind: 'role', role, content };
  if (content) return { kind: 'single', content };
  return { kind: 'generic' };
}
const favCol = t => t.columns.find(c => baseType(c.type) === 'boolean' && /fav|pin|star|important/i.test(c.name))?.name;
const recentCol = t => t.columns.find(c => /^(updated_at|modified_at|last_message_at|last_activity)$/i.test(c.name))?.name || dateCol(t);
const shortDate = v => (v ? String(v).replace('T', ' ').slice(0, 16) : '');

// ── tags : libellés des clés étrangères d'une ligne (ex. conversations.assistant_id → assistants.name) ──
const labelKey = (db, fk) => `${db}|${fk.to_schema}.${fk.to_table}.${fk.to_col}`;
/** Clés étrangères de T à afficher en tag : toutes sauf celle vers la table des utilisateurs et les auto-références. */
function refFks(db, T) {
  const a = authOf(db);
  return S.schemas[db].fks.filter(f => f.from_schema === T.schema && f.from_table === T.name
    && !(a && f.to_schema === a.schema && f.to_table === a.table)
    && !(f.to_schema === T.schema && f.to_table === T.name));
}
function refLabelCol(db, fk) {
  const R = tbl(db, fk.to_schema, fk.to_table);
  const b = R && bestCol(R);
  return b && b !== fk.to_col ? b : null;
}
/** Charge (une seule fois par valeur) les libellés manquants pour ces lignes, puis rafraîchit la vue. */
function ensureLabels(db, T, rows) {
  for (const fk of refFks(db, T)) {
    const label = refLabelCol(db, fk); if (!label) continue;
    const k = labelKey(db, fk);
    const L = S.labels[k] || (S.labels[k] = { map: {}, pending: new Set() });
    const missing = [...new Set(rows.map(r => r[fk.from_col]).filter(v => v != null).map(String))]
      .filter(v => !(v in L.map) && !L.pending.has(v));
    if (!missing.length) continue;
    missing.forEach(v => L.pending.add(v));
    get(db, 'lookup', { schema: fk.to_schema, table: fk.to_table, col: fk.to_col, label, values: JSON.stringify(missing) })
      .then(d => { for (const v of missing) L.map[v] = d.labels[v] ?? null; })
      .catch(e => { for (const v of missing) L.map[v] = null; toast(`${fk.to_table} : ${e.message}`, true); })
      .finally(() => { missing.forEach(v => L.pending.delete(v)); if (S.db === db && S.tab?.kind === 'thread') refreshView(); });
  }
}
/** Tags « assistant · Nom », « project · Nom »… ; all = afficher aussi les valeurs NULL. */
function refTags(db, T, row, all) {
  return refFks(db, T).map(fk => {
    const v = row[fk.from_col];
    const name = fk.from_col.replace(/_?id$/i, '') || fk.to_table;
    if (v == null) return all ? h('span', { class: 'chip ref none', title: `${fk.from_col} : NULL` }, h('i', null, name), ' —') : null;
    const L = S.labels[labelKey(db, fk)];
    const lbl = !refLabelCol(db, fk) ? null : L && String(v) in L.map ? L.map[String(v)] : undefined;
    return h('span', { class: 'chip ref', style: { '--hue': hueOf(fk.to_table) }, title: `${fk.from_col} = ${v} → ${fk.to_table}.${fk.to_col}` },
      h('i', null, name), ' ', lbl === undefined ? '…' : lbl ?? `#${v}`);
  }).filter(Boolean);
}

async function loadThreadChildren(T, row) {
  const th = S.thread;
  const fks = childFks(S.db, T.schema, T.name);
  const cols = [...new Set(fks.map(f => f.to_col))];
  th.kids = null; th.loadingKids = true; renderWork();
  try {
    const res = await Promise.all(cols.map(c => get(S.db, 'related', { schema: T.schema, table: T.name, col: c, values: JSON.stringify([row[c]]) })));
    if (S.thread !== th || th.pkey !== rowKey(T, row)) return;
    th.kids = res.flatMap(r => r.groups);
  } catch (e) { th.kids = []; toast(e.message, true); }
  th.loadingKids = false; renderWork();
}

function renderThread(w) {
  const a = authOf(S.db); const u = S.users;
  if (!a) { w.replaceChildren(h('div', { class: 'empty' }, "Aucune table d'utilisateurs détectée : choisissez-en une dans l'onglet Utilisateurs.")); return; }
  const t = tbl(S.db, a.schema, a.table);
  const ukey = u.cur ? rowKey(t, u.cur) : null;
  if (!S.thread || S.thread.db !== S.db || S.thread.ukey !== ukey) {
    const pre = S.threadPreset && S.threadPreset.ukey === ukey ? S.threadPreset : {};
    S.thread = { db: S.db, ukey, gkey: pre.gkey || null, pkey: null, wantP: pre.pkey || null, kids: null, ckey: null };
  }
  const th = S.thread;

  const mdBtn = h('button', { class: 'btn sm' + (S.md ? ' teal' : ''), title: 'Afficher le Markdown mis en forme ou le texte brut',
    onclick: () => { S.md = !S.md; store.save(); refreshView(); } }, S.md ? 'Markdown ✓' : 'Texte brut');
  const head = h('div', { class: 'work-head' }, h('h2', null, 'Fils de discussion'), h('span', { class: 'chip' }, 'lecture seule'),
    FIL ? h('select', { class: 'dbsel', onchange: e => { history.replaceState(null, '', `?mode=fil&db=${encodeURIComponent(e.target.value)}`); S.users = null; S.thread = null; openDb(e.target.value); } },
      S.databases.filter(d => d.readable).map(d => h('option', { value: d.name, selected: d.name === S.db }, d.name))) : null,
    h('span', { class: 'spacer' }), mdBtn,
    FIL ? h('a', { class: 'btn sm ghost', href: '/', target: '_blank' }, '⧉ Explorateur')
      : h('button', { class: 'btn sm', title: 'Ouvrir cette vue en grand dans un nouvel onglet', onclick: () => openFilTab() }, '⤢ Ouvrir en grand'));

  // 1. utilisateurs
  const search = h('input', { class: 'search', placeholder: 'Rechercher… (Entrée)', value: u.q });
  search.addEventListener('keydown', e => { if (e.key === 'Enter') { u.q = search.value; loadUsers(); } });
  const users = h('div', { class: 'tcol users-col' }, search, h('div', { class: 'scroll', 'data-scroll': 'th-users' },
    u.loading && !u.rows.length ? h('div', { class: 'loading' }, 'Chargement…') : null,
    u.rows.map(r => {
      const lbl = userLabel(a, r); const cur = ukey && rowKey(t, r) === ukey;
      return h('div', { class: 'uitem' + (cur ? ' cur' : ''), onclick: () => selectUser(r) },
        h('div', { class: 'avatar', style: { '--hue': hueOf(lbl) } }, lbl.slice(0, 1).toUpperCase()),
        h('div', { class: 'ul' }, h('b', null, lbl), h('span', null, a.sub ? r[a.sub] : t.pk.map(c => '#' + r[c]).join(' '))));
    })));

  // 2. éléments liés (ex. conversations)
  const mid = h('div', { class: 'tcol parents-col' });
  const right = h('div', { class: 'tcol chat-col', 'data-scroll': 'th-chat' });
  if (!u.cur) {
    mid.append(h('div', { class: 'empty' }, '← choisissez un utilisateur'));
    right.append(hero('☰', 'Visualisation', 'Cliquez un utilisateur, puis un élément (ex. une conversation) pour lire son contenu dans l\'ordre.'));
    w.replaceChildren(head, h('div', { class: 'thread' }, users, mid, right)); return;
  }
  if (!u.related) {
    mid.append(h('div', { class: 'loading' }, 'Chargement…'));
    w.replaceChildren(head, h('div', { class: 'thread' }, users, mid, right)); return;
  }
  const groups = u.related.filter(g => !g.error);
  const score = g => (childFks(S.db, g.schema, g.table).length ? 1000 : 0) + g.rows.length;
  let g = groups.find(x => gk(x) === th.gkey) || [...groups].sort((x, y) => score(y) - score(x))[0];
  if (!g) {
    mid.append(h('div', { class: 'empty' }, 'Aucune table liée à cet utilisateur.'));
    w.replaceChildren(head, h('div', { class: 'thread' }, users, mid, right)); return;
  }
  th.gkey = gk(g);
  const P = tbl(S.db, g.schema, g.table);
  const hasKids = childFks(S.db, P.schema, P.name).length > 0;
  const rc = recentCol(P); const fav = favCol(P); const b = bestCol(P);
  const parents = rc ? sortRows(g.rows, rc, true) : g.rows;
  ensureLabels(S.db, P, g.rows);
  mid.append(h('div', { class: 'tcol-head' },
    groups.length > 1 ? h('select', { onchange: e => { th.gkey = e.target.value; th.pkey = null; th.kids = null; renderWork(); } },
      groups.map(x => h('option', { value: gk(x), selected: gk(x) === th.gkey }, `${x.table} (${x.rows.length}${x.truncated ? '+' : ''})`)))
      : h('b', null, `${g.table} · ${g.rows.length}`),
    h('span', { class: 'dim', style: { fontSize: '11.5px' } }, rc ? `tri : ${rc} ↓` : '')));

  if (hasKids) {
    if (!th.pkey && parents[0]) {
      const want = th.wantP && parents.find(r => rowKey(P, r) === th.wantP); th.wantP = null;
      const first = want || parents[0];
      th.pkey = rowKey(P, first); loadThreadChildren(P, first);
    }
    mid.append(h('div', { class: 'scroll', 'data-scroll': 'th-parents' }, parents.map(r => {
      const k = rowKey(P, r); const cur = k === th.pkey;
      const count = cur && th.kids ? th.kids.reduce((n, x) => n + x.rows.length, 0) : null;
      const tags = refTags(S.db, P, r);
      return h('div', { class: 'pitem' + (cur ? ' cur' : ''), onclick: () => { th.pkey = k; loadThreadChildren(P, r); } },
        h('div', { class: 'pt' }, fav && r[fav] ? h('span', { class: 'star' }, '★') : null, b ? trunc(String(r[b] ?? '(sans titre)'), 70) : rowLabel(P, r)),
        tags.length ? h('div', { class: 'ptags' }, tags) : null,
        h('div', { class: 'pm' }, shortDate(r[rc]), count != null ? h('span', { class: 'chip' }, count) : null));
    }), !parents.length ? h('div', { class: 'empty-small', style: { padding: '12px' } }, 'Aucun élément.') : null));
    // 3. contenu de l'élément sélectionné
    const pr = parents.find(r => rowKey(P, r) === th.pkey);
    if (!pr) right.append(h('div', { class: 'empty' }, '← choisissez un élément'));
    else if (!th.kids) right.append(h('div', { class: 'loading' }, 'Lecture des messages…'));
    else {
      const kg = th.kids.filter(x => !x.error);
      const cg = kg.find(x => gk(x) === th.ckey) || kg.find(x => x.rows.length) || kg[0];
      th.ckey = cg && gk(cg);
      right.append(h('div', { class: 'chat-head' },
        h('div', { style: { flex: 1, minWidth: 0 } }, h('h3', null, fav && pr[fav] ? h('span', { class: 'star' }, '★ ') : null, b ? String(pr[b] ?? '') : rowLabel(P, pr)),
          h('div', { class: 'muted', style: { fontSize: '12px' } }, `${P.name} ${P.pk.map(c => '#' + pr[c]).join(' ')}`, rc ? ` · ${shortDate(pr[rc])}` : ''),
          (tags => (tags.length ? h('div', { class: 'chat-tags' }, tags) : null))(refTags(S.db, P, pr, true))),
        kg.length > 1 ? h('select', { onchange: e => { th.ckey = e.target.value; renderWork(); } }, kg.map(x => h('option', { value: gk(x), selected: gk(x) === th.ckey }, `${x.table} (${x.rows.length})`))) : null,
        FIL ? null : h('button', { class: 'btn sm ghost', title: 'Modifier cet élément (brouillon)', onclick: () => rowForm(P, pr) }, '✎')));
      if (cg) right.append(chatView(tbl(S.db, cg.schema, cg.table), cg));
      else right.append(h('div', { class: 'empty' }, 'Aucune ligne liée.'));
    }
  } else {
    // pas de niveau intermédiaire : on lit directement la table liée
    mid.append(h('div', { class: 'empty-small', style: { padding: '12px' } }, `${P.name} n'a pas de table enfant : contenu affiché à droite.`));
    right.append(chatView(P, g));
  }
  w.replaceChildren(head, h('div', { class: 'thread' }, users, mid, right));
}

function openFilTab() {
  const a = authOf(S.db); const u = S.users; const th = S.thread;
  const q = new URLSearchParams({ mode: 'fil', db: S.db });
  if (a && u?.cur) {
    const t = tbl(S.db, a.schema, a.table);
    if (t.pk.length === 1) q.set('user', String(u.cur[t.pk[0]]));
    if (th?.pkey) q.set('item', th.pkey);
    if (th?.gkey) q.set('group', th.gkey);
  }
  window.open('/?' + q, '_blank');
}

function chatView(T, g) {
  const oc = orderCol(T); const rows = oc ? sortRows(g.rows, oc) : g.rows;
  const shape = chatShape(T); const dc = dateCol(T);
  const meta = r => [oc && oc !== dc ? `${oc} ${r[oc]}` : null, dc ? shortDate(r[dc]) : null].filter(Boolean).join(' · ');
  const edit = r => (FIL ? null : h('button', { class: 'bedit', title: 'Modifier (brouillon)', onclick: () => rowForm(T, r) }, '✎'));
  const bubble = (side, text, r, label) => h('div', { class: 'bubble-row ' + side },
    h('div', { class: 'msg ' + side }, h('div', { class: 'who' }, label), mdNode(text), h('div', { class: 'meta' }, meta(r), edit(r))));
  const box = h('div', { class: 'chat' },
    h('div', { class: 'chat-info' }, `${T.name} · ${rows.length} ligne${rows.length > 1 ? 's' : ''}${g.truncated ? ' (tronqué à 500)' : ''}`, oc ? ` · ordre : ${oc}` : ''));
  if (!rows.length) box.append(h('div', { class: 'empty' }, 'Aucun message.'));
  for (const r of rows) {
    if (shape.kind === 'pair') {
      box.append(bubble('me', r[shape.user], r, shape.user), bubble('bot', r[shape.bot], r, shape.bot));
    } else if (shape.kind === 'role') {
      const isUser = /^(user|human|client|utilisateur|me|question)$/i.test(String(r[shape.role]));
      box.append(bubble(isUser ? 'me' : 'bot', r[shape.content], r, String(r[shape.role] ?? '')));
    } else if (shape.kind === 'single') {
      box.append(bubble('bot', r[shape.content], r, rowLabel(T, r)));
    } else {
      box.append(h('div', { class: 'rcard' }, h('div', { class: 'meta' }, rowLabel(T, r), edit(r)),
        h('div', { class: 'kv' }, T.columns.map(c => [h('span', { class: 'k' }, c.name), h('span', null, fmt(r[c.name], c.type))]))));
    }
  }
  return box;
}

// ═════════════════════════ vue : documents (lecture) ═════════════════════════
const NUM_ARR = /^(smallint|integer|bigint|real|double precision|numeric(\(.*\))?)\[\]$/;
const isVec = c => NUM_ARR.test(c.type) || /^(vector|halfvec|sparsevec)/.test(c.type);
const INT_T = /^(smallint|integer|bigint)$/;
function seqCol(t) {
  return t.columns.find(c => INT_T.test(c.type) && ORDER_RE.test(c.name) && !t.pk.includes(c.name))?.name
    || t.columns.find(c => INT_T.test(c.type) && /^(page|page_num|page_number|num_page|line|ligne)$/i.test(c.name))?.name || null;
}
function contentCol(t) {
  const fkcols = new Set(S.schemas[S.db]?.fks.filter(f => f.from_table === t.name).map(f => f.from_col));
  const txt = t.columns.filter(c => /^(text|character varying|varchar)/.test(c.type) && !t.pk.includes(c.name) && !fkcols.has(c.name));
  return txt.find(c => /^(contenu|content|contents|text|texte|chunk|chunk_text|body|page_content|corps|passage|data|extrait)$/i.test(c.name))?.name
    || txt.find(c => c.type === 'text' && !/(name|nom|title|titre|path|chemin|url|type|hash|revision|keywords?)/i.test(c.name))?.name || null;
}
function pageSource(t) {
  const meta = t.columns.find(c => /^jsonb?$/.test(c.type) && /meta/i.test(c.name)) || t.columns.find(c => /^jsonb?$/.test(c.type));
  if (meta) return { col: meta.name, key: 'page' };
  const pc = t.columns.find(c => /^(page|page_num|page_number|num_page)$/i.test(c.name));
  return pc ? { col: pc.name, key: null } : null;
}
/** Relations parent → enfants qui ressemblent à « document → morceaux ordonnés », la plus probable d'abord. */
function docRelations(db) {
  const sc = S.schemas[db]; if (!sc) return [];
  const a = authOf(db);
  return sc.fks.map(f => {
    const C = tbl(db, f.from_schema, f.from_table); const P = tbl(db, f.to_schema, f.to_table);
    if (!C || !P || C === P) return null;
    const seq = seqCol(C); let score = 0;
    if (seq) score += 5;
    if (contentCol(C)) score += 3;
    if (/chunk|page|section|segment|passage|block|paragraph|part|fragment|extrait|morceau/i.test(C.name)) score += 6;
    if (/doc|file|fichier|article|book|livre|source|report|rapport|manual|manuel/i.test(P.name)) score += 5;
    if (C.columns.some(isVec)) score += 3;
    if ((a && a.table === P.name) || /user|account|utilisateur|member|customer|client/i.test(P.name)) score -= 8;
    if (/^(project|projet)/i.test(C.name) || C.pk.length > 1) score -= 4;
    return { key: `${C.schema}.${C.name}.${f.from_col}`, score, seq,
      parent: { schema: P.schema, table: P.name }, child: { schema: C.schema, table: C.name, fk: f.from_col, ref: f.to_col } };
  }).filter(r => r && r.score >= 8).sort((x, y) => y.score - x.score);
}

function openDocs(preset) {
  S.tab = { kind: 'docs' };
  const rels = docRelations(S.db);
  if (!S.docs || S.docs.db !== S.db) S.docs = { db: S.db, relKey: null, q: '', rows: [], counts: {}, cur: null, tabKey: null, list: null, check: null, loading: true, opts: { meta: true, emb: false } };
  const d = S.docs;
  if (preset?.rel && rels.some(r => r.key === preset.rel)) d.relKey = preset.rel;
  if (!d.relKey || !rels.some(r => r.key === d.relKey)) d.relKey = rels[0]?.key || null;
  d.preset = preset || null;
  renderView(); renderCrumbs();
  if (d.relKey) loadDocs();
}
const docRel = () => docRelations(S.db).find(r => r.key === S.docs.relKey);
async function loadDocs() {
  const d = S.docs; const rel = docRel(); if (!rel) return;
  const P = tbl(S.db, rel.parent.schema, rel.parent.table);
  d.loading = true; renderWork();
  try {
    const [r, c] = await Promise.all([
      get(S.db, 'rows', { schema: P.schema, table: P.name, limit: 500, q: d.q }),
      get(S.db, 'counts', { schema: rel.child.schema, table: rel.child.table, fk: rel.child.fk }),
    ]);
    if (S.docs !== d) return;
    const b = bestCol(P);
    d.rows = b ? sortRows(r.rows, b) : r.rows; d.has_more = r.has_more; d.counts = c.counts; d.error = null;
  } catch (e) { d.error = e.message; }
  d.loading = false;
  const want = d.preset?.doc && d.rows.find(x => P.pk.length === 1 && String(x[P.pk[0]]) === d.preset.doc);
  if (want || (!d.cur && d.rows[0])) { d.preset = null; return selectDoc(want || d.rows[0]); }
  if (d.cur) d.cur = d.rows.find(x => rowKey(P, x) === rowKey(P, d.cur)) || d.cur;
  renderWork();
}
/** Onglets = toutes les tables qui référencent le document (la relation principale d'abord). */
function docTabs() {
  const rel = docRel(); const sc = S.schemas[S.db];
  const fks = sc.fks.filter(f => f.to_schema === rel.parent.schema && f.to_table === rel.parent.table);
  const tabs = fks.map(f => ({ key: `${f.from_schema}.${f.from_table}.${f.from_col}`, schema: f.from_schema, table: f.from_table, fk: f.from_col, ref: f.to_col }));
  return tabs.sort((x, y) => (y.key === rel.key) - (x.key === rel.key));
}
function selectDoc(row) {
  const d = S.docs; d.cur = row; d.tabKey = docRel().key; d.check = null;
  d.list = null; loadChunks(); loadCheck();
}
function curTab() { return docTabs().find(t => t.key === S.docs.tabKey) || docTabs()[0]; }
async function loadChunks(more) {
  const d = S.docs; const tb = curTab(); const T = tbl(S.db, tb.schema, tb.table);
  const prev = d.list;
  const L = more ? prev : { rows: [], offset: 0, q: prev && !more ? prev.q : '', from: prev?.from ?? null, total: null, has_more: false };
  if (!more && prev?.tabKey !== tb.key) { L.q = ''; L.from = null; }
  L.tabKey = tb.key; L.loading = true; d.list = L; renderWork();
  const seq = seqCol(T) || orderCol(T); const cc = contentCol(T);
  try {
    const r = await get(S.db, 'children', { schema: tb.schema, table: tb.table, fk: tb.fk, val: d.cur[tb.ref], order: seq || '',
      limit: 100, offset: more ? L.rows.length : 0, q: L.q, qcol: cc || '', from: L.from ?? '' });
    if (d.list !== L) return;
    L.rows = more ? L.rows.concat(r.rows) : r.rows; L.total = r.total; L.has_more = r.has_more; L.error = null;
  } catch (e) { L.error = e.message; }
  L.loading = false; renderWork();
}
async function loadCheck() {
  const d = S.docs; const tb = curTab(); const T = tbl(S.db, tb.schema, tb.table);
  const seq = seqCol(T); if (!seq) { d.check = { none: true }; return; }
  const ps = pageSource(T); const cur = d.cur;
  try {
    const r = await get(S.db, 'seqcheck', { schema: tb.schema, table: tb.table, fk: tb.fk, val: cur[tb.ref], order: seq,
      content: contentCol(T) || '', json_col: ps?.col || '', json_key: ps?.key || 'page' });
    if (S.docs !== d || d.cur !== cur || curTab().key !== tb.key) return;
    d.check = r;
  } catch (e) { d.check = { error: e.message }; }
  renderWork();
}
function jumpTo(n) {
  const L = S.docs.list; L.from = n; L.q = ''; loadChunks();
}
function openDocTab() {
  const d = S.docs; const rel = docRel(); const P = tbl(S.db, rel.parent.schema, rel.parent.table);
  const q = new URLSearchParams({ mode: 'doc', db: S.db, rel: rel.key });
  if (d.cur && P.pk.length === 1) q.set('doc', String(d.cur[P.pk[0]]));
  window.open('/?' + q, '_blank');
}
async function editFullRow(T, row) {
  try {
    const r = await get(S.db, 'rows', { schema: T.schema, table: T.name, col: T.pk[0], val: row[T.pk[0]], limit: 1 });
    if (r.rows[0]) rowForm(T, r.rows[0]); else toast('Ligne introuvable', true);
  } catch (e) { toast(e.message, true); }
}

function renderDocs(w) {
  const d = S.docs; const rels = docRelations(S.db);
  if (!rels.length || !d?.relKey) { w.replaceChildren(h('div', { class: 'empty' }, 'Aucune relation « document → éléments ordonnés » détectée dans cette base.')); return; }
  const rel = docRel(); const P = tbl(S.db, rel.parent.schema, rel.parent.table);
  const mdBtn = h('button', { class: 'btn sm' + (S.md ? ' teal' : ''), onclick: () => { S.md = !S.md; store.save(); refreshView(); } }, S.md ? 'Markdown ✓' : 'Texte brut');
  const head = h('div', { class: 'work-head' }, h('h2', null, 'Documents'), h('span', { class: 'chip' }, 'lecture seule'),
    FIL ? h('select', { class: 'dbsel', onchange: e => { location.href = `/?mode=doc&db=${encodeURIComponent(e.target.value)}`; } },
      S.databases.filter(x => x.readable).map(x => h('option', { value: x.name, selected: x.name === S.db }, x.name))) : null,
    rels.length > 1 ? h('select', { class: 'dbsel', title: 'Relation parent → éléments', onchange: e => { S.docs = null; openDocs({ rel: e.target.value }); } },
      rels.map(r => h('option', { value: r.key, selected: r.key === d.relKey }, `${r.parent.table} → ${r.child.table}`))) : h('span', { class: 'chip teal' }, `${rel.parent.table} → ${rel.child.table}`),
    h('span', { class: 'spacer' }), mdBtn,
    FIL ? h('a', { class: 'btn sm ghost', href: '/', target: '_blank' }, '⧉ Explorateur')
      : h('button', { class: 'btn sm', title: 'Ouvrir cette vue en grand dans un nouvel onglet', onclick: openDocTab }, '⤢ Ouvrir en grand'));

  // colonne 1 : documents
  const search = h('input', { class: 'search', placeholder: 'Rechercher un document… (Entrée)', value: d.q });
  search.addEventListener('keydown', e => { if (e.key === 'Enter') { d.q = search.value; loadDocs(); } });
  const b = bestCol(P);
  const refOf = r => String(r[rel.child.ref]);
  const sub = P.columns.find(c => /^(revision|version|rev)$/i.test(c.name))?.name;
  const pathc = P.columns.find(c => /^(path|chemin|file|filename|url|source)$/i.test(c.name))?.name;
  const list = h('div', { class: 'tcol docs-col' }, search, h('div', { class: 'scroll', 'data-scroll': 'docs-list' },
    d.loading && !d.rows.length ? h('div', { class: 'loading' }, 'Chargement…') : null,
    d.error ? h('div', { class: 'empty err' }, d.error) : null,
    d.rows.map(r => {
      const cur = d.cur && rowKey(P, r) === rowKey(P, d.cur); const n = d.counts[refOf(r)] || 0;
      return h('div', { class: 'ditem' + (cur ? ' cur' : ''), onclick: () => selectDoc(r) },
        h('div', { class: 'dicon', style: { '--hue': hueOf(b ? r[b] : refOf(r)) } }, '▤'),
        h('div', { class: 'dl' }, h('b', null, b ? String(r[b] ?? '(sans nom)') : rowLabel(P, r)),
          h('span', null, [sub && r[sub] ? r[sub] : null, pathc && r[pathc] ? String(r[pathc]).split(/[\\/]/).pop() : null].filter(Boolean).join(' · '))),
        h('span', { class: 'chip' + (n ? '' : ' warn'), title: `${n} ${rel.child.table}` }, compact(n)));
    }),
    !d.loading && !d.rows.length && !d.error ? h('div', { class: 'empty-small', style: { padding: '12px' } }, 'Aucun document.') : null,
    d.has_more ? h('div', { class: 'empty-small' }, 'Limité à 500 : affinez la recherche.') : null));

  const main = h('div', { class: 'tcol doc-main', 'data-scroll': 'doc-main' });
  if (!d.cur) { main.append(hero('▤', 'Choisissez un document', 'Ses éléments (chunks…) s\'afficheront ici dans l\'ordre, avec un contrôle de cohérence.')); w.replaceChildren(head, h('div', { class: 'thread' }, list, main)); return; }
  main.append(docHeader(P, rel), docBody());
  w.replaceChildren(head, h('div', { class: 'thread' }, list, main));
}

function docHeader(P, rel) {
  const d = S.docs; const r = d.cur; const b = bestCol(P);
  const tabs = docTabs(); const tb = curTab();
  const small = P.columns.filter(c => c.name !== b && r[c.name] != null && r[c.name] !== '');
  const n = d.counts[String(r[rel.child.ref])] || 0;
  return h('div', { class: 'doc-head' },
    h('div', { class: 'doc-title' },
      h('div', { class: 'dicon lg', style: { '--hue': hueOf(b ? r[b] : '') } }, '▤'),
      h('div', { style: { flex: 1, minWidth: 0 } }, h('h3', null, b ? String(r[b]) : rowLabel(P, r)),
        h('div', { class: 'doc-fields' }, small.map(c => h('span', { class: 'df', title: String(r[c.name]) }, h('i', null, c.name), ' ',
          c.name === rel.child.ref || P.pk.includes(c.name) ? h('code', null, trunc(String(r[c.name]), 18)) : trunc(String(r[c.name]), 80))))),
      h('span', { class: 'chip accent' }, `${n} ${rel.child.table}`),
      FIL ? null : h('button', { class: 'btn sm ghost', title: 'Modifier le document (brouillon)', onclick: () => rowForm(P, r) }, '✎')),
    tabs.length > 1 ? h('div', { class: 'tabs doc-tabs' }, tabs.map(t => h('button', { class: t.key === tb.key ? 'on' : '',
      onclick: () => { d.tabKey = t.key; d.check = null; loadChunks(); loadCheck(); } }, t.table, h('span', { class: 'dim' }, ` · ${t.fk}`)))) : null,
    checkPanel());
}

function checkPanel() {
  const c = S.docs.check; const tb = curTab(); const T = tbl(S.db, tb.schema, tb.table);
  if (!c) return h('div', { class: 'check' }, h('div', { class: 'loading', style: { padding: '4px 0' } }, 'Contrôle de la séquence…'));
  if (c.none) return null;
  if (c.error) return h('div', { class: 'check' }, h('span', { class: 'err' }, c.error));
  const items = []; const ok = (txt) => items.push(h('span', { class: 'ck ok' }, '✓ ', txt));
  const bad = (txt, ...kids) => items.push(h('span', { class: 'ck bad' }, '⚠ ', txt, ...kids));
  const jump = (n, label) => h('button', { class: 'link', title: 'Aller à cet endroit', onclick: () => jumpTo(n) }, label ?? n);
  items.push(h('span', { class: 'ck' }, h('b', null, c.total), ` ${T.name} · ${c.order} `, h('b', null, c.min ?? '–'), ' → ', h('b', null, c.max ?? '–')));
  if (c.total && c.min !== '0' && c.min !== '1') bad(`ne commence ni à 0 ni à 1`);
  if (c.missing) bad(`${c.missing} manquant${c.missing > 1 ? 's' : ''} : `, ...c.gaps.slice(0, 12).flatMap((g, i) => [i ? ', ' : '',
    jump(Math.max(Number(c.min), g[0] - 1), g[0] === g[1] ? String(g[0]) : `${g[0]}–${g[1]}`)]), c.gaps.length > 12 ? ' …' : '');
  else if (c.total) ok('séquence continue');
  if (c.duplicates.length) bad('doublons : ', ...c.duplicates.slice(0, 10).flatMap((x, i) => [i ? ', ' : '', jump(x.value, `${x.value} (×${x.count})`)]));
  else if (c.total) ok('aucun doublon');
  if (c.null_order) bad(`${c.null_order} sans ${c.order}`);
  if (c.empty) { if (c.empty.count) bad(`${c.empty.count} contenu${c.empty.count > 1 ? 's' : ''} vide${c.empty.count > 1 ? 's' : ''} : `, ...c.empty.values.slice(0, 10).flatMap((v, i) => [i ? ', ' : '', jump(v)])); else if (c.total) ok('aucun contenu vide'); }
  for (const v of c.vectors || []) {
    const dims = v.dims.filter(x => x.dim != null);
    if (dims.length > 1) bad(`${v.column} : dimensions mixtes `, dims.map(x => `${x.dim} (×${x.count})`).join(', '));
    else if (dims.length) ok(`${v.column} : dimension ${dims[0].dim}`);
    const nul = v.dims.find(x => x.dim == null); if (nul) bad(`${nul.count} ${v.column} vide(s)`);
  }
  const pg = c.pages;
  if (pg && pg.missing < c.total) {
    const lbl = pg.key ? `${pg.key}` : pg.column;
    if (pg.regressions) bad(`${lbl} qui recule ${pg.regressions}× : `, ...pg.regression_at.slice(0, 8).flatMap((x, i) => [i ? ', ' : '', jump(Math.max(Number(c.min), Number(x.value) - 1), `n°${x.value} (${x.from}→${x.to})`)]));
    else ok(`${lbl}s croissantes (${pg.min} → ${pg.max})`);
    if (pg.missing) bad(`${pg.missing} sans ${lbl}`);
  }
  return h('div', { class: 'check' }, items);
}

function docBody() {
  const d = S.docs; const L = d.list; const tb = curTab(); const T = tbl(S.db, tb.schema, tb.table);
  const seq = seqCol(T); const cc = contentCol(T); const ps = pageSource(T); const c = d.check && !d.check.none && !d.check.error ? d.check : null;
  const search = h('input', { class: 'search', placeholder: cc ? `Rechercher dans ${cc}… (Entrée)` : 'Rechercher… (Entrée)', value: L?.q || '' });
  search.addEventListener('keydown', e => { if (e.key === 'Enter') { L.q = search.value; L.from = null; loadChunks(); } });
  const go = h('input', { class: 'goto', placeholder: seq ? `${seq} n°` : '', inputmode: 'numeric', disabled: !seq });
  go.addEventListener('keydown', e => { if (e.key === 'Enter' && go.value.trim()) jumpTo(go.value.trim()); });
  const tog = (k, label) => h('label', { class: 'check-inline' }, h('input', { type: 'checkbox', checked: d.opts[k], onchange: e => { d.opts[k] = e.target.checked; refreshView(); } }), label);
  const hasMeta = T.columns.some(x => /^jsonb?$/.test(x.type)); const hasVec = T.columns.some(isVec);
  const bar = h('div', { class: 'doc-bar' }, search, seq ? go : null,
    L?.from != null ? h('button', { class: 'btn sm', onclick: () => { L.from = null; loadChunks(); } }, '⤒ Début') : null,
    h('span', { class: 'spacer' }),
    hasMeta ? tog('meta', 'métadonnées') : null, hasVec ? tog('emb', 'vecteurs') : null,
    h('span', { class: 'muted', style: { fontSize: '12.5px' } }, L?.total != null ? `${L.rows.length} / ${L.total}${L.q ? ' trouvés' : L.from != null ? ` depuis n°${L.from}` : ''}` : ''));
  const box = h('div', { class: 'chunks' });
  if (!L || (L.loading && !L.rows.length)) box.append(h('div', { class: 'loading' }, 'Lecture…'));
  else if (L.error) box.append(h('div', { class: 'empty err' }, L.error));
  else if (!L.rows.length) box.append(h('div', { class: 'empty' }, L.q ? 'Aucun résultat.' : 'Aucun élément.'));
  // repères de contrôle
  const dup = new Set((c?.duplicates || []).map(x => String(x.value)));
  const empty = new Set((c?.empty?.values || []).map(String));
  const regress = new Set((c?.pages?.regression_at || []).map(x => String(x.value)));
  const mainDim = {}; for (const v of c?.vectors || []) mainDim[v.column] = v.dims.find(x => x.dim != null)?.dim;
  let prev = null;
  for (const r of L?.rows || []) {
    const n = seq ? r[seq] : null;
    if (seq && !L.q && prev != null && n != null && Number(n) - Number(prev) > 1) {
      const a = Number(prev) + 1; const z = Number(n) - 1;
      box.append(h('div', { class: 'gap' }, `⚠ ${z - a + 1} manquant${z > a ? 's' : ''} : ${seq} ${a === z ? a : `${a} – ${z}`}`));
    }
    prev = n;
    box.append(chunkCard(T, r, { seq, cc, ps, dup: dup.has(String(n)), empty: empty.has(String(n)), regress: regress.has(String(n)), mainDim, q: L.q }));
  }
  if (L?.has_more) box.append(h('div', { class: 'more' }, h('button', { class: 'btn', disabled: L.loading, onclick: () => loadChunks(true) },
    L.loading ? 'Chargement…' : `Charger 100 de plus (${L.rows.length} / ${L.total})`)));
  return h('div', { class: 'doc-body' }, bar, box);
}

function highlightText(text, q) {
  const el = h('div', { class: 'txt' }); const s = String(text); const low = s.toLowerCase(); const ql = q.toLowerCase();
  let i = 0; let j;
  while (ql && (j = low.indexOf(ql, i)) !== -1) { el.append(s.slice(i, j), h('mark', null, s.slice(j, j + q.length))); i = j + q.length; }
  el.append(s.slice(i)); return el;
}
function chunkCard(T, r, o) {
  const d = S.docs; const dims = r.__dims__ || {};
  const meta = T.columns.filter(c => /^jsonb?$/.test(c.type));
  const vecs = T.columns.filter(isVec);
  const pk = T.pk.length === 1 ? T.pk[0] : null;
  const chips = [];
  if (o.ps) {
    const pv = o.ps.key ? r[o.ps.col]?.[o.ps.key] : r[o.ps.col];
    if (pv != null) chips.push(h('span', { class: 'chip' + (o.regress ? ' warn' : ''), title: o.regress ? 'la page recule par rapport à l\'élément précédent' : '' }, `p. ${pv}`));
  }
  if (d.opts.meta) for (const m of meta) {
    const v = r[m.name];
    if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k, x] of Object.entries(v)) {
      if (o.ps && m.name === o.ps.col && k === o.ps.key) continue;
      if (x == null || x === '' || typeof x === 'object') continue;
      chips.push(h('span', { class: 'chip meta', title: `${m.name}.${k}` }, h('i', null, k), ' ', trunc(String(x), 60)));
    }
  }
  const vecInfo = vecs.map(c => {
    const dim = dims[c.name]; const bad = dim != null && o.mainDim[c.name] != null && dim !== o.mainDim[c.name];
    return h('span', { class: 'chip' + (bad ? ' warn' : ''), title: `${c.name} : ${JSON.stringify(r[c.name])}${dim != null ? ' …' : ''}` },
      dim != null ? `${c.name} ${dim}` : `${c.name} ∅`);
  });
  let body;
  if (o.cc) {
    const txt = r[o.cc];
    body = txt == null || String(txt).trim() === '' ? h('div', { class: 'txt null' }, 'contenu vide')
      : o.q ? highlightText(txt, o.q) : mdNode(txt);
  } else {
    body = h('div', { class: 'kv' }, T.columns.filter(c => !isVec(c)).map(c => [h('span', { class: 'k' }, c.name), h('span', null, fmt(r[c.name], c.type))]));
  }
  const flags = [o.dup ? 'dup' : '', o.empty ? 'empty' : '', vecInfo.some(x => x.classList.contains('warn')) ? 'vecwarn' : '', o.regress ? 'pagewarn' : ''].filter(Boolean);
  return h('div', { class: 'chunk ' + flags.join(' ') },
    h('div', { class: 'ch-head' },
      o.seq ? h('span', { class: 'ch-num', title: o.seq }, '#', r[o.seq] ?? '∅') : null,
      o.dup ? h('span', { class: 'chip warn' }, 'doublon') : null,
      h('div', { class: 'ch-chips' }, chips),
      h('span', { class: 'spacer' }),
      d.opts.emb ? vecInfo.map(v => [v, ' ']) : vecInfo.filter(v => v.classList.contains('warn')),
      pk ? h('code', { class: 'ch-id', title: `${pk} : ${r[pk]} (cliquer pour copier)`, onclick: () => navigator.clipboard?.writeText(String(r[pk])).then(() => toast('Identifiant copié')) }, trunc(String(r[pk]), 10)) : null,
      o.cc ? h('button', { class: 'bedit', title: 'Copier le contenu', onclick: () => navigator.clipboard?.writeText(String(r[o.cc] ?? '')).then(() => toast('Contenu copié')) }, '⧉') : null,
      FIL || !pk ? null : h('button', { class: 'bedit', title: 'Modifier (brouillon)', onclick: () => editFullRow(T, r) }, '✎')),
    body,
    d.opts.emb && vecs.length ? h('div', { class: 'ch-vec' }, vecs.map(c => h('div', null, h('i', null, c.name), ' ',
      Array.isArray(r[c.name]) ? `[${r[c.name].map(x => Number(x).toFixed(4)).join(', ')}${dims[c.name] > r[c.name].length ? ', …' : ''}]` : String(r[c.name] ?? '∅')))) : null);
}

function clipBar(a, t) {
  const c = S.clip; const u = S.users; const target = u.cur;
  const sameUser = target && String(target[c.parent.ref_col]) === String(c.src.value);
  const kids = c.items.reduce((n, it) => n + it.children.reduce((m, g) => m + g.rows.length, 0), 0);
  return h('div', { class: 'clipbar' },
    h('span', { class: 'ct' }, '📋 ', h('b', null, `${c.items.length} ${c.parent.table}`), ` de ${c.src.label}`,
      kids ? h('span', { class: 'muted' }, ` (+ ${kids} lignes enfants)`) : null),
    target ? h('button', { class: 'btn sm primary', onclick: paste }, sameUser ? `Dupliquer chez ${userLabel(a, target)}` : `Coller vers ${userLabel(a, target)}`)
      : h('span', { class: 'muted' }, '← choisissez le destinataire'),
    h('button', { class: 'btn sm ghost', onclick: () => { S.clip = null; refreshView(); } }, 'Vider'));
}
function relatedGroup(g, ut, user, idx) {
  const u = S.users; const T = tbl(S.db, g.schema, g.table);
  const key = gk(g); const sel = u.sel[key] || (u.sel[key] = new Set());
  const kids = childFks(S.db, T.schema, T.name);
  const kidNames = [...new Set(kids.map(f => f.from_table))];
  const withKids = u.withKids[key] !== false;
  const b = bestCol(T); const dc = dateCol(T);
  const ghosts = draftRows(S.db, T, { col: g.fk_col, val: user[g.ref_col] }).filter(x => x.op.kind === 'copy' || x.op.kind === 'insert');
  const allOn = g.rows.length && g.rows.every(r => sel.has(rowKey(T, r)));
  const n = sel.size;
  const head = h('div', { class: 'rgroup-head' },
    h('input', { type: 'checkbox', checked: !!allOn, title: 'Tout sélectionner', onchange: e => { g.rows.forEach(r => (e.target.checked ? sel.add(rowKey(T, r)) : sel.delete(rowKey(T, r)))); refreshView(); } }),
    h('h4', null, g.table, h('span', { class: 'chip' }, g.rows.length + (g.truncated ? '+' : '')), h('span', { class: 'chip', title: 'clé étrangère' }, `${g.fk_col} → ${ut.name}.${g.ref_col}`)),
    h('span', { class: 'spacer' }),
    kidNames.length ? h('label', { class: 'check-inline' }, h('input', { type: 'checkbox', checked: withKids, onchange: e => { u.withKids[key] = e.target.checked; } }), `avec ${kidNames.join(', ')}`) : null,
    h('button', { class: 'btn sm teal', disabled: !n, onclick: () => copySelection(g, T) }, `⧉ Copier${n ? ` (${n})` : ''}`),
    h('button', { class: 'btn sm ghost', title: 'Ouvrir la table filtrée', onclick: () => openTable(T.schema, T.name, { col: g.fk_col, val: user[g.ref_col] }) }, '↗'));
  if (g.error) return h('div', { class: 'rgroup' }, head, h('div', { class: 'empty err' }, g.error));
  const items = h('div', { class: 'ritems', 'data-scroll': 'rg-' + key },
    ghosts.map(x => h('div', { class: 'ritem ghost' + (x.item?.overrides && Object.keys(x.item.overrides).length ? ' changed' : ''), title: 'Cliquer pour modifier', onclick: () => draftRowForm(T, x) },
      h('span', { class: 'chip warn' }, 'brouillon'),
      h('div', { class: 'rm' }, h('b', null, b ? trunc(String(x.row[b] ?? ''), 80) : x.op.title),
        h('span', null, [x.kids?.length ? x.kids.map(k => `+ ${k.rows.length} ${k.table}`).join(', ') : null, x.op.title].filter(Boolean).join(' · '))),
      h('div', { class: 'acts', style: { opacity: 1 } },
        h('button', { class: 'btn sm ghost', title: 'Modifier', onclick: e => { e.stopPropagation(); draftRowForm(T, x); } }, '✎'),
        h('button', { class: 'btn sm ghost', title: 'Retirer du brouillon', onclick: e => { e.stopPropagation(); removeDraftRow(x); } }, '✕')))),
    g.rows.map(r => {
      const k = rowKey(T, r); const on = sel.has(k);
      const up = idx.get(opKey('u', S.db, T, r)); const del = idx.has(opKey('d', S.db, T, r));
      const main = b ? (up?.data.changes[b] ?? r[b]) : null;
      return h('div', { class: 'ritem' + (on ? ' on' : '') + (del ? ' deleted' : '') + (up ? ' changed' : ''), onclick: () => { on ? sel.delete(k) : sel.add(k); refreshView(); } },
        h('input', { type: 'checkbox', checked: on, onclick: e => e.stopPropagation(), onchange: () => { on ? sel.delete(k) : sel.add(k); refreshView(); } }),
        h('div', { class: 'rm' }, h('b', null, main != null ? trunc(String(main), 90) : rowLabel(T, r)),
          h('span', null, [T.pk.map(c => '#' + r[c]).join(' '), dc && r[dc] ? String(r[dc]).replace('T', ' ').slice(0, 16) : null].filter(Boolean).join(' · '))),
        h('div', { class: 'acts' },
          h('button', { class: 'btn sm ghost', title: 'Modifier', onclick: e => { e.stopPropagation(); rowForm(T, r); } }, '✎'),
          h('button', { class: 'btn sm ghost', title: del ? 'Annuler la suppression' : 'Supprimer', onclick: e => { e.stopPropagation(); toggleDelete(S.db, T, r); } }, del ? '↺' : '🗑')));
    }),
    !g.rows.length && !ghosts.length ? h('div', { class: 'empty-small', style: { padding: '10px 14px' } }, 'Aucune ligne.') : null);
  return h('div', { class: 'rgroup' }, head, items);
}
async function copySelection(g, T) {
  const u = S.users; const a = authOf(S.db);
  const sel = u.sel[gk(g)];
  const rows = g.rows.filter(r => sel.has(rowKey(T, r)));
  const items = rows.map(row => ({ row, children: [] }));
  let truncated = false;
  if (u.withKids[gk(g)] !== false) {
    const refCols = [...new Set(childFks(S.db, T.schema, T.name).map(f => f.to_col))];
    try {
      for (const rc of refCols) {
        const res = await get(S.db, 'related', { schema: T.schema, table: T.name, col: rc, values: JSON.stringify(rows.map(r => r[rc])) });
        for (const cg of res.groups) {
          if (cg.error) { toast(`${cg.table} : ${cg.error}`, true); continue; }
          truncated = truncated || cg.truncated;
          for (const it of items) {
            it.children.push({ schema: cg.schema, table: cg.table, fk_col: cg.fk_col, ref_col: cg.ref_col,
              rows: cg.rows.filter(x => String(x[cg.fk_col]) === String(it.row[cg.ref_col])) });
          }
        }
      }
    } catch (e) { toast(e.message, true); return; }
  }
  S.clip = { db: S.db, authKey: u.key, parent: { schema: g.schema, table: g.table, fk_col: g.fk_col, ref_col: g.ref_col },
    items, truncated, src: { label: userLabel(a, u.cur), value: u.cur[g.ref_col] } };
  sel.clear();
  const nk = items.reduce((n, it) => n + it.children.reduce((m, c) => m + c.rows.length, 0), 0);
  toast(`${items.length} ${g.table} copiée(s)${nk ? ` avec ${nk} lignes enfants` : ''} — choisissez le destinataire à gauche`);
  refreshView();
}
function paste() {
  const c = S.clip; const a = authOf(c.db); const target = S.users.cur;
  const tv = target[c.parent.ref_col];
  addOp({ kind: 'copy', db: c.db, data: {
    parent: c.parent, items: c.items, truncated: c.truncated, src: c.src,
    target: { label: userLabel(a, target), value: tv },
    remap: { schema: a.schema, table: a.table, col: c.parent.ref_col, from: c.src.value, to: tv },
  } });
  toast(`Collé vers ${userLabel(a, target)} — voir le brouillon`);
}

// ═════════════════════════ éditeurs ═════════════════════════
const pop = () => $('#pop');
function closePop() { pop().classList.add('hidden'); pop().replaceChildren(); }
function openPop(anchor, ...content) {
  const p = pop(); p.replaceChildren(...content.filter(x => x != null && x !== false)); p.classList.remove('hidden');
  const r = anchor.getBoundingClientRect(); const pr = p.getBoundingClientRect();
  let top = r.bottom + 6; let left = r.left;
  if (top + pr.height > innerHeight - 10) top = Math.max(10, r.top - pr.height - 6);
  if (left + pr.width > innerWidth - 10) left = innerWidth - pr.width - 10;
  p.style.top = top + 'px'; p.style.left = Math.max(10, left) + 'px';
}
document.addEventListener('mousedown', e => { if (!pop().classList.contains('hidden') && !pop().contains(e.target)) closePop(); });

function inputFor(c, value) {
  const bt = baseType(c.type);
  if (c.enum && !isArr(c.type)) {
    // liste fermée (type ENUM ou contrainte CHECK … IN (…)) : seulement les valeurs autorisées
    const cur = value == null ? null : String(value);
    const off = cur != null && !c.enum.includes(cur);
    return h('select', { class: 'enum-sel' },
      h('option', { value: '', selected: cur == null }, '— choisir —'),
      off ? h('option', { value: cur, selected: true, disabled: true }, `${cur} (hors liste)`) : null,
      c.enum.map(v => h('option', { value: v, selected: v === cur }, v)));
  }
  if (bt === 'boolean' && !isArr(c.type)) {
    return h('select', null, h('option', { value: 'true', selected: value === true || truthy(value) }, 'true'),
      h('option', { value: 'false', selected: value != null && !truthy(value) }, 'false'));
  }
  const text = value == null ? '' : typeof value === 'object' ? JSON.stringify(value, null, isJson(c.type) ? 2 : 0) : String(value);
  if (isJson(c.type) || text.length > 60 || text.includes('\n')) {
    return h('textarea', { rows: Math.min(12, Math.max(3, text.split('\n').length + 1)), spellcheck: 'false' }, text);
  }
  return h('input', { value: text });
}
function parseInput(raw, c) {
  const bt = baseType(c.type);
  if (c.enum && !isArr(c.type)) {
    if (raw === '') return { error: 'Choisissez une valeur (ou cochez NULL)' };
    return c.enum.includes(raw) ? { value: raw } : { error: `Valeur hors liste : ${c.enum.join(', ')}` };
  }
  if (isArr(c.type)) { try { const a = JSON.parse(raw); if (Array.isArray(a)) return { value: a }; } catch { /* littéral {a,b} */ } return { value: raw }; }
  if (bt === 'boolean') return { value: raw === 'true' };
  if (NUM.test(bt)) {
    const n = raw.trim();
    if (!NUMRE.test(n)) return { error: 'Nombre attendu' };
    return { value: /^-?\d+$/.test(n) && Math.abs(Number(n)) <= 2 ** 53 ? Number(n) : n };
  }
  if (isJson(c.type)) { try { return { value: JSON.parse(raw) }; } catch { return { error: 'JSON invalide' }; } }
  return { value: raw };
}
/** Clic sur une valeur → petit éditeur ; validation → UPDATE en brouillon. */
function editValue(anchor, t, row, col) {
  const c = colOf(t, col);
  if (c.generated) { toast('Colonne générée : non modifiable'); return; }
  const up = opIndex().get(opKey('u', S.db, t, row));
  const has = up && col in up.data.changes;
  const cur = has ? up.data.changes[col] : row[col];
  const inp = inputFor(c, cur);
  const nul = h('input', { type: 'checkbox', checked: cur === null });
  const err = h('div', { class: 'err' });
  const commit = () => {
    let v;
    if (nul.checked) v = null;
    else { const p = parseInput(inp.value, c); if (p.error) { err.textContent = p.error; return; } v = p.value; }
    closePop(); setCell(S.db, t, row, col, v);
  };
  inp.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (inp.tagName !== 'TEXTAREA' || e.ctrlKey || e.metaKey)) { e.preventDefault(); commit(); }
    if (e.key === 'Escape') closePop();
  });
  inp.addEventListener('input', () => { nul.checked = false; });
  openPop(anchor,
    h('div', { class: 'ph' }, h('b', null, col), h('code', null, c.type + (c.nullable ? '' : ' · not null'))),
    inp,
    h('div', { class: 'pa' },
      h('label', { class: 'check-inline' }, nul, 'NULL'),
      h('span', { class: 'spacer' }),
      has ? h('button', { class: 'btn sm ghost', onclick: () => { closePop(); setCell(S.db, t, row, col, row[col]); } }, '↺ Original') : null,
      h('button', { class: 'btn sm ghost', onclick: closePop }, 'Annuler'),
      h('button', { class: 'btn sm primary', onclick: commit }, 'Valider')),
    err,
    t.pk.includes(col) ? h('div', { class: 'orig' }, '⚠ clé primaire : la modifier peut casser des références') : null,
    c.enum ? h('div', { class: 'orig' }, `${c.enum.length} valeurs autorisées (${c.enum_src === 'check' ? 'contrainte CHECK' : 'type ENUM ' + c.type})`) : null,
    has ? h('div', { class: 'orig' }, 'En base : ', h('code', null, trunc(JSON.stringify(row[col]), 200))) : null,
    inp.tagName === 'TEXTAREA' ? h('div', { class: 'orig' }, 'Ctrl+Entrée pour valider') : null);
  setTimeout(() => { inp.focus(); if (inp.select && inp.tagName === 'INPUT') inp.select(); }, 0);
}

function editDraftValue(anchor, t, dr, col) {
  const c = colOf(t, col);
  if (!draftEditable(t, dr, c)) { toast('Valeur générée automatiquement à l\'insertion'); return; }
  const isIns = dr.op.kind === 'insert';
  const absent = isIns && !(col in dr.row);
  const cur = absent ? null : dr.row[col];
  const inp = inputFor(c, cur);
  if (absent) inp.placeholder = c.default ? `DEFAULT ${c.default}` : 'DEFAULT';
  const nul = h('input', { type: 'checkbox', checked: !absent && cur === null });
  const err = h('div', { class: 'err' });
  const commit = () => {
    let v;
    if (nul.checked) v = null;
    else { const p = parseInput(inp.value, c); if (p.error) { err.textContent = p.error; return; } v = p.value; }
    closePop(); setDraftCell(dr, col, v);
  };
  inp.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (inp.tagName !== 'TEXTAREA' || e.ctrlKey || e.metaKey)) { e.preventDefault(); commit(); }
    if (e.key === 'Escape') closePop();
  });
  inp.addEventListener('input', () => { nul.checked = false; });
  const resetLabel = isIns ? '↺ Défaut' : '↺ Original';
  const canReset = isIns ? !absent : draftChanged(dr, col);
  openPop(anchor,
    h('div', { class: 'ph' }, h('span', { class: 'chip warn' }, 'brouillon'), h('b', null, col), h('code', null, c.type + (c.nullable ? '' : ' · not null'))),
    inp,
    h('div', { class: 'pa' },
      h('label', { class: 'check-inline' }, nul, 'NULL'),
      h('span', { class: 'spacer' }),
      canReset ? h('button', { class: 'btn sm ghost', title: isIns ? 'Omettre la colonne (valeur par défaut)' : 'Reprendre la valeur copiée', onclick: () => { closePop(); setDraftCell(dr, col, undefined); } }, resetLabel) : null,
      h('button', { class: 'btn sm ghost', onclick: closePop }, 'Annuler'),
      h('button', { class: 'btn sm primary', onclick: commit }, 'Valider')),
    err,
    !isIns && col === dr.op.data.parent.fk_col ? h('div', { class: 'orig' }, '⚠ clé vers l\'utilisateur destinataire') : null,
    inp.tagName === 'TEXTAREA' ? h('div', { class: 'orig' }, 'Ctrl+Entrée pour valider') : null);
  setTimeout(() => { inp.focus(); if (inp.select && inp.tagName === 'INPUT') inp.select(); }, 0);
}
/** Formulaire complet pour une ligne en brouillon. */
function draftRowForm(t, dr) {
  const isIns = dr.op.kind === 'insert';
  const fields = t.columns.filter(c => draftEditable(t, dr, c)).map(c => {
    const absent = isIns && !(c.name in dr.row);
    const inp = inputFor(c, absent ? null : dr.row[c.name]);
    if (absent && baseType(c.type) !== 'boolean') inp.placeholder = c.default ? `DEFAULT ${c.default}` : 'DEFAULT';
    const nul = h('input', { type: 'checkbox', checked: !absent && dr.row[c.name] === null });
    const skip = h('input', { type: 'checkbox', checked: absent });
    inp.addEventListener('input', () => { nul.checked = false; skip.checked = false; });
    return { c, inp, nul, skip, before: inp.value, node: h('div', { class: 'frow' },
      h('label', null, t.pk.includes(c.name) ? '🔑 ' : '', c.name, h('small', null, c.type + (c.nullable ? '' : ' · not null'))),
      h('div', { class: 'inp' }, inp, h('label', { class: 'check-inline' }, nul, 'NULL'),
        isIns ? h('label', { class: 'check-inline', title: 'Omettre la colonne (valeur par défaut)' }, skip, 'défaut') : null)) };
  });
  modal(`Brouillon : ${t.name}`, [h('div', { class: 'hint' }, isIns ? 'Ligne à insérer.' : `Ligne copiée vers ${dr.op.data.target.label} — les champs modifiés remplacent les valeurs d'origine.`), ...fields.map(f => f.node)], () => {
    const tgt = isIns ? dr.row : (dr.item.overrides || (dr.item.overrides = {}));
    for (const f of fields) {
      const col = f.c.name;
      if (isIns && f.skip.checked) { delete tgt[col]; continue; }
      if (f.nul.checked) { tgt[col] = null; continue; }
      if (!isIns && f.inp.value === f.before) continue;
      if (isIns && !(col in dr.row) && f.inp.value === '' && (f.inp.tagName !== 'SELECT' || f.c.enum)) continue;
      const p = parseInput(f.inp.value, f.c); if (p.error) throw new Error(`${col} : ${p.error}`);
      tgt[col] = p.value;
    }
    compile(dr.op); changed(dr.op);
  }, 'Appliquer au brouillon');
}

function openMenu(anchor, entries) {
  openPop(anchor, h('div', { class: 'menu' }, entries.map(e => e === '-' ? h('hr')
    : h('button', { class: e[2] ? 'danger' : '', onclick: () => { closePop(); e[1](); } }, e[0]))));
}
function columnMenu(anchor, t, c) {
  openMenu(anchor, [
    ['✎  Renommer la colonne', () => simpleForm(`Renommer ${t.name}.${c.name}`, [{ k: 'name', label: 'Nouveau nom', value: c.name }],
      v => v.name && v.name !== c.name && addAlter(S.db, t, { action: 'rename', col: c.name, name: v.name }))],
    ['⇄  Changer le type', () => simpleForm(`Type de ${t.name}.${c.name}`, [{ k: 'type', label: 'Nouveau type', value: c.type, list: true }],
      v => v.type && v.type !== c.type && addAlter(S.db, t, { action: 'type', col: c.name, type: v.type }))],
    [c.nullable ? '■  Rendre obligatoire (NOT NULL)' : '□  Autoriser NULL', () => addAlter(S.db, t, { action: 'notnull', col: c.name, value: c.nullable })],
    ['≔  Valeur par défaut…', () => simpleForm(`Défaut de ${t.name}.${c.name}`, [{ k: 'def', label: 'Expression SQL', value: c.default || '', hint: "Ex. now(), 0, 'actif' — vide = supprimer le défaut" }],
      v => addAlter(S.db, t, { action: 'default', col: c.name, def: v.def }))],
    '-',
    ['⧉  Copier le nom', () => navigator.clipboard?.writeText(c.name).then(() => toast('Nom copié'))],
    ['🗑  Supprimer la colonne', () => confirm(`Ajouter « DROP COLUMN ${c.name} » au brouillon ?`) && addAlter(S.db, t, { action: 'drop', col: c.name }), true],
  ]);
}
function tableMenu(anchor, t) {
  openMenu(anchor, [
    ['＋  Ajouter une ligne', () => rowForm(t, null)],
    ['＋  Ajouter une colonne', () => addColumnForm(t)],
    ['✎  Renommer la table', () => simpleForm(`Renommer ${t.name}`, [{ k: 'name', label: 'Nouveau nom', value: t.name }],
      v => v.name && v.name !== t.name && addAlter(S.db, t, { action: 'rename_table', name: v.name }))],
    '-',
    ['↻  Recharger le schéma', async () => { await ensureSchema(S.db, true); toast('Schéma rechargé'); refreshView(); }],
  ]);
}

const TYPES = ['text', 'varchar(255)', 'integer', 'bigint', 'numeric(10,2)', 'boolean', 'date', 'timestamptz', 'uuid', 'jsonb', 'text[]', 'double precision'];
function modal(title, body, onSubmit, submitLabel = 'Ajouter au brouillon') {
  const wrap = $('#modalWrap'); const m = $('#modal');
  const close = () => wrap.classList.add('hidden');
  const err = h('div', { class: 'err' });
  const submit = () => { err.textContent = ''; try { if (onSubmit() !== false) close(); } catch (e) { err.textContent = e.message; } };
  const form = h('form', { onsubmit: e => { e.preventDefault(); submit(); }, style: { display: 'contents' } },
    h('div', { class: 'modal-h' }, h('h3', null, title), h('button', { type: 'button', class: 'btn sm ghost', onclick: close }, '✕')),
    h('div', { class: 'modal-b' }, body, err),
    h('div', { class: 'modal-f' }, h('button', { type: 'button', class: 'btn ghost', onclick: close }, 'Annuler'),
      h('button', { type: 'submit', class: 'btn primary' }, submitLabel)));
  m.replaceChildren(form);
  wrap.classList.remove('hidden');
  wrap.onmousedown = e => { if (e.target === wrap) close(); };
  m.onkeydown = e => { if (e.key === 'Escape') close(); };
  setTimeout(() => m.querySelector('input, textarea, select')?.focus(), 0);
}
function simpleForm(title, fields, apply) {
  const inputs = {};
  const dl = h('datalist', { id: 'types-dl' }, TYPES.map(x => h('option', { value: x })));
  modal(title, [dl, ...fields.map(f => {
    inputs[f.k] = h('input', { value: f.value || '', list: f.list ? 'types-dl' : null });
    return h('div', { class: 'frow' }, h('label', null, f.label), h('div', null, inputs[f.k], f.hint ? h('div', { class: 'hint' }, f.hint) : null));
  })], () => apply(Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value.trim()]))));
}
function addColumnForm(t) {
  const name = h('input', { placeholder: 'nom_colonne' });
  const type = h('input', { value: 'text', list: 'types-dl2' });
  const nn = h('input', { type: 'checkbox' });
  const def = h('input', { placeholder: "ex. now(), 0, 'actif'" });
  modal(`Nouvelle colonne dans ${t.name}`, [
    h('datalist', { id: 'types-dl2' }, TYPES.map(x => h('option', { value: x }))),
    h('div', { class: 'frow' }, h('label', null, 'Nom'), name),
    h('div', { class: 'frow' }, h('label', null, 'Type'), type),
    h('div', { class: 'frow' }, h('label', null, 'Défaut', h('small', null, 'expression SQL')), def),
    h('div', { class: 'frow' }, h('label', null, 'Obligatoire'), h('label', { class: 'check-inline' }, nn, 'NOT NULL')),
  ], () => {
    if (!name.value.trim()) throw new Error('Nom requis');
    addAlter(S.db, t, { action: 'add', name: name.value.trim(), type: type.value.trim() || 'text', notnull: nn.checked, def: def.value.trim() });
  });
}
/** Formulaire ligne entière : row = null → INSERT ; sinon → UPDATE des champs changés. */
function rowForm(t, row) {
  const up = row && opIndex().get(opKey('u', S.db, t, row));
  const fields = t.columns.map(c => {
    const auto = autoCol(t, c);
    const cur = row ? (up && c.name in up.data.changes ? up.data.changes[c.name] : row[c.name]) : null;
    const inp = inputFor(c, cur);
    if (!row && !(baseType(c.type) === 'boolean')) inp.placeholder = auto || c.default ? `DEFAULT ${c.default || '(auto)'}` : c.nullable ? 'NULL' : 'requis';
    const nul = h('input', { type: 'checkbox', checked: row ? cur === null : false });
    const skip = h('input', { type: 'checkbox', checked: !row && (auto || c.default != null || c.nullable) });
    inp.addEventListener('input', () => { nul.checked = false; skip.checked = false; });
    return { c, inp, nul, skip, node: h('div', { class: 'frow' },
      h('label', null, t.pk.includes(c.name) ? '🔑 ' : '', c.name, h('small', null, c.type + (c.nullable ? '' : ' · not null'))),
      h('div', { class: 'inp' }, inp, row ? h('label', { class: 'check-inline' }, nul, 'NULL')
        : h('label', { class: 'check-inline', title: 'Omettre la colonne (valeur par défaut)' }, skip, 'défaut'))) };
  });
  modal(row ? `Modifier ${t.name} ${rowLabel(t, row)}` : `Nouvelle ligne dans ${t.name}`, fields.map(f => f.node), () => {
    const vals = {};
    for (const f of fields) {
      if (f.c.generated) continue;
      if (!row && f.skip.checked) continue;
      let v;
      if (f.nul.checked) v = null;
      else { const p = parseInput(f.inp.value, f.c); if (p.error) throw new Error(`${f.c.name} : ${p.error}`); v = p.value; }
      vals[f.c.name] = v;
    }
    if (row) for (const [k, v] of Object.entries(vals)) setCell(S.db, t, row, k, v);
    else addInsert(S.db, t, [vals]);
  }, row ? 'Appliquer au brouillon' : 'Ajouter au brouillon');
}

// ═════════════════════════ redimensionnement du brouillon ═════════════════════════
(function resizer() {
  const r = $('#draftResizer'); const stage = $('#stage');
  r.addEventListener('mousedown', e => {
    e.preventDefault(); S.draftOpen = true; renderDraft();
    const move = ev => {
      const rect = stage.getBoundingClientRect();
      const hgt = Math.min(rect.height - 140, Math.max(120, rect.bottom - ev.clientY));
      stage.style.setProperty('--draft-h', hgt + 'px');
    };
    const up = () => { removeEventListener('mousemove', move); removeEventListener('mouseup', up); };
    addEventListener('mousemove', move); addEventListener('mouseup', up);
  });
})();

// ═════════════════════════ démarrage ═════════════════════════
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) && S.ops.length) {
    e.preventDefault(); const op = S.ops[S.ops.length - 1]; removeOp(op.id); toast(`Annulé : ${op.title}`);
  }
  if (e.key === 'Escape') closePop();
});
$('#connForm').addEventListener('submit', connect);
$('#dbFilter').addEventListener('input', e => { S.dbFilter = e.target.value; renderSide(); });
$('#dbAll').addEventListener('click', () => { S.databases.filter(d => d.readable).forEach(d => { S.selected.add(d.name); loadSchemaQuiet(d.name); }); store.save(); renderSide(); if (S.view === 'home') renderView(); });
$('#dbNone').addEventListener('click', () => { S.selected.clear(); store.save(); renderSide(); goHome(); });

(async function init() {
  const saved = store.load();
  S.ops = Array.isArray(saved.ops) ? saved.ops : [];
  S.selected = new Set(saved.selected || []);
  S.authOverride = saved.auth || {};
  S.draftTab = saved.draftTab || 'sql';
  S.md = saved.md !== false;
  const f = $('#connForm');
  let def = {};
  try { def = await api('/api/defaults'); } catch { /* serveur muet */ }
  const c = saved.conn || def;
  f.host.value = c.host || 'localhost'; f.port.value = c.port || 5432; f.user.value = c.user || 'postgres';
  if (def.has_env_password) f.password.placeholder = '(PGPASSWORD du serveur)';
  if (FIL) return initFil(saved);
  renderSide(); renderView(); renderCrumbs(); renderDraft();
  if (saved.conn || def.has_env_password) connect().catch(() => {});
})();

async function initFil(saved) {
  document.body.classList.add('fil-mode');
  document.title = (DOC ? 'Documents' : 'Fils de discussion') + ' · pg·lens';
  S.view = 'db';
  const v = $('#view');
  v.replaceChildren(h('div', { class: 'loading' }, 'Connexion…'));
  try {
    const st = await api('/api/status');
    if (st.connected) { S.server = st.server; S.databases = st.databases; S.conn = saved.conn || null; }
    else { await connect(); }
  } catch { /* géré ci-dessous */ }
  if (!S.server) {
    v.replaceChildren(h('div', { class: 'home' }, hero('◎', 'Pas encore connecté', "Ouvrez l'explorateur, connectez-vous, puis revenez sur cet onglet."),
      h('div', { style: { textAlign: 'center', paddingBottom: '40px' } }, h('a', { class: 'btn primary', href: '/' }, 'Ouvrir l\'explorateur'))));
    return;
  }
  const db = URLP.get('db') || [...S.selected].find(d => S.databases.some(x => x.name === d)) || S.databases.find(d => d.readable)?.name;
  if (!db) { v.replaceChildren(hero('◌', 'Aucune base', 'Aucune base lisible sur ce serveur.')); return; }
  if (!DOC) history.replaceState(null, '', `?mode=fil&db=${encodeURIComponent(db)}`);
  await openDb(db);
  const uid = URLP.get('user'); const a = authOf(db);
  if (!DOC && uid && a && URLP.get('db') === db) {
    const t = tbl(db, a.schema, a.table);
    try {
      const d = await get(db, 'rows', { schema: a.schema, table: a.table, col: t.pk[0], val: uid, limit: 1 });
      if (d.rows[0]) {
        S.threadPreset = { ukey: rowKey(t, d.rows[0]), gkey: URLP.get('group'), pkey: URLP.get('item') };
        selectUser(d.rows[0]);
      }
    } catch { /* l'utilisateur reste à choisir */ }
  }
}