/**
 * Quién está usando el sistema. A la web sólo se entra con usuario y contraseña; el conector acepta además
 * los códigos compartidos (MCP_PASSWORD, MCP_TOKEN, MCP_READ_TOKEN) mientras existan, sin identidad propia.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, timingSafeEqual } from "node:crypto";
import { activeUser, checkPassword, memoryAccess, passwordVersion, type Scope, type User } from "./users";
import type { Permissions } from "../permissions";

export type { Scope } from "./users";
/** `id` y `version` viajan firmados en la sesión; `version` cambia al cambiar la contraseña. */
export type Person = { id: string; version: string; name: string; scope: Scope; shared: boolean; canViewLogs: boolean; permissions?: Permissions };
export type Actor = Omit<Person, "version"> & { via: "web" | "mcp" };

export function same(a: string, b?: string) {
  if (!a || !b) return false;
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Con la base real siempre se pide acceso; en memoria (pruebas y datos de ejemplo) sólo si hay usuarios de prueba. */
export function accessRequired() {
  return !memoryAccess() || Boolean(process.env.ACCESS_TEST_USERS?.trim());
}

const fromUser = (user: User): Person => ({ id: user.id, version: passwordVersion(user.passwordHash!), name: user.name, scope: user.scope, shared: false, canViewLogs: user.canViewLogs, permissions: user.permissions });
export const sharedPerson = (scope: Scope, id = ""): Person => ({ id, version: "", name: "Equipo", scope, shared: true, canViewLogs: false });

function sharedCodes(): Array<{ id: string; scope: Scope; code: string }> {
  const entries: Array<[string | undefined, Scope]> = [[process.env.MCP_PASSWORD, "write"], [process.env.MCP_TOKEN, "write"], [process.env.MCP_READ_TOKEN, "read"]];
  return entries.flatMap(([value, scope]) => {
    const code = value?.trim();
    return code ? [{ id: `c:${createHash("sha256").update(`compartido|${code}`).digest("hex").slice(0, 18)}`, scope, code }] : [];
  });
}

export async function personForPassword(username: string, password: string): Promise<{ person: Person | null; known?: User }> {
  const { user, known } = await checkPassword(username, password);
  return { person: user ? fromUser(user) : null, known };
}

export function personForSharedCode(code: string): Person | null {
  const typed = code.trim();
  const found = sharedCodes().find((item) => same(typed, item.code));
  return found ? sharedPerson(found.scope, found.id) : null;
}

/** Vuelve a buscar a la persona en cada pedido: si se dio de baja o cambió su contraseña, la sesión deja de valer. */
export async function personById(id: unknown, version: unknown): Promise<Person | null> {
  if (typeof id !== "string" || !id) return null;
  if (id.startsWith("c:")) {
    const found = sharedCodes().find((item) => item.id === id);
    return found ? sharedPerson(found.scope, found.id) : null;
  }
  const user = await activeUser(id, version);
  return user ? fromUser(user) : null;
}

export function actorFor(person: Person, via: Actor["via"]): Actor {
  return { id: person.id, name: person.name, scope: person.scope, shared: person.shared, canViewLogs: person.canViewLogs, permissions: person.permissions, via };
}

const storage = new AsyncLocalStorage<Actor>();

export function runAs<T>(actor: Actor, task: () => T): T {
  return storage.run(actor, task);
}

export function currentActor() {
  return storage.getStore();
}

// ---- Freno a los intentos repetidos (por instancia del servidor) ---------------------------------------------
const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 10;
const failures = new Map<string, { count: number; until: number }>();

function origin(request: Request) {
  return request.headers.get("x-real-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
}

export function tooManyFailures(request: Request) {
  const entry = failures.get(origin(request));
  return Boolean(entry && entry.until > Date.now() && entry.count >= MAX_FAILURES);
}

export function noteFailure(request: Request) {
  const now = Date.now();
  for (const [key, entry] of failures) if (entry.until <= now) failures.delete(key);
  const key = origin(request);
  const entry = failures.get(key);
  failures.set(key, { count: (entry?.count ?? 0) + 1, until: entry?.until ?? now + WINDOW_MS });
}

export function clearFailures(request: Request) {
  failures.delete(origin(request));
}
