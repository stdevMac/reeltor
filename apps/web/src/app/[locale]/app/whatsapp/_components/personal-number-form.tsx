'use client';

import { useFormStatus } from 'react-dom';
import { APP_BTN_PRIMARY, APP_INPUT } from '@/components/app-chrome';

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
        className="block text-xs font-medium text-neutral-300"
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
            `${APP_INPUT} py-2.5 font-mono ` +
            (errorMessage
              ? 'border-rose-400/50 focus:border-rose-400/70 focus-visible:ring-rose-400/40'
              : '')
          }
        />
        <SubmitButton saveLabel={saveLabel} savingLabel={savingLabel} />
      </div>
      {errorMessage ? (
        <p
          id="personal-whatsapp-number-note"
          role="alert"
          className="text-xs leading-relaxed text-rose-300"
        >
          {errorMessage}
        </p>
      ) : savedMessage ? (
        <p
          id="personal-whatsapp-number-note"
          role="status"
          className="text-xs leading-relaxed text-sand-200"
        >
          {savedMessage}
        </p>
      ) : hint ? (
        <p
          id="personal-whatsapp-number-note"
          className="text-xs leading-relaxed text-neutral-400"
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
      className={`${APP_BTN_PRIMARY} shrink-0`}
    >
      {pending && (
        <span
          aria-hidden="true"
          className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-neutral-900/30 border-t-neutral-900 motion-reduce:animate-none"
        />
      )}
      {pending ? savingLabel : saveLabel}
    </button>
  );
}
