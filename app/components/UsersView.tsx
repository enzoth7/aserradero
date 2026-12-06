import { KeyRound, Pencil, Plus } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useSession } from "./SessionGate";
import { AsyncButton, ConfirmDialog, FieldError, LoadingState, ModalShell } from "./ui";
import { accessSummary, fullPermissions, levelLabels, permissionAreas, type AreaLevel, type PermissionArea, type Permissions } from "../permissions";

type Account = { id: string; name: string; scope: "write" | "read"; canViewLogs: boolean; active: boolean; hasPassword: boolean; permissions?: Permissions | null };
const MIN_PASSWORD = 8;

async function send(path: string, method: "POST" | "PATCH", body: Record<string, unknown>) {
  const response = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const payload = await response.json().catch(() => ({})) as { user?: Account; error?: string };
  if (!response.ok || !payload.user) throw new Error(payload.error ?? "No se pudo guardar.");
  return payload.user;
}
const patch = (id: string, body: Record<string, unknown>) => send(`/api/users/${encodeURIComponent(id)}`, "PATCH", body);
const message = (caught: unknown) => caught instanceof Error ? caught.message : "No se pudo guardar.";
const accessLabel = (account: Account) => accessSummary(account);

function passwordProblem(password: string, repeated: string) {
  if (password.length < MIN_PASSWORD) return `La contraseña necesita al menos ${MIN_PASSWORD} caracteres.`;
  return password === repeated ? "" : "Las contraseñas no coinciden.";
}

function NewPasswordFields({ prefix }: { prefix: string }) {
  return <>
    <label htmlFor={`${prefix}-new`}>Contraseña nueva<input id={`${prefix}-new`} name="newPassword" type="password" required minLength={MIN_PASSWORD} autoComplete="new-password" /></label>
    <label htmlFor={`${prefix}-repeat`}>Repetir contraseña<input id={`${prefix}-repeat`} name="repeat" type="password" required minLength={MIN_PASSWORD} autoComplete="new-password" /></label>
  </>;
}

/** Nombre y contraseña propios: lo tiene todo usuario. */
function OwnAccount({ account, onSaved }: { account: Account; onSaved: (account: Account) => void }) {
  const { refresh } = useSession();
  const [name, setName] = useState(account.name);
  const [saving, setSaving] = useState<"" | "name" | "password">("");
  const [errors, setErrors] = useState({ name: "", password: "" });
  const [done, setDone] = useState("");

  const run = async (kind: "name" | "password", body: Record<string, unknown>, text: string) => {
    setSaving(kind); setDone(""); setErrors({ name: "", password: "" });
    try {
      const saved = await patch(account.id, body);
      onSaved(saved);
      setName(saved.name);
      setDone(text);
      await refresh();
      return true;
    } catch (caught) { setErrors((current) => ({ ...current, [kind]: message(caught) })); return false; }
    finally { setSaving(""); }
  };
  const saveName = (event: FormEvent) => { event.preventDefault(); void run("name", { name }, "Nombre actualizado."); };
  const savePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const next = String(data.get("newPassword") ?? "");
    const problem = passwordProblem(next, String(data.get("repeat") ?? ""));
    if (problem) { setErrors({ name: "", password: problem }); return; }
    if (await run("password", { currentPassword: data.get("currentPassword"), newPassword: next }, "Contraseña actualizada. Se cerraron tus otras sesiones.")) form.reset();
  };

  return <section className="account-panel" aria-labelledby="own-account-title">
    <header><h2 id="own-account-title">Mi cuenta</h2><small>Usuario para ingresar: <b>{account.id}</b></small></header>
    {done && <p className="account-done" role="status">{done}</p>}
    <div className="account-forms">
      <form onSubmit={saveName}>
        <label htmlFor="own-name">Nombre<input id="own-name" value={name} onChange={(event) => setName(event.target.value)} required maxLength={60} autoComplete="name" /></label>
        <FieldError id="own-name-error">{errors.name}</FieldError>
        <AsyncButton type="submit" className="primary-button" loading={saving === "name"} disabled={name.trim() === account.name}>Guardar nombre</AsyncButton>
      </form>
      <form onSubmit={(event) => void savePassword(event)}>
        <input type="text" name="username" value={account.id} autoComplete="username" readOnly hidden />
        <label htmlFor="own-current">Contraseña actual<input id="own-current" name="currentPassword" type="password" required autoComplete="current-password" /></label>
        <NewPasswordFields prefix="own" />
        <FieldError id="own-password-error">{errors.password}</FieldError>
        <AsyncButton type="submit" className="primary-button" loading={saving === "password"}>Cambiar contraseña</AsyncButton>
      </form>
    </div>
  </section>;
}

