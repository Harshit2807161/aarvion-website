import { GET as CALLBACK } from "@/app/api/auth/google/callback/route";
import { POST as FINISH } from "@/app/api/auth/google/finish/route";
import { GET as PENDING } from "@/app/api/auth/google/pending/route";
import { GET as START } from "@/app/api/auth/google/start/route";
import { fakeGoogleCode, type FakeGooglePerson } from "@/server/providers/fake-google";
import { TEST_ORIGIN } from "./http";

/** A browser for the Google flow: it keeps the cookies each answer sets, as a real one would. */
export function googleBrowser(ip = "203.0.113.20") {
  const jar = new Map<string, string>();
  const take = (res: Response) => {
    for (const line of res.headers.getSetCookie()) {
      const [pair = "", ...attrs] = line.split("; ");
      const eq = pair.indexOf("=");
      if (attrs.includes("Max-Age=0")) jar.delete(pair.slice(0, eq));
      else jar.set(pair.slice(0, eq), pair.slice(eq + 1));
    }
    return res;
  };
  const headers = (): Record<string, string> => ({
    "x-real-ip": ip,
    ...(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
  });
  const get = (path: string) => new Request(new URL(path, TEST_ORIGIN), { headers: headers() });
  let auth: URL | null = null;

  return {
    jar,
    headers,
    /** Opens the start route and remembers the Google URL it answers with. */
    async start(next?: string) {
      const query = next === undefined ? "" : `?next=${encodeURIComponent(next)}`;
      const res = take(await START(get(`/api/auth/google/start${query}`)));
      const location = res.headers.get("location");
      auth = location ? new URL(location) : null;
      return { res, auth };
    },
    /** Comes back from Google as `person`; `change` edits the callback's query first. */
    async back(person: FakeGooglePerson, change?: (q: URLSearchParams) => void) {
      if (!auth) throw new Error("start first");
      const q = new URLSearchParams({
        state: auth.searchParams.get("state") ?? "",
        code: fakeGoogleCode(auth.searchParams, person),
      });
      change?.(q);
      return take(await CALLBACK(get(`/api/auth/google/callback?${q}`)));
    },
    async signIn(person: FakeGooglePerson, next?: string) {
      await this.start(next);
      return this.back(person);
    },
    pendingResponse: () => PENDING(get("/api/auth/google/pending")),
    async pending() {
      return (await (await this.pendingResponse()).json()) as {
        pending: { email: string; name: string | null; needsCode: boolean } | null;
      };
    },
    async finish(body: unknown, over: Record<string, string> = {}) {
      return take(
        await FINISH(
          new Request(new URL("/api/auth/google/finish", TEST_ORIGIN), {
            method: "POST",
            headers: {
              ...headers(),
              origin: TEST_ORIGIN,
              "content-type": "application/json",
              ...over,
            },
            body: JSON.stringify(body),
          }),
        ),
      );
    },
    take,
    signedIn: () => jar.has("__Host-aarv_sid"),
  };
}
