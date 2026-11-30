"use client";

/**
 * The checkout's address step body: the saved addresses as radio cards (the default, or the one
 * already chosen, preselected), "Add a new address" and the form it opens (`AddressForm`), and
 * "Deliver to this address". The page owns the list and the choice: `onChosen(id)` says which
 * address the customer will have the order delivered to, `onAdded` hands back the saved address and
 * the fresh list from the server, and `onChosen` follows with the new id (the form's button is
 * "Save and deliver here"). With nothing saved the form is open from the start.
 */
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/base/button.client";
import { Icon } from "@/components/base/icon";
import { formatMobile } from "@/components/auth/phone";
import type { AddressView } from "@/server/account/addresses";
import { type Added, AddressForm } from "./address-form";
import { CHECKOUT_COPY } from "./checkout-copy";

const C = CHECKOUT_COPY.address;

/** "<name>, <line1>, <city> <pincode>": what a done step 1 says. */
export const addressSummary = (a: AddressView) => `${a.name}, ${a.line1}, ${a.city} ${a.pincode}`;

function Card({
  address: a,
  checked,
  onPick,
}: {
  address: AddressView;
  checked: boolean;
  onPick(): void;
}) {
  return (
    <label className="opt">
      <input
        className="opt-input"
        type="radio"
        name="addr"
        value={a.id}
        checked={checked}
        onChange={onPick}
      />
      <span className="opt-radio" aria-hidden="true" />
      <span className="opt-body">
        <span className="opt-title">
          {a.name}
          {a.isDefault ? <span className="tag tag--ok">{C.defaultTag}</span> : null}
        </span>
        <span className="opt-text">
          {a.line1}, {a.line2}
          {a.landmark ? `, ${a.landmark}` : ""}
          <br />
          {a.city}, {a.state} <span className="mono">{a.pincode}</span>
          <br />
          <span className="mono">{formatMobile(a.mobile)}</span>
        </span>
      </span>
    </label>
  );
}

export function AddressStep({
  addresses,
  chosenId = null,
  onChosen,
  onAdded,
  onLimit,
}: {
  addresses: AddressView[];
  /** The address already chosen (coming back to this step); otherwise the default one is. */
  chosenId?: string | null;
  onChosen(id: string): void;
  onAdded(added: Added): void;
  /** The server says the book is full: the page re-reads the list, and the form stays as typed. */
  onLimit(): void;
}) {
  const [open, setOpen] = useState(addresses.length === 0);
  const [picked, setPicked] = useState(chosenId);
  const toggle = useRef<HTMLButtonElement>(null);
  const moved = useRef<"form" | "toggle" | null>(null);

  const has = (id: string | null) => addresses.some((a) => a.id === id);
  const selected = has(picked)
    ? picked
    : has(chosenId)
      ? chosenId
      : (addresses.find((a) => a.isDefault) ?? addresses[0])?.id;

  // Opening the form focuses its first field and closing it returns to the button; the first
  // render moves nothing (the step's heading has focus).
  useEffect(() => {
    if (moved.current === "form") document.getElementById("co-name")?.focus();
    if (moved.current === "toggle") toggle.current?.focus();
    moved.current = null;
  }, [open]);

  return (
    <div className="cstep-body enter" data-body>
      {addresses.length > 0 ? (
        <fieldset className="opts opts--2">
          <legend className="sr-only">{C.legend}</legend>
          {addresses.map((a) => (
            <Card
              key={a.id}
              address={a}
              checked={a.id === selected}
              onPick={() => setPicked(a.id)}
            />
          ))}
        </fieldset>
      ) : null}
      <button
        ref={toggle}
        className="opt-add"
        type="button"
        hidden={open}
        aria-expanded={open}
        aria-controls="co-form"
        onClick={() => {
          moved.current = "form";
          setOpen(true);
        }}
      >
        <Icon name="plus" size={22} />
        <span>{C.add}</span>
      </button>
      {open ? (
        <AddressForm
          onLimit={onLimit}
          onSaved={(added) => {
            onAdded(added);
            onChosen(added.address.id);
          }}
          onCancel={() => {
            moved.current = "toggle";
            setOpen(false);
          }}
        />
      ) : addresses.length > 0 && selected ? (
        <div className="cstep-actions">
          <Button variant="forest" size="lg" onClick={() => onChosen(selected)}>
            {C.deliver}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
