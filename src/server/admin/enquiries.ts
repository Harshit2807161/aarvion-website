/**
 * The staff Enquiries list (B1 part 2): bulk-order enquiries, newest first, 50 a page, and Mark
 * handled. Every read writes an `enquiry.list` audit row (ids and counts only) before it answers;
 * Mark handled is a conditional write on the `rev` the screen saw, with its `enquiry.handled` row in
 * the same transaction. A row carries the buyer's details (staff need them to reply); nothing here
 * logs. No function reads a clock.
 */
import { ObjectId, type Filter } from "mongodb";
import { z } from "zod";
import { appendAudit } from "../audit.ts";
import { getDb } from "../db/client.ts";
import { withTransaction } from "../db/transaction.ts";
import { ENQUIRIES_COLLECTION, emailState, type EnquiryDoc } from "../enquiries/enquiries.ts";
import { USERS_COLLECTION, type UserDoc } from "../auth/users.ts";
import { STAFF_NAME_FALLBACK, type StaffContext } from "./guard.ts";

export const ENQUIRY_PAGE = 50;
const OBJECT_ID = /^[0-9a-f]{24}$/;

export const StaffEnquiryFilter = z.strictObject({
  status: z.enum(["new", "handled"]).default("new"),
  after: z.string().regex(OBJECT_ID).optional(),
});
export type StaffEnquiryFilter = z.infer<typeof StaffEnquiryFilter>;

export const MarkHandledBody = z.strictObject({ expectedRev: z.int().min(0) });

export type StaffEnquiryRow = {
  id: string;
  rev: number;
  status: EnquiryDoc["status"];
  name: string;
  /** `+91` and ten digits, or null once a privacy erase removed it. */
  phone: string | null;
  email: string | null;
  request: string;
  productSlug: string | null;
  /** The inbox email: `queued`, `sent`, `failed` (dead or stale) or `not_sent` (over the cap, no inbox). */
  emailState: ReturnType<typeof emailState>;
  createdAt: string;
  handledAt: string | null;
  handledBy: string | null;
};

const enquiries = async () => (await getDb()).collection<EnquiryDoc>(ENQUIRIES_COLLECTION);

/** Display names of the staff who handled these enquiries, read from `users` (never copied). */
async function handlerNames(docs: EnquiryDoc[]): Promise<Map<string, string>> {
  const ids = [...new Set(docs.flatMap((d) => (d.handledBy ? [d.handledBy.toHexString()] : [])))];
  if (ids.length === 0) return new Map();
  const users = await (
    await getDb()
  )
    .collection<UserDoc>(USERS_COLLECTION)
    .find(
      { _id: { $in: ids.map((id) => new ObjectId(id)) } },
      { projection: { name: 1, "staff.displayName": 1 } },
    )
    .toArray();
  return new Map(
    users.map((u) => [u._id.toHexString(), u.staff?.displayName ?? u.name ?? STAFF_NAME_FALLBACK]),
  );
}

function toRow(e: EnquiryDoc, names: Map<string, string>): StaffEnquiryRow {
  return {
    id: e._id.toHexString(),
    rev: e.rev ?? 0,
    status: e.status,
    name: e.name,
    phone: e.phone,
    email: e.email,
    request: e.request,
    productSlug: e.productSlug ?? null,
    emailState: emailState(e),
    createdAt: e.createdAt.toISOString(),
    handledAt: e.handledAt?.toISOString() ?? null,
    handledBy: e.handledBy ? (names.get(e.handledBy.toHexString()) ?? STAFF_NAME_FALLBACK) : null,
  };
}

/** One page of one status, newest first (`status_id`), and the audit row for the read. */
export async function listEnquiriesForStaff(
  f: StaffEnquiryFilter,
  staff: StaffContext,
  now: Date,
): Promise<{ rows: StaffEnquiryRow[]; next: string | null }> {
  const filter: Filter<EnquiryDoc> = { status: f.status };
  if (f.after) filter._id = { $lt: new ObjectId(f.after) };
  const docs = await (
    await enquiries()
  )
    .find(filter)
    .sort({ _id: -1 })
    .limit(ENQUIRY_PAGE + 1)
    .toArray();
  const page = docs.slice(0, ENQUIRY_PAGE);
  await appendAudit({
    at: now,
    action: "enquiry.list",
    actor: staff.actor,
    // Which enquiries were shown (ids only), so "who saw this buyer's details" has an answer.
    meta: {
      status: f.status,
      count: page.length,
      after: f.after ?? null,
      ids: page.map((d) => d._id.toHexString()).join(","),
    },
  });
  const names = await handlerNames(page);
  return {
    rows: page.map((d) => toRow(d, names)),
    next: docs.length > ENQUIRY_PAGE ? page[page.length - 1]!._id.toHexString() : null,
  };
}

/**
 * Marks enquiry `id` handled, as the screen last saw it (`expectedRev`; an enquiry stored before
 * `rev` existed reads 0). `stale` with the fresh row when it moved (or is already handled),
 * `not_found` when there is no such enquiry.
 */
export async function markEnquiryHandled(i: {
  id: ObjectId;
  expectedRev: number;
  staff: StaffContext;
  now: Date;
}): Promise<
  | { ok: true; enquiry: StaffEnquiryRow }
  | { ok: false; error: "not_found" | "stale"; enquiry?: StaffEnquiryRow }
> {
  const col = await enquiries();
  const rev = i.expectedRev === 0 ? { $in: [0, null] } : i.expectedRev;
  const done = await withTransaction(async (session) => {
    const doc = await col.findOneAndUpdate(
      { _id: i.id, status: "new", rev } as Filter<EnquiryDoc>,
      {
        $set: {
          status: "handled",
          rev: i.expectedRev + 1,
          handledAt: i.now,
          handledBy: i.staff.user._id,
        },
      },
      { session, returnDocument: "after" },
    );
    if (!doc) return null;
    await appendAudit(
      {
        at: i.now,
        action: "enquiry.handled",
        actor: i.staff.actor,
        target: { type: "enquiry", id: i.id.toHexString() },
      },
      { session },
    );
    return doc;
  });
  if (done) return { ok: true, enquiry: toRow(done, await handlerNames([done])) };
  const fresh = await col.findOne({ _id: i.id });
  return fresh
    ? { ok: false, error: "stale", enquiry: toRow(fresh, await handlerNames([fresh])) }
    : { ok: false, error: "not_found" };
}
