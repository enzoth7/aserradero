import { createContext, useCallback, useContext, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { AsyncButton, FieldError } from "./ui";
import type { Permissions } from "../permissions";

export type SessionPerson = { id: string; name: string; scope: "write" | "read"; canViewLogs: boolean; permissions?: Permissions | null };
type SessionState = { status: "loading" | "open" | "login" | "error"; person: SessionPerson | null };
const SessionContext = createContext<{ person: SessionPerson | null; signOut: () => Promise<void>; refresh: () => Promise<void> }>({ person: null, signOut: async () => undefined, refresh: async () => undefined });

export const useSession = () => useContext(SessionContext);

const SESSION_ENDED = "operaciones:sesion";
const isApi = (input: RequestInfo | URL) => {
  const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
  return url.origin === window.location.origin && url.pathname.startsWith("/api/") && url.pathname !== "/api/session";
};

// Cualquier respuesta 401 de la API devuelve a la pantalla de ingreso.
const originalFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const response = await originalFetch(input, init);
  if (response.status === 401 && isApi(input)) window.dispatchEvent(new Event(SESSION_ENDED));
  return response;
};

function Login({ ended, onEntered }: { ended: boolean; onEntered: (person: SessionPerson) => void }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSaving(true); setError("");
    try {
      const response = await fetch("/api/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: form.get("username"), password: form.get("password") }) });
      const payload = await response.json() as { person?: SessionPerson; error?: string };
      if (!response.ok || !payload.person) throw new Error(payload.error ?? "No se pudo entrar.");
      onEntered(payload.person);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo entrar.");
      setSaving(false);
    }
  };
  return <main className="login-page">
    <form className="login-card" onSubmit={submit}>
      <img src="/operaciones-horizontal.svg" alt="Operaciones" width="190" />
      <h1>Ingresar</h1>
      {ended && <p role="status">Tu sesión terminó. Volvé a ingresar.</p>}
      <label htmlFor="login-user">Usuario</label>
      {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
      <input id="login-user" name="username" required autoFocus autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
      <label htmlFor="login-password">Contraseña</label>
      <input id="login-password" name="password" type="password" required autoComplete="current-password" aria-describedby={error ? "login-error" : undefined} />
      <FieldError id="login-error">{error}</FieldError>
      <AsyncButton type="submit" className="primary-button" loading={saving} loadingLabel="Ingresando…">Ingresar</AsyncButton>
    </form>
  </main>;
}

/** No muestra la aplicación hasta saber quién entra. En modo de datos de ejemplo no se pide usuario. */
export default function SessionGate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionState>({ status: "loading", person: null });
  const [ended, setEnded] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    fetch("/api/session")
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const payload = await response.json() as { required: boolean; person: SessionPerson | null };
        if (current) setSession({ status: !payload.required || payload.person ? "open" : "login", person: payload.person });
      })
      .catch(() => { if (current) setSession({ status: "error", person: null }); });
    return () => { current = false; };
  }, [attempt]);

  useEffect(() => {
    const onEnded = () => { setEnded(true); setSession({ status: "login", person: null }); };
    window.addEventListener(SESSION_ENDED, onEnded);
    return () => window.removeEventListener(SESSION_ENDED, onEnded);
  }, []);

  const signOut = useCallback(async () => {
    const response = await fetch("/api/session", { method: "DELETE" }).catch(() => null);
    if (!response?.ok) return;
    setEnded(false);
    setSession({ status: "login", person: null });
  }, []);
  /** Vuelve a leer quién es, por ejemplo después de cambiar su nombre. */
  const refresh = useCallback(async () => {
    const response = await fetch("/api/session").catch(() => null);
    const payload = response?.ok ? await response.json() as { person: SessionPerson | null } : null;
    if (payload?.person) setSession({ status: "open", person: payload.person });
  }, []);
  const value = useMemo(() => ({ person: session.person, signOut, refresh }), [session.person, signOut, refresh]);

  if (session.status === "loading") return null;
  if (session.status === "error") return <main className="login-page"><div className="login-card" role="alert"><h1>No se pudo conectar</h1><p>Revisá tu conexión y probá de nuevo.</p><button type="button" className="primary-button" onClick={() => setAttempt((current) => current + 1)}>Reintentar</button></div></main>;
  if (session.status === "login") return <Login ended={ended} onEntered={(person) => { setEnded(false); setSession({ status: "open", person }); }} />;
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
