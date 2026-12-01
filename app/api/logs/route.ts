import { currentActor } from "../../auth/access";
import { listAudit, type AuditKind } from "../../auth/audit";
import { getUsers } from "../../auth/users";

const PAGE = 50;
const isoDate = /^\d{4}-\d{2}-\d{2}$/;
const groups: Record<string, AuditKind[]> = { ingresos: ["login", "logout"], rechazados: ["login_failed"], cambios: ["change"] };

/** Principio del día en Uruguay (UTC-3), o del siguiente para cerrar un período. */
function dayStart(value: string | null, offset = 0) {
  if (!value || !isoDate.test(value)) return undefined;
  const day = new Date(`${value}T03:00:00Z`);
  if (Number.isNaN(day.getTime())) return undefined;
  day.setUTCDate(day.getUTCDate() + offset);
  return day.toISOString();
}

export async function GET(request: Request) {
  if (!currentActor()?.canViewLogs) return Response.json({ error: "Tu usuario no puede ver los registros." }, { status: 403 });
  const query = new URL(request.url).searchParams;
  const before = Number(query.get("antes"));
  const users = await getUsers();
  // Se filtra por la cuenta y no por el nombre, que puede cambiar.
  const chosen = query.get("usuario")?.slice(0, 80) || undefined;
  const account = users.find((user) => user.id === chosen);
  const rows = await listAudit({
    user: account ? undefined : chosen,
    userId: account?.id,
    kinds: groups[query.get("tipo") ?? ""],
    from: dayStart(query.get("desde")),
    to: dayStart(query.get("hasta"), 1),
    text: query.get("buscar")?.slice(0, 80),
    before: Number.isInteger(before) && before > 0 ? before : undefined,
    limit: PAGE + 1,
  });
  return Response.json({ entries: rows.slice(0, PAGE), more: rows.length > PAGE, users: [...users.map(({ id, name }) => ({ id, name })), ...["Equipo", "Usuario desconocido"].map((name) => ({ id: name, name }))] });
}
