'use client';

import { useFormStatus } from 'react-dom';

/**
 * Inline "save my personal WhatsApp number" field, rendered directly on the
 * WhatsApp tab so the agent never has to detour to Settings to unblock the
 * connect flow. Posts to the bound savePersonalWhatsappNumberAction; the page
 * surfaces the saved/error result from searchParams and passes it back here as
 * a resolved message string.
 */
export function PersonalNumberForm({
  action,
  defaultValue,
  ariaLabel,
  placeholder,
  saveLabel,
  savingLabel,
  hint,
  errorMessage,
  savedMessage,
}: {
  /** Server action already bound to the active locale. */
  action: (formData: FormData) => void | Promise<void>;
  defaultValue: string;
  ariaLabel: string;
  placeholder: string;
  saveLabel: string;
  savingLabel: string;
  /** Neutral helper copy; hidden once an error/saved message is showing. */
  hint?: string;
  errorMessage?: string | null;
  savedMessage?: string | null;
}) {
  return (
    <form action={action} className="space-y-2.5">
      <label
        htmlFor="personal-whatsapp-number"
        className="block text-[12px] font-medium text-neutral-300"
      >
        {ariaLabel}
      </label>
      <div className="flex flex-col gap-2.5 sm:flex-row">
        <input
          id="personal-whatsapp-number"
          name="personalWhatsappE164"
          inputMode="tel"
          required
          defaultValue={defaultValue}
          placeholder={placeholder}
          aria-invalid={errorMessage ? true : undefined}
          aria-describedby="personal-whatsapp-number-note"
          className={
            'w-full rounded-xl border bg-white/[0.03] px-4 py-3 font-mono text-[14px] text-neutral-100 placeholder:text-neutral-500 transition focus:outline-none ' +
            (errorMessage
              ? 'border-rose-400/50 focus:border-rose-400/70'
              : 'border-white/[0.1] focus:border-sand-300/60')
          }
        />
        <SubmitButton saveLabel={saveLabel} savingLabel={savingLabel} />
      </div>
      {errorMessage ? (
        <p
          id="personal-whatsapp-number-note"
          role="alert"
          className="text-[12.5px] leading-relaxed text-rose-300"
        >
          {errorMessage}
        </p>
      ) : savedMessage ? (
        <p
          id="personal-whatsapp-number-note"
          role="status"
          className="text-[12.5px] leading-relaxed text-sand-200"
        >
          {savedMessage}
        </p>
      ) : hint ? (
        <p
          id="personal-whatsapp-number-note"
          className="text-[12.5px] leading-relaxed text-neutral-400"
        >
          {hint}
        </p>
      ) : null}
    </form>
  );
}

function SubmitButton({
  saveLabel,
  savingLabel,
}: {
  saveLabel: string;
  savingLabel: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-sand-200 px-5 py-3 text-[14px] font-semibold text-neutral-950 transition active:scale-[0.98] hover:bg-sand-100 disabled:cursor-not-allowed disabled:opacity-60"
    >
      {pending && (
        <span
          aria-hidden="true"
          className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-neutral-900/30 border-t-neutral-900"
        />
      )}
      {pending ? savingLabel : saveLabel}
    </button>
  );
}
