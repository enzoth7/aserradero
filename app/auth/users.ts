/** Usuarios del sistema (tabla app_users). Las contraseñas se guardan como huella scrypt y las genera `npm run user:password`. */
import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import { supabaseServerRequest } from "../lib/supabase";

export type Scope = "write" | "read";
export type User = { id: string; name: string; scope: Scope; canViewLogs: boolean; passwordHash: string | null; active: boolean };
type DbUser = { id: string; name: string; scope: Scope; can_view_logs: boolean; password_hash: string | null; active: boolean };

const CACHE_MS = 15_000;
let cache: { users: User[]; until: number } | null = null;

// Datos de ejemplo y pruebas: los mismos usuarios que carga la migración, con contraseña sólo si ACCESS_TEST_USERS la trae.
const memoryUsers: Array<Omit<User, "passwordHash" | "active">> = [
  { id: "jony", name: "Jony", scope: "write", canViewLogs: true },
  { id: "adrian", name: "Adrian", scope: "write", canViewLogs: true },
  { id: "administrativo", name: "Administrativo", scope: "write", canViewLogs: false },
  { id: "sistema", name: "Sistema", scope: "write", canViewLogs: true },
  { id: "visita", name: "Visita", scope: "read", canViewLogs: false },
];
const memoryHashes = new Map<string, string>();
let memoryEdits: { source: string; users: Map<string, User> } = { source: "", users: new Map() };

export const memoryAccess = () => process.env.DATA_BACKEND === "memory";

function fromMemory(): User[] {
  const passwords = new Map((process.env.ACCESS_TEST_USERS ?? "").split(";").filter(Boolean).map((entry) => entry.split("=") as [string, string]));
  const source = process.env.ACCESS_TEST_USERS ?? "";
  if (memoryEdits.source !== source) memoryEdits = { source, users: new Map() };
  const base = memoryUsers.map((user): User => {
    const password = passwords.get(user.id);
    if (password && !memoryHashes.has(password)) memoryHashes.set(password, hashPassword(password));
    return { ...user, passwordHash: password ? memoryHashes.get(password)! : null, active: Boolean(password) };
  });
  return [...base.map((user) => memoryEdits.users.get(user.id) ?? user), ...[...memoryEdits.users.values()].filter((user) => !base.some((item) => item.id === user.id))];
}

/** `fresh` evita la copia de unos segundos cuando algo no coincide: otra instancia pudo cambiar la contraseña. */
export async function getUsers(fresh = false): Promise<User[]> {
  if (memoryAccess()) return fromMemory();
  if (!fresh && cache && cache.until > Date.now()) return cache.users;
  const rows = await supabaseServerRequest<DbUser[]>("/rest/v1/app_users?select=id,name,scope,can_view_logs,password_hash,active&order=name.asc");
  const users = rows.map((row) => ({ id: row.id, name: row.name, scope: row.scope, canViewLogs: row.can_view_logs, passwordHash: row.password_hash, active: row.active }));
  cache = { users, until: Date.now() + CACHE_MS };
  return users;
}

/** "Adrián", " ADRIAN " y "adrian" son el mismo usuario. */
export function userKey(value: string) {
  return value.trim().toLocaleLowerCase("es").normalize("NFD").replace(/\p{Diacritic}/gu, "");
}

export function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `scrypt:${salt.toString("base64url")}:${scryptSync(password, salt, 32).toString("base64url")}`;
}

/** Cambia al cambiar la contraseña: las sesiones anteriores dejan de valer. */
export function passwordVersion(hash: string) {
  return createHash("sha256").update(hash).digest("hex").slice(0, 16);
}

const decoy = hashPassword(randomBytes(12).toString("hex"));

function matches(password: string, hash: string) {
  const [, salt, expected] = hash.split(":");
  const target = Buffer.from(expected ?? "", "base64url");
  return new Promise<boolean>((resolve) => {
    scrypt(password, Buffer.from(salt ?? "", "base64url"), 32, (error, key) => resolve(!error && target.length === key.length && timingSafeEqual(key, target)));
  });
}

