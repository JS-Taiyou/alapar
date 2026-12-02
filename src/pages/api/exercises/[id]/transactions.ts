import type { APIRoute } from "astro";
import {
  computePersonalTotal,
  getEntities,
  getExerciseByIdForUser,
  getTransactionsByExerciseForUser,
  getUsers,
} from "@/lib/store";
import type { Participant } from "@/lib/types";

export const GET: APIRoute = async (ctx) => {
  const exerciseId = ctx.params.id;
  if (!exerciseId) {
    return Response.json({ error: "Missing exercise id" }, { status: 400 });
  }

  const userId = ctx.locals.user?.id;
  if (!userId) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Membership-scoped lookups in parallel: an exercise outside the user's
  // registries resolves to 404 (no existence leak), and the transaction query
  // is scoped the same way in SQL as defense in depth.
  const [exercise, transactions] = await Promise.all([
    getExerciseByIdForUser(exerciseId, userId),
    getTransactionsByExerciseForUser(exerciseId, userId),
  ]);
  if (!exercise) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }

  let participants: Participant[];
  if (exercise.registry_id === ctx.locals.activeRegistry?.id) {
    participants = ctx.locals.participants;
  } else {
    const [users, entities] = await Promise.all([
      getUsers(exercise.registry_id),
      getEntities(exercise.registry_id, userId),
    ]);
    participants = [
      ...users.map((u) => ({ id: u.id, name: u.name, color: u.color, pro: u.pro })),
      ...entities.map((e) => ({ id: e.id, name: e.name, color: e.color })),
    ];
  }

  const personalTotal = computePersonalTotal(transactions, userId);

  return Response.json(
    { exercise, transactions, participants, personalTotal },
    { headers: { "Cache-Control": "no-store" } },
  );
};
