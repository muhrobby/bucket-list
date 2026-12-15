import * as React from "react"
import {
  ActivityIcon,
  LogOutIcon,
  PackageIcon,
  StoreIcon,
  UploadIcon,
  UserIcon,
} from "lucide-react"
import { useAuth } from "@/auth/auth-provider"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarSeparator,
  useSidebar,
} from "@/components/ui/sidebar"

export type AppSidebarProps = React.ComponentProps<typeof Sidebar> & {
  onShowList?: () => void
  activePage?: "articles" | "monitoring" | "source-import"
  onShowMonitoring?: () => void
  onShowSourceImport?: () => void
  onLogout?: () => void
}

export function AppSidebar({
  onShowList,
  activePage = "articles",
  onShowMonitoring,
  onShowSourceImport,
  onLogout,
  ...props
}: AppSidebarProps) {
  const { user, logout } = useAuth()
  const { isMobile, setOpenMobile } = useSidebar()

  function handleShowList() {
    onShowList?.()
    if (isMobile) {
      setOpenMobile(false)
    }
  }

  function handleLogout() {
    if (isMobile) {
      setOpenMobile(false)
    }
    if (onLogout) {
      onLogout()
      return
    }
    void logout()
  }

  function handleShowMonitoring() {
    onShowMonitoring?.()
    if (isMobile) setOpenMobile(false)
  }

  function handleShowSourceImport() {
    onShowSourceImport?.()
    if (isMobile) setOpenMobile(false)
  }

  const canManageSource = user?.roleId === "1" || user?.roleId === "2"

  return (
    <Sidebar collapsible="icon" {...props}>
      <SidebarHeader>
        <div
          className="flex min-w-0 items-center gap-2 rounded-xl p-2 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:p-0"
          title={
            user ? `${user.storeName} (${user.storeCode})` : "Identitas Toko"
          }
        >
          <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
            <StoreIcon className="size-4" aria-hidden="true" />
          </div>
           <div className="flex min-w-0 flex-1 flex-col text-left text-sm leading-tight group-data-[collapsible=icon]:hidden">
            <span className="truncate font-semibold">Bucket List App</span>
            <span className="truncate font-semibold">
              {user?.storeName ?? "Toko"}
            </span>
            <span className="truncate font-mono text-xs text-muted-foreground">
              {user?.storeCode ?? "-"}
            </span>
          </div>
        </div>
      </SidebarHeader>

      <SidebarSeparator />

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Menu</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  type="button"
                  isActive={activePage === "articles"}
                  aria-current={activePage === "articles" ? "page" : undefined}
                  tooltip="Bucket Artikel"
                  className="rounded-full"
                  onClick={handleShowList}
                >
                  <PackageIcon aria-hidden="true" />
                  <span>Bucket Artikel</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              {onShowMonitoring && (user?.roleId === "1" || user?.roleId === "2") ? (
                <SidebarMenuItem>
                  <SidebarMenuButton
                    type="button"
                    isActive={activePage === "monitoring"}
                    aria-current={activePage === "monitoring" ? "page" : undefined}
                    tooltip="Monitoring Batch"
                    className="rounded-full"
                    onClick={handleShowMonitoring}
                  >
                    <ActivityIcon aria-hidden="true" />
                    <span>Monitoring Batch</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ) : null}
              {onShowSourceImport && canManageSource ? (
                <SidebarMenuItem>
                  <SidebarMenuButton
                    type="button"
                    isActive={activePage === "source-import"}
                    aria-current={
                      activePage === "source-import" ? "page" : undefined
                    }
                    tooltip="Upload Data Sumber"
                    className="rounded-full"
                    onClick={handleShowSourceImport}
                  >
                    <UploadIcon aria-hidden="true" />
                    <span>Upload Data Sumber</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ) : null}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarSeparator />

      <SidebarFooter>
        {user ? (
          <div
            className="flex min-w-0 items-center gap-2 px-2 py-1 group-data-[collapsible=icon]:hidden"
            title={`${user.name} (${user.nik})`}
          >
            <div className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <UserIcon className="size-3.5" aria-hidden="true" />
            </div>
            <div className="flex min-w-0 flex-1 flex-col text-left text-xs leading-tight">
              <span className="truncate font-medium">{user.name}</span>
              <span className="truncate font-mono text-muted-foreground">
                {user.nik}
              </span>
            </div>
          </div>
        ) : null}

        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              type="button"
              variant="outline"
              tooltip="Keluar"
              className="rounded-full"
              onClick={handleLogout}
            >
              <LogOutIcon aria-hidden="true" />
              <span>Keluar</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  )
}
