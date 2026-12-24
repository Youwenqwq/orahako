import { useState } from "react"
import { ChevronRight, CloudOff, LogIn, LogOut, RefreshCw, TriangleAlert } from "lucide-react"
import { toast } from "sonner"
import type {
  ProviderRuntimeSnapshot,
  QueryActivitySnapshot,
  QuerySnapshot,
  SessionSnapshot,
  StudentInfo,
} from "@orahako/academic-sdk"
import type { DerivedComponentProps, ObservableSource, SlotComponent } from "@orahako/sdk"
import {
  Alert,
  AlertTitle,
  Avatar,
  AvatarFallback,
  AvatarImage,
  Badge,
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  GroupedListIcon,
  Skeleton,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@orahako/ui-primitives"
import type { AuthUiDictionary } from "./dictionary"
import type {
  ExternalProviderUpdateApplyOutcome,
  ExternalProviderUpdateCheckOutcome,
  ExternalProviderUpdateSnapshot,
} from "./external-provider-update"

export function StaleIndicator({
  count,
  tooltip,
  className,
}: {
  readonly count: number
  readonly tooltip: string
  readonly className?: string
}) {
  if (count <= 0) return null
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={cn(
            "inline-flex items-center justify-center rounded-md p-1 text-muted-foreground",
            className
          )}
          aria-label={tooltip}
        >
          <CloudOff className="size-4" />
        </span>
      </TooltipTrigger>
      <TooltipContent>
        <p>{tooltip}</p>
      </TooltipContent>
    </Tooltip>
  )
}

export interface QueryActivityInject {
  readonly hooks: {
    readonly activity: ObservableSource<QueryActivitySnapshot>
  }
}

export type QueryActivityIndicatorsProps = DerivedComponentProps<
  Record<string, never>,
  AuthUiDictionary,
  undefined,
  undefined,
  QueryActivityInject
>

export const QueryActivityIndicators: SlotComponent<QueryActivityIndicatorsProps> = (props) => {
  const activity = props.useActivity()
  if (activity.staleCount <= 0) return null

  return (
    <span data-query-activity="" className="inline-flex items-center gap-1.5">
      <StaleIndicator count={activity.staleCount} tooltip={props.t("activity.staleTooltip")} />
    </span>
  )
}

export interface SessionExpiredBannerInject {
  readonly hooks: {
    readonly session: ObservableSource<SessionSnapshot>
    readonly startupCheckPending: ObservableSource<boolean>
  }
  readonly relogin: () => Promise<void>
}

export type SessionExpiredBannerProps = DerivedComponentProps<
  Record<string, never>,
  AuthUiDictionary,
  undefined,
  undefined,
  SessionExpiredBannerInject
>

export const SessionExpiredBanner: SlotComponent<SessionExpiredBannerProps> = (props) => {
  const session = props.useSession()
  const startupCheckPending = props.useStartupCheckPending()
  const [loading, setLoading] = useState(false)

  if (!session.isAuthenticated || !session.sessionExpired || startupCheckPending) return null

  async function handleRelogin() {
    if (loading) return
    setLoading(true)
    try {
      await props.relogin()
    } finally {
      setLoading(false)
    }
  }

  return (
    <Alert
      data-session-expired-banner=""
      variant="destructive"
      className="w-auto items-center [&>svg]:translate-y-0"
    >
      <TriangleAlert />
      <AlertTitle className="flex flex-wrap items-center gap-3">
        <span>{props.t("session.expired")}</span>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void handleRelogin()}
          disabled={loading}
          aria-busy={loading}
        >
          {loading ? props.t("session.reloggingIn") : props.t("session.relogin")}
        </Button>
      </AlertTitle>
    </Alert>
  )
}

export interface StudentProfileHeaderInject {
  readonly hooks: {
    readonly session: ObservableSource<SessionSnapshot>
    readonly provider: ObservableSource<ProviderRuntimeSnapshot>
    readonly navigationRevision: ObservableSource<number>
    readonly student: ObservableSource<QuerySnapshot<StudentInfo>>
    readonly avatarUrl: ObservableSource<string | null>
  }
  readonly canOpenStudentInfo: () => boolean
  readonly openStudentInfo: () => void
  readonly openLogin: () => void
}

export type StudentProfileHeaderProps = DerivedComponentProps<
  Record<string, never>,
  AuthUiDictionary,
  undefined,
  undefined,
  StudentProfileHeaderInject
>