/** Usuario con esa contraseña. Un usuario inexistente tarda lo mismo que una contraseña equivocada. */
export async function checkPassword(username: string, password: string): Promise<{ user: User | null; known?: User }> {
  const key = userKey(username);
  // El ingreso es poco frecuente: siempre mira el estado actual.
  const known = key && key.length <= 60 ? (await getUsers(true)).find((user) => user.id === key || userKey(user.name) === key) : undefined;
  const usable = known?.active && known.passwordHash ? known : undefined;
  const ok = password.length > 0 && password.length <= 200 && await matches(password, usable?.passwordHash ?? decoy);
  return { user: ok && usable ? usable : null, known };
}

export async function activeUser(id: string, version: unknown): Promise<User | null> {
  const valid = (users: User[]) => users.find((user) => user.id === id && user.active && user.passwordHash && passwordVersion(user.passwordHash) === version) ?? null;
  return valid(await getUsers()) ?? valid(await getUsers(true));
}

// ---- Cambios de cuentas ----------------------------------------------------------------------------------------
const MIN_PASSWORD = 8;

function validName(name: string, users: User[], ownId?: string) {
  const clean = name.trim().replace(/\s+/g, " ");
  if (!clean || clean.length > 60) throw new Error("Indicá un nombre de hasta 60 caracteres.");
  const key = userKey(clean);
  if (["equipo", "usuario desconocido"].includes(key) || users.some((user) => user.id !== ownId && (user.id === key || userKey(user.name) === key))) throw new Error("Ese nombre ya está en uso.");
  return clean;
}

function validPassword(password: string) {
  if (password.length < MIN_PASSWORD || password.length > 200) throw new Error(`La contraseña necesita entre ${MIN_PASSWORD} y 200 caracteres.`);
  return hashPassword(password);
}

export async function createUser(input: { name: string; password: string; scope: Scope; canViewLogs: boolean }): Promise<User> {
  const users = await getUsers(true);
  const name = validName(input.name, users);
  const base = userKey(name).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "usuario";
  let id = base;
  for (let suffix = 2; users.some((user) => user.id === id); suffix += 1) id = `${base}-${suffix}`;
  const user: User = { id, name, scope: input.canViewLogs ? "write" : input.scope, canViewLogs: input.canViewLogs, passwordHash: validPassword(input.password), active: true };
  if (memoryAccess()) { memoryEdits.users.set(id, user); return user; }
  await supabaseServerRequest<unknown>("/rest/v1/app_users", { method: "POST", prefer: "return=minimal", body: JSON.stringify({ id, name, scope: user.scope, can_view_logs: user.canViewLogs, password_hash: user.passwordHash, active: true }) });
  cache = null;
  return user;
}

export async function updateUser(id: string, changes: { name?: string; password?: string; active?: boolean; canViewLogs?: boolean; scope?: Scope }): Promise<User | null> {
  const users = await getUsers(true);
  const current = users.find((user) => user.id === id);
  if (!current) return null;
  const next: User = {
    ...current,
    name: changes.name === undefined ? current.name : validName(changes.name, users, id),
    passwordHash: changes.password === undefined ? current.passwordHash : validPassword(changes.password),
    active: changes.active ?? current.active,
    canViewLogs: changes.canViewLogs ?? current.canViewLogs,
    scope: changes.scope ?? current.scope,
  };
  if (next.canViewLogs) next.scope = "write";
  // Siempre queda al menos un administrador que pueda entrar.
  if (!users.some((user) => { const item = user.id === id ? next : user; return item.active && item.canViewLogs && item.passwordHash; })) throw new Error("Tiene que quedar al menos un administrador habilitado.");
  if (memoryAccess()) { memoryEdits.users.set(id, next); return next; }
  await supabaseServerRequest<unknown>(`/rest/v1/app_users?id=eq.${encodeURIComponent(id)}`, { method: "PATCH", prefer: "return=minimal", body: JSON.stringify({ name: next.name, scope: next.scope, can_view_logs: next.canViewLogs, password_hash: next.passwordHash, active: next.active, updated_at: new Date().toISOString() }) });
  cache = null;
  return next;
}
