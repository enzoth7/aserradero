// Genera una contraseña nueva para cada usuario indicado y la guarda como huella en la base.
// Uso: npm run user:password -- jony adrian administrativo sistema
// La contraseña se muestra una sola vez. Cambiarla cierra las sesiones abiertas de ese usuario.
import { randomBytes, randomInt, scryptSync } from "node:crypto";

const ids = process.argv.slice(2).map((value) => value.trim().toLowerCase());
const url = process.env.SUPABASE_URL?.replace(/\/$/, "");
const key = process.env.SUPABASE_SECRET_KEY;
if (!ids.length || !url || !key) {
  console.error(ids.length ? "Faltan SUPABASE_URL y SUPABASE_SECRET_KEY en .env.local." : "Uso: npm run user:password -- jony adrian");
  process.exit(1);
}
const request = async (path, init = {}) => {
  const response = await fetch(`${url}${path}`, { ...init, headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json", prefer: "return=representation" } });
  const body = await response.text();
  if (!response.ok) throw new Error(body || `Error ${response.status}`);
  return body ? JSON.parse(body) : null;
};
const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
const group = () => Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join("");

for (const id of ids) {
  const password = [group(), group(), group()].join("-");
  const salt = randomBytes(16);
  const hash = `scrypt:${salt.toString("base64url")}:${scryptSync(password, salt, 32).toString("base64url")}`;
  const rows = await request(`/rest/v1/app_users?id=eq.${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ password_hash: hash, updated_at: new Date().toISOString() }) });
  if (!rows?.length) { console.error(`No existe el usuario «${id}».`); process.exitCode = 1; continue; }
  await request("/rest/v1/audit_log", { method: "POST", body: JSON.stringify({ user_id: "sistema", user_name: "Sistema", via: "sistema", kind: "change", summary: "Cambió la contraseña de un usuario", entity_label: rows[0].name }) });
  console.log(`Usuario: ${id}   Contraseña: ${password}`);
}