type Access = { admin: boolean; levels: Record<PermissionArea, AreaLevel> };
const levelOrder: AreaLevel[] = ["hidden", "view", "edit"];
/** Un usuario nuevo ve todo y no edita nada hasta que se le habilite. */
const initialAccess = (account?: Account): Access => ({
  admin: Boolean(account?.canViewLogs),
  levels: account ? fullPermissions(account) : Object.fromEntries(permissionAreas.map((area) => [area.id, "view"])) as Record<PermissionArea, AreaLevel>,
});
const accessBody = (access: Access) => access.admin ? { canViewLogs: true, permissions: null } : { canViewLogs: false, permissions: access.levels };

/** Qué ve y qué edita en cada área. Un administrador edita todo, ve Logs y maneja usuarios. */
function AccessFields({ access, onChange }: { access: Access; onChange: (access: Access) => void }) {
  const setAll = (level: AreaLevel) => onChange({ ...access, levels: Object.fromEntries(permissionAreas.map((area) => [area.id, level])) as Record<PermissionArea, AreaLevel> });
  return <fieldset className="access-fields">
    <legend>Acceso</legend>
    <div className="access-kind" role="radiogroup" aria-label="Tipo de acceso">
      <button type="button" role="radio" aria-checked={!access.admin} className={!access.admin ? "selected" : ""} onClick={() => onChange({ ...access, admin: false })}><strong>Por área</strong><small>Elegís qué ve y qué edita</small></button>
      <button type="button" role="radio" aria-checked={access.admin} className={access.admin ? "selected" : ""} onClick={() => onChange({ ...access, admin: true })}><strong>Administrador</strong><small>Edita todo, ve Logs y maneja usuarios</small></button>
    </div>
    {!access.admin && <>
      <div className="access-presets"><span>Todas las áreas:</span><button type="button" className="text-button" onClick={() => setAll("view")}>Solo ver</button><button type="button" className="text-button" onClick={() => setAll("edit")}>Editar</button></div>
      <table className="access-matrix" data-column-filters="off">
        <thead><tr><th scope="col">Área</th>{levelOrder.map((level) => <th scope="col" key={level}>{levelLabels[level]}</th>)}</tr></thead>
        <tbody>{permissionAreas.map((area) => <tr key={area.id}>
          <th scope="row"><strong>{area.name}</strong><small>{area.detail}</small></th>
          {levelOrder.map((level) => <td key={level}><label className={`access-option level-${level}`}><input type="radio" name={`access-${area.id}`} value={level} checked={access.levels[area.id] === level} onChange={() => onChange({ ...access, levels: { ...access.levels, [area.id]: level } })} /><span className="sr-only">{area.name}: {levelLabels[level]}</span></label></td>)}
        </tr>)}</tbody>
      </table>
      <p className="access-hint">Oculta: la pestaña no aparece. Ver: la consulta sin modificar. Editar: además carga y cambia datos. Inicio y Calendario los ven todos.</p>
    </>}
  </fieldset>;
}

