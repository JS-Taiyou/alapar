import { afterResponse } from "@/lib/background";
import { bumpRegistryVersion } from "@/lib/registry-version";
import type { APIRoute } from "astro";
import { deleteEntity, normalizeEntityKind, updateEntity } from "@/lib/store";
import { invalidateRegistry } from "@/lib/server-cache";

function resolveMemberRegistryId(
  requestedId: string | null | undefined,
  locals: App.Locals,
): { registryId: string } | { status: 400 | 403; error: string } {
  const targetId = requestedId || locals.activeRegistry?.id;
  if (!targetId) {
    return { status: 400, error: "Sin registro activo" };
  }
  const isActive = targetId === locals.activeRegistry?.id;
  const isListed = locals.registries.some((r) => r.id === targetId);
  if (!isActive && !isListed) {
    return { status: 403, error: "No eres miembro" };
  }
  return { registryId: targetId };
}

export const PUT: APIRoute = async (ctx) => {
  const userId = ctx.locals.user?.id;
  if (!userId) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const id = ctx.params.id!;
  const body = await ctx.request.json();
  const { name, color, kind, registryId: requestedRegistryId } = body;

  if (!name || !name.trim()) {
    return Response.json({ error: "Nombre requerido" }, { status: 400 });
  }

  const resolved = resolveMemberRegistryId(
    typeof requestedRegistryId === "string" ? requestedRegistryId : undefined,
    ctx.locals,
  );
  if ("error" in resolved) {
    return Response.json({ error: resolved.error }, { status: resolved.status });
  }
  const { registryId } = resolved;

  const updated = await updateEntity(
    registryId,
    id,
    name.trim(),
    color,
    userId,
    normalizeEntityKind(kind),
  );
  if (!updated) {
    return Response.json({ error: "Entidad no encontrada" }, { status: 404 });
  }

  invalidateRegistry(registryId);
  afterResponse(ctx, bumpRegistryVersion(registryId));

  const { entity, lastModified } = updated;
  return Response.json({
    id: entity.id,
    name: entity.name,
    color: entity.color,
    ...(entity.kind ? { kind: entity.kind } : {}),
    lastModified,
  });
};

export const DELETE: APIRoute = async (ctx) => {
  const userId = ctx.locals.user?.id;
  if (!userId) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const id = ctx.params.id!;
  const resolved = resolveMemberRegistryId(ctx.url.searchParams.get("registryId"), ctx.locals);
  if ("error" in resolved) {
    return Response.json({ error: resolved.error }, { status: resolved.status });
  }
  const { registryId } = resolved;

  const { deleted, lastModified } = await deleteEntity(registryId, id, userId);
  if (!deleted) {
    return Response.json(
      {
        error: "No se puede eliminar: tiene transacciones activas",
      },
      { status: 409 },
    );
  }

  invalidateRegistry(registryId);
  afterResponse(ctx, bumpRegistryVersion(registryId));

  const headers = new Headers();
  if (lastModified) headers.set("X-Registry-Stamp", lastModified);
  return new Response(null, { status: 204, headers });
};
