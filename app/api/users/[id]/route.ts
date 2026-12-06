import { clearFailures, noteFailure, personForPassword, tooManyFailures } from "../../../auth/access";
import { sessionCookie } from "../../../auth/session";
import { updateUser } from "../../../auth/users";
import { accountActor, fail, visibleUser } from "../access";
import { cleanPermissions } from "../../../permissions";

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const actor = accountActor();
  if (!actor) return fail("Ingresá con tu usuario para cambiar cuentas.", 403);
  const { id } = await context.params;
  const own = id === actor.id;
  if (!own && !actor.canViewLogs) return fail("Sólo podés cambiar tu propia cuenta.", 403);
  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  const changesAccess = body.active !== undefined || body.canViewLogs !== undefined || body.scope !== undefined || body.permissions !== undefined;
  if (own && changesAccess) return fail("No podés cambiar tu propio acceso. Pedíselo a otro administrador.", 403);
  const newPassword = typeof body.newPassword === "string" ? body.newPassword : undefined;

  try {
    if (own && newPassword !== undefined) {
      if (tooManyFailures(request)) return fail("Demasiados intentos. Esperá 15 minutos.", 429);
      const { person } = await personForPassword(id, typeof body.currentPassword === "string" ? body.currentPassword : "");
      if (person?.id !== id) { noteFailure(request); return fail("La contraseña actual no es correcta.", 400); }
      clearFailures(request);
    }
    const user = await updateUser(id, {
      name: typeof body.name === "string" ? body.name : undefined,
      password: newPassword,
      active: typeof body.active === "boolean" ? body.active : undefined,
      canViewLogs: typeof body.canViewLogs === "boolean" ? body.canViewLogs : undefined,
      scope: body.scope === "read" || body.scope === "write" ? body.scope : undefined,
      permissions: body.permissions === undefined ? undefined : body.permissions === null ? null : cleanPermissions(body.permissions) ?? null,
    });
    if (!user) return fail("El usuario no existe.", 404);
    const headers: Record<string, string> = { "Cache-Control": "no-store" };
    if (own && newPassword !== undefined) {
      // Cambiar la contraseña cierra las demás sesiones; ésta sigue con una cookie nueva.
      const { person } = await personForPassword(id, newPassword);
      if (person) headers["Set-Cookie"] = sessionCookie(request, person);
    }
    return Response.json({ user: visibleUser(user) }, { headers });
  } catch (error) { return fail(error instanceof Error ? error.message : "No se pudo guardar el usuario.", 400); }
}
