import { CheckCircle } from '@phosphor-icons/react/dist/ssr';

export function WhatsappTrustCard({
  title,
  items,
}: {
  title: string;
  items: string[];
}) {
  return (
    <section className="rounded-[20px] border border-sand-300/15 bg-sand-300/[0.035] p-5">
      <h2 className="font-display text-[17px] font-semibold tracking-tight text-neutral-50">
        {title}
      </h2>
      <ul className="mt-4 grid gap-3 md:grid-cols-3">
        {items.map((item) => (
          <li key={item} className="flex gap-2.5 text-[13px] leading-relaxed text-neutral-300">
            <CheckCircle
              size={16}
              weight="fill"
              aria-hidden="true"
              className="mt-0.5 shrink-0 text-sand-200"
            />
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
