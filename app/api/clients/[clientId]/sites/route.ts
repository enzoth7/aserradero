import { getClientSites, saveClientSite } from "../../../store";

export async function GET(_request: Request, { params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  try { return Response.json({ sites: await getClientSites(clientId) }); }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : "No se pudieron cargar las plantas." }, { status: 500 }); }
}

export async function POST(request: Request, { params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  try {
    const body = await request.json() as Record<string, unknown>;
    const site = await saveClientSite({ clientId, name: typeof body.name === "string" ? body.name : "", address: typeof body.address === "string" ? body.address : "", department: typeof body.department === "string" ? body.department : undefined });
    return Response.json({ site }, { status: 201 });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "No se pudo agregar la planta." }, { status: 400 });
  }
}
