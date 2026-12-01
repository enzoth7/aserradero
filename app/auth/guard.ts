/** Puerta única de la API: todo lo que está bajo /api/ se niega salvo que haya sesión. */
import { accessRequired, actorFor, currentActor, type Actor } from "./access";
import { fromOtherSite, sessionPerson, sessionsEnabled } from "./session";

const denied = (error: string, status: number) => Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });

/** Pedidos POST que no modifican nada (un enlace temporal para ver un archivo). */
const readOnlyPost = /^\/api\/client-product-assets\/[^/]+\/signed-url$/;

/** Cada uno puede cambiar su propia cuenta aunque sea de solo lectura; la ruta controla que sea la suya. */
const ownAccount = /^\/api\/users\/[^/]+$/;

export function writes(request: Request, pathname: string) {
  return !["GET", "HEAD", "OPTIONS"].includes(request.method) && !(request.method === "POST" && readOnlyPost.test(pathname));
}

export async function guard(request: Request, pathname: string): Promise<{ response: Response } | { actor?: Actor }> {
  if (!pathname.startsWith("/api/") || pathname === "/api/session") return {};
  // Llamada interna del conector o del registro: ya fue autorizada al entrar.
  const internal = currentActor();
  if (internal) return internal.scope === "read" && writes(request, pathname) ? { response: denied("Tu usuario es de solo lectura.", 403) } : { actor: internal };
  if (!accessRequired()) return {};
  if (!sessionsEnabled()) return { response: denied("El acceso no está configurado en el servidor.", 503) };
  const person = await sessionPerson(request);
  if (!person) return { response: denied("Ingresá con tu usuario para continuar.", 401) };
  if (writes(request, pathname)) {
    if (fromOtherSite(request)) return { response: denied("La operación llegó desde otro sitio y se rechazó.", 403) };
    if (person.scope === "read" && !(request.method === "PATCH" && ownAccount.test(pathname))) return { response: denied("Tu usuario es de solo lectura.", 403) };
  }
  return { actor: actorFor(person, "web") };
}
