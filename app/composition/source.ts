import { academicBundle } from "@orahako/bundle-academic"
import { platformBundle } from "@orahako/bundle-platform"
import { ysuBundle } from "@orahako/bundle-ysu"
import { composeBundles, type CompositionLayer, type CompositionSource } from "@orahako/sdk"
import { desktopSchedulePlugin, DESKTOP_SCHEDULE_CAPABILITY } from "./desktop-schedule"
import { appIdentity } from "./identity"
import { createDefaultPlugins } from "./plugins"

const appVersion = process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0"
const appBuild = process.env.NEXT_PUBLIC_APP_BUILD ?? "dev"
const basePath = process.env.NEXT_PUBLIC_APP_BASE_PATH ?? ""
const marketUrl = ysuBundle.market.indexUrl
const { name: appName, nameEn: appNameEn, deepLinkScheme } = appIdentity
const repoUrl = "https://github.com/Youwenqwq/orahako"
const schools = [{ id: "ysu", name: "燕山大学", nameEn: "Yanshan University" }] as const

export type DeploymentTarget = "native" | "edgeone-pwa" | "macos"

export const EDGEONE_PWA_DEPLOYMENT = "edgeone-pwa"

/** The EdgeOne and macOS packaging scripts explicitly select their deployment. */
export function resolveDeploymentTarget(
  configured: string | undefined = process.env.NEXT_PUBLIC_APP_DEPLOYMENT
): DeploymentTarget {
  return configured === EDGEONE_PWA_DEPLOYMENT || configured === "macos" ? configured : "native"
}

export interface DefaultCompositionOptions {
  readonly deployment?: DeploymentTarget
}

const deployment: CompositionLayer = {
  id: "orahako.default.deployment",
  plugins: [
    { id: "orahako.runtime.installer", config: { marketUrl, appVersion } },
    { id: "orahako.runtime.router", config: { basePath } },
    { id: "orahako.runtime.navigation", config: { fallbackHref: "/" } },
    {
      id: "orahako.analytics",
      config: {
        endpoint: "https://api.welain.com/ciallo/app",
        appId: "orahako",
        appVersion,
      },
    },
    {
      id: "orahako.announcement",
      config: { endpoint: "https://orahako.welain.com/api/announcement" },
    },
    {
      id: "orahako.updater",
      config: {
        currentVersion: appVersion,
        manifestUrl: "https://orahako.welain.com/api/version",
        mirrors: [{ label: "GitHub 直连", value: "" }],
        mirrorableOrigins: ["https://github.com"],
        basePath,
        enableServiceWorker: process.env.NODE_ENV === "production",
      },
    },
    { id: "orahako.runtime.native-lifecycle", config: { deepLinkScheme } },
    { id: "orahako.shell", config: { appName, appNameEn } },
    {
      id: "orahako.profile",
      config: {
        appName,
        appNameEn,
        copyright: `© ${new Date().getFullYear()} Youwenqwq`,
        appVersion,
        appBuild,
        repoUrl,
        repoLabel: "Youwenqwq/orahako",
        license: "GPL-3.0",
        iconUrl: `${basePath}/icon.svg`,
      },
    },
    {
      id: "orahako.auth-ui",
      config: { defaultLanding: academicBundle.defaults.landing },
    },
    {
      id: "orahako.schedule",
      config: {
        calendarFeedEndpoint: "https://orahako.welain.com/api/calendar",
        shareApiEndpoint: "https://orahako.welain.com/api/share",
        shareViewerBaseUrl: "https://orahako.welain.com/share",
      },
    },
    {
      id: "orahako.onboarding",
      config: {
        marketUrl,
        schools: schools.map(({ id, name, nameEn }) => ({
          id,
          name,
          nameEn,
          ...(id === ysuBundle.defaults.schoolId ? { builtin: true } : {}),
        })),
      },
    },
  ],
}

const edgeonePwaLayer: CompositionLayer = {
  id: "orahako.default.edgeone-pwa",
  plugins: [
    {
      insert: [{ id: "orahako.activation", config: { required: true } }],
    },
  ],
}
const macOSLayer: CompositionLayer = {
  id: "orahako.default.macos",
  plugins: [
    { id: "orahako.updater", disabled: true },
    { id: "orahako.runtime.native-lifecycle", disabled: true },
    { insert: [{ id: desktopSchedulePlugin.manifest.id, protected: true }] },
  ],
}

const macOSCapabilities = [
  "native.files@1",
  "notifications.core@1",
  "reminders.classes@1",
  DESKTOP_SCHEDULE_CAPABILITY,
] as const

export function createDefaultCompositionSource(
  options: DefaultCompositionOptions = {}
): CompositionSource {
  const deploymentTarget = options.deployment ?? resolveDeploymentTarget()
  const pwa = deploymentTarget === EDGEONE_PWA_DEPLOYMENT
  const macOS = deploymentTarget === "macos"
  const composition = composeBundles(
    "orahako.default",
    [platformBundle, academicBundle, ysuBundle],
    pwa ? [deployment, edgeonePwaLayer] : macOS ? [deployment, macOSLayer] : [deployment]
  )
  const plugins = createDefaultPlugins({ activation: pwa })
  return {
    appVersion,
    appBuild,
    composition: macOS ? { ...composition, nativeCapabilities: macOSCapabilities } : composition,
    plugins: macOS ? [...plugins, desktopSchedulePlugin] : plugins,
  }
}

export const defaultCompositionSource = createDefaultCompositionSource()
