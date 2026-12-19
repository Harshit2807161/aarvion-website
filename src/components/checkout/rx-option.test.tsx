import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { APPROVED, EXPIRED, opt, PENDING, REJECTED } from "../../../tests/helpers/checkout-rx";
import type { CheckoutRxOption } from "@/server/orders/checkout";
import { pickUsable, RxOption, savedText } from "./rx-option";

function card(rx: CheckoutRxOption, checked = false) {
  render(
    <fieldset>
      <RxOption
        name="rx"
        idPrefix="rx"
        rxId={rx.id}
        rx={rx}
        title={rx.patientName}
        text={savedText(rx)}
        checked={checked}
        onPick={() => {}}
      />
    </fieldset>,
  );
  const radio = document.querySelector<HTMLInputElement>("input.opt-input")!;
  const why = radio.getAttribute("aria-describedby");
  return {
    radio,
    label: radio.closest("label")!,
    why: why ? document.getElementById(why) : null,
  };
}

describe("RxOption", () => {
  it("shows the patient, the kind and the upload day without a file name, and the tag", () => {
    const a = card(APPROVED);
    expect(a.label.className).toBe("opt opt-rx");
    expect(a.label.querySelector(".opt-title")?.textContent).toBe("Priya Sharma");
    expect(a.label.querySelector(".opt-text")?.textContent).toBe("Photo · uploaded 12 Nov 2026");
    expect(a.label.querySelector(".tag")?.textContent).toBe("Approved · valid until 10 May 2027");
    expect(a.radio.disabled).toBe(false);
    expect(a.why).toBeNull();
    expect(a.radio.hasAttribute("aria-describedby")).toBe(false);
  });
  it("words a PDF with its pages, and a pending one as usable with its reason", () => {
    const p = card(PENDING);
    expect(p.label.querySelector(".opt-text")?.textContent).toBe(
      "PDF · 2 pages · uploaded 29 Nov 2026",
    );
    expect(p.label.querySelector(".tag")?.textContent).toBe("Under review");
    expect(p.radio.disabled).toBe(false);
    expect(p.why?.textContent).toBe(
      "You can use it now. The pharmacist finishes the check with this order.",
    );
  });
  it("disables an expired prescription and describes why", () => {
    const e = card(EXPIRED);
    expect(e.radio.disabled).toBe(true);
    expect(e.why?.classList.contains("opt-why")).toBe(true);
    expect(e.why?.textContent).toBe("Prescriptions stay valid for 6 months from their date.");
    expect(e.label.querySelector(".tag")?.textContent).toBe("Expired on 28 Aug 2026");
  });
  it("disables one never checked within 180 days, and does not call it expired", () => {
    const s = card({ ...PENDING, usable: false });
    expect(s.radio.disabled).toBe(true);
    expect(s.why?.textContent).toBe(
      "You uploaded this 180 days ago or more and it was never checked. Upload a newer one.",
    );
  });
  it("disables a rejected prescription and says the pharmacist could not accept it", () => {
    const r = card(REJECTED);
    expect(r.radio.disabled).toBe(true);
    expect(r.why?.textContent).toBe("The pharmacist couldn’t accept this prescription.");
    expect(r.label.querySelector(".tag")?.textContent).toBe("Rejected");
  });
  it("follows the server's usable flag even for an approved status", () => {
    const stale = opt({
      id: "000000000000000000000009",
      status: "approved",
      validUntilDay: "2026-11-01",
      usable: false,
    });
    expect(card(stale).radio.disabled).toBe(true);
  });
});

describe("pickUsable", () => {
  const items = [EXPIRED, APPROVED, PENDING];
  const pick = (picked: string | null, chosen: string | null) =>
    pickUsable(items, (i) => i, picked, chosen)?.id;
  it("takes the one picked, else the one already chosen, else the first usable", () => {
    expect(pick(PENDING.id, APPROVED.id)).toBe(PENDING.id);
    expect(pick(null, PENDING.id)).toBe(PENDING.id);
    expect(pick(null, null)).toBe(APPROVED.id);
  });
  it("never takes an unusable one, even when it was picked", () => {
    expect(pick(EXPIRED.id, null)).toBe(APPROVED.id);
    expect(pickUsable([EXPIRED], (i) => i, EXPIRED.id, null)).toBeUndefined();
  });
});
