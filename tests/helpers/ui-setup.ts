import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import { mockParams, mockPathname, mockSearchParams, routerSpies } from "./navigation-mocks";

// findBy* and waitFor give up after 1 s by default, which a loaded CI runner or a busy laptop
// exceeds before a rendered component has settled (the order list's "session ends in another tab"
// test timed out at 1,046 ms in CI). 5 s is still inside the ui project's 20 s test timeout (vitest.config.ts), and a
// passing test is no slower, because these helpers return as soon as the condition holds.
configure({ asyncUtilTimeout: 5_000 });

vi.mock("next/navigation", () => ({
  useRouter: () => routerSpies,
  usePathname: () => mockPathname.value,
  useSearchParams: () => mockSearchParams.value,
  useParams: () => mockParams.value,
}));

afterEach(() => {
  cleanup();
  mockPathname.value = "/";
  mockSearchParams.value = new URLSearchParams();
  mockParams.value = {};
  routerSpies.push.mockClear();
  routerSpies.replace.mockClear();
  routerSpies.refresh.mockClear();
});
