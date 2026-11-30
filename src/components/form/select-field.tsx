import type { ReactNode, SelectHTMLAttributes } from "react";
import { Icon } from "@/components/base/icon";
import { cn } from "@/lib/cn";

export type SelectFieldProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, "id"> & {
  id: string;
  /** Always visible. */
  label: string;
  /** The message to show; `null`/`undefined`/"" means the field is valid. */
  error?: string | null;
  /** As on TextField: false drops `role="alert"` when an `ErrorSummary` speaks for the form. */
  errorAlert?: boolean;
  /** The `<option>`s and `<optgroup>`s. */
  children: ReactNode;
};

/**
 * A labelled native select (the platform's own picker on a phone), drawn like TextField: the same
 * 52 px box, and an error tied to the control with `aria-describedby` and `aria-invalid`.
 */
export function SelectField({
  id,
  label,
  error,
  errorAlert = true,
  className,
  children,
  "aria-describedby": extraDescribedBy,
  ...select
}: SelectFieldProps) {
  const hasError = Boolean(error);
  const describedBy = [hasError ? `${id}-err` : null, extraDescribedBy].filter(Boolean).join(" ");
  return (
    <div className={cn("field", hasError && "is-invalid")}>
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <select
        {...select}
        id={id}
        className={cn("field-box", "select", className)}
        aria-describedby={describedBy || undefined}
        aria-invalid={hasError ? true : undefined}
      >
        {children}
      </select>
      {hasError ? (
        <p className="field-err" id={`${id}-err`} role={errorAlert ? "alert" : undefined}>
          <Icon name="alert" size={18} />
          {error}
        </p>
      ) : null}
    </div>
  );
}
