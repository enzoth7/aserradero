import { currentActor } from "../../auth/access";
import type { User } from "../../auth/users";

export const fail = (error: string, status: number) => Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });

/** Las cuentas sólo se manejan desde la página, con usuario propio: nunca por el conector. */
export function accountActor() {
  const actor = currentActor();
  return actor && !actor.shared && actor.via === "web" ? actor : null;
}

/** Lo que sale del servidor: jamás la huella de la contraseña. */
export const visibleUser = ({ id, name, scope, canViewLogs, active, passwordHash, permissions }: User) => ({ id, name, scope, canViewLogs, active, hasPassword: Boolean(passwordHash), permissions: permissions ?? null });
