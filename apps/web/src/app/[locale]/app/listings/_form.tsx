'use client';

import type { AmenityKey } from '@reeltor/i18n/amenities';
import { useState, useRef } from 'react';
import { useFormStatus } from 'react-dom';
import { formatPrice } from '@/lib/format-price';
import { AMOUNT_PATTERN, parseAmount } from '@/lib/typed-amount';
import { useSaveForm, type SaveAction } from '@/lib/use-save-form';
import { SaveRefused } from '@/components/save-form';
import { CaretRight } from '@phosphor-icons/react';
import type { Listing } from '@reeltor/db';
// Import from the dependency-free `/markets` subpath, NOT the package root:
// the root barrel re-exports agent.ts → @reeltor/db (postgres), which must
// never enter this client bundle ('use client').
import { getMarketProfile, M2_TO_SQFT, DEFAULT_MARKET, type MarketCode } from '@reeltor/listings/markets';
import { PhotoUpload } from './new/_photo-upload';
import { AmenitiesInput } from './_amenities-input';
import { useImportPhotosWait } from './_import-photos-wait';
import { LocationPicker, type LocationPickerLabels } from './_location-picker';
import { SubmitButton } from '@/components/submit-button';
import { Select, selectCls } from '@/components/select';
import {
  APP_BTN_PRIMARY,
  APP_BTN_SECONDARY,
  APP_EYEBROW,
  APP_INPUT,
} from '@/components/app-chrome';

const STATUSES = ['draft', 'active', 'pending', 'sold', 'rented', 'held'] as const;
const OPERATION_TYPES = ['sale', 'rent', 'temporary'] as const;
const PROPERTY_TYPES = ['apartment', 'house', 'ph', 'land', 'office', 'commercial', 'warehouse'] as const;
const CURRENCIES = ['USD', 'ARS', 'BRL', 'AED', 'MXN', 'EUR', 'GBP', 'COP', 'CLP', 'UYU', 'PEN'] as const;

/**
 * `current` first when the list lacks it: a select without a matching option
 * would show, and save, its first one.
 */
function currencyOptions(list: readonly string[], current: string | undefined): readonly string[] {
  return current && !list.includes(current) ? [current, ...list] : list;
}
const MARKETS = ['AR', 'BR', 'UAE', 'US', 'MX', 'ES', 'UK'] as const;

interface FormLabels {
  title: string;
  status: string;
  fields: {
    addressFull: string;
    addressPublicPart: string;
    priceCents: string;
    currency: string;
    market: string;
    beds: string;
    baths: string;
    m2: string;
    m2Covered: string;
    propertyType: string;
    neighborhood: string;
    parkingSpots: string;
    floor: string;
    age: string;
    orientation: string;
    disposition: string;
    operationType: string;
    monthlyRent: string;
    monthlyRentHint: string;
    descriptionLong: string;
    notes: string;
  };
  fees: Record<string, string>;
  /** Why a save was refused, by error code. */
  errors: Record<string, string>;
  perMonth: string;
  perYear: string;
  marketOptions: Record<string, string>;
  coordsHint?: string;
  locationPicker: LocationPickerLabels;
  placeholders?: {
    title?: string;
    addressFull?: string;
    addressPublicPart?: string;
    priceCents?: string;
    beds?: string;
    baths?: string;
    m2?: string;
    neighborhood?: string;
    floor?: string;
    age?: string;
    orientation?: string;
    disposition?: string;
    descriptionLong?: string;
    notes?: string;
  };
  sections: {
    basics: string;
    details: string;
    moreDetails: string;
    amenities: string;
    /** Create-only photo dropzone heading. Omitted on edit (MediaManager). */
    photos?: string;
    narrative: string;
  };
  required?: string;
  publicPrivateHint?: string;
  titleHint?: string;
  statusOptions: Record<(typeof STATUSES)[number], string>;
  operationTypeOptions: Record<(typeof OPERATION_TYPES)[number], string>;
  propertyTypeOptions: Record<(typeof PROPERTY_TYPES)[number], string>;
  amenityLabels: Record<string, string>;
  amenityAddCustom: string;
  /** Create-only. Edit uses MediaManager, so the editor page omits this bag. */
  photoUpload?: {
    dropHint: string;
    uploading: string;
    remove: string;
    tooLarge: string;
    unsupportedType: string;
    tooMany: string;
    uploadFailed: string;
  };
  save: string;
  createAndPublish?: string;
  importingPhotos?: string;
  saveAsDraft?: string;
  saving: string;
  cancel: string;
}

