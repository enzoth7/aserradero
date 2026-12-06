import { createUser, getUsers } from "../../auth/users";
import { accountActor, fail, visibleUser } from "./access";
import { cleanPermissions } from "../../permissions";

export async function GET() {
  const actor = accountActor();
  if (!actor) return fail("Ingresá con tu usuario para ver las cuentas.", 403);
  const users = await getUsers();
  // Sin permiso de administración cada uno ve sólo su cuenta.
  return Response.json({ users: users.filter((user) => actor.canViewLogs || user.id === actor.id).map(visibleUser) }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!accountActor()?.canViewLogs) return fail("Tu usuario no puede crear cuentas.", 403);
  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  try {
    const user = await createUser({
      name: typeof body.name === "string" ? body.name : "",
      password: typeof body.newPassword === "string" ? body.newPassword : "",
      scope: body.scope === "read" ? "read" : "write",
      canViewLogs: body.canViewLogs === true,
      permissions: cleanPermissions(body.permissions),
    });
    return Response.json({ user: visibleUser(user) }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return fail(error instanceof Error ? error.message : "No se pudo crear el usuario.", 400); }
}
