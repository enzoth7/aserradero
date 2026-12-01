/** Sesión de la web: una cookie firmada que el navegador no deja leer a la página. Sin base de datos. */
import { oauthEnabled, sign, verify } from "../oauth/core";
import { personById, type Person } from "./access";

const SESSION_SECONDS = 30 * 24 * 3600;

function isHttps(request: Request) {
  return (request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ?? new URL(request.url).protocol.replace(":", "")) === "https";
}

const cookieName = (request: Request) => isHttps(request) ? "__Host-operaciones" : "operaciones";

function cookie(request: Request, value: string, maxAge: number) {
  return `${cookieName(request)}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${isHttps(request) ? "; Secure" : ""}`;
}

/** Sin una clave para firmar no hay sesiones posibles: la API queda cerrada. */
export const sessionsEnabled = () => oauthEnabled();

export function sessionCookie(request: Request, person: Person) {
  return cookie(request, sign({ t: "session", id: person.id, v: person.version }, SESSION_SECONDS), SESSION_SECONDS);
}

export function expiredCookie(request: Request) {
  return cookie(request, "", 0);
}

export async function sessionPerson(request: Request): Promise<Person | null> {
  const name = `${cookieName(request)}=`;
  const value = (request.headers.get("cookie") ?? "").split(/;\s*/).find((part) => part.startsWith(name))?.slice(name.length);
  const payload = value ? verify(value, "session") : null;
  const person = payload ? await personById(payload.id, payload.v) : null;
  // A la web sólo se entra con un usuario propio.
  return person?.shared ? null : person;
}

/** Un formulario de otro sitio no puede usar la sesión abierta. */
export function fromOtherSite(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  return site !== null && site !== "same-origin" && site !== "none";
}
