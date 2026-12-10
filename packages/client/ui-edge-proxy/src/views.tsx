import { ShieldAlert, X } from "lucide-react"
import type { DerivedComponentProps, SlotComponent } from "@orahako/sdk"
import { Button } from "@orahako/ui-primitives"
import type { EdgeProxyDictionary } from "./dictionary"
import { EdgeProxyForm, type EdgeProxyVerifyResult } from "./form"
import type { EdgeProxyStore } from "./store"

export interface EdgeProxyOnboardingOwner {
  readonly preview: boolean
  readonly next: () => void
  readonly skip: () => void
}

export interface EdgeProxyCommonInject {
  readonly builtinEndpoint: string
  readonly docsUrl: string
  readonly verifyProxy: (endpoint: string, token: string) => Promise<EdgeProxyVerifyResult>
}

export interface EdgeProxyBannerInject {
  readonly openSettings: () => void
}

export type EdgeProxyOnboardingProps = DerivedComponentProps<
  EdgeProxyOnboardingOwner,
  EdgeProxyDictionary,
  undefined,
  EdgeProxyStore,
  EdgeProxyCommonInject
>

export const EdgeProxyOnboardingStep: SlotComponent<EdgeProxyOnboardingProps> = (props) => {
  const { t, useStore, actions, preview, next, skip, builtinEndpoint, docsUrl, verifyProxy } = props
  const mode = useStore((state) => state.mode)
  const endpoint = useStore((state) => state.endpoint)
  const token = useStore((state) => state.token)
  const lastAuthError = useStore((state) => state.lastAuthError)

  return (
    <EdgeProxyForm
      variant="onboarding"
      t={t}
      initialMode={mode}
      initialEndpoint={endpoint}
      initialToken={token}
      lastAuthError={lastAuthError}
      builtinEndpoint={builtinEndpoint}
      docsUrl={docsUrl}
      preview={preview}
      verifyProxy={verifyProxy}
      onSave={(payload) => actions.saveConfig(payload)}
      onSuccess={next}
      onSkip={skip}
    />
  )
}

export type EdgeProxySettingsProps = DerivedComponentProps<
  Record<string, never>,
  EdgeProxyDictionary,
  undefined,
  EdgeProxyStore,
  EdgeProxyCommonInject
>

export const EdgeProxySettings: SlotComponent<EdgeProxySettingsProps> = (props) => {
  const { t, useStore, actions, builtinEndpoint, docsUrl, verifyProxy } = props
  const mode = useStore((state) => state.mode)
  const endpoint = useStore((state) => state.endpoint)
  const token = useStore((state) => state.token)
  const lastAuthError = useStore((state) => state.lastAuthError)

  return (
    <div className="rounded-2xl bg-card p-5 shadow-xs">
      <EdgeProxyForm
        variant="settings"
        t={t}
        initialMode={mode}
        initialEndpoint={endpoint}
        initialToken={token}
        lastAuthError={lastAuthError}
        builtinEndpoint={builtinEndpoint}
        docsUrl={docsUrl}
        verifyProxy={verifyProxy}
        onSave={(payload) => actions.saveConfig(payload)}
        onClear={() => actions.clearConfig()}
      />
    </div>
  )
}

export type EdgeProxyAuthBannerProps = DerivedComponentProps<
  Record<string, never>,
  EdgeProxyDictionary,
  undefined,
  EdgeProxyStore,
  EdgeProxyBannerInject
>

export const EdgeProxyAuthBanner: SlotComponent<EdgeProxyAuthBannerProps> = (props) => {
  const { t, useStore, actions, openSettings } = props
  const lastAuthError = useStore((state) => state.lastAuthError)

  if (!lastAuthError) return null

  return (
    <div
      role="alert"
      data-edge-proxy-auth-banner=""
      className="mx-auto mb-3 flex w-full max-w-4xl items-center justify-between gap-3 rounded-2xl bg-destructive/10 px-4 py-2.5 text-sm text-destructive"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <ShieldAlert className="size-4 shrink-0" />
        <div className="min-w-0">
          <p className="leading-snug font-medium">{t("bannerAuthTitle")}</p>
          <p className="truncate text-xs opacity-90">{t("bannerAuthDesc")}</p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={openSettings}
          className="h-8 rounded-lg border-destructive/30 bg-background/80 text-destructive hover:bg-destructive/10"
        >
          {t("bannerConfigureAction")}
        </Button>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label={t("bannerDismiss")}
          onClick={() => actions.clearAuthError()}
          className="size-8 rounded-lg text-destructive/80 hover:bg-destructive/10 hover:text-destructive"
        >
          <X className="size-4" />
        </Button>
      </div>
    </div>
  )
}
