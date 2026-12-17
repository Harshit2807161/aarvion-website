import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import { mockParams, mockPathname, mockSearchParams, routerSpies } from "./navigation-mocks";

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
