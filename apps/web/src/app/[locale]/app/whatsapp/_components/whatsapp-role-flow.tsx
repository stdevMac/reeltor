import { ArrowRight } from "@phosphor-icons/react/dist/ssr";

type Props = {
  ariaLabel: string;
  buyerLabel: string;
  assistantLabel: string;
  escalationLabel: string;
  privateAlertDetail: string;
};

export function WhatsappRoleFlow({
  ariaLabel,
  buyerLabel,
  assistantLabel,
  escalationLabel,
  privateAlertDetail,
}: Props) {
  const steps = [
    { id: "buyer", label: buyerLabel },
    { id: "assistant", label: assistantLabel, featured: true },
    { id: "alert", label: escalationLabel, detail: privateAlertDetail },
  ];

  return (
    <ol
      aria-label={ariaLabel}
      className="grid grid-cols-1 gap-2 rounded-2xl border border-white/[0.06] bg-neutral-950/40 p-3 sm:grid-cols-3"
    >
      {steps.map((step, index) => (
        <li
          key={step.id}
          data-role={step.id}
          className={
            "relative flex items-center " +
            (index < steps.length - 1 ? "pb-5 sm:pb-0 sm:pr-5" : "")
          }
        >
          <div
            className={
              "w-full rounded-xl border px-3 py-2 text-center " +
              (step.featured
                ? "border-sand-300/25 bg-sand-300/[0.06]"
                : "border-white/[0.06] bg-white/[0.02]")
            }
          >
            <p className="text-[11.5px] font-semibold text-neutral-100">
              {step.label}
            </p>
            {step.detail && (
              <p className="mt-0.5 text-[10.5px] text-neutral-400">
                {step.detail}
              </p>
            )}
          </div>
          {index < steps.length - 1 && (
            <ArrowRight
              aria-hidden="true"
              weight="bold"
              className="absolute bottom-0 left-1/2 size-3.5 -translate-x-1/2 rotate-90 text-neutral-500 sm:bottom-auto sm:left-auto sm:right-0 sm:translate-x-0 sm:rotate-0"
            />
          )}
        </li>
      ))}
    </ol>
  );
}
