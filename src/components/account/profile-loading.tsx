import { ACCOUNT_COPY } from "./account-copy";

/** The static fallback of the profile's lazy chunk, and the busy line while it asks the session. */
export function ProfileLoading() {
  return (
    <div className="acct-msg" aria-busy="true">
      <p>{ACCOUNT_COPY.loading}</p>
    </div>
  );
}
