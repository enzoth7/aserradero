import { Search, ScrollText } from "lucide-react";
import { useEffect, useState } from "react";
import type { AuditEntry } from "../auth/audit";
import { AsyncButton, EmptyState, LoadingState } from "./ui";

type Page = { entries: AuditEntry[]; more: boolean; users: Array<{ id: string; name: string }>; error?: string };
type Filters = { usuario: string; tipo: string; desde: string; hasta: string; buscar: string };
const noFilters: Filters = { usuario: "", tipo: "", desde: "", hasta: "", buscar: "" };
const when = new Intl.DateTimeFormat("es-UY", { timeZone: "America/Montevideo", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const kinds: Record<AuditEntry["kind"], string> = { login: "Ingreso", logout: "Salida", login_failed: "Rechazado", change: "Cambio" };
const origins: Record<AuditEntry["via"], string> = { web: "Web", mcp: "Claude", sistema: "Base" };

async function fetchPage(filters: Filters, before: number | undefined, signal?: AbortSignal) {
  const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value.trim()));
  if (before) query.set("antes", String(before));
  const response = await fetch(`/api/logs?${query}`, { signal });
  const payload = await response.json() as Page;
  if (!response.ok) throw new Error(payload.error ?? "No se pudieron cargar los registros.");
  return payload;
}

function Entry({ entry }: { entry: AuditEntry }) {
  const hasRequest = entry.kind === "change" && entry.request && Object.keys(entry.request as object).length > 0;
  return <tr>
    <td data-label="Fecha y hora"><time dateTime={entry.at}>{when.format(new Date(entry.at))}</time></td>
    <td data-label="Usuario"><strong>{entry.userName}</strong></td>
    <td data-label="Tipo"><span className={`log-kind ${entry.kind}`}>{kinds[entry.kind]}</span></td>
    <td data-label="Qué hizo"><div className="log-detail">
      <strong>{entry.summary}</strong>
      {entry.entityLabel && <small>{entry.entityLabel}</small>}
      {entry.changes.length > 0 && <ul>{entry.changes.map((change, index) => <li key={`${change.label}-${index}`}>{change.label}: {change.before !== undefined && <><del>{change.before}</del> por </>}<b>{change.after}</b></li>)}</ul>}
      {hasRequest ? <details><summary>Datos enviados</summary><pre>{JSON.stringify(entry.request, null, 2)}</pre></details> : null}
    </div></td>
    <td data-label="Origen">{origins[entry.via]}</td>
  </tr>;
}

export default function LogsView() {
  const [filters, setFilters] = useState<Filters>(noFilters);
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [users, setUsers] = useState<Page["users"]>([]);
  const [more, setMore] = useState(false);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    // Espera a que se termine de escribir antes de consultar.
    const timer = window.setTimeout(() => {
      fetchPage(filters, undefined, controller.signal)
        .then((page) => { setEntries(page.entries); setMore(page.more); setUsers(page.users); setStatus("ready"); setError(""); })
        .catch((caught: unknown) => { if (!controller.signal.aborted) { setError(caught instanceof Error ? caught.message : "No se pudieron cargar los registros."); setStatus("error"); } });
    }, filters.buscar ? 300 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [filters, revision]);

  const change = (key: keyof Filters, value: string) => setFilters((current) => ({ ...current, [key]: value }));
  const filtered = Object.values(filters).some(Boolean);
  const loadMore = async () => {
    setLoadingMore(true);
    try {
      const page = await fetchPage(filters, entries[entries.length - 1]?.id);
      setEntries((current) => [...current, ...page.entries]);
      setMore(page.more);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "No se pudieron cargar más registros."); }
    finally { setLoadingMore(false); }
  };

  return <section className="module-surface logs-surface" aria-labelledby="logs-title">
    <div className="module-toolbar logs-toolbar">
      <div><h2 id="logs-title">Logs</h2><small>Ingresos y cambios de cada usuario</small></div>
      <button type="button" className="secondary-button" onClick={() => setRevision((current) => current + 1)}>Actualizar</button>
    </div>
    <div className="logs-filters" role="search" aria-label="Filtrar registros">
      <label>Usuario<select value={filters.usuario} onChange={(event) => change("usuario", event.target.value)}><option value="">Todos</option>{users.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}</select></label>
      <label>Tipo<select value={filters.tipo} onChange={(event) => change("tipo", event.target.value)}><option value="">Todos</option><option value="cambios">Cambios</option><option value="ingresos">Ingresos y salidas</option><option value="rechazados">Ingresos rechazados</option></select></label>
      <label>Desde<input type="date" value={filters.desde} max={filters.hasta || undefined} onChange={(event) => change("desde", event.target.value)} /></label>
      <label>Hasta<input type="date" value={filters.hasta} min={filters.desde || undefined} onChange={(event) => change("hasta", event.target.value)} /></label>
      <label className="logs-search">Buscar<span className="search-field"><Search size={17} aria-hidden="true" /><input type="search" value={filters.buscar} onChange={(event) => change("buscar", event.target.value)} placeholder="Acción, cliente o producto" /></span></label>
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
    {status === "loading" ? <LoadingState label="Cargando registros…" /> : entries.length ? <>
      <table className="logs-table" data-column-filters="off">
        <thead><tr><th scope="col">Fecha y hora</th><th scope="col">Usuario</th><th scope="col">Tipo</th><th scope="col">Qué hizo</th><th scope="col">Origen</th></tr></thead>
        <tbody>{entries.map((entry) => <Entry key={entry.id} entry={entry} />)}</tbody>
      </table>
      {more && <div className="logs-more"><AsyncButton type="button" className="secondary-button" loading={loadingMore} loadingLabel="Cargando…" onClick={() => void loadMore()}>Ver más</AsyncButton></div>}
    </> : status === "ready" && <EmptyState icon={ScrollText} title={filtered ? "No hay registros para ese filtro" : "Todavía no hay registros"} action={filtered ? <button type="button" onClick={() => setFilters(noFilters)}>Limpiar filtros</button> : undefined} />}
  </section>;
}
