import { appendAudit } from "../audit.ts";
import type { AuthContext } from "../auth/guards.ts";
import { revokeOtherSessions } from "../auth/sessions.ts";
import { findUserById, unlinkGoogleSub } from "../auth/users.ts";
import { withTransaction } from "../db/transaction.ts";
import { HttpError } from "../http.ts";
import { refuseStaff } from "./channels.ts";

/**
 * Unties Google from the caller's account. As with any change of a way in, the account's other
 * sessions end in the same transaction (one may have been opened with that Google account) and the
 * audit row commits with it. Not connected is already done. 409 `email_required` without a
 * verified email, so nobody is locked out.
 */
export async function disconnectGoogle(auth: AuthContext, now: Date): Promise<void> {
  refuseStaff(auth);
  const { user, session } = auth;
  await withTransaction(async (tx) => {
    if (!(await unlinkGoogleSub(user._id, now, tx))) {
      const current = await findUserById(user._id, { session: tx });
      if (!current) throw new HttpError(401, "unauthenticated");
      if (current.googleSub === undefined) return;
      throw new HttpError(409, "email_required");
    }
    await revokeOtherSessions(user._id, session._id, tx);
    await appendAudit(
      {
        at: now,
        action: "account.channel_change",
        actor: { type: "user", userId: user._id, role: user.role },
        target: { type: "user", id: user._id.toHexString() },
        meta: { channel: "google", connected: false },
      },
      { session: tx },
    );
  });
}