type FormSeed = Partial<Listing>;

interface ListingFormProps {
  action: SaveAction;
  labels: FormLabels;
  initial?: Listing | null;
  defaultValues?: FormSeed | null;
  mode: 'create' | 'edit';
  cancelHref: string;
  workspaceMarket?: MarketCode | null;
  /** Drives number grouping in the live price preview. */
  locale?: string;
}

function Field({
  label,
  htmlFor,
  required,
  requiredLabel,
  hint,
  children,
}: {
  label: string;
  htmlFor: string;
  required?: boolean;
  requiredLabel?: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label htmlFor={htmlFor} className="grid grid-cols-1 gap-1.5">
      <span className={`flex items-center justify-between ${APP_EYEBROW} text-neutral-400`}>
        <span>{label}</span>
        {required && (
          <span className="text-xs font-medium text-sand-200">
            {requiredLabel ?? '*'}
          </span>
        )}
      </span>
      {children}
      {hint && (
        <span className="text-xs leading-snug text-neutral-400">
          {hint}
        </span>
      )}
    </label>
  );
}

function Section({
  title,
  children,
}: {
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-5">
      {title && (
        <h2 className={`${APP_EYEBROW} text-sand-200`}>
          {title}
        </h2>
      )}
      <div className="space-y-5">{children}</div>
    </section>
  );
}

function CollapsibleSection({
  title,
  defaultOpen,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen ?? false);
  // Mount on first open, then only hide: unmounting on collapse would drop the
  // typed values from the form submission.
  const [mounted, setMounted] = useState(open);
  return (
    <section>
      <button
        type="button"
        onClick={() => {
          setMounted(true);
          setOpen((o) => !o);
        }}
        aria-expanded={open}
        className={`group flex w-full items-center justify-between gap-3 border-y border-white/[0.05] py-3 ${APP_EYEBROW} text-sand-200 transition hover:text-sand-100`}
      >
        <span>{title}</span>
        <CaretRight
          size={14}
          weight="bold"
          aria-hidden="true"
          className={`shrink-0 text-sand-200/70 transition-transform group-hover:text-sand-100 ${open ? 'rotate-90' : ''}`}
        />
      </button>
      {mounted && (
        <div hidden={!open} className={open ? 'mt-5 space-y-5' : undefined}>
          {children}
        </div>
      )}
    </section>
  );
}

const inputCls = APP_INPUT;

