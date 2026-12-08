/**
 * Server-enforced document state machines (allowed-transitions tables + one guard).
 * Phase 2 wires Lead; Quotation / SalesOrder / Return tables are here for Phase 3-4 and use the
 * same guard. A transition is rejected (409) unless `to` is in ALLOWED[entity][from]; moving to a
 * reason-required state without a reason is rejected (400). Mirrors the gatePass gpApprovePass guard
 * (load current -> check -> AppError -> update), generalized to a table.
 */
import { AppError } from "../../../core/errors/app.error";

export type SmEntity = "lead" | "quotation" | "order" | "return";

const LEAD: Record<string, string[]> = {
  DRAFT: ["NEW"],
  NEW: ["CONTACTED", "LOST", "ON_HOLD"],
  CONTACTED: ["QUALIFIED", "LOST", "ON_HOLD"],
  QUALIFIED: ["QUOTATION", "LOST", "ON_HOLD"],
  // QUOTATION is deliberately NOT a one-way gate: a lead can move back to CONTACTED / QUALIFIED (or on
  // to NEGOTIATION) freely. Moving to QUOTATION never requires a quotation (that check was removed in
  // lead.service.logActivity); creating one stays optional and possible from the lead page any time
  // before WON/LOST. The UI warns (but does not block) a back-move when a SENT/ACCEPTED quotation exists.
  QUOTATION: ["CONTACTED", "QUALIFIED", "NEGOTIATION", "WON", "LOST", "ON_HOLD"],
  NEGOTIATION: ["QUALIFIED", "QUOTATION", "WON", "LOST", "ON_HOLD"],
  ON_HOLD: ["CONTACTED", "QUALIFIED", "LOST"],
  WON: [],   // terminal
  LOST: [],  // terminal
};

const QUOTATION: Record<string, string[]> = {
  DRAFT: ["SENT"], SENT: ["ACCEPTED", "REJECTED", "EXPIRED"], ACCEPTED: [], REJECTED: [], EXPIRED: ["SENT"],
};
const ORDER: Record<string, string[]> = {
  DRAFT: ["CONFIRMED", "CANCELLED"], CONFIRMED: ["PACKED", "CANCELLED"], PACKED: ["DISPATCHED", "CANCELLED"],
  DISPATCHED: ["DELIVERED", "RETURNED"], DELIVERED: ["RETURNED"], RETURNED: [], CANCELLED: [],
};
const RETURN: Record<string, string[]> = {
  REPORTED: ["RECEIVED_BACK"], RECEIVED_BACK: ["RESTOCKED", "DAMAGED"], RESTOCKED: [], DAMAGED: [],
};

const TABLES: Record<SmEntity, Record<string, string[]>> = { lead: LEAD, quotation: QUOTATION, order: ORDER, return: RETURN };
const REASON_REQUIRED: Record<SmEntity, string[]> = {
  lead: ["LOST", "ON_HOLD"],
  quotation: ["REJECTED"],
  order: ["CANCELLED", "RETURNED"],
  return: ["DAMAGED"],
};

/** Allowed next states from `from` for an entity (for UIs). */
export function allowedNext(entity: SmEntity, from: string): string[] {
  return TABLES[entity]?.[from] ?? [];
}

// ---- Lead forward ladder (Part B: activity-driven stage moves are forward-only) ----
// The linear "progress" stages. LOST / ON_HOLD / DRAFT are off-ladder (index -1) and handled
// explicitly (reason required). A stage move is "forward" iff its ladder index is strictly higher.
export const LEAD_LADDER = ["NEW", "CONTACTED", "QUALIFIED", "QUOTATION", "NEGOTIATION", "WON"];
export function leadLadderIndex(stage: string): number { return LEAD_LADDER.indexOf(stage); }
/** True if moving from->to is a forward ladder move (never equal, never backward, both on-ladder). */
export function isLeadForward(from: string, to: string): boolean {
  const a = leadLadderIndex(from), b = leadLadderIndex(to);
  return a >= 0 && b >= 0 && b > a;
}
/** Stages from which a lead is "closed" and must not auto-advance. */
export const LEAD_TERMINAL = new Set(["WON", "LOST"]);

/** Throw unless from->to is a legal transition; enforce reason-required states. */
export function assertTransition(entity: SmEntity, from: string, to: string, reason?: string | null): void {
  const table = TABLES[entity];
  if (!table) throw new AppError(400, `no state machine for ${entity}`);
  if (!(from in table)) throw new AppError(409, `unknown current state ${from}`);
  if (from === to) throw new AppError(409, `already in state ${to}`);
  if (!table[from].includes(to)) throw new AppError(409, `Invalid transition ${from} -> ${to}`);
  if (REASON_REQUIRED[entity].includes(to) && !(reason && String(reason).trim())) {
    throw new AppError(400, `a reason is required to move to ${to}`);
  }
}
