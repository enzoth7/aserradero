import { runAs, type Actor } from "../app/auth/access";
import { recordChange } from "../app/auth/audit";
import { describeChange, prepareChange } from "../app/auth/changes";
import { guard, writes } from "../app/auth/guard";
import { routes } from "./route-map";

type RouteContext = { params: Promise<Record<string, string>> };
type Run = () => Promise<Response>;
type RouteHandler = (request: Request, context: RouteContext) => Promise<Response> | Response;

/** Cada cambio que sale bien queda en el registro con quién lo hizo. */
async function audited(actor: Actor, request: Request, pathname: string, run: Run) {
  if (!writes(request, pathname)) return run();
  const pending = await prepareChange(request, pathname);
  const response = await run();
  if (response.ok) {
    const data: unknown = response.headers.get("content-type")?.includes("application/json") ? await response.clone().json().catch(() => null) : null;
    await describeChange(pending, data).then((change) => recordChange(actor, change)).catch((error: unknown) => console.error("No se pudo describir el cambio:", error));
  }
  return response;
}

export async function dispatch(request: Request, pathOverride?: string): Promise<Response> {
  const pathname = pathOverride ?? new URL(request.url).pathname;
  const route = routes.find((item) => item.pattern.test(pathname));
  if (!route) return Response.json({ error: "Ruta no encontrada." }, { status: 404 });
  try {
    const access = await guard(request, pathname);
    if ("response" in access) return access.response;
    const match = route.pattern.exec(pathname)!;
    const params = Object.fromEntries(route.keys.map((key, index) => [key, decodeURIComponent(match[index + 1])]));
    const module = await route.load() as Record<string, unknown>;
    const handler = module[request.method] as RouteHandler | undefined;
    if (!handler) {
      const allow = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"].filter((method) => typeof module[method] === "function").join(", ");
      return new Response(null, { status: 405, headers: { Allow: allow } });
    }
    const run = async () => handler(request, { params: Promise.resolve(params) });
    const response = await (access.actor ? runAs(access.actor, () => audited(access.actor!, request, pathname, run)) : run());
    if (!pathname.startsWith("/api/") || response.headers.has("cache-control")) return response;
    // Los datos son de quien tiene sesión: ninguna caché intermedia los guarda.
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "private, no-store");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  } catch (error) {
    console.error(`Error en ${request.method} ${pathname}:`, error);
    return Response.json({ error: "No se pudo completar la operación." }, { status: 500 });
  }
}
