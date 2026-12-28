// Cloudflare Worker. Secrets: TURSO_URL, TURSO_TOKEN, SETUP_EMAIL, SETUP_PASSWORD
import { createClient } from "@libsql/client/web";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type, Authorization", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const fail = (status, error, code = "api/error") => { throw Object.assign(new Error(error), { status, code }); };
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
const rand = () => hex(crypto.getRandomValues(new Uint8Array(32)));
async function hash(pw, salt) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: 100000 }, key, 256));
}

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });
    try {
      const db = createClient({ url: env.TURSO_URL, authToken: env.TURSO_TOKEN });
      const q = async (sql, args = []) => (await db.execute({ sql, args })).rows;
      const path = new URL(req.url).pathname;
      const body = await req.json();
      await db.batch([
        "CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, email TEXT UNIQUE, salt TEXT, pass TEXT, data TEXT)",
        "CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, uid TEXT, exp INTEGER)",
        "CREATE TABLE IF NOT EXISTS docs(col TEXT, id TEXT, data TEXT, at INTEGER, PRIMARY KEY(col,id))"
      ]);
      const addUser = async (email, pw, profile) => {
        if (!email || String(pw).length < 6) fail(400, "Password must be at least 6 characters.", "auth/weak-password");
        const id = crypto.randomUUID(), salt = rand();
        await q("INSERT INTO users VALUES(?,?,?,?,?)", [id, email, salt, await hash(pw, salt), JSON.stringify(profile)]);
        return id;
      };

      if (path === "/auth/login") {
        const email = String(body.email).toLowerCase();
        if (!(await q("SELECT 1 FROM users LIMIT 1")).length && email === env.SETUP_EMAIL.toLowerCase() && body.password === env.SETUP_PASSWORD) {
          await q("INSERT OR IGNORE INTO docs VALUES('churches','main',?,?)", [JSON.stringify({ name: "Main Church", created: Date.now() }), Date.now()]);
          await addUser(email, body.password, { email, name: "Owner", role: "super", ch: "main", p: {}, active: true });
        }
        const [u] = await q("SELECT * FROM users WHERE email=?", [email]);
        if (!u || await hash(body.password, u.salt) !== u.pass) fail(401, "Wrong email or password.", "auth/invalid-credential");
        const token = rand();
        await q("INSERT INTO sessions VALUES(?,?,?)", [await hash(token, "s"), u.id, Date.now() + 90 * 864e5]);
        return reply({ token, user: { uid: u.id, email: u.email } });
      }

      const tokenHash = await hash((req.headers.get("Authorization") || "").slice(7), "s");
      const [me] = await q("SELECT u.* FROM sessions s JOIN users u ON u.id=s.uid WHERE s.token=? AND s.exp>?", [tokenHash, Date.now()]);
      if (!me) fail(401, "Insufficient permission: please sign in again.", "auth/expired");
      const my = JSON.parse(me.data), isSuper = my.role === "super" && my.active !== false;
      const need = ok => ok || fail(403, "Insufficient permission.", "permission-denied");

      if (path === "/auth/me") return reply({ user: { uid: me.id, email: me.email } });
      if (path === "/auth/logout") { await q("DELETE FROM sessions WHERE token=?", [tokenHash]); return reply({}); }
      if (path === "/auth/create") {
        need(isSuper);
        const email = String(body.email).toLowerCase();
        if ((await q("SELECT 1 FROM users WHERE email=?", [email])).length) fail(400, "That email already has a login.", "auth/in-use");
        return reply({ uid: await addUser(email, body.password, { email, active: false }) });
      }
      if (path === "/auth/password") {
        need(isSuper);
        if (String(body.password).length < 6) fail(400, "Password must be at least 6 characters.", "auth/weak-password");
        const salt = rand();
        await q("UPDATE users SET salt=?, pass=? WHERE id=?", [salt, await hash(body.password, salt), body.uid]);
        await q("DELETE FROM sessions WHERE uid=?", [body.uid]);
        return reply({});
      }

      if (path === "/list") {
        const { col, id, since = 0 } = body;
        if (col === "users") {
          need(isSuper || id === me.id);
          const rows = id ? await q("SELECT id,data FROM users WHERE id=?", [id]) : await q("SELECT id,data FROM users");
          return reply({ rows });
        }
        need(my.active !== false);
        let rows = await q("SELECT id,data,at FROM docs WHERE col=? AND at>=?", [col, since]);
        if (id) rows = rows.filter(r => r.id === id);
        if (col === "groups") rows = rows.filter(r => JSON.parse(r.data).ch === (isSuper && body.ch ? body.ch : my.ch));
        if (col === "churches" && !isSuper) rows = rows.filter(r => r.id === my.ch);
        return reply({ rows });
      }

      if (path === "/batch") {
        need(my.active !== false);
        const writes = [], p = my.p || {};
        for (const { op, col, id, data } of body.ops) {
          if (col === "users") {
            need(isSuper && !(op === "delete" && id === me.id));
            if (op === "delete") {
              writes.push({ sql: "DELETE FROM users WHERE id=?", args: [id] }, { sql: "DELETE FROM sessions WHERE uid=?", args: [id] });
            } else {
              const [old] = await q("SELECT data FROM users WHERE id=?", [id]);
              writes.push({ sql: "UPDATE users SET data=? WHERE id=?", args: [JSON.stringify({ ...JSON.parse(old?.data || "{}"), ...data }), id] });
            }
            continue;
          }
          const [old] = await q("SELECT data FROM docs WHERE col=? AND id=?", [col, id]);
          const prev = old && JSON.parse(old.data);
          if (!isSuper) {
            need(my.role === "editor");
            if (col === "songs") need(data?.del || op === "delete" ? p.d : prev ? p.e : p.a);
            else if (col === "groups") {
              need(p.g ?? (p.a || p.e || p.d));
              need((!prev || prev.ch === my.ch) && (!data || data.ch === my.ch));
            } else need(false);
          }
          if (op === "delete") writes.push({ sql: "DELETE FROM docs WHERE col=? AND id=?", args: [col, id] });
          else writes.push({ sql: "INSERT OR REPLACE INTO docs VALUES(?,?,?,?)", args: [col, id, JSON.stringify(op === "update" ? { ...prev, ...data } : data), Date.now()] });
        }
        if (writes.length) await db.batch(writes, "write");
        return reply({});
      }
      return reply({ error: "Not found" }, 404);
    } catch (e) {
      return reply({ error: e.message, code: e.code || "api/error" }, e.status || 500);
    }
  }
};
