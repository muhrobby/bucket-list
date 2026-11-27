import { AlertCircleIcon, LogOutIcon, RefreshCwIcon, StoreIcon } from "lucide-react"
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
  const { status, user, error, retryAfterSeconds, logout, retryRestore } =
    useAuth()

  if (status === "restoring") {
    return (
      <Card className="w-full max-w-md">
        <CardContent className="flex items-center justify-center gap-3 py-8">
          <Spinner />
          <p className="text-sm text-muted-foreground">Memulihkan sesi...</p>
        </CardContent>
      </Card>
    )
  }

  if (status === "unavailable") {
    return (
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
    )
  }

  if (status === "authenticated" && user) {
    return (
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <StoreIcon className="size-4" />
            <span>{user.storeName}</span>
          </CardTitle>
          <CardDescription>
            Sesi toko aktif dan terverifikasi.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-sm">
          <div className="flex items-center justify-between gap-4">
            <span className="text-muted-foreground">Nama</span>
            <span className="font-medium">{user.name}</span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="text-muted-foreground">NIK</span>
            <span className="font-mono">{user.nik}</span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="text-muted-foreground">Kode Toko</span>
            <span className="font-mono font-medium">{user.storeCode}</span>
          </div>
        </CardContent>
        <CardFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              void logout()
            }}
            className="w-full rounded-full"
          >
            <LogOutIcon data-icon="inline-start" />
            Keluar
          </Button>
        </CardFooter>
      </Card>
    )
  }

  return <LoginForm />
}

export function App() {
  return (
    <AuthProvider>
      <main className="flex min-h-svh items-center justify-center bg-background p-4 sm:p-6">
        <AuthShell />
      </main>
    </AuthProvider>
  )
}

export default App