function AccountModal({ account, own, onClose, onSaved }: { account?: Account; own: boolean; onClose: () => void; onSaved: (account: Account, text: string) => void }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [access, setAccess] = useState(() => initialAccess(account));
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const next = String(data.get("newPassword") ?? "");
    const problem = account ? "" : passwordProblem(next, String(data.get("repeat") ?? ""));
    if (problem) { setError(problem); return; }
    setSaving(true); setError("");
    try {
      const body = { name: data.get("name"), ...(own ? {} : accessBody(access)) };
      const saved = account ? await patch(account.id, body) : await send("/api/users", "POST", { ...body, newPassword: next });
      onSaved(saved, account ? "Usuario actualizado." : `Usuario creado. Ingresa como «${saved.id}».`);
    } catch (caught) { setError(message(caught)); setSaving(false); }
  };
  return <ModalShell title={account ? "Editar usuario" : "Nuevo usuario"} description={account ? `Ingresa como «${account.id}»` : undefined} className="account-modal" onClose={onClose} dirty={dirty && !saving}>
    <form className="account-form" onSubmit={(event) => void submit(event)} onChange={() => setDirty(true)}>
      <label htmlFor="user-name">Nombre<input id="user-name" name="name" defaultValue={account?.name} required maxLength={60} autoComplete="off" /></label>
      {!own && <AccessFields access={access} onChange={(next) => { setAccess(next); setDirty(true); }} />}
      {!account && <NewPasswordFields prefix="user" />}
      <FieldError id="user-error">{error}</FieldError>
      <div className="modal-actions"><button type="button" className="secondary-button" onClick={onClose}>Cancelar</button><AsyncButton type="submit" className="primary-button" loading={saving}>{account ? "Guardar cambios" : "Crear usuario"}</AsyncButton></div>
    </form>
  </ModalShell>;
}

function PasswordModal({ account, onClose, onSaved }: { account: Account; onClose: () => void; onSaved: (account: Account, text: string) => void }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const next = String(data.get("newPassword") ?? "");
    const problem = passwordProblem(next, String(data.get("repeat") ?? ""));
    if (problem) { setError(problem); return; }
    setSaving(true); setError("");
    try { onSaved(await patch(account.id, { newPassword: next }), `Contraseña de ${account.name} actualizada.`); }
    catch (caught) { setError(message(caught)); setSaving(false); }
  };
  return <ModalShell title="Cambiar contraseña" description={`${account.name} va a tener que volver a ingresar.`} className="account-modal" onClose={onClose}>
    <form className="account-form" onSubmit={(event) => void submit(event)}>
      <NewPasswordFields prefix="reset" />
      <FieldError id="reset-error">{error}</FieldError>
      <div className="modal-actions"><button type="button" className="secondary-button" onClick={onClose}>Cancelar</button><AsyncButton type="submit" className="primary-button" loading={saving}>Cambiar contraseña</AsyncButton></div>
    </form>
  </ModalShell>;
}

type Dialog = { kind: "edit" | "password" | "toggle"; account: Account } | { kind: "new" } | null;

