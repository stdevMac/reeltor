'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { signIn } from 'next-auth/react';
import { useTranslations } from 'next-intl';
import { Check, Circle, ArrowRight, ArrowLeft, Sparkle } from '@phosphor-icons/react';

interface SetupDefaults {
  productName: string;
  companyName: string;
  brandColor: string;
  logoUrl: string;
}

type LlmPresetId = 'none' | 'ollama' | 'gemini' | 'groq' | 'openrouter';

const LLM_PRESETS: Array<{
  id: LlmPresetId;
  labelKey: string;
  badgeKey: string;
  baseUrl: string;
  defaultModel: string;
  needsKey: boolean;
  keyUrl?: string;
}> = [
  {
    id: 'none',
    labelKey: 'presets.skipLabel',
    badgeKey: 'presets.deterministicBadge',
    baseUrl: '',
    defaultModel: '',
    needsKey: false,
  },
  {
    id: 'ollama',
    labelKey: 'presets.ollamaLabel',
    badgeKey: 'presets.localBadge',
    baseUrl: 'http://ollama:11434/v1',
    defaultModel: 'llama3.2',
    needsKey: false,
  },
  {
    id: 'gemini',
    labelKey: 'presets.geminiLabel',
    badgeKey: 'presets.freeTierBadge',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.0-flash',
    needsKey: true,
    keyUrl: 'https://aistudio.google.com/apikey',
  },
  {
    id: 'groq',
    labelKey: 'presets.groqLabel',
    badgeKey: 'presets.freeTierBadge',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    needsKey: true,
    keyUrl: 'https://console.groq.com/keys',
  },
  {
    id: 'openrouter',
    labelKey: 'presets.openrouterLabel',
    badgeKey: 'presets.paygBadge',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'google/gemini-2.0-flash-001',
    needsKey: true,
    keyUrl: 'https://openrouter.ai/keys',
  },
];

const COMMON_WEAK = new Set([
  'password1234',
  'password12345',
  'password123456',
  'changeme1234',
  'admin1234567',
  '123456789012',
  'qwertyuiop12',
  'defaultpassword',
  'reeltoradmin',
  'realtoradmin',
]);

function checkPasswordRules(pw: string) {
  const lenOk = pw.length >= 12;
  const distinctCount = new Set(pw).size;
  const distinctOk = distinctCount >= 5;
  const notCommon =
    pw.length > 0 &&
    !COMMON_WEAK.has(pw.trim().toLowerCase()) &&
    !/^(changeme|placeholder|replace[_-]me)/i.test(pw.trim());
  return {
    lenOk,
    distinctCount,
    distinctOk,
    notCommon,
    allOk: lenOk && distinctOk && notCommon,
  };
}

