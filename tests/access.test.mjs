import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";

process.env.DATA_BACKEND = "memory";
const names = ["MCP_TOKEN", "MCP_READ_TOKEN", "MCP_PASSWORD", "PUBLIC_URL", "ACCESS_TEST_USERS", "ACCESS_SECRET"];
for (const name of names) delete process.env[name];

const { dispatch } = await import("../server/router.ts");
const { routes } = await import("../server/route-map.ts");
const { findRule } = await import("../app/auth/changes.ts");
const ORIGIN = "https://dashboard.example";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const PASSWORDS = { jony: "clave-de-prueba-jony", adrian: "clave-de-prueba-adrian", administrativo: "clave-de-prueba-admin", sistema: "clave-de-prueba-sistema", visita: "clave-de-prueba-visita" };

let visitor = 0;
const send = (path, init = {}) => dispatch(new Request(`${ORIGIN}${path}`, { ...init, headers: { host: "dashboard.example", ...(init.headers ?? {}) } }));
const jsonBody = (body, headers = {}, method = "POST") => ({ method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const usersEnv = (passwords) => Object.entries(passwords).map((entry) => entry.join("=")).join(";");

async function withUsers(task) {
  process.env.ACCESS_SECRET = "clave-de-firma-de-prueba";
  process.env.ACCESS_TEST_USERS = usersEnv(PASSWORDS);
  try { return await task(); } finally { for (const name of names) delete process.env[name]; }
}

const login = (username, password, headers = {}) => send("/api/session", jsonBody({ username, password }, { "x-real-ip": `10.0.0.${visitor += 1}`, ...headers }));
async function cookieFor(user) {
  const response = await login(user, PASSWORDS[user]);
  assert.equal(response.status, 200);
  return response.headers.get("set-cookie").split(";")[0];
}
const logs = async (cookie, query = "") => (await send(`/api/logs${query}`, { headers: { cookie } })).json();

/** Todas las rutas de la API con los métodos que aceptan. */
async function operations() {
  const list = [];
  for (const route of routes) {
    const path = route.pattern.source.replace(/\\\//g, "/").replace(/^\^|\$$/g, "").replace(/\(\[\^\/\]\+\)/g, "x").replace(/\\-/g, "-");
    if (!path.startsWith("/api/") || path === "/api/session") continue;
    const handlers = await route.load();
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) if (handlers[method]) list.push({ method, path });
  }
  return list;
}

test("sin sesión ninguna ruta de la API responde datos", () => withUsers(async () => {
  const list = await operations();
  assert.ok(list.length > 60, `sólo se revisaron ${list.length} operaciones`);
  for (const { method, path } of list) {
    const response = await send(path, method === "GET" ? {} : jsonBody({}, {}, method));
    assert.equal(response.status, 401, `${method} ${path}`);
  }
}));

test("cada operación que modifica datos tiene su descripción en Logs", async () => {
  const missing = (await operations()).filter(({ method, path }) => method !== "GET" && !path.endsWith("/signed-url") && !findRule(method, path)).map(({ method, path }) => `${method} ${path}`);
  assert.deepEqual(missing, []);
});

test("con la base real la API queda cerrada aunque falte configurar el acceso", async () => {
  process.env.DATA_BACKEND = "supabase";
  try {
    assert.equal((await send("/api/orders")).status, 503);
    assert.equal((await send("/mcp", jsonBody({}))).status, 401);
    process.env.MCP_TOKEN = "token-fijo";
    assert.equal((await send("/api/orders")).status, 401);
  } finally { process.env.DATA_BACKEND = "memory"; delete process.env.MCP_TOKEN; }
});

test("usuario y contraseña abren una sesión protegida y salir la cierra", () => withUsers(async () => {
  assert.deepEqual(await (await send("/api/session")).json(), { required: true, person: null });
  const response = await login(" Adrián ", PASSWORDS.adrian);
  assert.match(response.headers.get("set-cookie"), /^__Host-operaciones=.+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$/);
  assert.deepEqual((await response.json()).person, { id: "adrian", name: "Adrian", scope: "write", canViewLogs: true, permissions: null });
  const cookie = response.headers.get("set-cookie").split(";")[0];
  const orders = await send("/api/orders", { headers: { cookie } });
  assert.equal(orders.status, 200);
  assert.equal(orders.headers.get("cache-control"), "private, no-store");
  assert.match((await send("/api/session", { method: "DELETE", headers: { cookie } })).headers.get("set-cookie"), /Max-Age=0/);
}));

test("rechaza contraseñas, usuarios y cookies falsos", () => withUsers(async () => {
  assert.equal((await login("jony", "otra")).status, 401);
  assert.equal((await login("jony", "")).status, 401);
  assert.equal((await login("jony", PASSWORDS.adrian)).status, 401);
  assert.equal((await login("nadie", PASSWORDS.jony)).status, 401);
  const cookie = await cookieFor("jony");
  for (const bad of [`${cookie}x`, "__Host-operaciones=abc.def", cookie.replace("__Host-", "")]) assert.equal((await send("/api/orders", { headers: { cookie: bad } })).status, 401);
  process.env.ACCESS_SECRET = "clave-rotada";
  assert.equal((await send("/api/orders", { headers: { cookie } })).status, 401);
}));

test("frena los intentos repetidos", () => withUsers(async () => {
  const ip = { "x-real-ip": "10.9.9.9" };
  await Promise.all(Array.from({ length: 10 }, () => login("jony", "mal", ip)));
  assert.equal((await login("jony", PASSWORDS.jony, ip)).status, 429);
  assert.equal((await login("jony", PASSWORDS.jony)).status, 200, "otra conexión no queda frenada");
}));

test("solo lectura no modifica y otro sitio no puede usar la sesión", () => withUsers(async () => {
  const client = { name: "Cliente de seguridad", address: "Ruta 1", department: "Canelones" };
  const reader = await cookieFor("visita");
  assert.equal((await send("/api/orders", { headers: { cookie: reader } })).status, 200);
  assert.equal((await send("/api/clients", jsonBody(client, { cookie: reader }))).status, 403);
  const writer = await cookieFor("administrativo");
  for (const site of ["cross-site", "same-site"]) assert.equal((await send("/api/clients", jsonBody(client, { cookie: writer, "sec-fetch-site": site }))).status, 403);
  assert.equal((await send("/api/session", jsonBody({ username: "jony", password: PASSWORDS.jony }, { "sec-fetch-site": "cross-site" }))).status, 403);
  assert.equal((await send("/api/clients", jsonBody(client, { cookie: writer, "sec-fetch-site": "same-origin" }))).status, 201);
}));

test("Jony, Adrian y Sistema ven Logs; Administrativo ve todo lo demás", () => withUsers(async () => {
  for (const user of ["jony", "adrian", "sistema"]) assert.equal((await send("/api/logs", { headers: { cookie: await cookieFor(user) } })).status, 200, user);
  const admin = await cookieFor("administrativo");
  assert.equal((await send("/api/logs", { headers: { cookie: admin } })).status, 403);
  assert.equal((await (await send("/api/session", { headers: { cookie: admin } })).json()).person.canViewLogs, false);
  for (const path of ["/api/orders", "/api/products", "/api/clients", "/api/stock/summary", "/api/logistics"]) assert.equal((await send(path, { headers: { cookie: admin } })).status, 200, path);
}));

test("Logs guarda ingresos, rechazos y salidas sin guardar lo que se escribió", () => withUsers(async () => {
  const cookie = await cookieFor("jony");
  await login("jony", "contraseña-equivocada");
  await login("mi-contraseña-en-usuario", "x");
  const admin = await cookieFor("administrativo");
  await send("/api/session", { method: "DELETE", headers: { cookie: admin } });
  const { entries } = await logs(cookie);
  assert.deepEqual(entries.slice(0, 5).map(({ userName, kind, summary }) => [userName, kind, summary]), [
    ["Administrativo", "logout", "Cerró la sesión"], ["Administrativo", "login", "Ingresó al sistema"],
    ["Usuario desconocido", "login_failed", "Intento de ingreso rechazado"], ["Jony", "login_failed", "Intento de ingreso rechazado"], ["Jony", "login", "Ingresó al sistema"],
  ]);
  const all = JSON.stringify(entries);
  for (const secret of ["contraseña-equivocada", "mi-contraseña-en-usuario", ...Object.values(PASSWORDS)]) assert.ok(!all.includes(secret), "no se guarda lo que se escribió");
}));

test("Logs muestra quién hizo cada cambio y qué cambió", () => withUsers(async () => {
  const [jony, admin] = [await cookieFor("jony"), await cookieFor("administrativo")];
  const created = await send("/api/clients", jsonBody({ name: "Cliente auditado", address: "Ruta 1", department: "Canelones" }, { cookie: admin }));
  assert.equal(created.status, 201);
  const { client } = await created.json();
  assert.equal((await send(`/api/clients/${client.id}`, jsonBody({ name: "Cliente auditado", address: "Ruta 5", department: "Canelones" }, { cookie: jony }, "PATCH"))).status, 200);
  assert.equal((await send("/api/clients/no-existe", jsonBody({ name: "X" }, { cookie: jony }, "PATCH"))).ok, false, "un cambio rechazado no se registra");
  assert.equal((await send(`/api/clients/${client.id}`, { method: "DELETE", headers: { cookie: admin } })).status, 200);
  const { entries } = await logs(jony, "?tipo=cambios");
  const [removed, edited, first] = entries;
  assert.deepEqual([removed.userName, removed.summary, removed.entityLabel], ["Administrativo", "Eliminó el cliente", "Cliente auditado"]);
  assert.deepEqual([edited.userName, edited.summary, edited.via], ["Jony", "Editó el cliente", "web"]);
  assert.deepEqual(edited.changes, [{ label: "Dirección", before: "Ruta 1", after: "Ruta 5" }]);
  assert.deepEqual([first.userName, first.summary], ["Administrativo", "Creó un cliente"]);

  const filtered = await logs(jony, "?tipo=cambios&usuario=jony&buscar=auditado");
  assert.ok(filtered.entries.length >= 1 && filtered.entries.every((entry) => entry.userName === "Jony" && entry.kind === "change"));
  assert.equal((await logs(jony, "?hasta=2020-01-01")).entries.length, 0);
  const next = await logs(jony, `?antes=${entries[0].id}`);
  assert.ok(next.entries.every((entry) => entry.id < entries[0].id));
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) assert.equal((await send("/api/logs", jsonBody({}, { cookie: jony }, method))).status, 405);
}));

test("dar de baja o cambiar la contraseña cierra sólo ese acceso", () => withUsers(async () => {
  const [adrian, jony] = [await cookieFor("adrian"), await cookieFor("jony")];
  const tokens = await connect("jony");
  for (const changed of [{ ...PASSWORDS, jony: "contraseña-nueva" }, Object.fromEntries(Object.entries(PASSWORDS).filter(([id]) => id !== "jony"))]) {
    process.env.ACCESS_TEST_USERS = usersEnv(changed);
    assert.equal((await send("/api/orders", { headers: { cookie: adrian } })).status, 200);
    assert.equal((await send("/api/orders", { headers: { cookie: jony } })).status, 401);
    assert.equal((await mcp(tokens.access_token, "tools/list", {})).status, 401);
  }
  const renewed = await send("/oauth/token", jsonBody({ grant_type: "refresh_token", client_id: tokens.clientId, refresh_token: tokens.refresh_token }));
  assert.equal(renewed.status, 400);
}));

async function connect(user) {
  const clientId = (await (await send("/oauth/register", jsonBody({ redirect_uris: [REDIRECT], client_name: "Claude" }))).json()).client_id;
  const verifier = randomBytes(32).toString("base64url");
  const granted = await send("/oauth/authorize", jsonBody({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", user, code: PASSWORDS[user] }, { "x-real-ip": `10.1.0.${visitor += 1}` }));
  assert.equal(granted.status, 302);
  const authCode = new URL(granted.headers.get("location")).searchParams.get("code");
  const tokens = await (await send("/oauth/token", jsonBody({ grant_type: "authorization_code", client_id: clientId, code: authCode, redirect_uri: REDIRECT, code_verifier: verifier }))).json();
  return { ...tokens, clientId };
}

const mcp = (token, method, params) => send("/mcp", jsonBody({ jsonrpc: "2.0", id: 1, method, params }, { accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }));

test("por Claude dos personas a la vez quedan registradas cada una con su nombre", () => withUsers(async () => {
  const cookie = await cookieFor("sistema");
  const [adrian, jony] = [await connect("adrian"), await connect("jony")];
  const adjust = async (token, motivo) => {
    const response = await mcp(token, "tools/call", { name: "ajustar_stock", arguments: { productoId: "producto-02", estado: "ready", diferencia: 5, motivo } });
    assert.equal(response.status, 200);
    const { result } = await response.json();
    assert.ok(!result.isError, JSON.stringify(result));
  };
  await Promise.all([adjust(adrian.access_token, "prueba adrian"), adjust(jony.access_token, "prueba jony")]);
  const movements = JSON.stringify(await (await send("/api/stock/producto-02", { headers: { cookie } })).json());
  assert.match(movements, /Adrian \(MCP\)/);
  assert.match(movements, /Jony \(MCP\)/);
  const { entries } = await logs(cookie, "?tipo=cambios&buscar=stock");
  for (const name of ["Adrian", "Jony"]) {
    const entry = entries.find((item) => item.userName === name && item.via === "mcp");
    assert.equal(entry?.summary, "Ajustó el stock");
    assert.ok(entry.changes.some((change) => change.label === "Motivo" && change.after === `prueba ${name.toLowerCase()}`));
  }
  assert.equal(entries.filter((entry) => entry.via === "mcp").length, 2, "cada cambio se registra una sola vez");
  assert.ok((await logs(cookie, "?usuario=jony&tipo=ingresos")).entries.some((entry) => entry.summary === "Conectó el asistente"));

  const reader = await connect("visita");
  const tools = (await (await mcp(reader.access_token, "tools/list", {})).json()).result.tools.map((tool) => tool.name);
  assert.ok(tools.includes("listar_pedidos"));
  assert.ok(!tools.includes("crear_pedido"));
}));

const users = (cookie) => send("/api/users", { headers: { cookie } });
const editUser = (cookie, id, body) => send(`/api/users/${id}`, jsonBody(body, { cookie, "x-real-ip": `10.2.0.${visitor += 1}` }, "PATCH"));

test("cada usuario cambia su nombre y su contraseña, y nada más", () => withUsers(async () => {
  const [admin, other, jony] = [await cookieFor("administrativo"), await cookieFor("administrativo"), await cookieFor("jony")];
  assert.deepEqual((await (await users(admin)).json()).users.map((user) => user.id), ["administrativo"]);
  assert.equal((await editUser(admin, "administrativo", { name: "Laura" })).status, 200);
  assert.equal((await (await send("/api/session", { headers: { cookie: admin } })).json()).person.name, "Laura");
  for (const body of [{ active: false }, { canViewLogs: true }, { scope: "read" }]) assert.equal((await editUser(admin, "administrativo", body)).status, 403, JSON.stringify(body));
  for (const body of [{ name: "Otro" }, { newPassword: "contraseña-ajena" }, { active: false }]) assert.equal((await editUser(admin, "jony", body)).status, 403, JSON.stringify(body));
  assert.equal((await send("/api/users", jsonBody({ name: "Nuevo", newPassword: "contraseña-larga" }, { cookie: admin }))).status, 403);
  for (const name of ["", "Jony", " ADRIÁN ", "Equipo"]) assert.equal((await editUser(admin, "administrativo", { name })).status, 400, name);

  assert.equal((await editUser(admin, "administrativo", { newPassword: "contraseña-nueva-1", currentPassword: "mal" })).status, 400);
  assert.equal((await editUser(admin, "administrativo", { newPassword: "contraseña-nueva-1" })).status, 400);
  assert.equal((await editUser(admin, "administrativo", { newPassword: "corta", currentPassword: PASSWORDS.administrativo })).status, 400);
  const changed = await editUser(admin, "administrativo", { newPassword: "contraseña-nueva-1", currentPassword: PASSWORDS.administrativo });
  assert.equal(changed.status, 200);
  const renewed = changed.headers.get("set-cookie").split(";")[0];
  assert.equal((await send("/api/orders", { headers: { cookie: renewed } })).status, 200, "la sesión desde la que se cambió sigue");
  assert.equal((await send("/api/orders", { headers: { cookie: other } })).status, 401, "las otras se cierran");
  assert.equal((await login("administrativo", PASSWORDS.administrativo)).status, 401);
  assert.equal((await login("Laura", "contraseña-nueva-1")).status, 200, "también se entra con el nombre nuevo");

  const { entries } = await logs(jony, "?usuario=administrativo&tipo=cambios");
  assert.deepEqual(entries.slice(0, 2).map((entry) => entry.summary), ["Cambió una contraseña", "Editó un usuario"]);
  assert.deepEqual(entries[1].changes, [{ label: "Nombre", before: "Administrativo", after: "Laura" }]);
  assert.ok(!JSON.stringify(entries).includes("contraseña-nueva-1"));
  assert.ok(!JSON.stringify(await (await users(jony)).json()).includes("scrypt"), "la huella no sale del servidor");
}));

test("un usuario de solo lectura cambia su contraseña pero no otras cosas", () => withUsers(async () => {
  const visita = await cookieFor("visita");
  assert.equal((await editUser(visita, "visita", { newPassword: "contraseña-nueva-2", currentPassword: PASSWORDS.visita })).status, 200);
  assert.equal((await editUser(await cookieForPassword("visita", "contraseña-nueva-2"), "jony", { name: "X" })).status, 403);
}));

async function cookieForPassword(user, password) {
  return (await login(user, password)).headers.get("set-cookie").split(";")[0];
}

test("un administrador crea, edita, deshabilita y habilita usuarios", () => withUsers(async () => {
  const [jony, adrian] = [await cookieFor("jony"), await cookieFor("adrian")];
  assert.ok((await (await users(jony)).json()).users.length >= 4);
  const created = await send("/api/users", jsonBody({ name: "Planta Norte", newPassword: "contraseña-planta", scope: "read" }, { cookie: jony }));
  assert.equal(created.status, 201);
  assert.deepEqual((await created.json()).user, { id: "planta-norte", name: "Planta Norte", scope: "read", canViewLogs: false, active: true, hasPassword: true, permissions: null });
  assert.equal((await send("/api/users", jsonBody({ name: "planta norte", newPassword: "contraseña-planta" }, { cookie: jony }))).status, 400);
  const planta = await cookieForPassword("planta-norte", "contraseña-planta");
  assert.equal((await send("/api/orders", { headers: { cookie: planta } })).status, 200);

  assert.equal((await editUser(jony, "planta-norte", { active: false })).status, 200);
  assert.equal((await send("/api/orders", { headers: { cookie: planta } })).status, 401);
  assert.equal((await login("planta-norte", "contraseña-planta")).status, 401);
  assert.equal((await editUser(jony, "planta-norte", { active: true })).status, 200);
  assert.equal((await login("planta-norte", "contraseña-planta")).status, 200);
  assert.equal((await editUser(jony, "planta-norte", { newPassword: "contraseña-otra" })).status, 200);
  assert.equal((await login("planta-norte", "contraseña-otra")).status, 200);
  assert.equal((await editUser(jony, "no-existe", { name: "X" })).status, 404);

  // Nadie se deja afuera a sí mismo.
  assert.equal((await editUser(jony, "jony", { active: false })).status, 403);
  for (const id of ["adrian", "sistema"]) assert.equal((await editUser(jony, id, { canViewLogs: false })).status, 200);
  assert.equal((await send("/api/logs", { headers: { cookie: adrian } })).status, 403, "perdió el permiso enseguida");
  assert.equal((await editUser(adrian, "jony", { active: false })).status, 403);

  const summaries = (await logs(jony, "?usuario=jony&tipo=cambios")).entries.map((entry) => `${entry.summary}: ${entry.entityLabel}`);
  for (const expected of ["Creó un usuario: Planta Norte", "Deshabilitó un usuario: Planta Norte", "Habilitó un usuario: Planta Norte", "Cambió una contraseña: Planta Norte", "Cambió los permisos de un usuario: Adrian"]) assert.ok(summaries.includes(expected), expected);
}));

test("los permisos por área deciden qué puede modificar cada usuario", () => withUsers(async () => {
  const jony = await cookieFor("jony");
  const permissions = { pedidos: "edit", productos: "edit", produccion: "view", stock: "view", secadero: "hidden", logistica: "view" };
  const created = await send("/api/users", jsonBody({ name: "Oficina", newPassword: "contraseña-oficina", permissions }, { cookie: jony }));
  assert.equal(created.status, 201);
  const user = (await created.json()).user;
  assert.deepEqual([user.scope, user.canViewLogs, user.permissions], ["write", false, permissions]);
  const oficina = await cookieForPassword("oficina", "contraseña-oficina");
  assert.deepEqual((await (await send("/api/session", { headers: { cookie: oficina } })).json()).person.permissions, permissions);

  // Ver sigue permitido en todas las áreas; modificar sólo donde edita.
  assert.equal((await send("/api/orders", { headers: { cookie: oficina } })).status, 200);
  const denied = async (path, body = {}) => {
    const response = await send(path, jsonBody(body, { cookie: oficina }));
    assert.equal(response.status, 403, path);
    return (await response.json()).error;
  };
  assert.match(await denied("/api/stock/movements/receipts"), /no puede modificar Stock/);
  assert.match(await denied("/api/logistics/runs"), /no puede modificar Logística/);
  assert.match(await denied("/api/capacity/internal-production", { operation: "ht" }), /no puede modificar Secadero/);
  assert.match(await denied("/api/capacity/internal-production", { operation: "assembly" }), /no puede modificar Producción/);
  for (const path of ["/api/orders", "/api/products"]) assert.notEqual((await send(path, jsonBody({}, { cookie: oficina }))).status, 403, path);

  // Nadie cambia sus propios permisos; un administrador sí, y vale enseguida.
  assert.equal((await editUser(oficina, "oficina", { permissions: { ...permissions, stock: "edit" } })).status, 403);
  assert.equal((await editUser(jony, "oficina", { permissions: { ...permissions, stock: "edit" } })).status, 200);
  assert.notEqual((await send("/api/stock/movements/receipts", jsonBody({}, { cookie: oficina }))).status, 403);

  // Sin ningún área para editar queda de solo lectura.
  const viewOnly = Object.fromEntries(Object.keys(permissions).map((area) => [area, "view"]));
  assert.equal((await (await editUser(jony, "oficina", { permissions: viewOnly })).json()).user.scope, "read");
  assert.equal((await send("/api/orders", jsonBody({}, { cookie: oficina }))).status, 403);
  const summaries = (await logs(jony, "?usuario=jony&tipo=cambios")).entries.map((entry) => `${entry.summary}: ${entry.entityLabel}`);
  assert.ok(summaries.includes("Cambió los permisos de un usuario: Oficina"));
}));

test("el código compartido sólo sirve para el conector", async () => {
  process.env.ACCESS_TEST_USERS = usersEnv(PASSWORDS);
  process.env.MCP_TOKEN = "token-fijo";
  process.env.MCP_PASSWORD = "clave-compartida";
  try {
    assert.equal((await login("", "clave-compartida")).status, 401);
    assert.equal((await login("equipo", "clave-compartida")).status, 401);
    assert.equal((await mcp("token-fijo", "tools/list", {})).status, 200);
  } finally { for (const name of names) delete process.env[name]; }
});
