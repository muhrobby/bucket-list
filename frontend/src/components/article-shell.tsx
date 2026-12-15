import type { ReactNode } from "react"
import { useAuth } from "@/auth/auth-provider"
import { AppSidebar } from "@/components/app-sidebar"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"
import { Separator } from "@/components/ui/separator"
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar"
import { TooltipProvider } from "@/components/ui/tooltip"

export type ArticleShellProps = {
  children: ReactNode
  onShowList?: () => void
  onLogout?: () => void
  activePage?: "articles" | "monitoring" | "source-import"
  onShowMonitoring?: () => void
  onShowSourceImport?: () => void
}

export function ArticleShell({
  children,
  onShowList,
  onLogout,
  activePage = "articles",
  onShowMonitoring,
  onShowSourceImport,
}: ArticleShellProps) {
  const { user } = useAuth()

  return (
    <TooltipProvider>
      <SidebarProvider>
        <AppSidebar
          onShowList={onShowList}
          onLogout={onLogout}
          activePage={activePage}
          onShowMonitoring={onShowMonitoring}
          onShowSourceImport={onShowSourceImport}
        />
        <SidebarInset className="min-w-0">
          <header className="flex h-16 shrink-0 items-center gap-2 border-b px-4 transition-[width,height] ease-linear group-has-data-[collapsible=icon]/sidebar-wrapper:h-12">
            <SidebarTrigger className="shrink-0 rounded-full" />
            <Separator
              orientation="vertical"
              className="mr-2 shrink-0 data-vertical:h-4 data-vertical:self-auto"
            />
            <Breadcrumb className="min-w-0 flex-1">
              <BreadcrumbList className="flex-nowrap">
                {user ? (
                  <>
                    <BreadcrumbItem className="hidden min-w-0 sm:inline-flex">
                      <span className="truncate">{user.storeName}</span>
                    </BreadcrumbItem>
                    <BreadcrumbSeparator className="hidden shrink-0 sm:inline-flex" />
                  </>
                ) : null}
                <BreadcrumbItem className="min-w-0">
                  <BreadcrumbPage className="truncate font-medium">
                    {activePage === "monitoring"
                      ? "Monitoring Batch"
                      : activePage === "source-import"
                        ? "Upload Data Sumber"
                        : "Bucket Artikel"}
                  </BreadcrumbPage>
                </BreadcrumbItem>
              </BreadcrumbList>
            </Breadcrumb>
          </header>
          <div className="flex min-w-0 flex-1 flex-col gap-4 p-4 sm:p-6">
            {children}
          </div>
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  )
}
