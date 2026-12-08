import { setOrderLineTreatment } from "../../store";

/** Lleva HT de la línea: true (sí), false (no) o null (a definir). */
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const payload = await request.json().catch(() => ({})) as { requiresTreatment?: unknown };
  if (!("requiresTreatment" in payload) || (payload.requiresTreatment !== null && typeof payload.requiresTreatment !== "boolean")) {
    return Response.json({ error: "Indique si la línea lleva HT (sí, no o a definir)." }, { status: 400 });
  }
  try {
    const order = await setOrderLineTreatment((await context.params).id, payload.requiresTreatment as boolean | null);
    return order ? Response.json({ order }) : Response.json({ error: "Línea no encontrada." }, { status: 404 });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : "No se pudo guardar." }, { status: 400 }); }
}
