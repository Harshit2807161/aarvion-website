import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findClaims } from "../../../tests/helpers/claims";
import { mockSearchParams } from "../../../tests/helpers/navigation-mocks";
import { LoginFlow } from "./login-flow";
import { LOGIN_COPY } from "./login-machine";

vi.mock("@/components/feedback/toast", () => ({ toast: vi.fn() }));
vi.mock("@/components/feedback/live-region", () => ({ announce: vi.fn() }));
import { announce } from "@/components/feedback/live-region";

/** "Continue with Google" in the login flow, and the page's return from Google (`?google=`). */
type Reply = { status: number; body: unknown };
let replies: Record<string, Reply>;
let posted: { url: string; body: Record<string, unknown> }[];

beforeEach(() => {
  vi.mocked(announce).mockClear();
  mockSearchParams.value = new URLSearchParams();
  posted = [];
  replies = {
    "/api/auth/session": { status: 200, body: { user: null } },
    "/api/auth/otp/send": { status: 200, body: { ok: true } },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.body) posted.push({ url, body: JSON.parse(String(init.body)) });
      const r = replies[url] ?? { status: 500, body: {} };
      return { status: r.status, ok: r.status < 300, json: async () => r.body };
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
}
const google = () => screen.queryByRole("link", { name: LOGIN_COPY.google });
const back = async (query: string) => {
  mockSearchParams.value = new URLSearchParams(query);
  render(<LoginFlow mode="page" googleOffered smsOffered={false} />);
  await flush();
};

describe("Continue with Google", () => {
  it("is a link to the start route with the checked next, above a plain or", async () => {
    mockSearchParams.value = new URLSearchParams("next=/checkout?step=rx");
    render(<LoginFlow mode="page" googleOffered smsOffered={false} />);
    await flush();
    expect(google()).toHaveAttribute(
      "href",
      `/api/auth/google/start?next=${encodeURIComponent("/checkout?step=rx")}`,
    );
    expect(screen.getByText(LOGIN_COPY.or)).toBeInTheDocument();
    expect(google()!.querySelector("img")).toHaveAttribute("src", "/auth/google-g.svg");
    expect(google()!.closest("form")).toBeNull();
  });

  it("goes home for a next of another site, and is absent while Google is off", async () => {
    mockSearchParams.value = new URLSearchParams("next=//evil.example");
    const { unmount } = render(<LoginFlow mode="page" googleOffered />);
    await flush();
    expect(google()).toHaveAttribute("href", "/api/auth/google/start");
    unmount();
    render(<LoginFlow mode="page" />);
    await flush();
    expect(google()).toBeNull();
  });

  it("says no phone while SMS is off", async () => {
    const { container } = render(<LoginFlow mode="page" googleOffered smsOffered={false} />);
    await flush();
    expect(container.textContent).not.toMatch(/mobile|SMS|phone/i);
  });
});

describe("back from Google", () => {
  it.each(Object.entries(LOGIN_COPY.googleStops))(
    "says one plain sentence for %s, and offers Google again",
    async (stop, sentence) => {
      await back(`google=${stop}`);
      expect(screen.getByText(sentence)).toBeInTheDocument();
      expect(announce).toHaveBeenCalledWith(sentence);
      expect(google()).not.toBeNull();
      expect(findClaims(sentence)).toEqual([]);
    },
  );

  it("treats an unknown word as a failure", async () => {
    await back("google=<script>");
    expect(screen.getByText(LOGIN_COPY.googleStops.failed)).toBeInTheDocument();
  });

  it("finishes a new customer Google proved with the usual sign-up step", async () => {
    replies["/api/auth/google/pending"] = {
      status: 200,
      body: { pending: { email: "asha@gmail.com", name: "Asha Rao", needsCode: false } },
    };
    replies["/api/auth/google/finish"] = {
      status: 200,
      body: { user: { name: "Asha Rao" }, isNewUser: true },
    };
    await back("google=continue&next=/cart");
    expect(screen.getByText(LOGIN_COPY.googleProfileSub)).toBeInTheDocument();
    expect(screen.getByLabelText(LOGIN_COPY.nameLabel)).toHaveValue("Asha Rao");
    expect(screen.getByLabelText(LOGIN_COPY.nameLabel)).toHaveFocus();
    fireEvent.click(screen.getByLabelText(LOGIN_COPY.adult));
    fireEvent.click(screen.getByRole("checkbox", { name: /Terms of use/ }));
    fireEvent.click(screen.getByRole("button", { name: LOGIN_COPY.create }));
    await flush();
    expect(posted).toEqual([
      {
        url: "/api/auth/google/finish",
        body: { signup: { name: "Asha Rao", adult: true, termsPrivacy: true, marketing: false } },
      },
    ]);
    expect(screen.getByText(LOGIN_COPY.doneTitle)).toBeInTheDocument();
  });

  it("starts again with one sentence when the waiting sign-in has gone", async () => {
    replies["/api/auth/google/pending"] = {
      status: 200,
      body: { pending: { email: "asha@gmail.com", name: null, needsCode: false } },
    };
    replies["/api/auth/google/finish"] = { status: 400, body: { error: "expired" } };
    await back("google=continue");
    fireEvent.click(screen.getByLabelText(LOGIN_COPY.adult));
    fireEvent.click(screen.getByRole("checkbox", { name: /Terms of use/ }));
    fireEvent.change(screen.getByLabelText(LOGIN_COPY.nameLabel), { target: { value: "Asha" } });
    fireEvent.click(screen.getByRole("button", { name: LOGIN_COPY.create }));
    await flush();
    expect(screen.getByText(LOGIN_COPY.googleStops.expired)).toBeInTheDocument();
    expect(screen.getByLabelText(LOGIN_COPY.emailLabel)).toHaveValue("");
  });

  it("asks for our email code first where Google does not prove the address, then ties it", async () => {
    replies["/api/auth/google/pending"] = {
      status: 200,
      body: { pending: { email: "asha@outlook.com", name: "Asha", needsCode: true } },
    };
    replies["/api/auth/otp/verify"] = {
      status: 200,
      body: { user: { name: "Asha" }, isNewUser: false, googleLinked: true },
    };
    await back("google=continue");
    expect(screen.getByText(LOGIN_COPY.googleNeedsCode)).toBeInTheDocument();
    expect(screen.getByLabelText(LOGIN_COPY.emailLabel)).toHaveValue("asha@outlook.com");
    expect(screen.getByLabelText(LOGIN_COPY.emailLabel)).toHaveFocus();
    expect(google()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: LOGIN_COPY.send }));
    await flush();
    fireEvent.paste(document.querySelector("#pg-otp")!, {
      clipboardData: { getData: () => "123456" },
    });
    await flush();
    expect(posted.at(-1)).toEqual({
      url: "/api/auth/otp/verify",
      body: { channel: "email", identifier: "asha@outlook.com", code: "123456", google: true },
    });
    expect(screen.getByText(LOGIN_COPY.doneTitle)).toBeInTheDocument();
    expect(screen.queryByText(LOGIN_COPY.googleNotLinked)).toBeNull();
  });

  it("says when the code signed in but did not connect Google", async () => {
    replies["/api/auth/google/pending"] = {
      status: 200,
      body: { pending: { email: "asha@outlook.com", name: "Asha", needsCode: true } },
    };
    replies["/api/auth/otp/verify"] = {
      status: 200,
      body: { user: { name: "Asha" }, isNewUser: false, googleLinked: false },
    };
    await back("google=continue");
    fireEvent.click(screen.getByRole("button", { name: LOGIN_COPY.send }));
    await flush();
    fireEvent.paste(document.querySelector("#pg-otp")!, {
      clipboardData: { getData: () => "123456" },
    });
    await flush();
    expect(screen.getByText(LOGIN_COPY.doneTitle)).toBeInTheDocument();
    expect(screen.getByText(LOGIN_COPY.googleNotLinked)).toBeInTheDocument();
    expect(announce).toHaveBeenCalledWith(LOGIN_COPY.googleNotLinked);
  });

  it.each(["failed", "cancelled", "unverified"])(
    "starts again with its own sentence when finishing answers %s",
    async (stop) => {
      replies["/api/auth/google/pending"] = {
        status: 200,
        body: { pending: { email: "asha@gmail.com", name: "Asha", needsCode: false } },
      };
      replies["/api/auth/google/finish"] = { status: 400, body: { error: stop } };
      await back("google=continue");
      fireEvent.click(screen.getByLabelText(LOGIN_COPY.adult));
      fireEvent.click(screen.getByRole("checkbox", { name: /Terms of use/ }));
      fireEvent.click(screen.getByRole("button", { name: LOGIN_COPY.create }));
      await flush();
      expect(
        screen.getByText(LOGIN_COPY.googleStops[stop as keyof typeof LOGIN_COPY.googleStops]),
      ).toBeInTheDocument();
    },
  );

  it("says the attempt expired when nothing is waiting", async () => {
    replies["/api/auth/google/pending"] = { status: 200, body: { pending: null } };
    await back("google=continue");
    expect(screen.getByText(LOGIN_COPY.googleStops.expired)).toBeInTheDocument();
  });
});