export default function UsersView() {
  const { person } = useSession();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState(false);
  const [toggleError, setToggleError] = useState("");
  const [done, setDone] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/users", { signal: controller.signal })
      .then(async (response) => {
        const payload = await response.json() as { users?: Account[]; error?: string };
        if (!response.ok || !payload.users) throw new Error(payload.error ?? "No se pudieron cargar los usuarios.");
        setAccounts(payload.users); setStatus("ready");
      })
      .catch((caught: unknown) => { if (!controller.signal.aborted) { setError(caught instanceof Error ? caught.message : "No se pudieron cargar los usuarios."); setStatus("error"); } });
    return () => controller.abort();
  }, []);

  const store = (saved: Account) => setAccounts((current) => [...current.filter((item) => item.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name, "es")));
  const saved = (account: Account, text: string) => { store(account); setDone(text); setDialog(null); };
  const toggle = async (account: Account) => {
    setBusy(true); setToggleError("");
    try { saved(await patch(account.id, { active: !account.active }), account.active ? `${account.name} quedó deshabilitado.` : `${account.name} quedó habilitado.`); }
    catch (caught) { setToggleError(message(caught)); }
    finally { setBusy(false); }
  };

  if (status === "loading") return <LoadingState label="Cargando usuarios…" />;
  if (status === "error") return <p className="form-error" role="alert">{error}</p>;
  const own = accounts.find((account) => account.id === person?.id);
  return <div className="users-page">
    {own && <OwnAccount key={own.id} account={own} onSaved={store} />}
    {person?.canViewLogs && <section className="module-surface" aria-labelledby="users-title">
      <div className="module-toolbar"><div><h2 id="users-title">Usuarios</h2><small>{accounts.filter((account) => account.active).length} habilitados de {accounts.length}</small></div>
        <button type="button" className="primary-button" onClick={() => { setDone(""); setDialog({ kind: "new" }); }}><Plus size={17} aria-hidden="true" />Nuevo usuario</button></div>
      {done && <p className="account-done" role="status">{done}</p>}
      <table className="users-table" data-column-filters="off">
        <thead><tr><th scope="col">Nombre</th><th scope="col">Ingresa como</th><th scope="col">Acceso</th><th scope="col">Estado</th><th scope="col">Acciones</th></tr></thead>
        <tbody>{accounts.map((account) => <tr key={account.id}>
          <td data-label="Nombre"><strong>{account.name}{account.id === own?.id ? " (vos)" : ""}</strong></td>
          <td data-label="Ingresa como">{account.id}</td>
          <td data-label="Acceso">{accessLabel(account)}</td>
          <td data-label="Estado"><div><span className={`status-badge ${account.active ? "active" : "inactive"}`}>{account.active ? "Habilitado" : "Deshabilitado"}</span>{!account.hasPassword && <small className="users-note">Sin contraseña</small>}</div></td>
          <td data-label="Acciones"><div className="users-actions">
            <button type="button" className="secondary-button" onClick={() => { setDone(""); setDialog({ kind: "edit", account }); }} aria-label={`Editar ${account.name}`}><Pencil size={16} aria-hidden="true" />Editar</button>
            {account.id !== own?.id && <>
              <button type="button" className="secondary-button" onClick={() => { setDone(""); setDialog({ kind: "password", account }); }} aria-label={`Cambiar contraseña de ${account.name}`}><KeyRound size={16} aria-hidden="true" />Contraseña</button>
              <button type="button" className="secondary-button" onClick={() => { setDone(""); setToggleError(""); setDialog({ kind: "toggle", account }); }} aria-label={`${account.active ? "Deshabilitar" : "Habilitar"} ${account.name}`}>{account.active ? "Deshabilitar" : "Habilitar"}</button>
            </>}
          </div></td>
        </tr>)}</tbody>
      </table>
    </section>}
    {dialog?.kind === "new" && <AccountModal own={false} onClose={() => setDialog(null)} onSaved={saved} />}
    {dialog?.kind === "edit" && <AccountModal account={dialog.account} own={dialog.account.id === own?.id} onClose={() => setDialog(null)} onSaved={saved} />}
    {dialog?.kind === "password" && <PasswordModal account={dialog.account} onClose={() => setDialog(null)} onSaved={saved} />}
    {dialog?.kind === "toggle" && <ConfirmDialog title={dialog.account.active ? `¿Deshabilitar a ${dialog.account.name}?` : `¿Habilitar a ${dialog.account.name}?`} description={dialog.account.active ? "Se cierra su sesión y su conexión de Claude, y no va a poder ingresar. Lo que hizo sigue en Logs." : "Va a poder volver a ingresar con su contraseña."} confirmLabel={dialog.account.active ? "Deshabilitar" : "Habilitar"} destructive={dialog.account.active} busy={busy} error={toggleError} onCancel={() => setDialog(null)} onConfirm={() => void toggle(dialog.account)} />}
  </div>;
}
