import argparse
import datetime
import decimal
import json
import math
import os
import re
import sys
import threading
import uuid

import psycopg2
from psycopg2 import sql as S
from flask import Flask, jsonify, request, send_from_directory

HERE = os.path.dirname(os.path.abspath(__file__))
app = Flask(__name__, static_folder=os.path.join(HERE, "static"), static_url_path="/static")
app.json.sort_keys = False

MAX_ROWS = 500
SYSTEM_SCHEMAS = ("pg_catalog", "information_schema")
NUM_ARRAY = re.compile(r"^(smallint|integer|bigint|real|double precision|numeric(\(.*\))?)\[\]$")
INT_TYPE = re.compile(r"^(smallint|integer|bigint)$")
PREVIEW = 6   # valeurs d'embedding renvoyées pour l'aperçu


# ───────────────────────── sérialisation ─────────────────────────
def jsonable(v):
    """Convertit une valeur psycopg2 en JSON sans perte (gros entiers / décimaux en texte)."""
    if v is None or isinstance(v, (bool, str)):
        return v
    if isinstance(v, int):
        return v if abs(v) <= 2**53 else str(v)
    if isinstance(v, float):
        return v if math.isfinite(v) else str(v)
    if isinstance(v, decimal.Decimal):
        return str(v)
    if isinstance(v, (datetime.datetime, datetime.date, datetime.time)):
        return v.isoformat()
    if isinstance(v, datetime.timedelta):
        return str(v)
    if isinstance(v, (bytes, memoryview)):
        return "\\x" + bytes(v).hex()
    if isinstance(v, uuid.UUID):
        return str(v)
    if isinstance(v, (list, tuple)):
        return [jsonable(x) for x in v]
    if isinstance(v, dict):
        return {k: jsonable(x) for k, x in v.items()}
    return str(v)


CHECK_LIST = re.compile(r"=\s*ANY\s*\(|\bIN\s*\(", re.I)
SQL_LIT = re.compile(r"'((?:[^']|'')*)'")


def check_values(cdef):
    """Valeurs d'une contrainte « col IN ('a','b') » / « col = ANY (ARRAY['a','b']) », sinon None."""
    if not cdef or not CHECK_LIST.search(cdef) or re.search(r"\bNOT\b|<>|!=", cdef, re.I):
        return None
    vals = []
    for v in SQL_LIT.findall(cdef):
        v = v.replace("''", "'")
        if v not in vals:
            vals.append(v)
    return vals or None