export const StudentProfileHeader: SlotComponent<StudentProfileHeaderProps> = (props) => {
  const session = props.useSession()
  const providerSnap = props.useProvider()
  const navRevision = props.useNavigationRevision()
  const student = props.useStudent()
  const avatarUrl = props.useAvatarUrl()
  void navRevision

  if (!session.isAuthenticated) {
    return (
      <div
        data-profile-header="guest"
        className="flex items-center justify-between gap-4 rounded-2xl px-1 py-2 md:bg-card md:px-5 md:py-5 md:shadow-[0_1px_2px_oklch(0_0_0/0.04)] md:ring-1 md:ring-foreground/[0.05]"
      >
        <div className="flex min-w-0 items-center gap-4">
          <Avatar className="size-15 shrink-0 shadow-xs ring-2 ring-background">
            {avatarUrl && <AvatarImage src={avatarUrl} alt="avatar" />}
            <AvatarFallback className="text-lg font-medium">U</AvatarFallback>
          </Avatar>
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate text-xl font-bold tracking-tight">
              {props.t("session.notSignedIn")}
            </span>
            <span className="truncate text-xs text-muted-foreground">
              {props.t("session.notSignedInDesc")}
            </span>
          </div>
        </div>
        <Button size="sm" className="shrink-0 rounded-full px-4" onClick={props.openLogin}>
          <LogIn data-icon="inline-start" />
          {props.t("session.signIn")}
        </Button>
      </div>
    )
  }

  const displayName = student.data?.name || session.username || props.t("profile.fallbackName")
  const initials = (student.data?.name || session.username || "U").slice(-2)
  const schoolName = providerSnap.provider?.name ?? session.activeSchoolId
  const canNavigate = props.canOpenStudentInfo()

  const body = (
    <div className="flex items-center gap-4">
      <Avatar className="size-15 shrink-0 shadow-xs ring-2 ring-background">
        {avatarUrl && <AvatarImage src={avatarUrl} alt="avatar" />}
        <AvatarFallback className="text-lg font-medium">{initials}</AvatarFallback>
      </Avatar>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {student.isLoading && !student.data ? (
          <>
            <Skeleton className="h-6 w-24" />
            <Skeleton className="h-4 w-32" />
          </>
        ) : (
          <>
            <div className="flex items-center gap-2">
              <span className="truncate text-xl font-bold tracking-tight">{displayName}</span>
              {schoolName && (
                <Badge variant="secondary" className="shrink-0 rounded-full text-[11px]">
                  {schoolName}
                </Badge>
              )}
            </div>
            {(student.data?.studentId ?? session.username) && (
              <span className="truncate font-mono text-xs text-muted-foreground tabular-nums">
                {student.data?.studentId ?? session.username}
              </span>
            )}
            {(student.data?.department || student.data?.major) && (
              <span className="truncate text-xs text-muted-foreground">
                {[student.data.department, student.data.major].filter(Boolean).join(" · ")}
              </span>
            )}
          </>
        )}
      </div>
      {canNavigate && <ChevronRight className="size-5 shrink-0 text-muted-foreground/70" />}
    </div>
  )

  if (canNavigate) {
    return (
      <button
        type="button"
        data-profile-header="authenticated"
        onClick={props.openStudentInfo}
        className="block w-full rounded-2xl px-1 py-2 text-left transition-colors active:bg-foreground/[0.04] md:bg-card md:px-5 md:py-5 md:shadow-[0_1px_2px_oklch(0_0_0/0.04)] md:ring-1 md:ring-foreground/[0.05] md:hover:bg-muted/40"
      >
        {body}
      </button>
    )
  }

  return (
    <div
      data-profile-header="authenticated"
      className="rounded-2xl px-1 py-2 md:bg-card md:px-5 md:py-5 md:shadow-[0_1px_2px_oklch(0_0_0/0.04)] md:ring-1 md:ring-foreground/[0.05]"
    >
      {body}
    </div>
  )
}

export interface AccountActionsInject {
  readonly hooks: {
    readonly session: ObservableSource<SessionSnapshot>
    readonly providerUpdate: ObservableSource<ExternalProviderUpdateSnapshot>
  }
  readonly showLogoutConfirm: boolean
  readonly relogin: () => Promise<void>
  readonly logout: () => Promise<void>
  readonly openLogin: () => void
  readonly checkProviderUpdate: () => Promise<ExternalProviderUpdateCheckOutcome>
  readonly applyProviderUpdate: () => Promise<ExternalProviderUpdateApplyOutcome>
}

export type AccountActionsProps = DerivedComponentProps<
  Record<string, never>,
  AuthUiDictionary,
  undefined,
  undefined,
  AccountActionsInject
>

