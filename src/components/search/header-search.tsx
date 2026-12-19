"use client";

import { useRouter } from "next/navigation";
import {
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type FocusEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { Icon } from "@/components/base/icon";
import { announce } from "@/components/feedback/live-region";
import { ROUTES } from "@/config/routes";
import { plural } from "@/lib/catalogue/display";
import type { SearchResult } from "@/lib/catalogue/search-result";
import { queryTokens } from "@/server/catalogue/search";
import type { SuggestionList as SuggestionListType } from "./suggestion-list";
import { useCombobox } from "./use-combobox";
import { useProductSearch } from "./use-product-search";

const EMPTY_TEXT = "No medicine matches. Try a brand such as Sacuwin or a salt such as Valsartan.";
const LIMITED_TEXT = "Too many searches. Try again in a moment.";
const ERROR_TEXT = "Search is not available right now. Try again in a moment.";

/**
 * The listbox (`SuggestionList`, with its prices, `Rupees` and the highlighter) is a separate chunk,
 * loaded on the first focus, press or typing in the search, so it stays out of every page's
 * first-load JS. Only the panel's content waits for it: the input is this component's own and is
 * never remounted or replaced (swapping a focused input loses IME and iOS input, #175).
 */
const loadSuggestionList = () => import("./suggestion-list").then((m) => m.SuggestionList);

/**
 * Brings a shelf pocket into view and puts focus on its cart control (the Add button, or the
 * stepper's + once it is in the cart). `is-found` marks it, and is cleared from any other.
 */
function reveal(el: HTMLElement) {
  document.querySelectorAll(".is-found").forEach((x) => x.classList.remove("is-found"));
  el.scrollIntoView({ block: "center", inline: "center" });
  el.classList.add("is-found");
  const ctl = el.querySelector<HTMLElement>(".cart-ctl");
  const target =
    ctl?.dataset.qty === "0" || !ctl?.querySelector("[data-inc]") ? "[data-add]" : "[data-inc]";
  ctl?.querySelector<HTMLElement>(target)?.focus({ preventScroll: true });
}

/**
 * The header search: brand or salt, with a strength typed in the query ("sacuwin 100"). It has no
 * strength chips: one fixed row offered Sacuwin's strengths whatever was searched (final pass,
 * 2026-12-19). The parts live beside
 * it (`useProductSearch` debounces and talks to `/api/products`, `useCombobox` carries the ARIA 1.2
 * keys, `SuggestionList` draws the options). Without JavaScript it is a plain GET form to the
 * medicines section. Result counts are spoken through `announce()` only; nothing here logs the
 * query. Choosing a result reveals its pocket on the home page, and goes to its product page
 * anywhere else.
 */
export function HeaderSearch() {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  // Enter pressed while the current query is still loading: open its first result once it settles.
  const submitPending = useRef(false);
  // The listbox component once its chunk has arrived. Until then the panel shows no list, the
  // combobox has no options (aria-expanded false, no aria-controls), and what is typed stays in `q`.
  const [List, setList] = useState<ComponentType<Parameters<typeof SuggestionListType>[0]> | null>(
    null,
  );
  const listLoading = useRef(false);
  function warm() {
    if (List || listLoading.current) return;
    listLoading.current = true;
    loadSuggestionList().then(
      (C) => setList(() => C),
      () => void (listLoading.current = false), // offline: the next focus, press or key tries again
    );
  }

  const hasQuery = queryTokens(q).length > 0;
  const { results, status } = useProductSearch(q, null);
  // Only options that are on screen count: before the list chunk arrives there are none.
  const items = hasQuery && List ? results : [];
  // Typo matches may be a different medicine: they are only ever chosen by picking one.
  const near = results[0]?.approximate;
  const first = near ? undefined : results[0];

  function choose(item: SearchResult) {
    setOpen(false);
    // Read at the click, not through usePathname(): that hook would need a Suspense boundary in the
    // chrome of every page rendered at request time, and a boundary delays this input's hydration.
    const el = window.location.pathname === "/" ? document.getElementById(`p-${item.slug}`) : null;
    if (el) reveal(el);
    else router.push(ROUTES.product(item.slug));
  }

  const combo = useCombobox<SearchResult>({
    items,
    open,
    idPrefix: "sugg",
    onChoose: choose,
    onClose: () => setOpen(false),
    onClear: () => setQ(""),
  });

  // The page's one polite live region speaks the outcome; the listbox itself never does. Typo
  // matches are spoken by SuggestionList, with the notice it shows (its chunk is not first-load).
  useEffect(() => {
    if (!hasQuery) return;
    if (status === "done" && !near) {
      announce(
        results.length > 0 ? `${plural(results.length, "medicine")} found` : "No medicine matches",
      );
    } else if (status === "limited") announce(LIMITED_TEXT);
  }, [status, results, hasQuery, near]);

  // A remembered Enter fires only for the query it was pressed on: typing again drops it.
  useEffect(() => {
    if (!submitPending.current || status === "loading" || status === "idle") return;
    submitPending.current = false;
    // Not synchronously: choosing closes the panel (a state update), which an effect must not do.
    if (first) queueMicrotask(() => choose(first));
  });

  // "Search for a medicine" anywhere on the page puts the caret in the header search.
  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (!(e.target instanceof Element) || !e.target.closest("[data-search]")) return;
      e.preventDefault();
      inputRef.current?.focus();
    }
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    // The first Escape only closes the list and the second only clears the field; neither also
    // bubbles to an ancestor handler. With nothing left to do the key is free to propagate. This
    // does not protect a Radix dialog, which listens in the capture phase: one would need its own guard.
    if (e.key === "Escape" && !e.nativeEvent.isComposing && (open || q !== "")) e.stopPropagation();
    if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      setOpen(true);
      return;
    }
    // Enter on typo matches with none picked: leave it to onSubmit, which opens nothing.
    if (near && e.key === "Enter" && combo.active < 0) return;
    combo.inputProps.onKeyDown(e);
  }

  // With JavaScript running the form never submits natively (that would drop what was typed and
  // put the query in server logs). Enter opens the first exact result of the query shown; while that
  // query is still loading it is remembered and runs when the query settles; with no match, a
  // limit or an error the panel's message stays on screen. Without JavaScript the plain GET form
  // to the medicines section is the fallback.
  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (first) choose(first);
    else if (status === "loading") submitPending.current = true;
  }

  function onFocusOut(e: FocusEvent<HTMLFormElement>) {
    if (!formRef.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
  }

  let body: React.ReactNode;
  let listShown = false;
  if (!hasQuery) {
    body = (
      <p className="sugg-hint" id="sugg-hint">
        Type a brand such as Sacuwin or a salt such as Valsartan.
      </p>
    );
  } else if (status === "limited") body = <p className="sugg-empty">{LIMITED_TEXT}</p>;
  else if (status === "error") body = <p className="sugg-empty">{ERROR_TEXT}</p>;
  else if ((status === "loading" && items.length === 0) || !List) body = null;
  else {
    listShown = items.length > 0;
    body = (
      <List
        id="sugg"
        items={items}
        tokens={queryTokens(q)}
        query={q}
        active={combo.active}
        onChoose={choose}
        emptyText={EMPTY_TEXT}
        optionId={combo.optionId}
      />
    );
  }

  return (
    <form
      ref={formRef}
      className="search"
      role="search"
      action={ROUTES.medicines}
      autoComplete="off"
      onSubmit={onSubmit}
      onFocus={warm}
      onPointerDown={warm}
      onInput={warm}
      onBlur={onFocusOut}
    >
      <label className="sr-only" htmlFor="q">
        Search medicines by brand or salt
      </label>
      <div className="search-pill">
        <Icon name="search" />
        <input
          ref={inputRef}
          id="q"
          name="q"
          type="search"
          spellCheck={false}
          placeholder="Search medicines by brand or salt"
          value={q}
          onChange={(e) => {
            submitPending.current = false;
            setQ(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          {...combo.inputProps}
          onKeyDown={onKeyDown}
          aria-controls={listShown ? "sugg" : undefined}
          aria-describedby={hasQuery ? undefined : "sugg-hint"}
        />
      </div>
      <div className="sugg-panel" hidden={!open}>
        {body}
      </div>
    </form>
  );
}
