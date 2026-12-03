import { deactivateClientSite, getClientSite, saveClientSite } from "../../store";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const current = await getClientSite(id);
    if (!current) return Response.json({ error: "Planta no encontrada." }, { status: 404 });
    const body = await request.json() as Record<string, unknown>;
    const site = await saveClientSite({ id, clientId: current.clientId, name: typeof body.name === "string" ? body.name : current.name, address: typeof body.address === "string" ? body.address : current.address, department: typeof body.department === "string" ? body.department : current.department });
    return Response.json({ site });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "No se pudo guardar la planta." }, { status: 400 });
  }
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    return await deactivateClientSite(id) ? Response.json({ ok: true }) : Response.json({ error: "Planta no encontrada." }, { status: 404 });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "No se pudo quitar la planta." }, { status: 400 });
  }
}