# ───────────────────────── accès PostgreSQL ─────────────────────────
class PgSource:
    def __init__(self, host, port, user, password, initial_db=None):
        self.params = dict(host=host, port=int(port), user=user, password=password or None)
        self.initial_db = initial_db
        self._conns = {}
        self._schemas = {}
        self._lock = threading.Lock()

    def describe(self):
        return {"host": self.params["host"], "port": self.params["port"], "user": self.params["user"]}

    def _open(self, db):
        conn = psycopg2.connect(
            dbname=db,
            connect_timeout=6,
            application_name="pg-lens (lecture seule)",
            options="-c default_transaction_read_only=on -c statement_timeout=20000",
            **self.params,
        )
        conn.set_session(readonly=True, autocommit=True)
        return conn

    def _conn(self, db, fresh=False):
        with self._lock:
            c = self._conns.get(db)
            if fresh or c is None or c.closed:
                if c is not None and not c.closed:
                    c.close()
                c = self._conns[db] = self._open(db)
            return c

    def query(self, db, query, params=None):
        for attempt in (0, 1):
            conn = self._conn(db, fresh=attempt == 1)
            try:
                with conn.cursor() as cur:
                    cur.execute(query, params)
                    cols = [d.name for d in cur.description]
                    return cols, cur.fetchall()
            except (psycopg2.OperationalError, psycopg2.InterfaceError):
                if attempt == 1:
                    raise

    def close(self):
        for c in self._conns.values():
            try:
                c.close()
            except Exception:
                pass

    # ── bases ──
    def list_databases(self):
        candidates = [self.initial_db] if self.initial_db else []
        candidates += ["postgres", "template1", self.params["user"]]
        last = None
        for db in candidates:
            try:
                _, rows = self.query(db, """
                    SELECT datname,
                           CASE WHEN has_database_privilege(datname, 'CONNECT')
                                THEN pg_database_size(datname) END,
                           has_database_privilege(datname, 'CONNECT')
                    FROM pg_database
                    WHERE datallowconn AND NOT datistemplate
                    ORDER BY datname""")
                _, ver = self.query(db, "SHOW server_version")
                self.version = ver[0][0]
                return [{"name": n, "size": s, "readable": r} for n, s, r in rows]
            except psycopg2.OperationalError as e:
                last = e
                if "password" in str(e).lower() or "authentication" in str(e).lower():
                    raise
        raise last

    # ── schéma ──
    def schema(self, db, refresh=False):
        if not refresh and db in self._schemas:
            return self._schemas[db]
        conn = self._conn(db)
        v = conn.server_version
        identity = "a.attidentity <> ''" if v >= 100000 else "false"
        generated = "a.attgenerated <> ''" if v >= 120000 else "false"
        excl = "n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp%'"

        _, trows = self.query(db, f"""
            SELECT n.nspname, c.relname, c.reltuples::bigint, has_table_privilege(c.oid, 'SELECT'),
                   obj_description(c.oid, 'pg_class')
            FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE c.relkind IN ('r','p') AND {excl}
            ORDER BY n.nspname, c.relname""")
        _, crows = self.query(db, f"""
            SELECT n.nspname, c.relname, a.attname, format_type(a.atttypid, a.atttypmod),
                   NOT a.attnotnull, pg_get_expr(d.adbin, d.adrelid), {identity}, {generated},
                   (SELECT array_agg(e.enumlabel::text ORDER BY e.enumsortorder)
                    FROM pg_enum e WHERE e.enumtypid = a.atttypid)
            FROM pg_attribute a
            JOIN pg_class c ON c.oid = a.attrelid
            JOIN pg_namespace n ON n.oid = c.relnamespace
            LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
            WHERE a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r','p') AND {excl}
            ORDER BY n.nspname, c.relname, a.attnum""")
        _, prows = self.query(db, f"""
            SELECT n.nspname, c.relname, a.attname
            FROM pg_index i
            JOIN pg_class c ON c.oid = i.indrelid
            JOIN pg_namespace n ON n.oid = c.relnamespace
            JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY(i.indkey)
            WHERE i.indisprimary AND {excl}
            ORDER BY n.nspname, c.relname, array_position(i.indkey::int2[], a.attnum)""")
        _, frows = self.query(db, """
            SELECT co.conname, sn.nspname, st.relname, a.attname, tn.nspname, tt.relname, af.attname
            FROM pg_constraint co
            JOIN pg_class st ON st.oid = co.conrelid JOIN pg_namespace sn ON sn.oid = st.relnamespace
            JOIN pg_class tt ON tt.oid = co.confrelid JOIN pg_namespace tn ON tn.oid = tt.relnamespace
            JOIN pg_attribute a ON a.attrelid = co.conrelid AND a.attnum = co.conkey[1]
            JOIN pg_attribute af ON af.attrelid = co.confrelid AND af.attnum = co.confkey[1]
            WHERE co.contype = 'f' AND array_length(co.conkey, 1) = 1
            ORDER BY sn.nspname, st.relname, a.attname""")
        # contraintes CHECK sur une seule colonne (ex. statut IN ('a','b')) : liste de valeurs autorisées
        _, krows = self.query(db, f"""
            SELECT n.nspname, c.relname, a.attname, pg_get_constraintdef(co.oid)
            FROM pg_constraint co
            JOIN pg_class c ON c.oid = co.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
            JOIN pg_attribute a ON a.attrelid = co.conrelid AND a.attnum = co.conkey[1]
            WHERE co.contype = 'c' AND array_length(co.conkey, 1) = 1 AND {excl}""")
        checks = {}
        for sch, name, col, cdef in krows:
            vals = check_values(cdef)
            if vals:
                checks[(sch, name, col)] = vals

        tables = {}
        for sch, name, est, readable, comment in trows:
            tables[(sch, name)] = {
                "schema": sch, "name": name, "estimate": est if est is not None and est >= 0 else None,
                "readable": readable, "comment": comment, "columns": [], "pk": [],
            }
        for sch, name, col, typ, nullable, default, ident, gen, enum in crows:
            t = tables.get((sch, name))
            if t:
                allowed = enum or checks.get((sch, name, col))
                t["columns"].append({"name": col, "type": typ, "nullable": nullable,
                                     "default": default, "identity": ident, "generated": gen,
                                     "enum": allowed or None,
                                     "enum_src": ("type" if enum else "check") if allowed else None})
        for sch, name, col in prows:
            t = tables.get((sch, name))
            if t:
                t["pk"].append(col)
        fks = [{"name": n, "from_schema": a, "from_table": b, "from_col": c,
                "to_schema": d, "to_table": e, "to_col": f} for n, a, b, c, d, e, f in frows]
        result = {"tables": list(tables.values()), "fks": fks, "version": conn.server_version}
        self._schemas[db] = result
        return result

    def _table(self, db, schema, table):
        for t in self.schema(db)["tables"]:
            if t["schema"] == schema and t["name"] == table:
                return t
        raise LookupError(f"Table inconnue : {schema}.{table}")

    @staticmethod
    def _col(t, name):
        for c in t["columns"]:
            if c["name"] == name:
                return c
        raise LookupError(f"Colonne inconnue : {t['name']}.{name}")

    # ── lignes ──
    def rows(self, db, schema, table, limit=100, offset=0, q=None, col=None, val=None):
        t = self._table(db, schema, table)
        limit = max(1, min(int(limit), MAX_ROWS))
        parts = [S.SQL("SELECT * FROM {}.{} AS t").format(S.Identifier(schema), S.Identifier(table))]
        where, params = [], []
        if q:
            where.append(S.SQL("t::text ILIKE %s"))
            params.append(f"%{q}%")
        if col:
            c = self._col(t, col)
            where.append(S.SQL("{} = %s::" + c["type"]).format(S.Identifier(col)))
            params.append(val)
        if where:
            parts.append(S.SQL(" WHERE ") + S.SQL(" AND ").join(where))
        if t["pk"]:
            parts.append(S.SQL(" ORDER BY ") + S.SQL(", ").join(S.Identifier(c) for c in t["pk"]))
        parts.append(S.SQL(" LIMIT %s OFFSET %s"))
        params += [limit + 1, max(0, int(offset))]
        cols, data = self.query(db, S.Composed(parts), params)
        out = [{c: jsonable(v) for c, v in zip(cols, r)} for r in data[:limit]]
        return {"rows": out, "has_more": len(data) > limit}

    def related(self, db, schema, table, col, values):
        """Lignes des tables qui référencent (schema.table.col) pour les valeurs données."""
        sch = self.schema(db)
        groups = []
        for fk in sch["fks"]:
            if (fk["to_schema"], fk["to_table"], fk["to_col"]) != (schema, table, col):
                continue
            child = self._table(db, fk["from_schema"], fk["from_table"])
            c = self._col(child, fk["from_col"])
            q = S.SQL("SELECT * FROM {}.{} WHERE {} = ANY(%s::" + c["type"] + "[])").format(
                S.Identifier(fk["from_schema"]), S.Identifier(fk["from_table"]), S.Identifier(fk["from_col"]))
            if child["pk"]:
                q += S.SQL(" ORDER BY ") + S.SQL(", ").join(S.Identifier(p) for p in child["pk"])
            q += S.SQL(" LIMIT %s")
            try:
                cols, data = self.query(db, q, [[str(v) for v in values], MAX_ROWS + 1])
                rows = [{k: jsonable(v) for k, v in zip(cols, r)} for r in data[:MAX_ROWS]]
                err = None
            except psycopg2.Error as e:
                rows, data, err = [], [], str(e).strip()
            groups.append({"schema": fk["from_schema"], "table": fk["from_table"], "fk_col": fk["from_col"],
                           "ref_col": col, "rows": rows, "truncated": len(data) > MAX_ROWS, "error": err})
        return {"groups": groups}

    def lookup(self, db, schema, table, col, label, values):
        """Libellés d'une table référencée : {valeur de col: label} (ex. assistants.id → assistants.name)."""
        t = self._table(db, schema, table)
        c = self._col(t, col)
        self._col(t, label)
        vals = sorted({str(v) for v in values if v is not None})[:MAX_ROWS]
        if not vals:
            return {"labels": {}}
        q = S.SQL("SELECT {}::text, {}::text FROM {}.{} WHERE {} = ANY(%s::" + c["type"] + "[])").format(
            S.Identifier(col), S.Identifier(label), S.Identifier(schema), S.Identifier(table), S.Identifier(col))
        _, rows = self.query(db, q, [vals])
        return {"labels": {k: v for k, v in rows}}


    # ── documents / chunks ──
    def _summary_select(self, t):
        """SELECT des colonnes, en résumant les gros vecteurs (embeddings) : aperçu + dimension."""
        parts, summarized = [], []
        for c in t["columns"]:
            ident = S.Identifier(c["name"])
            if NUM_ARRAY.match(c["type"]):
                parts.append(S.SQL("{}[1:%d] AS {}" % PREVIEW).format(ident, ident))
                parts.append(S.SQL("array_length({}, 1) AS {}").format(ident, S.Identifier("__dim__" + c["name"])))
                summarized.append(c["name"])
            elif c["type"].startswith("vector") or c["type"] in ("halfvec", "sparsevec"):
                parts.append(S.SQL("left({}::text, 90) AS {}").format(ident, ident))
                summarized.append(c["name"])
            else:
                parts.append(ident)
        return S.SQL(", ").join(parts), summarized

    def _fk_where(self, t, fk, val):
        c = self._col(t, fk)
        return S.SQL("{} = %s::" + c["type"]).format(S.Identifier(fk)), [val]

    def children(self, db, schema, table, fk, val, order=None, limit=100, offset=0,
                 q=None, qcol=None, from_order=None):
        t = self._table(db, schema, table)
        limit = max(1, min(int(limit), MAX_ROWS))
        sel, summarized = self._summary_select(t)
        w, params = self._fk_where(t, fk, val)
        where = [w]
        if q:
            if qcol:
                self._col(t, qcol)
                where.append(S.SQL("{}::text ILIKE %s").format(S.Identifier(qcol)))
            else:
                where.append(S.SQL("t::text ILIKE %s"))
            params.append(f"%{q}%")
        oc = self._col(t, order) if order else None
        if oc and from_order not in (None, ""):
            where.append(S.SQL("{} >= %s::" + oc["type"]).format(S.Identifier(order)))
            params.append(from_order)
        cond = S.SQL(" AND ").join(where)
        src = S.SQL("{}.{} AS t").format(S.Identifier(schema), S.Identifier(table))
        keys = ([S.SQL("{} NULLS LAST").format(S.Identifier(order))] if oc else []) + [S.Identifier(p) for p in t["pk"]]
        q_rows = S.SQL("SELECT {} FROM {} WHERE {}").format(sel, src, cond)
        if keys:
            q_rows += S.SQL(" ORDER BY ") + S.SQL(", ").join(keys)
        q_rows += S.SQL(" LIMIT %s OFFSET %s")
        cols, data = self.query(db, q_rows, params + [limit + 1, max(0, int(offset))])
        _, cnt = self.query(db, S.SQL("SELECT count(*) FROM {} WHERE {}").format(src, cond), params)
        out = []
        for r in data[:limit]:
            row, dims = {}, {}
            for k, v in zip(cols, r):
                if k.startswith("__dim__"):
                    dims[k[7:]] = v
                else:
                    row[k] = jsonable(v)
            if dims:
                row["__dims__"] = dims
            out.append(row)
        return {"rows": out, "has_more": len(data) > limit, "total": cnt[0][0], "summarized": summarized}

    def child_counts(self, db, schema, table, fk):
        t = self._table(db, schema, table)
        self._col(t, fk)
        _, rows = self.query(db, S.SQL("SELECT {}::text, count(*) FROM {}.{} GROUP BY 1").format(
            S.Identifier(fk), S.Identifier(schema), S.Identifier(table)))
        return {"counts": {k: n for k, n in rows}}

    def seqcheck(self, db, schema, table, fk, val, order, content=None, json_col=None, json_key="page"):
        """Contrôle d'intégrité d'une séquence (ex. chunks d'un document), calculé sur TOUTES les lignes."""
        t = self._table(db, schema, table)
        oc = self._col(t, order)
        w, params = self._fk_where(t, fk, val)
        src = S.SQL("{}.{}").format(S.Identifier(schema), S.Identifier(table))
        o = S.Identifier(order)
        res = {"order": order}
        _, r = self.query(db, S.SQL("SELECT count(*), min({o})::text, max({o})::text, count(DISTINCT {o}), "
                                    "count(*) FILTER (WHERE {o} IS NULL) FROM {src} WHERE {w}").format(o=o, src=src, w=w), params)
        total, mn, mx, distinct, nulls = r[0]
        res.update(total=total, min=mn, max=mx, distinct=distinct, null_order=nulls)

        # doublons
        _, d = self.query(db, S.SQL("SELECT {o}::text, count(*) FROM {src} WHERE {w} AND {o} IS NOT NULL "
                                    "GROUP BY {o} HAVING count(*) > 1 ORDER BY {o} LIMIT 200").format(o=o, src=src, w=w), params)
        res["duplicates"] = [{"value": v, "count": n} for v, n in d]

        # trous dans la numérotation (entiers uniquement)
        res["gaps"], res["missing"] = [], 0
        if INT_TYPE.match(oc["type"]) and total and mn is not None:
            lo, hi = int(mn), int(mx)
            res["missing"] = (hi - lo + 1) - distinct
            if res["missing"] and hi - lo <= 5_000_000:
                _, g = self.query(db, S.SQL("SELECT s FROM generate_series(%s::bigint, %s::bigint) s "
                                            "EXCEPT SELECT {o} FROM {src} WHERE {w} ORDER BY 1 LIMIT 5000").format(o=o, src=src, w=w),
                                  [lo, hi] + params)
                ranges = []
                for (n,) in g:
                    if ranges and ranges[-1][1] == n - 1:
                        ranges[-1][1] = n
                    else:
                        ranges.append([n, n])
                res["gaps"] = ranges[:300]

        # contenus vides
        if content:
            cc = S.Identifier(self._col(t, content)["name"])
            _, e = self.query(db, S.SQL("SELECT {o}::text FROM {src} WHERE {w} AND ({c} IS NULL OR btrim({c}::text) = '') "
                                        "ORDER BY {o} LIMIT 200").format(o=o, c=cc, src=src, w=w), params)
            _, ec = self.query(db, S.SQL("SELECT count(*) FROM {src} WHERE {w} AND ({c} IS NULL OR btrim({c}::text) = '')")
                               .format(c=cc, src=src, w=w), params)
            res["empty"] = {"count": ec[0][0], "values": [v for (v,) in e]}

        # dimension des vecteurs (embeddings)
        res["vectors"] = []
        for c in t["columns"]:
            if NUM_ARRAY.match(c["type"]):
                ci = S.Identifier(c["name"])
                _, dims = self.query(db, S.SQL("SELECT array_length({c}, 1), count(*) FROM {src} WHERE {w} "
                                               "GROUP BY 1 ORDER BY 2 DESC").format(c=ci, src=src, w=w), params)
                res["vectors"].append({"column": c["name"], "dims": [{"dim": a, "count": n} for a, n in dims]})

        # pages : présentes et croissantes avec l'ordre
        if json_col:
            jc = self._col(t, json_col)
            if jc["type"] in ("json", "jsonb"):
                page = S.SQL("({} ->> %s)").format(S.Identifier(json_col))
            else:
                page = S.SQL("({}::text)").format(S.Identifier(json_col))
            inner = S.SQL("SELECT {o} AS o, {p} AS p, lag({p}) OVER (ORDER BY {o}) AS pp FROM {src} WHERE {w}").format(
                o=o, p=page, src=src, w=w)
            kp = [json_key] if jc["type"] in ("json", "jsonb") else []
            _, pr = self.query(db, S.SQL("SELECT count(*) FILTER (WHERE p IS NULL OR p = ''), "
                                         "count(*) FILTER (WHERE p ~ '^[0-9]+$' AND pp ~ '^[0-9]+$' AND p::bigint < pp::bigint), "
                                         "min(CASE WHEN p ~ '^[0-9]+$' THEN p::bigint END), max(CASE WHEN p ~ '^[0-9]+$' THEN p::bigint END) "
                                         "FROM ({}) x").format(inner), kp + kp + params)
            _, prv = self.query(db, S.SQL("SELECT o::text, pp, p FROM ({}) x WHERE p ~ '^[0-9]+$' AND pp ~ '^[0-9]+$' "
                                          "AND p::bigint < pp::bigint ORDER BY o LIMIT 50").format(inner), kp + kp + params)
            res["pages"] = {"column": json_col, "key": json_key if kp else None, "missing": pr[0][0], "regressions": pr[0][1],
                            "min": pr[0][2], "max": pr[0][3],
                            "regression_at": [{"value": a, "from": b, "to": c} for a, b, c in prv]}
        return res


