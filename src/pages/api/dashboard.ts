import type { APIRoute } from "astro";
import {
  calculateBalance,
  calculatePairwiseBreakdown,
  getActiveTransactions,
  getBalanceFromDeltas,
  getEntities,
  getSpawnCandidates,
  getTransactionPaymentsForRegistry,
  getUsers,
} from "@/lib/store";
import { getCachedSpawnCandidates, getCachedTransactions, getStamp } from "@/lib/server-cache";
import { generateETag } from "@/lib/etag";

export const GET: APIRoute = async (ctx) => {
  const userId = ctx.locals.user?.id;
  // What a signed-out visitor or a user without a book gets: nothing to show,
  // and a line nobody has taken a turn from.
  const empty = {
    transactions: [],
    transactionPayments: [],
    users: [],
    balance: 0,
    balanceEntries: [],
    spawnCandidates: [],
    defaultSplit: null,
    entityIds: [],
    entities: [],
    currentUserId: null,
    lastModified: null,
    remainderQueue: [],
  };

  if (!userId) {
    return Response.json(empty, { status: 200 });
  }

  const requestedId = ctx.url.searchParams.get("registryId");
  const registryId =
    requestedId && ctx.locals.registries.some((r) => r.id === requestedId)
      ? requestedId
      : ctx.locals.activeRegistry?.id;

  if (!registryId) {
    return Response.json(empty, { status: 200 });
  }

  const isActiveRegistry = registryId === ctx.locals.activeRegistry?.id;
  const targetRegistry = ctx.locals.registries.find((r) => r.id === registryId);

  // Middleware already loaded every registry row for this user — reuse its
  // last_modified stamp instead of issuing another SELECT last_modified.
  const stamp = targetRegistry
    ? (targetRegistry.lastModified?.toISOString() ?? null)
    : await getStamp(registryId);

  // Fan out every independent read in one parallel hop instead of running them
  // sequentially. Balance still falls back to in-memory calculation if the
  // deltas table doesn't exist yet (pre-migration).
  const [{ transactions }, transactionPayments, deltaBalance, candidates, otherParticipants] =
    await Promise.all([
      getCachedTransactions(registryId, () => getActiveTransactions(registryId), stamp),
      getTransactionPaymentsForRegistry(registryId),
      getBalanceFromDeltas(userId, registryId).catch(() => null),
      getCachedSpawnCandidates(registryId, () => getSpawnCandidates(registryId), stamp),
      isActiveRegistry
        ? Promise.resolve(null)
        : Promise.all([getUsers(registryId), getEntities(registryId, userId)]),
    ]);

  const balance =
    deltaBalance !== null ? deltaBalance : await calculateBalance(userId, registryId, transactions);

  let participants: { id: string; name: string; color: string }[];
  let entities: { id: string; name: string; color: string; kind?: "person" | "account" }[];
  let defaultSplit: unknown;

  if (isActiveRegistry || !otherParticipants) {
    participants = ctx.locals.participants;
    entities = ctx.locals.entities;
    defaultSplit = ctx.locals.activeRegistry?.defaultSplit ?? null;
  } else {
    const [users, ents] = otherParticipants;
    participants = [
      ...users.map((u) => ({ id: u.id, name: u.name, color: u.color })),
      ...ents.map((e) => ({ id: e.id, name: e.name, color: e.color })),
    ];
    entities = ents;
    defaultSplit = targetRegistry?.defaultSplit ?? null;
  }

  const participantMap = new Map(participants.map((p) => [p.id, p]));
  const enriched = transactions.map((tx) => ({
    ...tx,
    paidByUser: participantMap.get(tx.userPaid) ?? null,
  }));

  const spawnCandidates = candidates.map((c) => ({
    id: c.id,
    description: c.description,
    type: c.type as "parcialidad" | "recurrente",
    originalAmount: c.originalAmount,
    installmentCurrent: c.installmentCurrent,
    installmentTotal: c.installmentTotal,
  }));

  const balanceBreakdown = calculatePairwiseBreakdown(transactions, userId, participants);

  const entityIds = entities.map((e) => e.id);

  const data = {
    transactions: enriched,
    transactionPayments,
    users: participants,
    balance,
    balanceEntries: balanceBreakdown,
    spawnCandidates,
    defaultSplit,
    entityIds,
    entities: isActiveRegistry
      ? ctx.locals.entities
      : entities.map((e) => ({
          id: e.id,
          name: e.name,
          color: e.color,
          ...(e.kind ? { kind: e.kind } : {}),
        })),
    currentUserId: userId,
    lastModified:
      ctx.locals.registries.find((r) => r.id === registryId)?.lastModified?.toISOString() ?? null,
    // The book's line for leftover cents, so the form can predict the cent it
    // will be dealt the same way the server deals it.
    remainderQueue: ctx.locals.registries.find((r) => r.id === registryId)?.remainderQueue ?? [],
  };

  const etag = generateETag(data);

  const ifNoneMatch = ctx.request.headers.get("If-None-Match");
  if (ifNoneMatch === etag) {
    return new Response(null, { status: 304, headers: { ETag: etag } });
  }

  return Response.json(data, {
    headers: { ETag: etag, "Cache-Control": "no-cache" },
  });
};