export function ListingForm({
  action,
  labels,
  initial,
  defaultValues,
  mode,
  cancelHref,
  workspaceMarket,
  locale = 'en',
}: ListingFormProps) {
  const ph = labels.placeholders ?? {};
  const req = labels.required;
  const seed: FormSeed | null =
    defaultValues || initial
      ? { ...(initial ?? {}), ...(defaultValues ?? {}) }
      : null;

  const [operationType, setOperationType] = useState<string>(
    seed?.operationType ?? '',
  );

  // L1: a market-less agent must inherit the product's DEFAULT_MARKET (AR —
  // m²/ARS), not a hardcoded US (ft²/USD) form that mislabels currency + area.
  const initialMarket = (seed?.market ?? workspaceMarket ?? DEFAULT_MARKET) as MarketCode;
  const initialProfile = getMarketProfile(initialMarket);
  const [market, setMarket] = useState<MarketCode>(initialMarket);
  const [currency, setCurrency] = useState<string>(
    // An import that found a price but no currency leaves it for the agent to say.
    seed?.currency || (seed?.priceCents != null ? '' : initialProfile.defaultCurrency),
  );
  // A price that came with its currency, or one the agent picked, outlives a
  // change of market.
  const currencyKnown = useRef(Boolean(seed?.currency) && seed?.priceCents != null);
  // Empty until typed in: the stored area then follows the unit of the market.
  const [areaTyped, setAreaTyped] = useState<{ m2?: string; m2Covered?: string }>({});
  // Mirror the raw price as a grouped figure ("ARS 24.500.000") so an extra
  // or missing zero on an eight-digit peso price is caught before saving.
  const [priceRaw, setPriceRaw] = useState<string>(
    seed?.priceCents != null ? String(seed.priceCents / 100) : '',
  );
  // Long form, easy to wander off half-way through: let the browser ask
  // before a reload/close discards edits.
  const { refusal, formProps } = useSaveForm(action);
  const [photosUploading, setPhotosUploading] = useState(false);
  const { waiting: importingPhotos } = useImportPhotosWait();

  const priceNumber = parseAmount(priceRaw);
  const pricePreview =
    priceRaw.trim() !== '' && Number.isFinite(priceNumber) && priceNumber > 0 && currency
      ? formatPrice(Math.round(priceNumber * 100), currency, locale)
      : null;
  const profile = getMarketProfile(market);
  const areaUnit = profile.areaUnit === 'sqft' ? 'ft²' : 'm²';

  // H7: area is stored in m². When the market uses imperial units the field is
  // labelled "(ft²)", so pre-fill the edit form with the value EXPRESSED in
  // ft² (m² × 10.7639104) — otherwise we'd show the raw m² number under a ft²
  // label. The submit action does the inverse conversion. Metric markets pass
  // the stored m² through unchanged.
  const areaToDisplay = (m2: number | null | undefined): number | '' => {
    if (m2 == null) return '';
    return profile.areaUnit === 'sqft' ? Math.round(m2 * M2_TO_SQFT) : m2;
  };

  const terminalStatus =
    operationType === 'rent' || operationType === 'temporary'
      ? 'rented'
      : 'sold';

  const hasMoreDetails = Boolean(
    seed?.parkingSpots || seed?.floor || seed?.age || seed?.orientation || seed?.disposition ||
      // A section that is never opened submits nothing, so an imported pin has
      // to be mounted to be saved on create.
      (mode === 'create' && seed?.lat != null),
  );
  const hasAmenities = Boolean(seed?.amenities && seed.amenities.length > 0);

  return (
    <form
      {...formProps}
      className="max-w-[680px] space-y-10"
    >
      <SaveRefused refusal={refusal} messages={labels.errors} fields={labels.fields} />
      {mode === 'create' && labels.photoUpload && labels.sections.photos && (
        <Section title={labels.sections.photos}>
          <PhotoUpload labels={labels.photoUpload} onBusyChange={setPhotosUploading} />
        </Section>
      )}

      <Section title={labels.sections.basics}>
        {/* Listings saved before titles were stored have none, so editing one
            must not demand it; the address stands in. */}
        <Field
          label={labels.title}
          htmlFor="title"
          required={mode === 'create'}
          requiredLabel={req}
          hint={labels.titleHint}
        >
          <input
            id="title"
            name="title"
            required={mode === 'create'}
            maxLength={200}
            placeholder={ph.title}
            defaultValue={
              seed?.title ?? (mode === 'create' ? (seed?.addressPublicPart ?? '') : '')
            }
            className={inputCls}
          />
        </Field>
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          <Field label={labels.fields.operationType} htmlFor="operationType">
            <Select
              wrapperClassName="w-full"
              id="operationType"
              name="operationType"
              value={operationType}
              onChange={(e) => setOperationType(e.target.value)}
              className={`${selectCls} bg-canvas`}
            >
              <option value="" className="bg-canvas">—</option>
              {OPERATION_TYPES.map((t) => (
                <option key={t} value={t} className="bg-canvas">
                  {labels.operationTypeOptions[t]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={labels.status} htmlFor="status">
            <Select
              wrapperClassName="w-full"
              id="status"
              name="status"
              // Default to active so a first listing is immediately usable by
              // the WhatsApp AI (listing-anchor only surfaces status='active').
              // Agents can still switch to draft for work-in-progress inventory.
              defaultValue={seed?.status ?? 'active'}
              className={`${selectCls} bg-canvas`}
            >
              {STATUSES.filter((s) => {
                if (s === 'sold') return terminalStatus === 'sold';
                if (s === 'rented') return terminalStatus === 'rented';
                return true;
              }).map((s) => (
                <option key={s} value={s} className="bg-canvas">
                  {labels.statusOptions[s]}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label={labels.fields.addressFull} htmlFor="addressFull" required requiredLabel={req}>
          <input
            id="addressFull"
            name="addressFull"
            required
            placeholder={ph.addressFull}
            defaultValue={seed?.addressFull ?? ''}
            className={inputCls}
          />
        </Field>
        <Field label={labels.fields.addressPublicPart} htmlFor="addressPublicPart">
          <input
            id="addressPublicPart"
            name="addressPublicPart"
            placeholder={ph.addressPublicPart}
            defaultValue={seed?.addressPublicPart ?? ''}
            className={inputCls}
          />
        </Field>
        <Field label={labels.fields.propertyType} htmlFor="propertyType">
          <Select
            wrapperClassName="w-full"
            id="propertyType"
            name="propertyType"
            defaultValue={seed?.propertyType ?? ''}
            className={`${selectCls} bg-canvas`}
          >
            <option value="" className="bg-canvas">—</option>
            {PROPERTY_TYPES.map((t) => (
              <option key={t} value={t} className="bg-canvas">
                {labels.propertyTypeOptions[t]}
              </option>
            ))}
          </Select>
        </Field>
        {/* Market selector */}
        <Field label={labels.fields.market} htmlFor="market">
          <Select
            wrapperClassName="w-full"
            id="market"
            name="market"
            value={market}
            onChange={(e) => {
              const next = e.target.value as MarketCode;
              setMarket(next);
              if (currency !== '' && !currencyKnown.current) {
                setCurrency(getMarketProfile(next).defaultCurrency);
              }
            }}
            className={`${selectCls} bg-canvas`}
          >
            {MARKETS.map((m) => (
              <option key={m} value={m} className="bg-canvas">
                {labels.marketOptions[m] ?? m}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-1 gap-5 md:grid-cols-[1fr_140px]">
          <Field
            label={operationType === 'rent' ? labels.fields.monthlyRent : labels.fields.priceCents}
            htmlFor="price"
            hint={
              pricePreview
                ? `${pricePreview}${operationType === 'rent' ? ` ${labels.perMonth}` : ''}`
                : operationType === 'rent'
                  ? labels.fields.monthlyRentHint
                  : undefined
            }
          >
            <input
              id="price"
              name="price"
              type="text"
              pattern={AMOUNT_PATTERN}
              inputMode="decimal"
              placeholder={ph.priceCents}
              defaultValue={seed?.priceCents != null ? seed.priceCents / 100 : ''}
              onChange={(e) => setPriceRaw(e.target.value)}
              className={inputCls}
            />
          </Field>
          <Field label={labels.fields.currency} htmlFor="currency">
            <Select
              wrapperClassName="w-full"
              id="currency"
              name="currency"
              required
              value={currency}
              onChange={(e) => {
                currencyKnown.current = true;
                setCurrency(e.target.value);
              }}
              className={`${selectCls} bg-canvas`}
            >
              {currency === '' && <option value="" className="bg-canvas">—</option>}
              {currencyOptions(CURRENCIES, currency).map((c) => (
                <option key={c} value={c} className="bg-canvas">{c}</option>
              ))}
            </Select>
          </Field>
        </div>
        {/* Market-driven fee inputs */}
        {profile.fees.map((def) => {
          const existing = (seed?.fees as Array<{key:string;amountCents:number;currency:string;cadence:string}> | undefined)?.find((f) => f.key === def.key);
          const cadenceLabel = def.cadence === 'annual' ? labels.perYear : labels.perMonth;
          const feeLabel = (labels.fees[def.key] ?? def.key) + ' ' + cadenceLabel;
          return (
            <div key={def.key} className="grid grid-cols-1 gap-5 md:grid-cols-[1fr_140px]">
              <Field label={feeLabel} htmlFor={`fee_${def.key}_amount`}>
                <input
                  id={`fee_${def.key}_amount`}
                  name={`fee_${def.key}_amount`}
                  type="text"
                  pattern={AMOUNT_PATTERN}
                  inputMode="decimal"
                  defaultValue={existing ? existing.amountCents / 100 : ''}
                  className={inputCls}
                />
              </Field>
              <Field label={labels.fields.currency} htmlFor={`fee_${def.key}_currency`}>
                <Select
                  wrapperClassName="w-full"
                  id={`fee_${def.key}_currency`}
                  name={`fee_${def.key}_currency`}
                  defaultValue={existing?.currency ?? profile.defaultCurrency}
                  className={`${selectCls} bg-canvas`}
                >
                  {currencyOptions(profile.priceCurrencies, existing?.currency).map((c) => (
                    <option key={c} value={c} className="bg-canvas">{c}</option>
                  ))}
                </Select>
              </Field>
            </div>
          );
        })}
      </Section>

      <Section title={labels.sections.details}>
        <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
          <Field label={labels.fields.beds} htmlFor="beds">
            <input id="beds" name="beds" type="number" min="0" placeholder={ph.beds} defaultValue={seed?.beds ?? ''} className={inputCls} />
          </Field>
          <Field label={labels.fields.baths} htmlFor="baths">
            <input id="baths" name="baths" type="number" min="0" step="0.5" placeholder={ph.baths} defaultValue={seed?.baths ?? ''} className={inputCls} />
          </Field>
          <Field label={`${labels.fields.m2} (${areaUnit})`} htmlFor="m2">
            <input id="m2" name="m2" type="number" min="0" step="any" placeholder={ph.m2} value={areaTyped.m2 ?? areaToDisplay(seed?.m2)} onChange={(e) => setAreaTyped({ ...areaTyped, m2: e.target.value })} className={inputCls} />
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          <Field label={`${labels.fields.m2Covered} (${areaUnit})`} htmlFor="m2Covered">
            <input id="m2Covered" name="m2Covered" type="number" min="0" step="any" value={areaTyped.m2Covered ?? areaToDisplay(seed?.m2Covered)} onChange={(e) => setAreaTyped({ ...areaTyped, m2Covered: e.target.value })} className={inputCls} />
          </Field>
          <Field label={labels.fields.neighborhood} htmlFor="neighborhood">
            <input id="neighborhood" name="neighborhood" placeholder={ph.neighborhood} defaultValue={seed?.neighborhood ?? ''} className={inputCls} />
          </Field>
        </div>
      </Section>

      <CollapsibleSection title={labels.sections.moreDetails} defaultOpen={hasMoreDetails}>
        <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
          <Field label={labels.fields.parkingSpots} htmlFor="parkingSpots">
            <input id="parkingSpots" name="parkingSpots" type="number" min="0" defaultValue={seed?.parkingSpots ?? ''} className={inputCls} />
          </Field>
          <Field label={labels.fields.floor} htmlFor="floor">
            <input id="floor" name="floor" placeholder={ph.floor} defaultValue={seed?.floor ?? ''} className={inputCls} />
          </Field>
          <Field label={labels.fields.age} htmlFor="age">
            <input id="age" name="age" placeholder={ph.age} defaultValue={seed?.age ?? ''} className={inputCls} />
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          <Field label={labels.fields.orientation} htmlFor="orientation">
            <input id="orientation" name="orientation" placeholder={ph.orientation} defaultValue={seed?.orientation ?? ''} className={inputCls} />
          </Field>
          <Field label={labels.fields.disposition} htmlFor="disposition">
            <input id="disposition" name="disposition" placeholder={ph.disposition} defaultValue={seed?.disposition ?? ''} className={inputCls} />
          </Field>
        </div>
        <div>
          {labels.coordsHint && (
            <p className="mb-3 text-xs text-neutral-400">{labels.coordsHint}</p>
          )}
          <LocationPicker
            initialLat={seed?.lat ?? null}
            initialLng={seed?.lng ?? null}
            market={market}
            labels={labels.locationPicker}
          />
        </div>
      </CollapsibleSection>

      <CollapsibleSection title={labels.sections.amenities} defaultOpen={hasAmenities}>
        <AmenitiesInput
          initial={seed?.amenities ?? []}
          presetLabels={labels.amenityLabels as Record<AmenityKey, string>}
          addCustomLabel={labels.amenityAddCustom}
        />
      </CollapsibleSection>

      <Section title={labels.sections.narrative}>
        <Field label={labels.fields.descriptionLong} htmlFor="descriptionLong">
          <textarea id="descriptionLong" name="descriptionLong" rows={4} placeholder={ph.descriptionLong} defaultValue={seed?.descriptionLong ?? ''} className={inputCls} />
        </Field>
        <Field label={labels.fields.notes} htmlFor="notes" hint={labels.publicPrivateHint}>
          <textarea id="notes" name="notes" rows={3} placeholder={ph.notes} defaultValue={seed?.notes ?? ''} className={inputCls} />
        </Field>
      </Section>

      {/* Sticky so the save is one tap away from any field; sits above the
          mobile bottom nav and returns to the flow on desktop. */}
      <div className="sticky bottom-[calc(60px+env(safe-area-inset-bottom))] z-10 -mx-1 flex flex-wrap items-center gap-3 border-t border-white/[0.06] bg-canvas/95 px-1 py-4 backdrop-blur-sm lg:static lg:bottom-auto lg:bg-transparent lg:pb-0 lg:pt-6 lg:backdrop-blur-none">
        {mode === 'create' ? (
          <CreateSubmitButtons
            publishLabel={labels.createAndPublish ?? labels.save}
            draftLabel={labels.saveAsDraft ?? labels.save}
            savingLabel={labels.saving}
            blocked={photosUploading || importingPhotos}
          />
        ) : (
          <SubmitButton
            pendingLabel={labels.saving}
            className={APP_BTN_PRIMARY}
          >
            {labels.save}
          </SubmitButton>
        )}
        <a
          href={cancelHref}
          className={APP_BTN_SECONDARY}
        >
          {labels.cancel}
        </a>
        {importingPhotos && labels.importingPhotos && (
          <p role="status" className="text-xs text-neutral-400">
            {labels.importingPhotos}
          </p>
        )}
      </div>
    </form>
  );
}

function CreateSubmitButtons({
  publishLabel,
  draftLabel,
  savingLabel,
  blocked,
}: {
  publishLabel: string;
  draftLabel: string;
  savingLabel: string;
  /** Photos are still uploading: submitting now would silently drop them. */
  blocked: boolean;
}) {
  const { pending } = useFormStatus();
  return (
    <>
      <button
        type="submit"
        name="intent"
        value="publish"
        disabled={pending || blocked}
        aria-busy={pending || blocked}
        className={APP_BTN_PRIMARY}
      >
        {pending ? savingLabel : publishLabel}
      </button>
      <button
        type="submit"
        name="intent"
        value="draft"
        disabled={pending || blocked}
        aria-busy={pending || blocked}
        className={APP_BTN_SECONDARY}
      >
        {pending ? savingLabel : draftLabel}
      </button>
    </>
  );
}