export const AccountActions: SlotComponent<AccountActionsProps> = (props) => {
  const session = props.useSession()
  const providerUpdate = props.useProviderUpdate()

  const [reloginBusy, setReloginBusy] = useState(false)
  const [logoutDialogOpen, setLogoutDialogOpen] = useState(false)

  const providerUpdateBusy =
    providerUpdate.status === "checking" || providerUpdate.status === "updating"

  async function handleProviderUpdate() {
    if (providerUpdateBusy) return
    if (providerUpdate.status === "available" && providerUpdate.latestVersion) {
      const outcome = await props.applyProviderUpdate()
      if (outcome.kind === "updated") {
        toast.success(props.t("providerUpdate.updated", { version: outcome.version }))
      } else if (outcome.kind === "up-to-date") {
        toast.info(props.t("providerUpdate.upToDate"))
      } else if (outcome.kind === "error") {
        toast.error(props.t("providerUpdate.failed"))
      }
      return
    }
    const outcome = await props.checkProviderUpdate()
    if (outcome.kind === "up-to-date") {
      toast.info(props.t("providerUpdate.upToDate"))
    } else if (outcome.kind === "error") {
      toast.error(props.t("providerUpdate.failed"))
    }
  }

  if (!session.isAuthenticated) {
    return (
      <button
        type="button"
        onClick={props.openLogin}
        className="flex w-full items-center gap-3 py-3 transition-colors active:bg-muted/60"
      >
        <GroupedListIcon>
          <LogIn className="size-4" />
        </GroupedListIcon>
        <span className="flex-1 text-left text-[15px] md:text-sm">{props.t("session.signIn")}</span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" />
      </button>
    )
  }

  async function handleRelogin() {
    if (reloginBusy) return
    setReloginBusy(true)
    try {
      await props.relogin()
    } finally {
      setReloginBusy(false)
    }
  }

  async function handleLogoutConfirm() {
    setLogoutDialogOpen(false)
    await props.logout()
  }

  return (
    <>
      {providerUpdate.visible && (
        <button
          type="button"
          data-provider-update-trigger="account"
          disabled={providerUpdateBusy}
          onClick={() => void handleProviderUpdate()}
          className="flex w-full items-center gap-3 py-3 transition-colors active:bg-muted/60 disabled:opacity-50"
        >
          <GroupedListIcon>
            <RefreshCw className={cn("size-4", providerUpdateBusy && "animate-spin")} />
          </GroupedListIcon>
          <span className="flex-1 text-left text-[15px] md:text-sm">
            {providerUpdate.status === "checking"
              ? props.t("providerUpdate.checking")
              : providerUpdate.status === "updating"
                ? props.t("providerUpdate.updating")
                : providerUpdate.status === "available"
                  ? props.t("providerUpdate.updateRow")
                  : props.t("providerUpdate.checkRow")}
          </span>
          {providerUpdate.installedVersion && (
            <span
              className={cn(
                "shrink-0 font-mono text-xs tabular-nums",
                providerUpdate.status === "available" && providerUpdate.latestVersion
                  ? "font-medium text-primary"
                  : "text-muted-foreground"
              )}
            >
              {providerUpdate.status === "available" && providerUpdate.latestVersion
                ? `v${providerUpdate.installedVersion} → v${providerUpdate.latestVersion}`
                : `v${providerUpdate.installedVersion}`}
            </span>
          )}
          <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" />
        </button>
      )}

      <button
        type="button"
        disabled={reloginBusy}
        onClick={() => void handleRelogin()}
        className="flex w-full items-center gap-3 py-3 transition-colors active:bg-muted/60 disabled:opacity-50"
      >
        <GroupedListIcon>
          <LogIn className="size-4" />
        </GroupedListIcon>
        <span className="flex-1 text-left text-[15px] md:text-sm">
          {reloginBusy ? props.t("session.reloggingIn") : props.t("session.relogin")}
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" />
      </button>

      <button
        type="button"
        onClick={() => {
          if (props.showLogoutConfirm) {
            setLogoutDialogOpen(true)
          } else {
            void handleLogoutConfirm()
          }
        }}
        className="flex w-full items-center gap-3 py-3 text-destructive transition-colors active:bg-destructive/10"
      >
        <GroupedListIcon className="bg-destructive/12 text-destructive">
          <LogOut className="size-4" />
        </GroupedListIcon>
        <span className="flex-1 text-left text-[15px] md:text-sm">{props.t("session.logout")}</span>
      </button>

      <Dialog open={logoutDialogOpen} onOpenChange={setLogoutDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{props.t("session.logout")}</DialogTitle>
            <DialogDescription>{props.t("session.logoutConfirm")}</DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setLogoutDialogOpen(false)}>
              {props.t("session.cancel")}
            </Button>
            <Button variant="destructive" onClick={() => void handleLogoutConfirm()}>
              {props.t("session.logout")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
