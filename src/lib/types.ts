export interface Participant {
  id: string;
  name: string;
  color: string;
  /**
   * Present (possibly null) only on participants backed by a real app USER:
   * the crown badge renders it. Entities never set it.
   */
  pro?: "subscribed" | "grandfathered" | null;
}

export interface User extends Participant {
  email: string;
  supabaseAuthId: string | null;
  createdAt: Date;
  /**
   * Why this user personally grants Pro to every group they're in:
   *   'subscribed'    — live Polar subscription (trialing/active/paid-through/grace)
   *   'grandfathered' — founding member: owns a grandfathered registry, Pro forever
   *   null            — not Pro (the crown UI renders nothing)
   * Computed in SQL (USER_PRO_SQL in lib/entitlements.ts) on queries feeding the UI;
   * absent on other queries → rowToUser maps it to null.
   */
  pro: "subscribed" | "grandfathered" | null;
}

export type EntityKind = "person" | "account";

export interface Entity extends Participant {
  /** Optional visual category stored inside `registries.entities_json` (no SQL
   * migration needed; legacy rows omit it). */
  kind?: EntityKind;
}

export interface Transaction {
  id: string;
  registry_id: string;
  description: string;
  amount: number;
  originalAmount: number;
  type: "unico" | "parcialidad" | "recurrente" | "pago" | "ajuste";
  exerciseId: string | null;
  installmentCurrent: number | null;
  installmentTotal: number | null;
  recurringDisabled: boolean;
  recurringGroupId: string;
  notes: string;
  splitJson: TransactionSplit;
  relatedTransactionId: string | null;
  creatorId: string | null;
  userPaid: string;
  createdAt: Date;
}

export interface Exercise {
  id: string;
  registry_id: string;
  startDate: Date;
  endDate: Date;
  transactionCount: number;
  totalAmount: number;
}

export interface DefaultSplitEntry {
  userId: string;
  percentage: number;
}

export interface DefaultSplit {
  splits: DefaultSplitEntry[];
}

export interface Registry {
  id: string;
  name: string;
  isDefault: boolean;
  latestAccessed: Date;
  defaultSplit: DefaultSplit | null;
  defaultSplitMemberCount: number | null;
  lastModified: Date | null;
  /**
   * The book's line for cents that cannot be divided: front first, and
   * whoever took the last leftover cent waits at the back.
   */
  remainderQueue: string[];
}

export interface SplitEntry {
  userId: string;
  percentage: number;
  amount: number;
}

/**
 * How a split was decided. It travels with the split, so a later period of
 * the same expense can be dealt the same way against the book's line.
 */
export type SplitMode = "auto" | "percentage" | "fixed";

export interface TransactionSplit {
  splits: SplitEntry[];
  /**
   * Set by the server on expenses it deals. Absent on rows saved before the
   * line existed, and on splits sent by a client.
   */
  mode?: SplitMode;
}

export interface RegistryMember {
  id: string;
  registryId: string;
  userId: string;
  role: string;
  joinedAt: Date;
}

export interface TransactionPayment {
  id: string;
  pagoId: string;
  expenseId: string;
  amount: number;
  createdAt: Date;
}

/**
 * A transaction plus the resolved `paidByUser` participant — the shape the
 * transactions GET endpoint and the client transaction list both consume.
 * `transactionPayments` links pago→expense records for payment transactions.
 * The single canonical definition (the island-layer duplicate was removed
 * with the Preact signals bus).
 */
export interface EnrichedTransaction extends Transaction {
  paidByUser: Participant | null;
  transactionPayments?: TransactionPayment[];
}

export interface BalanceBreakdownEntry {
  userId: string;
  userName: string;
  userColor: string;
  amount: number;
}

/**
 * A recurring/installment template offered for inclusion when a new period
 * starts. Shared by the dashboard SSR handler, the recurring-spawn island and
 * the transaction list's registry-switch payload.
 */
export interface SpawnCandidate {
  id: string;
  description: string;
  type: "parcialidad" | "recurrente";
  originalAmount: number;
  installmentCurrent: number | null;
  installmentTotal: number | null;
}
