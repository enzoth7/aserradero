/** Registro de actividad: ingresos, salidas y cada cambio hecho por la web o por el conector. Sólo se agrega. */
import { supabaseServerRequest } from "../lib/supabase";
import type { Actor, Person } from "./access";
import { memoryAccess } from "./users";

export type AuditKind = "login" | "login_failed" | "logout" | "change";
export type AuditChange = { label: string; before?: string; after: string };
export type AuditEntry = {
  id: number; at: string; userId: string | null; userName: string; via: "web" | "mcp" | "sistema"; kind: AuditKind;
  summary: string; entityLabel: string | null; changes: AuditChange[]; request: unknown; method: string | null; path: string | null;
};
export type AuditFilter = { user?: string; userId?: string; kinds?: AuditKind[]; from?: string; to?: string; text?: string; before?: number; limit: number };

type DbEntry = { id: number; at: string; user_id: string | null; user_name: string; via: AuditEntry["via"]; kind: AuditKind; summary: string; entity_label: string | null; changes: AuditChange[] | null; request: unknown; method: string | null; path: string | null };

const memoryLog: AuditEntry[] = [];

/** Un fallo al registrar no deshace lo que la persona ya hizo: queda en los errores del servidor. */
async function append(entry: Omit<AuditEntry, "id" | "at">) {
  if (memoryAccess()) {
    memoryLog.push({ ...structuredClone(entry), id: memoryLog.length + 1, at: new Date().toISOString() });
    return;
  }
  try {
    await supabaseServerRequest<unknown>("/rest/v1/audit_log", {
      method: "POST",
      prefer: "return=minimal",
      body: JSON.stringify({ user_id: entry.userId, user_name: entry.userName, via: entry.via, kind: entry.kind, summary: entry.summary, entity_label: entry.entityLabel, changes: entry.changes, request: entry.request ?? null, method: entry.method, path: entry.path }),
    });
  } catch (error) {
    console.error("No se pudo registrar la actividad:", entry.summary, error);
  }
}

const empty = { entityLabel: null, changes: [], request: null, method: null, path: null };
const identity = (person: Pick<Person, "id" | "name" | "shared">) => ({ userId: person.shared ? null : person.id, userName: person.name });

export function recordLogin(person: Person, via: "web" | "mcp") {
  return append({ ...empty, ...identity(person), via, kind: "login", summary: via === "mcp" ? "Conectó el asistente" : "Ingresó al sistema" });
}

export function recordLogout(person: Person) {
  return append({ ...empty, ...identity(person), via: "web", kind: "logout", summary: "Cerró la sesión" });
}

/** Lo que se escribió en «Usuario» no se guarda si no es un usuario real: podría ser una contraseña. */
export function recordFailedLogin(known: { id: string; name: string } | undefined, via: "web" | "mcp") {
  return append({ ...empty, userId: known?.id ?? null, userName: known?.name ?? "Usuario desconocido", via, kind: "login_failed", summary: "Intento de ingreso rechazado" });
}

export function recordChange(actor: Actor, change: Pick<AuditEntry, "summary" | "entityLabel" | "changes" | "request" | "method" | "path">) {
  return append({ ...change, ...identity(actor), via: actor.via, kind: "change" });
}

export async function listAudit(filter: AuditFilter): Promise<AuditEntry[]> {
  const text = filter.text?.replace(/[,()*%\\"]/g, " ").trim();
  if (memoryAccess()) {
    const needle = text?.toLocaleLowerCase("es");
    return memoryLog.filter((entry) => (!filter.user || entry.userName === filter.user)
      && (!filter.userId || entry.userId === filter.userId)
      && (!filter.kinds || filter.kinds.includes(entry.kind))
      && (!filter.from || entry.at >= new Date(filter.from).toISOString()) && (!filter.to || entry.at < new Date(filter.to).toISOString())
      && (!filter.before || entry.id < filter.before)
      && (!needle || `${entry.summary} ${entry.entityLabel ?? ""}`.toLocaleLowerCase("es").includes(needle)))
      .sort((a, b) => b.id - a.id).slice(0, filter.limit);
  }
  const query = new URLSearchParams({ select: "*", order: "id.desc", limit: String(filter.limit) });
  if (filter.user) query.append("user_name", `eq.${filter.user}`);
  if (filter.userId) query.append("user_id", `eq.${filter.userId}`);
  if (filter.kinds) query.append("kind", `in.(${filter.kinds.join(",")})`);
  if (filter.from) query.append("at", `gte.${filter.from}`);
  if (filter.to) query.append("at", `lt.${filter.to}`);
  if (filter.before) query.append("id", `lt.${filter.before}`);
  if (text) query.append("or", `(summary.ilike.*${text}*,entity_label.ilike.*${text}*)`);
  const rows = await supabaseServerRequest<DbEntry[]>(`/rest/v1/audit_log?${query}`);
  return rows.map((row) => ({ id: row.id, at: row.at, userId: row.user_id, userName: row.user_name, via: row.via, kind: row.kind, summary: row.summary, entityLabel: row.entity_label, changes: row.changes ?? [], request: row.request, method: row.method, path: row.path }));
}
