import { AlertCircleIcon, RefreshCwIcon } from "lucide-react"
import { ArticlesPage } from "@/articles/articles-page"
import { AuthProvider, useAuth } from "@/auth/auth-provider"
import { LoginForm } from "@/auth/login-form"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Spinner } from "@/components/ui/spinner"

function AuthShell() {
  const { status, user, error, retryAfterSeconds, retryRestore } = useAuth()

  if (status === "restoring") {
    return (
      <main className="flex min-h-svh items-center justify-center bg-background p-4 sm:p-6">
        <Card className="w-full max-w-md">
          <CardContent className="flex items-center justify-center gap-3 py-8">
            <Spinner />
            <p className="text-sm text-muted-foreground">Memulihkan sesi...</p>
          </CardContent>
        </Card>
      </main>
    )
  }

  if (status === "unavailable") {
    return (
      <main className="flex min-h-svh items-center justify-center bg-background p-4 sm:p-6">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle>Layanan Tidak Tersedia</CardTitle>
            <CardDescription>
              Sesi tidak dapat diverifikasi saat ini.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Alert variant="destructive" aria-live="assertive">
              <AlertCircleIcon />
              <AlertTitle>Koneksi Terganggu</AlertTitle>
              <AlertDescription>
                <p>{error ?? "Layanan sementara tidak tersedia."}</p>
                {retryAfterSeconds !== null ? (
                  <p>Coba lagi dalam {retryAfterSeconds} detik.</p>
                ) : null}
              </AlertDescription>
            </Alert>
          </CardContent>
          <CardFooter>
            <Button
              type="button"
              onClick={() => {
                void retryRestore()
              }}
              className="w-full rounded-full"
            >
              <RefreshCwIcon data-icon="inline-start" />
              Coba Lagi
            </Button>
          </CardFooter>
        </Card>
      </main>
    )
  }

  if (status === "authenticated" && user) {
    return <ArticlesPage key={`${user.id}:${user.storeCode}`} />
  }

  return (
    <main className="flex min-h-svh items-center justify-center bg-background p-4 sm:p-6">
      <LoginForm />
    </main>
  )
}

export function App() {
  return (
    <AuthProvider>
      <AuthShell />
    </AuthProvider>
  )
}

export default App
