/** Puerta única de la API: todo lo que está bajo /api/ se niega salvo que haya sesión. */
import { accessRequired, actorFor, currentActor, type Actor } from "./access";
import { fromOtherSite, sessionPerson, sessionsEnabled } from "./session";
import { areaForWrite, capacityByOperation, levelFor, permissionAreas } from "../permissions";

const denied = (error: string, status: number) => Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });

/** Pedidos POST que no modifican nada (un enlace temporal para ver un archivo). */
const readOnlyPost = /^\/api\/client-product-assets\/[^/]+\/signed-url$/;

/** Cada uno puede cambiar su propia cuenta aunque sea de solo lectura; la ruta controla que sea la suya. */
const ownAccount = /^\/api\/users\/[^/]+$/;

export function writes(request: Request, pathname: string) {
  return !["GET", "HEAD", "OPTIONS"].includes(request.method) && !(request.method === "POST" && readOnlyPost.test(pathname));
}

/** Frena un cambio en un área que el usuario sólo puede ver (o que tiene oculta). */
async function areaDenied(actor: Actor, request: Request, pathname: string) {
  if (actor.canViewLogs) return null;
  let operation: unknown;
  if (capacityByOperation.test(pathname)) operation = (await request.clone().json().catch(() => ({})) as { operation?: unknown }).operation;
  const area = areaForWrite(pathname, operation);
  if (!area || levelFor(actor, area) === "edit") return null;
  const name = permissionAreas.find((item) => item.id === area)?.name ?? area;
  return denied(`Tu usuario no puede modificar ${name}. Pedíselo a un administrador.`, 403);
}

export async function guard(request: Request, pathname: string): Promise<{ response: Response } | { actor?: Actor }> {
  if (!pathname.startsWith("/api/") || pathname === "/api/session") return {};
  // Llamada interna del conector o del registro: ya fue autorizada al entrar.
  const internal = currentActor();
  if (internal) {
    if (!writes(request, pathname)) return { actor: internal };
    if (internal.scope === "read" && !internal.permissions) return { response: denied("Tu usuario es de solo lectura.", 403) };
    const blocked = await areaDenied(internal, request, pathname);
    return blocked ? { response: blocked } : { actor: internal };
  }
  if (!accessRequired()) return {};
  if (!sessionsEnabled()) return { response: denied("El acceso no está configurado en el servidor.", 503) };
  const person = await sessionPerson(request);
  if (!person) return { response: denied("Ingresá con tu usuario para continuar.", 401) };
  if (writes(request, pathname)) {
    if (fromOtherSite(request)) return { response: denied("La operación llegó desde otro sitio y se rechazó.", 403) };
    const own = request.method === "PATCH" && ownAccount.test(pathname);
    if (person.scope === "read" && !person.permissions && !own) return { response: denied("Tu usuario es de solo lectura.", 403) };
    const actor = actorFor(person, "web");
    const blocked = own ? null : await areaDenied(actor, request, pathname);
    if (blocked) return { response: blocked };
    return { actor };
  }
  return { actor: actorFor(person, "web") };
}
