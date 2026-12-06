import { accessRequired, clearFailures, noteFailure, personForPassword, tooManyFailures, type Person } from "../../auth/access";
import { recordFailedLogin, recordLogin, recordLogout } from "../../auth/audit";
import { expiredCookie, fromOtherSite, sessionCookie, sessionPerson, sessionsEnabled } from "../../auth/session";

const headers = { "Cache-Control": "no-store" };
const fail = (error: string, status: number) => Response.json({ error }, { status, headers });
const visible = (person: Person) => ({ id: person.id, name: person.name, scope: person.scope, canViewLogs: person.canViewLogs, permissions: person.permissions ?? null });

export async function GET(request: Request) {
  const person = sessionsEnabled() ? await sessionPerson(request) : null;
  return Response.json({ required: accessRequired(), person: person ? visible(person) : null }, { headers });
}

export async function POST(request: Request) {
  if (fromOtherSite(request)) return fail("Entrá desde la página de Operaciones.", 403);
  if (!sessionsEnabled()) return fail("El acceso no está configurado en el servidor.", 503);
  if (tooManyFailures(request)) return fail("Demasiados intentos. Esperá 15 minutos.", 429);
  const body = await request.json().catch(() => null) as { username?: unknown; password?: unknown } | null;
  const { person, known } = await personForPassword(typeof body?.username === "string" ? body.username : "", typeof body?.password === "string" ? body.password : "");
  if (!person) {
    noteFailure(request);
    await recordFailedLogin(known, "web");
    await new Promise((resolve) => setTimeout(resolve, 600));
    return fail("Usuario o contraseña incorrectos.", 401);
  }
  clearFailures(request);
  await recordLogin(person, "web");
  return Response.json({ required: accessRequired(), person: visible(person) }, { headers: { ...headers, "Set-Cookie": sessionCookie(request, person) } });
}

export async function DELETE(request: Request) {
  if (fromOtherSite(request)) return fail("Salí desde la página de Operaciones.", 403);
  const person = sessionsEnabled() ? await sessionPerson(request) : null;
  if (person) await recordLogout(person);
  return Response.json({ ok: true }, { headers: { ...headers, "Set-Cookie": expiredCookie(request) } });
}