export function SetupWizard({
  locale,
  settingsLocked,
  defaults,
}: {
  locale: string;
  settingsLocked: boolean;
  defaults: SetupDefaults;
}) {
  const router = useRouter();
  const t = useTranslations('setup');
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);

  // Step 1: Admin Account
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [emailTouched, setEmailTouched] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  // Step 2: Agency Branding
  const [productName, setProductName] = useState(defaults.productName || 'Realtor');
  const [companyName, setCompanyName] = useState(defaults.companyName || '');
  const [brandColor, setBrandColor] = useState(defaults.brandColor || '#d4b896');
  const [logoUrl, setLogoUrl] = useState(defaults.logoUrl || '');

  // Step 3: Optional Integrations
  const [llmPreset, setLlmPreset] = useState<LlmPresetId>('none');
  const [llmBaseUrl, setLlmBaseUrl] = useState('');
  const [llmApiKey, setLlmApiKey] = useState('');
  const [llmModel, setLlmModel] = useState('');

  const [emailProvider, setEmailProvider] = useState<'log' | 'smtp'>('log');
  const [smtpHost, setSmtpHost] = useState('');
  const [smtpPort, setSmtpPort] = useState('587');
  const [smtpUser, setSmtpUser] = useState('');
  const [smtpPass, setSmtpPass] = useState('');
  const [emailFrom, setEmailFrom] = useState('');

  const [telegramToken, setTelegramToken] = useState('');

  // Submit state
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const pwRules = checkPasswordRules(password);
  const passwordsMatch = password.length > 0 && password === confirmPassword;
  const step1Valid = emailValid && pwRules.allOk && passwordsMatch;

  const activePreset = LLM_PRESETS.find((p) => p.id === llmPreset);
  // Skip saving LLM_BASE_URL/LLM_MODEL when a key-requiring preset has no API key
  // so instance-config's capabilities.ai does not falsely report AI as enabled.
  const llmWillSave =
    llmPreset !== 'none' &&
    (!activePreset?.needsKey || llmApiKey.trim().length > 0);

  function applyLlmPreset(id: LlmPresetId) {
    setLlmPreset(id);
    const preset = LLM_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    setLlmBaseUrl(preset.baseUrl);
    setLlmModel(preset.defaultModel);
    if (!preset.needsKey) setLlmApiKey('');
  }

  function buildSettingsPayload(): Record<string, string | null> {
    if (settingsLocked) return {};
    const out: Record<string, string | null> = {};
    if (productName.trim()) out.PRODUCT_NAME = productName.trim();
    if (companyName.trim()) out.COMPANY_NAME = companyName.trim();
    if (brandColor.trim()) out.BRAND_COLOR = brandColor.trim();
    if (logoUrl.trim()) out.LOGO_URL = logoUrl.trim();

    if (llmWillSave) {
      if (llmBaseUrl.trim()) out.LLM_BASE_URL = llmBaseUrl.trim();
      if (llmApiKey.trim()) out.LLM_API_KEY = llmApiKey.trim();
      if (llmModel.trim()) out.LLM_MODEL = llmModel.trim();
    }

    if (emailProvider === 'smtp' && smtpHost.trim()) {
      out.EMAIL_PROVIDER = 'smtp';
      out.SMTP_HOST = smtpHost.trim();
      if (smtpPort.trim()) out.SMTP_PORT = smtpPort.trim();
      if (smtpUser.trim()) out.SMTP_USER = smtpUser.trim();
      if (smtpPass.trim()) out.SMTP_PASS = smtpPass.trim();
      if (emailFrom.trim()) out.EMAIL_FROM = emailFrom.trim();
    }

    if (telegramToken.trim()) {
      out.TELEGRAM_BOT_TOKEN = telegramToken.trim();
    }

    return out;
  }

  function mapSetupError(code?: string, message?: string): string {
    if (message && !/^[a-z0-9_]+$/.test(message)) return message;
    switch (code) {
      case 'already_initialized':
        return t('errors.alreadyInitialized');
      case 'invalid_email':
        return t('errors.invalidEmail');
      case 'weak_password':
        return t('errors.passwordTooWeak');
      case 'rate_limited':
        return t('errors.rateLimited');
      case 'invalid_input':
        return t('errors.invalidInput');
      default:
        return t('errors.submitFailed');
    }
  }

  async function handleLaunch(e?: React.FormEvent) {
    e?.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const normalizedLocale =
        locale === 'es-AR' || locale === 'pt-BR' || locale === 'en' ? locale : 'en';
      const settings = buildSettingsPayload();

      const res = await fetch('/api/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          password,
          name: name.trim() || undefined,
          brandName: companyName.trim() || productName.trim() || undefined,
          locale: normalizedLocale,
          settings: Object.keys(settings).length > 0 ? settings : undefined,
        }),
      });

      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          message?: string;
        };
        if (res.status === 404) {
          router.replace(`/${locale}/sign-in`);
          return;
        }
        setError(mapSetupError(data.error, data.message));
        setSubmitting(false);
        return;
      }

      const signInRes = await signIn('credentials', {
        email: email.trim().toLowerCase(),
        password,
        redirect: false,
      });

      if (signInRes?.error) {
        router.replace(`/${locale}/sign-in`);
        return;
      }

      router.replace(`/${locale}/app`);
      router.refresh();
    } catch {
      setError(t('errors.networkError'));
      setSubmitting(false);
    }
  }

  const steps = [
    { num: 1 as const, label: t('steps.welcome') },
    { num: 2 as const, label: t('steps.branding') },
    { num: 3 as const, label: t('steps.integrations') },
    { num: 4 as const, label: t('steps.ready') },
  ];

  const displayBrand = productName.trim() || defaults.productName || 'Realtor';

  return (
    <div className="space-y-8">
      <header className="space-y-3">
        <span className="inline-flex items-center gap-2 rounded-full border border-sand-300/25 bg-sand-300/[0.06] px-3 py-1 font-mono text-[11px] uppercase tracking-[0.16em] text-sand-200">
          <Sparkle size={14} weight="fill" aria-hidden="true" />
          {t('badge')}
        </span>
        <h1 className="font-display text-[32px] font-semibold leading-[1.1] tracking-tight text-neutral-50 md:text-[38px]">
          {t('welcome.title', { brand: displayBrand })}
        </h1>
        <p className="text-[15px] leading-relaxed text-neutral-400">
          {t('welcome.subtitle')}
        </p>
      </header>

      {/* Progress Stepper */}
      <nav aria-label={t('wizard.stepsAria')} className="grid grid-cols-4 gap-2">
        {steps.map((s) => {
          const done = step > s.num;
          const active = step === s.num;
          return (
            <div
              key={s.num}
              className={`rounded-xl border px-3 py-2.5 text-[12px] transition ${
                active
                  ? 'border-sand-300/50 bg-sand-300/[0.08] text-sand-100'
                  : done
                    ? 'border-emerald-400/25 bg-emerald-400/[0.05] text-emerald-200'
                    : 'border-white/[0.06] bg-white/[0.015] text-neutral-500'
              }`}
            >
              <div className="flex items-center gap-1.5 font-mono text-[10.5px] uppercase tracking-[0.14em]">
                {done ? <Check size={12} weight="bold" /> : <span>0{s.num}</span>}
              </div>
              <div className="mt-0.5 truncate font-medium">{s.label}</div>
            </div>
          );
        })}
      </nav>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-4 py-3 text-[13.5px] text-rose-100"
        >
          {error}
        </div>
      )}

      <div className="rounded-2xl border border-white/[0.08] bg-white/[0.02] p-6 md:p-8">
        {/* STEP 1 */}
        {step === 1 && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setEmailTouched(true);
              if (step1Valid) setStep(2);
            }}
            className="space-y-5"
          >
            <div>
              <h2 className="font-display text-[22px] font-medium text-neutral-50">
                {t('wizard.step1Title')}
              </h2>
              <p className="mt-1 text-[13.5px] text-neutral-400">
                {t('wizard.step1Subtitle')}
              </p>
            </div>

            <div className="space-y-4">
              <div>
                <label htmlFor="setup-name" className="block text-[13px] font-medium text-neutral-300">
                  {t('welcome.nameLabel')}
                </label>
                <input
                  id="setup-name"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t('welcome.namePlaceholder')}
                  autoComplete="name"
                  className="mt-1.5 w-full rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-[14.5px] text-neutral-50 placeholder:text-neutral-500 outline-none focus:border-sand-300/50"
                />
              </div>

              <div>
                <label htmlFor="setup-email" className="block text-[13px] font-medium text-neutral-300">
                  {t('welcome.emailLabel')}
                </label>
                <input
                  id="setup-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  onBlur={() => setEmailTouched(true)}
                  placeholder={t('welcome.emailPlaceholder')}
                  autoComplete="email"
                  className="mt-1.5 w-full rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-[14.5px] text-neutral-50 placeholder:text-neutral-500 outline-none focus:border-sand-300/50"
                />
                {emailTouched && email.trim().length > 0 && !emailValid && (
                  <p role="alert" className="mt-1.5 text-[12px] text-rose-300">
                    {t('errors.invalidEmail')}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="setup-password" className="block text-[13px] font-medium text-neutral-300">
                  {t('welcome.passwordLabel')}
                </label>
                <input
                  id="setup-password"
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="new-password"
                  placeholder={t('welcome.passwordPlaceholder')}
                  className="mt-1.5 w-full rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-[14.5px] text-neutral-50 placeholder:text-neutral-500 outline-none focus:border-sand-300/50"
                />
                <ul className="mt-2.5 space-y-1 text-[12.5px]">
                  <li className={`flex items-center gap-2 ${pwRules.lenOk ? 'text-emerald-300' : 'text-neutral-400'}`}>
                    {pwRules.lenOk ? <Check size={14} weight="bold" /> : <Circle size={12} />}
                    {t('wizard.ruleLength', { count: password.length })}
                  </li>
                  <li className={`flex items-center gap-2 ${pwRules.distinctOk ? 'text-emerald-300' : 'text-neutral-400'}`}>
                    {pwRules.distinctOk ? <Check size={14} weight="bold" /> : <Circle size={12} />}
                    {t('wizard.ruleDistinct', { count: pwRules.distinctCount })}
                  </li>
                  <li className={`flex items-center gap-2 ${pwRules.notCommon ? 'text-emerald-300' : 'text-neutral-400'}`}>
                    {pwRules.notCommon ? <Check size={14} weight="bold" /> : <Circle size={12} />}
                    {t('wizard.ruleNotCommon')}
                  </li>
                </ul>
              </div>

              <div>
                <label htmlFor="setup-confirm" className="block text-[13px] font-medium text-neutral-300">
                  {t('welcome.confirmPasswordLabel')}
                </label>
                <input
                  id="setup-confirm"
                  type="password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder={t('welcome.confirmPasswordPlaceholder')}
                  autoComplete="new-password"
                  className="mt-1.5 w-full rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-[14.5px] text-neutral-50 placeholder:text-neutral-500 outline-none focus:border-sand-300/50"
                />
                {confirmPassword.length > 0 && !passwordsMatch && (
                  <p role="alert" className="mt-1.5 text-[12px] text-rose-300">
                    {t('errors.passwordMismatch')}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 pt-2">
              {!step1Valid && (email.length > 0 || password.length > 0) ? (
                <p className="text-[12px] text-neutral-400">
                  {!emailValid
                    ? t('errors.invalidEmail')
                    : !pwRules.allOk
                      ? t('welcome.passwordHint')
                      : t('errors.passwordMismatch')}
                </p>
              ) : (
                <span />
              )}
              <button
                type="submit"
                disabled={!step1Valid}
                className="inline-flex shrink-0 items-center gap-2 rounded-full bg-sand-200 px-5 py-2.5 text-[14px] font-medium text-neutral-950 transition hover:bg-sand-100 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {t('welcome.continueCta')}
                <ArrowRight size={16} weight="bold" />
              </button>
            </div>
          </form>
        )}

        {/* STEP 2 */}
        {step === 2 && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setStep(3);
            }}
            className="space-y-5"
          >
            <div>
              <h2 className="font-display text-[22px] font-medium text-neutral-50">
                {t('branding.title')}
              </h2>
              <p className="mt-1 text-[13.5px] text-neutral-400">
                {t('branding.subtitle')}
              </p>
            </div>

            {settingsLocked && (
              <div className="rounded-xl border border-amber-400/25 bg-amber-400/[0.06] px-4 py-3 text-[13px] text-amber-100">
                {t('wizard.settingsLockedNotice')}
              </div>
            )}

            <div className="space-y-4">
              <div>
                <label htmlFor="setup-product" className="block text-[13px] font-medium text-neutral-300">
                  {t('branding.productNameLabel')}
                </label>
                <input
                  id="setup-product"
                  type="text"
                  disabled={settingsLocked}
                  value={productName}
                  onChange={(e) => setProductName(e.target.value)}
                  placeholder={t('branding.productNamePlaceholder')}
                  className="mt-1.5 w-full rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-[14.5px] text-neutral-50 outline-none focus:border-sand-300/50 disabled:opacity-50"
                />
              </div>

              <div>
                <label htmlFor="setup-company" className="block text-[13px] font-medium text-neutral-300">
                  {t('branding.companyNameLabel')}
                </label>
                <input
                  id="setup-company"
                  type="text"
                  disabled={settingsLocked}
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                  placeholder={t('branding.companyNamePlaceholder')}
                  className="mt-1.5 w-full rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-[14.5px] text-neutral-50 placeholder:text-neutral-500 outline-none focus:border-sand-300/50 disabled:opacity-50"
                />
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="setup-color" className="block text-[13px] font-medium text-neutral-300">
                    {t('branding.brandColorLabel')}
                  </label>
                  <div className="mt-1.5 flex items-center gap-2.5">
                    <input
                      type="color"
                      disabled={settingsLocked}
                      aria-label={t('branding.brandColorLabel')}
                      value={/^#[0-9a-f]{6}$/i.test(brandColor) ? brandColor : '#d4b896'}
                      onChange={(e) => setBrandColor(e.target.value)}
                      className="h-10 w-12 cursor-pointer rounded-lg border border-white/15 bg-transparent p-0.5"
                    />
                    <input
                      id="setup-color"
                      type="text"
                      disabled={settingsLocked}
                      value={brandColor}
                      onChange={(e) => setBrandColor(e.target.value)}
                      placeholder="#d4b896"
                      className="flex-1 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 font-mono text-[13.5px] text-neutral-100 outline-none focus:border-sand-300/50 disabled:opacity-50"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="setup-logo" className="block text-[13px] font-medium text-neutral-300">
                    {t('branding.logoUrlLabel')}
                  </label>
                  <input
                    id="setup-logo"
                    type="url"
                    disabled={settingsLocked}
                    value={logoUrl}
                    onChange={(e) => setLogoUrl(e.target.value)}
                    placeholder="https://example.com/logo.svg"
                    className="mt-1.5 w-full rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-[14px] text-neutral-50 placeholder:text-neutral-500 outline-none focus:border-sand-300/50 disabled:opacity-50"
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/15 px-4 py-2 text-[13.5px] text-neutral-300 hover:border-white/30 hover:text-neutral-100"
              >
                <ArrowLeft size={15} /> {t('integrations.backCta')}
              </button>
              <button
                type="submit"
                className="inline-flex items-center gap-2 rounded-full bg-sand-200 px-5 py-2.5 text-[14px] font-medium text-neutral-950 transition hover:bg-sand-100"
              >
                {t('branding.continueCta')} <ArrowRight size={16} weight="bold" />
              </button>
            </div>
          </form>
        )}

        {/* STEP 3 */}
        {step === 3 && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setStep(4);
            }}
            className="space-y-6"
          >
            <div>
              <h2 className="font-display text-[22px] font-medium text-neutral-50">
                {t('integrations.title')}
              </h2>
              <p className="mt-1 text-[13.5px] text-neutral-400">
                {t('integrations.subtitle')}
              </p>
            </div>

            {/* AI / LLM */}
            <fieldset className="space-y-3 rounded-xl border border-white/[0.07] bg-white/[0.015] p-4">
              <legend className="px-1 font-mono text-[11px] uppercase tracking-[0.14em] text-sand-300">
                {t('integrations.llmTitle')}
              </legend>
              <div className="flex flex-wrap gap-2">
                {LLM_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    disabled={settingsLocked}
                    onClick={() => applyLlmPreset(p.id)}
                    className={`rounded-full border px-3 py-1.5 text-[12.5px] transition ${
                      llmPreset === p.id
                        ? 'border-sand-300/60 bg-sand-300/15 text-sand-100'
                        : 'border-white/10 bg-white/[0.02] text-neutral-300 hover:border-white/25'
                    }`}
                  >
                    {t(p.labelKey as 'presets.skipLabel')}{' '}
                    <span className="ml-1 font-mono text-[10px] opacity-75">
                      {t(p.badgeKey as 'presets.localBadge')}
                    </span>
                  </button>
                ))}
              </div>

              {llmPreset !== 'none' && (
                <div className="grid gap-3 pt-2 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <label className="block text-[12px] text-neutral-400">
                      {t('integrations.llmBaseUrlLabel')}
                    </label>
                    <input
                      type="url"
                      value={llmBaseUrl}
                      onChange={(e) => setLlmBaseUrl(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 font-mono text-[13px] text-neutral-100"
                    />
                    {llmPreset === 'ollama' && (
                      <p className="mt-1.5 text-[11.5px] text-neutral-400">
                        {t('wizard.ollamaHostHint')}
                      </p>
                    )}
                  </div>
                  <div>
                    <div className="flex items-center justify-between">
                      <label className="text-[12px] text-neutral-400">
                        {t('integrations.llmApiKeyLabel')}{' '}
                        {activePreset?.needsKey ? '' : t('wizard.optionalSuffix')}
                      </label>
                      {activePreset?.keyUrl && (
                        <a
                          href={activePreset.keyUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[11.5px] text-sand-300 hover:underline"
                        >
                          {t('wizard.getKeyCta')} ↗
                        </a>
                      )}
                    </div>
                    <input
                      type="password"
                      value={llmApiKey}
                      onChange={(e) => setLlmApiKey(e.target.value)}
                      placeholder="sk-..."
                      className="mt-1 w-full rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 font-mono text-[13px] text-neutral-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] text-neutral-400">
                      {t('integrations.llmModelLabel')}
                    </label>
                    <input
                      type="text"
                      value={llmModel}
                      onChange={(e) => setLlmModel(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 font-mono text-[13px] text-neutral-100"
                    />
                  </div>
                  {activePreset?.needsKey && !llmApiKey.trim() && (
                    <p className="sm:col-span-2 text-[12px] text-amber-200/90">
                      {t('wizard.missingApiKeyHint')}
                    </p>
                  )}
                </div>
              )}
            </fieldset>

            {/* Email */}
            <fieldset className="space-y-3 rounded-xl border border-white/[0.07] bg-white/[0.015] p-4">
              <legend className="px-1 font-mono text-[11px] uppercase tracking-[0.14em] text-sand-300">
                {t('integrations.emailTitle')}
              </legend>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setEmailProvider('log')}
                  className={`rounded-full border px-3 py-1.5 text-[12.5px] ${
                    emailProvider === 'log'
                      ? 'border-sand-300/60 bg-sand-300/15 text-sand-100'
                      : 'border-white/10 text-neutral-300'
                  }`}
                >
                  {t('wizard.emailConsoleLog')}
                </button>
                <button
                  type="button"
                  disabled={settingsLocked}
                  onClick={() => setEmailProvider('smtp')}
                  className={`rounded-full border px-3 py-1.5 text-[12.5px] ${
                    emailProvider === 'smtp'
                      ? 'border-sand-300/60 bg-sand-300/15 text-sand-100'
                      : 'border-white/10 text-neutral-300'
                  }`}
                >
                  {t('wizard.emailSmtpServer')}
                </button>
              </div>
              {emailProvider === 'smtp' && (
                <div className="grid gap-3 pt-1 sm:grid-cols-2">
                  <input
                    type="text"
                    placeholder={t('wizard.smtpHostPlaceholder')}
                    value={smtpHost}
                    onChange={(e) => setSmtpHost(e.target.value)}
                    className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-[13px] text-neutral-100"
                  />
                  <input
                    type="text"
                    placeholder={t('wizard.smtpPortPlaceholder')}
                    value={smtpPort}
                    onChange={(e) => setSmtpPort(e.target.value)}
                    className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-[13px] text-neutral-100"
                  />
                  <input
                    type="text"
                    placeholder={t('wizard.smtpUserPlaceholder')}
                    value={smtpUser}
                    onChange={(e) => setSmtpUser(e.target.value)}
                    className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-[13px] text-neutral-100"
                  />
                  <input
                    type="password"
                    placeholder={t('wizard.smtpPassPlaceholder')}
                    value={smtpPass}
                    onChange={(e) => setSmtpPass(e.target.value)}
                    className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-[13px] text-neutral-100"
                  />
                  <input
                    type="text"
                    placeholder={t('wizard.emailFromPlaceholder')}
                    value={emailFrom}
                    onChange={(e) => setEmailFrom(e.target.value)}
                    className="sm:col-span-2 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-[13px] text-neutral-100"
                  />
                </div>
              )}
            </fieldset>

            {/* Telegram */}
            <fieldset className="space-y-2 rounded-xl border border-white/[0.07] bg-white/[0.015] p-4">
              <legend className="px-1 font-mono text-[11px] uppercase tracking-[0.14em] text-sand-300">
                {t('integrations.telegramTitle')}
              </legend>
              <input
                type="password"
                disabled={settingsLocked}
                value={telegramToken}
                onChange={(e) => setTelegramToken(e.target.value)}
                placeholder={t('wizard.telegramPlaceholder')}
                className="w-full rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 font-mono text-[13px] text-neutral-100 placeholder:text-neutral-500"
              />
            </fieldset>

            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                onClick={() => setStep(2)}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/15 px-4 py-2 text-[13.5px] text-neutral-300 hover:border-white/30 hover:text-neutral-100"
              >
                <ArrowLeft size={15} /> {t('integrations.backCta')}
              </button>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    applyLlmPreset('none');
                    setEmailProvider('log');
                    setTelegramToken('');
                    setStep(4);
                  }}
                  className="text-[13px] text-neutral-400 hover:text-neutral-200"
                >
                  {t('integrations.skipCta')}
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-2 rounded-full bg-sand-200 px-5 py-2.5 text-[14px] font-medium text-neutral-950 transition hover:bg-sand-100"
                >
                  {t('integrations.continueCta')} <ArrowRight size={16} weight="bold" />
                </button>
              </div>
            </div>
          </form>
        )}

        {/* STEP 4 */}
        {step === 4 && (
          <form onSubmit={handleLaunch} className="space-y-6">
            <div>
              <h2 className="font-display text-[22px] font-medium text-neutral-50">
                {t('ready.title', { brand: displayBrand })}
              </h2>
              <p className="mt-1 text-[13.5px] text-neutral-400">
                {t('ready.subtitle')}
              </p>
            </div>

            <dl className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.08] bg-white/[0.015] text-[13.5px]">
              <div className="flex justify-between gap-4 px-4 py-3">
                <dt className="text-neutral-400">{t('ready.summaryAdmin')}</dt>
                <dd className="font-medium text-neutral-100">{email}</dd>
              </div>
              <div className="flex justify-between gap-4 px-4 py-3">
                <dt className="text-neutral-400">{t('ready.summaryBrand')}</dt>
                <dd className="font-medium text-neutral-100">
                  {displayBrand}
                  {companyName ? ` · ${companyName}` : ''}
                </dd>
              </div>
              <div className="flex justify-between gap-4 px-4 py-3">
                <dt className="text-neutral-400">{t('ready.summaryStorage')}</dt>
                <dd className="text-emerald-300">{t('wizard.summaryLocalStack')}</dd>
              </div>
              <div className="flex justify-between gap-4 px-4 py-3">
                <dt className="text-neutral-400">{t('integrations.llmTitle')}</dt>
                <dd className="text-neutral-200">
                  {!llmWillSave
                    ? t('wizard.summaryDeterministicAi')
                    : `${activePreset ? t(activePreset.labelKey as 'presets.ollamaLabel') : llmPreset} (${llmModel || 'default'})`}
                </dd>
              </div>
              <div className="flex justify-between gap-4 px-4 py-3">
                <dt className="text-neutral-400">{t('ready.summaryMessaging')}</dt>
                <dd className="text-neutral-200">
                  {emailProvider === 'smtp' && smtpHost
                    ? `SMTP (${smtpHost})`
                    : t('wizard.emailConsoleLogShort')}
                  {' · '}
                  {t('wizard.summaryWebChat')}
                  {telegramToken ? ' + Telegram' : ''}
                </dd>
              </div>
            </dl>

            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setStep(3)}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/15 px-4 py-2 text-[13.5px] text-neutral-300 hover:border-white/30 hover:text-neutral-100 disabled:opacity-50"
              >
                <ArrowLeft size={15} /> {t('integrations.backCta')}
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-2 rounded-full bg-sand-200 px-6 py-2.5 text-[14px] font-semibold text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.6)] transition hover:bg-sand-100 disabled:opacity-50"
              >
                {submitting ? t('wizard.launching') : `${t('ready.launchCta')} →`}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