SOURCE = None


# ───────────────────────── routes ─────────────────────────
def source():
    if SOURCE is None:
        raise RuntimeError("Pas encore connecté : renseignez la connexion à droite.")
    return SOURCE


@app.errorhandler(Exception)
def on_error(e):
    code = getattr(e, "code", 400)
    msg = str(e).strip() or e.__class__.__name__
    return jsonify(error=msg), code if isinstance(code, int) else 400


@app.get("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


@app.get("/api/defaults")
def defaults():
    return jsonify(host=os.environ.get("PGHOST", "localhost"), port=int(os.environ.get("PGPORT", 5432)),
                   user=os.environ.get("PGUSER", "postgres"),
                   has_env_password=bool(os.environ.get("PGPASSWORD")))


@app.post("/api/connect")
def connect():
    global SOURCE
    d = request.get_json(force=True)
    password = d.get("password") or os.environ.get("PGPASSWORD")
    src = PgSource(d.get("host") or "localhost", d.get("port") or 5432, d.get("user") or "postgres",
                   password, d.get("initial_db") or None)
    dbs = src.list_databases()
    if SOURCE:
        SOURCE.close()
    SOURCE = src
    return jsonify(databases=dbs, server={**src.describe(), "version": getattr(src, "version", "?")})


@app.get("/api/status")
def status():
    if SOURCE is None:
        return jsonify(connected=False)
    return jsonify(connected=True, databases=SOURCE.list_databases(),
                   server={**SOURCE.describe(), "version": getattr(SOURCE, "version", "?")})


@app.get("/api/db/<db>/schema")
def schema(db):
    return jsonify(source().schema(db, refresh=request.args.get("refresh") == "1"))


@app.get("/api/db/<db>/rows")
def rows(db):
    a = request.args
    return jsonify(source().rows(db, a.get("schema", "public"), a["table"], a.get("limit", 100),
                                 a.get("offset", 0), a.get("q") or None, a.get("col") or None, a.get("val")))


@app.get("/api/db/<db>/related")
def related(db):
    a = request.args
    values = json.loads(a.get("values", "[]"))
    return jsonify(source().related(db, a.get("schema", "public"), a["table"], a["col"], values))


@app.get("/api/db/<db>/lookup")
def lookup(db):
    a = request.args
    values = json.loads(a.get("values", "[]"))
    return jsonify(source().lookup(db, a.get("schema", "public"), a["table"], a["col"], a["label"], values))


@app.get("/api/db/<db>/children")
def children(db):
    a = request.args
    return jsonify(source().children(db, a.get("schema", "public"), a["table"], a["fk"], a["val"], a.get("order") or None,
                                     a.get("limit", 100), a.get("offset", 0), a.get("q") or None, a.get("qcol") or None,
                                     a.get("from") or None))


@app.get("/api/db/<db>/counts")
def counts(db):
    a = request.args
    return jsonify(source().child_counts(db, a.get("schema", "public"), a["table"], a["fk"]))


@app.get("/api/db/<db>/seqcheck")
def seqcheck(db):
    a = request.args
    return jsonify(source().seqcheck(db, a.get("schema", "public"), a["table"], a["fk"], a["val"], a["order"],
                                     a.get("content") or None, a.get("json_col") or None, a.get("json_key") or "page"))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description="pg-lens — explorateur PostgreSQL en lecture seule")
    p.add_argument("--bind", default="127.0.0.1", help="adresse d'écoute (défaut 127.0.0.1)")
    p.add_argument("--port", type=int, default=8050)
    args = p.parse_args()
    # Consoles Windows (cp1252) : on évite les plantages d'encodage à l'affichage.
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(errors="replace")
        except Exception:
            pass
    print(f"\n  pg-lens -> http://{args.bind}:{args.port}   (lecture seule, Ctrl+C pour quitter)\n")
    app.run(host=args.bind, port=args.port, debug=False, threaded=True)