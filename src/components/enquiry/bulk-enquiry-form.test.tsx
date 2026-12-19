import { act, render, screen } from "@testing-library/react";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { findClaims } from "../../../tests/helpers/claims";
import { BulkEnquiryForm } from "./bulk-enquiry-form";
import { fetchSessionContact, postEnquiry } from "./enquiry-api";

vi.mock("./enquiry-api", () => ({ postEnquiry: vi.fn(), fetchSessionContact: vi.fn() }));
const post = vi.mocked(postEnquiry);
const contact = vi.mocked(fetchSessionContact);

const fillAll = async () => {
  await userEvent.type(screen.getByLabelText("Your name"), "Asha Verma");
  await userEvent.type(screen.getByLabelText("Mobile number"), "+91 98765 43210");
  await userEvent.type(screen.getByLabelText("Email address"), "asha@example.com");
  await userEvent.type(screen.getByLabelText("What do you need?"), "Forty packs a month.");
};
const send = () => userEvent.click(screen.getByRole("button", { name: "Send enquiry" }));

beforeEach(() => {
  post.mockReset();
  contact.mockReset().mockResolvedValue(null);
});

describe("BulkEnquiryForm", () => {
  it("starts with a signed-in customer's name, mobile and email, still editable", async () => {
    contact.mockResolvedValue({ name: "Asha Verma", phone: "9876543210", email: "" });
    render(<BulkEnquiryForm />);
    expect(await screen.findByDisplayValue("Asha Verma")).toBe(screen.getByLabelText("Your name"));
    expect(screen.getByLabelText("Mobile number")).toHaveValue("9876543210");
    expect(screen.getByLabelText("Email address")).toHaveValue("");
    await userEvent.clear(screen.getByLabelText("Your name"));
    expect(screen.getByLabelText("Your name")).toHaveValue("");
  });

  it("never fills a field the buyer has used, even one cleared before the session answers", async () => {
    let answer!: (c: { name: string; phone: string; email: string }) => void;
    contact.mockReturnValue(new Promise((r) => (answer = r)));
    render(<BulkEnquiryForm />);
    await userEvent.type(screen.getByLabelText("Your name"), "Bob");
    await userEvent.type(screen.getByLabelText("Mobile number"), "9");
    await userEvent.clear(screen.getByLabelText("Mobile number"));
    await act(async () => answer({ name: "Asha", phone: "9876543210", email: "a@example.com" }));
    expect(screen.getByLabelText("Your name")).toHaveValue("Bob");
    expect(screen.getByLabelText("Mobile number")).toHaveValue("");
    expect(screen.getByLabelText("Email address")).toHaveValue("a@example.com");
  });

  it("keeps, and sends, what was typed before hydration", async () => {
    contact.mockResolvedValue({ name: "Asha", phone: "9876543210", email: "a@example.com" });
    post.mockResolvedValue({ ok: true });
    const container = document.createElement("div");
    document.body.append(container);
    container.innerHTML = renderToString(<BulkEnquiryForm />);
    const typed = { name: "Bob Early", request: "Forty packs a month." };
    container.querySelector<HTMLInputElement>("#bo-name")!.value = typed.name;
    container.querySelector<HTMLTextAreaElement>("#bo-request")!.value = typed.request;
    await act(async () => void render(<BulkEnquiryForm />, { container, hydrate: true }));
    expect(screen.getByLabelText("Your name")).toHaveValue(typed.name);
    expect(screen.getByLabelText("Mobile number")).toHaveValue("9876543210");
    await send();
    expect(post.mock.calls[0]![0]).toMatchObject(typed);
  });

  it("labels every field and ties the hints to them", () => {
    render(<BulkEnquiryForm />);
    expect(screen.getByLabelText("Mobile number")).toHaveAccessibleDescription(
      "10 digits. +91 is optional.",
    );
    expect(screen.getByLabelText("What do you need?")).toHaveAccessibleDescription(
      /how many packs and how often/,
    );
    expect(screen.getByRole("link", { name: "privacy policy" })).toHaveAttribute(
      "href",
      "/legal/privacy",
    );
    expect(findClaims(document.body.textContent ?? "")).toEqual([]);
  });

  it("shows one focused summary for several errors, with links, and sends nothing", async () => {
    render(<BulkEnquiryForm />);
    await send();
    const summary = screen.getByRole("group", { name: "There are 4 problems" });
    expect(summary).toHaveFocus();
    expect(screen.getByRole("link", { name: "Enter your name." })).toHaveAttribute(
      "href",
      "#bo-name",
    );
    expect(screen.queryAllByRole("alert")).toEqual([]);
    expect(screen.getByLabelText("Your name")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("What do you need?")).toHaveAccessibleDescription(
      /Tell us what you need\./,
    );
    expect(post).not.toHaveBeenCalled();
  });

  it("focuses a single invalid field, says why, and clears it once fixed", async () => {
    render(<BulkEnquiryForm />);
    await fillAll();
    await userEvent.clear(screen.getByLabelText("Mobile number"));
    await userEvent.type(screen.getByLabelText("Mobile number"), "51234");
    await send();
    const phone = screen.getByLabelText("Mobile number");
    expect(phone).toHaveFocus();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Enter a 10-digit mobile number that starts with 6, 7, 8 or 9.",
    );
    await userEvent.clear(phone);
    await userEvent.type(phone, "9876543210");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("sends the checked body and focuses the thank-you heading", async () => {
    post.mockResolvedValue({ ok: true });
    render(<BulkEnquiryForm />);
    await fillAll();
    await send();
    expect(post).toHaveBeenCalledWith({
      name: "Asha Verma",
      phone: "9876543210",
      email: "asha@example.com",
      request: "Forty packs a month.",
      website: "",
    });
    expect(
      await screen.findByRole("heading", { name: "Thank you. We have your enquiry." }),
    ).toHaveFocus();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("starts the request with the product and sends its slug", async () => {
    post.mockResolvedValue({ ok: true });
    render(<BulkEnquiryForm product={{ slug: "sacuwin-100", name: "Sacuwin 100" }} />);
    expect(screen.getByLabelText("What do you need?")).toHaveValue("Product: Sacuwin 100\n");
    await fillAll();
    await send();
    expect(post.mock.calls[0]![0]).toMatchObject({
      productSlug: "sacuwin-100",
      request: "Product: Sacuwin 100\nForty packs a month.",
    });
  });

  it("a second product replaces the first in an edited request, so one enquiry never names two", async () => {
    post.mockResolvedValue({ ok: true });
    const { rerender } = render(
      <BulkEnquiryForm product={{ slug: "sacuwin-100", name: "Sacuwin 100" }} />,
    );
    await fillAll();
    rerender(<BulkEnquiryForm product={{ slug: "hyloage", name: "Hyloage" }} />);
    expect(screen.getByLabelText("What do you need?")).toHaveValue("Product: Hyloage\n");
    // Without a product the buyer's own words stay.
    await fillAll();
    rerender(<BulkEnquiryForm />);
    expect(screen.getByLabelText("What do you need?")).not.toHaveValue("");
  });

  it.each([
    [
      { ok: false, error: "rate_limited", retryAfterSec: 1800 },
      "You have sent several enquiries in a short time. Try again in about 30 minutes.",
    ],
    [
      { ok: false, error: "invalid_request" },
      "We couldn’t accept these details. Check them and try again.",
    ],
    [
      { ok: false, error: "network" },
      "We couldn’t send your enquiry. Check your connection and try again.",
    ],
  ] as const)(
    "words a refusal %j in a focused note and keeps what was typed",
    async (res, words) => {
      post.mockResolvedValue(res);
      render(<BulkEnquiryForm />);
      await fillAll();
      await send();
      const note = await screen.findByRole("alert");
      expect(note).toHaveTextContent(words);
      expect(note).toHaveFocus();
      expect(screen.getByLabelText("Your name")).toHaveValue("Asha Verma");
    },
  );

  it.each([
    [
      "invalid_email",
      "Email address",
      "We couldn’t accept this email address. Check it and try again.",
    ],
    ["invalid_name", "Your name", "We couldn’t accept this name. Check it and try again."],
    [
      "invalid_phone",
      "Mobile number",
      "We couldn’t accept this mobile number. Check it and try again.",
    ],
    [
      "invalid_request_text",
      "What do you need?",
      "We couldn’t accept this request. Check it and try again.",
    ],
  ] as const)(
    "names the field of a %s refusal in neutral words, with its alert, and focuses it",
    async (error, label, words) => {
      post.mockResolvedValue({ ok: false, error });
      render(<BulkEnquiryForm />);
      await fillAll();
      await send();
      const field = screen.getByLabelText(label);
      await vi.waitFor(() => expect(field).toHaveFocus());
      expect(field).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByRole("alert")).toHaveTextContent(words);
    },
  );

  it("renders Send disabled until it hydrates, so a native submit cannot drop the form", () => {
    const html = renderToStaticMarkup(<BulkEnquiryForm />);
    expect(html).toMatch(/<button disabled="" type="submit"/);
    render(<BulkEnquiryForm />);
    expect(screen.getByRole("button", { name: "Send enquiry" })).toBeEnabled();
  });

  it("hides the honeypot from people and assistive tech", () => {
    render(<BulkEnquiryForm />);
    expect(screen.queryByRole("textbox", { name: "Website" })).toBeNull();
    expect(document.getElementById("bo-website")).not.toBeVisible();
  });
});
